//! Projects kept live in the background, one host window per window on screen.
//!
//! A host window is a bare native window (no web view of its own). Every project it holds is a
//! child web view of it — a *project view*, labelled `project-N` — that fills the window and
//! follows its size. Each project view runs its own `keryx acp` (see `bridge`), keyed by the
//! view's label. Switching projects from the rail does not stop the one you leave: its view is
//! hidden and the target's view is shown in the same window (created on first use), so the
//! window's fullscreen Space, size, position and Stage Manager placement never change. Hidden
//! views keep their page, and so their keryx, running.
//!
//! The views report what their project is doing, and every view gets the whole picture
//! (`projects://state`) so the rail can show a dot on any project, on screen or in the background.

use crate::{bridge, browser, flows, panel_mcp, panels, pty};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::utils::config::WindowConfig;
use tauri::webview::WebviewBuilder;
use tauri::window::WindowBuilder;
use tauri::{AppHandle, CloseRequestApi, Emitter, EventTarget, Manager, PhysicalPosition, Rect, State, Webview, WebviewUrl, Window};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

/// Background project views kept beyond this are closed, oldest idle first. A project with a
/// turn running or an answer waiting is never closed this way, nor the view driving the assistant chat.
pub const MAX_BACKGROUND: usize = 6;

pub const STATE_EVENT: &str = "projects://state";
/// The sessions with live work, or their "Not viewed" marks, may have changed: views re-read `project_live_sessions`.
const LIVE_SESSIONS_EVENT: &str = "projects://live-sessions";

/// The first host window, declared in tauri.conf.json (`create: false`) and built at setup.
pub const MAIN_WINDOW: &str = "main";

const DEFAULT_TITLE: &str = "Keryx";

#[derive(Clone, Debug, PartialEq, Eq)]
struct Entry {
    /// Label of the host window holding this view.
    window: String,
    /// The project it shows; `None` on the welcome screen.
    cwd: Option<String>,
    /// "idle" | "busy" | "action", as the view reports it.
    activity: String,
    work: ExitWork,
    registration: Option<String>,
    work_revision: u64,
    menu_revision: u64,
    sessions: Vec<ActiveSession>,
    closing: bool,
    open_settings: bool,
    /// A session another view asked this one to show, kept until the page takes it: a view just opened has no listener yet.
    open_session: Option<String>,
    /// Order in which views were last brought to the front (higher is more recent).
    shown: u64,
    /// The host window's title while this view is in front.
    title: String,
    /// The session this view displays, as it last reported (`session_shown`). It is on screen while
    /// the view is in front of its window.
    showing: Option<String>,
}

/// One "Not viewed" mark: a session whose turn ended while no window showed it.
#[derive(Clone, Debug, PartialEq, Eq)]
struct NotViewedMark {
    project: String,
    session_id: String,
    /// The session's title when its turn ended (it leaves the active rows then).
    title: String,
    /// The project view whose keryx ran the turn; "Next to check" opens the session there while it
    /// still shows the project.
    view: String,
}

/// The most marks kept. A session trashed or a project closed after its turn ended is never shown again, so its mark
/// would otherwise stay until the restart; the oldest marks go first.
const MAX_NOT_VIEWED: usize = 200;

/// The "Not viewed" marks of every window, oldest first. In memory only: lost on restart.
#[derive(Debug, Default)]
struct NotViewedMarks(Vec<NotViewedMark>);

impl NotViewedMarks {
    /// Mark a session. A session already marked keeps its place (another turn end keeps the mark).
    /// Returns whether a mark was added.
    fn mark(&mut self, mark: NotViewedMark) -> bool {
        match self.0.iter_mut().find(|m| m.project == mark.project && m.session_id == mark.session_id) {
            Some(existing) => {
                existing.title = mark.title;
                existing.view = mark.view;
                false
            }
            None => {
                self.0.push(mark);
                if self.0.len() > MAX_NOT_VIEWED {
                    let excess = self.0.len() - MAX_NOT_VIEWED;
                    self.0.drain(..excess);
                }
                true
            }
        }
    }

    /// Returns whether a mark was removed.
    fn clear(&mut self, project: &str, session_id: &str) -> bool {
        let before = self.0.len();
        self.0.retain(|m| m.project != project || m.session_id != session_id);
        self.0.len() != before
    }
}

/// [`Inner::attention_next`]'s choice: the session and the project view that opens it.
#[derive(Debug, PartialEq, Eq)]
struct Attention {
    target: AttentionTarget,
    view: String,
}

/// What `show_project_for_assistant` does for each [`OwnView`]; a pure choice so a test pins the wiring.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OwnAction {
    /// Only mark the view as used.
    Touch,
    /// Bring it forward through the rail's activation (review r2 F-008).
    Activate,
    /// Switch to the target as a rail switch would.
    Switch,
}

fn own_action(own: OwnView) -> OwnAction {
    match own {
        OwnView::InFront => OwnAction::Touch,
        OwnView::Hidden => OwnAction::Activate,
        OwnView::Elsewhere => OwnAction::Switch,
    }
}

/// The assistant chat's own view, for a `send_to_project` to a project (see `Inner::own_view`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum OwnView {
    /// It shows another project (or none): switch to the target as a rail switch from it would.
    Elsewhere,
    /// It shows the target and is in front of its window: the text goes there.
    InFront,
    /// It shows the target behind another view of its window: bring it forward, then the text goes there.
    Hidden,
}

#[derive(Default)]
struct Inner {
    /// Project view label → its entry.
    by_label: HashMap<String, Entry>,
    /// Host window label → the project view it shows. Every other view of that window is hidden.
    front: HashMap<String, String>,
    seq: u64,
    removing: HashSet<String>,
    /// "Not viewed" marks beside the per-view `SessionStatus` rows, shared by every window.
    not_viewed: NotViewedMarks,
    /// Detached review windows (change review R9), each owned by the project view that detached it.
    reviews: crate::review_window::Registry,
}

#[derive(Default)]
pub struct ProjectWindows {
    inner: Mutex<Inner>,
    next_window: AtomicU64,
    next_view: AtomicU64,
    quitting: AtomicBool,
    on_sessions_changed: Option<fn(&AppHandle)>,
}

enum PendingClose<'a> {
    View(&'a str),
    CatalogRemoval(&'a str),
}

/// A close dialog or catalog removal can be cancelled while awaiting its result.
struct CloseGuard<'a, F: Fn()> {
    inner: &'a Mutex<Inner>,
    pending: PendingClose<'a>,
    changed: F,
}

impl<'a, F: Fn()> CloseGuard<'a, F> {
    fn after_marking(inner: &'a Mutex<Inner>, pending: PendingClose<'a>, changed: F) -> Self {
        changed();
        Self { inner, pending, changed }
    }
}

impl<F: Fn()> Drop for CloseGuard<'_, F> {
    fn drop(&mut self) {
        {
            let mut inner = self.inner.lock().unwrap();
            match self.pending {
                PendingClose::View(label) => {
                    if let Some(entry) = inner.by_label.get_mut(label) { entry.closing = false; }
                }
                PendingClose::CatalogRemoval(cwd) => { inner.removing.remove(cwd); }
            }
        }
        (self.changed)();
    }
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ExitWork {
    active_turns: u32,
    background_tasks: u32,
    waiting_sessions: u32,
    queued_messages: u32,
    drafts: u32,
}

impl ExitWork {
    fn is_empty(self) -> bool {
        self == Self::default()
    }

    fn combine(self, other: Self) -> Self {
        Self {
            active_turns: self.active_turns.saturating_add(other.active_turns),
            background_tasks: self.background_tasks.saturating_add(other.background_tasks),
            waiting_sessions: self.waiting_sessions.saturating_add(other.waiting_sessions),
            queued_messages: self.queued_messages.saturating_add(other.queued_messages),
            drafts: self.drafts.saturating_add(other.drafts),
        }
    }

    fn warning(self) -> String {
        let mut details = Vec::new();
        if self.active_turns > 0 {
            details.push(format!("Active turns to interrupt · {}. Saved work stays in its session.", self.active_turns));
        }
        if self.background_tasks > 0 {
            details.push(format!("Running background tasks to close · {}.", self.background_tasks));
        }
        if self.waiting_sessions > 0 {
            details.push(format!("Sessions with permission or question dialogs to close · {}.", self.waiting_sessions));
        }
        if self.queued_messages > 0 {
            details.push(format!("Queued messages to discard · {}.", self.queued_messages));
        }
        if self.drafts > 0 {
            details.push("Draft text and line comments are saved for reopening. Reattach files, images and folders after reopening.".into());
        }
        details.join("\n")
    }
}

/// One project as every view sees it.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectState {
    pub cwd: String,
    pub activity: String,
    /// A view showing it is in front of its window.
    pub visible: bool,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, Eq, Ord, PartialEq, PartialOrd)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SessionStatus { QuestionAndPermission, Question, Permission, Waiting, Working, Background }

impl SessionStatus {
    /// A question, permission or other input waits for the user: the statuses the tray counts.
    fn waits_for_human(self) -> bool {
        matches!(self, Self::QuestionAndPermission | Self::Question | Self::Permission | Self::Waiting)
    }

    /// A turn is running, possibly stopped at a dialog. `Background` is only tasks left after it.
    fn in_turn(self) -> bool {
        self != Self::Background
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct ActiveSession {
    id: String,
    title: String,
    status: SessionStatus,
}

/// One session with live work, as every view may see it.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LiveSession {
    /// Native project identity (`ssh:<host>:<path>` for an SSH project).
    project: String,
    session_id: String,
    status: SessionStatus,
}

#[cfg(target_os = "macos")]
#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub(crate) enum MenuTarget {
    Desktop(String),
    LocalDecision(String),
}

#[cfg(target_os = "macos")]
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct MenuSession {
    pub target: MenuTarget,
    /// Full native project identity, including the host for SSH projects.
    pub project: String,
    pub id: String,
    pub title: String,
    pub status: SessionStatus,
}

fn normalize_activity(a: &str) -> &'static str {
    match a {
        "busy" => "busy",
        "action" => "action",
        _ => "idle",
    }
}

fn rank(a: &str) -> u8 {
    match a {
        "action" => 2,
        "busy" => 1,
        _ => 0,
    }
}

impl Entry {
    fn register(&mut self, cwd: Option<String>, registration: Option<String>) {
        if self.cwd != cwd || cwd.is_none() {
            self.sessions.clear();
            self.activity = "idle".into();
            self.work = ExitWork::default();
        }
        self.cwd = cwd;
        self.registration = registration;
        // A (re)loaded page reports the session it displays again.
        self.showing = None;
        self.work_revision = 0;
        self.menu_revision = 0;
    }

    fn update_work(&mut self, registration: &str, revision: u64, activity: &str, work: ExitWork) -> bool {
        if self.registration.as_deref() != Some(registration) || revision <= self.work_revision { return false; }
        self.work_revision = revision;
        self.work = work;
        let next = normalize_activity(activity);
        if self.activity == next { return false; }
        self.activity = next.to_owned();
        true
    }

    fn update_sessions(&mut self, registration: &str, revision: u64, sessions: Vec<ActiveSession>) -> bool {
        if self.registration.as_deref() != Some(registration) || revision <= self.menu_revision { return false; }
        self.menu_revision = revision;
        if self.sessions == sessions { return false; }
        self.sessions = sessions;
        true
    }
}

impl Inner {
    fn add(&mut self, label: &str, window: &str, cwd: Option<String>) {
        self.by_label.insert(
            label.to_string(),
            Entry { window: window.to_string(), cwd, activity: "idle".into(), work: ExitWork::default(), sessions: Vec::new(),
                registration: None, work_revision: 0, menu_revision: 0,
                closing: false, open_settings: false, open_session: None, shown: 0, title: DEFAULT_TITLE.into(), showing: None },
        );
    }

    fn touch(&mut self, label: &str) {
        self.seq += 1;
        let seq = self.seq;
        if let Some(e) = self.by_label.get_mut(label) {
            e.shown = seq;
        }
    }

    /// The most recent view of project `cwd` other than `except`.
    fn label_of(&self, cwd: &str, except: &str) -> Option<String> {
        self.by_label
            .iter()
            .filter(|(l, e)| e.cwd.as_deref() == Some(cwd) && l.as_str() != except)
            .max_by_key(|(_, e)| e.shown)
            .map(|(l, _)| l.clone())
    }

    /// The project view `label` shows, or for a detached review window the project of the view that owns it.
    fn cwd_of(&self, label: &str) -> Option<String> {
        match self.by_label.get(label) {
            Some(entry) => entry.cwd.clone(),
            None => self.reviews.get(label).map(|d| d.project.clone()),
        }
    }

    /// Register detached review window `label` for project view `owner`, whose session takes line
    /// comments now when `can_comment`; returns the project it shows.
    fn attach_review(&mut self, owner: &str, label: &str, can_comment: bool) -> Result<String, String> {
        let entry = self.by_label.get(owner).ok_or("Detach the review from its project window.")?;
        let project = entry.cwd.clone().ok_or("Open a project first.")?;
        if entry.closing || self.removing.contains(&project) {
            return Err("This project is closing.".into());
        }
        self.reviews.add(label, crate::review_window::Detached { owner: owner.to_owned(), project: project.clone(), can_comment });
        Ok(project)
    }

    /// Register detached review window `label` for project view `owner` unless the view already has one
    /// (open or still being opened), in which case that window's label is returned. The check and the
    /// registration happen in this one call, so concurrent Detach commands cannot both reserve.
    fn reserve_review(&mut self, owner: &str, label: &str, can_comment: bool) -> Result<crate::review_window::Reservation, String> {
        use crate::review_window::Reservation;
        if let Some(existing) = self.reviews.owned_by(owner).into_iter().next() {
            return Ok(Reservation::Existing(existing));
        }
        self.attach_review(owner, label, can_comment).map(Reservation::Reserved)
    }

    /// View `label` registered `cwd` after showing something else (`moved`) or the same project again: a view that now
    /// shows another project (or none) no longer owns the review windows of the old one. Returns their labels, taken
    /// out of the registry, to close.
    fn take_reviews_if_moved(&mut self, label: &str, moved: bool) -> Vec<String> {
        if moved { self.reviews.take_owned_by(label) } else { Vec::new() }
    }

    /// Window `window` is destroyed: forget it and every view it held (returned), and, when it is itself a detached
    /// review window (closed on its own), its registration (the flag). The windows of the views it held are taken
    /// when those views are released; other owners' review windows stay registered.
    fn destroyed_window(&mut self, window: &str) -> (Vec<String>, bool) {
        (self.remove_window(window), self.reviews.remove(window).is_some())
    }

    /// What a `send_to_project` to `cwd` from the assistant chat's own view `label` does with that view.
    fn own_view(&self, label: &str, cwd: &str) -> OwnView {
        if !self.by_label.get(label).is_some_and(|e| e.cwd.as_deref() == Some(cwd)) {
            return OwnView::Elsewhere;
        }
        if self.is_front(label) { OwnView::InFront } else { OwnView::Hidden }
    }

    fn is_front(&self, label: &str) -> bool {
        self.by_label.get(label).is_some_and(|e| self.front.get(&e.window).map(String::as_str) == Some(label))
    }

    fn front_of(&self, window: &str) -> Option<String> {
        self.front.get(window).cloned()
    }

    /// Make `label` the view its window shows; returns the view it replaces.
    fn set_front(&mut self, label: &str) -> Option<String> {
        let window = self.by_label.get(label)?.window.clone();
        let previous = self.front.insert(window, label.to_string());
        self.touch(label);
        // The session the view displays is on screen again. Every caller broadcasts afterwards.
        self.clear_shown(label);
        previous.filter(|p| p != label)
    }

    /// Every view not in front of its window, in label order.
    fn hidden(&self) -> Vec<String> {
        let mut out: Vec<String> = self.by_label.keys().filter(|l| !self.is_front(l)).cloned().collect();
        out.sort();
        out
    }

    /// Hidden labels to close so at most `max` stay in the background; only idle ones, oldest first, and never
    /// `keep` (the view driving the assistant chat, review r1 F-068).
    fn over_cap(&self, hidden: &[String], max: usize, keep: Option<&str>) -> Vec<String> {
        if hidden.len() <= max {
            return Vec::new();
        }
        let mut idle: Vec<(&String, u64)> = hidden
            .iter()
            .filter(|l| keep != Some(l.as_str()))
            // A view with a detached review window is in use even while hidden: never evicted.
            .filter_map(|l| self.by_label.get(l).filter(|e| e.activity == "idle" && e.work.is_empty() && !e.closing && !self.reviews.owns_any(l)).map(|e| (l, e.shown)))
            .collect();
        idle.sort_by_key(|(_, shown)| *shown);
        idle.into_iter().take(hidden.len() - max).map(|(l, _)| l.clone()).collect()
    }

    /// Remove all eviction candidates while the registry still describes the snapshot we checked.
    /// Resource teardown follows after the caller releases the registry lock.
    fn take_over_cap(&mut self, max: usize, keep: Option<&str>) -> Vec<String> {
        let labels = self.over_cap(&self.hidden(), max, keep);
        for label in &labels { self.remove(label); }
        labels
    }

    /// The most recently shown hidden view of `window`, to take the place of `closing`.
    fn successor(&self, window: &str, closing: &str) -> Option<String> {
        self.by_label
            .iter()
            .filter(|(l, e)| e.window == window && l.as_str() != closing && !self.is_front(l))
            .max_by_key(|(_, e)| e.shown)
            .map(|(l, _)| l.clone())
    }

    fn background_view(&self, cwd: &str) -> Result<String, String> {
        let mut matches = self.by_label.iter().filter(|(label, e)| e.cwd.as_deref() == Some(cwd) && !self.is_front(label));
        let first = matches.next().map(|(label, _)| label.clone()).ok_or("This project is no longer in the background.")?;
        if matches.next().is_some() {
            return Err("This project is open in several windows. Open the one you want to close.".into());
        }
        Ok(first)
    }

    fn local_successor(&self, window: &str) -> Option<String> {
        self.by_label.iter()
            .filter(|(label, entry)| entry.window == window && !self.is_front(label)
                && entry.cwd.as_ref().is_some_and(|cwd| !cwd.starts_with("ssh:")))
            .max_by_key(|(_, entry)| entry.shown)
            .map(|(label, _)| label.clone())
    }

    /// The most recently used local project, preferring one in the caller's window.
    fn last_local(&self, window: &str) -> Option<String> {
        self.by_label.values().filter_map(|entry| {
            let cwd = entry.cwd.as_ref()?;
            (!cwd.starts_with("ssh:")).then_some(((entry.window == window, entry.shown), cwd))
        }).max_by_key(|(rank, _)| *rank).map(|(_, cwd)| cwd.clone())
    }

    fn remove(&mut self, label: &str) -> Option<Entry> {
        let e = self.by_label.remove(label)?;
        if self.front.get(&e.window).map(String::as_str) == Some(label) {
            self.front.remove(&e.window);
        }
        Some(e)
    }

    /// Forget a destroyed window and every view it held; returns those views.
    fn remove_window(&mut self, window: &str) -> Vec<String> {
        let mut labels: Vec<String> = self.by_label.iter().filter(|(_, e)| e.window == window).map(|(l, _)| l.clone()).collect();
        labels.sort();
        for l in &labels {
            self.by_label.remove(l);
        }
        self.front.remove(window);
        labels
    }

    /// `label` now belongs to `window` (it was reparented while hidden).
    fn move_to(&mut self, label: &str, window: &str) {
        let Some(old) = self.by_label.get(label).map(|e| e.window.clone()) else { return };
        if self.front.get(&old).map(String::as_str) == Some(label) {
            self.front.remove(&old);
        }
        if let Some(e) = self.by_label.get_mut(label) {
            e.window = window.to_string();
        }
    }

    fn snapshot(&self) -> Vec<ProjectState> {
        let mut out: Vec<ProjectState> = Vec::new();
        for (label, e) in &self.by_label {
            let Some(cwd) = &e.cwd else { continue };
            let visible = self.is_front(label);
            match out.iter_mut().find(|p| &p.cwd == cwd) {
                // The same project in two views: the more urgent state and either one visible.
                Some(p) => {
                    p.visible |= visible;
                    if rank(&e.activity) > rank(&p.activity) {
                        p.activity = e.activity.clone();
                    }
                }
                None => out.push(ProjectState { cwd: cwd.clone(), activity: e.activity.clone(), visible }),
            }
        }
        out.sort_by(|a, b| a.cwd.cmp(&b.cwd));
        out
    }

    fn selectable_project<'a>(&self, entry: &'a Entry) -> Option<&'a str> {
        entry.cwd.as_deref().filter(|cwd| !entry.closing && !self.removing.contains(*cwd))
    }

    #[cfg(target_os = "macos")]
    fn has_menu_session(&self, view_label: &str, session_id: &str) -> bool {
        self.by_label.get(view_label).is_some_and(|entry| {
            self.selectable_project(entry).is_some()
                && entry.sessions.iter().any(|session| session.id == session_id)
        })
    }

    #[cfg(target_os = "macos")]
    fn menu_sessions(&self) -> Vec<MenuSession> {
        let mut rows = Vec::new();
        for (view_label, entry) in &self.by_label {
            let Some(cwd) = self.selectable_project(entry) else { continue };
            rows.extend(entry.sessions.iter().map(|s| MenuSession {
                target: MenuTarget::Desktop(view_label.clone()), project: cwd.to_owned(), id: s.id.clone(),
                title: s.title.clone(), status: s.status,
            }));
        }
        rows.sort_by(|a, b| (a.status, &a.project, &a.title, &a.target, &a.id)
            .cmp(&(b.status, &b.project, &b.title, &b.target, &b.id)));
        rows
    }

    /// The sessions with live work in every view, most urgent first.
    fn live_sessions(&self) -> Vec<LiveSession> {
        let mut rows: Vec<LiveSession> = self.by_label.values()
            .filter_map(|entry| Some((self.selectable_project(entry)?, entry)))
            .flat_map(|(project, entry)| entry.sessions.iter()
                .map(move |s| LiveSession { project: project.to_owned(), session_id: s.id.clone(), status: s.status }))
            .collect();
        rows.sort_by(|a, b| (a.status, &a.project, &a.session_id).cmp(&(b.status, &b.project, &b.session_id)));
        rows
    }

    /// View `label` is to show session `session_id` once its page is ready.
    fn ask_session(&mut self, label: &str, session_id: &str) {
        if let Some(entry) = self.by_label.get_mut(label) { entry.open_session = Some(session_id.to_owned()); }
    }

    /// The session view `label` was asked to show, once.
    fn take_session(&mut self, label: &str) -> Option<String> {
        self.by_label.get_mut(label)?.open_session.take()
    }

    // ---- "Not viewed" (change review R8) ----

    /// Some window shows session `session_id` of `project`: a view of the project in front of its
    /// window displays it.
    fn is_shown(&self, project: &str, session_id: &str) -> bool {
        self.by_label.iter().any(|(label, entry)| entry.cwd.as_deref() == Some(project)
            && entry.showing.as_deref() == Some(session_id) && self.is_front(label))
    }

    /// View `label` replaced its session rows, which were `before`. A session whose turn ended since
    /// (it was in a turn and is now gone from the rows or only runs background tasks) gets the "Not
    /// viewed" mark, unless a window shows it right now. Returns whether a mark was added.
    fn note_turn_ends(&mut self, label: &str, before: &[ActiveSession]) -> bool {
        let Some(entry) = self.by_label.get(label) else { return false };
        let Some(project) = entry.cwd.clone() else { return false };
        let ended: Vec<(String, String)> = before.iter()
            .filter(|s| s.status.in_turn())
            .filter(|s| !entry.sessions.iter().any(|now| now.id == s.id && now.status.in_turn()))
            .filter(|s| !self.is_shown(&project, &s.id))
            .map(|s| (s.id.clone(), s.title.clone()))
            .collect();
        let mut added = false;
        for (session_id, title) in ended {
            added |= self.not_viewed.mark(NotViewedMark { project: project.clone(), session_id, title, view: label.to_owned() });
        }
        added
    }

    /// View `label` now displays session `session_id` (empty: none). Returns whether a mark was cleared.
    fn show_session(&mut self, label: &str, session_id: &str) -> bool {
        let Some(entry) = self.by_label.get_mut(label) else { return false };
        entry.showing = (!session_id.is_empty()).then(|| session_id.to_owned());
        self.clear_shown(label)
    }

    /// While view `label` is in front, the session it displays is on screen and loses its mark.
    /// Returns whether a mark was cleared.
    fn clear_shown(&mut self, label: &str) -> bool {
        if !self.is_front(label) { return false; }
        let Some(entry) = self.by_label.get(label) else { return false };
        let (Some(project), Some(session_id)) = (entry.cwd.clone(), entry.showing.clone()) else { return false };
        self.not_viewed.clear(&project, &session_id)
    }

    /// View `label` says session `session_id` of its project is gone (trashed) or cannot be shown: its mark
    /// goes, so "Next to check" moves on to the next one. Returns whether a mark was removed.
    fn forget_session(&mut self, label: &str, session_id: &str) -> bool {
        let Some(project) = self.by_label.get(label).and_then(|entry| entry.cwd.clone()) else { return false };
        self.not_viewed.clear(&project, session_id)
    }

    fn not_viewed_list(&self) -> Vec<NotViewedSession> {
        self.not_viewed.0.iter()
            .map(|m| NotViewedSession { project: m.project.clone(), session_id: m.session_id.clone() })
            .collect()
    }

    /// "Next to check" for view `caller`, across every window: a session waiting for a human first
    /// (in the tray's order), then the oldest "Not viewed" one whose project is still open. The
    /// session `caller` has on screen is skipped: the user is already on it.
    fn attention_next(&self, caller: &str) -> Option<Attention> {
        let on_screen = match self.by_label.get(caller) {
            Some(Entry { cwd: Some(cwd), showing: Some(id), .. }) if self.is_front(caller) => Some((cwd.as_str(), id.as_str())),
            _ => None,
        };
        let skip = |project: &str, id: &str| on_screen.is_some_and(|(p, s)| p == project && s == id);
        let waiting = self.by_label.iter()
            .filter_map(|(label, entry)| Some((label, self.selectable_project(entry)?, entry)))
            .flat_map(|(label, project, entry)| entry.sessions.iter()
                .filter(|s| s.status.waits_for_human())
                .map(move |s| (label, project, s)))
            .filter(|&(_, project, s)| !skip(project, s.id.as_str()))
            .min_by(|a, b| (a.2.status, a.1, &a.2.title, a.0, &a.2.id).cmp(&(b.2.status, b.1, &b.2.title, b.0, &b.2.id)));
        if let Some((label, project, session)) = waiting {
            let target = AttentionTarget {
                project: project.to_owned(), session_id: session.id.clone(), title: session.title.clone(),
                reason: AttentionReason::Waiting, here: label == caller,
            };
            return Some(Attention { target, view: label.clone() });
        }
        self.not_viewed.0.iter()
            .filter(|m| !skip(m.project.as_str(), m.session_id.as_str()))
            .find_map(|m| {
                let view = self.opener(m, caller)?;
                let target = AttentionTarget {
                    project: m.project.clone(), session_id: m.session_id.clone(), title: m.title.clone(),
                    reason: AttentionReason::NotViewed, here: view == caller,
                };
                Some(Attention { target, view })
            })
    }

    /// The view that opens marked session `mark`: the one whose keryx ran its turn while it still
    /// shows the project, else `caller` when it shows the project, else the project's most recently
    /// shown view. `None` once the project is closed or closing.
    fn opener(&self, mark: &NotViewedMark, caller: &str) -> Option<String> {
        let open = |label: &str| self.by_label.get(label)
            .is_some_and(|entry| self.selectable_project(entry) == Some(mark.project.as_str()));
        [mark.view.as_str(), caller].into_iter().find(|&label| open(label)).map(str::to_owned)
            .or_else(|| self.label_of(&mark.project, "").filter(|label| open(label.as_str())))
    }
}

#[cfg(target_os = "macos")]
pub(crate) fn menu_sessions(app: &AppHandle) -> Vec<MenuSession> {
    app.state::<ProjectWindows>().inner.lock().unwrap().menu_sessions()
}

#[cfg(target_os = "macos")]
pub(crate) fn open_menu_session(app: &AppHandle, view_label: &str, session_id: &str) -> Result<(), String> {
    let state = app.state::<ProjectWindows>();
    // Tauri delivers native menu events on the AppKit event loop, alongside project_transition.
    debug_assert!(objc2::MainThreadMarker::new().is_some());
    if !state.inner.lock().unwrap().has_menu_session(view_label, session_id) { return Ok(()) }
    let Some(view) = app.get_webview(view_label) else { return Ok(()) };
    open_session_in(app, &view, session_id)
}

/// Bring `view`'s window forward with `view` in front of it, and tell the view to open session
/// `session_id` (the session menu and "Next to check").
fn open_session_in(app: &AppHandle, view: &Webview, session_id: &str) -> Result<(), String> {
    bring_view_forward(app, view)?;
    app.emit_to(EventTarget::webview(view.label()), "projects://open-session", session_id).map_err(|e| e.to_string())?;
    Ok(())
}

/// Bring `view`'s window forward with `view` in front of it.
fn bring_view_forward(app: &AppHandle, view: &Webview) -> Result<(), String> {
    let window = view.window();
    window.unminimize().map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;
    activate_project(app, &window, view)?;
    window.set_focus().map_err(|e| e.to_string())
}

/// Bring project view `label` forward in its window, as one `project_transition` (a detached review's
/// "Reattach", `review_window`).
pub(crate) async fn show_view(app: AppHandle, label: String) -> Result<(), String> {
    project_transition(app, move |app| {
        let view = app.get_webview(&label).ok_or("The project of this review is closed.")?;
        bring_view_forward(app, &view)
    }).await
}

impl ProjectWindows {
    /// The project registered to the calling webview, including an idle session. A detached review
    /// window answers for the project of the view that owns it.
    pub fn cwd_for(&self, view: &str) -> Option<String> {
        self.inner.lock().unwrap().cwd_of(view)
    }

    /// Reserve detached review window `label` for project view `owner`, or answer the window it already
    /// has; one lock for both (see `Inner::reserve_review`).
    pub(crate) fn reserve_review(&self, owner: &str, label: &str, can_comment: bool) -> Result<crate::review_window::Reservation, String> {
        self.inner.lock().unwrap().reserve_review(owner, label, can_comment)
    }

    /// Record whether project view `owner`'s session takes line comments now; returns the labels of
    /// its detached review windows, to tell them.
    pub(crate) fn set_review_comments(&self, owner: &str, can_comment: bool) -> Vec<String> {
        self.inner.lock().unwrap().reviews.set_can_comment(owner, can_comment)
    }

    /// The labels of project view `owner`'s detached review windows.
    pub(crate) fn reviews_owned_by(&self, owner: &str) -> Vec<String> {
        self.inner.lock().unwrap().reviews.owned_by(owner)
    }

    /// The owner of detached review window `label`, while it is registered.
    pub(crate) fn review_of(&self, label: &str) -> Option<crate::review_window::Detached> {
        self.inner.lock().unwrap().reviews.get(label).cloned()
    }

    /// Forget detached review window `label` (it is being closed).
    pub(crate) fn forget_review(&self, label: &str) {
        self.inner.lock().unwrap().reviews.remove(label);
    }

    fn snapshot(&self) -> Vec<ProjectState> {
        self.inner.lock().unwrap().snapshot()
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn with_session_observer(observer: fn(&AppHandle)) -> Self {
        Self { on_sessions_changed: Some(observer), ..Self::default() }
    }

    fn sessions_changed(&self, app: &AppHandle) {
        let _ = app.emit(LIVE_SESSIONS_EVENT, ());
        if let Some(observer) = self.on_sessions_changed { observer(app); }
    }

    pub fn broadcast(&self, app: &AppHandle) {
        let _ = app.emit(STATE_EVENT, self.snapshot());
        self.sessions_changed(app);
    }

    /// Whether `label` is the view its window shows.
    pub fn is_front(&self, label: &str) -> bool {
        self.inner.lock().unwrap().is_front(label)
    }

    /// The view `window` shows.
    pub fn front_of(&self, window: &str) -> Option<String> {
        self.inner.lock().unwrap().front_of(window)
    }
}

// ---- host windows and project views ----

/// Schedule the entire native transition so another activation or close cannot run between
/// showing its target, updating the front registry and hiding the previous view.
async fn project_transition<T: Send + 'static>(
    app: AppHandle,
    change: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    #[cfg(target_os = "macos")]
    {
        let (reply, mut result) = tauri::async_runtime::channel(1);
        let handle = app.clone();
        app.run_on_main_thread(move || { let _ = reply.try_send(change(&handle)); })
            .map_err(|error| error.to_string())?;
        result.recv().await.ok_or("The project window event loop stopped.")?
    }
    // In particular WebView2 requires child creation off the Windows UI thread.
    #[cfg(not(target_os = "macos"))]
    tauri::async_runtime::spawn_blocking(move || change(&app)).await.map_err(|error| error.to_string())?
}

/// The host window settings declared for `main` in tauri.conf.json, relabelled.
fn host_config(app: &AppHandle, label: &str) -> Result<WindowConfig, String> {
    let mut config = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == MAIN_WINDOW)
        .cloned()
        .ok_or("tauri.conf.json declares no `main` window")?;
    config.label = label.to_string();
    Ok(config)
}

fn build_host_window(app: &AppHandle, label: &str) -> Result<Window, String> {
    let config = host_config(app, label)?;
    WindowBuilder::from_config(app, &config).and_then(|b| b.build()).map_err(|e| e.to_string())
}

/// Add a project view for `cwd` (`None`: the welcome screen) to `window`, filling it and following
/// its size. It is registered, not yet in front: see `bring_to_front`.
fn add_view(app: &AppHandle, window: &Window, cwd: Option<String>) -> Result<Webview, String> {
    let state = app.state::<ProjectWindows>();
    let n = state.next_view.fetch_add(1, Ordering::SeqCst) + 1;
    let size = window.inner_size().map_err(|e| e.to_string())?;
    let label = format!("project-{n}");
    let mut inner = state.inner.lock().unwrap();
    if let Some(cwd) = cwd.as_deref() {
        if inner.removing.contains(cwd) {
            return Err("This project is being removed. Try opening it again when removal finishes.".into());
        }
        // Remote views carry a target identity only. They have no local panel or terminal root.
        if !cwd.starts_with("ssh:") {
            let root = panels::project_dir(cwd)?;
            app.state::<panels::PanelRoots>().set(&label, root);
        }
        app.state::<bridge::AppState>().set_pending_cwd(&label, cwd.to_owned());
    }
    // The project commands can arrive before add_child returns or React registers activity.
    inner.add(&label, window.label(), cwd);
    drop(inner);
    let builder = navigation_guarded(app, &label).auto_resize();
    match window.add_child(builder, PhysicalPosition::new(0, 0), size) {
        Ok(view) => Ok(view),
        Err(e) => {
            state.inner.lock().unwrap().remove(&label);
            app.state::<panels::PanelRoots>().remove(&label);
            app.state::<bridge::AppState>().view_closed(&label);
            Err(format!("Could not open the project view: {e}"))
        }
    }
}

fn navigation_guarded(app: &AppHandle, label: &str) -> WebviewBuilder<tauri::Wry> {
    crate::navigation::guard(WebviewBuilder::new(label, WebviewUrl::App("index.html".into())), crate::navigation::dev_url(app))
}

/// Build the `main` host window with a welcome view (app setup).
pub fn create_main_window(app: &AppHandle) -> Result<(), String> {
    let window = build_host_window(app, MAIN_WINDOW)?;
    let view = add_view(app, &window, None)?;
    bring_to_front(app, &window, &view)
}

/// A new host window showing `cwd`.
pub async fn open_in_new_window(app: AppHandle, cwd: String) -> Result<(), String> {
    project_transition(app, move |app| create_project_window(app, cwd)).await
}

fn create_project_window(app: &AppHandle, cwd: String) -> Result<(), String> {
    let n = app.state::<ProjectWindows>().next_window.fetch_add(1, Ordering::SeqCst) + 1;
    let window = build_host_window(app, &format!("window-{n}"))?;
    let view = match add_view(app, &window, Some(cwd)) {
        Ok(v) => v,
        Err(e) => {
            let _ = window.close();
            return Err(e);
        }
    };
    if let Err(error) = bring_to_front(app, &window, &view) {
        let _ = window.close();
        return Err(error);
    }
    broadcast(app);
    Ok(())
}

fn broadcast(app: &AppHandle) {
    app.state::<ProjectWindows>().broadcast(app);
}

/// Show `target` in `window` and hide the view it replaces (its keryx keeps running), with the
/// browser tabs of each following its project; the window's title becomes the target's.
fn bring_to_front(app: &AppHandle, window: &Window, target: &Webview) -> Result<(), String> {
    // A newly attached child can finish loading while its parent is occluded.
    // Apply the host's current content size on activation instead of relying
    // on the first native resize event to lay out the layer tree.
    let size = window.inner_size().map_err(|e| e.to_string())?;
    target.set_bounds(Rect { position: PhysicalPosition::new(0, 0).into(), size: size.into() })
        .map_err(|e| format!("Could not lay out the project view: {e}"))?;
    target.show().map_err(|e| format!("Could not show the project view: {e}"))?;
    let state = app.state::<ProjectWindows>();
    let (previous, title) = {
        let mut inner = state.inner.lock().unwrap();
        let previous = inner.set_front(target.label());
        let title = inner.by_label.get(target.label()).map(|e| e.title.clone()).unwrap_or_else(|| DEFAULT_TITLE.into());
        (previous, title)
    };
    // The previous project stays visible until the target has been shown.
    if let Some(prev) = &previous {
        if let Some(view) = app.get_webview(prev) {
            let _ = view.hide();
        }
        browser::apply_layout(app, prev);
    }
    browser::apply_layout(app, target.label());
    let _ = target.set_focus();
    let _ = window.set_title(&title);
    Ok(())
}

/// Rail and menu selections follow the same eviction and state notification rules.
fn activate_project(app: &AppHandle, window: &Window, target: &Webview) -> Result<(), String> {
    bring_to_front(app, window, target)?;
    let state = app.state::<ProjectWindows>();
    close_over_cap(app, &state);
    state.broadcast(app);
    Ok(())
}

/// Move hidden view `view` (and its browser tabs) into `window`, filling it.
fn move_view(app: &AppHandle, view: &Webview, window: &Window) -> Result<(), String> {
    view.reparent(window).map_err(|e| e.to_string())?;
    // bring_to_front recomputes the auto-resize ratios against the new window.
    app.state::<ProjectWindows>().inner.lock().unwrap().move_to(view.label(), window.label());
    // After the project view, so the tabs stay above it.
    browser::reparent_tabs(app, view.label(), window);
    Ok(())
}

/// Drop everything a project view owned. `close_tabs`: also close its browser tab views (false
/// when its window is destroyed and took them along).
fn release(app: &AppHandle, label: &str, close_tabs: bool) {
    // Never wait out the stop grace period here.
    app.state::<bridge::AppState>().view_closed(label);
    // The assistant chat's process is app-wide and keeps running; this view only stops driving it.
    app.state::<crate::assistant_chat::AssistantChat>().view_closed(app, label);
    // Unsent chat attachments of a closed view go with it; sent ones stay until the app exits.
    crate::images::release_view(app, label);
    app.state::<flows::watch::FlowWatchers>().stop_window(label);
    app.state::<pty::PtyManager>().close_window(label);
    app.state::<panels::PanelRoots>().remove(label);
    // The view's Chrome is a separate process: it stops whether or not the window took the tab views along.
    crate::chromium::engine::close_view(app, label);
    if close_tabs {
        browser::close_window(app, label);
    } else {
        app.state::<browser::Browsers>().forget_window(label);
    }
    app.state::<panel_mcp::PanelMcp>().forget_window(label);
    close_reviews_of(app, label);
}

/// Closing a project closes its detached review windows (change review AC17).
fn close_reviews_of(app: &AppHandle, owner: &str) {
    let doomed = app.state::<ProjectWindows>().inner.lock().unwrap().reviews.take_owned_by(owner);
    for label in doomed {
        crate::review_window::close_window(app, &label);
    }
}

/// Close one project view and stop its keryx; its window stays.
fn close_view(app: &AppHandle, label: &str) {
    if app.state::<ProjectWindows>().inner.lock().unwrap().remove(label).is_some() {
        release_and_close_view(app, label);
    }
}

fn release_and_close_view(app: &AppHandle, label: &str) {
    release(app, label, true);
    if let Some(view) = app.get_webview(label) {
        let _ = view.close();
    }
}

/// Choose and remove the views over the background cap; never the one driving the assistant chat (review r1 F-068).
/// Lock order: the chat's lock, then the registry's, held together so an attach cannot move the owner between the
/// read and the choice (review r3 highload F-002). The chat never takes the registry lock under its own, and the
/// registry lock is never held while the chat's is taken, so the order has no inverse.
fn evict_over_cap(chat: &crate::assistant_chat::AssistantChat, registry: &Mutex<Inner>, max: usize) -> Vec<String> {
    chat.with_owner(|owner| registry.lock().unwrap().take_over_cap(max, owner))
}

fn close_over_cap(app: &AppHandle, state: &ProjectWindows) {
    let doomed = evict_over_cap(&app.state::<crate::assistant_chat::AssistantChat>(), &state.inner, MAX_BACKGROUND);
    for label in doomed {
        release_and_close_view(app, &label);
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum CloseScope {
    Project,
    Window,
    Background,
}

const CANCEL_CLOSE: &str = "Cancel";
const KEEP_BACKGROUND: &str = "Leave in background";
const CLOSE_PROJECT: &str = "Close project";
const QUIT_APP: &str = "Quit Keryx";

async fn choose_close(app: AppHandle, window: Option<Window>, title: String, work: ExitWork, action: &'static str, background: bool) -> Result<MessageDialogResult, String> {
    if work.is_empty() {
        return Ok(MessageDialogResult::Custom(action.into()));
    }
    tauri::async_runtime::spawn_blocking(move || {
        // The first button has the default keyboard action.
        let buttons = if background {
            MessageDialogButtons::YesNoCancelCustom(CANCEL_CLOSE.into(), KEEP_BACKGROUND.into(), action.into())
        } else {
            MessageDialogButtons::OkCancelCustom(CANCEL_CLOSE.into(), action.into())
        };
        let dialog = app.dialog().message(work.warning()).title(title).kind(MessageDialogKind::Warning).buttons(buttons);
        match window {
            Some(window) => dialog.parent(&window).blocking_show_with_result(),
            None => dialog.blocking_show_with_result(),
        }
    }).await.map_err(|error| error.to_string())
}

async fn confirm_project_close(app: AppHandle, target: String, owner: Window, prompt_parent: Window, scope: CloseScope, work: Option<ExitWork>, removing: bool) -> Result<bool, String> {
    let state = app.state::<ProjectWindows>();
    let (summary, title) = {
        let mut inner = state.inner.lock().unwrap();
        let entry = inner.by_label.get_mut(&target).ok_or("This project is already closed.")?;
        if entry.closing {
            return Ok(false);
        }
        if let Some(work) = work {
            entry.work = work;
        }
        entry.closing = true;
        let project = entry.cwd.as_deref().and_then(|cwd| cwd.rsplit(['/', '\\']).find(|part| !part.is_empty()));
        let title = match project {
            Some(project) if removing => format!("Remove project {project}?"),
            Some(project) => format!("Close project {project}?"),
            None => "Close this window?".into(),
        };
        (entry.work, title)
    };
    let _closing = CloseGuard::after_marking(&state.inner, PendingClose::View(&target), || state.sessions_changed(&app));
    let answer = choose_close(app.clone(), Some(prompt_parent), title, summary, CLOSE_PROJECT, !removing && scope != CloseScope::Background).await;
    match answer {
        Ok(MessageDialogResult::Custom(action)) if action == CLOSE_PROJECT || action == KEEP_BACKGROUND => {
            let keep = action == KEEP_BACKGROUND;
            let app = app.clone();
            let target = target.clone();
            project_transition(app, move |app| finish_project_close(app, &target, &owner, scope, keep))
                .await.map(|_| !keep)
        }
        Ok(_) => Ok(false),
        Err(error) => Err(error),
    }
}

fn finish_project_close(app: &AppHandle, target: &str, window: &Window, scope: CloseScope, keep: bool) -> Result<(), String> {
    let state = app.state::<ProjectWindows>();
    let next = {
        let inner = state.inner.lock().unwrap();
        let entry = inner.by_label.get(target).ok_or("This project is already closed.")?;
        if entry.window != window.label() || inner.is_front(target) != (scope != CloseScope::Background) {
            return Err("The project moved while closing. Try again from its current window.".into());
        }
        let switching_from_ssh = scope == CloseScope::Project && entry.cwd.as_ref().is_some_and(|cwd| cwd.starts_with("ssh:"));
        if switching_from_ssh {
            inner.local_successor(window.label()).or_else(|| inner.successor(window.label(), target))
        } else {
            inner.successor(window.label(), target)
        }
    };
    if scope != CloseScope::Background {
        let successor = next.as_deref().and_then(|label| app.get_webview(label));
        if let Some(successor) = successor {
            bring_to_front(app, window, &successor)?;
        } else if keep || scope == CloseScope::Project {
            let welcome = add_view(app, window, None)?;
            if let Err(error) = bring_to_front(app, window, &welcome) {
                close_view(app, welcome.label());
                return Err(error);
            }
        } else {
            return window.destroy().map_err(|error| error.to_string());
        }
    }
    // Only the session's explicit Stop sends session/cancel. Teardown lets saved work be resumed.
    if !keep {
        close_view(app, target);
    }
    broadcast(app);
    Ok(())
}

/// Confirm the front view's work for the native close button and keyboard shortcut.
pub fn on_close_requested(app: &AppHandle, window: &Window, api: &CloseRequestApi) {
    let Some(closing) = app.state::<ProjectWindows>().front_of(window.label()) else { return };
    api.prevent_close();
    let app = app.clone();
    let window = window.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = confirm_project_close(app.clone(), closing, window.clone(), window.clone(), CloseScope::Window, None, false).await {
            app.dialog().message(error).title("Could not close the project").parent(&window).show(|_| {});
        }
    });
}

/// A menu Quit applies to the workspace in every window. No work can stay in a process that exits.
pub fn request_quit(app: &AppHandle) {
    request_exit_action(app, ExitAction::Quit);
}

#[cfg(target_os = "macos")]
pub(super) fn request_update(app: &AppHandle) {
    request_exit_action(app, ExitAction::Update);
}

#[derive(Clone, Copy)]
enum ExitAction {
    Quit,
    #[cfg(target_os = "macos")]
    Update,
}

fn request_exit_action(app: &AppHandle, action: ExitAction) {
    let state = app.state::<ProjectWindows>();
    if state.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    let work = state.inner.lock().unwrap().by_label.values().fold(ExitWork::default(), |summary, e| summary.combine(e.work));
    let window = app.windows().into_values().find(|window| window.is_focused().unwrap_or(false));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let (title, label) = match action {
            ExitAction::Quit => ("Quit Keryx?", QUIT_APP),
            #[cfg(target_os = "macos")]
            ExitAction::Update => ("Update and relaunch Keryx?", "Update and relaunch"),
        };
        let result = match choose_close(app.clone(), window, title.into(), work, label, false).await {
            Ok(MessageDialogResult::Custom(chosen)) if chosen == label => match action {
                ExitAction::Quit => { app.exit(0); return; }
                #[cfg(target_os = "macos")]
                ExitAction::Update => crate::appupdate::app_update_run(app.clone()).await,
            },
            Ok(_) => Ok(()),
            Err(error) => Err(error),
        };
        if let Err(error) = result {
            app.dialog().message(error).title(label).show(|_| {});
        }
        app.state::<ProjectWindows>().quitting.store(false, Ordering::SeqCst);
    });
}

pub fn has_exit_work(app: &AppHandle) -> bool {
    app.state::<ProjectWindows>().inner.lock().unwrap().by_label.values().any(|entry| !entry.work.is_empty())
}

/// A host window is gone, and every project view in it.
pub fn on_window_destroyed(app: &AppHandle, window: &str) {
    let state = app.state::<ProjectWindows>();
    let (labels, review) = {
        let mut inner = state.inner.lock().unwrap();
        inner.destroyed_window(window)
    };
    // A detached review window closed on its own (its close button).
    if review {
        app.state::<panels::PanelRoots>().remove(window);
    }
    for label in labels {
        release(app, &label, false);
    }
    broadcast(app);
}

// ---- commands ----

/// The project this view shows (`None` once it shows none, e.g. back on the welcome screen).
#[tauri::command]
pub fn project_register(app: AppHandle, webview: Webview, state: State<'_, ProjectWindows>, cwd: Option<String>, registration: Option<String>) {
    let orphaned = {
        let mut inner = state.inner.lock().unwrap();
        let cwd = cwd.filter(|c| !c.is_empty());
        let Some(e) = inner.by_label.get_mut(webview.label()) else { return };
        let opened = cwd.is_some();
        let moved = e.cwd != cwd;
        e.register(cwd, registration);
        if opened {
            inner.touch(webview.label());
        }
        // A view that now shows another project (or none) no longer owns the review windows of the old one.
        inner.take_reviews_if_moved(webview.label(), moved)
    };
    for label in orphaned {
        crate::review_window::close_window(&app, &label);
    }
    state.broadcast(&app);
}

/// Changes that affect quit, close, or eviction bypass the session menu's delivery queue.
#[tauri::command]
pub fn project_exit_work(app: AppHandle, webview: Webview, state: State<'_, ProjectWindows>,
    registration: String, revision: u64, activity: String, work: ExitWork) {
    let changed = state.inner.lock().unwrap().by_label.get_mut(webview.label())
        .is_some_and(|e| e.update_work(&registration, revision, &activity, work));
    if changed { state.broadcast(&app); }
}

#[tauri::command]
pub fn project_activity(app: AppHandle, webview: Webview, activity: Option<String>,
    work: Option<ExitWork>, sessions: Option<Vec<ActiveSession>>, registration: Option<String>, revision: Option<u64>) {
    let state = app.state::<ProjectWindows>();
    let (activity_changed, marked) = {
        let mut inner = state.inner.lock().unwrap();
        let Some(e) = inner.by_label.get_mut(webview.label()) else { return };
        // A turn ends when its session leaves this view's rows: compare with the rows they replace.
        let before = e.sessions.clone();
        let sessions = sessions.unwrap_or_default();
        let activity_changed = if let (Some(registration), Some(revision)) = (&registration, revision) {
            if !e.update_sessions(registration, revision, sessions) { return; }
            false
        } else {
            // Older webviews report rail activity and exit work together.
            if e.registration.is_some() || registration.is_some() { return; }
            let Some(activity) = activity else { return };
            if let Some(work) = work { e.work = work; }
            let next = normalize_activity(&activity);
            let changed = e.activity != next;
            if !changed && e.sessions == sessions { return; }
            e.activity = next.to_owned();
            e.sessions = sessions;
            changed
        };
        (activity_changed, inner.note_turn_ends(webview.label(), &before))
    };
    // A new "Not viewed" mark goes out with `projects://state`; the tray reads only the rows.
    if activity_changed || marked { state.broadcast(&app); } else { state.sessions_changed(&app); }
}

#[tauri::command]
pub async fn project_request_close(app: AppHandle, webview: Webview, work: ExitWork) -> Result<(), String> {
    let window = webview.window();
    confirm_project_close(app, webview.label().into(), window.clone(), window, CloseScope::Project, Some(work), false).await.map(|_| ())
}

#[tauri::command]
pub async fn project_request_background_close(app: AppHandle, webview: Webview, cwd: String) -> Result<(), String> {
    let target = app.state::<ProjectWindows>().inner.lock().unwrap().background_view(&cwd)?;
    let owner = app.get_webview(&target).ok_or("This project is already closed.")?.window();
    confirm_project_close(app, target, owner, webview.window(), CloseScope::Background, None, false).await.map(|_| ())
}

/// Stop the registered view before forgetting its catalog entry. The folder and any
/// saved sessions remain on disk. Refuse ambiguous multi-window removals.
#[tauri::command]
pub async fn project_remove(app: AppHandle, webview: Webview, cwd: String) -> Result<bool, String> {
    let state = app.state::<ProjectWindows>();
    let active = {
        let mut inner = state.inner.lock().unwrap();
        if inner.removing.contains(&cwd) { return Ok(false); }
        let mut views = inner.by_label.iter().filter(|(_, entry)| entry.cwd.as_deref() == Some(&cwd));
        let active = views.next().map(|(label, _)| {
            let scope = if inner.is_front(label) { CloseScope::Project } else { CloseScope::Background };
            (label.clone(), scope)
        });
        if views.next().is_some() {
            return Err("This project is open in more than one window. Close the other copies, then try again.".into());
        }
        inner.removing.insert(cwd.clone());
        active
    };
    let _removal = CloseGuard::after_marking(&state.inner, PendingClose::CatalogRemoval(&cwd), || state.sessions_changed(&app));
    if let Some((target, scope)) = active {
        let owner = app.get_webview(&target).ok_or("The project closed. Try removal again.")?.window();
        if !confirm_project_close(app.clone(), target, owner, webview.window(), scope, None, true).await? {
            return Ok(false);
        }
    }
    crate::settings::change_project_catalog(app.clone(), cwd.clone(), true).await?;
    Ok(true)
}

/// The window title this view wants; applied while it is in front, and again whenever it comes back.
#[tauri::command]
pub fn project_title(webview: Webview, state: State<'_, ProjectWindows>, title: String) -> Result<(), String> {
    let front = {
        let mut inner = state.inner.lock().unwrap();
        let Some(e) = inner.by_label.get_mut(webview.label()) else { return Ok(()) };
        e.title = title.clone();
        inner.is_front(webview.label())
    };
    if front {
        webview.window().set_title(&title).map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// Every live project, for a view that just opened.
#[tauri::command]
pub fn projects_state(state: State<'_, ProjectWindows>) -> Vec<ProjectState> {
    state.snapshot()
}

/// A disconnect returns to a live local project. Without one, the caller displays Welcome.
#[tauri::command]
pub async fn project_return_local(app: AppHandle, webview: Webview) -> Result<(), String> {
    switch_project(app, webview, None, false).await
}

/// Show project `cwd` in this view's window in its place: the view already running it, or a new
/// one. A project in front of another window is brought forward there instead.
#[tauri::command]
pub async fn project_switch(app: AppHandle, webview: Webview, cwd: String, open_settings: Option<bool>) -> Result<(), String> {
    switch_project(app, webview, Some(cwd), open_settings.unwrap_or(false)).await
}

async fn switch_project(app: AppHandle, webview: Webview, cwd: Option<String>, open_settings: bool) -> Result<(), String> {
    let switched = project_transition(app.clone(), move |app| {
        let target = cwd.or_else(|| {
            let window = webview.window();
            app.state::<ProjectWindows>().inner.lock().unwrap().last_local(window.label())
        });
        let Some(target) = target else { return Ok(None) };
        let (changed, _) = switch_project_view(app, &webview, &target, open_settings)?;
        Ok(changed.then_some(target))
    }).await?;
    if let Some(cwd) = switched {
        restore_to_catalog(app, cwd).await?;
    }
    Ok(())
}

async fn restore_to_catalog(app: AppHandle, cwd: String) -> Result<(), String> {
    if crate::settings::load_settings(&app).removed_projects.contains(&cwd) {
        crate::settings::change_project_catalog(app, cwd, false).await?;
    }
    Ok(())
}

/// The assistant chat's `send_to_project` (see `assistant_chat`): show `project` from the view that
/// drives the chat, exactly as a rail switch from that view would (a project in front of another
/// window is brought forward there; otherwise it takes the owner's window, opened when closed), and
/// return the label of the project view now showing it. The owner's own project is not switched to:
/// its view already shows it, and a switch would open a second view (and a second keryx) of it. That
/// view is brought forward when another project hides it, so the operator sees the text land (review
/// r2 F-008). The check runs inside the transition, so no other switch lands between it and the change.
pub(crate) async fn show_project_for_assistant(app: AppHandle, owner: Webview, project: String) -> Result<String, String> {
    let identity = open_identity(&app, &project);
    let (changed, label, cwd) = project_transition(app.clone(), move |app| {
        let own = app.state::<ProjectWindows>().inner.lock().unwrap().own_view(owner.label(), &identity);
        let (changed, label) = match own_action(own) {
            OwnAction::Touch => {
                app.state::<ProjectWindows>().inner.lock().unwrap().touch(owner.label());
                (false, owner.label().to_owned())
            }
            OwnAction::Activate => {
                activate_project(app, &owner.window(), &owner)?;
                (false, owner.label().to_owned())
            }
            OwnAction::Switch => switch_project_view(app, &owner, &identity, false)?,
        };
        Ok((changed, label, identity))
    }).await?;
    if changed {
        restore_to_catalog(app, cwd).await?;
    }
    Ok(label)
}

/// The assistant chat's ask or stop (see `assistant_chat`): the label of the local project view that already shows
/// `project`, or None when no view shows it. Nothing is opened, switched or brought forward: an ask or a stop reaches
/// only a session that runs, and the operator's screen does not change.
pub(crate) fn open_view_for_assistant(app: &AppHandle, project: &str) -> Option<String> {
    let identity = open_identity(app, project);
    let label = app.state::<ProjectWindows>().inner.lock().unwrap().label_of(&identity, "")?;
    app.get_webview(&label).map(|_| label)
}

/// The identity a project path is open under, when a local view shows the same folder under another
/// spelling (a symlink, a trailing slash); else the folder's canonical path.
fn open_identity(app: &AppHandle, project: &str) -> String {
    let open: Vec<String> = app.state::<ProjectWindows>().inner.lock().unwrap().by_label.values()
        .filter_map(|entry| entry.cwd.clone())
        .filter(|cwd| !cwd.starts_with("ssh:"))
        .collect();
    same_folder(project, &open, |path| std::fs::canonicalize(path).ok())
}

fn same_folder(project: &str, open: &[String], canonical: impl Fn(&str) -> Option<std::path::PathBuf>) -> String {
    if open.iter().any(|cwd| cwd == project) {
        return project.to_owned();
    }
    let Some(wanted) = canonical(project) else { return project.to_owned() };
    open.iter()
        .find(|cwd| canonical(cwd).as_ref() == Some(&wanted))
        .cloned()
        .unwrap_or_else(|| wanted.display().to_string())
}

/// Returns whether the window changed, and the label of the view showing `cwd`.
fn switch_project_view(app: &AppHandle, webview: &Webview, cwd: &str, open_settings: bool) -> Result<(bool, String), String> {
    let state = app.state::<ProjectWindows>();
    let window = webview.window();
    let existing = {
        let inner = state.inner.lock().unwrap();
        if !inner.by_label.contains_key(webview.label()) { return Err("This project is already closed.".into()); }
        if inner.removing.contains(cwd) { return Err("This project is being removed. Try again shortly.".into()); }
        inner
            .label_of(cwd, webview.label())
            .and_then(|l| inner.by_label.get(&l).map(|e| (l.clone(), inner.is_front(&l), e.window.clone())))
    };
    let existing = existing.and_then(|(l, front, win)| app.get_webview(&l).map(|v| (v, front, win)));
    let target = match existing {
        // On screen in a window of its own: bring that window forward.
        Some((view, true, win)) => {
            if let Some(w) = app.get_window(&win) {
                let _ = w.unminimize();
                w.set_focus().map_err(|e| e.to_string())?;
            }
            let _ = view.set_focus();
            state.inner.lock().unwrap().touch(view.label());
            request_sessions_view(app, view.label());
            if open_settings { request_settings(app, view.label()); }
            return Ok((false, view.label().to_owned()));
        }
        Some((view, false, win)) if win == window.label() => view,
        // In the background of another window: it moves here.
        Some((view, false, _)) => {
            move_view(app, &view, &window)?;
            view
        }
        None => add_view(app, &window, Some(cwd.to_owned()))?,
    };
    activate_project(app, &window, &target)?;
    request_sessions_view(app, target.label());
    if open_settings { request_settings(app, target.label()); }
    Ok((true, target.label().to_owned()))
}

/// Event a project view gets when a switch brings it forward: the Assistant is its own destination, opened
/// only by its rail button, so a view left on it shows the project's sessions again (see `watchNativeShowSessions`).
const SHOW_SESSIONS_EVENT: &str = "projects://show-sessions";

fn request_sessions_view(app: &AppHandle, label: &str) {
    let _ = app.emit_to(EventTarget::webview(label), SHOW_SESSIONS_EVENT, ());
}

fn request_settings(app: &AppHandle, label: &str) {
    let state = app.state::<ProjectWindows>();
    if let Some(entry) = state.inner.lock().unwrap().by_label.get_mut(label) {
        entry.open_settings = true;
    }
    let _ = app.emit_to(EventTarget::webview(label), "projects://open-settings", ());
}

/// Every session with live work, across all windows. A view re-reads it on each `LIVE_SESSIONS_EVENT`.
#[tauri::command]
pub fn project_live_sessions(state: State<'_, ProjectWindows>) -> Vec<LiveSession> {
    state.inner.lock().unwrap().live_sessions()
}

/// Longest session id a view may pass on.
const MAX_SESSION_ID: usize = 200;

/// Show session `session_id` of local project `project` in its own project view, opened when it is closed. Returns true
/// when the calling view shows that project: it then opens the session itself. The target view takes the session with
/// `project_take_session`, on `TAKE_SESSION_EVENT` or when its page is ready.
#[tauri::command]
pub async fn project_open_session(app: AppHandle, webview: Webview, project: String, session_id: String) -> Result<bool, String> {
    if session_id.is_empty() || session_id.len() > MAX_SESSION_ID || session_id.chars().any(char::is_control) {
        return Err("That is not a session id.".into());
    }
    if !std::path::Path::new(&project).is_absolute() {
        return Err("That is not a project folder.".into());
    }
    let identity = open_identity(&app, &project);
    let target = identity.clone();
    let opened = project_transition(app.clone(), move |app| {
        let state = app.state::<ProjectWindows>();
        let own = state.inner.lock().unwrap().own_view(webview.label(), &target);
        if own != OwnView::Elsewhere { return Ok(None) }
        let (changed, label) = switch_project_view(app, &webview, &target, false)?;
        state.inner.lock().unwrap().ask_session(&label, &session_id);
        let _ = app.emit_to(EventTarget::webview(&label), TAKE_SESSION_EVENT, ());
        Ok(Some(changed))
    }).await?;
    if opened == Some(true) {
        restore_to_catalog(app, identity).await?;
    }
    Ok(opened.is_none())
}

/// A session waits for this view in `project_take_session`.
const TAKE_SESSION_EVENT: &str = "projects://take-session";

/// The session another view asked this one to show, if any; given once.
#[tauri::command]
pub fn project_take_session(webview: Webview, state: State<'_, ProjectWindows>) -> Option<String> {
    state.inner.lock().unwrap().take_session(webview.label())
}

#[tauri::command]
pub fn project_take_settings(webview: Webview, state: State<'_, ProjectWindows>) -> bool {
    state.inner.lock().unwrap().by_label.get_mut(webview.label())
        .is_some_and(|entry| std::mem::take(&mut entry.open_settings))
}

// ---- change review R8: "Not viewed" and "Next to check" (signatures only; lane N1 fills them) ----
//
// "Not viewed" is kept here beside `SessionStatus`, in memory for every window, and is lost on
// restart (spec keryx-desktop-change-review §3, §7). The tray badge does not count it.

/// Why [`attention_next`] offers a session.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum AttentionReason {
    /// A question or permission waits for the user (the statuses the tray badge counts).
    Waiting,
    /// Its turn ended while it was not shown, and it has not been shown since.
    NotViewed,
}

/// The session [`attention_next`] chose.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AttentionTarget {
    /// Native project identity (`ssh:<host>:<path>` for an SSH project).
    pub project: String,
    pub session_id: String,
    pub title: String,
    pub reason: AttentionReason,
    /// `true`: the calling view shows this project and opens the session itself. `false`: the host
    /// has brought the window holding the project forward and told that view to open the session
    /// with the existing `projects://open-session` event (payload: the session id), as the session
    /// menu does in `open_menu_session`.
    pub here: bool,
}

/// One session carrying the "Not viewed" mark.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NotViewedSession {
    /// Native project identity (`ssh:<host>:<path>` for an SSH project).
    pub project: String,
    pub session_id: String,
}

/// "Next to check" (⌘J, spec R8/AC9) across all windows: waiting sessions first, then "Not viewed"
/// ones, oldest first. `None` when nothing needs checking; the view then shows "Nothing to check".
///
/// Async so that bringing another view forward runs as one `project_transition`, like a rail switch.
#[tauri::command]
pub async fn attention_next(app: AppHandle, webview: Webview) -> Result<Option<AttentionTarget>, String> {
    let caller = webview.label().to_owned();
    project_transition(app, move |app| {
        let next = app.state::<ProjectWindows>().inner.lock().unwrap().attention_next(&caller);
        let Some(Attention { target, view }) = next else { return Ok(None) };
        if !target.here {
            let view = app.get_webview(&view).ok_or("The project of that session closed. Try again.")?;
            open_session_in(app, &view, &target.session_id)?;
        }
        Ok(Some(target))
    }).await
}

/// The calling view now shows session `session_id` (`sessionId` in the invoke arguments) of its
/// project: its "Not viewed" mark is cleared. An empty id: the view shows no session. While the view
/// is hidden the mark stays until the view comes back in front.
#[tauri::command]
pub fn session_shown(app: AppHandle, webview: Webview, state: State<'_, ProjectWindows>, session_id: String) -> Result<(), String> {
    let cleared = state.inner.lock().unwrap().show_session(webview.label(), &session_id);
    if cleared { state.broadcast(&app); }
    Ok(())
}

/// The calling view's session `session_id` (`sessionId` in the invoke arguments) no longer exists (trashed) or
/// could not be shown for "Next to check": its "Not viewed" mark is dropped so the ⌘J walk does not stay on it.
#[tauri::command]
pub fn session_forgotten(app: AppHandle, webview: Webview, state: State<'_, ProjectWindows>, session_id: String) -> Result<(), String> {
    let removed = state.inner.lock().unwrap().forget_session(webview.label(), &session_id);
    if removed { state.broadcast(&app); }
    Ok(())
}

/// Every session with the "Not viewed" mark, across all windows, oldest first: the session list
/// shows the mark from it. A view reads it when it opens and again on every `projects://state`
/// broadcast (`STATE_EVENT`), which N1 sends whenever a mark is set or cleared; no other event.
#[tauri::command]
pub fn not_viewed_list(state: State<'_, ProjectWindows>) -> Result<Vec<NotViewedSession>, String> {
    Ok(state.inner.lock().unwrap().not_viewed_list())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// (label, window, cwd ("" = none), activity, shown)
    fn inner(entries: &[(&str, &str, &str, &str, u64)], front: &[(&str, &str)]) -> Inner {
        let mut i = Inner::default();
        for (label, window, cwd, activity, shown) in entries {
            i.by_label.insert(
                (*label).into(),
                Entry {
                    window: (*window).into(),
                    cwd: (!cwd.is_empty()).then(|| (*cwd).to_string()),
                    activity: (*activity).into(),
                    work: ExitWork::default(),
                    registration: None, work_revision: 0, menu_revision: 0,
                    sessions: Vec::new(),
                    closing: false,
                    open_settings: false,
                    open_session: None,
                    shown: *shown,
                    title: DEFAULT_TITLE.into(),
                    showing: None,
                },
            );
        }
        for (window, label) in front {
            i.front.insert((*window).into(), (*label).into());
        }
        i.seq = 100;
        i
    }

    #[test]
    fn live_sessions_of_every_view_are_listed_most_urgent_first() {
        let mut i = inner(&[("a", "main", "/work/shop", "busy", 1), ("b", "main", "/work/api", "action", 2), ("w", "main", "", "idle", 3)], &[("main", "a")]);
        let row = |id: &str, status| ActiveSession { id: id.into(), title: "t".into(), status };
        i.by_label.get_mut("a").unwrap().sessions = vec![row("s1", SessionStatus::Working)];
        i.by_label.get_mut("b").unwrap().sessions = vec![row("s2", SessionStatus::Background), row("s3", SessionStatus::Permission)];
        let ids = |i: &Inner| i.live_sessions().into_iter().map(|s| s.session_id).collect::<Vec<_>>();
        assert_eq!(ids(&i), ["s3", "s1", "s2"]);
        assert_eq!(
            serde_json::to_value(&i.live_sessions()[0]).unwrap(),
            serde_json::json!({ "project": "/work/api", "sessionId": "s3", "status": "permission" })
        );
        i.by_label.get_mut("b").unwrap().closing = true;
        assert_eq!(ids(&i), ["s1"]);
    }

    #[test]
    fn a_session_asked_of_a_view_is_kept_for_its_page_and_given_once() {
        let mut i = inner(&[("a", "main", "/work/shop", "idle", 1)], &[("main", "a")]);
        i.ask_session("a", "s1");
        i.ask_session("a", "s2");
        // The page of a view just opened registers its project first.
        i.by_label.get_mut("a").unwrap().register(Some("/work/shop".into()), Some("r1".into()));
        assert_eq!(i.take_session("a").as_deref(), Some("s2"));
        assert_eq!(i.take_session("a"), None);
        i.ask_session("gone", "s3");
        assert_eq!(i.take_session("gone"), None);
    }

    fn strings(v: &[&str]) -> Vec<String> {
        v.iter().map(|s| s.to_string()).collect()
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn project_activity_decodes_combined_input_and_updates_the_menu_when_one_request_clears() {
        let mut state = inner(&[("view", "win", "/p", "busy", 1)], &[]);
        state.by_label.get_mut("view").unwrap().register(Some("/p".into()), Some("current".into()));
        for (revision, wire, expected) in [
            (1, "questionAndPermission", SessionStatus::QuestionAndPermission),
            (2, "question", SessionStatus::Question),
            (3, "working", SessionStatus::Working),
        ] {
            let sessions = serde_json::from_value(serde_json::json!([
                { "id": "one", "title": "Build", "status": wire }
            ])).unwrap();
            assert!(state.by_label.get_mut("view").unwrap().update_sessions("current", revision, sessions));
            let rows = state.menu_sessions();
            assert_eq!(rows.len(), 1);
            assert_eq!(rows[0].status, expected);
        }
    }

    #[test]
    fn stale_work_and_menu_reports_cannot_erase_work_or_allow_eviction() {
        let mut i = inner(&[("view", "win", "/p", "idle", 1)], &[]);
        let entry = i.by_label.get_mut("view").unwrap();
        entry.register(Some("/p".into()), Some("current".into()));
        let work = ExitWork { drafts: 1, ..Default::default() };
        // Rail activity remains idle while a draft starts protecting this view.
        assert!(!entry.update_work("current", 2, "idle", work));
        assert!(!entry.update_work("current", 1, "idle", ExitWork::default()));
        let rows = vec![ActiveSession { id: "s".into(), title: "Latest".into(), status: SessionStatus::Working }];
        assert!(entry.update_sessions("current", 2, rows.clone()));
        assert!(!entry.update_sessions("current", 1, Vec::new()));
        assert_eq!(entry.sessions, rows);
        assert_eq!(entry.work, work);
        assert!(i.take_over_cap(0, None).is_empty());
    }

    #[test]
    fn registration_fences_late_reports_even_when_reopening_the_same_project() {
        let mut i = inner(&[("view", "win", "/p", "idle", 1)], &[]);
        let entry = i.by_label.get_mut("view").unwrap();
        entry.register(Some("/p".into()), Some("first".into()));
        let work = ExitWork { active_turns: 1, ..Default::default() };
        assert!(entry.update_work("first", 7, "busy", work));
        entry.register(Some("/p".into()), Some("reopened".into()));
        assert_eq!(entry.work, work);
        assert!(!entry.update_work("first", 9, "idle", ExitWork::default()));
        assert_eq!(entry.work, work);
        assert!(entry.update_work("reopened", 1, "idle", ExitWork::default()));
        let row = ActiveSession { id: "s".into(), title: "Previous".into(), status: SessionStatus::Waiting };
        assert!(entry.update_sessions("reopened", 1, vec![row.clone()]));
        entry.register(Some("/replacement".into()), Some("new".into()));
        assert!(entry.sessions.is_empty());
        assert!(!entry.update_sessions("reopened", 2, vec![row]));
        assert!(!entry.update_work("reopened", 2, "busy", work));
        assert!(entry.work.is_empty());
        assert!(entry.sessions.is_empty());
    }

    #[test]
    fn finds_the_most_recent_view_of_a_project_but_not_the_caller() {
        let i = inner(
            &[("a", "w", "/p", "idle", 1), ("b", "w", "/p", "idle", 5), ("c", "w", "/q", "idle", 9), ("d", "w", "", "idle", 20)],
            &[],
        );
        assert_eq!(i.label_of("/p", "x").as_deref(), Some("b"));
        assert_eq!(i.label_of("/p", "b").as_deref(), Some("a"));
        assert_eq!(i.label_of("/none", "x"), None);
        assert_eq!(i.label_of("", "x"), None, "the welcome screen is no project");
    }

    #[test]
    fn disconnect_prefers_the_last_local_project_of_the_same_window() {
        let mut i = inner(&[
            ("welcome", "here", "", "idle", 12),
            ("ssh", "here", "ssh:dev:/src", "busy", 11),
            ("previous", "here", "/previous", "busy", 7),
            ("older", "here", "/older", "idle", 3),
            ("elsewhere", "other", "/elsewhere", "idle", 10),
        ], &[("here", "ssh"), ("other", "elsewhere")]);
        assert_eq!(i.last_local("here").as_deref(), Some("/previous"));
        i.remove("previous");
        i.remove("older");
        assert_eq!(i.last_local("here").as_deref(), Some("/elsewhere"));
        i.remove("elsewhere");
        assert_eq!(i.last_local("here"), None);
    }

    #[test]
    fn touching_moves_a_view_to_most_recent() {
        let mut i = inner(&[("a", "w", "/p", "idle", 1), ("b", "w", "/q", "idle", 5)], &[]);
        i.touch("a");
        assert!(i.by_label["a"].shown > i.by_label["b"].shown);
    }

    #[test]
    fn one_view_in_front_per_window() {
        let mut i = inner(&[("a", "w1", "/a", "idle", 1), ("b", "w1", "/b", "idle", 2), ("c", "w2", "/c", "idle", 3)], &[]);
        assert_eq!(i.set_front("a"), None);
        assert_eq!(i.set_front("c"), None, "another window has its own front");
        assert_eq!(i.set_front("b").as_deref(), Some("a"));
        assert_eq!(i.set_front("b"), None, "bringing the front view forward replaces nothing");
        assert!(i.is_front("b") && i.is_front("c") && !i.is_front("a"));
        assert_eq!(i.hidden(), strings(&["a"]));
        assert!(i.by_label["b"].shown > i.by_label["c"].shown);
        assert_eq!(i.set_front("missing"), None);
    }

    #[test]
    fn over_cap_closes_only_idle_background_projects_oldest_first() {
        let i = inner(
            &[("a", "w", "/a", "idle", 1), ("b", "w", "/b", "busy", 2), ("c", "w", "/c", "idle", 3), ("d", "w", "/d", "action", 4), ("e", "w", "/e", "idle", 5)],
            &[],
        );
        let hidden = strings(&["a", "b", "c", "d", "e"]);
        assert_eq!(i.over_cap(&hidden, 3, None), strings(&["a", "c"]));
        assert!(i.over_cap(&hidden, 5, None).is_empty());
        // Busy and waiting projects are never closed, even over the cap.
        assert_eq!(i.over_cap(&hidden, 0, None), strings(&["a", "c", "e"]));
    }

    #[test]
    fn background_cap_protects_drafts_queues_and_open_close_prompt() {
        let mut i = inner(&[
            ("draft", "w", "/draft", "idle", 1), ("queue", "w", "/queue", "idle", 2),
            ("prompt", "w", "/prompt", "idle", 3), ("idle", "w", "/idle", "idle", 4),
        ], &[]);
        i.by_label.get_mut("draft").unwrap().work.drafts = 1;
        i.by_label.get_mut("queue").unwrap().work.queued_messages = 1;
        i.by_label.get_mut("prompt").unwrap().closing = true;
        assert_eq!(i.over_cap(&i.hidden(), 0, None), strings(&["idle"]));
    }

    #[test]
    fn background_close_targets_only_an_unambiguous_hidden_view() {
        let mut i = inner(&[
            ("here", "w1", "/p", "idle", 1), ("other", "w2", "/p", "busy", 2),
            ("welcome", "w2", "", "idle", 3),
        ], &[("w1", "here"), ("w2", "welcome")]);
        assert_eq!(i.background_view("/p").as_deref(), Ok("other"));
        i.set_front("other");
        assert!(i.background_view("/p").is_err());
        i.set_front("welcome");
        i.add("third", "w3", Some("/p".into()));
        assert!(i.background_view("/p").is_err());
    }

    #[test]
    fn the_cap_counts_hidden_views_of_every_window() {
        let i = inner(
            &[("a", "w1", "/a", "idle", 1), ("b", "w1", "/b", "idle", 2), ("c", "w2", "/c", "idle", 3), ("d", "w2", "/d", "idle", 4)],
            &[("w1", "b"), ("w2", "d")],
        );
        let hidden = i.hidden();
        assert_eq!(hidden, strings(&["a", "c"]));
        assert_eq!(i.over_cap(&hidden, 1, None), strings(&["a"]));
    }

    #[test]
    fn activating_a_busy_background_project_reclaims_only_idle_overflow() {
        let mut i = inner(&[
            ("front", "main", "/front", "busy", 5),
            ("selected", "main", "/selected", "action", 3),
            ("finished", "main", "/finished", "idle", 2),
            ("working", "main", "/working", "busy", 1),
        ], &[("main", "front")]);
        i.set_front("selected");
        assert_eq!(i.take_over_cap(2, None), strings(&["finished"]));
        assert_eq!(i.hidden(), strings(&["front", "working"]));
        assert!(i.is_front("selected"));
        assert!(i.take_over_cap(2, None).is_empty());
    }

    #[test]
    fn the_successor_is_the_most_recent_hidden_view_of_the_same_window() {
        let i = inner(
            &[("a", "w1", "/a", "busy", 1), ("b", "w1", "/b", "idle", 3), ("c", "w1", "/c", "idle", 9), ("d", "w2", "/d", "idle", 10), ("e", "w2", "/e", "idle", 11)],
            &[("w1", "c"), ("w2", "e")],
        );
        assert_eq!(i.successor("w1", "c").as_deref(), Some("b"));
        assert_eq!(i.successor("w2", "e").as_deref(), Some("d"), "never a view of another window");
        let alone = inner(&[("a", "w1", "/a", "idle", 1), ("b", "w2", "/b", "idle", 2)], &[("w1", "a"), ("w2", "b")]);
        assert_eq!(alone.successor("w1", "a"), None, "the last view closes the window");
    }

    #[test]
    fn removing_the_front_view_leaves_its_window_without_one() {
        let mut i = inner(&[("a", "w1", "/a", "idle", 1), ("b", "w1", "/b", "idle", 2)], &[("w1", "b")]);
        assert!(i.remove("b").is_some());
        assert_eq!(i.front_of("w1"), None);
        assert!(i.remove("b").is_none());
        assert!(i.remove("a").is_some());
        assert!(i.by_label.is_empty());
    }

    #[test]
    fn a_destroyed_window_takes_all_its_views_along() {
        let mut i = inner(
            &[("a", "w1", "/a", "idle", 1), ("b", "w1", "", "idle", 2), ("c", "w2", "/c", "idle", 3)],
            &[("w1", "b"), ("w2", "c")],
        );
        assert_eq!(i.remove_window("w1"), strings(&["a", "b"]));
        assert_eq!(i.by_label.keys().cloned().collect::<Vec<_>>(), strings(&["c"]));
        assert_eq!(i.front_of("w1"), None);
        assert_eq!(i.front_of("w2").as_deref(), Some("c"));
    }

    #[test]
    fn a_moved_view_belongs_to_its_new_window() {
        let mut i = inner(&[("a", "w1", "/a", "idle", 1), ("b", "w1", "/b", "idle", 2), ("c", "w2", "/c", "idle", 3)], &[("w1", "b"), ("w2", "c")]);
        i.move_to("a", "w2");
        assert_eq!(i.by_label["a"].window, "w2");
        assert_eq!(i.set_front("a").as_deref(), Some("c"));
        assert_eq!(i.front_of("w1").as_deref(), Some("b"), "the old window keeps its own front");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn menu_sessions_include_hidden_projects_and_drop_finished_or_closed_sessions() {
        let mut state = inner(&[
            ("local", "main", "/work/client", "busy", 1),
            ("remote", "main", "ssh:dev:/srv/client", "action", 2),
        ], &[("main", "local")]);
        let session = |status| ActiveSession { id: "same-id".into(), title: "Build".into(), status };
        state.by_label.get_mut("local").unwrap().sessions.push(session(SessionStatus::Background));
        state.by_label.get_mut("remote").unwrap().sessions.push(session(SessionStatus::Waiting));
        let rows = state.menu_sessions();
        assert_eq!(rows.len(), 2);
        assert_eq!((&*rows[0].project, &rows[0].target, rows[0].status), ("ssh:dev:/srv/client", &MenuTarget::Desktop("remote".into()), SessionStatus::Waiting));
        assert_eq!((&*rows[1].project, &rows[1].target), ("/work/client", &MenuTarget::Desktop("local".into())));
        assert!(state.has_menu_session("remote", "same-id"));
        assert!(!state.has_menu_session("remote", "finished"));
        state.by_label.get_mut("remote").unwrap().sessions.clear();
        assert_eq!(state.menu_sessions(), rows[1..]);
        state.remove_window("main");
        assert!(state.menu_sessions().is_empty());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn closing_and_removing_refresh_the_menu_until_both_are_cancelled() {
        let mut registry = inner(&[("view", "main", "/p", "action", 1)], &[("main", "view")]);
        registry.by_label.get_mut("view").unwrap().sessions.push(ActiveSession {
            id: "s".into(), title: "Build".into(), status: SessionStatus::Waiting,
        });
        let registry = Mutex::new(registry);
        let visible = std::cell::RefCell::new(Vec::new());
        let refresh = || {
            let inner = registry.try_lock().expect("the menu must be able to read the registry");
            let listed = !inner.menu_sessions().is_empty();
            assert_eq!(listed, inner.has_menu_session("view", "s"));
            visible.borrow_mut().push(listed);
        };

        registry.lock().unwrap().by_label.get_mut("view").unwrap().closing = true;
        let close = CloseGuard::after_marking(&registry, PendingClose::View("view"), refresh);
        drop(close);
        registry.lock().unwrap().removing.insert("/p".into());
        let removal = CloseGuard::after_marking(&registry, PendingClose::CatalogRemoval("/p"), refresh);
        registry.lock().unwrap().by_label.get_mut("view").unwrap().closing = true;
        let close = CloseGuard::after_marking(&registry, PendingClose::View("view"), refresh);
        drop(close);
        drop(removal);
        assert_eq!(visible.into_inner(), [false, true, false, false, false, true]);
    }

    #[test]
    fn the_snapshot_lists_projects_once_and_marks_those_in_front() {
        let i = inner(
            &[("a", "w1", "/p", "busy", 1), ("b", "w2", "/p", "idle", 2), ("c", "w1", "/q", "action", 3), ("d", "w3", "", "idle", 4)],
            &[("w1", "a"), ("w2", "b"), ("w3", "d")],
        );
        assert_eq!(
            i.snapshot(),
            vec![
                ProjectState { cwd: "/p".into(), activity: "busy".into(), visible: true },
                ProjectState { cwd: "/q".into(), activity: "action".into(), visible: false },
            ]
        );
    }

    #[test]
    fn assistant_send_reuses_the_view_open_under_another_spelling_of_the_folder() {
        let canonical = |path: &str| -> Option<std::path::PathBuf> {
            match path.trim_end_matches('/') {
                "/link/app" | "/real/app" => Some("/real/app".into()),
                "/real/other" => Some("/real/other".into()),
                _ => None,
            }
        };
        let open = strings(&["/link/app", "/real/other"]);
        assert_eq!(same_folder("/real/other", &open, canonical), "/real/other", "an exact match wins");
        assert_eq!(same_folder("/real/app/", &open, canonical), "/link/app", "the open view's identity is reused");
        assert_eq!(same_folder("/real/app", &strings(&[]), canonical), "/real/app", "a closed project opens under its canonical path");
        assert_eq!(same_folder("/missing", &open, canonical), "/missing");
    }

    /// F-019 (flow 541 review r1): a send to the project the chat's own view shows reuses that view. `label_of`
    /// leaves the calling view out, so the switch alone would open a second view (and a second keryx) of it.
    /// Review r2 F-008: when another project hides that view (an earlier send switched its window), it is brought
    /// forward, so the text never lands in a view nobody sees.
    #[test]
    fn assistant_send_to_the_chat_views_own_project_reuses_that_view_and_brings_it_forward() {
        let mut i = inner(&[("project-1", "main", "/dev/alpha", "idle", 1), ("project-2", "main", "/dev/beta", "idle", 2)], &[("main", "project-1")]);
        assert_eq!(i.label_of("/dev/alpha", "project-1"), None, "the switch's lookup does not see the caller");
        assert_eq!(i.own_view("project-1", "/dev/alpha"), OwnView::InFront);
        assert_eq!(i.own_view("project-1", "/dev/beta"), OwnView::Elsewhere);
        assert_eq!(i.own_view("project-9", "/dev/alpha"), OwnView::Elsewhere, "a view that is gone shows nothing");
        // A send to beta switched the chat's window to beta: the chat's own view of alpha is hidden behind it.
        i.set_front("project-2");
        assert_eq!(i.own_view("project-1", "/dev/alpha"), OwnView::Hidden);
        assert_eq!(i.own_view("project-1", "/dev/beta"), OwnView::Elsewhere, "beta is switched to as before");
    }

    /// Review r1 F-068: the view that drives the assistant chat is never closed to keep the background under the cap,
    /// idle or not: a send it runs hides it, and its chat may have a request open that keryx waits on.
    #[test]
    fn over_cap_never_closes_the_assistant_chat_owner() {
        let mut i = inner(&[
            ("owner", "main", "/owner", "idle", 1), ("older", "main", "/older", "idle", 2),
            ("busy", "main", "/busy", "busy", 3), ("front", "main", "/front", "idle", 4),
        ], &[("main", "front")]);
        let hidden = i.hidden();
        assert_eq!(i.over_cap(&hidden, 0, None), strings(&["owner", "older"]), "without an owner the oldest idle goes first");
        assert_eq!(i.over_cap(&hidden, 1, Some("owner")), strings(&["older"]));
        assert_eq!(i.take_over_cap(0, Some("owner")), strings(&["older"]));
        assert!(i.by_label.contains_key("owner"), "the chat's view stays open");
        assert!(i.take_over_cap(0, Some("owner")).is_empty());
    }

    /// DEG-W2-001, r2 F-008: the `Hidden` arm activates the view (it was `touch` only on base).
    #[test]
    fn a_hidden_own_view_is_activated_not_touched() {
        assert_eq!(own_action(OwnView::Hidden), OwnAction::Activate);
        assert_eq!(own_action(OwnView::InFront), OwnAction::Touch);
        assert_eq!(own_action(OwnView::Elsewhere), OwnAction::Switch);
    }

    /// DEG-W2-001, r1 F-068 and r3 highload F-002: the eviction reads the chat's owner itself and spares it.
    #[test]
    fn eviction_spares_the_owner_the_chat_reports() {
        let chat = crate::assistant_chat::AssistantChat::default();
        chat.own_for_test("owner");
        let registry = Mutex::new(inner(&[
            ("owner", "main", "/owner", "idle", 1), ("older", "main", "/older", "idle", 2),
            ("front", "main", "/front", "idle", 4),
        ], &[("main", "front")]));
        let doomed = evict_over_cap(&chat, &registry, 0);
        assert_eq!(doomed, strings(&["older"]), "the owner is spared though it is the oldest idle view");
        assert!(registry.lock().unwrap().by_label.contains_key("owner"));
    }

    // ---- "Not viewed" (change review R8, AC13) ----

    fn session_rows(rows: &[(&str, SessionStatus)]) -> Vec<ActiveSession> {
        rows.iter().map(|(id, status)| ActiveSession { id: (*id).into(), title: format!("Session {id}"), status: *status }).collect()
    }

    /// One session report of view `label`, applied as `project_activity` applies it: the new rows,
    /// then the turn-end check against the rows they replace.
    fn report(i: &mut Inner, label: &str, rows: &[(&str, SessionStatus)]) -> bool {
        let entry = i.by_label.get_mut(label).unwrap();
        let before = std::mem::replace(&mut entry.sessions, session_rows(rows));
        i.note_turn_ends(label, &before)
    }

    fn marks(i: &Inner) -> Vec<(String, String)> {
        i.not_viewed_list().into_iter().map(|m| (m.project, m.session_id)).collect()
    }

    fn pairs(v: &[(&str, &str)]) -> Vec<(String, String)> {
        v.iter().map(|(a, b)| ((*a).to_string(), (*b).to_string())).collect()
    }

    /// (reason, session, opening view, here)
    fn next(i: &Inner, caller: &str) -> Option<(AttentionReason, String, String, bool)> {
        i.attention_next(caller).map(|a| (a.target.reason, a.target.session_id, a.view, a.target.here))
    }

    #[test]
    fn not_viewed_mark_is_set_when_a_hidden_sessions_turn_ends() {
        use SessionStatus::*;
        let mut i = inner(&[("a", "w", "/a", "busy", 1), ("b", "w", "/b", "idle", 2)], &[("w", "b")]);
        assert!(!i.show_session("a", "s1"), "a hidden view has no mark to clear");
        assert!(!report(&mut i, "a", &[("s1", Working), ("s2", Working)]), "a turn starting marks nothing");
        assert!(!report(&mut i, "a", &[("s1", Working), ("s2", Question)]), "a dialog mid-turn is no turn end");
        // s1 is displayed by its view, but the view is hidden: nobody sees it. s2 keeps only background tasks.
        assert!(report(&mut i, "a", &[("s2", Background)]));
        assert_eq!(marks(&i), pairs(&[("/a", "s1"), ("/a", "s2")]));
        assert!(!report(&mut i, "a", &[]), "background tasks ending is no turn end");
        assert!(!report(&mut i, "b", &[]), "a view without rows marks nothing");
    }

    #[test]
    fn not_viewed_mark_is_cleared_when_the_session_is_shown() {
        use SessionStatus::*;
        let mut i = inner(&[("a", "w", "/a", "busy", 1), ("b", "w", "/b", "idle", 2)], &[("w", "b")]);
        report(&mut i, "a", &[("s1", Working), ("s2", Working)]);
        report(&mut i, "a", &[]);
        assert!(!i.show_session("a", "s1"), "shown by a hidden view is not on screen");
        assert_eq!(marks(&i).len(), 2);
        i.set_front("a");
        assert_eq!(marks(&i), pairs(&[("/a", "s2")]), "the view came forward displaying s1");
        assert!(i.show_session("a", "s2"));
        assert!(marks(&i).is_empty());
        assert!(!i.show_session("a", "s2"), "clearing again changes nothing");
    }

    /// Race: the session is on screen, then its turn ends.
    #[test]
    fn not_viewed_no_mark_when_the_turn_ends_while_the_session_is_shown() {
        use SessionStatus::*;
        let mut i = inner(&[("a", "w1", "/a", "busy", 1), ("other", "w2", "/a", "idle", 2)], &[("w1", "a"), ("w2", "other")]);
        i.show_session("a", "s1");
        report(&mut i, "a", &[("s1", Working)]);
        assert!(!report(&mut i, "a", &[]));
        assert!(marks(&i).is_empty());
        // Shown in another window's view of the same project counts as shown.
        i.show_session("a", "elsewhere");
        i.show_session("other", "s2");
        report(&mut i, "a", &[("s2", Working)]);
        assert!(!report(&mut i, "a", &[]));
        assert!(marks(&i).is_empty());
    }

    /// Race: the turn ends, then the session is shown at once; and a view that stops displaying.
    #[test]
    fn not_viewed_turn_end_then_shown_at_once_leaves_no_mark() {
        use SessionStatus::*;
        let mut i = inner(&[("a", "w", "/a", "busy", 1)], &[("w", "a")]);
        i.show_session("a", "s0");
        report(&mut i, "a", &[("s1", Working)]);
        assert!(report(&mut i, "a", &[]), "s1 was not on screen when its turn ended");
        assert!(i.show_session("a", "s1"));
        assert!(marks(&i).is_empty());
        // An empty id: the view displays no session any more.
        i.show_session("a", "");
        report(&mut i, "a", &[("s1", Working)]);
        assert!(report(&mut i, "a", &[]));
        assert!(i.show_session("a", "s1"));
        // A reloaded page reports again what it displays.
        i.by_label.get_mut("a").unwrap().register(Some("/a".into()), Some("reload".into()));
        report(&mut i, "a", &[("s1", Working)]);
        assert!(report(&mut i, "a", &[]));
        assert_eq!(marks(&i), pairs(&[("/a", "s1")]));
    }

    #[test]
    fn not_viewed_another_turn_end_keeps_the_mark_and_its_place() {
        use SessionStatus::*;
        let mut i = inner(&[("a", "w", "/a", "busy", 1), ("b", "w", "/b", "idle", 2)], &[("w", "b")]);
        report(&mut i, "a", &[("s1", Working), ("s2", Working)]);
        assert!(report(&mut i, "a", &[("s2", Working)]));
        assert!(report(&mut i, "a", &[("s1", Working)]), "s2 ends; s1 starts another turn and stays marked");
        assert_eq!(marks(&i), pairs(&[("/a", "s1"), ("/a", "s2")]));
        assert!(!report(&mut i, "a", &[]), "s1 already carries the mark");
        assert_eq!(marks(&i), pairs(&[("/a", "s1"), ("/a", "s2")]), "the oldest mark stays first");
    }

    #[test]
    fn not_viewed_attention_next_offers_waiting_sessions_first_then_marks_oldest_first() {
        use SessionStatus::*;
        // Window w1 shows "a" and hides "b"; window w2 shows "c".
        let mut i = inner(&[("a", "w1", "/a", "busy", 3), ("b", "w1", "/b", "busy", 1), ("c", "w2", "/c", "busy", 2)],
            &[("w1", "a"), ("w2", "c")]);
        i.show_session("c", "x");
        report(&mut i, "b", &[("old", Working)]);
        report(&mut i, "b", &[]);
        report(&mut i, "c", &[("new", Working)]);
        report(&mut i, "c", &[]);
        assert_eq!(marks(&i), pairs(&[("/b", "old"), ("/c", "new")]));
        report(&mut i, "a", &[("w", Waiting)]);
        report(&mut i, "c", &[("p", Permission)]);
        // Waiting sessions in the tray's order, across windows.
        assert_eq!(next(&i, "a"), Some((AttentionReason::Waiting, "p".into(), "c".into(), false)));
        report(&mut i, "c", &[("p", Working)]);
        assert_eq!(next(&i, "a"), Some((AttentionReason::Waiting, "w".into(), "a".into(), true)));
        report(&mut i, "a", &[("w", Working)]);
        // Then "Not viewed", oldest first, opened by the view whose keryx ran the turn.
        let first = i.attention_next("a").unwrap();
        assert_eq!(first.target, AttentionTarget {
            project: "/b".into(), session_id: "old".into(), title: "Session old".into(),
            reason: AttentionReason::NotViewed, here: false,
        });
        assert_eq!(first.view, "b");
        i.set_front("b");
        i.show_session("b", "old");
        assert_eq!(next(&i, "b"), Some((AttentionReason::NotViewed, "new".into(), "c".into(), false)));
        i.show_session("c", "new");
        assert_eq!(next(&i, "b"), None, "nothing to check");
    }

    #[test]
    fn not_viewed_list_spans_projects_in_two_windows() {
        use SessionStatus::*;
        let mut i = inner(&[("a", "w1", "/a", "busy", 1), ("b", "w2", "ssh:dev:/b", "busy", 2), ("c", "w2", "/c", "idle", 3)],
            &[("w1", "a"), ("w2", "c")]);
        assert_eq!(next(&i, "a"), None, "nothing to check");
        report(&mut i, "b", &[("s1", Working)]);
        report(&mut i, "a", &[("s2", Working)]);
        assert!(report(&mut i, "b", &[]));
        assert!(report(&mut i, "a", &[]), "a front view displaying no session does not show s2");
        assert_eq!(marks(&i), pairs(&[("ssh:dev:/b", "s1"), ("/a", "s2")]));
        assert_eq!(next(&i, "a"), Some((AttentionReason::NotViewed, "s1".into(), "b".into(), false)));
        // A closed project's mark stays listed but cannot be opened.
        i.remove("b");
        assert_eq!(marks(&i).len(), 2);
        assert_eq!(next(&i, "a"), Some((AttentionReason::NotViewed, "s2".into(), "a".into(), true)));
        assert!(i.show_session("a", "s2"));
        assert_eq!(marks(&i), pairs(&[("ssh:dev:/b", "s1")]));
        assert_eq!(next(&i, "a"), None);
    }

    /// A trashed session leaves no row to check against, so the view reports it: its mark must not pin the walk.
    #[test]
    fn not_viewed_forgotten_session_no_longer_pins_next_to_check() {
        use SessionStatus::*;
        let mut i = inner(&[("a", "w", "/a", "busy", 1), ("b", "w", "/b", "idle", 2)], &[("w", "b")]);
        report(&mut i, "a", &[("gone", Working), ("kept", Working)]);
        report(&mut i, "a", &[]);
        assert_eq!(next(&i, "b"), Some((AttentionReason::NotViewed, "gone".into(), "a".into(), false)));
        assert!(!i.forget_session("b", "gone"), "another project's view does not own the mark");
        assert!(!i.forget_session("nobody", "gone"));
        assert!(i.forget_session("a", "gone"));
        assert_eq!(marks(&i), pairs(&[("/a", "kept")]));
        assert_eq!(next(&i, "b"), Some((AttentionReason::NotViewed, "kept".into(), "a".into(), false)));
        assert!(!i.forget_session("a", "gone"), "forgetting twice changes nothing");
    }

    #[test]
    fn not_viewed_attention_next_skips_the_session_the_caller_is_on() {
        use SessionStatus::*;
        let mut i = inner(&[("a", "w", "/a", "action", 1)], &[("w", "a")]);
        report(&mut i, "a", &[("q", Question)]);
        i.show_session("a", "q");
        assert_eq!(next(&i, "a"), None);
        i.show_session("a", "other");
        assert_eq!(next(&i, "a"), Some((AttentionReason::Waiting, "q".into(), "a".into(), true)));
        i.by_label.get_mut("a").unwrap().closing = true;
        assert_eq!(next(&i, "a"), None, "a closing project is not offered, as in the tray");
    }

    #[test]
    fn review_detach_owner_is_never_evicted_while_its_window_is_open() {
        let mut i = inner(&[("a", "win", "/a", "idle", 1), ("b", "win", "/b", "idle", 2), ("c", "win", "/c", "idle", 3)], &[("win", "c")]);
        assert_eq!(i.attach_review("a", "review-1", false), Ok("/a".to_string()));
        assert_eq!(i.over_cap(&i.hidden(), 0, None), strings(&["b"]));
        assert_eq!(i.reviews.take_owned_by("a"), strings(&["review-1"]));
        assert_eq!(i.over_cap(&i.hidden(), 0, None), strings(&["a", "b"]));
    }

    #[test]
    fn review_detach_window_reads_its_owners_project_and_needs_one() {
        let mut i = inner(&[("project-1", "win", "ssh:host:/srv/app", "idle", 1), ("project-2", "win", "", "idle", 2)], &[]);
        assert_eq!(i.attach_review("project-1", "review-1", false), Ok("ssh:host:/srv/app".to_string()));
        assert_eq!(i.cwd_of("review-1").as_deref(), Some("ssh:host:/srv/app"));
        assert_eq!(i.cwd_of("project-1").as_deref(), Some("ssh:host:/srv/app"));
        assert_eq!(i.cwd_of("review-9"), None);
        // The welcome screen, a review window and a closing project cannot detach.
        assert!(i.attach_review("project-2", "review-2", false).is_err());
        assert!(i.attach_review("review-1", "review-3", false).is_err());
        i.by_label.get_mut("project-1").unwrap().closing = true;
        assert!(i.attach_review("project-1", "review-4", false).is_err());
        assert_eq!(i.reviews.take_owned_by("project-1"), strings(&["review-1"]));
        assert_eq!(i.cwd_of("review-1"), None);
    }

    #[test]
    fn review_detach_project_switch_closes_the_owners_windows_only() {
        let mut i = inner(&[("a", "win", "/a", "idle", 1), ("b", "win", "/b", "idle", 2)], &[]);
        assert_eq!(i.attach_review("a", "review-1", false), Ok("/a".to_string()));
        assert_eq!(i.attach_review("a", "review-2", false), Ok("/a".to_string()));
        assert_eq!(i.attach_review("b", "review-3", false), Ok("/b".to_string()));
        assert!(i.take_reviews_if_moved("a", false).is_empty(), "the same project again keeps its windows");
        assert!(i.reviews.owns_any("a"));
        assert_eq!(i.take_reviews_if_moved("a", true), strings(&["review-1", "review-2"]));
        assert!(!i.reviews.owns_any("a"));
        assert!(i.reviews.owns_any("b"), "another view's window stays");
        assert!(i.take_reviews_if_moved("a", true).is_empty());
    }

    #[test]
    fn review_detach_second_reservation_gets_the_first_window_and_a_failed_open_releases_it() {
        use crate::review_window::Reservation;
        let mut i = inner(&[("a", "win", "/a", "idle", 1), ("b", "win", "/b", "idle", 2)], &[]);
        assert_eq!(i.reserve_review("a", "review-1", false), Ok(Reservation::Reserved("/a".to_string())));
        // The first window is still being opened (pending): a second Detach of the same view is told of it.
        assert_eq!(i.reserve_review("a", "review-2", true), Ok(Reservation::Existing("review-1".to_string())));
        assert_eq!(i.reviews.owned_by("a"), strings(&["review-1"]), "no second window is registered");
        // Another view is not affected.
        assert_eq!(i.reserve_review("b", "review-3", false), Ok(Reservation::Reserved("/b".to_string())));
        // The open failed and the reservation was forgotten: the view can detach again.
        i.reviews.remove("review-1");
        assert_eq!(i.reserve_review("a", "review-4", false), Ok(Reservation::Reserved("/a".to_string())));
        // A view that cannot detach reserves nothing.
        assert!(i.reserve_review("review-4", "review-5", false).is_err());
        assert_eq!(i.reviews.owned_by("a"), strings(&["review-4"]));
    }

    #[test]
    fn review_detach_destroyed_host_window_leaves_other_owners_windows_registered() {
        let mut i = inner(&[("a", "win-1", "/a", "idle", 1), ("b", "win-2", "/b", "idle", 2)], &[]);
        assert_eq!(i.attach_review("a", "review-1", false), Ok("/a".to_string()));
        assert_eq!(i.attach_review("b", "review-2", false), Ok("/b".to_string()));
        // The host window goes: its views are returned to be released (which takes their review windows).
        assert_eq!(i.destroyed_window("win-1"), (strings(&["a"]), false));
        assert!(i.reviews.owns_any("b"));
        assert!(i.reviews.get("review-2").is_some());
        // A review window closed on its own is forgotten; its owner's other windows stay.
        assert_eq!(i.attach_review("b", "review-3", false), Ok("/b".to_string()));
        assert_eq!(i.destroyed_window("review-2"), (Vec::new(), true));
        assert_eq!(i.destroyed_window("review-2"), (Vec::new(), false));
        assert_eq!(i.reviews.owned_by("b"), strings(&["review-3"]));
    }

    #[test]
    fn review_detach_window_starts_with_its_owners_comment_state() {
        let mut i = inner(&[("a", "win", "/a", "idle", 1), ("b", "win", "/b", "idle", 2)], &[]);
        assert_eq!(i.attach_review("a", "review-1", true), Ok("/a".to_string()));
        assert_eq!(i.attach_review("a", "review-2", false), Ok("/a".to_string()));
        assert!(i.reviews.get("review-1").unwrap().can_comment);
        assert!(!i.reviews.get("review-2").unwrap().can_comment);
        assert_eq!(i.reviews.set_can_comment("a", false), strings(&["review-1", "review-2"]));
        assert!(!i.reviews.get("review-1").unwrap().can_comment);
        assert!(i.reviews.set_can_comment("b", true).is_empty(), "a view without a review window has none to tell");
    }

    #[test]
    fn not_viewed_marks_are_bounded_and_the_oldest_go_first() {
        let mut marks = NotViewedMarks::default();
        for n in 0..MAX_NOT_VIEWED + 5 {
            let mark = NotViewedMark { project: "/a".into(), session_id: format!("s{n}"), title: String::new(), view: "a".into() };
            assert!(marks.mark(mark));
        }
        assert_eq!(marks.0.len(), MAX_NOT_VIEWED);
        assert_eq!(marks.0.first().map(|m| m.session_id.as_str()), Some("s5"), "the five oldest were dropped");
        let again = NotViewedMark { project: "/a".into(), session_id: "s5".into(), title: "t".into(), view: "a".into() };
        assert!(!marks.mark(again), "a session already marked keeps its place");
        assert_eq!(marks.0.len(), MAX_NOT_VIEWED);
    }

    #[test]
    fn unknown_activity_counts_as_idle() {
        assert_eq!(normalize_activity("busy"), "busy");
        assert_eq!(normalize_activity("action"), "action");
        assert_eq!(normalize_activity("weird"), "idle");
        assert!(rank("action") > rank("busy") && rank("busy") > rank("idle"));
    }
}

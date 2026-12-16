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
    /// Order in which views were last brought to the front (higher is more recent).
    shown: u64,
    /// The host window's title while this view is in front.
    title: String,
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

#[derive(Clone, Copy, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SessionStatus { QuestionAndPermission, Question, Permission, Waiting, Working, Background }

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct ActiveSession {
    id: String,
    title: String,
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
                closing: false, open_settings: false, shown: 0, title: DEFAULT_TITLE.into() },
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
            .filter_map(|l| self.by_label.get(l).filter(|e| e.activity == "idle" && e.work.is_empty() && !e.closing).map(|e| (l, e.shown)))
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

    #[cfg(target_os = "macos")]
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
    let window = view.window();
    window.unminimize().map_err(|e| e.to_string())?;
    window.show().map_err(|e| e.to_string())?;
    activate_project(app, &window, &view)?;
    window.set_focus().map_err(|e| e.to_string())?;
    app.emit_to(EventTarget::webview(view_label), "projects://open-session", session_id).map_err(|e| e.to_string())?;
    Ok(())
}

impl ProjectWindows {
    /// The project registered to the calling webview, including an idle session.
    pub fn cwd_for(&self, view: &str) -> Option<String> {
        self.inner.lock().unwrap().by_label.get(view).and_then(|entry| entry.cwd.clone())
    }

    fn snapshot(&self) -> Vec<ProjectState> {
        self.inner.lock().unwrap().snapshot()
    }

    #[cfg(target_os = "macos")]
    pub(crate) fn with_session_observer(observer: fn(&AppHandle)) -> Self {
        Self { on_sessions_changed: Some(observer), ..Self::default() }
    }

    fn sessions_changed(&self, app: &AppHandle) {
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
    app.state::<crate::assistant_chat::AssistantChat>().view_closed(label);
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
    let labels = app.state::<ProjectWindows>().inner.lock().unwrap().remove_window(window);
    for label in labels {
        release(app, &label, false);
    }
    broadcast(app);
}

// ---- commands ----

/// The project this view shows (`None` once it shows none, e.g. back on the welcome screen).
#[tauri::command]
pub fn project_register(app: AppHandle, webview: Webview, state: State<'_, ProjectWindows>, cwd: Option<String>, registration: Option<String>) {
    {
        let mut inner = state.inner.lock().unwrap();
        let cwd = cwd.filter(|c| !c.is_empty());
        let Some(e) = inner.by_label.get_mut(webview.label()) else { return };
        let opened = cwd.is_some();
        e.register(cwd, registration);
        if opened {
            inner.touch(webview.label());
        }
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
    let activity_changed = {
        let mut inner = state.inner.lock().unwrap();
        let Some(e) = inner.by_label.get_mut(webview.label()) else { return };
        let sessions = sessions.unwrap_or_default();
        if let (Some(registration), Some(revision)) = (&registration, revision) {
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
        }
    };
    if activity_changed { state.broadcast(&app); } else { state.sessions_changed(&app); }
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
    if open_settings { request_settings(app, target.label()); }
    Ok((true, target.label().to_owned()))
}

fn request_settings(app: &AppHandle, label: &str) {
    let state = app.state::<ProjectWindows>();
    if let Some(entry) = state.inner.lock().unwrap().by_label.get_mut(label) {
        entry.open_settings = true;
    }
    let _ = app.emit_to(EventTarget::webview(label), "projects://open-settings", ());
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
#[tauri::command]
pub fn attention_next(app: AppHandle, webview: Webview, state: State<'_, ProjectWindows>) -> Result<Option<AttentionTarget>, String> {
    let _ = (app, webview, state);
    Err("not implemented: attention_next".into())
}

/// The calling view now shows session `session_id` (`sessionId` in the invoke arguments) of its
/// project: its "Not viewed" mark is cleared.
#[tauri::command]
pub fn session_shown(app: AppHandle, webview: Webview, state: State<'_, ProjectWindows>, session_id: String) -> Result<(), String> {
    let _ = (app, webview, state, session_id);
    Err("not implemented: session_shown".into())
}

/// Every session with the "Not viewed" mark, across all windows, oldest first: the session list
/// shows the mark from it. A view reads it when it opens and again on every `projects://state`
/// broadcast (`STATE_EVENT`), which N1 sends whenever a mark is set or cleared; no other event.
#[tauri::command]
pub fn not_viewed_list(state: State<'_, ProjectWindows>) -> Result<Vec<NotViewedSession>, String> {
    let _ = state;
    Err("not implemented: not_viewed_list".into())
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
                    shown: *shown,
                    title: DEFAULT_TITLE.into(),
                },
            );
        }
        for (window, label) in front {
            i.front.insert((*window).into(), (*label).into());
        }
        i.seq = 100;
        i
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

    #[test]
    fn unknown_activity_counts_as_idle() {
        assert_eq!(normalize_activity("busy"), "busy");
        assert_eq!(normalize_activity("action"), "action");
        assert_eq!(normalize_activity("weird"), "idle");
        assert!(rank("action") > rank("busy") && rank("busy") > rank("idle"));
    }
}

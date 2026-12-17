//! Detached review windows (keryx-desktop-change-review R9, AC17; spec §3 and §7).
//!
//! The full-width review view can leave its project view for a window of its own. That window is a
//! plain web view window labelled `review-N`, and it belongs to the project view that detached it,
//! as the project's host window does: it closes with that view (project close or removal, eviction,
//! its host window destroyed, or the view switching to another project). The registry of these
//! windows lives beside the project views in `projects` ([`Registry`]).
//!
//! The review place (base, file and change position) reaches the new page through an
//! initialization script (the window's arguments, spec §3); nothing is written to disk. "Reattach"
//! sends the place back to the owning project view with [`REATTACH_EVENT`] and closes the window.
//!
//! While detached, the window stays linked to its owner: a line comment made in it goes to the
//! owner's composer ([`COMMENT_EVENT`]), but only while the owner's session can take one (the owner
//! reports that, [`OWNER_STATE_EVENT`]); and a turn that ends in the owner re-reads the detached
//! view ([`TURN_ENDED_EVENT`]), as it does the view in the project window.

use crate::panels::PanelRoots;
use crate::projects::ProjectWindows;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Webview, WebviewUrl, WebviewWindowBuilder};

/// Label prefix of a detached review window: `review-<n>`.
pub(crate) const WINDOW_PREFIX: &str = "review-";
/// The global the initialization script sets; `src/changes/reviewDetach.ts` reads it.
pub(crate) const PLACE_GLOBAL: &str = "__KERYX_DETACHED_REVIEW__";
/// Sent to the owning project view on "Reattach", with the [`ReviewPlace`] to reopen the review at.
pub(crate) const REATTACH_EVENT: &str = "projects://review-reattach";
/// Sent to the owning project view with a [`ReviewComment`] made in its detached review window.
pub(crate) const COMMENT_EVENT: &str = "projects://review-comment";
/// Sent to a detached review window with the owner's answer to the comment it forwarded ([`CommentResult`]).
pub(crate) const COMMENT_RESULT_EVENT: &str = "projects://review-comment-result";
/// Sent to a detached review window with whether its owner's session takes line comments now (a bool).
pub(crate) const OWNER_STATE_EVENT: &str = "projects://review-owner-state";
/// Sent to a detached review window when a turn ended in its owner: the view re-reads its changes.
pub(crate) const TURN_ENDED_EVENT: &str = "projects://review-turn-ended";
/// The longest `cwd` or `path` a place may carry.
const MAX_PATH: usize = 4096;
/// The longest line comment text forwarded to the owner.
const MAX_COMMENT: usize = 64 * 1024;
/// The longest revision id a line comment may name.
const MAX_REV: usize = 64;
/// The longest reason an owner gives for refusing a comment.
const MAX_REASON: usize = 500;
/// The longest request id a forwarded comment may carry.
const MAX_REQUEST_ID: usize = 64;
const CLOSED: &str = "The project of this review is closed.";
const NO_COMMENTS: &str = "The project window's session cannot take a comment now.";

static NEXT_WINDOW: AtomicU64 = AtomicU64::new(0);

/// The compared base (spec §6 `BaseKind`).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum BaseKind {
    Local,
    Branch,
    Pr,
}

/// Where the review stands: the project, the compared base, the open file and the change in it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewPlace {
    pub cwd: String,
    #[serde(default)]
    pub base_kind: Option<BaseKind>,
    #[serde(default)]
    pub path: Option<String>,
    /// 1-based position of the current change in the open file.
    pub hunk_position: u32,
}

/// A project folder a review names: not empty, bounded, without NUL.
fn check_cwd(cwd: &str) -> Result<(), String> {
    if cwd.is_empty() || cwd.len() > MAX_PATH || cwd.contains('\0') {
        return Err("The review has no valid project folder.".into());
    }
    Ok(())
}

impl ReviewPlace {
    /// The place as the window receives it: a project folder, a bounded path (none when empty) and a
    /// change position of at least 1.
    pub fn checked(self) -> Result<Self, String> {
        let Self { cwd, base_kind, path, hunk_position } = self;
        check_cwd(&cwd)?;
        let path = path.filter(|p| !p.is_empty());
        if path.as_ref().is_some_and(|p| p.len() > MAX_PATH || p.contains('\0')) {
            return Err("The review's file path is not valid.".into());
        }
        Ok(Self { cwd, base_kind, path, hunk_position: hunk_position.max(1) })
    }
}

/// The side of the diff a line comment is on (`LineComment.side` in `src/session/lineComments.ts`).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    New,
    Old,
}

/// A line comment (`LineComment` in `src/session/lineComments.ts`; a field changed there changes here).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LineComment {
    pub path: String,
    pub start_line: u32,
    pub end_line: u32,
    pub side: Side,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rev: Option<String>,
}

/// A line comment made in a detached review window, with the project its view shows: the owner adds
/// it to its composer only when that is its own project.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReviewComment {
    pub cwd: String,
    pub comment: LineComment,
    /// The detached window's id of this request: the owner echoes it in its answer and adds a comment
    /// whose id it already took only once. None from a window that sends no id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

impl ReviewComment {
    /// The comment as the owner receives it: a project folder, a bounded file path, a line range
    /// starting at 1, some bounded text and a short plain revision id (none when empty).
    pub fn checked(self) -> Result<Self, String> {
        let Self { cwd, comment, id } = self;
        check_cwd(&cwd)?;
        let id = id.filter(|i| !i.is_empty());
        if id.as_ref().is_some_and(|i| i.len() > MAX_REQUEST_ID || !i.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')) {
            return Err("The comment's request id is not valid.".into());
        }
        let LineComment { path, start_line, end_line, side, text, rev } = comment;
        if path.is_empty() || path.len() > MAX_PATH || path.contains('\0') {
            return Err("The comment's file path is not valid.".into());
        }
        if start_line == 0 || end_line < start_line {
            return Err("The comment's line range is not valid.".into());
        }
        if text.trim().is_empty() || text.len() > MAX_COMMENT {
            return Err("The comment is empty or too long.".into());
        }
        let rev = rev.filter(|r| !r.is_empty());
        if rev.as_ref().is_some_and(|r| r.len() > MAX_REV || !r.bytes().all(|b| b.is_ascii_alphanumeric())) {
            return Err("The comment's revision is not valid.".into());
        }
        Ok(Self { cwd, comment: LineComment { path, start_line, end_line, side, text, rev }, id })
    }
}

/// The owner's answer to a forwarded line comment: added to its composer, or refused (with why).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct CommentResult {
    pub accepted: bool,
    #[serde(default)]
    pub reason: Option<String>,
    /// The id of the request this answers; the detached window ignores an answer whose id is not the
    /// one it waits for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

/// One detached review window: the project view that owns it, that view's project identity, and
/// whether the owner's session takes line comments now (as the owner last reported it).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Detached {
    pub owner: String,
    pub project: String,
    pub can_comment: bool,
}

/// The outcome of reserving a review window for a project view (`ProjectWindows::reserve_review`).
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Reservation {
    /// The view had no review window: the label is now registered (pending until its window opens) and
    /// the payload is the project the view shows. The caller opens the window, or forgets the label on failure.
    Reserved(String),
    /// The view already has this review window (open or still being opened): focus it instead.
    Existing(String),
}

/// Detached review windows by label. Kept inside the project registry's lock (`projects::Inner`).
#[derive(Debug, Default)]
pub(crate) struct Registry(HashMap<String, Detached>);

impl Registry {
    pub(crate) fn add(&mut self, label: &str, detached: Detached) {
        self.0.insert(label.to_owned(), detached);
    }

    pub(crate) fn get(&self, label: &str) -> Option<&Detached> {
        self.0.get(label)
    }

    pub(crate) fn remove(&mut self, label: &str) -> Option<Detached> {
        self.0.remove(label)
    }

    /// Whether project view `owner` has a detached review window open (it is then never evicted).
    pub(crate) fn owns_any(&self, owner: &str) -> bool {
        self.0.values().any(|d| d.owner == owner)
    }

    /// The labels of project view `owner`'s review windows, sorted.
    pub(crate) fn owned_by(&self, owner: &str) -> Vec<String> {
        let mut labels: Vec<String> = self.0.iter().filter(|(_, d)| d.owner == owner).map(|(l, _)| l.clone()).collect();
        labels.sort();
        labels
    }

    /// Record whether project view `owner`'s session takes line comments now, for each of its review
    /// windows; returns their labels, to tell them.
    pub(crate) fn set_can_comment(&mut self, owner: &str, can_comment: bool) -> Vec<String> {
        for d in self.0.values_mut().filter(|d| d.owner == owner) {
            d.can_comment = can_comment;
        }
        self.owned_by(owner)
    }

    /// Forget every review window of project view `owner` and return their labels, to close them.
    pub(crate) fn take_owned_by(&mut self, owner: &str) -> Vec<String> {
        let labels = self.owned_by(owner);
        for label in &labels {
            self.0.remove(label);
        }
        labels
    }
}

pub(crate) fn window_label(n: u64) -> String {
    format!("{WINDOW_PREFIX}{n}")
}

/// `review-<digits>`: a label [`window_label`] makes.
pub(crate) fn is_review_window(label: &str) -> bool {
    label
        .strip_prefix(WINDOW_PREFIX)
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// The window title: the view's name and the project's folder name.
pub(crate) fn window_title(project: &str) -> String {
    match project.rsplit(['/', '\\', ':']).find(|part| !part.is_empty()) {
        Some(name) => format!("Review changes · {name}"),
        None => "Review changes".to_owned(),
    }
}

/// The initialization script handing `place` to the window's page. JSON is a JavaScript literal; the
/// two line separators JSON leaves raw are escaped as well, for engines older than ES2019.
pub(crate) fn init_script(place: &ReviewPlace) -> Result<String, String> {
    let json = serde_json::to_string(place)
        .map_err(|e| format!("Could not pass the review place to its window: {e}"))?
        .replace('\u{2028}', "\\u2028")
        .replace('\u{2029}', "\\u2029");
    Ok(format!("window.{PLACE_GLOBAL} = Object.freeze({json});"))
}

/// Close detached review window `label`, already taken out of the registry, and drop its project root.
/// A close request, not a destroy: the window may be the caller of the command doing it.
pub(crate) fn close_window(app: &AppHandle, label: &str) {
    app.state::<PanelRoots>().remove(label);
    if let Some(window) = app.get_webview_window(label) {
        let _ = window.close();
    }
}

fn open_window(app: &AppHandle, label: &str, project: &str, place: &ReviewPlace) -> Result<(), String> {
    let script = init_script(place)?;
    let dev_url = crate::navigation::dev_url(app);
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title(window_title(project))
        .inner_size(1280., 860.)
        .min_inner_size(720., 480.)
        .initialization_script(&script)
        .on_navigation(move |url| crate::navigation::navigation_allowed(url, dev_url.as_ref()))
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()
        .map_err(|e| format!("Could not open the review window: {e}"))?;
    window.set_focus().map_err(|e| e.to_string())
}

/// A local project's detached window reads git through the owner's root, checked against the `cwd`
/// it shows; an SSH project's goes through the owner's remote identity (`ProjectWindows::cwd_for`).
fn share_root(app: &AppHandle, owner: &str, label: &str, project: &str, cwd: &str) -> Result<(), String> {
    if project.starts_with("ssh:") {
        return Ok(());
    }
    let roots = app.state::<PanelRoots>();
    let root = roots.require_project(owner, cwd)?;
    roots.set(label, root);
    Ok(())
}

/// Open the calling project view's review in a window of its own at `state`. The window belongs to
/// that view: it closes with the project. The `state` invoke argument carries the [`ReviewPlace`];
/// `can_comment` says whether the view's session takes line comments now (false when absent).
#[tauri::command]
pub async fn review_detach(app: AppHandle, webview: Webview, state: ReviewPlace, can_comment: Option<bool>) -> Result<String, String> {
    let place = state.checked()?;
    let owner = webview.label().to_owned();
    let windows = app.state::<ProjectWindows>();
    let label = window_label(NEXT_WINDOW.fetch_add(1, Ordering::SeqCst) + 1);
    // One review window per project view, decided and registered under one lock so two Detach invokes
    // cannot both pass. Registered before the window exists, so a project close that races the build
    // still closes it.
    let project = match windows.reserve_review(&owner, &label, can_comment.unwrap_or(false))? {
        Reservation::Existing(existing) => {
            // A second Detach brings the first forward and answers with its label.
            if let Some(window) = app.get_webview_window(&existing) {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            return Ok(existing);
        }
        Reservation::Reserved(project) => project,
    };
    let opened = share_root(&app, &owner, &label, &project, &place.cwd)
        .and_then(|()| open_window(&app, &label, &project, &place));
    if let Err(error) = opened {
        windows.forget_review(&label);
        close_window(&app, &label);
        return Err(error);
    }
    // The project closed while the window was being built: its close found no window to close yet.
    if windows.review_of(&label).is_none() {
        close_window(&app, &label);
        return Err(CLOSED.into());
    }
    Ok(label)
}

/// From a detached review window: bring its project view forward, tell it to reopen the review at
/// `state` ([`REATTACH_EVENT`]), and close this window.
#[tauri::command]
pub async fn review_reattach(app: AppHandle, webview: Webview, state: ReviewPlace) -> Result<(), String> {
    let label = webview.label().to_owned();
    if !is_review_window(&label) {
        return Err("Only a detached review window can be reattached.".into());
    }
    let place = state.checked()?;
    let owner = app.state::<ProjectWindows>().review_of(&label).ok_or(CLOSED)?.owner;
    crate::projects::show_view(app.clone(), owner.clone()).await?;
    app.emit_to(EventTarget::webview(&owner), REATTACH_EVENT, &place)
        .map_err(|e| format!("Could not reopen the review in the project window: {e}"))?;
    app.state::<ProjectWindows>().forget_review(&label);
    close_window(&app, &label);
    Ok(())
}

/// Close the calling detached review window without reattaching.
#[tauri::command]
pub fn review_close(app: AppHandle, webview: Webview) -> Result<(), String> {
    let label = webview.label().to_owned();
    if !is_review_window(&label) {
        return Err("Only a detached review window can be closed this way.".into());
    }
    app.state::<ProjectWindows>().forget_review(&label);
    close_window(&app, &label);
    Ok(())
}

/// From a detached review window: whether its owner's session takes line comments now. Fails when
/// the owner is gone.
#[tauri::command]
pub fn review_can_comment(app: AppHandle, webview: Webview) -> Result<bool, String> {
    let label = webview.label().to_owned();
    if !is_review_window(&label) {
        return Err("Only a detached review window asks this.".into());
    }
    Ok(app.state::<ProjectWindows>().review_of(&label).ok_or(CLOSED)?.can_comment)
}

/// From a detached review window: send line comment `comment` to its owner's composer
/// ([`COMMENT_EVENT`]). Refused when the owner is gone or its session cannot take a comment now.
#[tauri::command]
pub fn review_comment(app: AppHandle, webview: Webview, comment: ReviewComment) -> Result<(), String> {
    let label = webview.label().to_owned();
    if !is_review_window(&label) {
        return Err("Only a detached review window forwards comments.".into());
    }
    let comment = comment.checked()?;
    let detached = app.state::<ProjectWindows>().review_of(&label).ok_or(CLOSED)?;
    if !detached.can_comment {
        return Err(NO_COMMENTS.into());
    }
    app.emit_to(EventTarget::webview(&detached.owner), COMMENT_EVENT, &comment)
        .map_err(|e| format!("Could not send the comment to the project window: {e}"))
}

/// From a project view: whether it added the comment its detached window forwarded. Told to that window
/// ([`COMMENT_RESULT_EVENT`]), which keeps the comment's text when it was refused.
#[tauri::command]
pub fn review_comment_result(app: AppHandle, webview: Webview, accepted: bool, reason: Option<String>, id: Option<String>) -> Result<(), String> {
    let id = id.filter(|i| !i.is_empty() && i.len() <= MAX_REQUEST_ID);
    let result = CommentResult { accepted, reason: reason.filter(|r| !r.is_empty()).map(|r| r.chars().take(MAX_REASON).collect()), id };
    for label in app.state::<ProjectWindows>().reviews_owned_by(webview.label()) {
        let _ = app.emit_to(EventTarget::webview(&label), COMMENT_RESULT_EVENT, &result);
    }
    Ok(())
}

/// From a project view: whether its session takes line comments now. Recorded for its detached
/// review windows and sent to them ([`OWNER_STATE_EVENT`]).
#[tauri::command]
pub fn review_owner_state(app: AppHandle, webview: Webview, can_comment: bool) -> Result<(), String> {
    let labels = app.state::<ProjectWindows>().set_review_comments(webview.label(), can_comment);
    for label in labels {
        let _ = app.emit_to(EventTarget::webview(&label), OWNER_STATE_EVENT, can_comment);
    }
    Ok(())
}

/// From a project view: a turn ended in it. Its detached review windows re-read their changes
/// ([`TURN_ENDED_EVENT`]).
#[tauri::command]
pub fn review_turn_ended(app: AppHandle, webview: Webview) -> Result<(), String> {
    let labels = app.state::<ProjectWindows>().reviews_owned_by(webview.label());
    for label in labels {
        let _ = app.emit_to(EventTarget::webview(&label), TURN_ENDED_EVENT, ());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn place() -> ReviewPlace {
        ReviewPlace {
            cwd: "/work/app".into(),
            base_kind: Some(BaseKind::Branch),
            path: Some("src/a \"quoted\".ts".into()),
            hunk_position: 3,
        }
    }

    fn decode(script: &str) -> ReviewPlace {
        let json = script
            .strip_prefix(&format!("window.{PLACE_GLOBAL} = Object.freeze("))
            .and_then(|s| s.strip_suffix(");"))
            .expect("the script assigns one frozen object");
        serde_json::from_str(json).expect("the script carries the place as JSON")
    }

    #[test]
    fn review_detach_place_round_trips_through_the_window_arguments() {
        let p = place();
        assert_eq!(decode(&init_script(&p).unwrap()), p);
        let none = ReviewPlace { base_kind: None, path: None, ..place() };
        assert_eq!(decode(&init_script(&none).unwrap()), none);
    }

    #[test]
    fn review_detach_place_uses_the_ts_field_names() {
        let json = serde_json::to_value(place()).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"cwd": "/work/app", "baseKind": "branch", "path": "src/a \"quoted\".ts", "hunkPosition": 3})
        );
        let from_ts: ReviewPlace =
            serde_json::from_value(serde_json::json!({"cwd": "/p", "baseKind": null, "path": null, "hunkPosition": 1})).unwrap();
        assert_eq!(from_ts.base_kind, None);
        assert!(serde_json::from_value::<ReviewPlace>(serde_json::json!({"cwd": "/p", "baseKind": "tag", "hunkPosition": 1})).is_err());
        assert!(serde_json::from_value::<ReviewPlace>(serde_json::json!({"cwd": "/p", "hunkPosition": 1, "extra": 1})).is_err());
    }

    #[test]
    fn review_detach_script_escapes_line_separators() {
        let p = ReviewPlace { path: Some("a\u{2028}b\u{2029}c".into()), ..place() };
        let script = init_script(&p).unwrap();
        assert!(!script.contains('\u{2028}') && !script.contains('\u{2029}'));
        assert_eq!(decode(&script), p);
    }

    #[test]
    fn review_detach_checked_place_bounds_its_fields() {
        let p = ReviewPlace { path: Some(String::new()), hunk_position: 0, ..place() }.checked().unwrap();
        assert_eq!(p.path, None);
        assert_eq!(p.hunk_position, 1);
        assert!(ReviewPlace { cwd: String::new(), ..place() }.checked().is_err());
        assert!(ReviewPlace { path: Some("x".repeat(MAX_PATH + 1)), ..place() }.checked().is_err());
        assert!(ReviewPlace { cwd: "/a\0b".into(), ..place() }.checked().is_err());
    }

    #[test]
    fn review_detach_labels_and_titles() {
        assert_eq!(window_label(7), "review-7");
        assert!(is_review_window(&window_label(12)));
        for other in ["review-", "review-x", "project-1", "window-2", "decision-1", "main", "review-1-2"] {
            assert!(!is_review_window(other), "{other}");
        }
        assert_eq!(window_title("/work/app/"), "Review changes · app");
        assert_eq!(window_title("ssh:host:/srv/site"), "Review changes · site");
        assert_eq!(window_title(""), "Review changes");
    }

    #[test]
    fn review_detach_project_close_collects_only_the_owners_windows() {
        let mut r = Registry::default();
        let of = |owner: &str| Detached { owner: owner.into(), project: "/p".into(), can_comment: false };
        r.add("review-2", of("project-1"));
        r.add("review-1", of("project-1"));
        r.add("review-3", of("project-2"));
        assert!(r.owns_any("project-1"));
        assert_eq!(r.take_owned_by("project-1"), vec!["review-1".to_string(), "review-2".to_string()]);
        assert!(!r.owns_any("project-1"));
        assert!(r.take_owned_by("project-1").is_empty());
        assert_eq!(r.get("review-3"), Some(&of("project-2")));
        assert_eq!(r.remove("review-3"), Some(of("project-2")));
        assert!(!r.owns_any("project-2"));
    }

    #[test]
    fn review_detach_owner_state_reaches_only_its_own_windows() {
        let mut r = Registry::default();
        let of = |owner: &str| Detached { owner: owner.into(), project: "/p".into(), can_comment: false };
        r.add("review-2", of("project-1"));
        r.add("review-1", of("project-1"));
        r.add("review-3", of("project-2"));
        assert_eq!(r.owned_by("project-1"), vec!["review-1".to_string(), "review-2".to_string()]);
        assert!(r.owned_by("project-9").is_empty());
        assert_eq!(r.set_can_comment("project-1", true), vec!["review-1".to_string(), "review-2".to_string()]);
        assert!(r.get("review-1").unwrap().can_comment && r.get("review-2").unwrap().can_comment);
        assert!(!r.get("review-3").unwrap().can_comment);
        assert_eq!(r.set_can_comment("project-1", false), vec!["review-1".to_string(), "review-2".to_string()]);
        assert!(!r.get("review-1").unwrap().can_comment);
        assert!(r.set_can_comment("project-9", true).is_empty());
    }

    #[test]
    fn review_detach_comment_result_uses_the_ts_field_names() {
        let refused = CommentResult { accepted: false, reason: Some("busy".into()), id: None };
        assert_eq!(serde_json::to_value(&refused).unwrap(), serde_json::json!({"accepted": false, "reason": "busy"}));
        let bare: CommentResult = serde_json::from_value(serde_json::json!({"accepted": true})).unwrap();
        assert_eq!(bare, CommentResult { accepted: true, reason: None, id: None });
        let with_id = CommentResult { accepted: true, reason: None, id: Some("r-1".into()) };
        assert_eq!(serde_json::to_value(&with_id).unwrap(), serde_json::json!({"accepted": true, "reason": null, "id": "r-1"}));
        assert!(serde_json::from_value::<CommentResult>(serde_json::json!({"accepted": true, "more": 1})).is_err());
    }

    fn comment() -> ReviewComment {
        ReviewComment {
            cwd: "/work/app".into(),
            comment: LineComment {
                path: "src/a.ts".into(),
                start_line: 3,
                end_line: 5,
                side: Side::New,
                text: "Why \"this\"?".into(),
                rev: Some("1a2b3c4".into()),
            },
            id: None,
        }
    }

    #[test]
    fn review_detach_comment_uses_the_ts_field_names() {
        let json = serde_json::to_value(comment()).unwrap();
        assert_eq!(
            json,
            serde_json::json!({"cwd": "/work/app", "comment": {"path": "src/a.ts", "startLine": 3, "endLine": 5, "side": "new", "text": "Why \"this\"?", "rev": "1a2b3c4"}})
        );
        let from_ts: ReviewComment = serde_json::from_value(serde_json::json!({
            "cwd": "/p", "comment": {"path": "a", "startLine": 1, "endLine": 1, "side": "old", "text": "x"}
        }))
        .unwrap();
        assert_eq!(from_ts.comment.rev, None);
        assert_eq!(from_ts.comment.side, Side::Old);
        let no_rev = serde_json::to_value(&from_ts).unwrap();
        assert!(no_rev["comment"].get("rev").is_none());
        let side = serde_json::json!({"cwd": "/p", "comment": {"path": "a", "startLine": 1, "endLine": 1, "side": "both", "text": "x"}});
        assert!(serde_json::from_value::<ReviewComment>(side).is_err());
        let extra = serde_json::json!({"cwd": "/p", "comment": {"path": "a", "startLine": 1, "endLine": 1, "side": "new", "text": "x", "more": 1}});
        assert!(serde_json::from_value::<ReviewComment>(extra).is_err());
    }

    #[test]
    fn review_detach_checked_comment_bounds_its_fields() {
        assert_eq!(comment().checked(), Ok(comment()));
        let with = |f: fn(&mut ReviewComment)| {
            let mut c = comment();
            f(&mut c);
            c.checked()
        };
        assert_eq!(with(|c| c.comment.rev = Some(String::new())).unwrap().comment.rev, None);
        assert!(with(|c| c.cwd = String::new()).is_err());
        assert!(with(|c| c.comment.path = String::new()).is_err());
        assert!(with(|c| c.comment.path = "a\0b".into()).is_err());
        assert!(with(|c| c.comment.start_line = 0).is_err());
        assert!(with(|c| c.comment.end_line = 2).is_err());
        assert!(with(|c| c.comment.text = "  \n".into()).is_err());
        assert!(with(|c| c.comment.text = "x".repeat(MAX_COMMENT + 1)).is_err());
        assert!(with(|c| c.comment.rev = Some("abc;rm".into())).is_err());
        assert!(with(|c| c.comment.rev = Some("a".repeat(MAX_REV + 1))).is_err());
        assert_eq!(with(|c| c.id = Some("req-1".into())).unwrap().id, Some("req-1".into()));
        assert_eq!(with(|c| c.id = Some(String::new())).unwrap().id, None);
        assert!(with(|c| c.id = Some("a b".into())).is_err());
        assert!(with(|c| c.id = Some("a".repeat(MAX_REQUEST_ID + 1))).is_err());
    }
}

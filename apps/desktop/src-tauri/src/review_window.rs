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
/// The longest `cwd` or `path` a place may carry.
const MAX_PATH: usize = 4096;
const CLOSED: &str = "The project of this review is closed.";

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

impl ReviewPlace {
    /// The place as the window receives it: a project folder, a bounded path (none when empty) and a
    /// change position of at least 1.
    pub fn checked(self) -> Result<Self, String> {
        let Self { cwd, base_kind, path, hunk_position } = self;
        if cwd.is_empty() || cwd.len() > MAX_PATH || cwd.contains('\0') {
            return Err("The review has no valid project folder.".into());
        }
        let path = path.filter(|p| !p.is_empty());
        if path.as_ref().is_some_and(|p| p.len() > MAX_PATH || p.contains('\0')) {
            return Err("The review's file path is not valid.".into());
        }
        Ok(Self { cwd, base_kind, path, hunk_position: hunk_position.max(1) })
    }
}

/// One detached review window: the project view that owns it and that view's project identity.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Detached {
    pub owner: String,
    pub project: String,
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

    /// Forget every review window of project view `owner` and return their labels, to close them.
    pub(crate) fn take_owned_by(&mut self, owner: &str) -> Vec<String> {
        let mut labels: Vec<String> = self.0.iter().filter(|(_, d)| d.owner == owner).map(|(l, _)| l.clone()).collect();
        labels.sort();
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
/// that view: it closes with the project. The `state` invoke argument carries the [`ReviewPlace`].
#[tauri::command]
pub async fn review_detach(app: AppHandle, webview: Webview, state: ReviewPlace) -> Result<(), String> {
    let place = state.checked()?;
    let owner = webview.label().to_owned();
    let label = window_label(NEXT_WINDOW.fetch_add(1, Ordering::SeqCst) + 1);
    let windows = app.state::<ProjectWindows>();
    // Registered before the window exists, so a project close that races the build still closes it.
    let project = windows.attach_review(&owner, &label)?;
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
    Ok(())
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
        let of = |owner: &str| Detached { owner: owner.into(), project: "/p".into() };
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
}

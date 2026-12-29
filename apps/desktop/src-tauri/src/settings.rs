//! JSON settings in the app config dir, and the commands that read and
//! change them.

use crate::locator::KeryxSource;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};

pub const MAX_RECENT: usize = 10;

/// The settings layout version. 1 = decision D-15 (`auto` keryx source).
pub const SETTINGS_VERSION: u32 = 1;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    pub keryx_source: KeryxSource,
    pub custom_path: Option<String>,
    pub recent_projects: Vec<String>,
    pub removed_projects: Vec<String>,
    /// The browser panel's engine (`auto`: Chromium when a Chrome is installed).
    pub browser_engine: crate::chromium::engine::EngineSetting,
    /// Whose sign-ins a project's browser panel keeps (`shared`: one storage for every local project).
    pub browser_profile: crate::browser::ProfileSetting,
    /// Absent (0) in files written before D-15.
    pub settings_version: u32,
    /// The change review's view options; absent in older files, which load the defaults.
    pub changes_review: ChangesReview,
    /// Run the bundled `keryx assistant start` when the app opens. On by default since assistant v2 P3 (the assistant
    /// is a service now); it was off before (ADR-0005 decision 7), and a file that stores `false` keeps it off.
    pub assistant_autostart: bool,
    /// What each project agreed to in its browser panel, by the project's folder.
    pub browser_projects: std::collections::BTreeMap<String, crate::dev_server::BrowserProject>,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            keryx_source: KeryxSource::default(),
            custom_path: None,
            recent_projects: Vec::new(),
            removed_projects: Vec::new(),
            browser_engine: Default::default(),
            browser_profile: Default::default(),
            settings_version: 0,
            changes_review: ChangesReview::default(),
            assistant_autostart: true,
            browser_projects: Default::default(),
        }
    }
}

/// How the change review lays out a diff (spec keryx-desktop-change-review §4, R4).
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum ChangesLayout {
    #[default]
    Unified,
    /// Side by side; shown as unified while the diff area is narrower than 960 px (D4).
    Split,
}

impl<'de> Deserialize<'de> for ChangesLayout {
    /// Lenient: an unknown value (say, a newer app's layout) reads as `Unified` instead of failing
    /// the whole settings file, which would reset every setting to its default.
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(match serde_json::Value::deserialize(deserializer)?.as_str() {
            Some("split") => Self::Split,
            _ => Self::Unified,
        })
    }
}

/// The change review's view options (spec keryx-desktop-change-review §4).
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct ChangesReview {
    pub layout: ChangesLayout,
    /// Wrap long diff lines (R4).
    pub wrap: bool,
    /// Show the authors column (R5).
    pub blame: bool,
}

impl Settings {
    /// Load; a missing or unreadable file yields defaults (never an error: a
    /// corrupt settings file must not stop the app from starting).
    pub fn load(path: &Path) -> Settings {
        std::fs::read_to_string(path)
            .ok()
            .and_then(|text| serde_json::from_str::<Settings>(&text).ok())
            .unwrap_or_default()
            .migrated()
    }

    /// Bring an older file up to `SETTINGS_VERSION`. Before D-15 the app wrote
    /// its default source (`bundled`) on every save, so a stored `bundled`
    /// there is no choice and becomes `auto`. A later explicit `bundled` stays.
    pub fn migrated(mut self) -> Settings {
        if self.settings_version < 1 && self.keryx_source == KeryxSource::Bundled {
            self.keryx_source = KeryxSource::Auto;
        }
        self.settings_version = SETTINGS_VERSION;
        self
    }

    /// Write atomically (temp file + rename). The temp name is unique to this
    /// write, so a rename never moves another writer's half-written file.
    pub fn save(&self, path: &Path) -> std::io::Result<()> {
        static SAVES: AtomicU64 = AtomicU64::new(0);
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let n = SAVES.fetch_add(1, Ordering::Relaxed);
        let tmp = path.with_extension(format!("json.{}-{n}.tmp", std::process::id()));
        let text = serde_json::to_string_pretty(self).map_err(std::io::Error::other)?;
        let written = std::fs::write(&tmp, text).and_then(|_| std::fs::rename(&tmp, path));
        if written.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        written
    }

    /// Move `project` to the front of the recents, deduplicated and capped.
    pub fn add_recent(&mut self, project: &str) {
        if self.removed_projects.iter().any(|p| p == project) {
            return;
        }
        self.recent_projects.retain(|p| p != project);
        self.recent_projects.insert(0, project.to_string());
        self.recent_projects.truncate(MAX_RECENT);
    }
}

/// Held across every load-modify-save of the settings file: the commands run
/// on blocking workers, concurrently, and an unlocked read-modify-write loses
/// the other writer's change.
static SETTINGS_IO: Mutex<()> = Mutex::new(());

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_config_dir().map(|d| d.join("settings.json")).map_err(|e| e.to_string())
}

pub fn load_settings(app: &AppHandle) -> Settings {
    settings_path(app).map(|p| Settings::load(&p)).unwrap_or_default()
}

/// Load, change and save the file at `path` under the settings lock.
fn update(path: &Path, change: impl FnOnce(&mut Settings)) -> std::io::Result<Settings> {
    let _io = SETTINGS_IO.lock().unwrap_or_else(|e| e.into_inner());
    let mut s = Settings::load(path);
    change(&mut s);
    s.save(path)?;
    Ok(s)
}

/// Replace the user-editable fields; recents are owned by `add_recent` and the
/// change review's options by `set_changes_review`, so a stale form must not clobber them.
fn set_settings(path: &Path, next: Settings) -> std::io::Result<Settings> {
    if next.keryx_source == KeryxSource::Custom {
        crate::locator::locate(KeryxSource::Custom, next.custom_path.as_deref(), None, None)
            .map_err(|reason| std::io::Error::new(std::io::ErrorKind::InvalidInput, reason))?;
    }
    update(path, move |s| {
        *s = Settings { recent_projects: std::mem::take(&mut s.recent_projects), removed_projects: std::mem::take(&mut s.removed_projects),
            changes_review: s.changes_review, assistant_autostart: s.assistant_autostart, browser_projects: std::mem::take(&mut s.browser_projects), settings_version: SETTINGS_VERSION, ..next }
    })
}

/// The change review's view options are owned by `settings_set_changes_review`: saving the
/// Settings form never reverts them, and changing them never re-validates the keryx choice.
fn set_changes_review(path: &Path, review: ChangesReview) -> std::io::Result<Settings> {
    update(path, move |s| s.changes_review = review)
}

/// The launch switch is owned by `settings_set_assistant_autostart`: saving the Settings form never reverts it.
fn set_assistant_autostart(path: &Path, on: bool) -> std::io::Result<Settings> {
    update(path, move |s| s.assistant_autostart = on)
}

/// Owned by the browser panel: saving the Settings form never reverts it.
pub fn update_browser_project(app: &AppHandle, project: &str, change: impl FnOnce(&mut crate::dev_server::BrowserProject)) -> Result<crate::dev_server::BrowserProject, String> {
    update(&settings_path(app)?, |s| change(s.browser_projects.entry(project.into()).or_default()))
        .map(|mut s| s.browser_projects.remove(project).unwrap_or_default())
        .map_err(|e| e.to_string())
}

pub fn browser_project(app: &AppHandle, project: &str) -> crate::dev_server::BrowserProject {
    load_settings(app).browser_projects.remove(project).unwrap_or_default()
}

/// Run blocking settings file I/O off the main thread and the async workers.
async fn settings_io<T: Send + 'static>(
    app: AppHandle,
    io: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || io(&app))
        .await
        .map_err(|e| format!("settings failed: {e}"))?
}

#[tauri::command]
pub async fn settings_get(app: AppHandle) -> Result<Settings, String> {
    settings_io(app, |app| Ok(load_settings(app))).await
}

#[tauri::command]
pub async fn settings_set(app: AppHandle, settings: Settings) -> Result<Settings, String> {
    settings_io(app, move |app| set_settings(&settings_path(app)?, settings).map_err(|e| e.to_string())).await
}

#[tauri::command]
pub async fn settings_set_changes_review(app: AppHandle, changes_review: ChangesReview) -> Result<Settings, String> {
    settings_io(app, move |app| set_changes_review(&settings_path(app)?, changes_review).map_err(|e| e.to_string())).await
}

#[tauri::command]
pub async fn settings_set_assistant_autostart(app: AppHandle, assistant_autostart: bool) -> Result<Settings, String> {
    settings_io(app, move |app| set_assistant_autostart(&settings_path(app)?, assistant_autostart).map_err(|e| e.to_string())).await
}

#[tauri::command]
pub async fn settings_add_recent(app: AppHandle, project: String) -> Result<Settings, String> {
    settings_io(app, move |app| {
        let stored = update(&settings_path(app)?, |s| s.add_recent(&project)).map_err(|e| e.to_string())?;
        let _ = app.emit("projects://catalog", ());
        Ok(stored)
    }).await
}

/// Catalog membership is independent of the project folder and its session data.
pub async fn change_project_catalog(app: AppHandle, project: String, removed: bool) -> Result<Settings, String> {
    settings_io(app, move |app| {
        let stored = update(&settings_path(app)?, |settings| {
            settings.removed_projects.retain(|p| p != &project);
            if removed {
                settings.recent_projects.retain(|p| p != &project);
                settings.removed_projects.push(project);
            } else if !project.starts_with("ssh:") {
                settings.add_recent(&project);
            }
        }).map_err(|e| e.to_string())?;
        let _ = app.emit("projects://catalog", ());
        Ok(stored)
    }).await
}

#[tauri::command]
pub async fn settings_restore_project(app: AppHandle, project: String) -> Result<Settings, String> {
    change_project_catalog(app, project, false).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_corrupt_file_gives_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let defaults = Settings::default().migrated();
        assert_eq!(defaults.keryx_source, KeryxSource::Auto);
        assert_eq!(Settings::load(&dir.path().join("none.json")), defaults);
        let bad = dir.path().join("bad.json");
        std::fs::write(&bad, "{not json").unwrap();
        assert_eq!(Settings::load(&bad), defaults);
    }

    #[test]
    fn round_trips_with_camel_case_keys() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested/settings.json");
        let s = Settings {
            keryx_source: KeryxSource::Custom,
            custom_path: Some("/x/keryx".into()),
            recent_projects: vec!["/p".into()],
            removed_projects: vec!["/removed".into()],
            browser_engine: crate::chromium::engine::EngineSetting::Webkit,
            browser_profile: crate::browser::ProfileSetting::Project,
            settings_version: SETTINGS_VERSION,
            changes_review: ChangesReview { layout: ChangesLayout::Split, wrap: true, blame: true },
            assistant_autostart: true,
            browser_projects: Default::default(),
        };
        s.save(&path).unwrap();
        let raw = std::fs::read_to_string(&path).unwrap();
        assert!(raw.contains("\"keryxSource\": \"custom\""));
        assert!(raw.contains("\"browserEngine\": \"webkit\""));
        assert!(raw.contains("\"browserProfile\": \"project\""));
        assert!(raw.contains("\"changesReview\": {"));
        assert!(raw.contains("\"layout\": \"split\""));
        assert_eq!(Settings::load(&path), s);
    }

    #[test]
    fn changes_review_defaults_fill_older_and_partial_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.json");
        let defaults = ChangesReview { layout: ChangesLayout::Unified, wrap: false, blame: false };
        assert_eq!(ChangesReview::default(), defaults);
        std::fs::write(&path, "{\"keryxSource\":\"path\",\"recentProjects\":[\"/p\"]}").unwrap();
        let old = Settings::load(&path);
        assert_eq!(old.changes_review, defaults);
        assert_eq!(old.recent_projects, ["/p"]);
        std::fs::write(&path, "{\"changesReview\":{\"wrap\":true}}").unwrap();
        assert_eq!(Settings::load(&path).changes_review, ChangesReview { wrap: true, ..defaults });
    }

    #[test]
    fn an_unknown_changes_layout_reads_as_unified_and_keeps_the_rest() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.json");
        for layout in ["\"stacked\"", "3", "null"] {
            std::fs::write(&path, format!("{{\"recentProjects\":[\"/p\"],\"changesReview\":{{\"layout\":{layout},\"wrap\":true}}}}")).unwrap();
            let s = Settings::load(&path);
            assert_eq!(s.changes_review, ChangesReview { layout: ChangesLayout::Unified, wrap: true, blame: false }, "{layout}");
            assert_eq!(s.recent_projects, ["/p"], "{layout}");
        }
        std::fs::write(&path, "{\"changesReview\":{\"layout\":\"split\"}}").unwrap();
        assert_eq!(Settings::load(&path).changes_review.layout, ChangesLayout::Split);
    }

    #[test]
    fn the_settings_form_never_reverts_the_changes_review() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        // The form was loaded before the review switched to split.
        let form = Settings::load(&path);
        let split = ChangesReview { layout: ChangesLayout::Split, wrap: true, blame: false };
        assert_eq!(set_changes_review(&path, split).unwrap().changes_review, split);
        let saved = set_settings(&path, Settings { keryx_source: KeryxSource::Path, ..form }).unwrap();
        assert_eq!(saved.keryx_source, KeryxSource::Path);
        assert_eq!(saved.changes_review, split);
        assert_eq!(Settings::load(&path).changes_review, split);
        // The narrow setter does not re-validate a custom keryx path the form could not save.
        std::fs::write(&path, "{\"keryxSource\":\"custom\",\"customPath\":\"/missing/keryx\",\"settingsVersion\":1}").unwrap();
        let stored = set_changes_review(&path, ChangesReview::default()).unwrap();
        assert_eq!(stored.custom_path.as_deref(), Some("/missing/keryx"));
        assert_eq!(stored.changes_review, ChangesReview::default());
    }

    #[test]
    fn assistant_autostart_is_on_by_default_and_the_form_never_reverts_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let form = Settings::load(&path);
        assert!(form.assistant_autostart, "on by default, also for files written before the setting");
        // A file that stores the choice to leave it off keeps it off.
        std::fs::write(&path, "{\"assistantAutostart\":false}").unwrap();
        assert!(!Settings::load(&path).assistant_autostart);
        assert!(set_assistant_autostart(&path, true).unwrap().assistant_autostart);
        update(&path, |s| s.browser_projects.entry("/p".into()).or_default().self_check = true).unwrap();
        // The form was loaded while it was on: saving it keeps the stored switch.
        assert!(!set_assistant_autostart(&path, false).unwrap().assistant_autostart);
        let saved = set_settings(&path, Settings { keryx_source: KeryxSource::Path, ..form }).unwrap();
        assert!(!saved.assistant_autostart);
        assert!(saved.browser_projects["/p"].self_check, "what a project agreed to in its browser is not the form's");
        assert!(!Settings::load(&path).assistant_autostart);
        assert!(std::fs::read_to_string(&path).unwrap().contains("\"assistantAutostart\": false"));
        assert!(set_assistant_autostart(&path, true).unwrap().assistant_autostart);
    }

    #[test]
    fn browser_storage_is_shared_unless_chosen_per_project() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.json");
        std::fs::write(&path, "{\"browserEngine\":\"chromium\"}").unwrap();
        assert_eq!(Settings::load(&path).browser_profile, crate::browser::ProfileSetting::Shared);
    }

    #[test]
    fn partial_files_fill_in_defaults() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.json");
        std::fs::write(&path, "{\"keryxSource\":\"path\"}").unwrap();
        let s = Settings::load(&path);
        assert_eq!(s.keryx_source, KeryxSource::Path);
        assert!(s.recent_projects.is_empty());
    }

    #[test]
    fn a_pre_d10_bundled_default_becomes_auto_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.json");
        std::fs::write(&path, "{\"keryxSource\":\"bundled\",\"recentProjects\":[\"/p\"]}").unwrap();
        let s = Settings::load(&path);
        assert_eq!(s.keryx_source, KeryxSource::Auto);
        assert_eq!(s.settings_version, SETTINGS_VERSION);
        assert_eq!(s.recent_projects, ["/p"]);
        // An explicit choice made after D-15 is kept.
        let chosen = set_settings(&path, Settings { keryx_source: KeryxSource::Bundled, ..Settings::default() }).unwrap();
        assert_eq!(chosen.keryx_source, KeryxSource::Bundled);
        assert_eq!(Settings::load(&path).keryx_source, KeryxSource::Bundled);
        // Other pre-D-15 choices are kept as they were.
        std::fs::write(&path, "{\"keryxSource\":\"custom\",\"customPath\":\"/k\"}").unwrap();
        assert_eq!(Settings::load(&path).keryx_source, KeryxSource::Custom);
    }

    #[test]
    fn recents_are_deduplicated_most_recent_first_and_capped() {
        let mut s = Settings::default();
        for i in 0..15 {
            s.add_recent(&format!("/p{i}"));
        }
        s.add_recent("/p7");
        assert_eq!(s.recent_projects.len(), MAX_RECENT);
        assert_eq!(s.recent_projects[0], "/p7");
        assert_eq!(s.recent_projects.iter().filter(|p| *p == "/p7").count(), 1);
    }

    #[test]
    fn concurrent_updates_lose_nothing_and_leave_no_temp_files() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let threads: Vec<_> = (0..8)
            .map(|i| {
                let path = path.clone();
                std::thread::spawn(move || {
                    if i % 2 == 0 {
                        update(&path, |s| s.add_recent(&format!("/p{i}"))).unwrap();
                    } else {
                        set_settings(&path, Settings { custom_path: Some(format!("/k{i}")), ..Settings::default() }).unwrap();
                    }
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let s = Settings::load(&path);
        let mut recents = s.recent_projects.clone();
        recents.sort();
        assert_eq!(recents, ["/p0", "/p2", "/p4", "/p6"], "every recent survives a concurrent settings write");
        let leftovers: Vec<_> = std::fs::read_dir(dir.path()).unwrap().filter_map(Result::ok).map(|e| e.file_name()).collect();
        assert_eq!(leftovers, [std::ffi::OsString::from("settings.json")]);
    }

    #[test]
    fn invalid_custom_cli_leaves_previous_settings_intact() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let working = set_settings(&path, Settings { keryx_source: KeryxSource::Path, ..Settings::default() }).unwrap();
        for invalid in [String::new(), dir.path().join("missing").display().to_string(), dir.path().display().to_string()] {
            let bad = Settings { keryx_source: KeryxSource::Custom, custom_path: Some(invalid), ..working.clone() };
            assert!(set_settings(&path, bad).is_err());
            assert_eq!(Settings::load(&path), working);
        }
    }

    #[test]
    fn set_keeps_the_catalog_on_disk() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        update(&path, |s| {
            s.removed_projects.push("/removed".into());
            s.add_recent("/a");
            s.add_recent("/removed");
        }).unwrap();
        let stale = Settings { keryx_source: KeryxSource::Path, recent_projects: vec!["/stale".into()], ..Settings::default() };
        let saved = set_settings(&path, stale).unwrap();
        assert_eq!(saved.keryx_source, KeryxSource::Path);
        assert_eq!(saved.recent_projects, ["/a"]);
        assert_eq!(saved.removed_projects, ["/removed"]);
    }
}

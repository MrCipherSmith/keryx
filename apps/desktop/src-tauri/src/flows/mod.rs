//! The Flows board backend: read `.metaproject/flows/*` of the open project,
//! run an allowlisted set of `keryx flow` mutations, and watch for changes.
//!
//! Reads never leave `<cwd>/.metaproject/flows/` (canonicalized, so a symlink
//! cannot lead elsewhere). Writes are never done here: they go through the
//! keryx binary (see `actions`).

pub mod actions;
pub mod package;
pub mod parse;
pub mod watch;

use crate::bridge::AppState;
use crate::settings;
use serde::Serialize;
use serde_json::Value;
use std::io::Read;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, State, Webview};

const MAX_FILE_BYTES: u64 = 512 * 1024;
const FLOWS_SUBDIR: &str = ".metaproject/flows";

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct FlowCard {
    pub id: String,
    /// False when `id` is not 1 to 9 digits: the card stays visible, but the UI
    /// must not build a command from the id.
    pub id_valid: bool,
    /// The package directory name under `.metaproject/flows`: the unique key of a
    /// flow (ids are shared across packages) and what every action addresses.
    pub dir: String,
    /// `dir` when it is safe to paste into a shell command as it is (only
    /// `[A-Za-z0-9._+-]` after the `\d{3}-` prefix), else `None`. Display only:
    /// actions build argv from validated parts, never from this.
    pub command_ref: Option<String>,
    pub title: String,
    pub status: String,
    pub previous_status: Option<String>,
    pub blocked: bool,
    pub owner: Option<String>,
    pub pr_url: Option<String>,
    pub has_issue: bool,
    pub base_branch: Option<String>,
    pub tasks_done: usize,
    pub tasks_total: usize,
    pub ac_total: usize,
    pub ac_confirmed: usize,
    pub updated_at: Option<String>,
    pub completion_exceptions: bool,
    /// Flow 565: the closure record, present only while `status` is `closed`.
    pub closure_kind: Option<String>,
    pub closure_reason: Option<String>,
    pub closed_at: Option<String>,
    pub error: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Confirmation {
    pub at: String,
    pub note: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Criterion {
    pub id: String,
    pub text: String,
    pub verify: Option<String>,
    pub kind: Option<String>,
    pub confirmed: Option<Confirmation>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Attempt {
    pub at: String,
    pub outcome: String,
    pub detail: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TaskRow {
    pub id: String,
    pub title: String,
    pub kind: String,
    pub status: String,
    pub depends_on: Vec<String>,
    pub attempts: usize,
    pub last_attempt: Option<Attempt>,
    pub disposition: Option<String>,
    pub disposition_reason: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct JournalEntry {
    pub at: String,
    pub event: String,
    pub detail: Option<String>,
}

#[derive(Serialize, Clone, Debug, PartialEq, Default)]
pub struct FlowDocs {
    pub description: Option<String>,
    pub plan: Option<String>,
    pub context: Option<String>,
}

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct FlowDetail {
    pub card: FlowCard,
    pub criteria: Vec<Criterion>,
    pub tasks: Vec<TaskRow>,
    pub journal: Vec<JournalEntry>,
    pub docs: FlowDocs,
    pub signatures: Vec<Value>,
    pub completion_attempts: Vec<Value>,
}

/// `<cwd>/.metaproject/flows`, canonical and proven to sit inside `cwd`.
/// `Ok(None)` when the project has no flows folder.
pub fn flows_root(cwd: &Path) -> Result<Option<PathBuf>, String> {
    let project = cwd.canonicalize().map_err(|e| format!("The project folder is not available ({}): {e}", cwd.display()))?;
    let root = match project.join(FLOWS_SUBDIR).canonicalize() {
        Ok(r) => r,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Cannot read {FLOWS_SUBDIR}: {e}")),
    };
    if !root.starts_with(&project) || !root.is_dir() {
        return Err(format!("{FLOWS_SUBDIR} resolves outside the project"));
    }
    Ok(Some(root))
}

/// Read `name` inside `dir` as text; `None` when missing, not a regular file,
/// too large, or it resolves outside `dir`. The size and type are checked on
/// the opened handle (no symlink followed, no FIFO waited on) and the read is
/// bounded, so a file swapped after the containment check cannot slip past.
fn read_inside(dir: &Path, name: &str) -> Option<String> {
    let path = dir.join(name).canonicalize().ok()?;
    if !path.starts_with(dir) {
        return None;
    }
    let file = crate::fs::open_regular(&path).ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return None;
    }
    String::from_utf8(bytes).ok()
}

/// Flow packages under `root` (name, canonical path), sorted by name. Exactly
/// what keryx's `listFlowDirs` lists (real directories named `^\d{3}-`, see
/// `package`), minus names that are not one safe path component: anything
/// else (a file, a symlink, a folder with another name) is never shown and
/// never offered an action.
fn flow_dirs(root: &Path) -> Vec<(String, PathBuf)> {
    let Ok(entries) = std::fs::read_dir(root) else { return Vec::new() };
    let mut dirs: Vec<(String, PathBuf)> = entries
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = package::package_name(&e)?;
            let path = e.path().canonicalize().ok()?;
            path.starts_with(root).then_some((name, path))
        })
        .collect();
    dirs.sort_by(|a, b| a.0.cmp(&b.0));
    dirs
}

/// The card of one package, with its parsed `flow.json` when that parsed.
fn card_from_files(name: &str, mut read: impl FnMut(&str) -> Option<String>) -> (FlowCard, Option<Value>) {
    let Some(text) = read("flow.json") else {
        return (parse::broken_card(name, "flow.json is missing, unreadable or too large".to_string()), None);
    };
    let flow = match parse::parse_flow_json(&text) {
        Ok(flow) => flow,
        Err(e) => return (parse::broken_card(name, e), None),
    };
    let criteria_total = read("acceptance-criteria.md")
        .map(|md| parse::parse_criteria(&md, &Default::default(), &Default::default()).len());
    (parse::card_from_value(&flow, name, criteria_total), Some(flow))
}

pub fn list_flows(cwd: &Path) -> Result<Vec<FlowCard>, String> {
    let Some(root) = flows_root(cwd)? else { return Ok(Vec::new()) };
    Ok(flow_dirs(&root).iter().map(|(name, dir)| card_from_files(name, |file| read_inside(dir, file)).0).collect())
}

/// Read one flow by its package name (exact match, never by id).
pub fn get_flow(cwd: &Path, package: &str) -> Result<FlowDetail, String> {
    actions::validate_flow_dir(package)?;
    let root = flows_root(cwd)?.ok_or_else(|| format!("This project has no {FLOWS_SUBDIR} folder"))?;
    for (name, dir) in flow_dirs(&root) {
        if name != package {
            continue;
        }
        return Ok(detail_from_files(&name, |file| read_inside(&dir, file)));
    }
    Err(format!("Flow {package} was not found"))
}

pub(super) fn detail_from_files(name: &str, mut read: impl FnMut(&str) -> Option<String>) -> FlowDetail {
    let (card, flow) = card_from_files(name, &mut read);
    let body = flow.as_ref().map(parse::body_from_value);
    let (kinds, confirmed) = body.as_ref().map(|b| (b.kinds.clone(), b.confirmed.clone())).unwrap_or_default();
    let criteria = read("acceptance-criteria.md")
        .map(|md| parse::parse_criteria(&md, &kinds, &confirmed))
        .unwrap_or_default();
    let journal_md = read("journal.md").map(|md| parse::parse_journal(&md)).unwrap_or_default();
    let (tasks, signatures, completion_attempts, history) = match body {
        Some(b) => (b.tasks, b.signatures, b.completion_attempts, b.history),
        None => Default::default(),
    };
    FlowDetail {
        card,
        criteria,
        tasks,
        journal: parse::merge_journal(journal_md, history),
        docs: FlowDocs {
            description: read("description.md"),
            plan: read("plan.md"),
            context: read("context.md"),
        },
        signatures,
        completion_attempts,
    }
}

/// The `status` in the `flow.json` of the package at `dir`; `None` when the
/// file or the field cannot be read. Reads that one file only.
fn package_status(dir: &Path) -> Option<String> {
    let flow = parse::parse_flow_json(&read_inside(dir, "flow.json")?).ok()?;
    flow.get("status")?.as_str().map(str::to_string)
}

/// The canonical directory of the one flow package `package` under `cwd`;
/// refused when there is none.
pub fn require_flow_dir(cwd: &Path, package: &str) -> Result<PathBuf, String> {
    actions::validate_flow_dir(package)?;
    let root = flows_root(cwd)?.ok_or_else(|| format!("This project has no {FLOWS_SUBDIR} folder"))?;
    flow_dirs(&root)
        .into_iter()
        .find_map(|(name, dir)| (name == package).then_some(dir))
        .ok_or_else(|| format!("Flow {package} was not found"))
}

/// Runs an already validated `keryx flow` argv in the view's own project, on its host.
async fn run_project_flow(app: AppHandle, view: Webview, cwd: String, argv: Vec<String>) -> Result<actions::ActionResult, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(&app, &view)? {
        remote.require_cwd(&cwd)?;
        return tauri::async_runtime::spawn_blocking(move || remote.run_flow(&argv)).await.map_err(|e| e.to_string())?;
    }
    let root = app.state::<crate::panels::PanelRoots>().require_project(view.label(), &cwd)?;
    tauri::async_runtime::spawn_blocking(move || {
        let env = app.state::<AppState>().environment().clone();
        actions::run_action(&root.to_string_lossy(), argv, env, &settings::load_settings(&app))
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn flows_create(app: AppHandle, view: Webview, cwd: String, title: String) -> Result<actions::ActionResult, String> {
    run_project_flow(app, view, cwd, actions::create_argv(&title)?).await
}

/// The state of the discussion draft `draft`, or the flow created from it.
#[tauri::command]
pub async fn flows_draft(app: AppHandle, view: Webview, cwd: String, draft: String, action: actions::DraftAction) -> Result<actions::ActionResult, String> {
    run_project_flow(app, view, cwd, actions::draft_argv(&draft, action)?).await
}

#[tauri::command]
pub async fn flows_list(view: Webview, cwd: String) -> Result<Vec<FlowCard>, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        remote.require_cwd(&cwd)?;
        return tauri::async_runtime::spawn_blocking(move || remote.list_flows()).await.map_err(|e| e.to_string())?;
    }
    tauri::async_runtime::spawn_blocking(move || list_flows(Path::new(&cwd)))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn flows_get(view: Webview, cwd: String, dir: String) -> Result<FlowDetail, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        remote.require_cwd(&cwd)?;
        return tauri::async_runtime::spawn_blocking(move || remote.get_flow(&dir)).await.map_err(|e| e.to_string())?;
    }
    tauri::async_runtime::spawn_blocking(move || get_flow(Path::new(&cwd), &dir))
        .await
        .map_err(|e| e.to_string())?
}

/// The argv for `action` on `package` of the project at `cwd`, or why it is
/// refused. Validates before anything is resolved or spawned, and the package
/// must exist exactly: a name that does not resolve here would otherwise be
/// handed to keryx as a fuzzy reference.
pub fn prepare_action(cwd: &Path, package: &str, action: &actions::FlowAction) -> Result<Vec<String>, String> {
    let argv = actions::build_argv(package, action)?;
    let dir = require_flow_dir(cwd, package)?;
    // Flow 565: a closed flow takes no action from the board, not even a read-only one.
    actions::refuse_if_closed(package_status(&dir).as_deref())?;
    Ok(argv)
}

#[tauri::command]
pub async fn flows_action(
    app: AppHandle,
    view: Webview,
    cwd: String,
    dir: String,
    action: actions::FlowAction,
) -> Result<actions::ActionResult, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        remote.require_cwd(&cwd)?;
        return tauri::async_runtime::spawn_blocking(move || remote.flow_action(&dir, &action)).await.map_err(|e| e.to_string())?;
    }
    let root = app.state::<crate::panels::PanelRoots>().require_project(view.label(), &cwd)?;
    // Everything here blocks (the listing, the first login-env capture, the
    // settings file, keryx itself): none of it runs on an async worker.
    tauri::async_runtime::spawn_blocking(move || {
        let argv = prepare_action(&root, &dir, &action)?;
        let mut env = app.state::<AppState>().environment().clone();
        if action == actions::FlowAction::CheckComplete {
            env.extend(crate::review::project_github_env(&app, &root)?);
        }
        let settings = settings::load_settings(&app);
        actions::run_action(&root.to_string_lossy(), argv, env, &settings)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn flows_watch(
    app: AppHandle,
    view: Webview,
    state: State<'_, watch::FlowWatchers>,
    cwd: String,
) -> Result<(), String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(&app, &view)? {
        remote.require_cwd(&cwd)?;
        let label = view.label().to_string();
        let handle = app.clone();
        state.start_poll(app, view.label(), cwd, std::time::Duration::from_secs(15), move || {
            if handle.state::<crate::projects::ProjectWindows>().is_front(&label) { remote.flow_snapshot() } else { None }
        });
        return Ok(());
    }
    state.start(app, view.label(), &cwd)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/flows/project")
    }

    #[test]
    fn lists_fixture_flows_including_the_broken_one() {
        let cards = list_flows(&fixture()).unwrap();
        // id-map.json and README.md are files and never appear.
        assert_eq!(cards.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(), ["101", "102", "103", "103", "104"]);
        let good = &cards[0];
        assert_eq!(good.title, "A good flow");
        assert!(good.blocked);
        assert_eq!(good.previous_status.as_deref(), Some("in-progress"));
        assert_eq!(good.owner.as_deref(), Some("alice"));
        assert_eq!(good.pr_url.as_deref(), Some("https://github.com/o/r/pull/7"));
        assert_eq!((good.tasks_done, good.tasks_total), (2, 3));
        assert_eq!((good.ac_confirmed, good.ac_total), (1, 4));
        assert!(good.completion_exceptions);
        assert_eq!(good.dir, "101-2026-01-01-good-flow");
        assert_eq!(good.command_ref.as_deref(), Some("101-2026-01-01-good-flow"));
        assert!(good.id_valid);
        assert!(good.error.is_none());

        // FB1: a broken flow.json stays on the board as an error card.
        let broken = &cards[1];
        assert_eq!(broken.title, "102-2026-01-02-broken-flow");
        assert!(broken.error.as_deref().unwrap().contains("flow.json"));

        assert_eq!(cards[2].id, "103");
        assert_eq!(cards[2].status, "done");
        // two packages share id 103: only the directory tells them apart
        assert_eq!(cards[3].id, "103");
        assert_ne!(cards[2].dir, cards[3].dir);

        assert_eq!(cards[4].status, "closed");
        assert!(!cards[4].blocked);
        assert_eq!(cards[4].closure_kind.as_deref(), Some("abandoned"));
    }

    #[test]
    fn detail_merges_criteria_tasks_journal_and_docs() {
        let d = get_flow(&fixture(), "101-2026-01-01-good-flow").unwrap();
        assert_eq!(d.criteria.len(), 4);
        assert_eq!(d.criteria[0].kind.as_deref(), Some("exec"));
        assert_eq!(d.criteria[0].confirmed.as_ref().unwrap().note.as_deref(), Some("checked by hand"));
        assert_eq!(d.criteria[3].verify.as_deref(), Some("none — not testable"));
        assert_eq!(d.tasks.len(), 3);
        assert_eq!(d.tasks[1].depends_on, ["T1"]);
        assert_eq!(d.tasks[1].attempts, 1); // started, then failed: one try
        assert_eq!(d.tasks[1].last_attempt.as_ref().unwrap().detail.as_deref(), Some("tests red"));
        assert_eq!(d.tasks[2].disposition_reason.as_deref(), Some("not needed"));
        // journal (4 lines incl. the colon one) + history, deduped on (at, event).
        let events: Vec<_> = d.journal.iter().map(|j| j.event.as_str()).collect();
        assert_eq!(events, ["blocked", "note", "task-attempt", "flow created", "created"]);
        assert_eq!(d.journal[1].detail.as_deref(), Some("something: with a colon in the detail"));
        assert_eq!(d.docs.description.as_deref().map(str::trim), Some("Describe the flow."));
        assert!(d.docs.context.is_none());
        assert_eq!(d.signatures.len(), 1);
        assert_eq!(d.completion_attempts.len(), 1);
    }

    #[test]
    fn detail_of_a_broken_flow_is_the_error_card() {
        let d = get_flow(&fixture(), "102-2026-01-02-broken-flow").unwrap();
        assert!(d.card.error.is_some());
        assert!(d.tasks.is_empty() && d.journal.is_empty());
    }

    #[test]
    fn dirs_that_escape_or_do_not_exist_are_refused() {
        assert!(get_flow(&fixture(), "../..").is_err());
        assert!(get_flow(&fixture(), "101/../x").is_err());
        assert!(get_flow(&fixture(), "-101").is_err());
        assert!(get_flow(&fixture(), "999-nope").unwrap_err().contains("not found"));
        // a bare id is not a directory name: refused before any lookup
        assert!(get_flow(&fixture(), "101").unwrap_err().contains("Invalid flow directory"));
        assert!(require_flow_dir(&fixture(), "101-2026-01-01-good-flow").is_ok());
        assert!(require_flow_dir(&fixture(), "101").is_err());
        assert!(require_flow_dir(&fixture(), "../flows").is_err());
    }

    #[test]
    fn two_packages_sharing_an_id_are_addressed_by_directory() {
        let a = get_flow(&fixture(), "103-2026-01-03-numeric-id").unwrap();
        let b = get_flow(&fixture(), "103-2026-01-04-duplicate-id").unwrap();
        assert_eq!(a.card.id, "103");
        assert_eq!(b.card.id, "103");
        assert_eq!(a.card.title, "Numeric id");
        assert_eq!(b.card.title, "Duplicate id");
    }

    #[test]
    fn symlinks_out_of_the_flows_folder_are_not_followed() {
        let tmp = tempfile::tempdir().unwrap();
        let outside = tmp.path().join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("flow.json"), r#"{"id":"999","title":"escaped","status":"done","tasks":[]}"#).unwrap();
        std::fs::write(tmp.path().join("secret.md"), "secret").unwrap();

        let project = tmp.path().join("proj");
        let flows = project.join(".metaproject/flows");
        let good = flows.join("001-2026-01-01-ok");
        std::fs::create_dir_all(&good).unwrap();
        std::fs::write(good.join("flow.json"), r#"{"id":"1","title":"ok","status":"ready","tasks":[]}"#).unwrap();
        // a directory symlink pointing outside, and a file symlink inside a good flow
        std::os::unix::fs::symlink(&outside, flows.join("002-escape")).unwrap();
        std::os::unix::fs::symlink(tmp.path().join("secret.md"), good.join("description.md")).unwrap();

        let cards = list_flows(&project).unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].id, "1");
        assert!(get_flow(&project, "002-escape").is_err());
        assert!(get_flow(&project, "001-2026-01-01-ok").unwrap().docs.description.is_none());

        // the flows folder itself symlinked out of the project is refused
        let project2 = tmp.path().join("proj2");
        std::fs::create_dir_all(project2.join(".metaproject")).unwrap();
        std::os::unix::fs::symlink(&flows, project2.join(".metaproject/flows")).unwrap();
        assert!(list_flows(&project2).is_err());
    }

    #[test]
    fn only_real_package_directories_are_listed_and_offered_actions() {
        let tmp = tempfile::tempdir().unwrap();
        let flows = tmp.path().join(".metaproject/flows");
        let live = flows.join("493-2026-11-15-shell-images");
        std::fs::create_dir_all(&live).unwrap();
        std::fs::write(live.join("flow.json"), r#"{"id":"493","title":"live","status":"ready","tasks":[]}"#).unwrap();
        // Not packages: keryx would resolve `shell-images` by slug to the live
        // flow above, so an action from such a card would hit the wrong flow.
        for other in ["shell-images", "notes", "1234-2026-01-01-x"] {
            std::fs::create_dir_all(flows.join(other)).unwrap();
            std::fs::write(flows.join(other).join("flow.json"), r#"{"id":"9","status":"ready"}"#).unwrap();
        }
        // Packages keryx lists although its slugify would not write these names.
        for listed in ["494-2026-11-15-Upper", "495-a.b"] {
            std::fs::create_dir_all(flows.join(listed)).unwrap();
            std::fs::write(flows.join(listed).join("flow.json"), r#"{"id":"9","status":"ready"}"#).unwrap();
        }
        // A package-named symlink to a package inside the flows folder.
        std::os::unix::fs::symlink(&live, flows.join("496-2026-11-15-alias")).unwrap();

        let cards = list_flows(tmp.path()).unwrap();
        assert_eq!(
            cards.iter().map(|c| c.dir.as_str()).collect::<Vec<_>>(),
            ["493-2026-11-15-shell-images", "494-2026-11-15-Upper", "495-a.b"]
        );
        assert!(prepare_action(tmp.path(), "494-2026-11-15-Upper", &actions::FlowAction::Start).is_ok());

        let block = actions::FlowAction::Block { reason: "waiting".into() };
        assert_eq!(
            prepare_action(tmp.path(), "493-2026-11-15-shell-images", &block).unwrap(),
            ["flow", "block", "493-2026-11-15-shell-images", "--reason", "waiting"]
        );
        for refused in [
            "shell-images",
            "notes",
            "1234-2026-01-01-x",
            "496-2026-11-15-alias",
            "493",
        ] {
            assert!(prepare_action(tmp.path(), refused, &block).is_err(), "{refused}");
            assert!(get_flow(tmp.path(), refused).is_err(), "{refused}");
        }
        // A well-formed name that is not on disk is refused too.
        assert!(prepare_action(tmp.path(), "497-2026-11-15-gone", &block).unwrap_err().contains("not found"));
    }

    #[test]
    fn a_closed_flow_reads_its_closure_and_is_refused_every_action() {
        let tmp = tempfile::tempdir().unwrap();
        let flows = tmp.path().join(".metaproject/flows");
        let closed = flows.join("565-2026-12-22-closed");
        std::fs::create_dir_all(&closed).unwrap();
        std::fs::write(
            closed.join("flow.json"),
            r#"{"id":"565","title":"closed","status":"closed","tasks":[],"closure":{"kind":"abandoned","reason":"no longer needed","closedAt":"2026-12-22T10:00:00.000Z"}}"#,
        )
        .unwrap();
        let open = flows.join("566-2026-12-22-open");
        std::fs::create_dir_all(&open).unwrap();
        std::fs::write(open.join("flow.json"), r#"{"id":"566","title":"open","status":"ready","tasks":[]}"#).unwrap();

        let cards = list_flows(tmp.path()).unwrap();
        assert_eq!(cards[0].status, "closed");
        assert!(!cards[0].blocked);
        assert_eq!(cards[0].closure_kind.as_deref(), Some("abandoned"));
        assert_eq!(cards[0].closure_reason.as_deref(), Some("no longer needed"));
        assert_eq!(cards[0].closed_at.as_deref(), Some("2026-12-22T10:00:00.000Z"));
        assert!(cards[1].closure_kind.is_none() && cards[1].closed_at.is_none());

        let block = actions::FlowAction::Block { reason: "waiting".into() };
        for action in [
            actions::FlowAction::Start,
            actions::FlowAction::Unblock,
            actions::FlowAction::Freeze,
            actions::FlowAction::Next,
            actions::FlowAction::CheckComplete,
            block.clone(),
            actions::FlowAction::TaskDone { task_id: "T1".into() },
        ] {
            let refusal = prepare_action(tmp.path(), "565-2026-12-22-closed", &action).unwrap_err();
            assert!(refusal.contains("closed"), "{action:?}: {refusal}");
        }
        assert!(prepare_action(tmp.path(), "566-2026-12-22-open", &block).is_ok());
    }

    #[test]
    fn a_flow_whose_status_cannot_be_read_is_refused() {
        let refusal = prepare_action(&fixture(), "102-2026-01-02-broken-flow", &actions::FlowAction::Next).unwrap_err();
        assert!(refusal.contains("could not be read"), "{refusal}");
    }

    #[test]
    fn a_project_without_flows_lists_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        assert!(list_flows(tmp.path()).unwrap().is_empty());
        assert!(list_flows(&tmp.path().join("nope")).is_err());
    }

    #[test]
    fn card_json_uses_camel_case_keys() {
        let cards = list_flows(&fixture()).unwrap();
        let v = serde_json::to_value(&cards[0]).unwrap();
        for key in [
            "id", "idValid", "dir", "commandRef", "title", "status", "previousStatus", "blocked", "owner", "prUrl", "baseBranch",
            "tasksDone", "tasksTotal", "acTotal", "acConfirmed", "updatedAt", "completionExceptions", "error",
        ] {
            assert!(v.get(key).is_some(), "missing {key}");
        }
    }
}

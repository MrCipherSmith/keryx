//! Keryx owns the pending decision. A terminal host is an optional destination for its click.
use super::host::{self, Host};
use crate::projects::{MenuSession, MenuTarget, SessionStatus};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant, SystemTime},
};
use tauri::{AppHandle, Manager, Webview, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;

const WINDOW_PREFIX: &str = "decision-";
const RECORD_LIMIT: u64 = 128 * 1024;
const STALE: Duration = Duration::from_secs(30);

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "lowercase")]
enum Source {
    Shell,
    Serve,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Permission,
    Question,
}

#[derive(Deserialize, Serialize)]
struct Choice {
    id: String,
    label: String,
    #[serde(default)]
    description: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Decision {
    version: u8,
    id: String,
    pid: i32,
    #[serde(default)]
    created_ms: u64,
    source: Source,
    session_id: String,
    project: String,
    title: String,
    kind: Kind,
    detail: String,
    #[serde(default)]
    reason_step: bool,
    #[serde(default)]
    options: Vec<Choice>,
    #[serde(default)]
    allow_freeform: bool,
    #[serde(default, skip_serializing)]
    host: Option<Host>,
}

pub(super) fn directory(app: &AppHandle) -> PathBuf {
    let state = app.state::<crate::bridge::AppState>();
    let env = state.environment();
    env.get("XDG_DATA_HOME")
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            std::env::home_dir()
                .unwrap_or_default()
                .join(".local/share")
        })
        .join("keryx/menu-decisions")
}

fn valid_id(s: &str) -> bool {
    let s = s.strip_suffix("-reason").unwrap_or(s);
    s.len() == 36
        && s.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_hexdigit()
            }
        })
}

fn private_dir(path: &Path) -> bool {
    fs::symlink_metadata(path)
        .is_ok_and(|m| m.is_dir() && m.uid() == unsafe { libc::geteuid() } && m.mode() & 0o077 == 0)
}

fn read_private<T: DeserializeOwned>(path: &Path, limit: u64) -> Option<(T, SystemTime)> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .ok()?;
    let meta = file.metadata().ok()?;
    if !meta.is_file()
        || meta.uid() != unsafe { libc::geteuid() }
        || meta.mode() & 0o077 != 0
        || meta.len() > limit
    {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(limit + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > limit {
        return None;
    }
    Some((serde_json::from_slice(&bytes).ok()?, meta.modified().ok()?))
}

fn read(dir: &Path, id: &str) -> Option<Decision> {
    if !valid_id(id) || !private_dir(dir) {
        return None;
    }
    let (decision, updated) =
        read_private::<Decision>(&dir.join(format!("{id}.json")), RECORD_LIMIT)?;
    if decision.version != 1
        || decision.reason_step != id.ends_with("-reason")
        || decision.id != id
        || decision.session_id.is_empty()
        || decision.pid <= 0
        || unsafe { libc::kill(decision.pid, 0) } != 0
        || updated.elapsed().unwrap_or_default() > STALE
    {
        return None;
    }
    Some(decision)
}

// One row per session even when two concurrent serve turns both need approval.
pub(super) fn sessions(dir: &Path) -> Vec<MenuSession> {
    let mut groups = BTreeMap::new();
    if !private_dir(dir) {
        return vec![];
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return vec![];
    };
    for entry in entries.flatten() {
        let file = entry.file_name();
        let Some(id) = file.to_str().and_then(|s| s.strip_suffix(".json")) else {
            continue;
        };
        let Some(d) = read(dir, id) else { continue };
        let key = (d.source, d.project.clone(), d.session_id.clone());
        groups.entry(key).or_insert_with(Vec::new).push(d);
    }
    groups
        .into_values()
        .map(|mut pending| {
            pending.sort_by(|a, b| (a.created_ms, &a.id).cmp(&(b.created_ms, &b.id)));
            let ask = pending.iter().any(|d| d.kind == Kind::Question);
            let approval = pending.iter().any(|d| d.kind == Kind::Permission);
            let status = match (ask, approval) {
                (true, true) => SessionStatus::QuestionAndPermission,
                (true, false) => SessionStatus::Question,
                _ => SessionStatus::Permission,
            };
            let d = pending.swap_remove(0);
            let owner = if d.source == Source::Shell {
                "Shell"
            } else {
                "Serve"
            };
            let label = if d.title.trim().is_empty() {
                &d.session_id
            } else {
                &d.title
            };
            MenuSession {
                title: format!("{owner} · {label}"),
                target: MenuTarget::LocalDecision(d.id),
                project: d.project,
                id: d.session_id,
                status,
            }
        })
        .collect()
}

pub(super) fn open(app: &AppHandle, id: &str) {
    if !valid_id(id) {
        return;
    }
    let app = app.clone();
    let id = id.to_string();
    thread::spawn(move || {
        let Some(d) = read(&directory(&app), &id) else {
            super::refresh(&app);
            return;
        };
        if let Some(parent) = id.strip_suffix("-reason") {
            if let Some(window) = app.get_webview_window(&format!("{WINDOW_PREFIX}{parent}")) {
                if window.unminimize().and_then(|_| window.show()).and_then(|_| window.set_focus()).is_ok() {
                    return;
                }
            }
        }
        if d.source == Source::Shell && d.host.as_ref().is_some_and(host::focus) {
            return;
        }
        let label = format!("{WINDOW_PREFIX}{id}");
        let show = || -> tauri::Result<()> {
            if let Some(w) = app.get_webview_window(&label) {
                w.unminimize()?;
                w.show()?;
                return w.set_focus();
            }
            let dev_url = crate::navigation::dev_url(&app);
            let w = WebviewWindowBuilder::new(&app, label, WebviewUrl::App("index.html".into()))
                .title("Keryx · Decision")
                .inner_size(600., 480.)
                .min_inner_size(360., 300.)
                .on_navigation(move |url| {
                    crate::navigation::navigation_allowed(url, dev_url.as_ref())
                })
                .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
                .build()?;
            w.set_focus()
        };
        if let Err(error) = show() {
            app.dialog()
                .message(error.to_string())
                .title("Could not open the decision")
                .show(|_| {});
        }
    });
}

fn selected_id(view: &Webview) -> Result<&str, String> {
    view.label()
        .strip_prefix(WINDOW_PREFIX)
        .filter(|id| valid_id(id))
        .ok_or_else(|| "Open the decision from the Keryx menu.".to_string())
}

#[tauri::command]
pub(crate) async fn menu_decision_read(
    app: AppHandle,
    webview: Webview,
) -> Result<Option<Decision>, String> {
    let id = selected_id(&webview)?.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        let dir = directory(&app);
        read(&dir, &id).or_else(|| read(&dir, &format!("{id}-reason")))
    })
        .await
        .map_err(|e| e.to_string())
}

#[derive(Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Answer {
    Option { choice: String },
    Own { text: String },
}

fn submit(dir: &Path, id: &str, answer: &Answer) -> Result<(), String> {
    let decision = read(dir, id).ok_or("This decision is no longer pending.")?;
    let permitted = match answer {
        Answer::Option { choice } => decision.options.iter().any(|o| o.id == *choice),
        Answer::Own { text } => {
            decision.allow_freeform && !text.trim().is_empty() && text.len() <= 8000
        }
    };
    if !permitted {
        return Err("This answer is unavailable for this decision.".into());
    }
    // Publish complete bytes once. Pollers never see partial JSON and concurrent answers cannot replace each other.
    let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|e| e.to_string())?;
    serde_json::to_writer(&mut temp, answer).map_err(|e| e.to_string())?;
    temp.flush().map_err(|e| e.to_string())?;
    temp.persist_noclobber(dir.join(format!("{id}.answer.json")))
        .map_err(|e| {
            if e.error.kind() == std::io::ErrorKind::AlreadyExists {
                "An answer is already being delivered.".into()
            } else {
                e.error.to_string()
            }
        })?;
    let ack_path = dir.join(format!("{id}.ack.json"));
    let deadline = Instant::now() + Duration::from_secs(6);
    #[derive(Deserialize)]
    struct Receipt {
        applied: bool,
    }
    while Instant::now() < deadline {
        if let Some((receipt, _)) = read_private::<Receipt>(&ack_path, 1024) {
            let _ = fs::remove_file(&ack_path);
            return if receipt.applied {
                Ok(())
            } else {
                Err("The session no longer accepts this answer.".into())
            };
        }
        thread::sleep(Duration::from_millis(100));
    }
    Err("The session has not confirmed your answer. Check the original session.".into())
}

#[tauri::command]
pub(crate) async fn menu_decision_answer(
    app: AppHandle,
    webview: Webview,
    answer: Answer,
    reason_step: Option<bool>,
) -> Result<(), String> {
    let owner = selected_id(&webview)?;
    let id = if reason_step == Some(true) && !owner.ends_with("-reason") {
        format!("{owner}-reason")
    } else {
        owner.to_owned()
    };
    tauri::async_runtime::spawn_blocking(move || submit(&directory(&app), &id, &answer))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn menu_decision_close(webview: Webview) -> Result<(), String> {
    selected_id(&webview)?;
    webview.window().close().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::fs::PermissionsExt;
    const ID: &str = "43f4e85d-9a78-44d8-8af0-3aee9d591ae9";
    const SECOND: &str = "11111111-1111-4111-8111-111111111111";
    fn dir() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
        dir
    }
    fn write(dir: &Path, id: &str, kind: &str) -> PathBuf {
        let path = dir.join(format!("{id}.json"));
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&path)
            .unwrap();
        let d = json!({"id":id,"version":1,"source":"shell","pid":std::process::id(),"sessionId":"session",
            "project":"/project","title":"Review","kind":kind,"detail":"What next?",
            "options":[{"id":"yes","label":"Continue"}],"allowFreeform":false});
        serde_json::to_writer(&mut file, &d).unwrap();
        path
    }
    #[test]
    fn one_row_opens_a_live_request_for_each_session() {
        let dir = dir();
        let first = write(dir.path(), ID, "question");
        write(dir.path(), SECOND, "permission");
        let rows = sessions(dir.path());
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].status, SessionStatus::QuestionAndPermission);
        fs::remove_file(first).unwrap();
        assert_eq!(sessions(dir.path())[0].status, SessionStatus::Permission);
    }
    #[test]
    fn reason_has_a_separate_mailbox_from_the_answer_and_other_questions() {
        let root = dir();
        let dir = root.path();
        let reason_id = format!("{ID}-reason");
        let path = write(dir, &reason_id, "question");
        let mut record: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        record["reasonStep"] = json!(true);
        fs::write(path, serde_json::to_vec(&record).unwrap()).unwrap();
        assert!(read(dir, &reason_id).unwrap().reason_step);
        assert!(read(dir, ID).is_none());
        assert!(read(dir, &format!("{SECOND}-reason")).is_none());
        assert!(!valid_id(&format!("{reason_id}-reason")));
        assert!(submit(dir, ID, &Answer::Option { choice: "yes".into() }).is_err());
    }

    #[test]
    fn foreign_window_paths_and_stale_or_public_files_cannot_supply_an_answer() {
        let dir = dir();
        let path = write(dir.path(), ID, "permission");
        let answer = Answer::Option {
            choice: "not-present".into(),
        };
        assert!(submit(dir.path(), ID, &answer).is_err());
        assert!(read(dir.path(), "../outside").is_none());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(read(dir.path(), ID).is_none());
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        let file = fs::File::open(path).unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(60))
            .unwrap();
        assert!(read(dir.path(), ID).is_none());
    }
    #[test]
    fn only_a_receipt_from_the_owning_request_confirms_delivery() {
        let dir = dir();
        write(dir.path(), ID, "permission");
        let root = dir.path().to_path_buf();
        let owner = thread::spawn(move || {
            let until = Instant::now() + Duration::from_secs(3);
            let path = root.join(format!("{ID}.answer.json"));
            let answer = loop {
                if let Some((a, _)) = read_private::<Answer>(&path, 1024) {
                    break a;
                }
                assert!(Instant::now() < until);
                thread::sleep(Duration::from_millis(10));
            };
            assert!(matches!(answer,Answer::Option{choice} if choice=="yes"));
            let mut ack = tempfile::NamedTempFile::new_in(&root).unwrap();
            write!(ack, "{{\"applied\":true}}").unwrap();
            ack.persist(root.join(format!("{ID}.ack.json"))).unwrap();
        });
        submit(
            dir.path(),
            ID,
            &Answer::Option {
                choice: "yes".into(),
            },
        )
        .unwrap();
        owner.join().unwrap();
    }
}

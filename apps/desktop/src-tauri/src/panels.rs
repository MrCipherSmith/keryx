//! Tauri commands of the side panel's terminal tabs (D-13).
//!
//! Every command acts on the calling project view's own tabs only (keyed by
//! the view's label, not its host window's): a tab id from
//! another view is refused by `PtyManager::get`.

use crate::bridge::AppState;
use crate::ssh_workspace::RemoteProject;
use crate::pty::{ExitHook, OpenSpec, Owner, PtyEvent, PtyManager, PtyTail, TabInfo};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State, Webview};

/// Canonical project roots assigned by the host when creating project views.
#[derive(Default)]
pub struct PanelRoots(Mutex<HashMap<String, PathBuf>>);

impl PanelRoots {
    pub fn set(&self, window: &str, root: PathBuf) {
        self.0.lock().unwrap().insert(window.to_string(), root);
    }

    pub fn get(&self, window: &str) -> Option<PathBuf> {
        self.0.lock().unwrap().get(window).cloned()
    }

    pub fn require_project(&self, window: &str, cwd: &str) -> Result<PathBuf, String> {
        let root = self.get(window).ok_or("Open a project first")?;
        if project_dir(cwd)? != root {
            return Err("The requested folder does not belong to this project view".into());
        }
        Ok(root)
    }

    pub fn remove(&self, window: &str) {
        self.0.lock().unwrap().remove(window);
    }
}

pub fn project_dir(cwd: &str) -> Result<PathBuf, String> {
    let p = Path::new(cwd);
    if !p.is_absolute() || !p.is_dir() {
        return Err(format!("{cwd} is not a folder"));
    }
    p.canonicalize().map_err(|e| format!("Could not resolve project folder {cwd}: {e}"))
}

fn sink(channel: Channel<PtyEvent>) -> crate::pty::Sink {
    Box::new(move |e| {
        let _ = channel.send(e);
    })
}

/// The environment of a tab in `root`: the login-shell environment (this process's while none was
/// captured) plus the project's GitHub account.
fn tab_env(app: &AppHandle, root: &Path) -> Result<HashMap<String, String>, String> {
    let env = app.state::<AppState>().environment().clone();
    let mut env = if env.is_empty() { std::env::vars().collect() } else { env };
    env.extend(crate::review::project_github_env(app, root)?);
    Ok(env)
}

/// Open a tab for `owner` in `root`; the view attaches afterwards and gets the
/// output so far replayed. Agent tabs are announced to the window.
pub fn open_tab(app: &AppHandle, window: &str, root: &Path, owner: Owner, cols: u16, rows: u16, session_id: Option<&str>) -> Result<TabInfo, String> {
    let env = tab_env(app, root)?;
    let pty = app.state::<PtyManager>().open(OpenSpec { window, session_id, owner, cwd: root, env: &env, cols, rows, program: None, title: None, on_exit: None })?;
    let info = pty.info();
    if owner == Owner::Agent {
        let _ = app.emit_to(window, "panel://terminal", &info);
    }
    Ok(info)
}

enum RemoteCommand<'a> {
    Shell,
    Argv(&'a [String]),
    Command(&'a str),
}

fn terminal_args(target: &RemoteProject, command: RemoteCommand<'_>) -> Result<Vec<String>, String> {
    use crate::ssh::shell_word;
    let cwd = shell_word(&target.path);
    let (mode, args) = match command {
        RemoteCommand::Shell => ("shell", vec![]),
        RemoteCommand::Argv(argv) if argv.first().is_some_and(|s| !s.is_empty()) =>
            ("argv", argv.iter().map(String::as_str).collect()),
        RemoteCommand::Command(text) if !text.trim().is_empty() => ("command", vec![text]),
        _ => return Err("Nothing to run".into()),
    };
    let helper = shell_word(include_str!("ssh_workspace/project_exec.py"));
    let args = args.into_iter().map(shell_word).collect::<Vec<_>>().join(" ");
    let script = format!("cd {cwd} || exit 1; exec python3 -I -c {helper} {mode} {args}");
    // A login shell loads the remote user's PATH. Re-enter the checkout afterwards,
    // as a startup file may have changed directories.
    let login = format!("exec \"${{SHELL:-/bin/sh}}\" -ilc {}", shell_word(&script));
    let mut args = crate::ssh::command_args(&target.host, login)?;
    args[0] = "-tt".into(); // remote job control and resize over our local PTY
    Ok(args)
}

fn open_remote_tab(app: &AppHandle, window: &str, target: &RemoteProject, command: RemoteCommand<'_>, title: Option<&str>, size: (u16, u16), session_id: Option<&str>) -> Result<TabInfo, String> {
    let owned = terminal_args(target, command)?;
    let args = owned.iter().map(String::as_str).collect::<Vec<_>>();
    let env = app.state::<AppState>().environment().clone();
    let ssh = crate::locator::which("ssh", env.get("PATH").map(std::ffi::OsStr::new)).ok_or("OpenSSH was not found")?;
    let label = format!("SSH · {}", target.host);
    let pty = app.state::<PtyManager>().open_in(OpenSpec {
        window, session_id, owner: Owner::User, cwd: Path::new(&target.path), env: &env,
        cols: size.0, rows: size.1, program: Some((ssh.to_str().ok_or("Invalid SSH executable path")?, &args)),
        title: Some(title.unwrap_or(&label)), on_exit: Some(announce_exit(app, window)),
    }, Path::new("/"))?;
    Ok(pty.info())
}

fn terminal_target(app: &AppHandle, view: &Webview, cwd: &str) -> Result<Option<RemoteProject>, String> {
    let target = RemoteProject::for_view(app, view)?;
    if let Some(t) = &target {
        t.require_cwd(cwd)?;
    } else if app.state::<PanelRoots>().get(view.label()).is_none() {
        return Err("Open a project before starting a terminal".into());
    }
    Ok(target)
}

#[tauri::command]
pub async fn pty_open(
    app: AppHandle,
    view: Webview,
    cwd: String,
    cols: u16,
    rows: u16,
    session_id: Option<String>,
) -> Result<TabInfo, String> {
    if let Some(target) = terminal_target(&app, &view, &cwd)? {
        let label = view.label().to_owned();
        return tauri::async_runtime::spawn_blocking(move || open_remote_tab(&app, &label, &target, RemoteCommand::Shell, None, (cols, rows), session_id.as_deref()))
            .await.map_err(|e| e.to_string())?;
    }
    let root = project_dir(&cwd)?;
    let label = view.label().to_string();
    // The first call waits for the login-shell environment capture.
    tauri::async_runtime::spawn_blocking(move || open_tab(&app, &label, &root, Owner::User, cols, rows, session_id.as_deref()))
    .await
    .map_err(|e| e.to_string())?
}

/// Exit of a tab opened by `pty_open_run` or `pty_open_command`, announced to its window.
#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct PtyExit {
    pub id: u64,
    pub code: Option<u32>,
}

/// Sends `panel://pty-exit` to `window` when the tab's process ends, whether or not the tab is on screen.
fn announce_exit(app: &AppHandle, window: &str) -> ExitHook {
    let (app, window) = (app.clone(), window.to_string());
    Box::new(move |id, code| {
        let _ = app.emit_to(window.as_str(), "panel://pty-exit", &PtyExit { id, code });
    })
}

/// Open a tab whose process is `argv` itself (`/delegate`'s vendor CLI, D-14), in `root`, with the
/// login-shell environment. The window gets `panel://pty-exit` when it ends, whether or not the tab is
/// on screen. A program that cannot start is an error and no tab exists.
#[allow(clippy::too_many_arguments)]
pub fn open_run_tab(app: &AppHandle, window: &str, root: &Path, argv: &[String], title: &str, cols: u16, rows: u16, session_id: Option<&str>) -> Result<TabInfo, String> {
    let Some((program, rest)) = argv.split_first() else { return Err("Nothing to run".into()) };
    let env = tab_env(app, root)?;
    let rest: Vec<&str> = rest.iter().map(String::as_str).collect();
    let pty = app.state::<PtyManager>().open(OpenSpec {
        window, session_id,
        owner: Owner::User,
        cwd: root,
        env: &env,
        cols,
        rows,
        program: Some((program.as_str(), &rest)),
        title: Some(title),
        on_exit: Some(announce_exit(app, window)),
    })?;
    Ok(pty.info())
}

/// Open a tab whose process is the user's login shell running exactly `command` (`<shell> -l -i -c
/// <command>`, the Run button), in `root`, with a shell tab's login environment. Like a run tab, the
/// window gets `panel://pty-exit` when it ends; an empty command or a shell that cannot start is an
/// error and no tab exists.
#[allow(clippy::too_many_arguments)]
pub fn open_command_tab(app: &AppHandle, window: &str, root: &Path, command: &str, title: &str, cols: u16, rows: u16, session_id: Option<&str>) -> Result<TabInfo, String> {
    let env = tab_env(app, root)?;
    let pty = app.state::<PtyManager>().open_command(
        OpenSpec {
            window, session_id,
            owner: Owner::User,
            cwd: root,
            env: &env,
            cols,
            rows,
            program: None,
            title: Some(title),
            on_exit: Some(announce_exit(app, window)),
        },
        command,
    )?;
    Ok(pty.info())
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pty_open_run(
    app: AppHandle,
    view: Webview,
    cwd: String,
    argv: Vec<String>,
    title: String,
    cols: u16,
    rows: u16,
    session_id: Option<String>,
) -> Result<TabInfo, String> {
    if let Some(target) = terminal_target(&app, &view, &cwd)? {
        let label = view.label().to_owned();
        return tauri::async_runtime::spawn_blocking(move || open_remote_tab(&app, &label, &target, RemoteCommand::Argv(&argv), Some(&title), (cols, rows), session_id.as_deref()))
            .await.map_err(|e| e.to_string())?;
    }
    let root = project_dir(&cwd)?;
    let label = view.label().to_string();
    tauri::async_runtime::spawn_blocking(move || open_run_tab(&app, &label, &root, &argv, &title, cols, rows, session_id.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn pty_open_command(
    app: AppHandle,
    view: Webview,
    cwd: String,
    command: String,
    title: String,
    cols: u16,
    rows: u16,
    session_id: Option<String>,
) -> Result<TabInfo, String> {
    if let Some(target) = terminal_target(&app, &view, &cwd)? {
        let label = view.label().to_owned();
        return tauri::async_runtime::spawn_blocking(move || open_remote_tab(&app, &label, &target, RemoteCommand::Command(&command), Some(&title), (cols, rows), session_id.as_deref()))
            .await.map_err(|e| e.to_string())?;
    }
    let root = project_dir(&cwd)?;
    let label = view.label().to_string();
    tauri::async_runtime::spawn_blocking(move || open_command_tab(&app, &label, &root, &command, &title, cols, rows, session_id.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// The last `lines` lines of a tab's output as plain text, also after its process exited, and whether
/// the tab's 1 MiB ring dropped earlier output (`truncated`).
#[tauri::command]
pub async fn pty_tail(app: AppHandle, view: Webview, id: u64, lines: usize) -> Result<PtyTail, String> {
    let label = view.label().to_string();
    // Up to the whole 1 MiB ring is decoded: off the main thread.
    tauri::async_runtime::spawn_blocking(move || app.state::<PtyManager>().tail(&label, id, lines))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn pty_attach(view: Webview, ptys: State<'_, PtyManager>, id: u64, on_event: Channel<PtyEvent>) -> Result<TabInfo, String> {
    let pty = ptys.get(view.label(), id)?;
    pty.attach(sink(on_event));
    Ok(pty.info())
}

#[tauri::command]
pub fn pty_write(view: Webview, ptys: State<'_, PtyManager>, id: u64, data: String) -> Result<(), String> {
    ptys.get(view.label(), id)?.write(data.as_bytes())
}

#[tauri::command]
pub fn pty_resize(view: Webview, ptys: State<'_, PtyManager>, id: u64, cols: u16, rows: u16) -> Result<(), String> {
    ptys.get(view.label(), id)?.resize(cols, rows)
}

#[tauri::command]
pub async fn pty_close(app: AppHandle, view: Webview, id: u64) -> Result<(), String> {
    let label = view.label().to_string();
    tauri::async_runtime::spawn_blocking(move || app.state::<PtyManager>().close(&label, id))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn pty_list(view: Webview, ptys: State<'_, PtyManager>) -> Vec<TabInfo> {
    ptys.list(view.label())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_project_view_accepts_only_its_registered_root() {
        let a = tempfile::tempdir().unwrap();
        let b = tempfile::tempdir().unwrap();
        let roots = PanelRoots::default();
        let root = project_dir(a.path().to_str().unwrap()).unwrap();
        let alias = a.path().join(".");
        assert!(roots.require_project("view", alias.to_str().unwrap()).is_err());
        roots.set("view", root.clone());
        assert_eq!(roots.require_project("view", alias.to_str().unwrap()).unwrap(), root);
        assert!(roots.require_project("view", b.path().to_str().unwrap()).is_err());
        assert!(roots.require_project("other", alias.to_str().unwrap()).is_err());
    }
}

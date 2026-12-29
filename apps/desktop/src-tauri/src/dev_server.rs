//! The project's dev server for the agent (`browser_serve`): the command comes from the project's own
//! package.json, the user sees it once and agrees, and it then runs in a terminal tab of the panel.
//!
//! The agreement is kept in the app's settings, never in the project: a cloned project brings no
//! agreement of its own. It holds for the exact text of the script (with its `pre` and `post`
//! scripts); any change asks again.

use crate::bridge::AppState;
use crate::browser;
use crate::chromium::{cancel, consent};
use crate::panels::PanelRoots;
use crate::pty::{plain_text, tail_lines, OpenSpec, Owner, Pty, PtyManager};
use crate::settings;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::net::{TcpStream, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, Url};

/// How long the server gets to say its address and answer there.
const START: Duration = Duration::from_secs(45);
/// The scripts tried when the agent names none, in this order.
const USUAL: [&str; 3] = ["dev", "start", "serve"];
/// The lockfile that tells which program runs the scripts.
const MANAGERS: [(&str, &str); 6] =
    [("bun.lock", "bun"), ("bun.lockb", "bun"), ("pnpm-lock.yaml", "pnpm"), ("yarn.lock", "yarn"), ("package-lock.json", "npm"), ("npm-shrinkwrap.json", "npm")];

/// What a line about a port that another program holds has, and one that says the server is up.
const TAKEN: [&str; 6] = ["in use", "eaddrinuse", "error", "trying", "occupied", "not available"];
const UP: [&str; 5] = ["listening", "running", "started", "ready", "serving"];
/// A server that prints its address and then fails has ended by then, or has named another address.
const STEADY: Duration = Duration::from_millis(600);

/// A command to start the server, and what the user agrees to.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Command {
    /// The package's folder in the project; empty for the project itself.
    pub folder: String,
    pub script: String,
    /// What is run: `bun run dev`.
    pub command: String,
    /// What package.json has for it, one line per script.
    pub runs: String,
}

/// The servers started, by project view, folder and script.
#[derive(Default)]
pub struct DevServers(Mutex<HashMap<(String, String, String), u64>>);

/// The command for `script` (or the usual one) of the package in `folder` of the project at `root`.
fn find(root: &Path, folder: &str, script: Option<&str>) -> Result<(PathBuf, Command), String> {
    let root = root.canonicalize().map_err(|e| e.to_string())?;
    let dir = root.join(folder).canonicalize().map_err(|_| format!("The project has no folder {folder:?}"))?;
    let inside = dir.strip_prefix(&root).map_err(|_| format!("{folder:?} is outside the project"))?;
    let folder = inside.display().to_string();
    let file = dir.join("package.json");
    let text = std::fs::read_to_string(&file)
        .map_err(|_| format!("There is no package.json in {}. Name another folder, or start the server with terminal_run.", if folder.is_empty() { "the project" } else { &folder }))?;
    let package: Value = serde_json::from_str(&text).map_err(|e| format!("{} cannot be read: {e}", file.display()))?;
    let scripts = package.get("scripts").and_then(Value::as_object);
    let body = |name: &str| scripts.and_then(|s| s.get(name)).and_then(Value::as_str);
    let named = || scripts.map(|s| s.keys().cloned().collect::<Vec<_>>().join(", ")).filter(|s| !s.is_empty()).unwrap_or_else(|| "none".into());
    let script = match script {
        Some(s) => Some(s).filter(|s| body(s).is_some()),
        None => USUAL.into_iter().find(|s| body(s).is_some()),
    }
    .ok_or_else(|| format!("package.json has no such script; it has: {}", named()))?;
    if script.starts_with('-') || !script.chars().all(|c| c.is_ascii_alphanumeric() || "-_:.".contains(c)) {
        return Err(format!("The script name {script:?} cannot be run from here"));
    }
    let manager = dir.ancestors().take_while(|d| d.starts_with(&root)).find_map(|d| MANAGERS.iter().find(|(lock, _)| d.join(lock).is_file())).map_or("npm", |(_, m)| m);
    let runs: Vec<String> = ["pre", "", "post"].iter().map(|p| format!("{p}{script}")).filter_map(|name| Some(format!("{name}: {}", body(&name)?))).collect();
    Ok((dir, Command { folder, script: script.into(), command: format!("{manager} run {script}"), runs: runs.join("\n") }))
}

/// The address the server says it listens on, in its output.
fn address(output: &str) -> Option<String> {
    let local = |token: &str| {
        let token = token.trim_end_matches(|c: char| !(c.is_ascii_alphanumeric() || c == '/'));
        let mut url = Url::parse(token).ok().filter(|u| consent::is_local(u) && u.host_str().is_some())?;
        // Every address of the machine: the page is opened by this one.
        if url.host_str() == Some("0.0.0.0") {
            url.set_host(Some("localhost")).ok()?;
        }
        Some(url.to_string())
    };
    // A line about a port that is taken names another program's address.
    let lines: Vec<String> = output.lines().filter(|l| !TAKEN.iter().any(|t| l.to_ascii_lowercase().contains(t))).map(String::from).collect();
    let starts = lines.iter().flat_map(|l| l.match_indices("http").map(|(i, _)| &l[i..])).filter(|s| s.starts_with("http://") || s.starts_with("https://"));
    if let Some(url) = starts.filter_map(|s| local(s.split(|c: char| c.is_whitespace() || "\"'<>()[]│|".contains(c)).next()?)).next() {
        return Some(url);
    }
    // Only a line that says the server is up: errors and settings name ports too.
    lines.iter().map(|l| l.to_ascii_lowercase()).filter(|l| UP.iter().any(|u| l.contains(u))).find_map(|low| {
        let rest = low[low.find("port")? + 4..].trim_start_matches([' ', ':', '=']);
        let digits: String = rest.chars().take_while(char::is_ascii_digit).collect();
        digits.parse::<u16>().ok().filter(|p| *p > 0 && digits.len() > 1).map(|p| format!("http://localhost:{p}/"))
    })
}

fn answers(url: &str) -> bool {
    let Some((host, port)) = Url::parse(url).ok().and_then(|u| Some((u.host_str()?.trim_matches(['[', ']']).to_string(), u.port_or_known_default()?))) else { return false };
    (host.as_str(), port).to_socket_addrs().is_ok_and(|mut a| a.any(|a| TcpStream::connect_timeout(&a, Duration::from_millis(300)).is_ok()))
}

/// Wait until the server in `pty` says where it is and answers there.
fn ready(pty: &Pty, start: Duration) -> Result<String, String> {
    let until = Instant::now() + start;
    let output = || plain_text(&pty.output_since(0));
    loop {
        cancel::check()?;
        let found = address(&output());
        if let Some(url) = found.as_deref().filter(|u| !pty.has_exited() && answers(u)) {
            std::thread::sleep(STEADY);
            if pty.has_exited() || address(&output()).as_deref() != Some(url) {
                continue;
            }
            return Ok(format!("The dev server runs at {url} (terminal tab {}). Open it with browser_navigate.", pty.id));
        }
        if pty.has_exited() {
            return Err(format!("The dev server ended:\n{}", tail_lines(&output(), 60)));
        }
        if Instant::now() >= until {
            let at = found.map_or("it has not said where".into(), |u| format!("{u} does not answer"));
            return Err(format!("The dev server was started in terminal tab {}, but after {} s {at}. Its output so far:\n{}", pty.id, start.as_secs(), tail_lines(&output(), 60)));
        }
        std::thread::sleep(Duration::from_millis(200));
    }
}

/// The `browser_serve` tool.
pub fn serve(app: &AppHandle, window: &str, folder: &str, script: Option<&str>, restart: bool) -> Result<String, String> {
    let root = app.state::<PanelRoots>().get(window).ok_or("This project has no folder on this computer")?;
    let (dir, found) = find(&root, folder, script)?;
    let project = root.display().to_string();
    let ptys = app.state::<PtyManager>();
    let key = (window.to_string(), found.folder.clone(), found.script.clone());
    let known = app.state::<DevServers>().0.lock().unwrap().get(&key).copied();
    let running = known.and_then(|id| ptys.get(window, id).ok()).filter(|p| !p.has_exited());
    if let Some(pty) = running.as_ref().filter(|_| !restart) {
        return ready(pty, START);
    }
    if !settings::browser_project(app, &project).dev_servers.contains(&found) {
        consent::confirm_command(app, window, &found)?;
        settings::update_browser_project(app, &project, |p| {
            p.dev_servers.retain(|c| (&c.folder, &c.script) != (&found.folder, &found.script));
            p.dev_servers.push(found.clone());
        })?;
        // The file may have changed while the question was open.
        if find(&root, folder, script)?.1 != found {
            return Err("package.json changed while the user was asked; nothing was started. Call this again.".into());
        }
    }
    // Only now: a user who does not agree to a changed script keeps the server that runs.
    if let Some(old) = running {
        ptys.close(window, old.id);
    }
    let pty = open(app, window, &dir, &found)?;
    app.state::<DevServers>().0.lock().unwrap().insert(key, pty.id);
    let _ = tauri::Emitter::emit_to(app, window, "panel://terminal", pty.info());
    ready(&pty, START)
}

fn open(app: &AppHandle, window: &str, dir: &Path, found: &Command) -> Result<Arc<Pty>, String> {
    let mut env = app.state::<AppState>().user_environment();
    // The page is opened in the panel, not in the user's own browser.
    env.insert("BROWSER".into(), "none".into());
    // Nobody is there to answer oh-my-zsh when it asks about its update at the start of the shell.
    env.insert("DISABLE_AUTO_UPDATE".into(), "true".into());
    // The project's own, for every session: one server serves them all.
    let spec = OpenSpec { window, session_id: None, owner: Owner::Agent, cwd: dir, env: &env, cols: 120, rows: 32, program: None, title: Some(&found.command), on_exit: None };
    app.state::<PtyManager>().open_command(spec, &found.command)
}

/// What a project has agreed to and asked for in its browser panel.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct BrowserProject {
    /// The agent checks a page in the panel after a turn that changed the UI.
    pub self_check: bool,
    pub dev_servers: Vec<Command>,
}

#[tauri::command]
pub async fn browser_project(app: AppHandle, view: tauri::Webview) -> Result<BrowserProject, String> {
    let root = app.state::<PanelRoots>().get(view.label()).ok_or("This project has no folder on this computer")?;
    browser::blocking(move || Ok(settings::browser_project(&app, &root.display().to_string()))).await
}

#[tauri::command]
pub async fn browser_set_self_check(app: AppHandle, view: tauri::Webview, on: bool) -> Result<BrowserProject, String> {
    let root = app.state::<PanelRoots>().get(view.label()).ok_or("This project has no folder on this computer")?;
    browser::blocking(move || settings::update_browser_project(&app, &root.display().to_string(), |p| p.self_check = on)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project(files: &[(&str, &str)]) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        for (name, text) in files {
            let path = dir.path().join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        dir
    }

    #[test]
    fn the_command_comes_from_package_json_and_its_lockfile() {
        let p = project(&[
            ("package.json", r#"{"scripts":{"start":"node .","dev":"vite","predev":"gen"}}"#),
            ("pnpm-lock.yaml", ""),
            ("apps/web/package.json", r#"{"scripts":{"start":"next start"}}"#),
            ("apps/own/package.json", r#"{"scripts":{"serve":"x"}}"#),
            ("apps/own/bun.lock", ""),
            ("bad/package.json", r#"{"scripts":{"dev; rm -rf /":"x","-x":"y"}}"#),
        ]);
        let of = |folder: &str, script: Option<&str>| find(p.path(), folder, script).map(|(_, c)| c);
        assert_eq!(of("", None).unwrap(), Command { folder: "".into(), script: "dev".into(), command: "pnpm run dev".into(), runs: "predev: gen\ndev: vite".into() });
        assert_eq!(of(".", Some("start")).unwrap().command, "pnpm run start");
        assert_eq!(of("apps/web", None).unwrap().command, "pnpm run start");
        assert_eq!(of("apps/web/", None).unwrap(), of("apps/../apps/web", None).unwrap());
        assert_eq!(of("apps/own", None).unwrap().command, "bun run serve");
        assert!(of("", Some("test")).unwrap_err().contains("start"));
        assert!(of("apps", None).unwrap_err().contains("no package.json"));
        assert!(of("bad", Some("dev; rm -rf /")).unwrap_err().contains("cannot be run"));
        assert!(of("bad", Some("-x")).unwrap_err().contains("cannot be run"));
        assert!(of("..", None).unwrap_err().contains("outside"));
        assert!(of("none", None).is_err());
    }

    #[test]
    fn the_address_is_read_from_what_the_server_prints() {
        for (said, url) in [
            ("  ➜  Local:   http://localhost:5173/\n  ➜  Network: http://192.168.0.2:5173/", Some("http://localhost:5173/")),
            ("see https://vite.dev/config\nready on http://0.0.0.0:3000.", Some("http://localhost:3000/")),
            ("Listening on port 8080", Some("http://localhost:8080/")),
            ("PORT=4000", None),
            ("Port 5173 is in use, trying another one...", None),
            ("Port 5173 is in use, trying another one...\n  Local: http://localhost:5174/", Some("http://localhost:5174/")),
            ("http://localhost:3000 is already in use\nServer started on port 3001", Some("http://localhost:3001/")),
            ("Error: listen EADDRINUSE: address already in use :::3000\n  code: 'EADDRINUSE',\n  syscall: 'listen',\n  address: '::',\n  port: 3000\n}\napp crashed", None),
            ("(http://127.0.0.1:8000/app)", Some("http://127.0.0.1:8000/app")),
            ("import report 1 of 2", None),
            ("docs at https://example.com", None),
            ("compiling…", None),
        ] {
            assert_eq!(address(said).as_deref(), url, "{said}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_server_is_ready_once_it_answers_and_one_that_ends_is_told() {
        let ptys = PtyManager::default();
        let dir = tempfile::tempdir().unwrap();
        let env: HashMap<String, String> = [("SHELL", "/bin/sh"), ("PATH", "/usr/bin:/bin")].map(|(k, v)| (k.to_string(), v.to_string())).into();
        let run = |command: &str| {
            let spec = OpenSpec { window: "w", session_id: None, owner: Owner::Agent, cwd: dir.path(), env: &env, cols: 80, rows: 24, program: None, title: None, on_exit: None };
            ptys.open_command(spec, command).unwrap()
        };
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = server.local_addr().unwrap().port();
        let up = run(&format!("echo http://127.0.0.1:{port}/; sleep 30"));
        assert!(ready(&up, Duration::from_secs(10)).unwrap().contains(&format!("runs at http://127.0.0.1:{port}/")));
        assert!(ready(&run("echo broken config; exit 1"), Duration::from_secs(10)).unwrap_err().contains("broken config"));
        // Another app holds the port: its address is not this server's.
        assert!(ready(&run(&format!("echo http://127.0.0.1:{port}/; sleep 0.3; echo EADDRINUSE; exit 1")), Duration::from_secs(10)).unwrap_err().contains("ended"));
        let silent = ready(&run("echo compiling; sleep 30"), Duration::from_secs(1)).unwrap_err();
        assert!(silent.contains("has not said where") && silent.contains("compiling"), "{silent}");
        ptys.close_all();
    }
}

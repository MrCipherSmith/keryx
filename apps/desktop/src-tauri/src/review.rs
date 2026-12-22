//! Read the versioned Review board protocol from the Keryx CLI.
use crate::{bridge::AppState, child, locator, panels::project_dir, projects::ProjectWindows, settings, ssh_workspace::RemoteProject};
use serde::Deserialize;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use serde_json::Value;
use std::{ffi::OsStr, io::Write, path::PathBuf, process::{Command, Stdio}, time::Duration};
use tauri::{AppHandle, Manager, Webview};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tauri_plugin_opener::OpenerExt;

fn board_args(
    pr_state: Option<&str>,
    repo: Option<&str>,
    number: Option<u32>,
    repositories_only: bool,
) -> Result<Vec<String>, String> {
    let mut args = vec!["review".into(), "board".into(), "--json".into()];
    if repositories_only {
        if pr_state.is_some() || repo.is_some() || number.is_some() {
            return Err("configuration: Repository discovery cannot be combined with a PR query".into());
        }
        args.push("--repositories".into());
        return Ok(args);
    }
    if let Some(repo) = repo {
        if repo.is_empty() || repo.starts_with('-') || repo.contains(char::is_whitespace) {
            return Err("configuration: Invalid repository".into());
        }
        args.extend(["--repo".into(), repo.into()]);
    }
    match (pr_state, number) {
        (Some(state @ ("open" | "closed" | "merged" | "all")), None) => {
            args.extend(["--state".into(), state.into()]);
        }
        (None, Some(n)) if n > 0 && repo.is_some() => args.extend(["--number".into(), n.to_string()]),
        _ => return Err("configuration: Select a PR state or a repository and PR number".into()),
    }
    Ok(args)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BadgeTarget {
    repository_id: String,
    viewer: String,
    revisions: String,
}

#[allow(clippy::too_many_arguments)]
fn board_read_args(pr_state: Option<&str>, repo: Option<&str>, number: Option<u32>, repositories_only: bool,
    paged: bool, cursor: Option<&str>, badges: Option<BadgeTarget>, reviews_only: bool, include_closed: bool) -> Result<Vec<String>, String> {
    if include_closed && !reviews_only {
        return Err("configuration: Closed Reviews can be included only in the Reviews list".into());
    }
    if reviews_only {
        if pr_state.is_some() || number.is_some() || repositories_only || paged || cursor.is_some() || badges.is_some() {
            return Err("configuration: The Reviews list cannot be combined with a board query".into());
        }
        let mut args = vec!["review".into(), "reviews".into(), "--json".into()];
        if let Some(repo) = repo {
            if repo.is_empty() || repo.starts_with('-') || repo.contains(char::is_whitespace) {
                return Err("configuration: Invalid repository".into());
            }
            args.extend(["--repo".into(), repo.into()]);
        }
        if include_closed { args.push("--include-closed".into()); }
        return Ok(args);
    }
    if let Some(target) = badges {
        if paged || cursor.is_some() || repositories_only || pr_state.is_some() || number.is_some() || target.revisions.is_empty()
            || target.revisions.len() > 50000 || !target.revisions.bytes().all(|b| b.is_ascii_hexdigit() || b == b':' || b == b',') {
            return Err("configuration: Invalid badge request".into());
        }
        let mut args = vec!["review".into(), "board".into(), "--json".into()];
        for (flag, value) in [("--repo", repo.unwrap_or_default()), ("--viewer", &target.viewer), ("--repository-id", &target.repository_id)] {
            if value.is_empty() || value.starts_with('-') || value.contains(char::is_whitespace) { return Err("configuration: Invalid badge identity".into()); }
            args.extend([flag.into(), value.into()]);
        }
        args.extend(["--badge-revisions".into(), target.revisions]);
        return Ok(args);
    }
    let mut args = board_args(pr_state, repo, number, repositories_only)?;
    if paged {
        if pr_state.is_none() { return Err("configuration: Select a board state to page".into()); }
        args.extend(["--page".into(), "--cards-only".into()]);
    }
    if let Some(value) = cursor {
        if !paged || value.is_empty() || value.len() > 4096 { return Err("configuration: Invalid board cursor".into()); }
        args.push(format!("--cursor={value}"));
    }
    Ok(args)
}

// Across webviews, keep slow reads from exhausting subprocesses and pipe threads.
static READERS: AtomicUsize = AtomicUsize::new(0);
const MAX_READERS: usize = 8;

struct ReadPermit<'a>(&'a AtomicUsize);
impl<'a> ReadPermit<'a> {
    fn acquire(count: &'a AtomicUsize) -> Result<Self, String> {
        let mut readers = count.load(Ordering::Relaxed);
        while readers < MAX_READERS {
            match count.compare_exchange_weak(readers, readers + 1, Ordering::Relaxed, Ordering::Relaxed) {
                Ok(_) => return Ok(Self(count)),
                Err(actual) => readers = actual,
            }
        }
        Err("unavailable: Too many Review reads are running. Retry shortly.".into())
    }
}
impl Drop for ReadPermit<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}

/// The message of a `--json` round command's refusal (`{ "ok": false, "code", "message" }`, exit 1), which starts with
/// its machine code (`round-unpublished`, `awaiting-author`, `head-current`, ...); None for any other output.
fn round_refusal(stdout: &str) -> Option<String> {
    let value: Value = serde_json::from_str(stdout.trim()).ok()?;
    if value.get("ok") != Some(&Value::Bool(false)) {
        return None;
    }
    let message = value.get("message")?.as_str()?.trim();
    (!message.is_empty()).then(|| message.to_owned())
}

fn run_reader(cmd: Command) -> Result<Value, String> {
    run_reader_with_input(cmd, Stdio::null(), false)
}

fn run_reader_with_input(cmd: Command, input: Stdio, prompted: bool) -> Result<Value, String> {
    let out = child::run_bounded_with_stdin(cmd, input, Duration::from_secs(150), 32 * 1024 * 1024)
        .map_err(|e| format!("unavailable: Could not run the Review reader: {e:?}"))?;
    if !out.status.success() {
        // A `--json` round command refuses with its machine code on stdout and nothing on stderr.
        if let Some(refusal) = round_refusal(&out.stdout) {
            return Err(refusal);
        }
        // The CLI may have printed a confirmation prompt before failing.
        let reason = out.stderr.trim();
        let reason = if prompted { reason.lines().next_back().unwrap_or_default() } else { reason };
        return Err(if reason.is_empty() {
            format!("unavailable: Review reader exited with {}", out.status)
        } else {
            reason.to_owned()
        });
    }
    serde_json::from_str(&out.stdout).map_err(|_| "unavailable: The selected Keryx CLI did not return a valid Review response. Check the CLI version in Settings.".into())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn review_board(
    app: AppHandle,
    view: Webview,
    cwd: String,
    pr_state: Option<String>,
    repo: Option<String>,
    number: Option<u32>,
    repositories_only: Option<bool>,
    paged: Option<bool>,
    cursor: Option<String>,
    updated_since: Option<String>,
    badge_target: Option<BadgeTarget>,
    reviews_only: Option<bool>,
    include_closed: Option<bool>,
    local_github: Option<LocalGithubRead>,
) -> Result<Value, String> {
    let reviews_only = reviews_only.unwrap_or(false);
    let mut args = board_read_args(pr_state.as_deref(), repo.as_deref(), number, repositories_only.unwrap_or(false), paged.unwrap_or(false), cursor.as_deref(), badge_target, reviews_only, include_closed.unwrap_or(false))?;
    if let Some(value) = updated_since {
        if reviews_only || pr_state.is_none() || value.len() > 24 {
            return Err("configuration: Invalid pull request period".into());
        }
        args.push(format!("--updated-since={value}"));
    }
    if let Some(local) = local_github {
        let remote = RemoteProject::for_view(&app, &view)?.ok_or("Open an SSH project to read GitHub locally.")?;
        remote.require_cwd(&cwd)?;
        local.validate()?;
        if reviews_only || repositories_only.unwrap_or(false) || !repo.as_deref().is_some_and(|repo| repo.eq_ignore_ascii_case(&local.repository))
            || (pr_state.is_none() && number.is_none()) {
            return Err("configuration: Invalid local GitHub pull request read.".into());
        }
        args.extend(["--desktop-login".into(), local.login]);
        return invoke_local_github(app, args, true).await;
    }
    invoke_review(app, view, cwd, args, true).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LocalGithubRead {
    pub login: String,
    pub repository: String,
}

impl LocalGithubRead {
    pub fn validate(&self) -> Result<(), String> {
        let valid = self.repository.len() <= 256 && self.repository.split_once('/').is_some_and(|(owner, repo)| {
            !owner.is_empty() && owner.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
                && repo.bytes().any(|b| b != b'.')
                && repo.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        });
        if !valid { return Err("configuration: Enter a valid GitHub.com repository.".into()); }
        github_accounts_args("bind", Some(&self.login), false)?;
        Ok(())
    }
}

pub(crate) async fn invoke_local_github(app: AppHandle, args: Vec<String>, read_only: bool) -> Result<Value, String> {
    let context = app.clone();
    invoke_review_at_with(app, read_only, true, move || {
        context.path().home_dir().map_err(|_| "configuration: Could not locate the home directory.".into())
    }, move |mut cmd| {
        cmd.args(args).env("KERYX_DESKTOP_GITHUB_READ", "1");
        run_reader(cmd)
    }).await
}

#[tauri::command]
pub async fn ssh_github_repositories(app: AppHandle, view: Webview, cwd: String) -> Result<Vec<String>, String> {
    let remote = RemoteProject::for_view(&app, &view)?.ok_or("Open an SSH project to find its GitHub repository.")?;
    remote.require_cwd(&cwd)?;
    let permit = ReadPermit::acquire(&READERS)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let output = remote.run("python3", &["-I".into(), "-c".into(),
            include_str!("ssh_workspace/github_repositories.py").into()], Duration::from_secs(30))?;
        serde_json::from_str(&output).map_err(|_| "Could not read the project's GitHub repositories.".into())
    }).await.map_err(|error| error.to_string())?
}

fn review_project(registered: Option<&str>, requested: &str) -> Result<PathBuf, String> {
    match registered {
        Some(cwd) if cwd == requested => project_dir(cwd),
        _ => Err("configuration: Open this project in the current view to use Review.".into()),
    }
}

pub(crate) async fn invoke_review(app: AppHandle, view: Webview, cwd: String, args: Vec<String>, read_only: bool) -> Result<Value, String> {
    if let Some(remote) = RemoteProject::for_view(&app, &view)? {
        remote.require_cwd(&cwd)?;
        return invoke_remote_review(remote, args, read_only).await;
    }
    let registered = app.state::<ProjectWindows>().cwd_for(view.label());
    invoke_review_at(app, args, read_only, move || review_project(registered.as_deref(), &cwd)).await
}

fn desktop_review_action(args: &[String]) -> bool {
    args.first().map(String::as_str) == Some("review")
        && (args.get(1).map(String::as_str) == Some("desk-run")
            && matches!(args.get(2).map(String::as_str), Some("start" | "continue" | "decide"))
            || matches!(args.get(1).map(String::as_str), Some("advance" | "catch-up")))
}

async fn invoke_remote_review(remote: RemoteProject, args: Vec<String>, read_only: bool) -> Result<Value, String> {
    let permit = read_only.then(|| ReadPermit::acquire(&READERS)).transpose()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let timeout = Duration::from_secs(150);
        let output = if matches!(args.first().map(String::as_str), Some("review" | "issues")) {
            // Match the account picker: use gh's saved credentials on this host. A project binding
            // selects a named credential inside keryx; shell tokens must not override the active account.
            let mut argv = without_github_credentials_args();
            if desktop_review_action(&args) { argv.push("KERYX_DESKTOP_REVIEW_ACTION=1".into()); }
            argv.push("keryx".into());
            argv.extend(args);
            remote.run("env", &argv, timeout)?
        } else {
            remote.run("keryx", &args, timeout)?
        };
        serde_json::from_str(&output).map_err(|_| "unavailable: The remote Keryx CLI returned invalid JSON.".into())
    }).await.map_err(|e| e.to_string())?
}

async fn invoke_review_at(
    app: AppHandle, args: Vec<String>, read_only: bool,
    root: impl FnOnce() -> Result<PathBuf, String> + Send + 'static,
) -> Result<Value, String> {
    invoke_review_at_with(app, read_only, false, root, move |mut cmd| {
        let desktop_action = desktop_review_action(&args);
        cmd.args(args);
        if desktop_action {
            cmd.env("KERYX_DESKTOP_REVIEW_ACTION", "1");
        }
        run_reader(cmd)
    }).await
}

async fn invoke_review_at_with(
    app: AppHandle, read_only: bool, bundled_protocol: bool,
    root: impl FnOnce() -> Result<PathBuf, String> + Send + 'static,
    run: impl FnOnce(Command) -> Result<Value, String> + Send + 'static,
) -> Result<Value, String> {
    let permit = read_only.then(|| ReadPermit::acquire(&READERS)).transpose()?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let root = root()?;
        let state = app.state::<AppState>();
        let env = state.environment();
        let prefs = settings::load_settings(&app);
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        // In Automatic mode the app and its bundled reader share the same wire format.
        let configured_reader = || locator::locate_for_app(
            prefs.keryx_source,
            prefs.custom_path.as_deref(),
            exe.parent(),
            env.get("PATH").map(OsStr::new),
            true,
        ).map(|reader| reader.path);
        let reader = if bundled_protocol {
            locator::bundled(exe.parent()).map_or_else(configured_reader, Ok)?
        } else {
            configured_reader()?
        };
        let mut cmd = Command::new(reader);
        cmd.current_dir(root).env_clear().envs(env);
        run(cmd)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// An empty environment means no binding, not a failed credential lookup.
pub(crate) fn project_github_env(app: &AppHandle, root: &std::path::Path) -> Result<std::collections::HashMap<String, String>, String> {
    let state = app.state::<AppState>();
    let env = state.environment();
    let prefs = settings::load_settings(app);
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let reader = locator::locate_for_app(
        prefs.keryx_source,
        prefs.custom_path.as_deref(),
        exe.parent(),
        env.get("PATH").map(OsStr::new),
        true,
    )?;
    let mut cmd = Command::new(reader.path);
    cmd.current_dir(root).env_clear().envs(env).args(["review", "accounts", "env", "--json"]);
    let value = run_reader(cmd).map_err(|_| "Could not load the project's GitHub account. Check Settings → Integrations.".to_string())?;
    let bound = github_env_from(&value);
    match value.get("login") {
        Some(Value::Null) if bound.is_empty() => Ok(bound),
        Some(Value::String(_)) if bound.get("GH_TOKEN").is_some_and(|token| !token.is_empty()) => Ok(bound),
        _ => Err("Invalid project GitHub account response. Check the CLI version in Settings.".into()),
    }
}

fn github_env_from(value: &Value) -> std::collections::HashMap<String, String> {
    value.get("env").and_then(Value::as_object).into_iter().flatten()
        .filter(|(name, _)| name.as_str() == "GH_TOKEN")
        .filter_map(|(name, token)| token.as_str().map(|token| (name.clone(), token.to_owned())))
        .collect()
}

fn github_accounts_args(action: &str, login: Option<&str>, skip: bool) -> Result<Vec<String>, String> {
    let mut args = vec!["review".into(), "accounts".into(), action.into(), "--json".into()];
    match (action, login, skip) {
        ("list" | "project", None, false) => {}
        ("bind", None, true) => args.push("--skip".into()),
        ("bind", Some(login), false)
            if login.len() <= 100
                && login.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                && login.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_') =>
        {
            args.extend(["--login".into(), login.into()]);
        }
        _ => return Err("configuration: Invalid GitHub account request.".into()),
    }
    Ok(args)
}

#[tauri::command]
pub async fn github_accounts(
    app: AppHandle, view: Webview, action: String, cwd: Option<String>, login: Option<String>, skip: Option<bool>,
    bound_login: Option<String>,
) -> Result<Value, String> {
    let args = github_accounts_args(&action, login.as_deref(), skip.unwrap_or(false))?;
    if let Some(login) = &bound_login {
        if action != "list" || cwd.is_none() { return Err("configuration: Invalid GitHub account request.".into()); }
        github_accounts_args("bind", Some(login), false)?;
    }
    if action == "list" {
        if let Some(identity) = cwd {
            let remote = RemoteProject::for_view(&app, &view)?
                .ok_or("configuration: The SSH workspace is not connected.")?;
            remote.require_cwd(&identity)?;
            let permit = ReadPermit::acquire(&READERS)?;
            return tauri::async_runtime::spawn_blocking(move || {
                let _permit = permit;
                account_list_from(&args, bound_login.as_deref(), |program, args| remote.run(program, args, Duration::from_secs(30)))
            }).await.map_err(|e| e.to_string())?;
        }
        let context = app.clone();
        return invoke_review_at(app, args, true, move || {
            context.path().home_dir().map_err(|_| "configuration: Could not locate the home directory.".into())
        }).await;
    }
    let cwd = cwd.ok_or("configuration: Open a project to select its GitHub account.")?;
    invoke_review(app, view, cwd, args, action == "project").await
}

fn without_github_credentials_args() -> Vec<String> {
    ["-u", "GH_TOKEN", "-u", "GITHUB_TOKEN", "-u", "GH_ENTERPRISE_TOKEN", "-u", "GITHUB_ENTERPRISE_TOKEN", "-u", "GH_DEBUG"]
        .into_iter().map(String::from).collect()
}

/// Older gh can resolve a named saved account even when it cannot enumerate the full list.
fn account_list_from(args: &[String], bound_login: Option<&str>, run: impl Fn(&str, &[String]) -> Result<String, String>) -> Result<Value, String> {
    match run("keryx", args) {
        Ok(raw) => return serde_json::from_str(&raw).map_err(|_| "unavailable: Invalid remote account list.".into()),
        Err(error) if error.contains("Check that GitHub CLI supports multiple accounts") => {}
        Err(error) => return Err(error),
    }
    let mut args = without_github_credentials_args();
    args.extend(["gh", "api", "--hostname", "github.com", "user", "--jq", ".login"].map(String::from));
    // Desktop never receives a credential. The named-account lookup runs entirely on the SSH host.
    let active = match run("env", &args) {
        Ok(raw) => {
            let login = raw.trim();
            github_accounts_args("bind", Some(login), false)?;
            Ok(Some(login.to_owned()))
        }
        Err(error) if error.contains("gh auth login") => Ok(None),
        Err(_) => Err("unavailable: Could not verify the active GitHub account on the SSH host."),
    };
    let active_login = active.as_ref().ok().and_then(|login| login.as_deref());
    let mut accounts = Vec::new();
    if let Some(login) = active_login {
        accounts.push(serde_json::json!({"login":login, "active":true, "state":"success"}));
    }
    if let Some(login) = bound_login.filter(|login| !active_login.is_some_and(|active| active.eq_ignore_ascii_case(login))) {
        let args = ["issues", "viewer", "--login", login, "--request", "{}", "--json"].map(String::from);
        match run("keryx", &args) {
            Ok(raw) => {
                let value: Value = serde_json::from_str(&raw).map_err(|_| "unavailable: Invalid remote account verification.")?;
                let verified = value.pointer("/viewer/login").and_then(Value::as_str)
                    .filter(|candidate| candidate.eq_ignore_ascii_case(login))
                    .ok_or("access: The remote GitHub account changed. Refresh accounts.")?;
                accounts.push(serde_json::json!({"login":verified, "active":false, "state":"success"}));
            }
            Err(error) if error.starts_with("access:") => {
                accounts.push(serde_json::json!({"login":login, "active":false, "state":"error"}));
            }
            Err(error) => return Err(error),
        }
    }
    if accounts.is_empty() { active?; }
    Ok(serde_json::json!({"accounts":accounts, "limited":true}))
}

/// `keryx ref <action> ... --json`: the project's linked projects. The folder and the name are
/// operator input, so neither may read as a flag or carry a control character.
fn linked_projects_args(action: &str, target: Option<&str>, name: Option<&str>) -> Result<Vec<String>, String> {
    let plain = |value: &str, max: usize| {
        !value.is_empty() && value.len() <= max && !value.starts_with('-') && !value.chars().any(char::is_control)
    };
    let mut args: Vec<String> = vec!["ref".into(), action.into()];
    match (action, target, name) {
        ("list", None, None) => {}
        ("add", Some(target), name) if plain(target, 4096) => {
            args.push(target.into());
            if let Some(name) = name {
                if !(name.len() <= 64
                    && name.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                    && name.bytes().all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'_' | b'-')))
                {
                    return Err("configuration: Invalid linked project name.".into());
                }
                args.extend(["--name".into(), name.into()]);
            }
        }
        ("remove", Some(target), None) if plain(target, 4096) => args.push(target.into()),
        _ => return Err("configuration: Invalid linked project request.".into()),
    }
    args.push("--json".into());
    Ok(args)
}
#[tauri::command]
pub async fn linked_projects(
    app: AppHandle, view: Webview, cwd: String, action: String, target: Option<String>, name: Option<String>,
) -> Result<Value, String> {
    let args = linked_projects_args(&action, target.as_deref(), name.as_deref())?;
    invoke_review(app, view, cwd, args, action == "list").await
}
// Use a system-installed executable, a neutral cwd and a fixed URL. Both the
// logged-in gh account and clipboard live outside the invoking project.
static GITHUB_LOGIN: Mutex<()> = Mutex::new(());
const GITHUB_LOGIN_URL: &str = "https://github.com/login/device";
const GITHUB_LOGIN_ARGS: &[&str] =
    &["auth", "login", "--hostname", "github.com", "--web", "--clipboard", "--skip-ssh-key"];

#[tauri::command]
pub async fn github_login(app: AppHandle, view: Webview) -> Result<(), String> {
    if RemoteProject::for_view(&app, &view)?.is_some() {
        return Err("Sign in on the SSH host with `gh auth login --hostname github.com --web` in its terminal, then refresh accounts.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = GITHUB_LOGIN.try_lock()
            .map_err(|_| "A GitHub sign-in is already in progress.".to_string())?;
        let gh = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"].iter()
            .filter_map(|entry| std::fs::canonicalize(entry).ok())
            .find(|path| path.is_file())
            .ok_or("Could not find GitHub CLI in a standard system location. Install gh or sign in from a terminal and refresh.")?;
        let home = app.path().home_dir().map_err(|_| "Could not locate the home directory.")?;
        let state = app.state::<AppState>();
        let env = state.environment();
        let mut cmd = Command::new(gh);
        cmd.current_dir(&home).args(GITHUB_LOGIN_ARGS).env_clear()
            .env("HOME", &home).env("PATH", "/usr/bin:/bin")
            .env("GH_PROMPT_DISABLED", "1").env("GH_NO_UPDATE_NOTIFIER", "1");
        for key in ["GH_CONFIG_DIR", "XDG_CONFIG_HOME", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy", "SSL_CERT_FILE", "SSL_CERT_DIR"] {
            if let Some(value) = env.get(key) {
                cmd.env(key, value);
            }
        }
        app.opener().open_url(GITHUB_LOGIN_URL, None::<&str>)
            .map_err(|_| "Could not open GitHub in the browser.")?;
        match child::run_bounded(cmd, Duration::from_secs(300), 4096) {
            Ok(out) if out.status.success() => Ok(()),
            Err(child::RunError::Timeout) => Err("GitHub sign-in timed out. Add the account again.".into()),
            _ => Err("Could not sign in with GitHub CLI. Check gh or sign in from a terminal and refresh.".into()),
        }
    }).await.map_err(|_| "Could not start GitHub sign-in.".to_string())?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RunTarget {
    repo: String,
    repository_id: String,
    viewer: String,
    number: u32,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum RunAction {
    Status {
        id: Option<String>,
        #[serde(rename = "activityId")]
        activity_id: Option<String>,
        #[serde(rename = "activityBefore")]
        activity_before: Option<u64>,
    },
    Start {
        #[serde(rename = "baseSha")]
        base_sha: String,
        #[serde(rename = "headSha")]
        head_sha: String,
        options: Option<Value>,
        #[serde(rename = "sessionId")]
        session_id: Option<String>,
    },
    Cancel { id: String },
    Continue { id: String, guidance: Option<String> },
    Answer { id: String, #[serde(rename = "questionId")] question_id: String, answer: String },
    Readiness { id: String },
    Decide { id: String, decision: String, reason: String, waive: Option<Vec<String>> },
    /// The next round of the attempt's Review on the range the dialog saw, after publication and an author response:
    /// `keryx review advance` (flows 521, 566).
    Advance {
        id: String,
        #[serde(rename = "baseSha")]
        base_sha: String,
        #[serde(rename = "headSha")]
        head_sha: String,
    },
    /// A new pass of the attempt's unpublished round on the pull request's current head: `keryx review catch-up`
    /// (flow 566). Without a range the CLI takes the pull request's current one.
    #[serde(rename = "catch-up")]
    CatchUp {
        id: Option<String>,
        #[serde(rename = "baseSha")]
        base_sha: Option<String>,
        #[serde(rename = "headSha")]
        head_sha: Option<String>,
    },
}

fn run_args(target: RunTarget, action: RunAction) -> Result<Vec<String>, String> {
    if target.number == 0 {
        return Err("configuration: Invalid pull request number".into());
    }
    let mut payload_arg = None;
    let mut waiver_arg = None;
    let (operation, extra) = match action {
        RunAction::Status { id: Some(_), activity_id: Some(_), .. } => return Err("Choose one Review attempt scope.".into()),
        RunAction::Status { id, activity_id, activity_before } => {
            if activity_before.is_some_and(|cursor| activity_id.is_none() || cursor == 0 || cursor > 9_007_199_254_740_991) {
                return Err("configuration: Invalid review activity cursor.".into());
            }
            ("status", id.into_iter().map(|id| ("--id", id))
                .chain(activity_id.into_iter().map(|id| ("--activity-id", id)))
                .chain(activity_before.into_iter().map(|cursor| ("--activity-before", cursor.to_string())))
                .collect())
        },
        RunAction::Start { base_sha, head_sha, options, session_id } => {
            if let Some(options) = options {
                let json = options.to_string();
                if !options.is_object() || json.len() > 8192 {
                    return Err("configuration: Invalid review settings.".into());
                }
                payload_arg = Some(format!("--options={json}"));
            }
            let mut fields = vec![("--base", base_sha), ("--head", head_sha)];
            if let Some(id) = session_id {
                if id.len() != 36 || !id.bytes().enumerate().all(|(i, b)| match i {
                    8 | 13 | 18 | 23 => b == b'-',
                    _ => b.is_ascii_hexdigit(),
                }) {
                    return Err("configuration: Invalid review session.".into());
                }
                fields.push(("--session-id", id));
            }
            ("start", fields)
        },
        RunAction::Continue { id, guidance } => {
            if let Some(text) = guidance {
                if text.encode_utf16().count() > 2000 || text.contains('\0') {
                    return Err("configuration: Review guidance is too long.".into());
                }
                payload_arg = Some(format!("--guidance={text}"));
            }
            ("continue", vec![("--id", id)])
        },
        RunAction::Advance { id, base_sha, head_sha } => ("advance", vec![("--id", id), ("--base", base_sha), ("--head", head_sha)]),
        RunAction::CatchUp { id, base_sha, head_sha } => {
            let mut fields = Vec::new();
            if let Some(id) = id {
                fields.push(("--id", id));
            }
            match (base_sha, head_sha) {
                (Some(base), Some(head)) => fields.extend([("--base", base), ("--head", head)]),
                (None, None) => {},
                _ => return Err("configuration: Invalid review range.".into()),
            }
            ("catch-up", fields)
        },
        RunAction::Cancel { id } => ("cancel", vec![("--id", id)]),
        RunAction::Readiness { id } => ("readiness", vec![("--id", id)]),
        RunAction::Decide { id, decision, reason, waive } => {
            if !matches!(decision.as_str(), "complete" | "close" | "archive" | "restore" | "delete")
                || reason.trim().is_empty() || reason.encode_utf16().count() > 2000 || reason.contains('\0') {
                return Err("configuration: Invalid review decision or reason.".into());
            }
            if let Some(items) = waive {
                if decision != "complete" || items.len() > 12 || items.is_empty() || items.iter().any(|item|
                    item.is_empty() || item.len() > 40 || !item.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')) {
                    return Err("configuration: Invalid review check selection.".into());
                }
                waiver_arg = Some(format!("--waive={}", items.join(",")));
            }
            payload_arg = Some(format!("--reason={reason}"));
            ("decide", vec![("--id", id), ("--decision", decision)])
        },
        RunAction::Answer { id, question_id, answer } => {
            if answer.trim().is_empty() || answer.encode_utf16().count() > 2000 || answer.contains('\0') {
                return Err("configuration: Invalid review answer.".into());
            }
            payload_arg = Some(format!("--answer={answer}"));
            ("answer", vec![("--id", id), ("--question-id", question_id)])
        }
    };
    // `advance` and `catch-up` are their own review commands, shared with agent sessions; the others are `desk-run` operations.
    let mut args: Vec<String> = if operation == "advance" || operation == "catch-up" {
        vec!["review".into(), operation.into(), "--json".into()]
    } else {
        vec!["review".into(), "desk-run".into(), operation.into(), "--json".into()]
    };
    let fields = [
        ("--repo", target.repo),
        ("--repository-id", target.repository_id),
        ("--viewer", target.viewer),
        ("--number", target.number.to_string()),
    ];
    for (flag, value) in fields.into_iter().chain(extra) {
        if value.is_empty() || value.starts_with('-') || value.contains(char::is_whitespace) {
            return Err(format!("configuration: Invalid Review request field {flag}"));
        }
        args.extend([flag.into(), value]);
    }
    args.extend(payload_arg);
    args.extend(waiver_arg);
    Ok(args)
}

#[tauri::command]
pub async fn review_run(
    app: AppHandle,
    view: Webview,
    cwd: String,
    target: RunTarget,
    action: RunAction,
) -> Result<Value, String> {
    let read_only = matches!(action, RunAction::Status { .. } | RunAction::Readiness { .. });
    invoke_review(app, view, cwd, run_args(target, action)?, read_only).await
}

const PUBLICATION_REQUEST_LIMIT: usize = 1024 * 1024;

fn publication_args(target: &RunTarget) -> Result<Vec<String>, String> {
    if target.number == 0 || target.number > i32::MAX as u32 {
        return Err("configuration: Invalid pull request number.".into());
    }
    let fields = [
        ("--repo", &target.repo),
        ("--repository-id", &target.repository_id),
        ("--viewer", &target.viewer),
    ];
    let mut args = vec!["review".into(), "desk-publish".into(), "--json".into()];
    for (flag, value) in fields {
        if value.is_empty()
            || value.len() > 256
            || value.starts_with('-')
            || value.contains(char::is_whitespace)
            || value.chars().any(char::is_control)
        {
            return Err("configuration: Invalid Review publication target.".into());
        }
        args.extend([flag.into(), value.clone()]);
    }
    args.extend(["--number".into(), target.number.to_string()]);
    Ok(args)
}

fn publication_request_file(request: &str) -> Result<tempfile::NamedTempFile, String> {
    if request.len() > PUBLICATION_REQUEST_LIMIT {
        return Err("configuration: Review publication request is too large.".into());
    }
    // NamedTempFile creates an owner-only file on Unix and removes it on every return path.
    let temp_error = |_| "unavailable: Could not stage the local Review publication request.".to_string();
    let mut file = tempfile::NamedTempFile::new().map_err(temp_error)?;
    file.write_all(request.as_bytes()).map_err(temp_error)?;
    Ok(file)
}

#[cfg(unix)]
fn publication_terminal() -> std::io::Result<(std::fs::File, Stdio)> {
    use std::fs::File;
    use std::os::fd::FromRawFd;
    use std::ptr::null_mut;

    let (mut master, mut slave) = (-1, -1);
    // SAFETY: openpty initializes both file descriptors when it returns success.
    if unsafe { libc::openpty(&mut master, &mut slave, null_mut(), null_mut(), null_mut()) } < 0 {
        return Err(std::io::Error::last_os_error());
    }
    // SAFETY: descriptors are fresh and the File handles take exclusive ownership.
    let (mut input, tty) = unsafe { (File::from_raw_fd(master), File::from_raw_fd(slave)) };
    for fd in [master, slave] {
        // SAFETY: both descriptors are open and owned here; no unrelated child needs them.
        if unsafe { libc::fcntl(fd, libc::F_SETFD, libc::FD_CLOEXEC) } < 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    input.write_all(b"publish
")?;
    // Keep the PTY master open while the child reads; JSON stdout and stderr stay separate.
    Ok((input, tty.into()))
}

#[cfg(unix)]
fn run_approved_publication(cmd: Command) -> Result<Value, String> {
    let (_terminal, stdin) = publication_terminal()
        .map_err(|_| "unavailable: Could not open a private terminal for Review publication.".to_string())?;
    run_reader_with_input(cmd, stdin, true)
}

#[cfg(not(unix))]
fn run_approved_publication(_cmd: Command) -> Result<Value, String> {
    Err("unavailable: Publish this review from the CLI in your terminal.".into())
}

#[tauri::command]
pub async fn review_publish(
    app: AppHandle,
    view: Webview,
    cwd: String,
    target: RunTarget,
    request: Value,
) -> Result<Value, String> {
    let (read_only, submit) = match request["kind"].as_str() {
        Some("preview") => (true, false),
        Some("save" | "skip") => (false, false),
        Some("submit") => (false, true),
        _ => return Err("configuration: Unknown Review publication operation.".into()),
    };
    let args = publication_args(&target)?;
    let request = request.to_string();
    if request.len() > PUBLICATION_REQUEST_LIMIT {
        return Err("configuration: Review publication request is too large.".into());
    }
    let remote = RemoteProject::for_view(&app, &view)?;
    let registered = app.state::<ProjectWindows>().cwd_for(view.label());
    if let Some(remote) = &remote {
        remote.require_cwd(&cwd)?;
        let identity = format!("ssh:{}:{}", remote.host, remote.path);
        if registered.as_deref() != Some(identity.as_str()) {
            return Err("permission: The SSH project changed before review confirmation.".into());
        }
    } else {
        review_project(registered.as_deref(), &cwd)?;
    }

    if submit {
        let confirmation_app = app.clone();
        let window = view.window();
        let confirmed = tauri::async_runtime::spawn_blocking(move || confirmation_app.dialog()
            .message(format!("Publish the review for {} #{} on GitHub as @{}?", target.repo, target.number, target.viewer))
            .title("Publish review to GitHub")
            .parent(&window)
            .buttons(MessageDialogButtons::OkCancelCustom("Publish review".into(), "Cancel".into()))
            .blocking_show()).await.map_err(|e| e.to_string())?;
        if !confirmed {
            return Err("permission: Publication cancelled. No review was sent.".into());
        }
        let current = app.state::<ProjectWindows>().cwd_for(view.label());
        if current != registered {
            return Err("permission: The project changed during review confirmation.".into());
        }
    }
    if let Some(remote) = remote {
        let permit = read_only.then(|| ReadPermit::acquire(&READERS)).transpose()?;
        return tauri::async_runtime::spawn_blocking(move || {
            let _permit = permit;
            let mut argv = vec!["-I".into(), "-c".into(), include_str!("ssh_workspace/publication.py").into(),
                if submit { "approved".into() } else { "read".into() }];
            argv.extend(args);
            let raw = remote.run_with_input("python3", &argv, Duration::from_secs(150), request.as_bytes())?;
            serde_json::from_str(&raw).map_err(|_| "unavailable: Invalid remote Review publication response.".into())
        }).await.map_err(|e| e.to_string())?;
    }
    invoke_review_at_with(app, read_only, false, move || review_project(registered.as_deref(), &cwd), move |mut cmd| {
        let request_file = publication_request_file(&request)?;
        cmd.args(args).arg("--request-file").arg(request_file.path());
        if submit { run_approved_publication(cmd) } else { run_reader(cmd) }
    }).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WatcherTarget {
    repo: String,
    repository_id: String,
    viewer: String,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum WatcherAction {
    Status,
    Enable { #[serde(rename = "intervalMinutes")] interval_minutes: u16 },
    Pause,
    Resume,
}

impl WatcherTarget {
    fn args(self) -> Result<Vec<String>, String> {
        let mut args = Vec::new();
        for (flag, value) in [("--repo", self.repo), ("--repository-id", self.repository_id), ("--viewer", self.viewer)] {
            if value.is_empty() || value.starts_with('-') || value.contains(char::is_whitespace) {
                return Err("Invalid watcher identity.".into());
            }
            args.extend([flag.into(), value]);
        }
        Ok(args)
    }
}

fn rule_args(target: WatcherTarget, action: Value) -> Result<Vec<String>, String> {
    if !matches!(action["kind"].as_str(), Some("status" | "save" | "delete" | "mode" | "subscription" | "follow")) {
        return Err("Unknown review rule operation.".into());
    }
    let request = action.to_string();
    if request.len() > 8192 {
        return Err("Review rule request is too large.".into());
    }
    let mut args = vec!["review".into(), "rules".into(), "--json".into()];
    args.extend(target.args()?);
    args.extend(["--request".into(), request]);
    Ok(args)
}

#[tauri::command]
pub async fn review_rules(
    app: AppHandle,
    view: Webview,
    cwd: String,
    target: WatcherTarget,
    action: Value,
) -> Result<Value, String> {
    let read_only = action["kind"] == "status";
    invoke_review(app, view, cwd, rule_args(target, action)?, read_only).await
}

fn watcher_args(target: Option<WatcherTarget>, action: WatcherAction) -> Result<Vec<String>, String> {
    let (op, interval) = match action {
        WatcherAction::Status => ("status", None),
        WatcherAction::Enable { interval_minutes: n @ 1..=1440 } => ("enable", Some(n)),
        WatcherAction::Enable { .. } => return Err("Choose a watcher interval from 1 to 1440 minutes.".into()),
        WatcherAction::Pause => ("pause", None),
        WatcherAction::Resume => ("resume", None),
    };
    let mut args = vec!["review".into(), "watch".into(), op.into(), "--json".into()];
    if let Some(key) = target {
        args.extend(key.args()?);
    } else if op != "status" && op != "pause" {
        return Err("Select a repository for the watcher.".into());
    }
    if let Some(minutes) = interval {
        args.extend(["--interval-minutes".into(), minutes.to_string()]);
    }
    Ok(args)
}

#[tauri::command]
pub async fn review_watcher(
    app: AppHandle,
    view: Webview,
    cwd: String,
    target: Option<WatcherTarget>,
    action: WatcherAction,
) -> Result<Value, String> {
    let read_only = matches!(action, WatcherAction::Status);
    invoke_review(app, view, cwd, watcher_args(target, action)?, read_only).await
}

#[cfg(test)]
mod tests {
    #[test]
    fn local_github_scope_only_accepts_a_login_and_canonical_repository() {
        let target = |repo: &str| super::LocalGithubRead { login: "account-name".into(), repository: repo.into() };
        assert!(target("org/repo.name").validate().is_ok());
        for repo in ["org/..", "org/", "org/repo.git/other", "https://github.com/org/repo", "org/repo?foo=1"] {
            assert!(target(repo).validate().is_err(), "{repo}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn ssh_github_discovery_resolves_only_github_fetch_remotes() {
        let script = format!("{}\n{}", include_str!("ssh_workspace/github_repositories.py"), r#"
calls = []
def resolve(host):
    calls.append(host)
    return {'github-work': 'github.com', 'lab': 'git.example.com'}[host]
actual = repositories('''upstream https://github.com/Example/Other.git (fetch)
mirror ssh://git@ssh.github.com:443/example/repo.git (fetch)
origin git@github-work:example/repo.git (fetch)
ignored git@lab:example/unsafe.git (fetch)
push https://github.com/example/PushOnly.git (push)
httpAlias https://github-work/example/Untrusted.git (fetch)
''', resolve)
assert actual == ['example/repo', 'Example/Other'], actual
assert calls == ['github-work', 'lab'], calls
"#);
        // Execute the functions as a fixture, without invoking discovery in this checkout.
        let result = std::process::Command::new("python3").args([
            "-I", "-c", "import sys; exec(sys.argv[1], {'__name__': 'fixture'})", &script,
        ]).output().unwrap();
        assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    }

    #[test]
    fn older_remote_gh_only_offers_a_verified_saved_login() {
        let read = |fallback: &str| super::account_list_from(&[], None, |program, args| match program {
            "keryx" => Err("unavailable: Could not list accounts. Check that GitHub CLI supports multiple accounts.".into()),
            "env" => {
                assert!(args.windows(2).any(|pair| pair == ["-u", "GH_TOKEN"]));
                assert!(args.windows(2).any(|pair| pair == ["-u", "GITHUB_TOKEN"]));
                assert!(args.ends_with(&["user".into(), "--jq".into(), ".login".into()]));
                Ok(fallback.into())
            }
            _ => unreachable!(),
        });
        let accounts = read("remote-user\n").unwrap();
        assert_eq!(accounts["accounts"][0]["login"], "remote-user");
        assert_eq!(accounts["limited"], true);
        assert!(read("an error, not a login").is_err());
        let result = super::account_list_from(&[], None, |program, _| {
            assert_eq!(program, "keryx");
            Err("SSH timed out".into())
        });
        assert_eq!(result.unwrap_err(), "SSH timed out");
    }

    #[test]
    fn legacy_remote_gh_keeps_the_verified_inactive_project_account() {
        let read = |active: Result<String, String>, bound: Result<String, String>| super::account_list_from(&["review".into()], Some("bound-user"), |program, args| {
            match (program, args.first().map(String::as_str)) {
                ("keryx", Some("review")) => Err("Check that GitHub CLI supports multiple accounts".into()),
                ("env", _) => active.clone(),
                ("keryx", Some("issues")) => {
                    assert_eq!(args, ["issues", "viewer", "--login", "bound-user", "--request", "{}", "--json"]);
                    bound.clone()
                }
                _ => unreachable!(),
            }
        });
        let active = Ok("active-user\n".into());
        let bound = Ok(r#"{"viewer":{"login":"Bound-User"}}"#.into());
        let account = serde_json::json!({"login":"Bound-User", "active":false, "state":"success"});
        assert_eq!(read(active.clone(), bound.clone()).unwrap()["accounts"][1], account);
        assert_eq!(read(Err("HTTP 401".into()), bound).unwrap()["accounts"], serde_json::json!([account]));
        let result = read(active.clone(), Err("access: Reconnect @bound-user".into())).unwrap();
        assert_eq!(result["accounts"][1]["state"], "error");
        assert!(read(active, Ok(r#"{"viewer":{"login":"other-user"}}"#.into())).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn ssh_terminal_uses_checkout_account_and_can_repair_a_broken_binding() {
        use std::os::unix::fs::PermissionsExt;
        use std::process::Command;

        let temp = tempfile::tempdir().unwrap();
        for (name, body) in [
            ("keryx", r#"#!/bin/sh
[ -z "$FAIL_BINDING" ] || { echo "private diagnostic" >&2; exit 1; }
echo '{"login":"example","env":{"GH_TOKEN":"bound"}}'
"#),
            ("gh", "#!/bin/sh\n[ -z \"$GH_TOKEN$GITHUB_TOKEN$GH_DEBUG\" ] && echo login\n"),
        ] {
            let path = temp.path().join(name);
            std::fs::write(&path, body).unwrap();
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let run = |args: &[&str], broken: bool| {
            let mut command = Command::new("python3");
            command.args(["-I", "-c", include_str!("ssh_workspace/project_exec.py"), "argv"]).args(args)
                .env("PATH", format!("{}:{}", temp.path().display(), std::env::var("PATH").unwrap()))
                .env("GH_TOKEN", "ambient").env("GITHUB_TOKEN", "ambient").env("GH_DEBUG", "1");
            if broken { command.env("FAIL_BINDING", "1"); }
            command.output().unwrap()
        };
        assert!(run(&["sh", "-c", r#"test "$GH_TOKEN" = bound"#], false).status.success());
        let login = run(&["gh", "auth", "login"], true);
        assert!(login.status.success());
        assert_eq!(login.stdout, b"login\n");
        let failed = run(&["sh", "-c", "exit 0"], true);
        assert!(!failed.status.success());
        assert_eq!(String::from_utf8(failed.stderr).unwrap().trim(),
            "Could not load the remote project's GitHub account. Check Project Settings.");
    }

    #[cfg(unix)]
    #[test]
    fn remote_publication_keeps_body_private_and_confirms_only_submit() {
        use std::io::Write;
        use std::os::unix::fs::PermissionsExt;
        use std::process::{Command, Stdio};

        let temp = tempfile::tempdir().unwrap();
        let reader = temp.path().join("keryx");
        std::fs::write(&reader, r#"#!/bin/sh
[ "$1" = "--request-file" ] && [ "$#" = 2 ] || exit 1
cat "$2"
if test -t 0; then
    read -r answer
    printf '%s' "$answer"
fi
"#).unwrap();
        std::fs::set_permissions(&reader, std::fs::Permissions::from_mode(0o700)).unwrap();
        let path = format!("{}:{}", temp.path().display(), std::env::var("PATH").unwrap());
        for (mode, expected) in [("read", "body"), ("approved", "bodypublish")] {
            let mut child = Command::new("python3")
                .args(["-I", "-c", include_str!("ssh_workspace/publication.py"), mode])
                .env("PATH", &path).stdin(Stdio::piped()).stdout(Stdio::piped()).spawn().unwrap();
            child.stdin.take().unwrap().write_all(b"body").unwrap();
            let result = child.wait_with_output().unwrap();
            assert!(result.status.success());
            assert_eq!(result.stdout, expected.as_bytes());
        }
    }

    #[test]
    fn remote_and_local_review_actions_share_the_narrow_desktop_gate() {
        use super::desktop_review_action;
        let action = |args: &[&str]| desktop_review_action(&args.iter().copied().map(String::from).collect::<Vec<_>>());
        assert!(action(&["review", "desk-run", "start"]));
        assert!(action(&["review", "advance"]));
        assert!(action(&["review", "catch-up"]));
        assert!(!action(&["review", "desk-publish"]));
        assert!(!action(&["review", "desk-run", "status"]));
    }

    #[test]
    fn a_round_refusal_reads_its_coded_message() {
        use super::round_refusal;
        let refused = r#"{"version":1,"ok":false,"code":"head-current","message":"head-current: Pass 1 of round 1 already reviews the head."}"#;
        assert_eq!(round_refusal(refused).as_deref(), Some("head-current: Pass 1 of round 1 already reviews the head."));
        assert_eq!(round_refusal(&format!("{refused}\n")).as_deref(), Some("head-current: Pass 1 of round 1 already reviews the head."));
        assert!(round_refusal(r#"{"version":1,"ok":true,"action":"started"}"#).is_none());
        assert!(round_refusal(r#"{"version":1,"ok":false,"message":"  "}"#).is_none());
        assert!(round_refusal("not json").is_none());
        assert!(round_refusal("").is_none());
    }

    #[test]
    fn github_env_keeps_only_the_token() {
        let value = serde_json::json!({"login": "bob", "env": {"GH_TOKEN": "t0ken", "PATH": "/evil", "GH_DEBUG": 1}});
        let got = super::github_env_from(&value);
        assert_eq!(got.len(), 1);
        assert_eq!(got.get("GH_TOKEN").map(String::as_str), Some("t0ken"));
        assert!(super::github_env_from(&serde_json::json!({"login": null, "env": {}})).is_empty());
        assert!(super::github_env_from(&serde_json::json!("nope")).is_empty());
    }

    use super::*;

    #[test]
    fn github_account_commands_only_accept_scoped_argv() {
        assert_eq!(github_accounts_args("list", None, false).unwrap(),
            ["review", "accounts", "list", "--json"]);
        assert_eq!(github_accounts_args("project", None, false).unwrap(),
            ["review", "accounts", "project", "--json"]);
        assert_eq!(github_accounts_args("bind", Some("work-user"), false).unwrap(),
            ["review", "accounts", "bind", "--json", "--login", "work-user"]);
        assert_eq!(github_accounts_args("bind", None, true).unwrap(),
            ["review", "accounts", "bind", "--json", "--skip"]);
        for login in ["", "--force", "two words", "user\nname"] {
            assert!(github_accounts_args("bind", Some(login), false).is_err());
        }
        assert!(github_accounts_args("bind", Some("user"), true).is_err());
        assert!(github_accounts_args("list", Some("user"), false).is_err());
        assert!(github_accounts_args("login", None, false).is_err());
    }

    #[test]
    fn linked_project_commands_only_accept_scoped_argv() {
        assert_eq!(linked_projects_args("list", None, None).unwrap(), ["ref", "list", "--json"]);
        assert_eq!(linked_projects_args("add", Some("../vantage-backend"), None).unwrap(),
            ["ref", "add", "../vantage-backend", "--json"]);
        assert_eq!(linked_projects_args("add", Some("/work/be"), Some("be")).unwrap(),
            ["ref", "add", "/work/be", "--name", "be", "--json"]);
        assert_eq!(linked_projects_args("remove", Some("be"), None).unwrap(), ["ref", "remove", "be", "--json"]);
        for target in ["", "--name", "a\nb"] {
            assert!(linked_projects_args("add", Some(target), None).is_err());
            assert!(linked_projects_args("remove", Some(target), None).is_err());
        }
        for name in ["", "-x", "two words", ".hidden"] {
            assert!(linked_projects_args("add", Some("../be"), Some(name)).is_err());
        }
        assert!(linked_projects_args("list", Some("be"), None).is_err());
        assert!(linked_projects_args("remove", Some("be"), Some("be")).is_err());
        assert!(linked_projects_args("purge", None, None).is_err());
    }
    #[test]
    fn review_commands_resolve_only_the_registered_project() {
        let project = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let cwd = project.path().to_str().unwrap();
        // A temporary directory may be reached through an alias on macOS.
        let canonical = project.path().canonicalize().unwrap();
        assert_eq!(review_project(Some(cwd), cwd).unwrap(), canonical);
        assert!(review_project(Some(cwd), other.path().to_str().unwrap()).is_err());
        assert!(review_project(None, cwd).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn reader_decodes_json_and_preserves_access_failures() {
        let mut success = Command::new("/bin/echo");
        success.arg(r#"{"version":1,"cards":[]}"#);
        assert_eq!(run_reader(success).unwrap()["version"], 1);

        let mut denied = Command::new("/bin/sh");
        denied.args(["-c", "echo 'access: repository unavailable' >&2; exit 1"]);
        assert_eq!(run_reader(denied).unwrap_err(), "access: repository unavailable");
    }

    #[test]
    fn rule_settings_only_forward_scoped_data() {
        let key = || WatcherTarget { repo: "org/repo".into(), repository_id: "R".into(), viewer: "me".into() };
        assert!(rule_args(key(), serde_json::json!({"kind":"worker"})).is_err());
        for rule in [serde_json::json!({}), serde_json::json!({"budgetTokens": null}), serde_json::json!({"budgetTokens": 500000})] {
            let request = serde_json::json!({"kind": "save", "rule": rule});
            let args = rule_args(key(), request.clone()).unwrap();
            assert_eq!(serde_json::from_str::<Value>(args.last().unwrap()).unwrap(), request);
        }
        let args = rule_args(key(), serde_json::json!({"kind":"mode", "number":1, "choice":{"mode":"manual"}})).unwrap();
        assert_eq!(&args[..5], ["review","rules","--json","--repo","org/repo"]);
        assert_eq!(args[9], "--request");
        assert_eq!(serde_json::from_str::<Value>(&args[10]).unwrap()["choice"]["mode"], "manual");
        let args = rule_args(key(), serde_json::json!({"kind":"follow", "number":1, "follow":true})).unwrap();
        assert_eq!(serde_json::from_str::<Value>(&args[10]).unwrap()["follow"], true);
    }

    #[test]
    fn badge_batches_and_page_cursors_are_read_only_board_queries() {
        let r = format!("1:{}:{}", "a".repeat(40), "b".repeat(40));
        let target = BadgeTarget { repository_id: "R".into(), viewer: "me".into(), revisions: r.clone() };
        assert_eq!(board_read_args(None, Some("org/repo"), None, false, false, None, Some(target), false, false).unwrap(),
            ["review","board","--json","--repo","org/repo","--viewer","me","--repository-id","R","--badge-revisions",&r]);
        assert_eq!(board_read_args(Some("open"),None,None,false,true,Some("-abc"),None,false, false).unwrap(),
            ["review","board","--json","--state","open","--page","--cards-only","--cursor=-abc"]);
        assert!(board_read_args(None,Some("org/repo"),Some(1),false,true,None,None,false, false).is_err());
    }

    #[test]
    fn reviews_list_is_a_separate_read_only_query() {
        assert_eq!(board_read_args(None, None, None, false, false, None, None, true, false).unwrap(), ["review","reviews","--json"]);
        assert_eq!(board_read_args(None, Some("org/repo"), None, false, false, None, None, true, false).unwrap(),
            ["review","reviews","--json","--repo","org/repo"]);
        assert!(board_read_args(None, Some("--other"), None, false, false, None, None, true, false).is_err());
        assert!(board_read_args(None, Some(""), None, false, false, None, None, true, false).is_err());
        assert!(board_read_args(Some("open"), None, None, false, false, None, None, true, false).is_err());
        assert!(board_read_args(None, Some("org/repo"), Some(4), false, false, None, None, true, false).is_err());
        assert!(board_read_args(None, None, None, true, false, None, None, true, false).is_err());
        assert!(board_read_args(None, None, None, false, true, None, None, true, false).is_err());
        assert!(board_read_args(None, None, None, false, false, Some("c"), None, true, false).is_err());
        let target = BadgeTarget { repository_id: "R".into(), viewer: "me".into(), revisions: format!("1:{}:{}", "a".repeat(40), "b".repeat(40)) };
        assert!(board_read_args(None, Some("org/repo"), None, false, false, None, Some(target), true, false).is_err());
        // Closed Reviews are an opt-in of the Reviews list only.
        assert_eq!(board_read_args(None, Some("org/repo"), None, false, false, None, None, true, true).unwrap(),
            ["review","reviews","--json","--repo","org/repo","--include-closed"]);
        assert_eq!(board_read_args(None, None, None, false, false, None, None, true, true).unwrap(), ["review","reviews","--json","--include-closed"]);
        assert!(board_read_args(None, None, None, false, false, None, None, false, true).is_err());
        assert!(board_read_args(Some("open"), None, None, false, false, None, None, false, true).is_err());
        assert!(board_read_args(None, None, None, true, false, None, None, false, true).is_err());
    }

    #[test]
    fn watcher_controls_use_only_scoped_cli_operations() {
        assert!(serde_json::from_str::<WatcherAction>(r#"{"kind":"tick"}"#).is_err());
        assert!(watcher_args(None, WatcherAction::Resume).is_err());
        assert_eq!(watcher_args(None, WatcherAction::Pause).unwrap(), ["review", "watch", "pause", "--json"]);
        let key = || Some(WatcherTarget { repo: "org/repo".into(), repository_id: "R".into(), viewer: "me".into() });
        let enabled = watcher_args(key(), WatcherAction::Enable { interval_minutes: 10 }).unwrap();
        assert_eq!(&enabled[4..], ["--repo","org/repo","--repository-id","R","--viewer","me","--interval-minutes","10"]);
        assert!(watcher_args(key(), WatcherAction::Enable { interval_minutes: 0 }).is_err());
    }

    #[test]
    fn manual_review_exposes_only_typed_operations() {
        let target = || RunTarget {
            repo: "org/r".into(), repository_id: "R_42".into(), viewer: "me".into(), number: 4,
        };
        let start = RunAction::Start { base_sha: "b".repeat(40), head_sha: "c".repeat(40), options: None, session_id: None };
        let args = run_args(target(), start).unwrap();
        assert_eq!(&args[..5], ["review", "desk-run", "start", "--json", "--repo"]);
        assert_eq!(&args[12..], ["--base", &"b".repeat(40), "--head", &"c".repeat(40)]);
        let configured = RunAction::Start {
            base_sha: "a".repeat(40),
            head_sha: "b".repeat(40),
            session_id: Some("4b877578-9c04-422c-84eb-35adc7cc6f80".into()),
            options: Some(serde_json::json!({ "mode": "auto", "adaptive": true })),
        };
        let args = run_args(target(), configured).unwrap();
        assert!(args.windows(2).any(|pair| pair == ["--session-id", "4b877578-9c04-422c-84eb-35adc7cc6f80"]));
        let payload = args.last().unwrap().strip_prefix("--options=").unwrap();
        let decoded: Value = serde_json::from_str(payload).unwrap();
        assert_eq!(decoded["mode"], "auto");
        assert!(serde_json::from_str::<RunAction>(r#"{"kind":"worker"}"#).is_err());
        let advance = RunAction::Advance { id: "run".into(), base_sha: "a".repeat(40), head_sha: "d".repeat(40) };
        let args = run_args(target(), advance).unwrap();
        assert_eq!(&args[..4], ["review", "advance", "--json", "--repo"]);
        assert_eq!(&args[11..], ["--id", "run", "--base", &"a".repeat(40), "--head", &"d".repeat(40)]);
        assert!(run_args(target(), RunAction::Advance { id: "--x".into(), base_sha: "a".repeat(40), head_sha: "d".repeat(40) }).is_err());
        let catch_up = RunAction::CatchUp { id: Some("run".into()), base_sha: Some("a".repeat(40)), head_sha: Some("d".repeat(40)) };
        let args = run_args(target(), catch_up).unwrap();
        assert_eq!(&args[..4], ["review", "catch-up", "--json", "--repo"]);
        assert_eq!(&args[11..], ["--id", "run", "--base", &"a".repeat(40), "--head", &"d".repeat(40)]);
        let bare = serde_json::from_str::<RunAction>(r#"{"kind":"catch-up"}"#).unwrap();
        let args = run_args(target(), bare).unwrap();
        assert_eq!(args.len(), 11);
        assert_eq!(&args[..3], ["review", "catch-up", "--json"]);
        assert!(run_args(target(), RunAction::CatchUp { id: None, base_sha: Some("a".repeat(40)), head_sha: None }).is_err());
        assert!(run_args(target(), RunAction::CatchUp { id: Some("--x".into()), base_sha: None, head_sha: None }).is_err());
        assert!(serde_json::from_str::<RunAction>(r#"{"kind":"catchup"}"#).is_err());
        assert!(run_args(target(), RunAction::Cancel { id: "--worker".into() }).is_err());
        let answer = RunAction::Answer { id: "run".into(), question_id: "q".into(), answer: "--continue with this".into() };
        assert_eq!(&run_args(target(), answer).unwrap()[12..], ["--id", "run", "--question-id", "q", "--answer=--continue with this"]);
        let older = serde_json::from_str::<RunAction>(r#"{"kind":"status","activityId":"attempt","activityBefore":512}"#).unwrap();
        let args = run_args(target(), older).unwrap();
        assert_eq!(&args[12..], ["--activity-id", "attempt", "--activity-before", "512"]);
        let unscoped = RunAction::Status { id: None, activity_id: None, activity_before: Some(512) };
        assert!(run_args(target(), unscoped).is_err());
        let mut invalid = target();
        invalid.number = 0;
        assert!(run_args(invalid, RunAction::Status { id: None, activity_id: None, activity_before: None }).is_err());
    }

    #[test]
    fn publication_scopes_the_target_and_stages_a_bounded_request_file() {
        let mut target = RunTarget {
            repo: "org/r".into(), repository_id: "R_42".into(), viewer: "me".into(), number: 4,
        };
        assert_eq!(publication_args(&target).unwrap(), [
            "review", "desk-publish", "--json", "--repo", "org/r", "--repository-id", "R_42",
            "--viewer", "me", "--number", "4",
        ]);
        let request = serde_json::json!({"kind": "preview", "id": "a".repeat(48 * 1024)}).to_string();
        let file = publication_request_file(&request).unwrap();
        let path = file.path().to_owned();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), request);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(path.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        }
        drop(file);
        assert!(!path.exists());
        assert!(publication_request_file(&"x".repeat(PUBLICATION_REQUEST_LIMIT + 1)).is_err());
        target.repo = "--config".into();
        assert!(publication_args(&target).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn private_publication_terminal_leaves_json_stdout_separate() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", "test -t 0 && read -r answer && test \"$answer\" = publish && printf '%s' '{\"version\":1}'"]);
        assert_eq!(run_approved_publication(cmd).unwrap()["version"], 1);
    }

    #[test]
    fn reader_capacity_is_released_after_completion() {
        let count = AtomicUsize::new(0);
        let mut acquired: Vec<_> = (0..MAX_READERS).map(|_| ReadPermit::acquire(&count).unwrap()).collect();
        assert!(ReadPermit::acquire(&count).is_err());
        acquired.pop();
        assert!(ReadPermit::acquire(&count).is_ok());
    }

    #[test]
    fn review_requests_have_a_fixed_read_only_command() {
        assert_eq!(board_args(Some("all"), None, None, false).unwrap(), ["review", "board", "--json", "--state", "all"]);
        assert_eq!(board_args(None, Some("team/r"), Some(4), false).unwrap(), ["review", "board", "--json", "--repo", "team/r", "--number", "4"]);
        assert_eq!(board_args(None, None, None, true).unwrap(), ["review", "board", "--json", "--repositories"]);
        assert!(board_args(Some("open"), None, None, true).is_err());
        assert!(board_args(None, None, Some(4), false).is_err());
        assert!(board_args(Some("open"), Some("--other"), None, false).is_err());
        assert!(board_args(Some("open"), Some("team/r"), Some(1), false).is_err());
    }
}

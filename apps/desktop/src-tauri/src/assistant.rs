//! The bundled `keryx assistant` CLI for the Desktop. Always the executable bundled with the app, never
//! a project's or PATH's.
//!
//! - `assistant_status`: the read-only `status --json` reader the Assistant view polls. No input, no
//!   credentials, and its errors carry no process output.
//! - `assistant_pending`: the same reader for `pending --json`, the cheap list the status panel polls.
//! - `assistant_history`: the same reader for `history --json`, the requests relayed and how each ended.
//! - `assistant_settings` (flow 541, T10, AC12): the Settings → Assistant tab's verbs: `start`, `stop`,
//!   `config set|set-chat-model|show`, `telegram set-token|set-chat|set-users|set-topic` and `rights show|set`. Desktop builds
//!   the argv from a fixed table ([`settings_call`]); free text never becomes a flag. Every write but the token's
//!   carries the values the tab read (`--expected*`), so keryx refuses one that moved (review r1 F-011). The bot token and
//!   the rights document travel on stdin only, never in argv. The answer carries the CLI's exit code,
//!   stdout and stderr, with the token (and anything shaped like a bot token) redacted, so the tab can
//!   show the CLI's own message inline.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

const MAX_OUTPUT: usize = 65_536;
const TIMEOUT: Duration = Duration::from_secs(20);

fn run(subcommand: &'static str) -> Result<Value, String> {
    let exe = std::env::current_exe().map_err(|_| "Cannot locate the bundled Keryx executable.")?;
    let executable = crate::locator::bundled(exe.parent()).ok_or("The bundled Keryx executable is unavailable.")?;
    let mut child = Command::new(executable).args(["assistant", subcommand, "--json"]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_| "Cannot start the assistant status reader.")?;
    let stdout = child.stdout.take().ok_or("Cannot read the assistant status.")?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut output = Vec::new();
        let result = stdout.take((MAX_OUTPUT + 1) as u64).read_to_end(&mut output).map(|_| output);
        let _ = tx.send(result);
    });
    let deadline = Instant::now() + TIMEOUT;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Err(_) => { let _ = child.kill(); let _ = child.wait(); return Err("Cannot confirm the assistant status reader exit.".into()); }
            Ok(None) => {}
        }
        if Instant::now() >= deadline { let _ = child.kill(); let _ = child.wait(); return Err("The assistant status reader timed out; retry.".into()); }
        thread::sleep(Duration::from_millis(20));
    };
    let output = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())).map_err(|_| "Cannot read the assistant status.")?.map_err(|_| "Cannot read the assistant status.")?;
    if !status.success() || output.len() > MAX_OUTPUT { return Err("The assistant status reader failed.".into()); }
    serde_json::from_slice(&output).map_err(|_| "The assistant status reader returned an invalid response.".into())
}

#[tauri::command]
pub async fn assistant_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| run("status")).await.map_err(|_| "The assistant status reader failed.".to_string())?
}

#[tauri::command]
pub async fn assistant_pending() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| run("pending")).await.map_err(|_| "The assistant pending reader failed.".to_string())?
}

#[tauri::command]
pub async fn assistant_history() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| run("history")).await.map_err(|_| "The assistant history reader failed.".to_string())?
}

// ---- settings verbs ----

/// One Settings → Assistant action. The argv each one becomes is fixed in [`settings_call`].
#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SettingsAction {
    Start,
    Stop,
    /// `autostart status --json`: whether the system (launchd, systemd) starts the assistant at login.
    LoginStatus,
    /// `autostart on`: install the login unit and start the assistant through it.
    LoginOn,
    /// `autostart off`: stop it and remove the login unit.
    LoginOff,
    /// `config set`; with `expected` (the value the tab read, review r1 F-011) keryx refuses a value changed since.
    /// Never `chat.provider` or `chat.model` alone: that pair is [`SettingsAction::ConfigSetChatModel`].
    #[serde(rename_all = "camelCase")]
    ConfigSet {
        key: String,
        value: String,
        #[serde(default)]
        expected: Option<String>,
    },
    /// `config set-chat-model`: the assistant chat's provider and model in one locked edit, written only over the pair
    /// the tab read (review r2 F-018). An empty name is "not chosen".
    #[serde(rename_all = "camelCase")]
    ConfigSetChatModel { provider: String, model: String, expected_provider: String, expected_model: String },
    /// `config show --json`: the settings as the assistant loads them (never the token, which is not in config.json).
    ConfigShow,
    /// The token goes to the CLI on stdin; it is never in argv, a log or an error (its `Debug` is redacted).
    #[serde(rename_all = "camelCase")]
    TelegramSetToken { token: BotToken },
    /// The Telegram writes carry what the tab read (review r1 F-011), so keryx refuses one whose stored values moved:
    /// a null chat id, an empty user list and an empty topic are "not set".
    #[serde(rename_all = "camelCase")]
    TelegramSetChat { chat_id: i64, user_ids: Vec<i64>, expected_chat_id: Option<i64>, expected_user_ids: Vec<i64> },
    #[serde(rename_all = "camelCase")]
    TelegramSetUsers { user_ids: Vec<i64>, expected_user_ids: Vec<i64> },
    #[serde(rename_all = "camelCase")]
    TelegramSetTopic { name: String, expected_topic: String },
    RightsShow,
    /// The whole rights document (JSON text), piped to `rights set`; with `expected_revision` (the revision the tab
    /// read, review r1 F-011) keryx refuses a file at another revision and writes nothing.
    #[serde(rename_all = "camelCase")]
    RightsSet {
        rights: String,
        #[serde(default)]
        expected_revision: Option<u64>,
    },
    /// `answer <request id> <allow|deny|answer>`: the owner answers a pending request from the status panel. The answer
    /// text (an option id or free text) is piped on stdin, only with `answer`; keryx refuses an answered or unoffered one.
    #[serde(rename_all = "camelCase")]
    Answer {
        request_id: String,
        decision: String,
        #[serde(default)]
        text: Option<String>,
    },
}

/// The Telegram bot token as the Settings tab sends it. Its `Debug` prints [`REDACTED`], so a debug log, a panic
/// message or a failing assert on an action never writes the token out (review r1 F-036).
#[derive(Deserialize, Clone, PartialEq, Eq)]
#[serde(transparent)]
pub struct BotToken(String);

impl std::fmt::Debug for BotToken {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(REDACTED)
    }
}

/// What one action runs: the argv after the executable, and what is piped to stdin.
#[derive(Clone, PartialEq, Eq)]
pub(crate) struct CliCall {
    pub args: Vec<String>,
    pub stdin: Option<Vec<u8>>,
    /// Redacted from everything the CLI prints.
    pub secret: Option<String>,
    pub timeout: Duration,
}

/// Shows the argv and the timeout; stdin (the token, or a rights document) only by its size, and the secret as
/// [`REDACTED`] (review r1 F-036).
impl std::fmt::Debug for CliCall {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CliCall")
            .field("args", &self.args)
            .field("stdin", &self.stdin.as_ref().map(|bytes| format!("<{} bytes>", bytes.len())))
            .field("secret", &self.secret.as_ref().map(|_| REDACTED))
            .field("timeout", &self.timeout)
            .finish()
    }
}

/// `config set` of one half of the chat's provider and model pair: refused, in keryx's own words
/// (`setAssistantConfigValue` in src/assistant/config-write.ts), because a lone one leaves the chat on a pair nobody
/// chose (owner decision on review r2 F-014/F-032). The pair is written by `config set-chat-model` only.
fn lone_chat_pair_key(key: &str) -> Result<(), String> {
    if key == "chat.provider" || key == "chat.model" {
        return Err(format!(
            "{key} is not written on its own: the chat's provider and model are one choice; use `keryx assistant config set-chat-model <provider> <model>`"
        ));
    }
    Ok(())
}

/// The longest any one write verb may take. `start` waits up to 5 s for the process to report ready.
const SETTINGS_TIMEOUT: Duration = Duration::from_secs(30);
/// `autostart on|off` wait for launchd to let the old job go (25 s) and for the assistant to report ready.
const LOGIN_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_WORD: usize = 4096;
const MAX_TOKEN: usize = 512;
/// The largest rights document `rights set` takes (dev/assistantSettingsLimits.ts `MAX_RIGHTS_BYTES` mirrors it).
const MAX_RIGHTS: usize = 256 * 1024;
/// The most of a settings verb's stdout or stderr kept. Derived from [`MAX_RIGHTS`] so every document `rights set`
/// takes can be read back: `rights show --json` prints it nested one level deeper and indented, with the path and the
/// floor classes, so its answer is larger than the document (review F-178).
const MAX_SETTINGS_OUTPUT: usize = 4 * MAX_RIGHTS;
// Checked when compiling: a read limit below the write limit is the defect of review F-178.
const _: () = assert!(MAX_SETTINGS_OUTPUT >= MAX_RIGHTS);
/// The longest answer text, in bytes (dev/assistantSettingsLimits.ts `MAX_ANSWER_BYTES` mirrors it).
const MAX_ANSWER: usize = 4000;
/// Set to `desktop` for `keryx assistant answer`: without it (or a terminal) the CLI refuses to answer as the operator.
/// A marker, not a secret; keryx's permission floor is what keeps an agent from running that command unasked.
pub(crate) const ANSWER_FROM_ENV: &str = "KERYX_ASSISTANT_ANSWER_FROM";

/// A request id as keryx issues it: 1 to 40 of letters, digits, `_` and `-`, not starting with `-` (so never a flag).
fn request_id(value: &str) -> Result<String, String> {
    let ok = !value.is_empty() && value.len() <= 40 && !value.starts_with('-') && value.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if ok { Ok(value.to_string()) } else { Err("The request id is not valid.".into()) }
}

/// A word that becomes one positional argument: not empty, no control characters, and never a
/// flag (the CLI reads a word starting with `--` as one; a negative number like a chat id is fine).
fn word(what: &str, value: &str) -> Result<String, String> {
    if value.trim().is_empty() {
        return Err(format!("{what} is empty."));
    }
    if value.starts_with("--") {
        return Err(format!("{what} cannot start with \"--\"."));
    }
    if value.len() > MAX_WORD || value.chars().any(char::is_control) {
        return Err(format!("{what} is too long or contains control characters."));
    }
    Ok(value.to_string())
}

/// A chat provider or model name: empty is "not chosen"; anything else is a [`word`].
fn chat_name(what: &str, value: &str) -> Result<String, String> {
    if value.is_empty() { Ok(String::new()) } else { word(what, value) }
}

fn user_list(user_ids: &[i64]) -> Result<String, String> {
    if user_ids.is_empty() {
        return Err("List at least one Telegram user id.".into());
    }
    if user_ids.iter().any(|id| *id <= 0) {
        return Err("Every Telegram user id must be a positive whole number.".into());
    }
    Ok(user_ids.iter().map(i64::to_string).collect::<Vec<_>>().join(","))
}

/// The user ids a write expects to find stored: "" (not set) or positive whole numbers joined by ",".
fn expected_user_list(user_ids: &[i64]) -> Result<String, String> {
    if user_ids.is_empty() { Ok(String::new()) } else { user_list(user_ids) }
}

fn call(args: &[&str]) -> CliCall {
    CliCall { args: args.iter().map(|a| a.to_string()).collect(), stdin: None, secret: None, timeout: SETTINGS_TIMEOUT }
}

/// The argv (and stdin) of `action`, after Desktop's own input checks. An invalid input is refused
/// here, before any process runs.
pub(crate) fn settings_call(action: &SettingsAction) -> Result<CliCall, String> {
    Ok(match action {
        SettingsAction::Start => call(&["assistant", "start"]),
        SettingsAction::Stop => call(&["assistant", "stop"]),
        SettingsAction::LoginStatus => call(&["assistant", "autostart", "status", "--json"]),
        // `on` stops a hand-started assistant, waits for the old job to go (up to 25 s), installs and starts it.
        SettingsAction::LoginOn => CliCall { timeout: LOGIN_TIMEOUT, ..call(&["assistant", "autostart", "on"]) },
        SettingsAction::LoginOff => CliCall { timeout: LOGIN_TIMEOUT, ..call(&["assistant", "autostart", "off"]) },
        SettingsAction::ConfigSet { key, value, expected } => {
            let mut c = call(&["assistant", "config", "set"]);
            let key = word("The setting name", key)?;
            lone_chat_pair_key(&key)?;
            let value = word("The value", value)?;
            let expected = expected.as_deref().map(|read| word("The expected value", read)).transpose()?;
            c.args.push(key);
            c.args.push(value);
            // The `=` spelling keeps an empty expected value one argument the CLI reads as "".
            if let Some(expected) = expected {
                c.args.push(format!("--expected={expected}"));
            }
            c
        }
        SettingsAction::ConfigSetChatModel { provider, model, expected_provider, expected_model } => {
            let mut c = call(&["assistant", "config", "set-chat-model"]);
            c.args.push(chat_name("The chat provider", provider)?);
            c.args.push(chat_name("The chat model", model)?);
            // The `=` spelling keeps an empty expected name one argument the CLI reads as "".
            c.args.push(format!("--expected-provider={}", chat_name("The expected chat provider", expected_provider)?));
            c.args.push(format!("--expected-model={}", chat_name("The expected chat model", expected_model)?));
            c
        }
        SettingsAction::ConfigShow => call(&["assistant", "config", "show", "--json"]),
        SettingsAction::TelegramSetToken { token: BotToken(token) } => {
            let token = token.trim();
            if token.is_empty() {
                return Err("The bot token is empty.".into());
            }
            if token.len() > MAX_TOKEN || token.chars().any(char::is_control) {
                return Err("The bot token is too long or contains control characters.".into());
            }
            CliCall { stdin: Some(token.as_bytes().to_vec()), secret: Some(token.to_string()), ..call(&["assistant", "telegram", "set-token"]) }
        }
        SettingsAction::TelegramSetChat { chat_id, user_ids, expected_chat_id, expected_user_ids } => {
            if *chat_id == 0 || *expected_chat_id == Some(0) {
                return Err("The chat id must be a non-zero whole number.".into());
            }
            let mut c = call(&["assistant", "telegram", "set-chat"]);
            c.args.push(chat_id.to_string());
            c.args.push(user_list(user_ids)?);
            c.args.push(format!("--expected-chat={}", expected_chat_id.map(|id| id.to_string()).unwrap_or_default()));
            c.args.push(format!("--expected-users={}", expected_user_list(expected_user_ids)?));
            c
        }
        SettingsAction::TelegramSetUsers { user_ids, expected_user_ids } => {
            let mut c = call(&["assistant", "telegram", "set-users"]);
            c.args.push(user_list(user_ids)?);
            c.args.push(format!("--expected-users={}", expected_user_list(expected_user_ids)?));
            c
        }
        SettingsAction::TelegramSetTopic { name, expected_topic } => {
            let mut c = call(&["assistant", "telegram", "set-topic"]);
            c.args.push(word("The topic name", name)?);
            c.args.push(format!("--expected-topic={}", chat_name("The expected topic name", expected_topic)?));
            c
        }
        SettingsAction::RightsShow => call(&["assistant", "rights", "show", "--json"]),
        SettingsAction::RightsSet { rights, expected_revision } => {
            if rights.trim().is_empty() {
                return Err("The rights document is empty.".into());
            }
            if rights.len() > MAX_RIGHTS {
                return Err(format!("The rights document is larger than {} KiB.", MAX_RIGHTS / 1024));
            }
            let mut c = CliCall { stdin: Some(rights.as_bytes().to_vec()), ..call(&["assistant", "rights", "set"]) };
            if let Some(revision) = expected_revision {
                c.args.push(format!("--expected-revision={revision}"));
            }
            c
        }
        SettingsAction::Answer { request_id: id, decision, text } => {
            let id = request_id(id)?;
            if !matches!(decision.as_str(), "allow" | "deny" | "answer") {
                return Err("The decision must be allow, deny or answer.".into());
            }
            let stdin = if decision == "answer" {
                let text = text.as_deref().ok_or("The answer text is missing.")?;
                if text.trim().is_empty() {
                    return Err("The answer text is empty.".into());
                }
                if text.len() > MAX_ANSWER {
                    return Err(format!("The answer is longer than {MAX_ANSWER} bytes."));
                }
                Some(text.as_bytes().to_vec())
            } else if text.is_some() {
                return Err("Only an answer carries text.".into());
            } else {
                None
            };
            CliCall { stdin, ..call(&["assistant", "answer", &id, decision]) }
        }
    })
}

/// What the CLI did: `ok` is exit code 0. `stdout` and `stderr` are redacted and capped.
#[derive(Serialize, Debug, Clone, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CliOutput {
    pub ok: bool,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
}

const REDACTED: &str = "[redacted]";

/// `text` without `secret` and without anything shaped like a Telegram bot token
/// (`<5+ digits>:<30+ of [A-Za-z0-9_-]>`), whatever the CLI printed.
pub(crate) fn redact(text: &str, secret: Option<&str>) -> String {
    let text = match secret.filter(|s| s.len() >= 4) {
        Some(secret) => text.replace(secret, REDACTED),
        None => text.to_string(),
    };
    let token_char = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    let mut result = String::with_capacity(text.len());
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let digits_start = i;
        let mut j = i;
        while j < chars.len() && chars[j].is_ascii_digit() {
            j += 1;
        }
        let starts_word = digits_start == 0 || !token_char(chars[digits_start - 1]);
        if starts_word && j - digits_start >= 5 && j < chars.len() && chars[j] == ':' {
            let mut k = j + 1;
            while k < chars.len() && token_char(chars[k]) {
                k += 1;
            }
            if k - (j + 1) >= 30 {
                result.push_str(REDACTED);
                i = k;
                continue;
            }
        }
        if j > i {
            result.extend(&chars[i..j]);
            i = j;
        } else {
            result.push(chars[i]);
            i += 1;
        }
    }
    result
}

/// The first [`MAX_SETTINGS_OUTPUT`] bytes of `source`, and whether there was more.
fn read_capped(mut source: impl Read + Send + 'static) -> mpsc::Receiver<(Vec<u8>, bool)> {
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut kept = Vec::new();
        let _ = (&mut source).take(MAX_SETTINGS_OUTPUT as u64).read_to_end(&mut kept);
        // Drain the rest so the child never blocks on a full pipe.
        let cut = std::io::copy(&mut source, &mut std::io::sink()).is_ok_and(|rest| rest > 0);
        let _ = tx.send((kept, cut));
    });
    rx
}

/// Run `program` with `call`, piping its stdin, within its timeout. A process that runs gives a
/// `CliOutput` whatever its exit code; one that cannot start or does not finish is an `Err`.
pub(crate) fn run_cli(program: &Path, call: &CliCall, env: &HashMap<String, String>) -> Result<CliOutput, String> {
    let verb = call.args.iter().skip(1).take(2).cloned().collect::<Vec<_>>().join(" ");
    let mut child = Command::new(program)
        .args(&call.args)
        .env_clear()
        .envs(env)
        .stdin(if call.stdin.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Cannot start the bundled keryx for `assistant {verb}`: {e}"))?;
    if let (Some(bytes), Some(mut stdin)) = (call.stdin.clone(), child.stdin.take()) {
        // Written off this thread so a child that never reads cannot hold up the timeout; dropping stdin closes it.
        thread::spawn(move || {
            let _ = stdin.write_all(&bytes);
        });
    }
    let stdout = read_capped(child.stdout.take().ok_or("The CLI's output cannot be read.")?);
    let stderr = read_capped(child.stderr.take().ok_or("The CLI's errors cannot be read.")?);
    let deadline = Instant::now() + call.timeout;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("`keryx assistant {verb}` did not finish within {} s and was stopped.", call.timeout.as_secs()));
            }
            Err(e) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("`keryx assistant {verb}` could not be waited for: {e}"));
            }
        }
    };
    // A grandchild that kept the pipes open must not hold the answer: read what is there within a second.
    let read = |rx: mpsc::Receiver<(Vec<u8>, bool)>| rx.recv_timeout(Duration::from_secs(1)).map(|(b, cut)| (String::from_utf8_lossy(&b).into_owned(), cut)).unwrap_or_default();
    let (stdout, stdout_cut) = read(stdout);
    let (stderr, _) = read(stderr);
    // A cut answer is half a JSON view: say so instead of handing it on to be parsed (review F-178).
    if stdout_cut {
        return Err(format!("`keryx assistant {verb}` printed more than {} KiB, so its answer was cut and is not used.", MAX_SETTINGS_OUTPUT / 1024));
    }
    let secret = call.secret.as_deref();
    Ok(CliOutput { ok: status.success(), exit_code: status.code(), stdout: redact(&stdout, secret), stderr: redact(&stderr, secret) })
}

/// Run `action` on the bundled keryx, in the login environment. Blocking.
fn run_action(app: &AppHandle, action: &SettingsAction) -> Result<CliOutput, String> {
    let call = settings_call(action)?;
    let exe = std::env::current_exe().map_err(|_| "Cannot locate the bundled Keryx executable.")?;
    let program = crate::locator::bundled(exe.parent()).ok_or("The bundled Keryx executable is unavailable.")?;
    let mut env = app.state::<crate::bridge::AppState>().environment().clone();
    if matches!(action, SettingsAction::Answer { .. }) {
        // `keryx assistant answer` runs only at a terminal or with this marker (src/commands/assistant.ts).
        env.insert(ANSWER_FROM_ENV.into(), "desktop".into());
    }
    run_cli(&program, &call, &env)
}

/// Run one Settings → Assistant action on the bundled keryx, in the login environment.
#[tauri::command]
pub async fn assistant_settings(app: AppHandle, action: SettingsAction) -> Result<CliOutput, String> {
    tauri::async_runtime::spawn_blocking(move || run_action(&app, &action))
        .await
        .map_err(|_| "The assistant settings command failed.".to_string())?
}

/// What the launch runs: `assistant start` unless the setting is off.
fn autostart_action(settings: &crate::settings::Settings) -> Option<SettingsAction> {
    settings.assistant_autostart.then_some(SettingsAction::Start)
}

/// At launch, with "Start the assistant when Keryx Desktop opens" on, run the same `assistant start` the Start button
/// runs (keryx does nothing when the assistant already runs). Off the main thread, so it never delays or fails the
/// app's start-up; a failure is logged to stderr only. Called once, from the app's setup.
pub fn autostart(app: AppHandle) {
    let Some(action) = autostart_action(&crate::settings::load_settings(&app)) else { return };
    thread::spawn(move || match run_action(&app, &action) {
        Ok(out) if out.ok => {}
        Ok(out) => eprintln!("keryx: assistant autostart exited with {:?}: {}", out.exit_code, out.stderr.trim()),
        Err(reason) => eprintln!("keryx: assistant autostart failed: {reason}"),
    });
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    const TOKEN: &str = "123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQ";

    fn action(json: serde_json::Value) -> SettingsAction {
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn autostart_runs_start_unless_the_setting_is_off() {
        let mut settings = crate::settings::Settings::default();
        assert_eq!(autostart_action(&settings), Some(SettingsAction::Start), "on by default");
        assert_eq!(settings_call(&autostart_action(&settings).unwrap()).unwrap().args, ["assistant", "start"]);
        settings.assistant_autostart = false;
        assert!(autostart_action(&settings).is_none());
    }

    #[test]
    fn login_actions_build_the_autostart_verbs() {
        let call = |json| settings_call(&action(json)).unwrap();
        assert_eq!(call(serde_json::json!({"type": "loginStatus"})).args, ["assistant", "autostart", "status", "--json"]);
        assert_eq!(call(serde_json::json!({"type": "loginOn"})).args, ["assistant", "autostart", "on"]);
        assert_eq!(call(serde_json::json!({"type": "loginOff"})).args, ["assistant", "autostart", "off"]);
        assert!(call(serde_json::json!({"type": "loginOn"})).timeout > Duration::from_secs(30), "on waits for launchd");
    }

    #[test]
    fn assistant_settings_actions_build_fixed_argv() {
        let argv = |json| settings_call(&action(json)).unwrap().args;
        assert_eq!(argv(serde_json::json!({"type": "start"})), ["assistant", "start"]);
        assert_eq!(argv(serde_json::json!({"type": "stop"})), ["assistant", "stop"]);
        assert_eq!(argv(serde_json::json!({"type": "configSet", "key": "tiers.triage", "value": "small"})), ["assistant", "config", "set", "tiers.triage", "small"]);
        assert_eq!(
            argv(serde_json::json!({"type": "telegramSetChat", "chatId": -1001234, "userIds": [11, 22], "expectedChatId": null, "expectedUserIds": []})),
            ["assistant", "telegram", "set-chat", "-1001234", "11,22", "--expected-chat=", "--expected-users="]
        );
        assert_eq!(
            argv(serde_json::json!({"type": "telegramSetUsers", "userIds": [5], "expectedUserIds": [4]})),
            ["assistant", "telegram", "set-users", "5", "--expected-users=4"]
        );
        assert_eq!(
            argv(serde_json::json!({"type": "telegramSetTopic", "name": "Keryx desk", "expectedTopic": ""})),
            ["assistant", "telegram", "set-topic", "Keryx desk", "--expected-topic="]
        );
        assert_eq!(argv(serde_json::json!({"type": "rightsShow"})), ["assistant", "rights", "show", "--json"]);
        assert_eq!(argv(serde_json::json!({"type": "configShow"})), ["assistant", "config", "show", "--json"]);
        assert!(settings_call(&action(serde_json::json!({"type": "configShow"}))).unwrap().stdin.is_none());
    }

    #[test]
    fn assistant_settings_token_goes_on_stdin_never_in_argv() {
        let c = settings_call(&action(serde_json::json!({"type": "telegramSetToken", "token": format!(" {TOKEN}\n")}))).unwrap();
        assert_eq!(c.args, ["assistant", "telegram", "set-token"]);
        assert!(c.args.iter().all(|a| !a.contains(TOKEN)));
        assert_eq!(c.stdin.as_deref(), Some(TOKEN.as_bytes()));
        assert_eq!(c.secret.as_deref(), Some(TOKEN));
        let rights = r#"{"default":"suggest","classes":{},"projects":{}}"#;
        let r = settings_call(&action(serde_json::json!({"type": "rightsSet", "rights": rights}))).unwrap();
        assert_eq!(r.args, ["assistant", "rights", "set"]);
        assert_eq!(r.stdin.as_deref(), Some(rights.as_bytes()));
    }

    #[test]
    fn assistant_settings_refuse_flags_and_bad_ids_before_running() {
        let refused = |json| settings_call(&action(json)).unwrap_err();
        assert!(refused(serde_json::json!({"type": "configSet", "key": "--dir", "value": "x"})).contains("--"));
        assert!(refused(serde_json::json!({"type": "configSet", "key": "deadlineSeconds", "value": ""})).contains("empty"));
        assert!(refused(serde_json::json!({"type": "telegramSetTopic", "name": "a\nb", "expectedTopic": ""})).contains("control"));
        assert!(refused(serde_json::json!({"type": "telegramSetChat", "chatId": 0, "userIds": [1], "expectedChatId": null, "expectedUserIds": []})).contains("chat id"));
        assert!(refused(serde_json::json!({"type": "telegramSetUsers", "userIds": [], "expectedUserIds": []})).contains("at least one"));
        assert!(refused(serde_json::json!({"type": "telegramSetUsers", "userIds": [3, -1], "expectedUserIds": []})).contains("positive"));
        assert!(refused(serde_json::json!({"type": "telegramSetToken", "token": "  "})).contains("empty"));
        assert!(refused(serde_json::json!({"type": "rightsSet", "rights": ""})).contains("empty"));
        assert!(serde_json::from_value::<SettingsAction>(serde_json::json!({"type": "revoke"})).is_err(), "only the table's verbs");
    }

    #[test]
    fn assistant_settings_answer_builds_argv_and_puts_the_text_on_stdin() {
        let allow = settings_call(&action(serde_json::json!({"type": "answer", "requestId": "req_1-a", "decision": "allow"}))).unwrap();
        assert_eq!(allow.args, ["assistant", "answer", "req_1-a", "allow"]);
        assert!(allow.stdin.is_none());
        let deny = settings_call(&action(serde_json::json!({"type": "answer", "requestId": "r2", "decision": "deny"}))).unwrap();
        assert_eq!(deny.args, ["assistant", "answer", "r2", "deny"]);
        let text = "use --force; line 2\nline 3";
        let answer = settings_call(&action(serde_json::json!({"type": "answer", "requestId": "r3", "decision": "answer", "text": text}))).unwrap();
        assert_eq!(answer.args, ["assistant", "answer", "r3", "answer"]);
        assert!(answer.args.iter().all(|a| !a.contains("force")), "the text is never in argv");
        assert_eq!(answer.stdin.as_deref(), Some(text.as_bytes()));
    }

    #[test]
    fn assistant_settings_answer_refusals_before_running() {
        let refused = |json| settings_call(&action(json)).unwrap_err();
        for id in ["", "--x", "a b", "a;b", &"x".repeat(41)] {
            assert!(refused(serde_json::json!({"type": "answer", "requestId": id, "decision": "allow"})).contains("request id"), "{id}");
        }
        assert!(refused(serde_json::json!({"type": "answer", "requestId": "r", "decision": "approve"})).contains("decision"));
        assert!(refused(serde_json::json!({"type": "answer", "requestId": "r", "decision": "answer"})).contains("missing"));
        assert!(refused(serde_json::json!({"type": "answer", "requestId": "r", "decision": "answer", "text": "  "})).contains("empty"));
        assert!(refused(serde_json::json!({"type": "answer", "requestId": "r", "decision": "answer", "text": "x".repeat(4001)})).contains("longer"));
        assert!(refused(serde_json::json!({"type": "answer", "requestId": "r", "decision": "allow", "text": "x"})).contains("Only an answer"));
        assert!(refused(serde_json::json!({"type": "answer", "requestId": "r", "decision": "deny", "text": ""})).contains("Only an answer"));
        let at_limit = settings_call(&action(serde_json::json!({"type": "answer", "requestId": "r", "decision": "answer", "text": "x".repeat(4000)}))).unwrap();
        assert_eq!(at_limit.stdin.map(|s| s.len()), Some(4000));
    }

    /// Owner decision on review r2 F-014/F-032: a lone `chat.provider` or `chat.model` write is refused before anything
    /// runs, in keryx's own words (`setAssistantConfigValue` in src/assistant/config-write.ts), as `keryx assistant
    /// config set` and the dev bridge refuse it. The pair is written by `configSetChatModel` only.
    #[test]
    fn assistant_settings_refuse_a_lone_chat_provider_or_model_write_as_keryx_does() {
        let refused = |key: &str, value: &str, expected: Option<&str>| {
            settings_call(&action(serde_json::json!({"type": "configSet", "key": key, "value": value, "expected": expected}))).unwrap_err()
        };
        for key in ["chat.provider", "chat.model"] {
            let wording = format!("{key} is not written on its own: the chat's provider and model are one choice; use `keryx assistant config set-chat-model <provider> <model>`");
            assert_eq!(refused(key, "ollama", None), wording);
            assert_eq!(refused(key, "", None), wording, "\"not chosen\" alone is a lone write too");
            assert_eq!(refused(key, "ollama", Some("anthropic")), wording);
            assert_eq!(refused(key, "  ", None), wording);
        }
        // The same sentence keryx prints: its template with the key left as `${key}`.
        let keryx_source = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../src/assistant/config-write.ts");
        let keryx = std::fs::read_to_string(&keryx_source)
            .unwrap_or_else(|e| panic!("keryx's config writer {} cannot be read: {e}", keryx_source.display()))
            // The TypeScript template literal escapes its backticks.
            .replace("\\`", "`");
        let template = refused("chat.model", "x", None).replacen("chat.model", "${key}", 1);
        assert!(keryx.contains(&template), "keryx no longer refuses a lone chat key with: {template}");
        // Any other key is no half of the pair.
        assert!(settings_call(&action(serde_json::json!({"type": "configSet", "key": "chat.providers", "value": "x"}))).is_ok());
    }

    /// Review r1 F-036: a `{:?}` of the token action, or of the call it becomes, never prints the bot token (a debug
    /// log, a panic message or a failing assert would otherwise write it out).
    #[test]
    fn assistant_settings_debug_never_prints_the_bot_token() {
        let set_token = action(serde_json::json!({"type": "telegramSetToken", "token": TOKEN}));
        let shown = format!("{set_token:?}");
        assert!(!shown.contains(TOKEN) && shown.contains(REDACTED), "{shown}");
        let call = settings_call(&set_token).unwrap();
        let shown = format!("{call:?}");
        assert!(!shown.contains(TOKEN), "{shown}");
        assert!(!shown.contains(&format!("{:?}", TOKEN.as_bytes())), "the stdin bytes are the token too: {shown}");
        assert!(shown.contains("set-token") && shown.contains(REDACTED), "the argv is still shown: {shown}");
        // The token is still what goes to the CLI.
        assert_eq!(call.stdin.as_deref(), Some(TOKEN.as_bytes()));
        assert_eq!(call.secret.as_deref(), Some(TOKEN));
    }

    /// Review r2 F-018 and r1 F-011: the chat pair is one `config set-chat-model` over the pair the tab read, and a
    /// rights save carries the revision it read, so keryx checks both inside its write lock.
    #[test]
    fn assistant_settings_chat_model_pair_and_conditional_rights_argv() {
        let argv = |json| settings_call(&action(json)).unwrap().args;
        assert_eq!(
            argv(serde_json::json!({"type": "configSetChatModel", "provider": "ollama", "model": "qwen", "expectedProvider": "anthropic", "expectedModel": "opus"})),
            ["assistant", "config", "set-chat-model", "ollama", "qwen", "--expected-provider=anthropic", "--expected-model=opus"]
        );
        // An empty name is "not chosen", for the pair and for the expected pair alike.
        assert_eq!(
            argv(serde_json::json!({"type": "configSetChatModel", "provider": "", "model": "", "expectedProvider": "", "expectedModel": ""})),
            ["assistant", "config", "set-chat-model", "", "", "--expected-provider=", "--expected-model="]
        );
        let rights = settings_call(&action(serde_json::json!({"type": "rightsSet", "rights": "{}", "expectedRevision": 4}))).unwrap();
        assert_eq!(rights.args, ["assistant", "rights", "set", "--expected-revision=4"]);
        assert_eq!(rights.stdin.as_deref(), Some("{}".as_bytes()));
        assert_eq!(argv(serde_json::json!({"type": "rightsSet", "rights": "{}", "expectedRevision": 0})), ["assistant", "rights", "set", "--expected-revision=0"]);

        let refused = |json| settings_call(&action(json)).unwrap_err();
        let pair = |provider: &str, model: &str, expected: &str| {
            serde_json::json!({"type": "configSetChatModel", "provider": provider, "model": model, "expectedProvider": expected, "expectedModel": ""})
        };
        assert!(refused(pair("--dir", "x", "")).contains("--"));
        assert!(refused(pair("ollama", "a\nb", "")).contains("control"));
        assert!(refused(pair("ollama", "qwen", "--x")).contains("--"));
        assert!(refused(pair("ollama", "  ", "")).contains("empty"));
        assert!(serde_json::from_value::<SettingsAction>(serde_json::json!({"type": "rightsSet", "rights": "{}", "expectedRevision": -1})).is_err());
    }

    /// Review r1 F-011 (Telegram half) and Model and timing: each Telegram write and each `config set` carries the
    /// values the tab read, so keryx checks them inside its write lock. The `=` spelling keeps an empty value ("not
    /// set") one argument.
    #[test]
    fn assistant_settings_telegram_and_config_set_carry_what_was_read() {
        let argv = |json| settings_call(&action(json)).unwrap().args;
        assert_eq!(
            argv(serde_json::json!({"type": "telegramSetChat", "chatId": -100222, "userIds": [11, 12], "expectedChatId": -100111, "expectedUserIds": [11, 12]})),
            ["assistant", "telegram", "set-chat", "-100222", "11,12", "--expected-chat=-100111", "--expected-users=11,12"]
        );
        assert_eq!(
            argv(serde_json::json!({"type": "telegramSetChat", "chatId": -100222, "userIds": [11], "expectedChatId": null, "expectedUserIds": []})),
            ["assistant", "telegram", "set-chat", "-100222", "11", "--expected-chat=", "--expected-users="]
        );
        assert_eq!(
            argv(serde_json::json!({"type": "telegramSetUsers", "userIds": [11, 13], "expectedUserIds": [11, 12]})),
            ["assistant", "telegram", "set-users", "11,13", "--expected-users=11,12"]
        );
        assert_eq!(
            argv(serde_json::json!({"type": "telegramSetTopic", "name": "Keryx desk", "expectedTopic": "Ops room"})),
            ["assistant", "telegram", "set-topic", "Keryx desk", "--expected-topic=Ops room"]
        );
        assert_eq!(argv(serde_json::json!({"type": "telegramSetTopic", "name": "Desk", "expectedTopic": ""})), ["assistant", "telegram", "set-topic", "Desk", "--expected-topic="]);
        assert_eq!(
            argv(serde_json::json!({"type": "configSet", "key": "deadlineSeconds", "value": "300", "expected": "120"})),
            ["assistant", "config", "set", "deadlineSeconds", "300", "--expected=120"]
        );

        let refused = |json| settings_call(&action(json)).unwrap_err();
        assert!(refused(serde_json::json!({"type": "telegramSetUsers", "userIds": [11], "expectedUserIds": [0]})).contains("positive"));
        assert!(refused(serde_json::json!({"type": "telegramSetChat", "chatId": -1, "userIds": [11], "expectedChatId": 0, "expectedUserIds": []})).contains("chat id"));
        assert!(refused(serde_json::json!({"type": "telegramSetTopic", "name": "Desk", "expectedTopic": "a\nb"})).contains("control"));
        assert!(refused(serde_json::json!({"type": "configSet", "key": "deadlineSeconds", "value": "300", "expected": "--dir"})).contains("--"));
        // A Telegram write always says what it read: without it the action is not one of the table's.
        assert!(serde_json::from_value::<SettingsAction>(serde_json::json!({"type": "telegramSetUsers", "userIds": [5]})).is_err());
        assert!(serde_json::from_value::<SettingsAction>(serde_json::json!({"type": "telegramSetTopic", "name": "Desk"})).is_err());
    }

    #[test]
    fn assistant_settings_redact_the_token_and_token_shapes() {
        assert_eq!(redact(&format!("bad token {TOKEN} here"), Some(TOKEN)), "bad token [redacted] here");
        assert_eq!(redact("echo 987654321:ZZyyXXwwVVuuTTssRRqqPPooNNmmLLkk", None), "echo [redacted]");
        assert_eq!(redact("chat -1001234 users 11,22 at 12:30", None), "chat -1001234 users 11,22 at 12:30");
        assert_eq!(redact("pid 12345: done", None), "pid 12345: done");
    }

    fn sh(script: &str) -> CliCall {
        CliCall { args: vec!["-c".into(), script.into()], stdin: None, secret: None, timeout: Duration::from_secs(10) }
    }

    fn env() -> HashMap<String, String> {
        [("PATH".to_string(), "/usr/bin:/bin".to_string())].into()
    }

    #[test]
    fn assistant_settings_report_exit_code_and_redacted_stderr() {
        // The child echoes its stdin (the token) to stderr and fails: the answer keeps the code, not the token.
        let mut c = sh("cat 1>&2; echo saved; exit 3");
        c.stdin = Some(TOKEN.as_bytes().to_vec());
        c.secret = Some(TOKEN.into());
        let out = run_cli(Path::new("/bin/sh"), &c, &env()).unwrap();
        assert_eq!(out.exit_code, Some(3));
        assert!(!out.ok);
        assert_eq!(out.stdout.trim(), "saved");
        assert_eq!(out.stderr, "[redacted]");
        let ok = run_cli(Path::new("/bin/sh"), &sh("echo '{\"outcome\":\"ok\"}'"), &env()).unwrap();
        assert!(ok.ok && ok.exit_code == Some(0) && ok.stdout.contains("outcome"));
    }

    /// A child that prints `size` bytes of `a` on stdout.
    fn prints(size: usize) -> CliCall {
        sh(&format!("head -c {size} /dev/zero | tr '\\0' a"))
    }

    #[test]
    fn assistant_settings_read_back_an_answer_larger_than_the_largest_rights_write() {
        // review F-178: `rights show --json` prints the document nested one level deeper, indented, with the path and
        // the floor classes, so its answer is larger than the largest document `rights set` takes.
        let size = MAX_RIGHTS * 2;
        let out = run_cli(Path::new("/bin/sh"), &prints(size), &env()).unwrap();
        assert!(out.ok);
        assert_eq!(out.stdout.len(), size);
    }

    #[test]
    fn assistant_settings_an_answer_past_the_read_limit_is_refused_as_cut() {
        let whole = run_cli(Path::new("/bin/sh"), &prints(MAX_SETTINGS_OUTPUT), &env()).unwrap();
        assert_eq!(whole.stdout.len(), MAX_SETTINGS_OUTPUT);
        let cut = run_cli(Path::new("/bin/sh"), &prints(MAX_SETTINGS_OUTPUT + 1), &env()).unwrap_err();
        assert!(cut.contains("was cut"), "{cut}");
    }

    #[test]
    fn assistant_settings_timeout_and_spawn_failure_are_errors() {
        let mut slow = sh("sleep 5");
        slow.timeout = Duration::from_millis(100);
        assert!(run_cli(Path::new("/bin/sh"), &slow, &env()).unwrap_err().contains("did not finish"));
        assert!(run_cli(Path::new("/nonexistent/keryx"), &sh("true"), &env()).unwrap_err().contains("Cannot start"));
    }
}

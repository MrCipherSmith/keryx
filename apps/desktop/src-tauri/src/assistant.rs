//! The bundled `keryx assistant` CLI for the Desktop. Always the executable bundled with the app, never
//! a project's or PATH's.
//!
//! - `assistant_status`: the read-only `status --json` reader the Assistant view polls. No input, no
//!   credentials, and its errors carry no process output.
//! - `assistant_settings` (flow 541, T10, AC12): the Settings → Assistant tab's verbs: `start`, `stop`,
//!   `config set|set-chat-model|show`, `telegram set-token|set-chat|set-users|set-topic` and `rights show|set`. Desktop builds
//!   the argv from a fixed table ([`settings_call`]); free text never becomes a flag. The bot token and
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

// ---- settings verbs ----

/// One Settings → Assistant action. The argv each one becomes is fixed in [`settings_call`].
#[derive(Deserialize, Debug, Clone, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SettingsAction {
    Start,
    Stop,
    #[serde(rename_all = "camelCase")]
    ConfigSet { key: String, value: String },
    /// `config set-chat-model`: the assistant chat's provider and model in one locked edit, written only over the pair
    /// the tab read (review r2 F-018). An empty name is "not chosen".
    #[serde(rename_all = "camelCase")]
    ConfigSetChatModel { provider: String, model: String, expected_provider: String, expected_model: String },
    /// `config show --json`: the settings as the assistant loads them (never the token, which is not in config.json).
    ConfigShow,
    /// The token goes to the CLI on stdin; it is never in argv, a log or an error.
    #[serde(rename_all = "camelCase")]
    TelegramSetToken { token: String },
    #[serde(rename_all = "camelCase")]
    TelegramSetChat { chat_id: i64, user_ids: Vec<i64> },
    #[serde(rename_all = "camelCase")]
    TelegramSetUsers { user_ids: Vec<i64> },
    #[serde(rename_all = "camelCase")]
    TelegramSetTopic { name: String },
    RightsShow,
    /// The whole rights document (JSON text), piped to `rights set`; with `expected_revision` (the revision the tab
    /// read, review r1 F-011) keryx refuses a file at another revision and writes nothing.
    #[serde(rename_all = "camelCase")]
    RightsSet {
        rights: String,
        #[serde(default)]
        expected_revision: Option<u64>,
    },
}

/// What one action runs: the argv after the executable, and what is piped to stdin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct CliCall {
    pub args: Vec<String>,
    pub stdin: Option<Vec<u8>>,
    /// Redacted from everything the CLI prints.
    pub secret: Option<String>,
    pub timeout: Duration,
}

/// The longest any one write verb may take. `start` waits up to 5 s for the process to report ready.
const SETTINGS_TIMEOUT: Duration = Duration::from_secs(30);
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

fn call(args: &[&str]) -> CliCall {
    CliCall { args: args.iter().map(|a| a.to_string()).collect(), stdin: None, secret: None, timeout: SETTINGS_TIMEOUT }
}

/// The argv (and stdin) of `action`, after Desktop's own input checks. An invalid input is refused
/// here, before any process runs.
pub(crate) fn settings_call(action: &SettingsAction) -> Result<CliCall, String> {
    Ok(match action {
        SettingsAction::Start => call(&["assistant", "start"]),
        SettingsAction::Stop => call(&["assistant", "stop"]),
        SettingsAction::ConfigSet { key, value } => {
            let mut c = call(&["assistant", "config", "set"]);
            let key = word("The setting name", key)?;
            // chat.provider and chat.model accept an empty value: "not chosen" (review r1 F-064).
            let value = if key.starts_with("chat.") && value.is_empty() { String::new() } else { word("The value", value)? };
            c.args.push(key);
            c.args.push(value);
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
        SettingsAction::TelegramSetToken { token } => {
            let token = token.trim();
            if token.is_empty() {
                return Err("The bot token is empty.".into());
            }
            if token.len() > MAX_TOKEN || token.chars().any(char::is_control) {
                return Err("The bot token is too long or contains control characters.".into());
            }
            CliCall { stdin: Some(token.as_bytes().to_vec()), secret: Some(token.to_string()), ..call(&["assistant", "telegram", "set-token"]) }
        }
        SettingsAction::TelegramSetChat { chat_id, user_ids } => {
            if *chat_id == 0 {
                return Err("The chat id must be a non-zero whole number.".into());
            }
            let mut c = call(&["assistant", "telegram", "set-chat"]);
            c.args.push(chat_id.to_string());
            c.args.push(user_list(user_ids)?);
            c
        }
        SettingsAction::TelegramSetUsers { user_ids } => {
            let mut c = call(&["assistant", "telegram", "set-users"]);
            c.args.push(user_list(user_ids)?);
            c
        }
        SettingsAction::TelegramSetTopic { name } => {
            let mut c = call(&["assistant", "telegram", "set-topic"]);
            c.args.push(word("The topic name", name)?);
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

/// Run one Settings → Assistant action on the bundled keryx, in the login environment.
#[tauri::command]
pub async fn assistant_settings(app: AppHandle, action: SettingsAction) -> Result<CliOutput, String> {
    let call = settings_call(&action)?;
    tauri::async_runtime::spawn_blocking(move || {
        let exe = std::env::current_exe().map_err(|_| "Cannot locate the bundled Keryx executable.")?;
        let program = crate::locator::bundled(exe.parent()).ok_or("The bundled Keryx executable is unavailable.")?;
        let env = app.state::<crate::bridge::AppState>().environment().clone();
        run_cli(&program, &call, &env)
    })
    .await
    .map_err(|_| "The assistant settings command failed.".to_string())?
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    const TOKEN: &str = "123456789:AAbbCCddEEffGGhhIIjjKKllMMnnOOppQQ";

    fn action(json: serde_json::Value) -> SettingsAction {
        serde_json::from_value(json).unwrap()
    }

    #[test]
    fn assistant_settings_actions_build_fixed_argv() {
        let argv = |json| settings_call(&action(json)).unwrap().args;
        assert_eq!(argv(serde_json::json!({"type": "start"})), ["assistant", "start"]);
        assert_eq!(argv(serde_json::json!({"type": "stop"})), ["assistant", "stop"]);
        assert_eq!(argv(serde_json::json!({"type": "configSet", "key": "tiers.triage", "value": "small"})), ["assistant", "config", "set", "tiers.triage", "small"]);
        assert_eq!(
            argv(serde_json::json!({"type": "telegramSetChat", "chatId": -1001234, "userIds": [11, 22]})),
            ["assistant", "telegram", "set-chat", "-1001234", "11,22"]
        );
        assert_eq!(argv(serde_json::json!({"type": "telegramSetUsers", "userIds": [5]})), ["assistant", "telegram", "set-users", "5"]);
        assert_eq!(argv(serde_json::json!({"type": "telegramSetTopic", "name": "Keryx desk"})), ["assistant", "telegram", "set-topic", "Keryx desk"]);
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
        assert_eq!(settings_call(&action(serde_json::json!({"type": "configSet", "key": "chat.model", "value": ""}))).unwrap().args, ["assistant", "config", "set", "chat.model", ""]);
        assert!(refused(serde_json::json!({"type": "configSet", "key": "chat.model", "value": "  "})).contains("empty"));
        assert!(refused(serde_json::json!({"type": "telegramSetTopic", "name": "a\nb"})).contains("control"));
        assert!(refused(serde_json::json!({"type": "telegramSetChat", "chatId": 0, "userIds": [1]})).contains("chat id"));
        assert!(refused(serde_json::json!({"type": "telegramSetUsers", "userIds": []})).contains("at least one"));
        assert!(refused(serde_json::json!({"type": "telegramSetUsers", "userIds": [3, -1]})).contains("positive"));
        assert!(refused(serde_json::json!({"type": "telegramSetToken", "token": "  "})).contains("empty"));
        assert!(refused(serde_json::json!({"type": "rightsSet", "rights": ""})).contains("empty"));
        assert!(serde_json::from_value::<SettingsAction>(serde_json::json!({"type": "revoke"})).is_err(), "only the table's verbs");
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

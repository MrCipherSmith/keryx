//! The Schedules screen's requests to `keryx schedule desktop`: one JSON request on stdin, one JSON answer on stdout.
//! The CLI owns the rules (what a schedule may ask for, the confirmation card, the timer); nothing is decided here.
use crate::{bridge::AppState, child, locator, settings};
use serde_json::Value;
use std::{ffi::OsStr, io::{Seek, SeekFrom, Write}, process::{Command, Stdio}, time::Duration};
use tauri::{AppHandle, Manager};

/// The CLI's own limits (`src/commands/schedule-desktop-contract.ts`).
const MAX_INPUT: usize = 256 * 1024;
const MAX_OUTPUT: usize = 32 * 1024 * 1024;
/// A draft may ask `gh` which account it acts as; a list reads the run history of every project.
const TIMEOUT: Duration = Duration::from_secs(90);
/// Showing or sending a prepared result fetches from GitHub, compares, and may push a branch.
const RESULT_TIMEOUT: Duration = Duration::from_secs(300);
const UNSUPPORTED: &str = "unsupported: The selected Keryx CLI has no Schedules support for Desktop.";

/// An answer is an object with a version. Anything else (a usage text, an older CLI) is not one.
fn answer(stdout: &str) -> Result<Value, String> {
    serde_json::from_str::<Value>(stdout.trim()).ok().filter(|value| value.get("version").is_some_and(Value::is_u64)).ok_or_else(|| UNSUPPORTED.into())
}

fn time_limit(request: &Value) -> Duration {
    if request["action"].as_str().is_some_and(|action| action.starts_with("result-")) { RESULT_TIMEOUT } else { TIMEOUT }
}

fn run(mut cmd: Command, payload: &[u8], limit: Duration) -> Result<Value, String> {
    // A file, not a pipe: a prompt with a check script can be larger than a pipe's buffer.
    let mut input = tempfile::tempfile().map_err(|e| format!("Could not prepare the request: {e}"))?;
    input.write_all(payload).and_then(|()| input.seek(SeekFrom::Start(0))).map_err(|e| format!("Could not prepare the request: {e}"))?;
    cmd.args(["schedule", "desktop"]).env("KERYX_DESKTOP_SCHEDULES", "1");
    let out = child::run_bounded_with_stdin(cmd, Stdio::from(input), limit, MAX_OUTPUT).map_err(|e| match e {
        child::RunError::Timeout => "Keryx did not answer in time. Refresh the list before you try again: the change may have been made.".to_string(),
        other => format!("Could not run keryx: {other:?}"),
    })?;
    if out.status.success() {
        return answer(&out.stdout);
    }
    let reason = out.stderr.trim();
    let said = reason.to_lowercase();
    if said.contains("unknown command") || said.contains("unknown schedule command") {
        return Err(UNSUPPORTED.into());
    }
    Err(if reason.is_empty() { format!("keryx exited with {}", out.status) } else { reason.to_owned() })
}

#[tauri::command]
pub async fn schedules_request(app: AppHandle, request: Value) -> Result<Value, String> {
    let payload = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
    if payload.len() > MAX_INPUT {
        return Err("The task is too large.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let env = state.environment();
        let prefs = settings::load_settings(&app);
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let keryx = locator::locate_for_app(prefs.keryx_source, prefs.custom_path.as_deref(), exe.parent(), env.get("PATH").map(OsStr::new), true)?.path;
        let mut cmd = Command::new(keryx);
        // The request names its projects by path; the home folder keeps the run out of any one of them.
        cmd.current_dir(app.path().home_dir().map_err(|e| e.to_string())?).env_clear().envs(env);
        run(cmd, &payload, time_limit(&request))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn sh(script: &str) -> Command {
        let mut cmd = Command::new("/bin/sh");
        // The two arguments `run` adds become $0 and $1.
        cmd.args(["-c", script]);
        cmd
    }

    #[test]
    fn a_request_larger_than_a_pipe_arrives_whole_and_the_answer_comes_back() {
        let payload = vec![b'x'; 200 * 1024];
        let value = run(sh(r#"printf '{"version":1,"args":"%s %s","marker":"%s","bytes":%s}' "$0" "$1" "$KERYX_DESKTOP_SCHEDULES" "$(wc -c | tr -d ' ')""#), &payload, TIMEOUT).unwrap();
        assert_eq!(value["bytes"], 200 * 1024);
        assert_eq!(value["args"], "schedule desktop");
        assert_eq!(value["marker"], "1");
    }

    #[test]
    fn a_prepared_result_gets_more_time_than_the_rest() {
        assert_eq!(time_limit(&serde_json::json!({ "action": "result-publish" })), RESULT_TIMEOUT);
        assert_eq!(time_limit(&serde_json::json!({ "action": "list" })), TIMEOUT);
    }

    #[test]
    fn an_older_cli_is_told_apart_from_a_failure() {
        assert!(run(sh("echo usage"), b"{}", TIMEOUT).unwrap_err().starts_with("unsupported:"));
        assert!(run(sh("echo 'Unknown schedule command: desktop' >&2; exit 1"), b"{}", TIMEOUT).unwrap_err().starts_with("unsupported:"));
        assert_eq!(run(sh("echo 'disk is full' >&2; exit 1"), b"{}", TIMEOUT).unwrap_err(), "disk is full");
    }
}

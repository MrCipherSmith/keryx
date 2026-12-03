//! Project operations run where the selected checkout lives. The host is taken from
//! the native calling view. Callers select a typed operation, never an SSH command.
mod flows;
mod panels;

use crate::{bridge::AppState, child, locator, projects::ProjectWindows, ssh};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::{io::{Seek, Write}, process::{Command, Stdio}, time::Duration};
use tauri::{AppHandle, Manager, Webview};

const MAX_OUTPUT: usize = 32 * 1024 * 1024;

#[derive(Clone)]
pub(crate) struct RemoteProject {
    pub host: String,
    pub path: String,
    app: AppHandle,
}

impl RemoteProject {
    pub fn for_view(app: &AppHandle, view: &Webview) -> Result<Option<Self>, String> {
        let Some(identity) = app.state::<ProjectWindows>().cwd_for(view.label()) else { return Ok(None) };
        let Some((host, path)) = split_target(&identity)? else { return Ok(None) };
        Ok(Some(Self { host: host.into(), path: path.into(), app: app.clone() }))
    }

    pub fn require_cwd(&self, cwd: &str) -> Result<(), String> {
        if cwd == self.path || cwd == format!("ssh:{}:{}", self.host, self.path) {
            Ok(())
        } else {
            Err("The requested directory does not match this SSH workspace.".into())
        }
    }

    pub fn run(&self, program: &str, args: &[String], timeout: Duration) -> Result<String, String> {
        self.run_with_input(program, args, timeout, &[])
    }

    pub fn run_with_input(&self, program: &str, args: &[String], timeout: Duration, bytes: &[u8]) -> Result<String, String> {
        self.run_with_exit_codes(program, args, timeout, bytes, &[]).map(|output| output.stdout)
    }

    fn run_with_exit_codes(&self, program: &str, args: &[String], timeout: Duration, bytes: &[u8], accepted: &[i32]) -> Result<child::Output, String> {
        let stdin = if bytes.is_empty() { Stdio::null() } else {
            // Anonymous, seekable stdin keeps large request bodies out of argv and shell history.
            let mut file = tempfile::tempfile().map_err(|e| e.to_string())?;
            file.write_all(bytes).and_then(|_| file.rewind()).map_err(|e| e.to_string())?;
            file.into()
        };
        let state = self.app.state::<AppState>();
        let env = state.environment();
        let ssh_path = locator::which("ssh", env.get("PATH").map(std::ffi::OsStr::new))
            .ok_or("OpenSSH (ssh) was not found on the desktop PATH.")?;
        let mut cmd = Command::new(ssh_path);
        cmd.env_clear().envs(env).args(ssh::command_args(&self.host, login_command(&self.path, program, args))?);
        let output = child::run_bounded_with_stdin(cmd, stdin, timeout, MAX_OUTPUT + 1).map_err(|e| match e {
            child::RunError::Timeout => format!("SSH operation on {} timed out after {} s.", self.host, timeout.as_secs()),
            child::RunError::Wait(e) | child::RunError::Spawn(e) => format!("Could not run OpenSSH: {e}"),
        })?;
        if !output.status.success() && !output.status.code().is_some_and(|code| accepted.contains(&code)) {
            let detail = if output.stderr.trim().is_empty() { output.stdout.trim() } else { output.stderr.trim() };
            let message: String = detail.chars().filter(|c| !c.is_control() || *c == '\n').take(2400).collect();
            // CLI errors use stable prefixes that existing Desktop views classify.
            if output.status.code() != Some(255) && !message.is_empty()
                && (program == "keryx" || (program == "env" && args.iter().any(|arg| arg == "keryx"))) {
                return Err(message);
            }
            return Err(format!("{program} on {} exited with {}. {message}", self.host, output.status));
        }
        if output.stdout.len() > MAX_OUTPUT { return Err("Remote response exceeds the desktop size limit.".into()) }
        Ok(output)
    }

    pub async fn panel<T: DeserializeOwned>(self, cwd: &str, command: &'static str, args: Value) -> Result<T, String> {
        self.require_cwd(cwd)?;
        let value = tauri::async_runtime::spawn_blocking(move || panels::request(&self, command, &args))
            .await.map_err(|e| e.to_string())??;
        serde_json::from_value(value).map_err(|e| e.to_string())
    }
}

pub(crate) fn split_target(identity: &str) -> Result<Option<(&str, &str)>, String> {
    let Some(target) = identity.strip_prefix("ssh:") else { return Ok(None) };
    let (host, path) = target.split_once(':').ok_or("Invalid SSH project identity.")?;
    ssh::validate_alias(host)?;
    ssh::validate_path(path)?;
    Ok(Some((host, path)))
}

// The login environment is captured entirely on the SSH host. Starting the requested
// command outside the interactive shell keeps its streams independent of shell plugins.
fn login_command(path: &str, program: &str, args: &[String]) -> String {
    let quote = ssh::shell_word;
    let mut words = vec!["exec python3 -I -c".into(), quote(include_str!("login.py")), quote(path), quote(program)];
    words.extend(args.iter().map(|arg| quote(arg)));
    words.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn target_keeps_colons_in_the_remote_path_and_rejects_invalid_aliases() {
        assert_eq!(split_target("ssh:lab:/my:project").unwrap(), Some(("lab", "/my:project")));
        assert!(split_target("/local").unwrap().is_none());
        assert!(split_target("ssh:-o:/tmp").is_err());
        assert!(split_target("ssh:lab:relative").is_err());
    }
    #[cfg(unix)]
    #[test]
    fn quoted_arguments_and_input_survive_remote_login_startup() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let login = dir.path().join("login");
        // Several prompt plugins start background daemons. A duplicated SSH stdout
        // or stderr on fd 4/5 would let the daemon keep the whole SSH request open.
        std::fs::write(&login, "#!/bin/sh\nif ( : >&4 ) 2>/dev/null || ( : >&5 ) 2>/dev/null; then exit 9; fi\necho banner; echo noise >&2; read -r ignored; cd /; exec /bin/sh -c \"$2\"").unwrap();
        std::fs::set_permissions(&login, std::fs::Permissions::from_mode(0o700)).unwrap();
        let arg = "a 'quoted' $(echo value)";
        let cwd = dir.path().canonicalize().unwrap();
        let script = login_command(cwd.to_str().unwrap(), "sh", &["-c".into(), "printf '%s\\n' \"$PWD\" \"$1\"; cat".into(), "test".into(), arg.into()]);
        let mut proc = Command::new("sh").arg("-c").arg(script).env("SHELL", login)
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        proc.stdin.take().unwrap().write_all(b"input").unwrap();
        let out = proc.wait_with_output().unwrap();
        assert!(out.status.success());
        assert!(out.stderr.is_empty());
        assert_eq!(String::from_utf8(out.stdout).unwrap(), format!("{}\n{arg}\ninput", cwd.display()));
    }
}

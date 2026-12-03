//! User-initiated public-key authentication. The native prompt writes directly to
//! OpenSSH's askpass pipe. Only the unlocked key is cached by the local ssh-agent.
use super::command_args_with_auth;
use crate::{bridge::AppState, child, locator};
use std::{fs, os::unix::fs::PermissionsExt, process::Command, time::Duration};
use tauri::Manager;

const AUTH: &[&str] = &[
    "BatchMode=no", "PreferredAuthentications=publickey", "NumberOfPasswordPrompts=1",
    // Apple's ssh can otherwise save a newly entered passphrase to the Keychain.
    "IgnoreUnknown=UseKeychain", "UseKeychain=no", "AddKeysToAgent=1h",
];

#[tauri::command]
pub async fn ssh_unlock_key(app: tauri::AppHandle, host: String) -> Result<(), String> {
    let args = command_args_with_auth(&host, "true".into(), AUTH)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let env = state.environment();
        let ssh = locator::which("ssh", env.get("PATH").map(std::ffi::OsStr::new))
            .ok_or("OpenSSH (ssh) was not found on the desktop PATH.")?;
        let mut cmd = Command::new(ssh);
        cmd.args(args).env_clear().envs(env);
        unlock(cmd, &host)
    }).await.map_err(|err| err.to_string())?
}

fn unlock(mut cmd: Command, host: &str) -> Result<(), String> {
    let dir = tempfile::Builder::new().permissions(fs::Permissions::from_mode(0o700)).tempdir().map_err(|err| err.to_string())?;
    let helper = dir.path().join("askpass");
    fs::write(&helper, include_bytes!("ssh_askpass.sh"))
        .and_then(|()| fs::set_permissions(&helper, fs::Permissions::from_mode(0o700)))
        .map_err(|err| format!("Could not prepare the SSH key prompt: {err}"))?;
    cmd.env("SSH_ASKPASS", helper).env("SSH_ASKPASS_REQUIRE", "force")
        .env("KERYX_UNLOCK_HOST", host);
    let output = child::run_bounded(cmd, Duration::from_secs(120), 8192)
        .map_err(|err| match err {
            child::RunError::Timeout => "SSH key unlock timed out.".to_owned(),
            child::RunError::Spawn(e) | child::RunError::Wait(e) => format!("Could not run OpenSSH: {e}"),
        })?;
    if dir.path().join("cancelled").exists() { return Err("SSH key unlock cancelled.".into()); }
    if output.status.success() { return Ok(()); }
    if dir.path().join("prompted").exists() {
        return Err("Could not unlock the SSH key. Check the passphrase and try again.".into());
    }
    let detail: String = output.stderr.trim().chars().filter(|c| !c.is_control()).take(1200).collect();
    Err(if detail.is_empty() { "No usable SSH key was found for this host.".into() } else { detail })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_explicit_unlock_allows_an_ssh_key_prompt() {
        let args = command_args_with_auth("dev", "true".into(), AUTH).unwrap();
        for opt in ["BatchMode=no", "PreferredAuthentications=publickey", "AddKeysToAgent=1h",
                    "StrictHostKeyChecking=yes", "ForwardAgent=no", "ControlPath=none"] {
            assert!(args.iter().any(|a| a == opt));
        }
        assert!(!args.iter().any(|a| a == "BatchMode=yes"));
        assert!(command_args_with_auth("-bad", "true".into(), AUTH).is_err());
    }

    #[test]
    fn helper_rejects_password_and_confirmation_requests_without_opening_a_dialog() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", r#"
          test "$SSH_ASKPASS_REQUIRE" = force && test "$KERYX_UNLOCK_HOST" = dev || exit 2
          if "$SSH_ASKPASS" "user@dev's password: "; then exit 3; fi
          if SSH_ASKPASS_PROMPT=confirm "$SSH_ASKPASS" "Enter passphrase for key 'fixture': "; then exit 4; fi
          test ! -e "${SSH_ASKPASS%/*}/prompted"
        "#]);
        assert!(unlock(cmd, "dev").is_ok());
    }

    #[test]
    fn cancelled_and_rejected_challenges_return_retryable_errors() {
        for (state, expected) in [("cancelled", "cancelled"), ("prompted", "Check the passphrase")] {
            let mut cmd = Command::new("/bin/sh");
            cmd.args(["-c", r#": > "${SSH_ASKPASS%/*}/$1"; exit 255"#, "fixture", state]);
            assert!(unlock(cmd, "dev").unwrap_err().contains(expected));
        }
    }
}

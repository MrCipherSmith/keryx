use crate::{bridge::AppState, child, locator, slots};
use crate::process::SSH_ACP_EXIT_PREFIX;
use serde::Serialize;
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tauri::Manager;

pub(crate) fn validate_alias(alias: &str) -> Result<(), String> {
    if alias.is_empty() || alias.len() > 255 || alias.starts_with('-')
        || !alias.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err("Enter an SSH host alias (letters, digits, dots, underscores or hyphens).".into());
    }
    Ok(())
}

pub(crate) fn validate_path(path: &str) -> Result<(), String> {
    if !path.starts_with('/') || path.len() > 4096 || path.chars().any(char::is_control) {
        return Err("Enter an absolute remote project path, such as /home/me/project.".into());
    }
    Ok(())
}

pub(crate) fn shell_word(value: &str) -> String {
    format!("'{}'", value.replace('\'', "'\\''"))
}

pub(crate) fn command_args(alias: &str, command: String) -> Result<Vec<String>, String> {
    command_args_with_auth(alias, command, &["BatchMode=yes"])
}

fn command_args_with_auth(alias: &str, command: String, auth: &[&str]) -> Result<Vec<String>, String> {
    validate_alias(alias)?;
    let mut args = vec!["-T".into()];
    for option in auth.iter().copied().chain(["StrictHostKeyChecking=yes", "ForwardAgent=no",
        "ForwardX11=no", "ClearAllForwardings=yes", "ControlPath=none", "PermitLocalCommand=no",
        "ConnectTimeout=10", "ServerAliveInterval=15", "ServerAliveCountMax=3"])
    {
        args.extend(["-o".into(), option.into()]);
    }
    args.extend(["--".into(), alias.into(), command]);
    Ok(args)
}

// The common case uses the environment supplied by sshd. Only a missing CLI
// requires an interactive login shell (for tools such as nvm initialized in .zshrc).
const START_ACP: &str = r#"cd "$1" || exit 1
if command -v keryx >/dev/null 2>&1; then exec /bin/sh -c "$3"; fi
shell=${SHELL:-/bin/sh}
if ! test -x "$shell"; then
  echo "Keryx CLI was not found on the remote SSH PATH and its login shell is unavailable." >&2
  exit 127
fi
exec "$shell" -ilc "$2" 3<&0 4>&1 5>&2 </dev/null >/dev/null 2>&1"#;

// Restore ACP's streams only after the login shell has finished its startup files.
// It may have changed directories. Pass the requested path as an argument again.
const LOGIN_ACP: &str = r#"exec 0<&3 1>&4 2>&5 3<&- 4>&- 5>&-
cd "$1" || exit 1
if ! command -v keryx >/dev/null 2>&1; then
  echo "Keryx CLI was not found on the remote SSH or login shell PATH." >&2
  exit 127
fi
exec /bin/sh -c "$2""#;

// A detached task can inherit the SSH streams. OpenSSH may keep the channel open
// after keryx exits, so send its exit status after the last ACP frame ourselves.
// Preserve stdin explicitly because a non-interactive shell redirects it for '&'.
const SUPERVISE_ACP: &str = r#"exec 3<&0
keryx acp --profile shell 0<&3 3<&- &
acp=$!
exec 3<&-
status=0
wait "$acp" || status=$?
printf '\n%s%d\n' "$1" "$status"
exit "$status""#;

/// OpenSSH passes the command to the remote user's shell, so quote each argument.
pub fn ssh_args(alias: &str, cwd: &str) -> Result<Vec<String>, String> {
    validate_path(cwd)?;
    let cwd = shell_word(cwd);
    let run = format!("exec /bin/sh -c {} keryx-acp {}", shell_word(SUPERVISE_ACP), shell_word(SSH_ACP_EXIT_PREFIX));
    let login = format!("exec /bin/sh -c {} keryx-ssh {cwd} {}", shell_word(LOGIN_ACP), shell_word(&run));
    command_args(alias, format!("exec /bin/sh -c {} keryx-ssh {cwd} {} {}", shell_word(START_ACP), shell_word(&login), shell_word(&run)))
}

// Start in the remote account's home. Read one level, including dot directories and
// directory symlinks. Never descend into children. NUL framing preserves spaces and quotes.
const LIST_FOLDERS: &str = r#"unset CDPATH
cd -P "${1:-$HOME}" || exit 1
test -r . && test -x . || { echo 'Cannot read this remote folder.' >&2; exit 1; }
printf '%s\0' "$PWD"
find . ! -name . -prune \( -type d -o -type l \) -exec sh -c '
  for entry do
    if test -d "$entry"; then printf "%s\0" "${entry#./}"; fi
  done
' sh {} +"#;

fn folder_args(host: &str, path: Option<&str>) -> Result<Vec<String>, String> {
    let mut command = format!("sh -c {} keryx-folders", shell_word(LIST_FOLDERS));
    if let Some(path) = path {
        validate_path(path)?;
        command.push(' ');
        command.push_str(&shell_word(path));
    }
    command_args(host, command)
}

#[derive(Debug, Serialize)]
pub struct SshFolders {
    path: String,
    parent: Option<String>,
    folders: Vec<String>,
}

const MAX_LIST_BYTES: usize = 512 * 1024;
const MAX_FOLDERS: usize = 4096;
const TOO_LARGE: &str = "This remote folder has too many entries to browse. Enter a more specific path.";

fn parse_listing(output: &str) -> Result<SshFolders, String> {
    if output.len() > MAX_LIST_BYTES { return Err(TOO_LARGE.into()); }
    let body = output.strip_suffix('\0').ok_or("Incomplete folder list from the SSH host.")?;
    let mut fields = body.split('\0');
    let path = fields.next().unwrap_or_default();
    validate_path(path)?;
    if path.contains('\u{fffd}') { return Err("The remote path cannot be displayed as UTF-8.".into()); }
    let mut folders = Vec::new();
    for name in fields {
        // The Desktop can only open UTF-8 paths without control characters.
        if name.chars().any(char::is_control) || name.contains('\u{fffd}') { continue; }
        if name.is_empty() || name.contains('/') || name == "." || name == ".." {
            return Err("Invalid folder name from the SSH host.".into());
        }
        if folders.len() >= MAX_FOLDERS { return Err(TOO_LARGE.into()); }
        folders.push(name.to_owned());
    }
    folders.sort_unstable();
    let parent = if path == "/" { None } else {
        let (parent, _) = path.rsplit_once('/').expect("absolute path");
        Some(if parent.is_empty() { "/".into() } else { parent.to_owned() })
    };
    Ok(SshFolders { path: path.to_owned(), parent, folders })
}

static LISTINGS: AtomicUsize = AtomicUsize::new(0);
struct ListingSlot;
impl Drop for ListingSlot {
    fn drop(&mut self) { LISTINGS.fetch_sub(1, Ordering::AcqRel); }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
enum SshFolderErrorCode { PublicKeyDenied, Other }

#[derive(Debug, Serialize)]
pub struct SshFolderError {
    code: SshFolderErrorCode,
    message: String,
}

impl From<String> for SshFolderError {
    fn from(message: String) -> Self {
        Self { code: SshFolderErrorCode::Other, message }
    }
}

fn folder_command_error(exit: Option<i32>, stderr: &str) -> SshFolderError {
    let diagnostic = stderr.trim_end().lines().last().unwrap_or_default();
    let denied_methods = diagnostic.rsplit_once(": Permission denied (")
        .and_then(|(_, methods)| methods.strip_suffix(")."));
    if exit == Some(255) && denied_methods.is_some_and(|methods| methods.split(',').any(|m| m == "publickey")) {
        return SshFolderError {
            code: SshFolderErrorCode::PublicKeyDenied,
            message: "SSH public-key authentication was denied.".into(),
        };
    }

    let detail: String = stderr.trim().chars().filter(|c| !c.is_control() || *c == '\n').take(1200).collect();
    if detail.is_empty() { "SSH could not open the remote folder.".to_owned().into() } else { detail.into() }
}

#[tauri::command]
pub async fn ssh_list_folders(app: tauri::AppHandle, host: String, path: Option<String>) -> Result<SshFolders, SshFolderError> {
    let args = folder_args(&host, path.as_deref())?;
    parse_listing(&run_folder_request(app, args).await?).map_err(Into::into)
}

#[tauri::command]
pub async fn ssh_check_folder(app: tauri::AppHandle, host: String, path: String) -> Result<(), String> {
    validate_path(&path)?;
    let args = command_args(&host, format!("exec /bin/sh -c {} keryx-check {}", shell_word("cd \"$1\""), shell_word(&path)))?;
    run_folder_request(app, args).await.map(|_| ()).map_err(|err| err.message)
}

async fn run_folder_request(app: tauri::AppHandle, args: Vec<String>) -> Result<String, SshFolderError> {
    if !slots::try_take(&LISTINGS, 4) { return Err("Too many SSH folder requests. Try again shortly.".to_owned().into()); }
    let slot = ListingSlot;
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = slot;
        let state = app.state::<AppState>();
        let env = state.environment();
        let ssh = locator::which("ssh", env.get("PATH").map(std::ffi::OsStr::new))
            .ok_or_else(|| "OpenSSH (ssh) was not found on the desktop PATH.".to_owned())?;
        let mut cmd = Command::new(ssh);
        cmd.args(args).env_clear().envs(env);
        let output = child::run_bounded_with_stderr_tail(cmd, Duration::from_secs(20), MAX_LIST_BYTES + 1)
            .map_err(|err| match err {
                child::RunError::Timeout => "SSH timed out while reaching the remote folder.".to_owned(),
                child::RunError::Spawn(e) | child::RunError::Wait(e) => format!("Could not run OpenSSH: {e}"),
            })?;
        if !output.status.success() {
            return Err(folder_command_error(output.status.code(), &output.stderr));
        }
        Ok(output.stdout)
    }).await.map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
#[path = "ssh_unlock.rs"]
pub(crate) mod unlock;

#[cfg(test)]
#[path = "ssh_tests.rs"]
mod tests;

//! The update banner's backend (decision D-15).
//!
//! The release lookup lives in one place, the keryx CLI: `app_update_check`
//! runs `<resolved keryx> app status --json` and compares the newest
//! `desktop-v*` release and keryx's `minDesktopVersion` with this app's own
//! version. `app_update_run` starts `keryx app update --dir <folder>
//! --wait-pid <this pid> --relaunch` detached, then quits the app so the CLI
//! can swap the bundle and open the new one.
//!
//! A keryx whose status reports `updateProtocol` 2 or more also gets
//! `--elevate --ready-file <file>`, and the app stays open until that file
//! appears: the download, the checksum and, when the install folder needs
//! root (`/Applications` for an account outside the admin group), the sudo
//! password dialog all happen while the app is still up, and a failure there
//! comes back to the banner instead of a silent relaunch of the old app.
//!
//! A keryx without `app status` (older than D-15) makes the check return
//! `None`, and the app shows no banner. So does a dev build that does not run
//! from a `Keryx.app` bundle: there is nothing for the CLI to replace.

use crate::bridge::AppState;
use crate::child::{self, RunError};
use crate::locator;
use crate::settings;
use crate::version;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const STATUS_TIMEOUT: Duration = Duration::from_secs(30);
const STATUS_CAP: usize = 64 * 1024;
const READY_POLL: Duration = Duration::from_millis(250);
const FAILURE_CAP: usize = 600;
const UPDATE_LOG: &str = "app-update.log";
const READY_FILE: &str = "app-update.ready";
pub const BUNDLE_NAME: &str = "Keryx.app";
/// The `updateProtocol` from which `keryx app update` takes `--elevate` and `--ready-file`.
pub const READY_PROTOCOL: u32 = 2;

/// `updateProtocol` of the keryx the last status check ran.
static UPDATE_PROTOCOL: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

/// The part of `keryx app status --json` the banner reads.
#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CliStatus {
    pub latest: Option<CliRelease>,
    pub keryx_version: String,
    pub min_desktop_version: String,
    /// Which `app update` flags this keryx takes; absent before protocol 2.
    #[serde(default)]
    pub update_protocol: u32,
}

#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CliRelease {
    pub version: String,
    pub url: Option<String>,
}

#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheck {
    /// This app's version.
    pub current: String,
    /// The newest release, when GitHub answered.
    pub latest: Option<String>,
    pub release_url: Option<String>,
    /// A newer release exists.
    pub available: bool,
    /// The keryx this app runs needs a newer app than this one.
    pub required: bool,
    pub keryx_version: String,
    pub min_desktop_version: String,
}

/// Parse the CLI's output; `None` for anything that is not a status object.
pub fn parse_status(stdout: &str) -> Option<CliStatus> {
    serde_json::from_str(stdout.trim()).ok()
}

fn older(a: &str, b: &str) -> bool {
    match (version::parse(a), version::parse(b)) {
        (Some(x), Some(y)) => version::compare(&x, &y) == Ordering::Less,
        _ => false,
    }
}

pub fn decide(current: &str, status: &CliStatus) -> UpdateCheck {
    let latest = status.latest.as_ref().map(|r| r.version.clone());
    UpdateCheck {
        current: current.to_string(),
        available: latest.as_deref().is_some_and(|l| older(current, l)),
        latest,
        release_url: status.latest.as_ref().and_then(|r| r.url.clone()),
        required: older(current, &status.min_desktop_version),
        keryx_version: status.keryx_version.clone(),
        min_desktop_version: status.min_desktop_version.clone(),
    }
}

/// The folder holding the running `Keryx.app`, from the main executable's
/// path (`<folder>/Keryx.app/Contents/MacOS/<exe>`); `None` outside a bundle.
pub fn install_dir(exe: &Path) -> Option<PathBuf> {
    let macos = exe.parent()?;
    let contents = macos.parent()?;
    let bundle = contents.parent()?;
    let is_bundle = macos.file_name()? == "MacOS"
        && contents.file_name()? == "Contents"
        && bundle.file_name()? == BUNDLE_NAME;
    is_bundle.then(|| bundle.parent().map(Path::to_path_buf)).flatten()
}

pub fn status_args(dir: &Path) -> Vec<String> {
    vec!["app".into(), "status".into(), "--json".into(), "--dir".into(), dir.display().to_string()]
}

/// `ready` only for a keryx at `READY_PROTOCOL` or later; an older one refuses the extra flags.
pub fn update_args(dir: &Path, pid: u32, ready: Option<&Path>) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "app".into(),
        "update".into(),
        "--dir".into(),
        dir.display().to_string(),
        "--wait-pid".into(),
        pid.to_string(),
        "--relaunch".into(),
    ];
    if let Some(ready) = ready {
        args.push("--elevate".to_string());
        args.push("--ready-file".to_string());
        args.push(ready.display().to_string());
    }
    args
}

/// What the banner says when `keryx app update` ended before it was ready to
/// replace the app: the last lines it wrote, else its exit status.
pub fn failure_message(log: &str, status: &str) -> String {
    let lines: Vec<&str> = log.lines().map(str::trim).filter(|line| !line.is_empty()).collect();
    let tail = lines[lines.len().saturating_sub(3)..].join(" ");
    if tail.is_empty() {
        return format!("`keryx app update` stopped ({status}) before it could replace the app.");
    }
    tail.chars().take(FAILURE_CAP).collect()
}

fn remove_stale(path: &Path) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("Could not clear {}: {e}", path.display())),
    }
}

/// Stay open while keryx downloads, verifies and (behind the password
/// dialog, when the folder needs root) gets ready; `Ok` once it signals that
/// only the swap is left, `Err` with its last words when it stops first.
fn wait_until_ready(child: &mut std::process::Child, ready: &Path, log: &Path) -> Result<(), String> {
    loop {
        if ready.exists() {
            return Ok(());
        }
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            if ready.exists() {
                return Ok(());
            }
            let text = std::fs::read_to_string(log).unwrap_or_default();
            return Err(failure_message(&text, &status.to_string()));
        }
        std::thread::sleep(READY_POLL);
    }
}

fn locate_keryx(app: &AppHandle, env: &HashMap<String, String>) -> Result<PathBuf, String> {
    let s = settings::load_settings(app);
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf));
    locator::locate(
        s.keryx_source,
        s.custom_path.as_deref(),
        exe_dir.as_deref(),
        env.get("PATH").map(std::ffi::OsString::from).as_deref(),
    )
    .map(|l| l.path)
}

fn running_install_dir() -> Option<PathBuf> {
    std::env::current_exe().ok().and_then(|exe| install_dir(&exe))
}

pub fn run_status(keryx: &Path, dir: &Path, env: &HashMap<String, String>) -> Option<CliStatus> {
    let mut cmd = Command::new(keryx);
    cmd.args(status_args(dir)).env_clear().envs(env);
    match child::run_bounded(cmd, STATUS_TIMEOUT, STATUS_CAP) {
        Ok(out) if out.status.success() => parse_status(&out.stdout),
        Ok(_) | Err(RunError::Spawn(_) | RunError::Wait(_) | RunError::Timeout) => None,
    }
}

#[tauri::command]
pub async fn app_update_check(app: AppHandle) -> Result<Option<UpdateCheck>, String> {
    #[cfg(target_os = "macos")]
    let menu_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let Some(dir) = running_install_dir() else { return Ok(None) };
        let env = app.state::<AppState>().environment().clone();
        let keryx = locate_keryx(&app, &env)?;
        let current = app.package_info().version.to_string();
        let status = run_status(&keryx, &dir, &env);
        if let Some(status) = &status {
            UPDATE_PROTOCOL.store(status.update_protocol, std::sync::atomic::Ordering::Relaxed);
        }
        Ok(status.map(|s| decide(&current, &s)))
    })
    .await
    .map_err(|e| format!("update check failed: {e}"))?;
    #[cfg(target_os = "macos")]
    crate::session_menu::set_update_available(&menu_app, matches!(&result, Ok(Some(check)) if check.available));
    result
}

#[tauri::command]
pub async fn app_update_run(app: AppHandle) -> Result<(), String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    // The banner and the status menu can both request the same relaunch.
    static UPDATING: AtomicBool = AtomicBool::new(false);
    if UPDATING.swap(true, Ordering::AcqRel) { return Ok(()); }
    let handle = app.clone();
    let launched = tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        let dir = running_install_dir().ok_or("This app does not run from a Keryx.app bundle; nothing to update.")?;
        let env = handle.state::<AppState>().environment().clone();
        let keryx = locate_keryx(&handle, &env)?;
        let log_dir = handle.path().app_log_dir().map_err(|e| e.to_string())?;
        std::fs::create_dir_all(&log_dir).map_err(|e| e.to_string())?;
        let log_path = log_dir.join(UPDATE_LOG);
        let log = std::fs::File::create(&log_path).map_err(|e| e.to_string())?;
        let log_err = log.try_clone().map_err(|e| e.to_string())?;
        let ready = (UPDATE_PROTOCOL.load(Ordering::Relaxed) >= READY_PROTOCOL).then(|| log_dir.join(READY_FILE));
        if let Some(ready) = &ready {
            remove_stale(ready)?;
        }
        let mut cmd = Command::new(&keryx);
        cmd.args(update_args(&dir, std::process::id(), ready.as_deref()))
            .env_clear()
            .envs(&env)
            .stdin(Stdio::null())
            .stdout(log)
            .stderr(log_err);
        // Its own process group: quitting the app must not take the updater with it.
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            cmd.process_group(0);
        }
        let mut child = cmd.spawn().map_err(|e| format!("Could not start `keryx app update`: {e}"))?;
        match ready {
            Some(ready) => wait_until_ready(&mut child, &ready, &log_path),
            None => Ok(()),
        }
    })
    .await
    .map_err(|e| format!("update failed: {e}"))
    .and_then(|result| result);
    if let Err(error) = launched {
        UPDATING.store(false, Ordering::Release);
        return Err(error);
    }
    app.exit(0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn status(latest: Option<&str>, min: &str) -> CliStatus {
        CliStatus {
            latest: latest.map(|v| CliRelease { version: v.into(), url: Some(format!("https://example.test/{v}")) }),
            keryx_version: "0.5.0".into(),
            min_desktop_version: min.into(),
            update_protocol: READY_PROTOCOL,
        }
    }

    #[test]
    fn parses_the_cli_status_and_ignores_extra_fields() {
        let raw = r#"{"appPath":"/Applications/Keryx.app","installedVersion":"0.1.0",
            "latest":{"version":"0.2.0","tag":"desktop-v0.2.0","url":"https://x/y","prerelease":false},
            "updateAvailable":true,"keryxVersion":"0.4.36","minDesktopVersion":"0.1.0","appTooOld":false,"error":null}"#;
        let s = parse_status(raw).unwrap();
        assert_eq!(s.latest.unwrap().version, "0.2.0");
        assert_eq!(s.min_desktop_version, "0.1.0");
        // A keryx from before --ready-file reports no protocol.
        assert_eq!(s.update_protocol, 0);
        let offline = parse_status(r#"{"latest":null,"keryxVersion":"0.4.36","minDesktopVersion":"0.1.0","updateProtocol":2}"#).unwrap();
        assert!(offline.latest.is_none());
        assert_eq!(offline.update_protocol, READY_PROTOCOL);
        assert!(parse_status("Unknown command: app").is_none());
        assert!(parse_status("").is_none());
    }

    #[test]
    fn decides_available_and_required() {
        let newer = decide("0.1.0", &status(Some("0.2.0"), "0.1.0"));
        assert!(newer.available && !newer.required);
        assert_eq!(newer.release_url.as_deref(), Some("https://example.test/0.2.0"));
        let same = decide("0.2.0", &status(Some("0.2.0"), "0.1.0"));
        assert!(!same.available && !same.required);
        let required = decide("0.1.0", &status(Some("0.3.0"), "0.2.0"));
        assert!(required.available && required.required);
        let offline = decide("0.1.0", &status(None, "0.2.0"));
        assert!(!offline.available && offline.required && offline.latest.is_none());
        // A pre-release of the same version is older than the release.
        assert!(decide("0.2.0-rc.1", &status(Some("0.2.0"), "0.1.0")).available);
    }

    #[test]
    fn install_dir_only_inside_a_keryx_bundle() {
        assert_eq!(
            install_dir(Path::new("/Applications/Keryx.app/Contents/MacOS/keryx-desktop")),
            Some(PathBuf::from("/Applications"))
        );
        assert_eq!(
            install_dir(Path::new("/Users/me/Apps/Keryx.app/Contents/MacOS/keryx-desktop")),
            Some(PathBuf::from("/Users/me/Apps"))
        );
        assert_eq!(install_dir(Path::new("/repo/apps/desktop/src-tauri/target/debug/keryx-desktop")), None);
        assert_eq!(install_dir(Path::new("/Applications/Other.app/Contents/MacOS/x")), None);
    }

    #[test]
    fn argv_is_built_as_separate_entries() {
        let dir = Path::new("/Users/me/My Apps");
        assert_eq!(status_args(dir), ["app", "status", "--json", "--dir", "/Users/me/My Apps"]);
        assert_eq!(
            update_args(dir, 42, None),
            ["app", "update", "--dir", "/Users/me/My Apps", "--wait-pid", "42", "--relaunch"]
        );
        let ready = Path::new("/Users/me/Library/Logs/dev.keryx.desktop/app-update.ready");
        assert_eq!(
            update_args(dir, 42, Some(ready)),
            [
                "app",
                "update",
                "--dir",
                "/Users/me/My Apps",
                "--wait-pid",
                "42",
                "--relaunch",
                "--elevate",
                "--ready-file",
                "/Users/me/Library/Logs/dev.keryx.desktop/app-update.ready"
            ]
        );
    }

    #[test]
    fn a_failure_reads_the_last_log_lines_or_the_exit_status() {
        let log = "No write access to /Applications; asking for your password to install Keryx 0.3.0 through sudo.\n\
                   sudo: no password was provided\n\n\
                   The install through sudo did not finish (exit 1).\n";
        assert_eq!(
            failure_message(log, "exit status: 1"),
            "No write access to /Applications; asking for your password to install Keryx 0.3.0 through sudo. \
             sudo: no password was provided The install through sudo did not finish (exit 1)."
        );
        assert_eq!(
            failure_message(" \n", "exit status: 1"),
            "`keryx app update` stopped (exit status: 1) before it could replace the app."
        );
        assert_eq!(failure_message(&"x".repeat(2000), "").chars().count(), FAILURE_CAP);
    }

    #[cfg(unix)]
    #[test]
    fn waits_for_the_ready_file_or_reports_an_early_exit() {
        let dir = tempfile::tempdir().unwrap();
        let ready = dir.path().join(READY_FILE);
        let log = dir.path().join(UPDATE_LOG);

        let mut quits = Command::new("/bin/sh").args(["-c", "echo 'Keryx.app 0.3.0 is up to date.' >&2; exit 0"]).stderr(Stdio::from(std::fs::File::create(&log).unwrap())).spawn().unwrap();
        assert_eq!(wait_until_ready(&mut quits, &ready, &log), Err("Keryx.app 0.3.0 is up to date.".to_string()));

        let mut signals = Command::new("/bin/sh").args(["-c", "sleep 0.3; : > \"$0\"; sleep 5", ready.to_str().unwrap()]).spawn().unwrap();
        assert_eq!(wait_until_ready(&mut signals, &ready, &log), Ok(()));
        let _ = signals.kill();
        let _ = signals.wait();

        std::fs::write(&ready, "").unwrap();
        remove_stale(&ready).unwrap();
        assert!(!ready.exists());
        remove_stale(&ready).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn run_status_reads_a_fake_keryx() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let fake = dir.path().join("keryx");
        std::fs::write(
            &fake,
            "#!/bin/sh\n[ \"$1 $2 $3 $4\" = \"app status --json --dir\" ] || exit 2\necho '{\"latest\":{\"version\":\"9.0.0\"},\"keryxVersion\":\"1.0.0\",\"minDesktopVersion\":\"0.1.0\"}'\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let env: HashMap<String, String> = [("PATH".to_string(), "/usr/bin:/bin".to_string())].into();
        let s = run_status(&fake, dir.path(), &env).unwrap();
        assert_eq!(s.latest.unwrap().version, "9.0.0");

        let old = dir.path().join("old-keryx");
        std::fs::write(&old, "#!/bin/sh\necho 'Unknown command: app' >&2\nexit 1\n").unwrap();
        std::fs::set_permissions(&old, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(run_status(&old, dir.path(), &env).is_none());
    }
}

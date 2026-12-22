//! User-initiated public-key authentication. The native prompt writes directly to
//! OpenSSH's askpass pipe. Only the unlocked key is cached by the local ssh-agent.
use super::command_args_with_auth;
use crate::{bridge::AppState, child, locator};
use std::{collections::HashMap, fs, os::unix::fs::{FileTypeExt, PermissionsExt}, path::{Path, PathBuf}, process::Command, time::Duration};
use tauri::Manager;

const AUTH: &[&str] = &[
    "BatchMode=no", "PreferredAuthentications=publickey", "NumberOfPasswordPrompts=1",
    // Apple's ssh can otherwise save a newly entered passphrase to the Keychain.
    "IgnoreUnknown=UseKeychain", "UseKeychain=no",
];

const MAX_CACHE_SECONDS: u32 = 3600;

// ssh -G normalizes intervals to seconds. Its output uses "false" both for the
// default and for "no": only the user's explicit Unlock action opts into caching.
fn cache_option(setting: &str) -> Result<String, String> {
    let capped = |seconds: &str| -> Result<u32, String> {
        seconds.parse::<u32>().ok().filter(|value| *value > 0)
            .map(|value| value.min(MAX_CACHE_SECONDS))
            .ok_or_else(|| "Unrecognized SSH agent lifetime for this host.".into())
    };
    let policy = match setting {
        "true" | "false" | "yes" | "no" => MAX_CACHE_SECONDS.to_string(),
        "confirm" => format!("confirm {MAX_CACHE_SECONDS}"),
        // OpenSSH cannot express both "ask" and a lifetime. In this mode
        // the consent helper adds the selected key with a bounded ssh-add.
        "ask" => "no".into(),
        value => match value.strip_prefix("confirm ") {
            Some(seconds) => format!("confirm {}", capped(seconds)?),
            None => capped(value)?.to_string(),
        },
    };
    Ok(format!("AddKeysToAgent={policy}"))
}

#[derive(Debug)]
struct UnlockOptions {
    ssh_option: String,
    consent_agent: Option<String>,
}

fn unlock_options(config: &str, env: &HashMap<String, String>) -> Result<UnlockOptions, String> {
    let field = |key: &str| config.lines().find_map(|line| line.strip_prefix(key));
    let agent = match field("identityagent ") {
        Some("none") => return Err("The SSH configuration disables the agent for this host (IdentityAgent none). Select an SSH agent for this host, then retry.".into()),
        Some(value) if value.starts_with('$') => env.get(&value[1..]).map(String::as_str),
        None | Some("SSH_AUTH_SOCK") => env.get("SSH_AUTH_SOCK").map(String::as_str),
        Some(path) => Some(path),
    };
    let agent = agent.filter(|path| fs::metadata(path).is_ok_and(|m| m.file_type().is_socket()))
        .ok_or("No local SSH agent socket is available for this host. Start or reconnect the agent, then retry.")?;
    let setting = field("addkeystoagent ").ok_or("OpenSSH did not report this host's agent policy.")?;
    Ok(UnlockOptions {
        ssh_option: cache_option(setting)?,
        consent_agent: (setting == "ask").then(|| agent.to_owned()),
    })
}

fn unlock_command(ssh: &Path, env: &HashMap<String, String>, host: &str) -> Result<(Command, Option<String>), String> {
    let args = command_args_with_auth(host, "true".into(), AUTH)?;
    let mut inspect = Command::new(ssh);
    inspect.arg("-G").args(&args).env_clear().envs(env);
    const MAX_CONFIG: usize = 256 * 1024;
    let config = child::run_bounded_group(inspect, Duration::from_secs(10), MAX_CONFIG + 1)
        .map_err(|_| "Could not read the SSH configuration for this host.")?;
    if !config.status.success() || config.stdout.len() > MAX_CONFIG {
        return Err("Could not read the complete SSH configuration for this host.".into());
    }
    let policy = unlock_options(&config.stdout, env)?;
    let mut cmd = Command::new(ssh);
    cmd.arg("-o").arg(policy.ssh_option).args(args).env_clear().envs(env);
    Ok((cmd, policy.consent_agent))
}

#[tauri::command]
pub async fn ssh_unlock_key(app: tauri::AppHandle, host: String) -> Result<(), String> {
    super::validate_alias(&host)?;
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let env = state.environment();
        let ssh = locator::which("ssh", env.get("PATH").map(std::ffi::OsStr::new))
            .ok_or("OpenSSH (ssh) was not found on the desktop PATH.")?;
        let (cmd, agent) = unlock_command(&ssh, env, &host)?;
        let resources = app.path().resource_dir();
        #[cfg(debug_assertions)]
        let resources = resources.or_else(|err| {
            std::env::current_exe().ok().and_then(|exe| dev_resources(&exe)).ok_or(err)
        });
        let resources = resources.map_err(|err| format!("Could not locate Desktop resources: {err}"))?;
        let helper = prompt_resource(&resources, agent.is_some())?;
        let timeout = Duration::from_secs(if agent.is_some() { 210 } else { 120 });
        unlock_with_prompt(cmd, &host, &helper, agent.as_deref(), timeout)
    }).await.map_err(|err| err.to_string())?
}

// Tauri recognizes Cargo dev outputs named target/. A custom CARGO_TARGET_DIR
// still has the resources and .cargo-lock next to the debug executable.
#[cfg(debug_assertions)]
fn dev_resources(exe: &Path) -> Option<PathBuf> {
    let dir = exe.parent()?;
    dir.join(".cargo-lock").is_file().then(|| dir.to_owned())
}

// OpenSSH executes this path directly. Keep executable helpers in the app bundle;
// the private directory for each request contains only outcome markers.
fn prompt_resource(resources: &Path, ask: bool) -> Result<PathBuf, String> {
    let require = |name: &str| {
        let path = resources.join("ssh").join(name);
        if fs::metadata(&path).is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0) {
            Ok(path)
        } else {
            Err(format!("Missing or non-executable SSH prompt resource: {name}."))
        }
    };
    let passphrase = require("ssh_askpass.sh")?;
    if ask { require("ssh_cache_consent.sh") } else { Ok(passphrase) }
}

fn unlock_with_prompt(mut cmd: Command, host: &str, helper: &Path, agent: Option<&str>, timeout: Duration) -> Result<(), String> {
    let dir = tempfile::Builder::new().permissions(fs::Permissions::from_mode(0o700)).tempdir().map_err(|err| err.to_string())?;
    cmd.env_remove("KERYX_SSH_ADD_KEY");
    if let Some(socket) = agent { cmd.env("KERYX_UNLOCK_AGENT", socket); }
    cmd.env("SSH_ASKPASS", helper).env("SSH_ASKPASS_REQUIRE", "force")
        .env("KERYX_UNLOCK_STATUS_DIR", dir.path()).env("KERYX_UNLOCK_HOST", host);
    let output = child::run_bounded_group(cmd, timeout, 8192)
        .map_err(|err| match err {
            child::RunError::Timeout => "SSH key unlock timed out.".to_owned(),
            child::RunError::Spawn(e) | child::RunError::Wait(e) => format!("Could not run OpenSSH: {e}"),
        })?;
    if dir.path().join("cancelled").exists() { return Err("SSH key unlock cancelled.".into()); }
    if dir.path().join("timed-out").exists() { return Err("SSH key unlock timed out.".into()); }
    if dir.path().join("declined").exists() { return Err("The SSH key was not added to the agent.".into()); }
    if dir.path().join("consent-error").exists() { return Err("Could not display the SSH key approval dialog.".into()); }
    if dir.path().join("add-failed").exists() { return Err("The SSH agent could not add this key. Check the passphrase and the agent, then retry.".into()); }
    if dir.path().join("stopped").exists() { return Err("Could not display the SSH key passphrase dialog.".into()); }
    if output.status.success() || dir.path().join("added").exists() { return Ok(()); }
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
    fn respects_agent_constraints_and_caps_the_cache_lifetime() {
        for (setting, expected) in [
            ("false", "3600"), ("true", "3600"), ("900", "900"), ("7200", "3600"),
            ("confirm", "confirm 3600"), ("confirm 300", "confirm 300"), ("confirm 7200", "confirm 3600"),
        ] {
            assert_eq!(cache_option(setting).unwrap(), format!("AddKeysToAgent={expected}"));
        }
        assert_eq!(cache_option("ask").unwrap(), "AddKeysToAgent=no");
        assert!(cache_option("unexpected").is_err());
    }

    #[test]
    fn detects_an_unavailable_agent_before_prompting_and_honors_explicit_socket() {
        let env = HashMap::new();
        let config = "addkeystoagent confirm 300";
        assert!(unlock_options(&format!("{config}\nidentityagent none"), &env).unwrap_err().contains("IdentityAgent none"));
        assert!(unlock_options(config, &env).unwrap_err().contains("No local SSH agent"));
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("agent socket");
        let _agent = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        assert_eq!(unlock_options(&format!("{config}\nidentityagent {}", socket.display()), &env).unwrap().ssh_option, "AddKeysToAgent=confirm 300");
        let env = HashMap::from([("CUSTOM_AGENT".into(), socket.display().to_string())]);
        assert_eq!(unlock_options(&format!("{config}\nidentityagent $CUSTOM_AGENT"), &env).unwrap().ssh_option, "AddKeysToAgent=confirm 300");
    }

    #[test]
    fn openssh_keeps_the_host_confirmation_and_shorter_lifetime() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("agent");
        let _agent = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        let config = dir.path().join("config");
        fs::write(&config, format!("Host fixture\n IdentityAgent {}\n AddKeysToAgent confirm 5m\n", socket.display())).unwrap();
        let env = HashMap::new();
        let inspect = |policy: &[&str]| {
            let out = Command::new("/usr/bin/ssh").args(["-G", "-F"]).arg(&config).args(policy)
                .arg("fixture").output().unwrap();
            assert!(out.status.success());
            String::from_utf8(out.stdout).unwrap()
        };
        let policy = unlock_options(&inspect(&[]), &env).unwrap();
        assert!(policy.consent_agent.is_none());
        assert!(inspect(&["-o", &policy.ssh_option]).lines().any(|line| line == "addkeystoagent confirm 300"));
        fs::write(&config, format!("Host fixture\n IdentityAgent {}\n AddKeysToAgent ask\n", socket.display())).unwrap();
        let policy = unlock_options(&inspect(&[]), &env).unwrap();
        assert_eq!(policy.consent_agent.as_deref(), socket.to_str());
        assert!(inspect(&["-o", &policy.ssh_option]).lines().any(|line| line == "addkeystoagent false"));
        fs::write(&config, "Host fixture\n IdentityAgent none\n").unwrap();
        assert!(unlock_options(&inspect(&[]), &env).unwrap_err().contains("IdentityAgent none"));
    }

    #[test]
    fn only_the_explicit_unlock_allows_an_ssh_key_prompt() {
        let args = command_args_with_auth("dev", "true".into(), AUTH).unwrap();
        for opt in ["BatchMode=no", "PreferredAuthentications=publickey",
                    "StrictHostKeyChecking=yes", "ForwardAgent=no", "ControlPath=none"] {
            assert!(args.iter().any(|a| a == opt));
        }
        assert!(!args.iter().any(|a| a == "BatchMode=yes"));
        assert!(command_args_with_auth("-bad", "true".into(), AUTH).is_err());
    }

    fn built_resources() -> &'static Path {
        // tauri-build copies resources next to the build directory. Cargo
        // versions differ in how deeply they nest OUT_DIR inside it.
        Path::new(env!("OUT_DIR")).ancestors()
            .find(|path| path.file_name() == Some(std::ffi::OsStr::new("build")))
            .and_then(Path::parent)
            .expect("Cargo build directory containing OUT_DIR")
    }

    #[test]
    fn both_built_prompt_resources_are_executable_and_match_the_bundle_inputs() {
        #[cfg(debug_assertions)]
        assert_eq!(dev_resources(&built_resources().join("keryx-desktop")).as_deref(), Some(built_resources()));
        for (ask, source) in [(false, include_str!("ssh_askpass.sh")), (true, include_str!("ssh_cache_consent.sh"))] {
            let path = prompt_resource(built_resources(), ask).unwrap();
            assert_eq!(fs::read_to_string(path).unwrap(), source);
        }
    }

    #[test]
    fn helper_rejects_password_and_confirmation_requests_without_opening_a_dialog() {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", r#"
          test "$SSH_ASKPASS_REQUIRE" = force && test "$KERYX_UNLOCK_HOST" = dev || exit 2
          if "$SSH_ASKPASS" "user@dev's password: "; then exit 3; fi
          if SSH_ASKPASS_PROMPT=confirm "$SSH_ASKPASS" "Enter passphrase for key 'fixture': "; then exit 4; fi
          test ! -e "$KERYX_UNLOCK_STATUS_DIR/prompted"
        "#]);
        assert!(unlock_with_prompt(cmd, "dev", &prompt_resource(built_resources(), false).unwrap(), None, Duration::from_secs(45)).is_ok());
    }

    // Exercise the real helper and osascript, replacing only the UI handler.
    // Production uses the bundle resources and launches /usr/bin/osascript.
    fn dialog_fixture(body: &str) -> String {
        let (script, _) = include_str!("ssh_askpass.sh").split_once("\non requestPassphrase(").unwrap();
        format!("{script}\non requestPassphrase(promptText, hostAlias)\n{body}\nend requestPassphrase\nAPPLESCRIPT\n")
    }

    fn challenge(check_answer: &str) -> Command {
        let mut cmd = Command::new("/bin/sh");
        cmd.args(["-c", &format!(r#"
            answer=$(/bin/sh "$SSH_ASKPASS" "Enter passphrase for key 'fixture': ") || exit 255
            {check_answer}
        "#)]);
        cmd
    }

    #[test]
    fn askpass_returns_the_hidden_answer_to_ssh() {
        let script = dialog_fixture(r#"
            if hostAlias is not "dev" or promptText is not "Enter passphrase for key 'fixture': " then error number 7
            return {gave up:false, text returned:"test answer $()! with spaces"}
        "#);
        let cmd = challenge(r#"test "$answer" = 'test answer $()! with spaces'"#);
        let fixture = tempfile::tempdir().unwrap();
        let helper = fixture.path().join("askpass");
        fs::write(&helper, script).unwrap();
        assert_eq!(unlock_with_prompt(cmd, "dev", &helper, None, Duration::from_secs(45)), Ok(()));
    }

    #[test]
    fn separates_cancel_timeout_dialog_failure_and_rejected_answer() {
        let fixture = tempfile::tempdir().unwrap();
        let helper = fixture.path().join("askpass");
        for (reply, expected) in [
            ("error number -128", "SSH key unlock cancelled."),
            ("return {gave up:true}", "SSH key unlock timed out."),
            ("error number 7", "Could not display the SSH key passphrase dialog."),
            (r#"return {gave up:false, text returned:"wrong"}"#,
             "Could not unlock the SSH key. Check the passphrase and try again."),
        ] {
            fs::write(&helper, dialog_fixture(reply)).unwrap();
            let error = unlock_with_prompt(challenge("exit 255"), "dev", &helper, None, Duration::from_secs(45));
            assert_eq!(error.unwrap_err(), expected);
        }
    }

    #[test]
    fn only_explicit_per_key_consent_adds_the_identity_to_the_selected_agent() {
        use std::{process::{Child, Stdio}, thread, time::Instant};
        struct Agent(Child);
        impl Drop for Agent {
            fn drop(&mut self) { let _ = self.0.kill(); let _ = self.0.wait(); }
        }
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("agent");
        let key = dir.path().canonicalize().unwrap().join("test 'key");
        assert!(Command::new("/usr/bin/ssh-keygen").args(["-q", "-t", "ed25519", "-N", "test passphrase", "-f"])
            .arg(&key).status().unwrap().success());
        let _agent = Agent(Command::new("/usr/bin/ssh-agent").args(["-D", "-a"]).arg(&socket)
            .stdout(Stdio::null()).stderr(Stdio::null()).spawn().unwrap());
        let start = Instant::now();
        while !socket.exists() && start.elapsed() < Duration::from_secs(5) { thread::sleep(Duration::from_millis(10)); }
        assert!(socket.exists());

        let consent_script = include_str!("ssh_cache_consent.sh");
        let (top, rest) = consent_script.split_once("\non requestApproval(").unwrap();
        let (_, bottom) = rest.split_once("\nend requestApproval").unwrap();
        let masked = dialog_fixture(r#"return {gave up:false, text returned:"test passphrase"}"#);
        let phrase_file = dir.path().join("test-phrase-helper");
        fs::write(&phrase_file, masked).unwrap();
        // ssh-add execs its helper directly with the prompt as its sole argument.
        // Use the system shell as the test launcher so macOS does not have to
        // assess a freshly written executable. The files it reads are fixtures.
        let prompt = format!("Enter passphrase for {}: ", key.display());
        let prompt_file = dir.path().join(prompt);
        fs::create_dir_all(prompt_file.parent().unwrap()).unwrap();
        fs::write(prompt_file, r#"exec /bin/sh "$TEST_PHRASE_HELPER" "$0""#).unwrap();
        let consent_file = dir.path().join("test-consent-helper");
        let ask = |body: &str| {
            let consent = format!("{top}\non requestApproval(hostAlias, keyPath)\nif hostAlias is not \"dev\" or keyPath does not end with \"test 'key\" then error number 7\n{body}\nend requestApproval{bottom}");
            fs::write(&consent_file, consent.replace(r#"SSH_ASKPASS="${0%/*}/ssh_askpass.sh""#, "SSH_ASKPASS=/bin/sh")).unwrap();
            let mut probe = Command::new("/bin/sh");
            probe.current_dir(dir.path()).env("TEST_PHRASE_HELPER", &phrase_file).env("TEST_KEY", key.file_name().unwrap()).env("SSH_AUTH_SOCK", dir.path().join("other-socket"))
                .args(["-c", r#"
                    /bin/sh "$SSH_ASKPASS" "Enter passphrase for key '$TEST_KEY': "
                    exit 255
                "#]);
            unlock_with_prompt(probe, "dev", &consent_file, socket.to_str(), Duration::from_secs(45))
        };
        let list = || Command::new("/usr/bin/ssh-add").env("SSH_AUTH_SOCK", &socket).arg("-L").output().unwrap();
        for (answer, message) in [
            (r#"return {gave up:false, button returned:"Don’t Add"}"#, "was not added"),
            ("error number -128", "cancelled"),
            ("return {gave up:true}", "timed out"),
            ("error number 7", "approval dialog"),
        ] {
            assert!(ask(answer).unwrap_err().contains(message));
            assert!(!list().status.success());
        }
        ask(r#"return {gave up:false, button returned:"Add Key"}"#).unwrap();
        let public_key = fs::read_to_string(dir.path().join("test 'key.pub")).unwrap();
        assert_eq!(String::from_utf8(list().stdout).unwrap(), public_key);
    }

    #[test]
    fn request_deadline_removes_the_askpass_process_for_a_later_key() {
        let fixture = tempfile::tempdir().unwrap();
        let dialog = fixture.path().join("dialog");
        let pid_file = fixture.path().join("pid");
        fs::write(&dialog, r#"#!/bin/sh
            case "$3" in *first*) echo "first answer"; exit 0;; esac
            echo "$$" > "$DIALOG_PID_FILE"
            exec /bin/sleep 30
        "#).unwrap();
        let stand_in = format!("/bin/sh {}", super::super::shell_word(dialog.to_str().unwrap()));
        let script = include_str!("ssh_askpass.sh").replace("/usr/bin/osascript", &stand_in);
        let mut cmd = Command::new("/bin/sh");
        cmd.env("DIALOG_PID_FILE", &pid_file).args(["-c", r#"
            /bin/sh "$SSH_ASKPASS" "Enter passphrase for key 'first': " >/dev/null || exit 1
            /bin/sh "$SSH_ASKPASS" "Enter passphrase for key 'second': " >/dev/null
        "#]);
        let helper = fixture.path().join("askpass");
        fs::write(&helper, script).unwrap();
        let error = unlock_with_prompt(cmd, "dev", &helper, None, Duration::from_secs(1)).unwrap_err();
        assert_eq!(error, "SSH key unlock timed out.");
        let pid = fs::read_to_string(pid_file).unwrap().trim().parse::<libc::pid_t>().unwrap();
        for _ in 0..100 {
            if unsafe { libc::kill(pid, 0) } < 0 {
                assert_eq!(std::io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
                return;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        panic!("the askpass dialog survived the request timeout");
    }
}

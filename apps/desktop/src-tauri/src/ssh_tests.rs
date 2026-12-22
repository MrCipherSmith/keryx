use super::ssh_args;

#[cfg(unix)]
#[test]
fn ssh_reports_acp_exit_even_while_a_descendant_keeps_the_channel_open() {
    use crate::process::{AcpProcess, ProcessEvent, SpawnConfig};
    use std::{collections::HashMap, fs, os::unix::fs::PermissionsExt, sync::mpsc, time::Duration};

    let project = tempfile::tempdir().unwrap();
    let cli = project.path().join("keryx");
    fs::write(&cli, "#!/bin/sh\nIFS= read -r frame || exit 4\nsleep 30 &\nprintf '%s\\n' \"$frame\"\nexit 42\n").unwrap();
    fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
    let args = ssh_args("dev", project.path().to_str().unwrap()).unwrap();
    let (send, receive) = mpsc::channel();
    let process = AcpProcess::spawn(
        SpawnConfig {
            program: "/bin/sh".into(),
            // The relay waits for EOF just as SSH does when a remote descendant still owns stdout.
            args: vec!["-c".into(), "/bin/sh -c \"$1\" | cat".into(), "ssh-fixture".into(), args.last().unwrap().clone()],
            cwd: project.path().into(),
            env: HashMap::from([("PATH".into(), format!("{}:/usr/bin:/bin", project.path().display()))]),
            log_path: None,
            ssh_supervised: true,
        },
        move |_, event| { let _ = send.send(event); },
    ).unwrap();
    process.send_line(r#"{"jsonrpc":"2.0","id":1,"result":null}"#).unwrap();
    let last_reply = receive.recv_timeout(Duration::from_secs(3));
    let exit = receive.recv_timeout(Duration::from_secs(3));
    process.kill_with_grace(Duration::ZERO);
    assert!(matches!(last_reply, Ok(ProcessEvent::Line(line)) if line.contains("\"result\":null")));
    assert!(matches!(exit, Ok(ProcessEvent::Exit { code: Some(42), .. })), "{exit:?}");
    assert!(receive.try_recv().is_err(), "only one exit should be sent");
}

#[test]
fn ssh_uses_noninteractive_stdio_with_verified_host_keys() {
    let args = ssh_args("dev-box", "/srv/project").unwrap();
    for required in ["-T", "BatchMode=yes", "StrictHostKeyChecking=yes", "ForwardAgent=no", "ClearAllForwardings=yes"] {
        assert!(args.iter().any(|arg| arg == required), "missing {required}");
    }
    assert_eq!(&args[args.len() - 3..args.len() - 1], ["--", "dev-box"]);
}

#[test]
fn rejects_non_aliases_and_invalid_paths() {
    for alias in ["", "-dev", "user@host", "host name", "ssh://dev"] {
        assert!(ssh_args(alias, "/srv/project").unwrap_err().contains("alias"));
    }
    for path in ["", "relative", "~/project", "/bad\npath", "/bad\0path"] {
        assert!(ssh_args("dev", path).unwrap_err().contains("path"));
    }
}

#[cfg(unix)]
#[test]
fn lists_home_children_and_an_explicit_path_with_spaces_through_the_remote_shell() {
    use super::{folder_args, parse_listing};
    use std::{fs, os::unix::fs::symlink, process::Command};
    let home = tempfile::tempdir().unwrap();
    let root = home.path().canonicalize().unwrap();
    let child = root.join("it's a $project");
    fs::create_dir(&child).unwrap();
    fs::create_dir(child.join("nested")).unwrap();
    fs::create_dir(root.join(".hidden")).unwrap();
    fs::write(root.join("ordinary file"), "data").unwrap();
    symlink(&child, root.join("project link")).unwrap();
    let list = |path: Option<&str>| {
        let args = folder_args("configured-host", path).unwrap();
        assert!(args.iter().any(|arg| arg == "StrictHostKeyChecking=yes"));
        Command::new("sh").env("HOME", &root).args(["-c", args.last().unwrap()]).output().unwrap()
    };
    let home_output = list(None);
    assert!(home_output.status.success());
    let home_listing = parse_listing(std::str::from_utf8(&home_output.stdout).unwrap()).unwrap();
    assert_eq!(home_listing.path, root.to_str().unwrap());
    assert_eq!(home_listing.folders, [".hidden", "it's a $project", "project link"]);
    let nested = list(child.to_str());
    assert!(nested.status.success());
    let nested_listing = parse_listing(std::str::from_utf8(&nested.stdout).unwrap()).unwrap();
    assert_eq!(nested_listing.parent.as_deref(), root.to_str());
    assert_eq!(nested_listing.folders, ["nested"]);
    assert!(!list(root.join("missing").to_str()).status.success());
    assert!(folder_args("host", Some("relative/path")).is_err());
    assert!(folder_args("-bad-option", None).is_err());
}

#[test]
fn bounded_folder_listing_requires_complete_records_and_has_no_parent_at_root() {
    use super::{parse_listing, MAX_FOLDERS, MAX_LIST_BYTES};
    let listing = parse_listing("/\0etc\0var\0").unwrap();
    assert_eq!(listing.path, "/");
    assert!(listing.parent.is_none());
    assert_eq!(parse_listing("/etc\0").unwrap().parent.as_deref(), Some("/"));
    assert!(parse_listing("/etc\0unfinished").is_err());
    assert!(parse_listing("/etc\0../other\0").is_err());
    assert!(parse_listing(&"x".repeat(MAX_LIST_BYTES + 1)).is_err());
    assert!(parse_listing(&format!("/\0{}", "a\0".repeat(MAX_FOLDERS + 1))).is_err());
}

#[cfg(unix)]
#[test]
fn ssh_starts_the_remote_cli_with_clean_protocol_streams_and_its_project_directory() {
    use std::{fs, io::Write, os::unix::fs::PermissionsExt, path::Path, process::{Command, Stdio}};

    fn executable(path: &Path, text: &str) {
        fs::write(path, text).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().canonicalize().unwrap();
    let project = home.join("it's a $project");
    let bin = home.join("login bin");
    fs::create_dir(&project).unwrap();
    fs::create_dir(&bin).unwrap();
    executable(&bin.join("keryx"), r#"#!/bin/sh
IFS= read -r frame || exit 4
printf '%s\n' "$PWD" "$*" "$frame" "${LOGIN_MARK:-normal}"
"#);
    // A login shell that changes directory, emits private diagnostics on both streams
    // and attempts to read a line, just as user startup files can.
    let shell = home.join("login shell");
    executable(&shell, r#"#!/bin/sh
test "$1" = "-ilc" || exit 5
echo private-startup-output
echo private-startup-diagnostic >&2
IFS= read -r ignored
cd / || exit 1
export PATH="$HOME/login bin:$PATH" LOGIN_MARK=login
exec /bin/sh -c "$2"
"#);
    let run = |path: &str| {
        let args = ssh_args("dev", project.to_str().unwrap()).unwrap();
        let mut child = Command::new("/bin/sh").env_clear().env("PATH", path).env("HOME", &home)
            .env("SHELL", &shell).args(["-c", args.last().unwrap()])
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        child.stdin.take().unwrap().write_all(b"request-frame\n").unwrap();
        child.wait_with_output().unwrap()
    };
    for (path, mode) in [(bin.to_str().unwrap(), "normal"), ("/usr/bin:/bin", "login")] {
        let out = run(path);
        assert!(out.status.success(), "{:?}", out.status);
        assert!(out.stderr.is_empty());
        assert_eq!(String::from_utf8(out.stdout).unwrap(), format!("{}\nacp --profile shell\nrequest-frame\n{mode}\n\n{}0\n", project.display(), super::SSH_ACP_EXIT_PREFIX));
    }
    fs::remove_file(bin.join("keryx")).unwrap();
    let missing = run("/usr/bin:/bin");
    assert_eq!(missing.status.code(), Some(127));
    assert!(missing.stdout.is_empty());
    assert_eq!(String::from_utf8(missing.stderr).unwrap(), "Keryx CLI was not found on the remote SSH or login shell PATH.\n");
}

#[cfg(unix)]
#[test]
fn folder_authentication_failure_survives_a_banner_larger_than_the_capture_limit() {
    use std::{process::Command, time::Duration};
    use super::{folder_command_error, SshFolderErrorCode, MAX_LIST_BYTES};
    let mut cmd = Command::new("/bin/sh");
    cmd.args(["-c", "head -c 600000 /dev/zero | tr '\\000' B >&2; printf '\\nme@fixture: Permission denied (publickey,password).\\n' >&2; exit 255"]);
    let out = crate::child::run_bounded_with_stderr_tail(cmd, Duration::from_secs(10), MAX_LIST_BYTES + 1).unwrap();
    assert_eq!(out.stderr.len(), MAX_LIST_BYTES + 1);
    let error = folder_command_error(out.status.code(), &out.stderr);
    assert!(matches!(error.code, SshFolderErrorCode::PublicKeyDenied));
    assert!(error.message.len() <= 1200);
    assert_eq!(serde_json::to_value(error).unwrap()["code"], "publicKeyDenied");
}

#[test]
fn folder_errors_require_an_ssh_exit_and_a_final_publickey_denial() {
    use super::{folder_command_error, SshFolderErrorCode};
    let denied = "fixture: Permission denied (publickey).";
    for (status, stderr) in [
        (Some(1), denied),
        (Some(255), "fixture: Permission denied (password,keyboard-interactive)."),
        (Some(255), "fixture: Permission denied (publickey).\nHost key verification failed."),
    ] {
        let error = folder_command_error(status, stderr);
        assert!(matches!(error.code, SshFolderErrorCode::Other));
        assert_eq!(error.message, stderr);
    }
}

use super::ssh_args;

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
        assert_eq!(String::from_utf8(out.stdout).unwrap(), format!("{}\nacp --profile shell\nrequest-frame\n{mode}\n", project.display()));
    }
    fs::remove_file(bin.join("keryx")).unwrap();
    let missing = run("/usr/bin:/bin");
    assert_eq!(missing.status.code(), Some(127));
    assert!(missing.stdout.is_empty());
    assert_eq!(String::from_utf8(missing.stderr).unwrap(), "Keryx CLI was not found on the remote SSH or login shell PATH.\n");
}

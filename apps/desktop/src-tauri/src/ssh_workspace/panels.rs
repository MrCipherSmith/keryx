use super::RemoteProject;
use crate::{files, fs::MAX_FILE_BYTES, gitinfo};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::time::Duration;

const FILES_JS: &str = include_str!("files.cjs");
const TIMEOUT: Duration = Duration::from_secs(18);
const DIFF_LIMIT: usize = 1024 * 1024;

fn git(target: &RemoteProject, args: &[&str]) -> Result<String, String> {
    let args = std::iter::once("--no-optional-locks").chain(args.iter().copied()).map(str::to_owned).collect::<Vec<_>>();
    target.run("git", &args, TIMEOUT)
}

fn changes(target: &RemoteProject) -> Result<gitinfo::GitChanges, String> {
    let text = git(target, &["status", "--porcelain=v2", "-z", "--untracked-files=all", "--", "."])?;
    Ok(gitinfo::parse_changes(&text))
}

fn remote_diff(target: &RemoteProject, path: &str) -> Result<Value, String> {
    if !gitinfo::lexically_safe(path) { return Err("Expected a repository-relative path".into()); }
    let file = changes(target)?.files.into_iter().find(|f| f.path == path || f.orig_path.as_deref() == Some(path))
        .ok_or("The file is no longer among the changed files")?;
    let text = if file.status == "?" {
        // A working-tree difference exits 1; genuine git errors still fail the command.
        let script = r#"top=$(git rev-parse --show-toplevel) && cd "$top" || exit 2
git --no-optional-locks diff --no-index --no-color --no-ext-diff --no-textconv -- /dev/null "$1"
rc=$?; test "$rc" -le 1 || exit "$rc""#;
        target.run("sh", &["-c".into(), script.into(), "diff".into(), file.path.clone()], TIMEOUT)?
    } else {
        let spec = format!(":(top,literal){}", file.path);
        let old = file.orig_path.as_ref().map(|p| format!(":(top,literal){p}"));
        let mut argv = vec!["diff", "HEAD", "-M", "--no-color", "--no-ext-diff", "--no-textconv", "--", &spec];
        argv.extend(old.iter().map(String::as_str));
        if git(target, &["rev-parse", "--verify", "HEAD"]).is_err() { argv[1] = "--cached"; }
        git(target, &argv)?
    };
    let large = text.len() > DIFF_LIMIT;
    let binary = !large && gitinfo::is_binary(&text);
    Ok(json!({"path":file.path,"status":file.status,"binary":binary,"tooLarge":large,"text":(!large && !binary).then_some(text)}))
}

fn file_command(target: &RemoteProject, op: &str, path: &str, limit: u64) -> Result<String,String> {
    target.run("node", &["-e".into(), FILES_JS.into(), "--".into(), op.into(), path.into(), limit.to_string()], TIMEOUT)
}

pub(super) fn request(target: &RemoteProject, command: &str, args: &Value) -> Result<Value,String> {
    let path = || args["path"].as_str().filter(|v| !v.is_empty() && !v.contains('\0')).ok_or("Missing file path");
    match command {
        "git_repository" => Ok(json!(git(target, &["config", "--local", "--get", "remote.origin.url"]).ok().as_deref().and_then(gitinfo::github_repository_from_origin))),
        "git_info" => {
            let raw = git(target, &["status", "--porcelain=v2", "--branch"])?;
            let mut info = gitinfo::parse_status(&raw);
            // Compare absolute paths reported by Git on the host, never resolve them on the Desktop.
            if let Ok(rev) = git(target, &["rev-parse","--path-format=absolute","--git-dir","--git-common-dir","--show-toplevel"]) {
                let mut lines = rev.lines();
                if let (Some(dir),Some(common),Some(top)) = (lines.next(),lines.next(),lines.next()) {
                    if dir != common { info.worktree = top.rsplit('/').next().map(str::to_owned); }
                }
            }
            Ok(json!(info))
        }
        "git_changes" => Ok(json!(changes(target)?)),
        "git_file_diff" => remote_diff(target, path()?),
        "project_files" => {
            let raw = file_command(target, "files", "", files::MAX_PATHS as u64)?;
            let mut listing: files::ProjectFiles = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
            listing.files = files::filter_paths(&listing.files, args["query"].as_str());
            Ok(json!(listing))
        }
        "project_file_read" => {
            let path = path()?;
            let data = file_command(target, "read", path, MAX_FILE_BYTES)?;
            let bytes = STANDARD.decode(data.trim()).map_err(|_| "Invalid file data from the SSH host")?;
            if bytes.len() as u64 > MAX_FILE_BYTES { return Err("File is too large to open".into()); }
            let binary = bytes.iter().take(files::BINARY_PROBE).any(|&b| b == 0);
            Ok(json!({"path":path,"text":(!binary).then(|| String::from_utf8_lossy(&bytes)),"binary":binary,"size":bytes.len()}))
        }
        // Change review (`gitcompare`): served by `git` (and `gh` for the PR base) on the host.
        // Lane A6 fills these; args: `base` (BaseRef JSON), `path`, `rev`, `prNumber`.
        "git_compare_bases" => Err("not implemented: git_compare_bases".into()),
        "git_compare_changes" => Err("not implemented: git_compare_changes".into()),
        "git_compare_file_diff" => Err("not implemented: git_compare_file_diff".into()),
        "git_blame" => Err("not implemented: git_blame".into()),
        "git_fetch_pr_head" => Err("not implemented: git_fetch_pr_head".into()),
        _ => Err(format!("Unknown SSH panel request {command}")),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::symlink, process::Command};

    #[test]
    fn remote_reader_is_confined_and_preserves_binary_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::write(outside.path().join("private"), "outside").unwrap();
        fs::write(root.join("my file '!.bin"), [0, 0xff, 0x10]).unwrap();
        symlink(outside.path(), root.join("elsewhere")).unwrap();
        let run = |op: &str, path: &str, limit: &str| Command::new("node").current_dir(root)
            .args(["-e", FILES_JS, "--", op, path, limit]).output().unwrap();
        let listing = run("files", "", "20000");
        assert!(listing.status.success());
        let result: files::ProjectFiles = serde_json::from_slice(&listing.stdout).unwrap();
        assert_eq!(result.files, ["my file '!.bin"]);
        let read = run("read", "my file '!.bin", "3");
        assert!(read.status.success());
        assert_eq!(STANDARD.decode(read.stdout).unwrap(), [0, 0xff, 0x10]);
        assert!(!run("read", "my file '!.bin", "2").status.success());
        assert!(!run("read", "elsewhere/private", "128").status.success());
        assert!(!run("read", "..", "128").status.success());
    }
}

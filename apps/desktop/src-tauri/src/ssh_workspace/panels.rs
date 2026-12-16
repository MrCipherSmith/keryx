use super::RemoteProject;
use crate::gitcompare::{bases, blame, diff, fetch, BaseRef, CompareChanges, CompareFile, WORKTREE};
use crate::{files, fs::MAX_FILE_BYTES, gitinfo};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, MutexGuard, OnceLock};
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

// ---- Change review (`gitcompare`) on the SSH host ------------------------------------------------
// The pure cores (`bases::compare_bases`, the diff and blame parsers, the fetch argv) are shared with
// the local commands; only the runner differs: every git and `gh` call goes through `RemoteProject`.

/// What one program run on the host answered. A non-zero exit of the program is data (`success:
/// false`); only a failure to reach or run the host is an `Err`.
struct HostOut {
    success: bool,
    code: Option<i32>,
    stdout: String,
    stderr: String,
}

/// One program run on the host: `(program, args, timeout, stdin)`.
type HostRun<'a> = &'a dyn Fn(&str, &[String], Duration, &[u8]) -> Result<HostOut, String>;

const GH_MISSING: &str = "gh is not installed on the SSH host";
/// Lines of untracked files, counted by git itself: stdin lists the paths, one per line.
const UNTRACKED_SCRIPT: &str = r#"cd "$1" || exit 2
while IFS= read -r f; do
  git --no-optional-locks diff --no-index --numstat -z --no-color --no-ext-diff -- /dev/null "$f"
done
exit 0"#;
/// The lines of a working file git does not track at `HEAD`, refused when it leaves the repository.
const LINE_COUNT_SCRIPT: &str = r#"top=$(cd "$1" && pwd -P) || exit 2
cd "$top" || exit 2
test -f "$2" && ! test -L "$2" || exit 3
dir=$(cd "$(dirname -- "$2")" && pwd -P) || exit 3
case "$dir" in "$top"|"$top"/*) ;; *) exit 3;; esac
awk 'END{print NR}' < "$2""#;

/// The runner of an SSH project: any exit code below 255 is an answer (255 is ssh itself failing),
/// except what `guarded` refuses.
fn host_runner(target: &RemoteProject) -> impl Fn(&str, &[String], Duration, &[u8]) -> Result<HostOut, String> + '_ {
    move |program, args, timeout, input| {
        let accepted: Vec<i32> = (1..255).collect();
        target.run_with_exit_codes(program, args, timeout, input, &accepted).map(|out| HostOut {
            success: out.status.success(),
            code: out.status.code(),
            stdout: out.stdout,
            stderr: out.stderr,
        })
    }
}

/// A failure of the host itself posing as a program's answer: the login wrapper could not set up
/// or start the program (`login.py`), or the shell found no such program (126, 127). A missing `gh`
/// stays an answer, for the PR base to report as unavailable.
fn host_failure(program: &str, out: &HostOut) -> Option<String> {
    let wrapper = out.stderr.lines().any(|l| l.starts_with("Could not load the remote login environment") || l.starts_with("Could not start "));
    if !(wrapper || matches!(out.code, Some(126 | 127))) || (program == "gh" && gh_not_found(&out.stderr)) {
        return None;
    }
    let why = out.stderr.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("no details");
    Some(format!("{program} could not run on the SSH host: {why}"))
}

/// Turns what only the host can have caused into an `Err`, so it is never read as git's answer.
fn guarded(run: HostRun<'_>) -> impl Fn(&str, &[String], Duration, &[u8]) -> Result<HostOut, String> + '_ {
    move |program, args, timeout, input| {
        let out = run(program, args, timeout, input)?;
        host_failure(program, &out).map_or(Ok(out), Err)
    }
}

/// `Ok(Some(stdout))` on exit 0, `Ok(None)` on a non-zero exit: the shape `compare_bases` reads.
fn git_read(run: HostRun, args: &[&str]) -> bases::GitRead {
    let out = git_run(run, &[], args)?;
    Ok(out.success.then_some(out.stdout))
}

fn git_run(run: HostRun, leading: &[&str], args: &[&str]) -> Result<HostOut, String> {
    let argv: Vec<String> = std::iter::once("--no-optional-locks").chain(leading.iter().copied()).chain(args.iter().copied()).map(str::to_owned).collect();
    run("git", &argv, TIMEOUT, &[])
}

/// A git call in the repository's top level, so listed paths mean the same in every command.
fn git_in(run: HostRun, top: &str, args: &[&str]) -> Result<HostOut, String> {
    git_run(run, &["-C", top], args)
}

fn toplevel(run: HostRun) -> Result<String, String> {
    let top = git_read(run, &["rev-parse", "--show-toplevel"])?.map(|t| t.trim_end_matches(['\n', '\r']).to_owned()).filter(|t| !t.is_empty());
    top.ok_or_else(|| "not a git repository".to_owned())
}

fn gh_pr_lookup(run: HostRun) -> bases::PrLookup {
    let args = ["pr", "view", "--json", "number,headRefOid,baseRefName,state"].map(String::from);
    match run("gh", &args[..], TIMEOUT, &[]) {
        Err(e) => bases::PrLookup::Unavailable(format!("gh could not run: {e}")),
        Ok(out) if !out.success && gh_not_found(&out.stderr) => bases::PrLookup::Unavailable(GH_MISSING.into()),
        Ok(out) => bases::classify_pr_view(out.success, &out.stdout, &out.stderr),
    }
}

/// The login wrapper (`login.py`) or the shell says so when the program is not on the host's PATH.
fn gh_not_found(stderr: &str) -> bool {
    stderr.contains("Could not start gh") || stderr.contains("gh: command not found") || stderr.contains("gh: not found")
}

fn host_bases(run: HostRun) -> Result<Value, String> {
    let found = bases::compare_bases(|args| git_read(run, args), || gh_pr_lookup(run))?;
    Ok(json!(found))
}

/// Added lines and binary flag of the untracked files, from one host call (best effort: a file
/// git cannot count is listed with 0).
fn untracked_counts(run: HostRun, top: &str, paths: &[&str]) -> HashMap<String, (u32, bool)> {
    // One path per line, each ended by a newline: `read` skips an unterminated last line.
    let list: String = paths.iter().filter(|p| !p.contains('\n')).map(|p| format!("{p}\n")).collect();
    if list.is_empty() {
        return HashMap::new();
    }
    let args = ["-c", UNTRACKED_SCRIPT, "sh", top].map(String::from);
    match run("sh", &args[..], TIMEOUT, list.as_bytes()) {
        Ok(out) if out.success => diff::parse_numstat(&out.stdout).into_iter().map(|(path, (added, _, binary))| (path, (added, binary))).collect(),
        _ => HashMap::new(),
    }
}

/// `base` with an unborn `HEAD` replaced by the empty tree (see `diff::resolve_unborn`).
fn host_base(run: HostRun, top: &str, base: &BaseRef) -> Result<BaseRef, String> {
    diff::resolve_unborn(
        base,
        || Ok(git_in(run, top, &["rev-parse", "--verify", "-q", "HEAD"])?.success),
        || {
            let out = git_in(run, top, &["hash-object", "-t", "tree", "/dev/null"])?;
            if out.success { Ok(out.stdout.trim().to_owned()) } else { Err("git hash-object failed".into()) }
        },
    )
}

fn host_list(run: HostRun, base: &BaseRef) -> Result<(String, CompareChanges), String> {
    diff::check_base(base)?;
    let top = toplevel(run)?;
    let effective = host_base(run, &top, base)?;
    let names = git_in(run, &top, &diff::diff_args("--name-status", &effective))?;
    let numbers = git_in(run, &top, &diff::diff_args("--numstat", &effective))?;
    if !names.success || !numbers.success {
        return Err("git diff failed".into());
    }
    let (mut files, mut truncated) = diff::parse_name_status(&names.stdout, gitinfo::MAX_CHANGES);
    let stats = diff::parse_numstat(&numbers.stdout);
    for file in &mut files {
        if let Some(&(added, removed, binary)) = stats.get(&file.path) {
            file.binary = binary;
            if !binary {
                file.added = added;
                file.removed = removed;
            }
        }
    }
    if !truncated && base.to_rev == WORKTREE {
        let others = git_in(run, &top, &["ls-files", "--others", "--exclude-standard", "-z"])?;
        if !others.success {
            return Err("git ls-files failed".into());
        }
        let mut paths = Vec::new();
        for path in others.stdout.split('\0').filter(|p| !p.is_empty() && gitinfo::lexically_safe(p)) {
            if files.len() + paths.len() >= gitinfo::MAX_CHANGES {
                truncated = true;
                break;
            }
            paths.push(path);
        }
        let counts = untracked_counts(run, &top, &paths);
        for path in paths {
            let (added, binary) = counts.get(path).copied().unwrap_or((0, false));
            files.push(CompareFile { path: path.to_owned(), status: "?".into(), added, binary, ..CompareFile::default() });
        }
    }
    Ok((top, CompareChanges { base: base.clone(), files, truncated }))
}

/// What the last listing returned per (host, project folder, base): the repository top level and the
/// files. `git_compare_file_diff` serves only these paths, as the local command does.
type Listed = (String, Vec<CompareFile>);
type ListedMap = HashMap<(String, String, BaseRef), Listed>;
static LISTED: OnceLock<Mutex<ListedMap>> = OnceLock::new();

fn listed() -> MutexGuard<'static, ListedMap> {
    LISTED.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

fn host_changes(run: HostRun, key: (&str, &str), base: &BaseRef) -> Result<Value, String> {
    let (top, changes) = host_list(run, base)?;
    listed().insert((key.0.to_owned(), key.1.to_owned(), base.clone()), (top, changes.files.clone()));
    Ok(json!(changes))
}

fn host_file_diff(run: HostRun, key: (&str, &str), base: &BaseRef, path: &str) -> Result<Value, String> {
    diff::check_base(base)?;
    if !gitinfo::lexically_safe(path) {
        return Err("path is not a repository-relative path".into());
    }
    let (top, file) = {
        let map = listed();
        let (top, files) = map.get(&(key.0.to_owned(), key.1.to_owned(), base.clone())).ok_or("list the changes first")?;
        let file = files.iter().find(|f| f.path == path || f.orig_path.as_deref() == Some(path)).ok_or("path is not among the changed files")?;
        (top.clone(), file.clone())
    };
    let shown = gitinfo::FileDiff { path: file.path.clone(), status: file.status.clone(), ..Default::default() };
    match run_file_diff(run, &top, base, &file) {
        // A diff the host answers past the size bound is shown as too large, as the local cap does.
        Err(e) if over_size_limit(&e) => Ok(json!(gitinfo::FileDiff { too_large: true, ..shown })),
        out => Ok(json!(diff::fill_diff(shown, out?.stdout))),
    }
}

fn run_file_diff(run: HostRun, top: &str, base: &BaseRef, file: &CompareFile) -> Result<HostOut, String> {
    if file.status == "?" {
        // Not known to git yet: diff against nothing. Exit 1 means "differs", not failure.
        let out = git_in(run, top, &["diff", "--no-index", "--no-color", "--no-ext-diff", "--", "/dev/null", file.path.as_str()])?;
        if !out.success && out.code != Some(1) {
            return Err("git diff failed".into());
        }
        return Ok(out);
    }
    let args = diff::tracked_diff_args(&host_base(run, top, base)?, file);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = git_in(run, top, &args)?;
    if !out.success {
        return Err("git diff failed".into());
    }
    Ok(out)
}

/// `RemoteProject`'s refusal of an answer over its 32 MB bound.
fn over_size_limit(error: &str) -> bool {
    error.contains("exceeds the desktop size limit")
}

/// The bounded runner's own wording of a timeout, so `blame::finish` maps it to `timedOut`.
fn blame_error(error: String) -> String {
    if error.contains("timed out") {
        "git timed out".into()
    } else if over_size_limit(&error) {
        "git blame output is too large to show".into()
    } else {
        error
    }
}

fn host_blame_lines(run: HostRun, rev: &str, path: &str) -> Result<BTreeMap<u32, blame::BlameLine>, String> {
    let top = toplevel(run).map_err(blame_error)?;
    if rev == WORKTREE {
        let spec = format!("HEAD:{path}");
        if !git_in(run, &top, &["cat-file", "-e", spec.as_str()]).map_err(blame_error)?.success {
            // A working file git does not track at HEAD: every line is uncommitted, with no `git blame`.
            let args = ["-c", LINE_COUNT_SCRIPT, "sh", top.as_str(), path].map(String::from);
            let out = run("sh", &args[..], TIMEOUT, &[]).map_err(blame_error)?;
            if !out.success {
                return Err(format!("cannot read {path}"));
            }
            let count: u32 = out.stdout.trim().parse().map_err(|_| format!("cannot read {path}"))?;
            return Ok((1..=count).map(|n| (n, blame::uncommitted())).collect());
        }
    }
    let mut args = vec!["blame", "--porcelain"];
    if rev != WORKTREE {
        args.push(rev);
    }
    args.extend(["--", path]);
    let out = git_in(run, &top, &args).map_err(blame_error)?;
    if !out.success {
        let why = out.stderr.lines().next().unwrap_or("").trim();
        return Err(if why.is_empty() { "git blame failed".into() } else { format!("git blame failed: {why}") });
    }
    Ok(blame::parse_porcelain(&out.stdout))
}

fn host_blame(run: HostRun, rev: &str, path: &str) -> Result<Value, String> {
    blame::check_args(rev, path)?;
    Ok(json!(blame::finish(rev, host_blame_lines(run, rev, path))?))
}

fn host_fetch(run: HostRun, pr_number: &Value) -> Result<Value, String> {
    // Raw JSON, not a typed argument: a float, a string, a negative or 0 is refused, git never runs.
    let number = pr_number.as_u64().filter(|n| *n > 0).ok_or("prNumber must be a positive integer")?;
    let argv = fetch::fetch_argv(number).ok_or("prNumber must be a positive integer")?;
    let argv: Vec<String> = std::iter::once("--no-optional-locks".to_owned()).chain(argv).collect();
    let result = match run("git", &argv, fetch::FETCH_TIMEOUT, &[]) {
        Err(message) => fetch::FetchPrHead::failed(message),
        Ok(out) => fetch::fetch_outcome(out.success, &out.stderr, &out.code.map_or("no exit code".to_owned(), |c| format!("exit status: {c}"))),
    };
    Ok(json!(result))
}

fn compare_request(run: HostRun, key: (&str, &str), command: &str, args: &Value) -> Result<Value, String> {
    let base = || serde_json::from_value::<BaseRef>(args["base"].clone()).map_err(|e| format!("invalid base: {e}"));
    let text = |name: &str| args[name].as_str().filter(|v| !v.is_empty() && !v.contains('\0')).map(str::to_owned).ok_or_else(|| format!("Missing {name}"));
    match command {
        "git_compare_bases" => host_bases(run),
        "git_compare_changes" => host_changes(run, key, &base()?),
        "git_compare_file_diff" => host_file_diff(run, key, &base()?, &text("path")?),
        "git_blame" => host_blame(run, &text("rev")?, &text("path")?),
        "git_fetch_pr_head" => host_fetch(run, &args["prNumber"]),
        _ => Err(format!("Unknown SSH panel request {command}")),
    }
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
        // Change review (`gitcompare`): `git` (and `gh` for the PR base) run on the host.
        "git_compare_bases" | "git_compare_changes" | "git_compare_file_diff" | "git_blame" | "git_fetch_pr_head" =>
            compare_request(&guarded(&host_runner(target)), (target.host.as_str(), target.path.as_str()), command, args),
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

#[cfg(test)]
mod compare_tests {
    use super::*;
    #[cfg(unix)]
    use crate::gitcompare::fixture::GitFixture;
    use std::cell::RefCell;

    fn ok(stdout: &str) -> Result<HostOut, String> {
        Ok(HostOut { success: true, code: Some(0), stdout: stdout.into(), stderr: String::new() })
    }

    fn exit(code: i32, stderr: &str) -> Result<HostOut, String> {
        Ok(HostOut { success: false, code: Some(code), stdout: String::new(), stderr: stderr.into() })
    }

    fn hex(c: char) -> String {
        c.to_string().repeat(40)
    }

    type Reply = Box<dyn Fn(&str, &str) -> Result<HostOut, String>>;

    /// A fake SSH host. `reply` gets the command line (`program arg arg`, without
    /// `--no-optional-locks`) and the stdin text.
    struct Host {
        calls: RefCell<Vec<String>>,
        reply: Reply,
    }

    impl Host {
        fn new(reply: impl Fn(&str, &str) -> Result<HostOut, String> + 'static) -> Self {
            Self { calls: RefCell::new(Vec::new()), reply: Box::new(reply) }
        }

        fn run(&self, program: &str, args: &[String], input: &[u8]) -> Result<HostOut, String> {
            let words = args.iter().map(String::as_str).filter(|a| *a != "--no-optional-locks");
            let line = std::iter::once(program).chain(words).collect::<Vec<_>>().join(" ");
            self.calls.borrow_mut().push(line.clone());
            (self.reply)(&line, &String::from_utf8_lossy(input))
        }

        fn call(&self, key: (&str, &str), command: &str, args: Value) -> Result<Value, String> {
            let run = |program: &str, argv: &[String], _timeout: Duration, input: &[u8]| self.run(program, argv, input);
            // A named guard drops before `run`; a temporary in the tail expression would outlive it.
            let guard = guarded(&run);
            compare_request(&guard, key, command, &args)
        }

        fn calls(&self) -> Vec<String> {
            self.calls.borrow().clone()
        }
    }

    /// A clean checkout on a branch two commits ahead of `origin/main`.
    fn branch_repo(line: &str) -> Option<Result<HostOut, String>> {
        Some(match line {
            "git rev-parse --git-dir" => ok(".git\n"),
            "git rev-parse --verify -q HEAD" => ok(&format!("{}\n", hex('a'))),
            "git symbolic-ref -q HEAD" => ok("refs/heads/feat\n"),
            "git status --porcelain=v2 -z --untracked-files=all" => ok(""),
            "git rev-parse --abbrev-ref @{upstream}" => ok("origin/main\n"),
            "git merge-base HEAD @{upstream}" => ok(&format!("{}\n", hex('b'))),
            "git rev-list --count @{upstream}..HEAD" => ok("2\n"),
            _ => return None,
        })
    }

    fn bases_json(gh: fn() -> Result<HostOut, String>, extra: fn(&str) -> Option<Result<HostOut, String>>) -> Value {
        let host = Host::new(move |line, _| {
            if line.starts_with("gh ") {
                return gh();
            }
            branch_repo(line).or_else(|| extra(line)).unwrap_or_else(|| exit(1, ""))
        });
        host.call(("h", "/p"), "git_compare_bases", json!({})).expect("bases")
    }

    #[test]
    fn git_compare_ssh_bases_without_gh_keep_local_and_branch() {
        let bases = bases_json(|| exit(1, "Could not start gh in the selected SSH folder: No such file or directory"), |_| None);
        assert_eq!(bases["pr"]["available"], false);
        assert_eq!(bases["pr"]["reason"], GH_MISSING);
        assert_eq!(bases["local"], json!({"available": true, "changed": 0}));
        assert_eq!(bases["branch"]["available"], true);
        assert_eq!(bases["branch"]["ahead"], 2);
        assert_eq!(bases["branch"]["upstream"], "origin/main");
        assert_eq!(bases["suggested"], "branch");
    }

    #[test]
    fn git_compare_ssh_bases_signed_out_gh_is_unavailable_with_its_reason() {
        let bases = bases_json(|| exit(1, "To get started with GitHub CLI, please run:  gh auth login"), |_| None);
        assert_eq!(bases["pr"]["available"], false);
        assert!(bases["pr"]["reason"].as_str().is_some_and(|r| r.contains("gh auth login")));
        assert_eq!(bases["branch"]["available"], true);
    }

    #[test]
    fn git_compare_ssh_bases_linked_pr_is_read_through_the_shared_core() {
        let head = hex('d');
        let view = format!(r#"{{"number":7,"headRefOid":"{head}","baseRefName":"main","state":"OPEN"}}"#);
        let host = Host::new(move |line, _| {
            if line.starts_with("gh ") {
                return ok(&view);
            }
            if let Some(reply) = branch_repo(line) {
                return reply;
            }
            match line {
                l if l == format!("git cat-file -e {}^{{commit}}", hex('d')) => ok(""),
                "git rev-parse --verify -q refs/remotes/origin/main^{commit}" => ok(&format!("{}\n", hex('e'))),
                l if l == format!("git merge-base refs/remotes/origin/main^{{commit}} {}", hex('d')) => ok(&format!("{}\n", hex('c'))),
                _ => exit(1, ""),
            }
        });
        let bases = host.call(("h", "/p"), "git_compare_bases", json!({})).unwrap();
        assert_eq!(bases["pr"]["available"], true);
        assert_eq!(bases["pr"]["number"], 7);
        assert_eq!(bases["pr"]["headRev"], head);
        assert_eq!(bases["pr"]["mergeBase"], hex('c'));
        assert_eq!(bases["pr"]["differsFromLocalHead"], true);
        assert!(host.calls().iter().any(|c| c == "gh pr view --json number,headRefOid,baseRefName,state"));
    }

    #[test]
    fn git_compare_ssh_bases_outside_a_repository_is_an_error() {
        let host = Host::new(|_, _| exit(128, "fatal: not a git repository"));
        assert_eq!(host.call(("h", "/p"), "git_compare_bases", json!({})).unwrap_err(), "not a git repository");
        assert_eq!(host.calls(), ["git rev-parse --git-dir"]);
    }

    #[test]
    fn git_compare_ssh_gh_not_found_wordings() {
        assert!(gh_not_found("Could not start gh in the selected SSH folder: No such file or directory"));
        assert!(gh_not_found("sh: gh: command not found"));
        assert!(!gh_not_found("gh: To use GitHub CLI, run: gh auth login"));
    }

    #[test]
    fn git_compare_ssh_fetch_refuses_anything_but_a_positive_integer() {
        for bad in [json!(0), json!(-3), json!("7"), json!(7.5), json!(true), Value::Null] {
            let host = Host::new(|_, _| ok(""));
            let err = host.call(("h", "/p"), "git_fetch_pr_head", json!({"prNumber": bad.clone()})).unwrap_err();
            assert!(err.contains("positive integer"), "{bad}: {err}");
            assert!(host.calls().is_empty(), "{bad} reached the host");
        }
        let host = Host::new(|_, _| ok(""));
        assert!(host.call(("h", "/p"), "git_fetch_pr_head", json!({})).is_err());
        assert!(host.calls().is_empty());
    }

    #[test]
    fn git_compare_ssh_fetch_runs_the_exact_refspec_and_reports_the_outcome() {
        let host = Host::new(|_, _| ok(""));
        assert_eq!(host.call(("h", "/p"), "git_fetch_pr_head", json!({"prNumber": 7})).unwrap(), json!({"ok": true}));
        assert_eq!(host.calls(), ["git fetch --no-tags origin refs/pull/7/head"]);

        let host = Host::new(|_, _| exit(128, "fatal: couldn't find remote ref refs/pull/7/head\n"));
        let failed = host.call(("h", "/p"), "git_fetch_pr_head", json!({"prNumber": 7})).unwrap();
        assert_eq!(failed, json!({"ok": false, "message": "fatal: couldn't find remote ref refs/pull/7/head"}));

        let host = Host::new(|_, _| Err("SSH operation on h timed out after 120 s.".into()));
        let timed_out = host.call(("h", "/p"), "git_fetch_pr_head", json!({"prNumber": 7})).unwrap();
        assert_eq!(timed_out["ok"], false);
        assert!(timed_out["message"].as_str().is_some_and(|m| m.contains("timed out")));
    }

    fn branch_base() -> Value {
        json!({"kind": "branch", "fromRev": "abc1234", "toRev": "WORKTREE"})
    }

    fn listing_host() -> Host {
        Host::new(|line, input| {
            const DIFF: &str = "git -C /srv/repo diff";
            match line {
                "git rev-parse --show-toplevel" => ok("/srv/repo\n"),
                "git -C /srv/repo diff -z -M --no-color --no-ext-diff --name-status abc1234 --" => ok("M\0a.rs\0R100\0old.rs\0new.rs\0"),
                "git -C /srv/repo diff -z -M --no-color --no-ext-diff --numstat abc1234 --" => ok("1\t2\ta.rs\0-\t-\t\0old.rs\0new.rs\0"),
                "git -C /srv/repo ls-files --others --exclude-standard -z" => ok("c.txt\0"),
                l if l.starts_with("sh -c ") => {
                    assert_eq!(input, "c.txt\n");
                    ok("3\t0\tc.txt\0")
                }
                "git -C /srv/repo diff --no-index --no-color --no-ext-diff -- /dev/null c.txt" => {
                    Ok(HostOut { success: false, code: Some(1), stdout: "+new file\n".into(), stderr: String::new() })
                }
                l if l.starts_with(&format!("{DIFF} -M --no-color --no-ext-diff abc1234 -- ")) => ok(&format!("diff of [{l}]\n")),
                _ => exit(1, ""),
            }
        })
    }

    #[test]
    fn git_compare_ssh_changes_map_host_output_through_the_shared_parsers() {
        let host = listing_host();
        let value = host.call(("ssh-changes", "/p"), "git_compare_changes", json!({"base": branch_base()})).unwrap();
        let changes: CompareChanges = serde_json::from_value(value).unwrap();
        assert!(!changes.truncated);
        assert_eq!(
            changes.files,
            vec![
                CompareFile { path: "a.rs".into(), status: "M".into(), added: 1, removed: 2, ..CompareFile::default() },
                CompareFile { path: "new.rs".into(), orig_path: Some("old.rs".into()), status: "R".into(), binary: true, ..CompareFile::default() },
                CompareFile { path: "c.txt".into(), status: "?".into(), added: 3, ..CompareFile::default() },
            ]
        );
    }

    #[test]
    fn git_compare_ssh_file_diff_serves_only_listed_paths_of_the_listed_base() {
        let host = listing_host();
        let key = ("ssh-file-diff", "/p");
        let args = |path: &str, base: Value| json!({"base": base, "path": path});
        let err = host.call(key, "git_compare_file_diff", args("a.rs", branch_base())).unwrap_err();
        assert_eq!(err, "list the changes first");
        assert!(host.calls().is_empty());

        host.call(key, "git_compare_changes", json!({"base": branch_base()})).unwrap();
        let shown = host.call(key, "git_compare_file_diff", args("a.rs", branch_base())).unwrap();
        assert_eq!(shown["path"], "a.rs");
        assert_eq!(shown["text"], "diff of [git -C /srv/repo diff -M --no-color --no-ext-diff abc1234 -- :(top,literal)a.rs]\n");
        // A rename is served by its old path too, with both literal pathspecs.
        let renamed = host.call(key, "git_compare_file_diff", args("old.rs", branch_base())).unwrap();
        assert_eq!(renamed["path"], "new.rs");
        assert!(renamed["text"].as_str().is_some_and(|t| t.ends_with(":(top,literal)new.rs :(top,literal)old.rs]\n")));
        // An untracked file is diffed against /dev/null; exit 1 means "differs".
        let untracked = host.call(key, "git_compare_file_diff", args("c.txt", branch_base())).unwrap();
        assert_eq!(untracked["text"], "+new file\n");
        assert_eq!(untracked["status"], "?");

        let unlisted = host.call(key, "git_compare_file_diff", args("z.rs", branch_base())).unwrap_err();
        assert_eq!(unlisted, "path is not among the changed files");
        let other_base = json!({"kind": "local", "fromRev": "HEAD", "toRev": "WORKTREE"});
        assert_eq!(host.call(key, "git_compare_file_diff", args("a.rs", other_base)).unwrap_err(), "list the changes first");
        assert_eq!(host.call(("ssh-other", "/p"), "git_compare_file_diff", args("a.rs", branch_base())).unwrap_err(), "list the changes first");
    }

    #[test]
    fn git_compare_ssh_refuses_revisions_and_paths_before_the_host_sees_them() {
        let host = Host::new(|_, _| ok(""));
        let key = ("ssh-refuse", "/p");
        for from in ["--output=x", "main", "HEAD~1", "abc"] {
            let base = json!({"kind": "branch", "fromRev": from, "toRev": "WORKTREE"});
            assert_eq!(host.call(key, "git_compare_changes", json!({"base": base})).unwrap_err(), "invalid revision", "{from}");
        }
        let bad_to = json!({"kind": "pr", "fromRev": "abc1234", "toRev": "origin/main"});
        assert!(host.call(key, "git_compare_changes", json!({"base": bad_to})).is_err());
        assert!(host.call(key, "git_compare_changes", json!({"base": {"kind": "nope"}})).is_err());
        assert!(host.call(key, "git_compare_changes", json!({})).is_err());
        assert!(host.call(key, "git_compare_file_diff", json!({"base": branch_base(), "path": "../x"})).is_err());
        assert!(host.call(key, "git_compare_file_diff", json!({"base": branch_base()})).is_err());
        for (rev, path) in [("main", "a.rs"), ("--all", "a.rs"), ("HEAD", "../x"), ("HEAD", "/etc/passwd")] {
            assert!(host.call(key, "git_blame", json!({"rev": rev, "path": path})).is_err(), "{rev} {path}");
        }
        assert!(host.call(key, "git_blame", json!({"rev": "HEAD"})).is_err());
        assert!(host.calls().is_empty(), "{:?}", host.calls());
    }

    fn porcelain() -> String {
        let sha = hex('a');
        format!(
            "{sha} 1 1 1\nauthor Ann\nauthor-mail <ann@example.com>\nauthor-time 1765843200\nauthor-tz +0000\nsummary first\nfilename a.rs\n\tone\n{} 2 2 1\nauthor Not Committed Yet\nauthor-time 1765843200\nauthor-tz +0000\nfilename a.rs\n\ttwo\n",
            "0".repeat(40)
        )
    }

    #[test]
    fn git_compare_ssh_blame_parses_the_host_porcelain_and_marks_uncommitted_lines() {
        let host = Host::new(|line, _| match line {
            "git rev-parse --show-toplevel" => ok("/srv/repo\n"),
            "git -C /srv/repo cat-file -e HEAD:a.rs" => ok(""),
            "git -C /srv/repo blame --porcelain -- a.rs" | "git -C /srv/repo blame --porcelain abcd1234 -- a.rs" => ok(&porcelain()),
            _ => exit(1, ""),
        });
        let worktree = host.call(("h", "/p"), "git_blame", json!({"rev": "WORKTREE", "path": "a.rs"})).unwrap();
        assert_eq!(worktree["rev"], "WORKTREE");
        assert_eq!(worktree["timedOut"], false);
        assert_eq!(worktree["lines"]["1"], json!({"author": "Ann", "date": "2025-12-16", "commit": "aaaaaaa", "committed": true}));
        assert_eq!(worktree["lines"]["2"]["committed"], false);
        let at_rev = host.call(("h", "/p"), "git_blame", json!({"rev": "abcd1234", "path": "a.rs"})).unwrap();
        assert_eq!(at_rev["rev"], "abcd1234");
        // A revision is blamed without the HEAD probe that only WORKTREE needs.
        assert!(!host.calls().iter().any(|c| c.contains("abcd1234") && c.contains("cat-file")));
    }

    #[test]
    fn git_compare_ssh_blame_of_an_untracked_working_file_is_all_uncommitted() {
        let host = Host::new(|line, _| match line {
            "git rev-parse --show-toplevel" => ok("/srv/repo\n"),
            "git -C /srv/repo cat-file -e HEAD:new.rs" => exit(128, "fatal: path 'new.rs' does not exist in 'HEAD'"),
            l if l.starts_with("sh -c ") && l.ends_with(" sh /srv/repo new.rs") => ok("3\n"),
            _ => exit(1, ""),
        });
        let value = host.call(("h", "/p"), "git_blame", json!({"rev": "WORKTREE", "path": "new.rs"})).unwrap();
        let parsed: blame::BlameLines = serde_json::from_value(value).unwrap();
        assert_eq!(parsed.lines.keys().copied().collect::<Vec<_>>(), [1, 2, 3]);
        assert!(parsed.lines.values().all(|l| !l.committed));
        assert!(!host.calls().iter().any(|c| c.contains("blame --porcelain")));
    }

    #[test]
    fn git_compare_ssh_blame_timeout_is_timed_out_not_an_error() {
        let host = Host::new(|line, _| match line {
            "git rev-parse --show-toplevel" => ok("/srv/repo\n"),
            l if l.contains("blame") => Err("SSH operation on h timed out after 18 s.".into()),
            _ => ok(""),
        });
        let value = host.call(("h", "/p"), "git_blame", json!({"rev": "HEAD", "path": "a.rs"})).unwrap();
        assert_eq!(value, json!({"rev": "HEAD", "lines": {}, "timedOut": true}));
        let failing = Host::new(|line, _| if line.contains("blame") { exit(128, "fatal: no such path a.rs in HEAD\n") } else { ok("/srv/repo\n") });
        let err = failing.call(("h", "/p"), "git_blame", json!({"rev": "HEAD", "path": "a.rs"})).unwrap_err();
        assert_eq!(err, "git blame failed: fatal: no such path a.rs in HEAD");
    }

    #[test]
    fn git_compare_ssh_host_failures_are_errors_not_git_answers() {
        let failures = [
            (1, "Could not load the remote login environment: boom\n"),
            (127, "sh: git: command not found\n"),
            (126, "sh: git: Permission denied\n"),
            (1, "Could not start git in the selected SSH folder: No such file or directory"),
        ];
        for (code, stderr) in failures {
            let host = Host::new(move |_, _| exit(code, stderr));
            let err = host.call(("h", "/p"), "git_compare_bases", json!({})).unwrap_err();
            assert!(err.contains("git could not run on the SSH host"), "{code}: {err}");
        }
        let host = Host::new(|line, _| if line == "git rev-parse --show-toplevel" { exit(127, "python3: not found") } else { exit(1, "") });
        let err = host.call(("h", "/p"), "git_compare_changes", json!({"base": branch_base()})).unwrap_err();
        assert!(err.contains("could not run on the SSH host"), "{err}");
        // A real git answer keeps its exit code as data.
        let host = Host::new(|_, _| exit(128, "fatal: not a git repository"));
        assert_eq!(host.call(("h", "/p"), "git_compare_bases", json!({})).unwrap_err(), "not a git repository");
    }

    #[test]
    fn git_compare_ssh_missing_gh_stays_an_unavailable_pr_base() {
        let bases = bases_json(|| exit(127, "sh: gh: command not found"), |_| None);
        assert_eq!(bases["pr"]["reason"], GH_MISSING);
        let bases = bases_json(|| exit(1, "Could not load the remote login environment: boom"), |_| None);
        assert_eq!(bases["pr"]["available"], false);
        assert!(bases["pr"]["reason"].as_str().is_some_and(|r| r.contains("gh could not run")));
        assert_eq!(bases["branch"]["available"], true);
    }

    #[test]
    fn git_compare_ssh_unborn_head_is_listed_against_the_empty_tree() {
        const EMPTY: &str = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
        let host = Host::new(|line, _| match line {
            "git rev-parse --show-toplevel" => ok("/srv/repo\n"),
            "git -C /srv/repo rev-parse --verify -q HEAD" => exit(1, ""),
            "git -C /srv/repo hash-object -t tree /dev/null" => ok(&format!("{EMPTY}\n")),
            l if l == format!("git -C /srv/repo diff -z -M --no-color --no-ext-diff --name-status {EMPTY} --") => ok("A\0a.rs\0"),
            l if l == format!("git -C /srv/repo diff -z -M --no-color --no-ext-diff --numstat {EMPTY} --") => ok("1\t0\ta.rs\0"),
            "git -C /srv/repo ls-files --others --exclude-standard -z" => ok(""),
            _ => exit(1, ""),
        });
        let local = json!({"kind": "local", "fromRev": "HEAD", "toRev": "WORKTREE"});
        let value = host.call(("ssh-unborn", "/p"), "git_compare_changes", json!({"base": local})).unwrap();
        let changes: CompareChanges = serde_json::from_value(value).unwrap();
        assert_eq!(changes.files, vec![CompareFile { path: "a.rs".into(), status: "A".into(), added: 1, ..CompareFile::default() }]);
    }

    #[test]
    fn git_compare_ssh_a_diff_or_blame_over_the_size_bound_is_not_a_raw_error() {
        const OVER: &str = "Remote response exceeds the desktop size limit.";
        let host = Host::new(|line, _| match line {
            "git rev-parse --show-toplevel" => ok("/srv/repo\n"),
            "git -C /srv/repo diff -z -M --no-color --no-ext-diff --name-status abc1234 --" => ok("M\0a.rs\0"),
            "git -C /srv/repo diff -z -M --no-color --no-ext-diff --numstat abc1234 --" => ok("1\t2\ta.rs\0"),
            "git -C /srv/repo ls-files --others --exclude-standard -z" => ok(""),
            "git -C /srv/repo cat-file -e HEAD:a.rs" => ok(""),
            l if l.contains(" blame ") || l.contains(" diff -M ") => Err(OVER.into()),
            _ => exit(1, ""),
        });
        let key = ("ssh-over-bound", "/p");
        host.call(key, "git_compare_changes", json!({"base": branch_base()})).unwrap();
        let shown = host.call(key, "git_compare_file_diff", json!({"base": branch_base(), "path": "a.rs"})).unwrap();
        assert_eq!((shown["tooLarge"].clone(), shown["path"].clone()), (json!(true), json!("a.rs")));
        assert!(shown.get("text").map_or(true, Value::is_null));
        let err = host.call(key, "git_blame", json!({"rev": "WORKTREE", "path": "a.rs"})).unwrap_err();
        assert_eq!(err, "git blame output is too large to show");
    }

    #[test]
    fn git_compare_ssh_unknown_command_is_refused() {
        let host = Host::new(|_, _| ok(""));
        assert!(host.call(("h", "/p"), "git_compare_nothing", json!({})).is_err());
    }

    /// A host that is this machine: the real program, with `input` on its stdin.
    #[cfg(unix)]
    fn real_program(program: &str, args: &[String], _timeout: Duration, input: &[u8]) -> Result<HostOut, String> {
        use std::io::Write;
        use std::process::{Command, Stdio};
        let mut child = Command::new(program)
            .args(args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| e.to_string())?;
        child.stdin.take().expect("piped stdin").write_all(input).map_err(|e| e.to_string())?;
        let out = child.wait_with_output().map_err(|e| e.to_string())?;
        Ok(HostOut {
            success: out.status.success(),
            code: out.status.code(),
            stdout: String::from_utf8_lossy(&out.stdout).into_owned(),
            stderr: String::from_utf8_lossy(&out.stderr).into_owned(),
        })
    }

    #[cfg(unix)]
    #[test]
    fn git_compare_ssh_untracked_script_counts_every_listed_path_including_the_last() {
        let fx = GitFixture::builder().build();
        fx.write("first.txt", b"1\n2\n3\n");
        fx.write("last.txt", b"x\ny\n");
        let top = fx.work_dir().to_str().unwrap();
        let counts = untracked_counts(&real_program, top, &["first.txt", "last.txt"]);
        assert_eq!(counts.get("first.txt"), Some(&(3, false)), "{counts:?}");
        assert_eq!(counts.get("last.txt"), Some(&(2, false)), "{counts:?}");
    }

    #[cfg(unix)]
    #[test]
    fn git_compare_ssh_line_count_script_reads_dash_and_assignment_like_names() {
        let fx = GitFixture::builder().build();
        let top = fx.work_dir().to_str().unwrap();
        for name in ["-", "a=b"] {
            fx.write(name, b"1\n2\n");
            let args = ["-c", LINE_COUNT_SCRIPT, "sh", top, name].map(String::from);
            let out = real_program("sh", &args, TIMEOUT, &[]).unwrap();
            assert!(out.success, "{name}: {}", out.stderr);
            assert_eq!(out.stdout.trim(), "2", "{name}");
        }
    }
}

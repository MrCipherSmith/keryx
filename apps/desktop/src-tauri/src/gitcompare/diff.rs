//! `git_compare_changes` and `git_compare_file_diff`: the files that differ between the two
//! revisions of a base, and one file's diff. Lane A3 implements them; spec §5.2, §6. The limits
//! are those of the Changes tab (`gitinfo`): `MAX_CHANGES` files, `DIFF_CAP` bytes per diff, and a
//! path is served only from the last listing of the same base.

use super::{BaseRef, WORKTREE};
use crate::bridge::AppState;
use crate::gitinfo::{is_binary, lexically_safe, run_git, FileDiff, DIFF_CAP, MAX_CHANGES};
use crate::panels::PanelRoots;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::{Manager, State, Webview};

/// Room for `MAX_CHANGES` long paths in one `git diff` listing.
const LIST_CAP: usize = 8 * 1024 * 1024;
/// The largest untracked file whose lines are counted; a bigger one lists with no line count.
const UNTRACKED_SCAN: u64 = 8 * 1024 * 1024;
/// Bytes of untracked files read to count lines in one listing; past it the rest list with no count.
const UNTRACKED_BUDGET_BYTES: u64 = 64 * 1024 * 1024;
/// Wall-clock time the untracked line counting of one listing may take (as one git child may).
const UNTRACKED_BUDGET_TIME: std::time::Duration = std::time::Duration::from_secs(3);
/// Leading bytes of a file searched for NUL to call it binary.
const BINARY_PROBE: usize = 8000;

/// What is left of a listing's untracked-file counting allowance.
struct UntrackedBudget {
    bytes_left: u64,
    deadline: std::time::Instant,
}

impl UntrackedBudget {
    fn new(bytes: u64, time: std::time::Duration) -> Self {
        Self { bytes_left: bytes, deadline: std::time::Instant::now() + time }
    }

    fn timed_out(&self) -> bool {
        std::time::Instant::now() >= self.deadline
    }
}

/// One changed file of a base.
#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareFile {
    pub path: String,
    /// The old path of a rename.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub orig_path: Option<String>,
    /// `M`, `A`, `D`, `R` or `?` (untracked).
    pub status: String,
    /// Added lines; 0 for a binary file.
    pub added: u32,
    /// Removed lines; 0 for a binary file.
    pub removed: u32,
    pub binary: bool,
    /// The lines of this untracked file were not counted (over a bound, past the deadline, a
    /// symlink or unreadable), so `added` is 0 as "unknown", not as "empty".
    #[serde(default, skip_serializing_if = "is_false")]
    pub uncounted: bool,
}

fn is_false(b: &bool) -> bool {
    !*b
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareChanges {
    /// The base this listing was made for.
    pub base: BaseRef,
    pub files: Vec<CompareFile>,
    /// The listing stopped at `MAX_CHANGES`.
    pub truncated: bool,
}

/// What the last `git_compare_changes` listed per (project root, base): the repository top level
/// the paths are relative to, and the files. `git_compare_file_diff` serves only these paths.
type Listed = (PathBuf, Vec<CompareFile>);
type ListedMap = HashMap<(PathBuf, BaseRef), Listed>;
static LISTED: std::sync::OnceLock<std::sync::Mutex<ListedMap>> = std::sync::OnceLock::new();

fn listed() -> std::sync::MutexGuard<'static, ListedMap> {
    LISTED.get_or_init(Default::default).lock().unwrap_or_else(|e| e.into_inner())
}

/// A revision that may reach git argv: `HEAD`, or a hex object name; the new side may also be
/// `WORKTREE` (never passed to git). Anything else (refs, options, ranges) is refused.
fn valid_rev(rev: &str, new_side: bool) -> bool {
    rev == "HEAD" || (new_side && rev == WORKTREE) || ((4..=64).contains(&rev.len()) && rev.bytes().all(|b| b.is_ascii_hexdigit()))
}

pub(crate) fn check_base(base: &BaseRef) -> Result<(), String> {
    if valid_rev(&base.from_rev, false) && valid_rev(&base.to_rev, true) {
        Ok(())
    } else {
        Err("invalid revision".into())
    }
}

/// `git diff` arguments for one listing flavour (`--name-status` or `--numstat`) of `base`.
pub(crate) fn diff_args<'a>(flag: &'a str, base: &'a BaseRef) -> Vec<&'a str> {
    let mut args = vec!["diff", "-z", "-M", "--no-color", "--no-ext-diff", flag, base.from_rev.as_str()];
    if base.to_rev != WORKTREE {
        args.push(&base.to_rev);
    }
    args.push("--");
    args
}

/// The base git can diff: on an unborn branch `HEAD` names no commit, so the old side becomes the
/// empty tree (every tracked file is then an addition). Any other base is returned as it is.
pub(crate) fn resolve_unborn(
    base: &BaseRef,
    head_exists: impl FnOnce() -> Result<bool, String>,
    empty_tree: impl FnOnce() -> Result<String, String>,
) -> Result<BaseRef, String> {
    if base.from_rev != "HEAD" || head_exists()? {
        return Ok(base.clone());
    }
    Ok(BaseRef { from_rev: empty_tree()?, ..base.clone() })
}

fn resolve_base(top: &Path, base: &BaseRef, path_env: Option<&str>) -> Result<BaseRef, String> {
    resolve_unborn(
        base,
        || Ok(run_git(&["rev-parse", "--verify", "-q", "HEAD"], top, path_env, 1024)?.status.success()),
        || {
            let out = run_git(&["hash-object", "-t", "tree", "/dev/null"], top, path_env, 1024)?;
            if out.status.success() { Ok(out.stdout.trim().to_owned()) } else { Err("git hash-object failed".into()) }
        },
    )
}

fn status_letter(code: &str) -> &'static str {
    match code.chars().next() {
        Some('A' | 'C') => "A",
        Some('D') => "D",
        Some('R') => "R",
        _ => "M",
    }
}

/// Parses `git diff --name-status -z -M`: `M\0path\0`, `R100\0old\0new\0`. Stops at `limit` files
/// and reports whether more followed.
pub(crate) fn parse_name_status(text: &str, limit: usize) -> (Vec<CompareFile>, bool) {
    let mut files = Vec::new();
    let mut fields = text.split('\0');
    while let Some(code) = fields.next() {
        if code.is_empty() {
            continue;
        }
        let rename = code.starts_with('R') || code.starts_with('C');
        let first = fields.next().filter(|p| !p.is_empty());
        let (orig, path) = if rename { (first, fields.next().filter(|p| !p.is_empty())) } else { (None, first) };
        let Some(path) = path else { continue };
        if files.len() >= limit {
            return (files, true);
        }
        let status = status_letter(code);
        files.push(CompareFile {
            path: path.to_string(),
            orig_path: if status == "R" { orig.map(str::to_string) } else { None },
            status: status.into(),
            ..CompareFile::default()
        });
    }
    (files, false)
}

/// Parses `git diff --numstat -z -M` into `path -> (added, removed, binary)`: `1\t2\tpath\0`, or
/// `1\t2\t\0old\0new\0` for a rename; `-\t-` marks a binary file.
pub(crate) fn parse_numstat(text: &str) -> HashMap<String, (u32, u32, bool)> {
    let mut stats = HashMap::new();
    let mut fields = text.split('\0');
    while let Some(rec) = fields.next() {
        let mut cols = rec.splitn(3, '\t');
        let (Some(added), Some(removed), Some(path)) = (cols.next(), cols.next(), cols.next()) else { continue };
        let path = if path.is_empty() {
            fields.next();
            match fields.next() {
                Some(new) => new,
                None => continue,
            }
        } else {
            path
        };
        let binary = added == "-" && removed == "-";
        stats.insert(path.to_string(), (added.parse().unwrap_or(0), removed.parse().unwrap_or(0), binary));
    }
    stats
}

/// Added lines and binary flag of an untracked file (git has no numbers for it yet). A file over
/// `UNTRACKED_SCAN`, or one that would overrun `budget`, is not read: it gets `(0, false, true)`.
/// Returns `(added, binary, uncounted)`.
fn untracked_stats(top: &Path, rel: &str, budget: &mut UntrackedBudget) -> (u32, bool, bool) {
    use std::io::Read;
    let path = top.join(rel);
    let Ok(meta) = std::fs::symlink_metadata(&path) else { return (0, false, true) };
    if !meta.is_file() || meta.len() > UNTRACKED_SCAN || meta.len() > budget.bytes_left || budget.timed_out() {
        return (0, false, true);
    }
    let Ok(mut file) = std::fs::File::open(&path) else { return (0, false, true) };
    let mut chunk = [0u8; 64 * 1024];
    let (mut lines, mut seen, mut last) = (0usize, 0usize, None::<u8>);
    loop {
        let n = match file.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return (0, false, true),
        };
        let part = &chunk[..n];
        budget.bytes_left = budget.bytes_left.saturating_sub(n as u64);
        if seen < BINARY_PROBE && part[..n.min(BINARY_PROBE - seen)].contains(&0) {
            return (0, true, false);
        }
        seen += n;
        lines += part.iter().filter(|&&b| b == b'\n').count();
        last = part.last().copied();
        if seen as u64 > UNTRACKED_SCAN || budget.timed_out() {
            return (0, false, true);
        }
    }
    if last.is_some_and(|b| b != b'\n') {
        lines += 1;
    }
    (u32::try_from(lines).unwrap_or(u32::MAX), false, false)
}

fn toplevel(root: &Path, path_env: Option<&str>) -> Result<PathBuf, String> {
    let top = run_git(&["rev-parse", "--show-toplevel"], root, path_env, 16 * 1024)?;
    if !top.status.success() {
        return Err("not a git repository".into());
    }
    Ok(PathBuf::from(top.stdout.trim_end_matches(['\n', '\r'])))
}

/// The files that differ between the revisions of `base` in the checkout at `root`.
fn list(root: &Path, base: &BaseRef, path_env: Option<&str>) -> Result<(PathBuf, CompareChanges), String> {
    check_base(base)?;
    let top = toplevel(root, path_env)?;
    let effective = resolve_base(&top, base, path_env)?;
    let names = run_git(&diff_args("--name-status", &effective), &top, path_env, LIST_CAP)?;
    if !names.status.success() {
        return Err("git diff failed".into());
    }
    let numbers = run_git(&diff_args("--numstat", &effective), &top, path_env, LIST_CAP)?;
    if !numbers.status.success() {
        return Err("git diff failed".into());
    }
    let (mut files, mut truncated) = parse_name_status(&names.stdout, MAX_CHANGES);
    let stats = parse_numstat(&numbers.stdout);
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
        let others = run_git(&["ls-files", "--others", "--exclude-standard", "-z"], &top, path_env, LIST_CAP)?;
        if !others.status.success() {
            return Err("git ls-files failed".into());
        }
        let mut budget = UntrackedBudget::new(UNTRACKED_BUDGET_BYTES, UNTRACKED_BUDGET_TIME);
        for path in others.stdout.split('\0').filter(|p| !p.is_empty() && lexically_safe(p)) {
            if files.len() >= MAX_CHANGES {
                truncated = true;
                break;
            }
            let (added, binary, uncounted) = untracked_stats(&top, path, &mut budget);
            files.push(CompareFile { path: path.to_string(), status: "?".into(), added, binary, uncounted, ..CompareFile::default() });
        }
    }
    Ok((top, CompareChanges { base: base.clone(), files, truncated }))
}

fn file_diff(top: &Path, base: &BaseRef, file: &CompareFile, path_env: Option<&str>) -> Result<FileDiff, String> {
    let diff = FileDiff { path: file.path.clone(), status: file.status.clone(), ..Default::default() };
    let out = if file.status == "?" {
        // Not known to git yet: diff against nothing. Exit 1 means "differs", not failure.
        let o = run_git(&["diff", "--no-index", "--no-color", "--no-ext-diff", "--", "/dev/null", &file.path], top, path_env, DIFF_CAP + 1)?;
        if o.status.code().map_or(true, |c| c > 1) {
            return Err("git diff failed".into());
        }
        o
    } else {
        let args = tracked_diff_args(&resolve_base(top, base, path_env)?, file);
        let args: Vec<&str> = args.iter().map(String::as_str).collect();
        let o = run_git(&args, top, path_env, DIFF_CAP + 1)?;
        if !o.status.success() {
            return Err("git diff failed".into());
        }
        o
    };
    Ok(fill_diff(diff, out.stdout))
}

/// `git diff` arguments (after the program) for one listed, tracked file of `base`: the file and,
/// for a rename, its old path, as literal top-level pathspecs.
pub(crate) fn tracked_diff_args(base: &BaseRef, file: &CompareFile) -> Vec<String> {
    let literal = |p: &str| format!(":(top,literal){p}");
    let mut args: Vec<String> = ["diff", "-M", "--no-color", "--no-ext-diff", base.from_rev.as_str()].map(String::from).into();
    if base.to_rev != WORKTREE {
        args.push(base.to_rev.clone());
    }
    args.push("--".into());
    args.push(literal(&file.path));
    args.extend(file.orig_path.iter().map(|p| literal(p)));
    args
}

/// Puts a diff's text into `diff`, or marks it too large or binary, as the Changes tab does.
pub(crate) fn fill_diff(mut diff: FileDiff, stdout: String) -> FileDiff {
    if stdout.len() > DIFF_CAP {
        diff.too_large = true;
    } else if is_binary(&stdout) {
        diff.binary = true;
    } else {
        diff.text = Some(stdout);
    }
    diff
}

/// Lists `base` and remembers the listing for `diff_listed`.
fn list_and_remember(root: &Path, base: &BaseRef, path_env: Option<&str>) -> Result<CompareChanges, String> {
    check_base(base)?;
    let (top, changes) = list(root, base, path_env)?;
    listed().insert((root.to_path_buf(), base.clone()), (top, changes.files.clone()));
    Ok(changes)
}

/// Diffs `path` if the last listing of the same base for `root` contained it.
fn diff_listed(root: &Path, base: &BaseRef, path: &str, path_env: Option<&str>) -> Result<FileDiff, String> {
    check_base(base)?;
    if !lexically_safe(path) {
        return Err("path is not a repository-relative path".into());
    }
    let (top, file) = {
        let map = listed();
        let (top, files) = map.get(&(root.to_path_buf(), base.clone())).ok_or("list the changes first")?;
        let file = files
            .iter()
            .find(|f| f.path == path || f.orig_path.as_deref() == Some(path))
            .ok_or("path is not among the changed files")?;
        (top.clone(), file.clone())
    };
    file_diff(&top, base, &file, path_env)
}

/// The files that differ between `base.from_rev` and `base.to_rev`.
#[tauri::command]
pub async fn git_compare_changes(state: State<'_, AppState>, roots: State<'_, PanelRoots>, view: Webview, cwd: String, base: BaseRef) -> Result<CompareChanges, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        return remote.panel(&cwd, "git_compare_changes", serde_json::json!({"base": base})).await;
    }
    let root = roots.require_project(view.label(), &cwd)?;
    let path = state.environment().get("PATH").cloned();
    tauri::async_runtime::spawn_blocking(move || list_and_remember(&root, &base, path.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

/// The unified diff of `path` from the last `git_compare_changes` listing of the same base.
#[tauri::command]
pub async fn git_compare_file_diff(state: State<'_, AppState>, roots: State<'_, PanelRoots>, view: Webview, cwd: String, base: BaseRef, path: String) -> Result<FileDiff, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        return remote.panel(&cwd, "git_compare_file_diff", serde_json::json!({"base": base, "path": path})).await;
    }
    let root = roots.require_project(view.label(), &cwd)?;
    let env = state.environment().get("PATH").cloned();
    tauri::async_runtime::spawn_blocking(move || diff_listed(&root, &base, &path, env.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitcompare::fixture::GitFixture;
    use crate::gitcompare::BaseKind;

    #[test]
    fn git_compare_changes_json_matches_the_spec_shape() {
        let changes = CompareChanges {
            base: BaseRef { kind: BaseKind::Local, from_rev: "HEAD".into(), to_rev: WORKTREE.into() },
            files: vec![
                CompareFile { path: "to.ts".into(), orig_path: Some("from.ts".into()), status: "R".into(), added: 1, removed: 2, binary: false, uncounted: false },
                CompareFile { path: "img.png".into(), status: "A".into(), binary: true, ..CompareFile::default() },
                CompareFile { path: "big.log".into(), status: "?".into(), uncounted: true, ..CompareFile::default() },
            ],
            truncated: false,
        };
        let json = serde_json::to_value(&changes).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "base": {"kind": "local", "fromRev": "HEAD", "toRev": "WORKTREE"},
                "files": [
                    {"path": "to.ts", "origPath": "from.ts", "status": "R", "added": 1, "removed": 2, "binary": false},
                    {"path": "img.png", "status": "A", "added": 0, "removed": 0, "binary": true},
                    {"path": "big.log", "status": "?", "added": 0, "removed": 0, "binary": false, "uncounted": true},
                ],
                "truncated": false,
            })
        );
        assert_eq!(serde_json::from_value::<CompareChanges>(json).unwrap(), changes);
    }

    #[test]
    fn git_compare_diff_local_listing_marks_an_untracked_file_over_the_scan_limit_as_uncounted() {
        let fx = GitFixture::builder().untracked().build();
        let big = std::fs::File::create(fx.work_dir().join("big.log")).unwrap();
        big.set_len(UNTRACKED_SCAN + 1).unwrap();
        let (_, got) = list(fx.work_dir(), &local(), None).unwrap();
        assert!(find(&got, "big.log").uncounted, "{:?}", got.files);
        let small = find(&got, "untracked.txt");
        assert!(!small.uncounted && small.added == 1, "{small:?}");
    }

    #[test]
    fn untracked_stats_stops_reading_once_the_budget_is_spent() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), "1\n2\n3\n").unwrap();
        std::fs::write(dir.path().join("b.txt"), "1\n2\n3\n").unwrap();
        std::fs::write(dir.path().join("bin"), b"ab\x00cd").unwrap();
        // Room for one 6-byte file only: the second is listed without a count.
        let mut budget = UntrackedBudget::new(10, std::time::Duration::from_secs(60));
        assert_eq!(untracked_stats(dir.path(), "a.txt", &mut budget), (3, false, false));
        assert_eq!(untracked_stats(dir.path(), "b.txt", &mut budget), (0, false, true));
        // The 5-byte binary file no longer fits in the 4 bytes left, so it is not probed either.
        assert_eq!(untracked_stats(dir.path(), "bin", &mut budget), (0, false, true));
        // An expired deadline reads nothing even with bytes left.
        let mut late = UntrackedBudget::new(1 << 20, std::time::Duration::ZERO);
        assert_eq!(untracked_stats(dir.path(), "a.txt", &mut late), (0, false, true));
        assert_eq!(late.bytes_left, 1 << 20);
        let mut fresh = UntrackedBudget::new(1 << 20, std::time::Duration::from_secs(60));
        assert_eq!(untracked_stats(dir.path(), "bin", &mut fresh), (0, true, false));
        // An empty file is counted (0 lines), not skipped; a file over the per-file scan limit is skipped.
        std::fs::write(dir.path().join("empty"), "").unwrap();
        assert_eq!(untracked_stats(dir.path(), "empty", &mut fresh), (0, false, false));
        let big = std::fs::File::create(dir.path().join("big")).unwrap();
        big.set_len(UNTRACKED_SCAN + 1).unwrap();
        assert_eq!(untracked_stats(dir.path(), "big", &mut fresh), (0, false, true));
    }

    fn base(kind: BaseKind, from: &str, to: &str) -> BaseRef {
        BaseRef { kind, from_rev: from.into(), to_rev: to.into() }
    }

    fn local() -> BaseRef {
        base(BaseKind::Local, "HEAD", WORKTREE)
    }

    fn find<'a>(changes: &'a CompareChanges, path: &str) -> &'a CompareFile {
        changes.files.iter().find(|f| f.path == path).unwrap_or_else(|| panic!("{path} not listed: {:?}", changes.files))
    }

    fn counts(f: &CompareFile) -> (&str, u32, u32, bool) {
        (f.status.as_str(), f.added, f.removed, f.binary)
    }

    #[test]
    fn git_compare_diff_local_lists_every_worktree_state() {
        let fx = GitFixture::builder().all_worktree_states().build();
        let (_, got) = list(fx.work_dir(), &local(), None).unwrap();
        assert!(!got.truncated);
        assert_eq!(got.files.len(), 6, "{:?}", got.files);
        assert_eq!(counts(find(&got, "modified.txt")), ("M", 2, 1, false));
        assert_eq!(counts(find(&got, "image.bin")), ("M", 0, 0, true));
        assert_eq!(counts(find(&got, "deleted.txt")), ("D", 0, 2, false));
        assert_eq!(counts(find(&got, "added.txt")), ("A", 1, 0, false));
        assert_eq!(counts(find(&got, "untracked.txt")), ("?", 1, 0, false));
        let renamed = find(&got, "new_name.txt");
        assert_eq!(counts(renamed), ("R", 0, 0, false));
        assert_eq!(renamed.orig_path.as_deref(), Some("old_name.txt"));
    }

    #[test]
    fn git_compare_diff_branch_lists_commits_and_worktree_against_the_merge_base() {
        let fx = GitFixture::builder().commits_ahead(2).modified().untracked().deleted().build();
        let b = base(BaseKind::Branch, fx.base_sha(), WORKTREE);
        let (_, got) = list(fx.work_dir(), &b, None).unwrap();
        assert_eq!(got.base, b);
        assert_eq!(counts(find(&got, "ahead1.txt")), ("A", 1, 0, false));
        assert_eq!(counts(find(&got, "ahead2.txt")), ("A", 1, 0, false));
        assert_eq!(counts(find(&got, "modified.txt")), ("M", 2, 1, false));
        assert_eq!(counts(find(&got, "deleted.txt")), ("D", 0, 2, false));
        assert_eq!(counts(find(&got, "untracked.txt")), ("?", 1, 0, false));
        assert_eq!(got.files.len(), 5, "{:?}", got.files);
    }

    #[test]
    fn git_compare_diff_pr_lists_two_commits_without_the_worktree() {
        let fx = GitFixture::builder().with_pr_head(7).untracked().modified().build();
        let head = fx.pr_head_sha().unwrap().to_string();
        let b = base(BaseKind::Pr, fx.base_sha(), &head);
        let (_, got) = list(fx.work_dir(), &b, None).unwrap();
        assert_eq!(got.files.len(), 1, "{:?}", got.files);
        assert_eq!(counts(find(&got, "pr.txt")), ("A", 1, 0, false));
        let root = fx.work_dir();
        list_and_remember(root, &b, None).unwrap();
        let d = diff_listed(root, &b, "pr.txt", None).unwrap();
        assert!(d.text.unwrap().contains("+pull request 7"));
    }

    #[test]
    fn git_compare_diff_file_diffs_for_rename_delete_binary_and_untracked() {
        let fx = GitFixture::builder().all_worktree_states().build();
        let root = fx.work_dir();
        list_and_remember(root, &local(), None).unwrap();
        let text = |p: &str| diff_listed(root, &local(), p, None).unwrap();
        assert!(text("modified.txt").text.unwrap().contains("+TWO"));
        assert!(text("deleted.txt").text.unwrap().contains("-to be deleted"));
        assert!(text("untracked.txt").text.unwrap().contains("+not added"));
        let renamed = text("new_name.txt");
        assert_eq!(renamed.status, "R");
        assert!(renamed.text.unwrap().contains("rename to new_name.txt"));
        let bin = text("image.bin");
        assert!(bin.binary && bin.text.is_none());
    }

    #[test]
    fn git_compare_diff_serves_only_paths_of_the_last_listing_of_the_same_base() {
        let fx = GitFixture::builder().commits_ahead(1).modified().build();
        let root = fx.work_dir();
        let a = local();
        let b = base(BaseKind::Branch, fx.base_sha(), WORKTREE);
        assert_eq!(diff_listed(root, &a, "modified.txt", None), Err("list the changes first".to_string()));
        list_and_remember(root, &a, None).unwrap();
        assert!(diff_listed(root, &a, "modified.txt", None).is_ok());
        // Same project, other base: not listed yet, and ahead1.txt is not in the local listing.
        assert!(diff_listed(root, &b, "modified.txt", None).is_err());
        assert!(diff_listed(root, &a, "ahead1.txt", None).is_err());
        list_and_remember(root, &b, None).unwrap();
        assert!(diff_listed(root, &b, "ahead1.txt", None).is_ok());
        // Unlisted, unsafe and unknown paths are refused.
        assert!(diff_listed(root, &a, "README.md", None).is_err());
        assert!(diff_listed(root, &a, "../etc/passwd", None).is_err());
        assert!(diff_listed(root, &a, "/etc/passwd", None).is_err());
    }

    #[test]
    fn git_compare_diff_listing_stops_at_max_changes() {
        let text: String = (0..MAX_CHANGES + 5).map(|i| format!("M\0f{i}\0")).collect();
        let (files, truncated) = parse_name_status(&text, MAX_CHANGES);
        assert_eq!(files.len(), MAX_CHANGES);
        assert!(truncated);
        let exact: String = (0..MAX_CHANGES).map(|i| format!("M\0f{i}\0")).collect();
        let (files, truncated) = parse_name_status(&exact, MAX_CHANGES);
        assert_eq!(files.len(), MAX_CHANGES);
        assert!(!truncated);
    }

    #[test]
    fn git_compare_diff_parses_renames_and_numstat() {
        let (files, _) = parse_name_status("R100\0old.ts\0new.ts\0D\0gone.ts\0A\0img.png\0", 10);
        assert_eq!(files[0].orig_path.as_deref(), Some("old.ts"));
        assert_eq!((files[0].path.as_str(), files[0].status.as_str()), ("new.ts", "R"));
        assert_eq!(files[1].status, "D");
        let stats = parse_numstat("3\t1\t\0old.ts\0new.ts\0-\t-\timg.png\x000\t4\tgone.ts\0");
        assert_eq!(stats["new.ts"], (3, 1, false));
        assert_eq!(stats["img.png"], (0, 0, true));
        assert_eq!(stats["gone.ts"], (0, 4, false));
    }

    #[test]
    fn git_compare_diff_a_diff_over_the_cap_is_too_large() {
        let fx = GitFixture::builder().commits_ahead(1).build();
        let big: String = (0..60_000).map(|i| format!("line number {i} of the big file\n")).collect();
        assert!(big.len() > DIFF_CAP);
        fx.write("big.txt", big.as_bytes());
        fx.write("untracked_big.txt", big.as_bytes());
        fx.git(&["add", "big.txt"]);
        let root = fx.work_dir();
        let b = base(BaseKind::Branch, fx.base_sha(), WORKTREE);
        list_and_remember(root, &b, None).unwrap();
        for path in ["big.txt", "untracked_big.txt"] {
            let d = diff_listed(root, &b, path, None).unwrap();
            assert!(d.too_large && d.text.is_none() && !d.binary, "{path}");
        }
        assert!(diff_listed(root, &b, "ahead1.txt", None).unwrap().text.is_some());
    }

    #[test]
    fn git_compare_diff_local_base_on_an_unborn_head_diffs_against_the_empty_tree() {
        let fx = GitFixture::builder().unborn().build();
        assert!(!fx.has_ref("HEAD"));
        let root = fx.work_dir();
        let got = list_and_remember(root, &local(), None).unwrap();
        assert_eq!(got.base, local());
        assert_eq!(got.files.len(), 2, "{:?}", got.files);
        assert_eq!(counts(find(&got, "added.txt")), ("A", 1, 0, false));
        assert_eq!(counts(find(&got, "untracked.txt")), ("?", 1, 0, false));
        assert!(diff_listed(root, &local(), "added.txt", None).unwrap().text.unwrap().contains("+new and staged"));
        assert!(diff_listed(root, &local(), "untracked.txt", None).unwrap().text.unwrap().contains("+not added"));
    }

    #[test]
    fn git_compare_diff_resolve_unborn_leaves_born_and_pinned_bases_alone() {
        let never = || -> Result<String, String> { panic!("no empty tree needed") };
        assert_eq!(resolve_unborn(&local(), || Ok(true), never).unwrap(), local());
        let pinned = base(BaseKind::Branch, "abc1234", WORKTREE);
        assert_eq!(resolve_unborn(&pinned, || panic!("HEAD not asked"), never).unwrap(), pinned);
        let unborn = resolve_unborn(&local(), || Ok(false), || Ok("4b825dc642cb6eb9a060e54bf8d69288fbee4904".into())).unwrap();
        assert_eq!(unborn.from_rev, "4b825dc642cb6eb9a060e54bf8d69288fbee4904");
        assert_eq!((unborn.kind, unborn.to_rev.as_str()), (BaseKind::Local, WORKTREE));
    }

    #[test]
    fn git_compare_diff_refuses_revisions_that_are_not_hex_or_head() {
        assert!(valid_rev("HEAD", false) && valid_rev("0123456789abcdef0123456789abcdef01234567", false));
        assert!(valid_rev(WORKTREE, true) && !valid_rev(WORKTREE, false));
        for bad in ["--output=x", "main", "HEAD~1", "a..b", "abc", "-1234", "origin/main", ""] {
            assert!(!valid_rev(bad, true), "{bad}");
        }
        let fx = GitFixture::builder().build();
        let evil = base(BaseKind::Local, "--output=owned", WORKTREE);
        assert_eq!(list(fx.work_dir(), &evil, None).unwrap_err(), "invalid revision");
        assert!(!fx.work_dir().join("owned").exists());
    }
}

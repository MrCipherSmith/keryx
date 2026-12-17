//! `git_blame`: who last changed each line of one side of a diff. Lane A4 implements it; spec
//! §5.2, §6 and AC6. On `WORKTREE` blame runs without a revision so git marks uncommitted lines;
//! a file absent from `HEAD` on `WORKTREE` is not blamed at all and every line comes back
//! uncommitted.

use super::WORKTREE;
use crate::bridge::AppState;
use crate::gitinfo::{lexically_safe, run_git};
use crate::panels::PanelRoots;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::io::Read;
use std::path::Path;
use tauri::{Manager, State, Webview};

/// Blame output and a working file larger than this are cut; the lines read so far are returned.
pub(crate) const BLAME_CAP: usize = 8 * 1024 * 1024;
/// The abbreviated commit hash shown in the gutter.
const SHORT_HASH: usize = 7;

/// The last change of one line.
#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameLine {
    pub author: String,
    pub date: String,
    pub commit: String,
    /// `false`: the line is not committed yet ("not committed" in the gutter).
    pub committed: bool,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlameLines {
    /// The side blamed: a revision, or [`super::WORKTREE`].
    pub rev: String,
    /// By line number of that side (JSON object keys are the numbers as strings).
    pub lines: BTreeMap<u32, BlameLine>,
    /// Blame stopped at its time limit; `lines` may be partial or empty.
    pub timed_out: bool,
}

/// Blame of `path` at `rev` (a revision, or `"WORKTREE"` for the working copy).
#[tauri::command]
pub async fn git_blame(state: State<'_, AppState>, roots: State<'_, PanelRoots>, view: Webview, cwd: String, rev: String, path: String) -> Result<BlameLines, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        return remote.panel(&cwd, "git_blame", serde_json::json!({"rev": rev, "path": path})).await;
    }
    let root = roots.require_project(view.label(), &cwd)?;
    let path_env = state.environment().get("PATH").cloned();
    tauri::async_runtime::spawn_blocking(move || blame_in(&root, path_env.as_deref(), &rev, &path))
        .await
        .map_err(|e| e.to_string())?
}

/// Blame of `path` (relative to the repository's top level, as the changes listing reports it)
/// at `rev` in the repository holding `root`. A git timeout is `timed_out`, not an error.
fn blame_in(root: &Path, path_env: Option<&str>, rev: &str, path: &str) -> Result<BlameLines, String> {
    check_args(rev, path)?;
    finish(rev, blame_lines(root, path_env, rev, path))
}

/// The revision and path a blame may be asked for: refused before git or a host sees them.
pub(crate) fn check_args(rev: &str, path: &str) -> Result<(), String> {
    if rev != WORKTREE && !valid_rev(rev) {
        return Err("invalid revision".into());
    }
    if !lexically_safe(path) {
        return Err("invalid path".into());
    }
    Ok(())
}

/// Maps the outcome of a blame run to the answer: the bounded runner's `git timed out` becomes
/// `timedOut: true` with no lines; any other error stays an error.
pub(crate) fn finish(rev: &str, result: Result<BTreeMap<u32, BlameLine>, String>) -> Result<BlameLines, String> {
    match result {
        Ok(lines) => Ok(BlameLines { rev: rev.to_string(), lines, timed_out: false }),
        Err(e) if e == "git timed out" => Ok(BlameLines { rev: rev.to_string(), lines: BTreeMap::new(), timed_out: true }),
        Err(e) => Err(e),
    }
}

/// `HEAD` or a hexadecimal object id: never an option or a ref expression.
fn valid_rev(rev: &str) -> bool {
    rev == "HEAD" || ((4..=64).contains(&rev.len()) && rev.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn blame_lines(root: &Path, path_env: Option<&str>, rev: &str, path: &str) -> Result<BTreeMap<u32, BlameLine>, String> {
    let top = run_git(&["rev-parse", "--show-toplevel"], root, path_env, 16 * 1024)?;
    if !top.status.success() {
        return Err("not a git repository".into());
    }
    let top = std::path::PathBuf::from(top.stdout.trim_end_matches(['\n', '\r']));
    if rev == WORKTREE {
        let spec = format!("HEAD:{path}");
        if !run_git(&["cat-file", "-e", &spec], &top, path_env, 1024)?.status.success() {
            return uncommitted_file(&top, path);
        }
    }
    let mut args = vec!["blame", "--porcelain"];
    if rev != WORKTREE {
        args.push(rev);
    }
    args.extend(["--", path]);
    let out = run_git(&args, &top, path_env, BLAME_CAP)?;
    if !out.status.success() {
        let why = out.stderr.lines().next().unwrap_or("").trim();
        return Err(if why.is_empty() { "git blame failed".into() } else { format!("git blame failed: {why}") });
    }
    Ok(parse_porcelain(&out.stdout))
}

/// A working file git does not track at `HEAD`: every line is uncommitted, with no `git blame`.
fn uncommitted_file(top: &Path, path: &str) -> Result<BTreeMap<u32, BlameLine>, String> {
    let full = top.join(path);
    // A symlink may not lead out of the repository.
    let real = std::fs::canonicalize(&full).map_err(|e| format!("cannot read {path}: {e}"))?;
    let top_real = std::fs::canonicalize(top).map_err(|e| e.to_string())?;
    if !real.starts_with(&top_real) {
        return Err("invalid path".into());
    }
    let mut bytes = Vec::new();
    std::fs::File::open(&real)
        .and_then(|f| f.take(BLAME_CAP as u64).read_to_end(&mut bytes))
        .map_err(|e| format!("cannot read {path}: {e}"))?;
    let text = String::from_utf8_lossy(&bytes);
    Ok((1u32..).zip(text.lines()).map(|(n, _)| (n, uncommitted())).collect())
}

pub(crate) fn uncommitted() -> BlameLine {
    BlameLine { committed: false, ..BlameLine::default() }
}

/// Author, author time and offset of one commit in `git blame --porcelain` output.
#[derive(Default)]
struct CommitMeta {
    author: String,
    time: i64,
    offset: i64,
}

/// Parses `git blame --porcelain`: a header `<sha> <orig> <final> [<count>]` precedes each line,
/// the commit's details follow only its first header, and the line text starts with a tab.
pub(crate) fn parse_porcelain(text: &str) -> BTreeMap<u32, BlameLine> {
    let mut metas: HashMap<&str, CommitMeta> = HashMap::new();
    let mut current: Option<(&str, u32)> = None;
    let mut lines = BTreeMap::new();
    for line in text.lines() {
        if line.starts_with('\t') {
            if let Some((sha, number)) = current.take() {
                let blame = if sha.bytes().all(|b| b == b'0') {
                    uncommitted()
                } else {
                    let meta = metas.get(sha);
                    BlameLine {
                        author: meta.map(|m| m.author.clone()).unwrap_or_default(),
                        date: meta.map(|m| civil_date(m.time + m.offset)).unwrap_or_default(),
                        commit: sha.chars().take(SHORT_HASH).collect(),
                        committed: true,
                    }
                };
                lines.insert(number, blame);
            }
        } else if let Some(header) = parse_header(line) {
            metas.entry(header.0).or_default();
            current = Some(header);
        } else if let Some((sha, _)) = current {
            let Some(meta) = metas.get_mut(sha) else { continue };
            if let Some(v) = line.strip_prefix("author ") {
                meta.author = v.to_string();
            } else if let Some(v) = line.strip_prefix("author-time ") {
                meta.time = v.trim().parse().unwrap_or(0);
            } else if let Some(v) = line.strip_prefix("author-tz ") {
                meta.offset = parse_offset(v.trim());
            }
        }
    }
    lines
}

/// `<sha> <orig line> <final line> [<count>]` -> the sha and the final line number.
fn parse_header(line: &str) -> Option<(&str, u32)> {
    let mut parts = line.split(' ');
    let sha = parts.next()?;
    if !matches!(sha.len(), 40 | 64) || !sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let _orig: u32 = parts.next()?.parse().ok()?;
    let number: u32 = parts.next()?.parse().ok()?;
    Some((sha, number))
}

/// `+0130` / `-0500` -> seconds east of UTC.
fn parse_offset(tz: &str) -> i64 {
    let (sign, digits) = match tz.as_bytes().first() {
        Some(b'-') => (-1, &tz[1..]),
        Some(b'+') => (1, &tz[1..]),
        _ => (1, tz),
    };
    let n: i64 = digits.parse().unwrap_or(0);
    sign * ((n / 100) * 3600 + (n % 100) * 60)
}

/// Unix seconds (already shifted to the author's zone) -> `YYYY-MM-DD`.
fn civil_date(secs: i64) -> String {
    let z = secs.div_euclid(86_400) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitcompare::fixture::GitFixture;

    fn blame(fx: &GitFixture, rev: &str, path: &str) -> BlameLines {
        blame_in(fx.work_dir(), None, rev, path).expect("blame")
    }

    fn short(sha: &str) -> String {
        sha[..SHORT_HASH].to_string()
    }

    #[test]
    fn git_blame_json_keys_lines_by_number() {
        let line = BlameLine { author: "Ann".into(), date: "2026-12-16".into(), commit: "1a2b3c4".into(), committed: true };
        let blame = BlameLines { rev: "WORKTREE".into(), lines: BTreeMap::from([(9, line)]), timed_out: false };
        let json = serde_json::to_value(&blame).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "rev": "WORKTREE",
                "lines": {"9": {"author": "Ann", "date": "2026-12-16", "commit": "1a2b3c4", "committed": true}},
                "timedOut": false,
            })
        );
        // The SSH path deserializes the host's JSON back into the type.
        assert_eq!(serde_json::from_value::<BlameLines>(json).unwrap(), blame);
    }

    #[test]
    fn git_blame_gives_author_and_date_per_old_side_line() {
        let fx = GitFixture::builder().build();
        let out = blame(&fx, fx.base_sha(), "modified.txt");
        assert!(!out.timed_out);
        assert_eq!(out.rev, fx.base_sha());
        assert_eq!(out.lines.len(), 3);
        for line in out.lines.values() {
            assert_eq!(line.author, "Fixture Author");
            assert_eq!(line.date, "2024-01-01");
            assert_eq!(line.commit, short(fx.base_sha()));
            assert!(line.committed);
        }
        let head = blame(&fx, "HEAD", "modified.txt");
        assert_eq!(head.lines, out.lines);
    }

    #[test]
    fn git_blame_worktree_marks_uncommitted_added_lines() {
        let fx = GitFixture::builder().modified().build();
        let out = blame(&fx, WORKTREE, "modified.txt");
        assert_eq!(out.rev, WORKTREE);
        // Working copy: one / TWO / three / four against the committed one / two / three.
        assert_eq!(out.lines.len(), 4);
        for n in [1, 3] {
            let line = &out.lines[&n];
            assert!(line.committed, "line {n}");
            assert_eq!(line.commit, short(fx.base_sha()));
            assert_eq!(line.author, "Fixture Author");
        }
        for n in [2, 4] {
            let line = &out.lines[&n];
            assert!(!line.committed, "line {n}");
            assert!(line.commit.is_empty() && line.author.is_empty() && line.date.is_empty());
        }
    }

    #[test]
    fn git_blame_untracked_and_staged_new_files_are_all_uncommitted() {
        let fx = GitFixture::builder().untracked().added().build();
        fx.write("untracked.txt", b"a\nb\nc");
        for path in ["untracked.txt", "added.txt"] {
            let out = blame(&fx, WORKTREE, path);
            assert!(!out.timed_out);
            assert!(!out.lines.is_empty(), "{path}");
            assert!(out.lines.values().all(|l| !l.committed && l.commit.is_empty()), "{path}");
        }
        assert_eq!(blame(&fx, WORKTREE, "untracked.txt").lines.keys().copied().collect::<Vec<_>>(), vec![1, 2, 3]);
        // `git blame` itself would fail on an untracked file: it was not called.
        assert!(run_git(&["blame", "--porcelain", "--", "untracked.txt"], fx.work_dir(), None, 1024).unwrap().status.code() != Some(0));
    }

    #[test]
    fn git_blame_file_added_in_a_committed_commit_gets_real_blame() {
        let fx = GitFixture::builder().commits_ahead(1).build();
        let head = fx.rev("HEAD");
        for rev in [WORKTREE, "HEAD", head.as_str()] {
            let out = blame(&fx, rev, "ahead1.txt");
            assert_eq!(out.lines.len(), 1, "{rev}");
            let line = &out.lines[&1];
            assert!(line.committed, "{rev}");
            assert_eq!(line.commit, short(&head));
            assert_eq!(line.author, "Fixture Author");
        }
    }

    #[test]
    fn git_blame_maps_a_git_timeout_to_timed_out() {
        let out = finish(WORKTREE, Err("git timed out".into())).expect("not an error");
        assert_eq!(out, BlameLines { rev: WORKTREE.into(), lines: BTreeMap::new(), timed_out: true });
        assert_eq!(finish("HEAD", Err("git blame failed".into())), Err("git blame failed".into()));
        assert!(!finish("HEAD", Ok(BTreeMap::new())).unwrap().timed_out);
    }

    #[test]
    fn git_blame_rejects_unsafe_input() {
        let fx = GitFixture::builder().build();
        assert!(blame_in(fx.work_dir(), None, "--contents=x", "README.md").is_err());
        assert!(blame_in(fx.work_dir(), None, "main", "README.md").is_err());
        assert!(blame_in(fx.work_dir(), None, "HEAD", "../README.md").is_err());
        assert!(blame_in(fx.work_dir(), None, "HEAD", "/etc/passwd").is_err());
        assert!(blame_in(fx.work_dir(), None, "HEAD", "").is_err());
    }

    #[test]
    fn git_blame_formats_dates_in_the_author_zone() {
        assert_eq!(civil_date(0), "1970-01-01");
        assert_eq!(civil_date(1_704_067_200), "2024-01-01");
        assert_eq!(civil_date(1_704_067_200 + parse_offset("-0100")), "2023-12-31");
        assert_eq!(civil_date(1_709_164_800), "2024-02-29");
        assert_eq!(parse_offset("+0530"), 19_800);
    }
}

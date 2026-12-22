//! `git_compare_bases`: the bases the project can be compared against, and the one rule R2
//! suggests (local → branch → pr → none). Spec §5.2, §6, D2.
//!
//! The logic is [`compare_bases`], a function of two sources: one git call in the checkout and the
//! pull request linked to its branch. The Tauri command feeds it `gitinfo::run_git` and
//! `gh pr view` in the project folder; the tests feed it a fixture repository and a fake PR.
//! Every read goes through the checkout itself (`HEAD`, `@{upstream}`, `refs/remotes/origin/*`),
//! so a linked worktree, whose git dir differs from the common one, takes the same path.

use super::BaseKind;
use crate::bridge::AppState;
use crate::child;
use crate::gitinfo::{parse_changes, run_git};
use crate::locator;
use crate::panels::PanelRoots;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::Path;
use std::process::Command;
use std::time::Duration;
use tauri::{Manager, State, Webview};

/// Base "Local": uncommitted changes against `HEAD`.
#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalBase {
    pub available: bool,
    /// Changed files, untracked ones included.
    pub changed: u32,
}

/// Base "Branch": the merge-base with the upstream (or `origin/HEAD`, D2) against the working tree.
#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchBase {
    pub available: bool,
    /// The ref compared against: the upstream, or `origin/HEAD` without one.
    pub upstream: Option<String>,
    /// Commits of `HEAD` not in that ref.
    pub ahead: u32,
    pub merge_base: Option<String>,
    /// Why the base is unavailable, when it is (beyond spec §6; additive).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

/// Base "PR": the linked pull request's merge-base against its head commit.
#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrBase {
    pub available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub number: Option<u64>,
    /// `headRefOid` from `gh pr view`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_rev: Option<String>,
    /// `baseRefName` from `gh pr view`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_ref: Option<String>,
    /// The merge-base of the base tip and the head commit: the old side of the PR diff. The base tip
    /// is `baseRefOid` from `gh` when that commit is local, else `origin/<baseRef>`.
    /// Absent while the head is missing locally (beyond spec §6; additive).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merge_base: Option<String>,
    /// The head commit is not in the local repository: no diff, a fetch is offered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_missing_locally: Option<bool>,
    /// The head commit is present but differs from the local `HEAD`: the diff carries a divergence mark.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub differs_from_local_head: Option<bool>,
    /// `true`: `gh` reports a base tip that is not in the local repository, so `merge_base` comes from
    /// the local `origin/<baseRef>`, which may be behind it and list base-branch commits as PR changes;
    /// the diff carries a staleness mark. `false`: computed against the reported tip. Absent when
    /// `gh` did not report one (beyond spec §6; additive).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base_stale: Option<bool>,
    /// Why the base is unavailable, e.g. `gh` missing or signed out (beyond spec §6; additive).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareBases {
    /// The choice of rule R2: local → branch → pr → `None`.
    pub suggested: Option<BaseKind>,
    pub local: LocalBase,
    pub branch: BranchBase,
    pub pr: PrBase,
}

/// One git call in the checkout: `Ok(Some(stdout))` on exit 0, `Ok(None)` on a non-zero exit (an
/// absent ref, no common ancestor), `Err` when git could not run or timed out.
pub(crate) type GitRead = Result<Option<String>, String>;

/// The open pull request `gh pr view --json number,headRefOid,baseRefOid,baseRefName,state` links to the branch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LinkedPr {
    pub number: u64,
    /// Lower-case hex object id of the head commit.
    pub head_oid: String,
    /// The branch the PR merges into, e.g. `main`.
    pub base_ref: String,
    /// Lower-case hex object id of the base branch tip as `gh` knows it, when it reported one.
    pub base_oid: Option<String>,
}

/// What the PR source answered. It is asked on every `git_compare_bases`, so the head and base
/// are re-read before the PR base is shown (spec §7).
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum PrLookup {
    Linked(LinkedPr),
    /// The branch has no pull request.
    NotLinked,
    /// The branch's pull request is no longer open: `"merged"` or `"closed"`. Like the composer
    /// footer, only an open PR is a base.
    NotOpen(&'static str),
    /// `gh` is missing, signed out, timed out or failed: the reason is shown.
    Unavailable(String),
}

const NO_PR: &str = "no pull request is linked to this branch";
const DETACHED: &str = "HEAD is detached: there is no branch to find a pull request for";
const NO_COMMITS: &str = "the branch has no commits yet";
const NO_UPSTREAM: &str = "the branch has no upstream and origin/HEAD is not set";
const GH_MISSING: &str = "gh is not installed";
/// The `gh pr view --json` fields `parse_pr_view` reads, asked for by the local and the SSH runner alike.
pub(crate) const PR_VIEW_FIELDS: &str = "number,headRefOid,baseRefOid,baseRefName,state";
const GH_SIGNED_OUT: &str = "gh is not signed in: run `gh auth login`";
/// The same deadline the composer footer gives `gh` (`pullrequest.rs`).
const GH_DEADLINE: Duration = Duration::from_secs(8);
const GH_OUTPUT_CAP: usize = 64 * 1024;
/// Output cap of one git read. A status listing cut here only lowers `changed`, which
/// `MAX_CHANGES` bounds anyway.
const READ_CAP: usize = 1024 * 1024;
/// Characters of a `gh` error line kept in a reason.
const REASON_CAP: usize = 200;

/// The bases of the checkout `git` runs in. `pr` is asked only when `HEAD` is on a branch.
pub(crate) fn compare_bases(
    mut git: impl FnMut(&[&str]) -> GitRead,
    pr: impl FnOnce() -> PrLookup,
) -> Result<CompareBases, String> {
    if git(&["rev-parse", "--git-dir"])?.is_none() {
        return Err("not a git repository".into());
    }
    let head = git(&["rev-parse", "--verify", "-q", "HEAD"])?.map(|s| s.trim().to_owned());
    // `symbolic-ref` fails only on a detached HEAD; an unborn branch still names its ref.
    let detached = git(&["symbolic-ref", "-q", "HEAD"])?.is_none();
    let local = local_base(&mut git)?;
    let branch = if head.is_some() { branch_base(&mut git)? } else { unavailable_branch(NO_COMMITS) };
    let pr = if detached { unavailable_pr(DETACHED.into()) } else { pr_base(&mut git, head.as_deref(), pr())? };
    Ok(CompareBases { suggested: suggest(&local, &branch, &pr), local, branch, pr })
}

/// Rule R2: local edits first, then commits ahead of the branch's base, then the linked PR.
pub(crate) fn suggest(local: &LocalBase, branch: &BranchBase, pr: &PrBase) -> Option<BaseKind> {
    if local.available && local.changed > 0 {
        Some(BaseKind::Local)
    } else if branch.available && branch.ahead > 0 {
        Some(BaseKind::Branch)
    } else if pr.available {
        Some(BaseKind::Pr)
    } else {
        None
    }
}

/// Staged, unstaged and untracked files, counted as `git_changes` lists them.
fn local_base(git: &mut impl FnMut(&[&str]) -> GitRead) -> Result<LocalBase, String> {
    let status = git(&["status", "--porcelain=v2", "-z", "--untracked-files=all"])?.ok_or("git status failed")?;
    let changed = u32::try_from(parse_changes(&status).files.len()).unwrap_or(u32::MAX);
    Ok(LocalBase { available: true, changed })
}

fn branch_base(git: &mut impl FnMut(&[&str]) -> GitRead) -> Result<BranchBase, String> {
    let Some((label, target)) = branch_target(git)? else {
        return Ok(unavailable_branch(NO_UPSTREAM));
    };
    let Some(merge_base) = git(&["merge-base", "HEAD", target])? else {
        let reason = format!("HEAD shares no history with {label}");
        return Ok(BranchBase { upstream: Some(label), reason: Some(reason), ..BranchBase::default() });
    };
    let range = format!("{target}..HEAD");
    let count = git(&["rev-list", "--count", range.as_str()])?.ok_or_else(|| format!("git rev-list {range} failed"))?;
    let count = count.trim();
    let ahead = count.parse().map_err(|_| format!("unexpected git rev-list output: {count}"))?;
    Ok(BranchBase { available: true, upstream: Some(label), ahead, merge_base: Some(merge_base.trim().to_owned()), reason: None })
}

/// The ref the branch compares against, as `(label, revision)`: its upstream, else `origin/HEAD`
/// (D2). A detached HEAD or an upstream whose remote branch is gone has no `@{upstream}`.
fn branch_target(git: &mut impl FnMut(&[&str]) -> GitRead) -> Result<Option<(String, &'static str)>, String> {
    if let Some(name) = git(&["rev-parse", "--abbrev-ref", "@{upstream}"])? {
        let name = name.trim();
        if !name.is_empty() {
            return Ok(Some((name.to_owned(), "@{upstream}")));
        }
    }
    if git(&["rev-parse", "--verify", "-q", "refs/remotes/origin/HEAD"])?.is_some() {
        return Ok(Some(("origin/HEAD".to_owned(), "refs/remotes/origin/HEAD")));
    }
    Ok(None)
}

fn pr_base(git: &mut impl FnMut(&[&str]) -> GitRead, head: Option<&str>, lookup: PrLookup) -> Result<PrBase, String> {
    let LinkedPr { number, head_oid, base_ref, base_oid } = match lookup {
        PrLookup::Linked(linked) => linked,
        PrLookup::NotLinked => return Ok(unavailable_pr(NO_PR.into())),
        PrLookup::NotOpen(state) => return Ok(unavailable_pr(format!("the linked pull request is {state}"))),
        PrLookup::Unavailable(reason) => return Ok(unavailable_pr(reason)),
    };
    let mut base = PrBase {
        number: Some(number),
        head_rev: Some(head_oid.clone()),
        base_ref: Some(base_ref.clone()),
        ..PrBase::default()
    };
    let head_commit = format!("{head_oid}^{{commit}}");
    if git(&["cat-file", "-e", head_commit.as_str()])?.is_none() {
        // Linked but not fetched: the base is offered with a Fetch action instead of a diff.
        base.available = true;
        base.head_missing_locally = Some(true);
        return Ok(base);
    }
    base.head_missing_locally = Some(false);
    base.differs_from_local_head = Some(!head.is_some_and(|h| h.eq_ignore_ascii_case(&head_oid)));
    // The base tip gh reports is what GitHub diffs against; the local `origin/<baseRef>` may be behind
    // it. Use the reported tip when it is local, else fall back to the ref and mark the result stale.
    let reported = match base_oid.as_deref() {
        Some(oid) => git(&["cat-file", "-e", format!("{oid}^{{commit}}").as_str()])?.is_some(),
        None => false,
    };
    let base_commit = format!("refs/remotes/origin/{base_ref}^{{commit}}");
    let target = match base_oid.as_deref().filter(|_| reported) {
        Some(oid) => {
            base.base_stale = Some(false);
            oid.to_owned()
        }
        None => {
            if git(&["rev-parse", "--verify", "-q", base_commit.as_str()])?.is_none() {
                base.reason = Some(format!("origin/{base_ref} is not in the local repository; run `git fetch origin {base_ref}` to compare"));
                return Ok(base);
            }
            base.base_stale = base_oid.is_some().then_some(true);
            base_commit
        }
    };
    let Some(merge_base) = git(&["merge-base", target.as_str(), head_oid.as_str()])? else {
        base.reason = Some(format!("the pull request head shares no history with origin/{base_ref}"));
        return Ok(base);
    };
    base.available = true;
    base.merge_base = Some(merge_base.trim().to_owned());
    Ok(base)
}

fn unavailable_branch(reason: &str) -> BranchBase {
    BranchBase { reason: Some(reason.into()), ..BranchBase::default() }
}

fn unavailable_pr(reason: String) -> PrBase {
    PrBase { reason: Some(reason), ..PrBase::default() }
}

/// Parses `gh pr view --json number,headRefOid,baseRefOid,baseRefName,state`: an open PR is `Linked`, a
/// merged or closed one `NotOpen`. An unknown state, or values that would not be safe to hand to
/// git (an object id that is not hex, a branch name git refuses), yield `None`.
pub(crate) fn parse_pr_view(json: &str) -> Option<PrLookup> {
    let v: Value = serde_json::from_str(json).ok()?;
    match v.get("state")?.as_str()? {
        "OPEN" => {}
        "MERGED" => return Some(PrLookup::NotOpen("merged")),
        "CLOSED" => return Some(PrLookup::NotOpen("closed")),
        _ => return None,
    }
    let number = v.get("number")?.as_u64()?;
    let head_oid = v.get("headRefOid")?.as_str()?.to_ascii_lowercase();
    let base_ref = v.get("baseRefName")?.as_str()?.to_owned();
    let base_oid = v.get("baseRefOid").and_then(Value::as_str).map(str::to_ascii_lowercase).filter(|o| is_object_id(o));
    (is_object_id(&head_oid) && is_branch_name(&base_ref)).then_some(PrLookup::Linked(LinkedPr { number, head_oid, base_ref, base_oid }))
}

/// Turns one `gh pr view` run into a lookup: no PR for the branch, signed out, or another failure.
pub(crate) fn classify_pr_view(success: bool, stdout: &str, stderr: &str) -> PrLookup {
    if success {
        return parse_pr_view(stdout).unwrap_or_else(|| PrLookup::Unavailable("gh pr view returned an unexpected answer".into()));
    }
    let lower = stderr.to_ascii_lowercase();
    if lower.contains("no pull requests found") {
        return PrLookup::NotLinked;
    }
    if lower.contains("gh auth login") || lower.contains("not logged in") || lower.contains("authentication") {
        return PrLookup::Unavailable(GH_SIGNED_OUT.into());
    }
    let line: String = stderr.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("no message").chars().take(REASON_CAP).collect();
    PrLookup::Unavailable(format!("gh pr view failed: {line}"))
}

fn is_object_id(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && s.bytes().all(|b| b.is_ascii_hexdigit())
}

/// A branch name safe to place under `refs/remotes/origin/`: a subset of `git check-ref-format`.
fn is_branch_name(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with(['-', '/', '.'])
        && !s.ends_with(['/', '.'])
        && !s.ends_with(".lock")
        && !s.contains("..")
        && !s.contains("//")
        && !s.contains("@{")
        && !s.bytes().any(|b| b.is_ascii_control() || b" ~^:?*[\\".contains(&b))
}

/// The linked PR of `dir`'s branch through `gh`, run as the composer footer runs it (`pullrequest.rs`).
fn gh_pr_lookup(dir: &Path, path_env: Option<&str>) -> PrLookup {
    let Some(bin) = locator::which("gh", path_env.map(std::ffi::OsStr::new)) else {
        return PrLookup::Unavailable(GH_MISSING.into());
    };
    let mut cmd = Command::new(bin);
    cmd.args(["pr", "view", "--json", PR_VIEW_FIELDS])
        .current_dir(dir)
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("NO_COLOR", "1");
    if let Some(p) = path_env {
        cmd.env("PATH", p);
    }
    match child::run_bounded(cmd, GH_DEADLINE, GH_OUTPUT_CAP) {
        Ok(out) => classify_pr_view(out.status.success(), &out.stdout, &out.stderr),
        Err(child::RunError::Timeout) => PrLookup::Unavailable("gh timed out".into()),
        Err(child::RunError::Spawn(e) | child::RunError::Wait(e)) => PrLookup::Unavailable(format!("gh could not run: {e}")),
    }
}

/// One bounded git read in `dir` (`GIT_TIMEOUT`, no optional locks).
fn local_git(args: &[&str], dir: &Path, path_env: Option<&str>) -> GitRead {
    let out = run_git(args, dir, path_env, READ_CAP)?;
    Ok(out.status.success().then_some(out.stdout))
}

fn read_bases(dir: &Path, path_env: Option<&str>) -> Result<CompareBases, String> {
    compare_bases(|args| local_git(args, dir, path_env), || gh_pr_lookup(dir, path_env))
}

/// The bases `cwd` can be compared against.
#[tauri::command]
pub async fn git_compare_bases(state: State<'_, AppState>, roots: State<'_, PanelRoots>, view: Webview, cwd: String) -> Result<CompareBases, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        return remote.panel(&cwd, "git_compare_bases", serde_json::json!({})).await;
    }
    let root = roots.require_project(view.label(), &cwd)?;
    let path = state.environment().get("PATH").cloned();
    tauri::async_runtime::spawn_blocking(move || read_bases(&root, path.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitcompare::fixture::GitFixture;

    fn bases(dir: &Path, pr: impl FnOnce() -> PrLookup) -> CompareBases {
        compare_bases(|args| local_git(args, dir, None), pr).expect("git_compare_bases")
    }

    fn no_pr() -> PrLookup {
        PrLookup::NotLinked
    }

    fn never() -> PrLookup {
        panic!("the PR source must not be asked on a detached HEAD or outside a repository")
    }

    fn linked(number: u64, head: &str, base: &str) -> impl FnOnce() -> PrLookup {
        linked_tip(number, head, base, None)
    }

    fn linked_tip(number: u64, head: &str, base: &str, tip: Option<&str>) -> impl FnOnce() -> PrLookup {
        let pr = LinkedPr { number, head_oid: head.to_owned(), base_ref: base.to_owned(), base_oid: tip.map(str::to_owned) };
        move || PrLookup::Linked(pr)
    }

    #[test]
    fn git_compare_bases_json_matches_the_spec_shape() {
        let bases = CompareBases {
            suggested: Some(BaseKind::Local),
            local: LocalBase { available: true, changed: 3 },
            branch: BranchBase { available: true, upstream: Some("origin/feat".into()), ahead: 2, merge_base: Some("1a2b3c4".into()), reason: None },
            pr: PrBase { available: false, reason: Some("gh is not installed".into()), ..PrBase::default() },
        };
        let json = serde_json::to_value(&bases).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "suggested": "local",
                "local": {"available": true, "changed": 3},
                "branch": {"available": true, "upstream": "origin/feat", "ahead": 2, "mergeBase": "1a2b3c4"},
                "pr": {"available": false, "reason": "gh is not installed"},
            })
        );
        assert_eq!(serde_json::from_value::<CompareBases>(json).unwrap(), bases);
        let none = serde_json::to_value(CompareBases::default()).unwrap();
        assert_eq!(none["suggested"], serde_json::Value::Null);
        assert_eq!(none["branch"]["upstream"], serde_json::Value::Null);
    }

    // AC2: local edits + two commits ahead → local with ahead 2; committed → branch.
    #[test]
    fn git_compare_bases_local_edits_and_two_ahead_suggest_local_then_branch() {
        let fx = GitFixture::builder().commits_ahead(2).modified().build();
        let before = bases(fx.work_dir(), no_pr);
        assert_eq!(before.suggested, Some(BaseKind::Local));
        assert_eq!(before.local, LocalBase { available: true, changed: 1 });
        assert_eq!(
            before.branch,
            BranchBase { available: true, upstream: Some("origin/main".into()), ahead: 2, merge_base: Some(fx.base_sha().into()), reason: None }
        );
        assert_eq!(before.pr, PrBase { reason: Some(NO_PR.into()), ..PrBase::default() });

        fx.commit_all("commit the edits");
        let after = bases(fx.work_dir(), no_pr);
        assert_eq!(after.suggested, Some(BaseKind::Branch));
        assert_eq!(after.local, LocalBase { available: true, changed: 0 });
        assert_eq!(after.branch.ahead, 3);
        assert_eq!(after.branch.merge_base.as_deref(), Some(fx.base_sha()));
    }

    #[test]
    fn git_compare_bases_counts_staged_unstaged_and_untracked_files() {
        let fx = GitFixture::builder().all_worktree_states().build();
        let b = bases(fx.work_dir(), no_pr);
        // modified, binary, deleted, renamed (one entry), added, untracked
        assert_eq!(b.local, LocalBase { available: true, changed: 6 });
        assert_eq!(b.suggested, Some(BaseKind::Local));
    }

    // AC2, D2: no upstream → origin/HEAD.
    #[test]
    fn git_compare_bases_without_upstream_falls_back_to_origin_head() {
        let fx = GitFixture::builder().commits_ahead(2).with_origin_head().build();
        fx.git(&["branch", "--unset-upstream"]);
        let b = bases(fx.work_dir(), no_pr);
        assert_eq!(
            b.branch,
            BranchBase { available: true, upstream: Some("origin/HEAD".into()), ahead: 2, merge_base: Some(fx.base_sha().into()), reason: None }
        );
        assert_eq!(b.suggested, Some(BaseKind::Branch));
    }

    // AC2, D2: neither upstream nor origin/HEAD → branch unavailable.
    #[test]
    fn git_compare_bases_without_upstream_or_origin_head_branch_is_unavailable() {
        let fx = GitFixture::builder().commits_ahead(2).build();
        fx.git(&["branch", "--unset-upstream"]);
        let b = bases(fx.work_dir(), no_pr);
        assert_eq!(b.branch, BranchBase { reason: Some(NO_UPSTREAM.into()), ..BranchBase::default() });
        assert_eq!(b.suggested, None);
    }

    #[test]
    fn git_compare_bases_suggests_nothing_on_a_clean_branch_without_pr() {
        let fx = GitFixture::builder().build();
        let b = bases(fx.work_dir(), no_pr);
        assert_eq!(b.suggested, None);
        assert_eq!(b.local, LocalBase { available: true, changed: 0 });
        assert_eq!(
            b.branch,
            BranchBase { available: true, upstream: Some("origin/main".into()), ahead: 0, merge_base: Some(fx.base_sha().into()), reason: None }
        );
        assert!(!b.pr.available);
    }

    // AC3: head present, different from HEAD → differsFromLocalHead; PR suggested last.
    #[test]
    fn git_compare_bases_pr_head_present_but_different_from_local_head() {
        let fx = GitFixture::builder().with_pr_head(7).build();
        let head = fx.pr_head_sha().expect("pr head").to_owned();
        let b = bases(fx.work_dir(), linked(7, &head, "main"));
        assert_eq!(
            b.pr,
            PrBase {
                available: true,
                number: Some(7),
                head_rev: Some(head.clone()),
                base_ref: Some("main".into()),
                merge_base: Some(fx.base_sha().into()),
                head_missing_locally: Some(false),
                differs_from_local_head: Some(true),
                base_stale: None,
                reason: None,
            }
        );
        assert_eq!(b.suggested, Some(BaseKind::Pr));
        let json = serde_json::to_value(&b.pr).unwrap();
        assert_eq!(json["mergeBase"], fx.base_sha());
        assert_eq!(json["headMissingLocally"], false);
        assert_eq!(json["differsFromLocalHead"], true);
    }

    #[test]
    fn git_compare_bases_pr_head_equal_to_local_head_does_not_differ() {
        let fx = GitFixture::builder().commits_ahead(1).build();
        let head = fx.rev("HEAD");
        let b = bases(fx.work_dir(), linked(3, &head, "main"));
        assert_eq!(b.pr.differs_from_local_head, Some(false));
        assert_eq!(b.pr.merge_base.as_deref(), Some(fx.base_sha()));
        // Commits ahead outrank the PR.
        assert_eq!(b.suggested, Some(BaseKind::Branch));
    }

    // AC3: head absent locally → headMissingLocally, no merge-base; re-read after a fetch.
    #[test]
    fn git_compare_bases_pr_head_missing_locally_until_fetched() {
        let fx = GitFixture::builder().build();
        let origin = fx.origin_dir().to_path_buf();
        // A commit that exists only on the origin.
        let tree = fx.git_in(&origin, &["rev-parse", "main^{tree}"]).trim().to_owned();
        let remote_only = fx.git_in(&origin, &["commit-tree", tree.as_str(), "-p", "main", "-m", "remote only"]).trim().to_owned();
        assert!(!fx.has_ref(&format!("{remote_only}^{{commit}}")));

        let missing = bases(fx.work_dir(), linked(9, &remote_only, "main"));
        assert_eq!(
            missing.pr,
            PrBase {
                available: true,
                number: Some(9),
                head_rev: Some(remote_only.clone()),
                base_ref: Some("main".into()),
                head_missing_locally: Some(true),
                ..PrBase::default()
            }
        );
        assert_eq!(missing.suggested, Some(BaseKind::Pr));

        fx.git_in(&origin, &["update-ref", "refs/pull/9/head", remote_only.as_str()]);
        fx.git(&["fetch", "-q", "origin", "refs/pull/9/head"]);
        let fetched = bases(fx.work_dir(), linked(9, &remote_only, "main"));
        assert_eq!(fetched.pr.head_missing_locally, Some(false));
        assert_eq!(fetched.pr.differs_from_local_head, Some(true));
        assert_eq!(fetched.pr.merge_base.as_deref(), Some(fx.base_sha()));
        assert!(fetched.pr.available);
    }

    #[test]
    fn git_compare_bases_pr_base_ref_missing_locally_is_unavailable() {
        let fx = GitFixture::builder().with_pr_head(4).build();
        let head = fx.pr_head_sha().expect("pr head").to_owned();
        let b = bases(fx.work_dir(), linked(4, &head, "release"));
        assert!(!b.pr.available);
        assert_eq!((b.pr.number, b.pr.head_missing_locally), (Some(4), Some(false)));
        assert!(b.pr.reason.as_deref().unwrap_or_default().contains("origin/release"), "{:?}", b.pr.reason);
        assert_eq!(b.suggested, None);
    }

    // A stale local origin/<base> must not set the PR's old side: gh's base tip wins when it is local.
    #[test]
    fn git_compare_bases_pr_merge_base_uses_the_reported_base_tip_over_a_stale_origin_ref() {
        let fx = GitFixture::builder().build();
        let origin = fx.origin_dir().to_path_buf();
        let tree = fx.git_in(&origin, &["rev-parse", "main^{tree}"]).trim().to_owned();
        // The base branch moved on at the origin; the PR forks from the moved tip.
        let moved = fx.git_in(&origin, &["commit-tree", tree.as_str(), "-p", "main", "-m", "base moved"]).trim().to_owned();
        let head = fx.git_in(&origin, &["commit-tree", tree.as_str(), "-p", moved.as_str(), "-m", "pr head"]).trim().to_owned();
        fx.git_in(&origin, &["update-ref", "refs/heads/main", moved.as_str()]);
        fx.git_in(&origin, &["update-ref", "refs/pull/9/head", head.as_str()]);
        fx.git(&["fetch", "-q", "origin", "refs/pull/9/head"]);
        assert_eq!(fx.rev("refs/remotes/origin/main"), fx.base_sha(), "origin/main stays behind");

        let b = bases(fx.work_dir(), linked_tip(9, &head, "main", Some(&moved)));
        assert!(b.pr.available);
        assert_eq!(b.pr.merge_base.as_deref(), Some(moved.as_str()));
        assert_eq!(b.pr.base_stale, Some(false));
        assert_eq!(serde_json::to_value(&b.pr).unwrap()["baseStale"], false);
    }

    // The reported base tip is not local: fall back to origin/<base> and mark the result stale.
    #[test]
    fn git_compare_bases_pr_marks_a_stale_base_when_the_reported_tip_is_not_local() {
        let fx = GitFixture::builder().with_pr_head(6).build();
        let head = fx.pr_head_sha().expect("pr head").to_owned();
        let origin = fx.origin_dir().to_path_buf();
        let tree = fx.git_in(&origin, &["rev-parse", "main^{tree}"]).trim().to_owned();
        let tip = fx.git_in(&origin, &["commit-tree", tree.as_str(), "-p", "main", "-m", "unfetched base tip"]).trim().to_owned();
        assert!(!fx.has_ref(&format!("{tip}^{{commit}}")));

        let b = bases(fx.work_dir(), linked_tip(6, &head, "main", Some(&tip)));
        assert!(b.pr.available);
        assert_eq!(b.pr.merge_base.as_deref(), Some(fx.base_sha()));
        assert_eq!(b.pr.base_stale, Some(true));
        assert_eq!(serde_json::to_value(&b.pr).unwrap()["baseStale"], true);
        // No reported tip: nothing to compare with, so no mark.
        assert_eq!(bases(fx.work_dir(), linked(6, &head, "main")).pr.base_stale, None);
    }

    // Owner decision 2026-12-16: only an open PR is a base; a merged or closed one is a quiet "no PR".
    #[test]
    fn git_compare_bases_merged_or_closed_pr_is_not_a_base() {
        let fx = GitFixture::builder().with_pr_head(5).build();
        for state in ["merged", "closed"] {
            let b = bases(fx.work_dir(), || PrLookup::NotOpen(state));
            assert_eq!(b.pr, PrBase { reason: Some(format!("the linked pull request is {state}")), ..PrBase::default() });
            assert_eq!(b.suggested, None, "{state}");
        }
    }

    // AC3a (local side): gh missing leaves Local and Branch working.
    #[test]
    fn git_compare_bases_unavailable_gh_keeps_local_and_branch() {
        let fx = GitFixture::builder().commits_ahead(1).untracked().build();
        let b = bases(fx.work_dir(), || PrLookup::Unavailable(GH_MISSING.into()));
        assert_eq!(b.pr, PrBase { reason: Some(GH_MISSING.into()), ..PrBase::default() });
        assert_eq!(b.local, LocalBase { available: true, changed: 1 });
        assert!(b.branch.available);
        assert_eq!(b.suggested, Some(BaseKind::Local));
    }

    #[test]
    fn git_compare_bases_detached_head_uses_origin_head_and_skips_the_pr() {
        let fx = GitFixture::builder().commits_ahead(2).with_origin_head().build();
        fx.git(&["checkout", "-q", "--detach"]);
        let b = bases(fx.work_dir(), never);
        assert_eq!(
            b.branch,
            BranchBase { available: true, upstream: Some("origin/HEAD".into()), ahead: 2, merge_base: Some(fx.base_sha().into()), reason: None }
        );
        assert_eq!(b.pr, PrBase { reason: Some(DETACHED.into()), ..PrBase::default() });
        assert_eq!(b.suggested, Some(BaseKind::Branch));

        fx.git(&["remote", "set-head", "origin", "-d"]);
        let without = bases(fx.work_dir(), never);
        assert_eq!(without.branch, BranchBase { reason: Some(NO_UPSTREAM.into()), ..BranchBase::default() });
        assert_eq!(without.suggested, None);
    }

    #[test]
    fn git_compare_bases_in_a_linked_worktree() {
        let fx = GitFixture::builder().commits_ahead(2).build();
        let wt = fx.root().join("linked");
        let wt_arg = wt.to_string_lossy().into_owned();
        fx.git(&["worktree", "add", "-q", "-b", "review", wt_arg.as_str(), "main"]);
        fx.git_in(&wt, &["branch", "-q", "--set-upstream-to=origin/main"]);
        let dirs = fx.git_in(&wt, &["rev-parse", "--git-dir", "--git-common-dir", "--show-toplevel"]);
        assert!(crate::gitinfo::parse_worktree(&dirs).is_some(), "git dir equals common dir: {dirs}");
        std::fs::write(wt.join("linked.txt"), "linked\n").unwrap();
        fx.git_in(&wt, &["add", "linked.txt"]);
        fx.git_in(&wt, &["commit", "-q", "-m", "in the worktree"]);

        let b = bases(&wt, no_pr);
        assert_eq!(
            b.branch,
            BranchBase { available: true, upstream: Some("origin/main".into()), ahead: 3, merge_base: Some(fx.base_sha().into()), reason: None }
        );
        assert_eq!(b.suggested, Some(BaseKind::Branch));

        std::fs::write(wt.join("README.md"), "edited in the worktree\n").unwrap();
        assert_eq!(bases(&wt, no_pr).suggested, Some(BaseKind::Local));
        assert_eq!(bases(fx.work_dir(), no_pr).local.changed, 0, "the main checkout stays clean");
    }

    #[test]
    fn git_compare_bases_outside_a_repository_is_an_error() {
        let dir = tempfile::tempdir().unwrap();
        let err = compare_bases(|args| local_git(args, dir.path(), None), never).unwrap_err();
        assert_eq!(err, "not a git repository");
    }

    #[test]
    fn git_compare_bases_reads_gh_pr_view_answers() {
        let oid = "a".repeat(40);
        let upper = oid.to_uppercase();
        let pr = |state: &str| format!(r#"{{"number":12,"headRefOid":"{upper}","baseRefName":"release/1.x","state":"{state}"}}"#);
        assert_eq!(
            classify_pr_view(true, &pr("OPEN"), ""),
            PrLookup::Linked(LinkedPr { number: 12, head_oid: oid.clone(), base_ref: "release/1.x".into(), base_oid: None })
        );
        let tip = "b".repeat(40);
        let with_tip = format!(r#"{{"number":12,"headRefOid":"{oid}","baseRefOid":"{}","baseRefName":"main","state":"OPEN"}}"#, tip.to_uppercase());
        assert_eq!(
            classify_pr_view(true, &with_tip, ""),
            PrLookup::Linked(LinkedPr { number: 12, head_oid: oid.clone(), base_ref: "main".into(), base_oid: Some(tip) })
        );
        assert_eq!(classify_pr_view(true, &pr("MERGED"), ""), PrLookup::NotOpen("merged"));
        assert_eq!(classify_pr_view(true, &pr("CLOSED"), ""), PrLookup::NotOpen("closed"));
        assert!(matches!(classify_pr_view(true, &pr("DRAFTISH"), ""), PrLookup::Unavailable(_)));
        let stateless = format!(r#"{{"number":12,"headRefOid":"{oid}","baseRefName":"main"}}"#);
        assert!(matches!(classify_pr_view(true, &stateless, ""), PrLookup::Unavailable(_)));
        assert_eq!(classify_pr_view(false, "", "no pull requests found for branch \"feat\"\n"), PrLookup::NotLinked);
        assert_eq!(
            classify_pr_view(false, "", "To get started with GitHub CLI, please run:  gh auth login\n"),
            PrLookup::Unavailable(GH_SIGNED_OUT.into())
        );
        assert_eq!(
            classify_pr_view(false, "", "\nnone of the git remotes point to a known GitHub host\nmore\n"),
            PrLookup::Unavailable("gh pr view failed: none of the git remotes point to a known GitHub host".into())
        );
        assert!(matches!(classify_pr_view(true, "not json", ""), PrLookup::Unavailable(_)));
        for bad in [r#""--upload-pack=x""#, r#""a..b""#, r#""x.lock""#, r#""with space""#, r#""""#] {
            let answer = format!(r#"{{"number":1,"headRefOid":"{oid}","baseRefName":{bad},"state":"OPEN"}}"#);
            assert!(matches!(classify_pr_view(true, &answer, ""), PrLookup::Unavailable(_)), "{bad}");
        }
        let bad_oid = r#"{"number":1,"headRefOid":"HEAD","baseRefName":"main","state":"OPEN"}"#;
        assert!(matches!(classify_pr_view(true, bad_oid, ""), PrLookup::Unavailable(_)));
    }
}

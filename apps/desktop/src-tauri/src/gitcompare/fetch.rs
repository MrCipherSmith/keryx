//! `git_fetch_pr_head`: fetch only `refs/pull/<N>/head` of the linked pull request, on the
//! user's request. Lane A5 implements it; spec §5.2 and AC3. A failure is reported in the
//! result (`ok: false` with the reason), not as a command error.

use crate::bridge::AppState;
use crate::child;
use crate::gitinfo::git_command;
use crate::panels::PanelRoots;
use serde::{Deserialize, Serialize};
use std::path::Path;
use std::time::Duration;
use tauri::{Manager, State, Webview};

/// The most of git's output kept for a failure message.
const MESSAGE_CAP: usize = 16 * 1024;
/// A fetch talks to the network, so it gets its own deadline instead of the Changes tab's `GIT_TIMEOUT`.
pub(crate) const FETCH_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchPrHead {
    pub ok: bool,
    /// The reason a fetch failed, as text the view shows inline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl FetchPrHead {
    pub(crate) fn fetched() -> Self {
        Self { ok: true, message: None }
    }

    pub(crate) fn failed(message: impl Into<String>) -> Self {
        Self { ok: false, message: Some(message.into()) }
    }
}

/// Fetch `refs/pull/<pr_number>/head` from `origin` into the clone at `dir`, and nothing else.
/// Git's stderr is the message of a failure; a PR number of 0 is refused without running git.
pub(crate) fn fetch_pr_head_in(dir: &Path, path_env: Option<&str>, pr_number: u64) -> FetchPrHead {
    let Some(argv) = fetch_argv(pr_number) else { return not_positive() };
    let args: Vec<&str> = argv.iter().map(String::as_str).collect();
    let mut cmd = git_command(&args, dir, path_env);
    // A credential prompt would hang until the deadline: fail at once instead.
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    match child::run_bounded(cmd, FETCH_TIMEOUT, MESSAGE_CAP) {
        Err(child::RunError::Timeout) => FetchPrHead::failed(format!("git fetch timed out after {} s", FETCH_TIMEOUT.as_secs())),
        Err(child::RunError::Spawn(_)) => FetchPrHead::failed("git is not available"),
        Err(child::RunError::Wait(e)) => FetchPrHead::failed(e.to_string()),
        Ok(out) => fetch_outcome(out.status.success(), &out.stderr, &out.status.to_string()),
    }
}

/// The git arguments that fetch only `refs/pull/<N>/head` from `origin`; `None` for 0.
pub(crate) fn fetch_argv(pr_number: u64) -> Option<Vec<String>> {
    (pr_number != 0).then(|| ["fetch", "--no-tags", "origin"].map(String::from).into_iter().chain([format!("refs/pull/{pr_number}/head")]).collect())
}

pub(crate) fn not_positive() -> FetchPrHead {
    FetchPrHead::failed("A pull request number must be a positive integer.")
}

/// The answer for one finished fetch: git's stderr is the message of a failure.
pub(crate) fn fetch_outcome(success: bool, stderr: &str, status: &str) -> FetchPrHead {
    if success {
        return FetchPrHead::fetched();
    }
    let stderr = stderr.trim();
    if stderr.is_empty() {
        FetchPrHead::failed(format!("git fetch failed ({status})"))
    } else {
        FetchPrHead::failed(stderr)
    }
}

/// Fetch the head of pull request `pr_number` (`prNumber` in the invoke arguments). Tauri refuses a
/// value that is not a non-negative integer before the command runs.
#[tauri::command]
pub async fn git_fetch_pr_head(state: State<'_, AppState>, roots: State<'_, PanelRoots>, view: Webview, cwd: String, pr_number: u64) -> Result<FetchPrHead, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        return remote.panel(&cwd, "git_fetch_pr_head", serde_json::json!({"prNumber": pr_number})).await;
    }
    let root = roots.require_project(view.label(), &cwd)?;
    let path = state.environment().get("PATH").cloned();
    tauri::async_runtime::spawn_blocking(move || fetch_pr_head_in(&root, path.as_deref(), pr_number))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitcompare::fixture::GitFixture;

    #[test]
    fn git_compare_fetch_result_omits_an_absent_message() {
        assert_eq!(serde_json::to_value(FetchPrHead { ok: true, message: None }).unwrap(), serde_json::json!({"ok": true}));
        let failed = FetchPrHead { ok: false, message: Some("could not fetch".into()) };
        assert_eq!(serde_json::to_value(&failed).unwrap(), serde_json::json!({"ok": false, "message": "could not fetch"}));
    }

    #[test]
    fn git_compare_fetch_brings_the_pr_head_commit_in() {
        // `with_pr_head` commits in the clone, so its object is already local; build the PR head on
        // the origin alone. A bare full sha always verifies, so the check asks for the commit object.
        let fx = GitFixture::builder().build();
        let origin = fx.origin_dir().to_path_buf();
        let tree = fx.git_in(&origin, &["rev-parse", "main^{tree}"]).trim().to_owned();
        let sha = fx.git_in(&origin, &["commit-tree", tree.as_str(), "-p", "main", "-m", "pr head"]).trim().to_owned();
        fx.git_in(&origin, &["update-ref", "refs/pull/7/head", sha.as_str()]);
        assert!(!fx.has_ref(&format!("{sha}^{{commit}}")), "the PR head is absent before the fetch");

        let result = fetch_pr_head_in(fx.work_dir(), None, 7);
        assert_eq!(result, FetchPrHead { ok: true, message: None });
        fx.git(&["cat-file", "-e", &format!("{sha}^{{commit}}")]);
    }

    #[test]
    fn git_compare_fetch_missing_pr_returns_ok_false_with_git_message() {
        let fx = GitFixture::builder().build();
        let result = fetch_pr_head_in(fx.work_dir(), None, 42);
        assert!(!result.ok);
        let message = result.message.expect("a failure carries git's message");
        assert!(message.contains("refs/pull/42/head"), "{message}");
    }

    #[test]
    fn git_compare_fetch_retry_after_a_failure_succeeds() {
        let fx = GitFixture::builder().with_pr_head(7).build();
        let failed = fetch_pr_head_in(fx.work_dir(), None, 8);
        assert!(!failed.ok);
        assert!(failed.message.as_deref().is_some_and(|m| !m.is_empty()));

        let retried = fetch_pr_head_in(fx.work_dir(), None, 7);
        assert!(retried.ok, "{retried:?}");
    }

    #[test]
    fn git_compare_fetch_refuses_pr_zero() {
        let fx = GitFixture::builder().with_pr_head(7).build();
        let result = fetch_pr_head_in(fx.work_dir(), None, 0);
        assert!(!result.ok);
        assert!(result.message.as_deref().is_some_and(|m| m.contains("positive integer")));
    }
}

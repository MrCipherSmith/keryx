//! Change review: compare the project's checkout against a chosen base (spec
//! `docs/requirements/keryx-desktop-change-review/specification.md` §5.2, §6).
//!
//! Each submodule owns one lane of the work and its Tauri commands: `bases`
//! (`git_compare_bases`), `diff` (`git_compare_changes`, `git_compare_file_diff`),
//! `blame` (`git_blame`) and `fetch` (`git_fetch_pr_head`). The types shared between
//! them live here. Every command checks `cwd` through `PanelRoots` and, for an SSH
//! project, goes through `RemoteProject::panel` under its own name, as `git_changes` does.
//!
//! Lanes run git only through the Changes tab's bounded runner and use its limits, never their
//! own copies (all in `crate::gitinfo`, `pub(crate)`):
//! - `run_git(args, dir, path_env, cap)`: one git child with `GIT_TIMEOUT` and an output cap; a
//!   timeout comes back as `Err("git timed out")` (blame maps it to `timedOut`);
//! - `MAX_CHANGES` files per listing (`truncated` beyond it), `DIFF_CAP` bytes per diff (`tooLarge`
//!   beyond it; pass `DIFF_CAP + 1` as the cap to detect it), `GIT_TIMEOUT`;
//! - `lexically_safe(path)` and `is_binary(text)` for paths and diff text.
//!
//! The PATH for the child comes from `AppState::environment()`, as in `gitinfo::git_changes`.

pub mod bases;
pub mod blame;
pub mod diff;
pub mod fetch;
#[cfg(test)]
mod fixture;

use serde::{Deserialize, Serialize};

pub use bases::{BranchBase, CompareBases, LocalBase, PrBase};
pub use blame::{BlameLine, BlameLines};
pub use diff::{CompareChanges, CompareFile};
pub use fetch::FetchPrHead;

/// The revision name of the working copy (uncommitted state) on the new side of a base.
pub const WORKTREE: &str = "WORKTREE";

/// Which base the review compares against.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BaseKind {
    /// Uncommitted changes: `HEAD` → working tree.
    Local,
    /// The branch: merge-base with its upstream (or `origin/HEAD`) → working tree.
    Branch,
    /// The linked pull request: merge-base with its base ref → its head commit.
    Pr,
}

/// The two revisions a base compares.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BaseRef {
    pub kind: BaseKind,
    /// Old side: `HEAD` for `local`, the merge-base for `branch` and `pr`.
    pub from_rev: String,
    /// New side: [`WORKTREE`] for `local` and `branch`, the PR head commit for `pr`.
    pub to_rev: String,
}

/// The answer of every command until its lane implements it.
pub(crate) fn not_implemented<T>(command: &str) -> Result<T, String> {
    Err(format!("not implemented: {command}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_compare_base_ref_uses_camel_case_json() {
        let base = BaseRef { kind: BaseKind::Branch, from_rev: "1a2b3c4".into(), to_rev: WORKTREE.into() };
        let json = serde_json::to_value(&base).unwrap();
        assert_eq!(json, serde_json::json!({"kind": "branch", "fromRev": "1a2b3c4", "toRev": "WORKTREE"}));
        assert_eq!(serde_json::from_value::<BaseRef>(json).unwrap(), base);
        assert_eq!(serde_json::to_value(BaseKind::Pr).unwrap(), "pr");
        assert_eq!(serde_json::to_value(BaseKind::Local).unwrap(), "local");
    }

    #[test]
    fn git_compare_stubs_say_not_implemented() {
        assert_eq!(not_implemented::<()>("git_blame"), Err("not implemented: git_blame".to_string()));
    }
}

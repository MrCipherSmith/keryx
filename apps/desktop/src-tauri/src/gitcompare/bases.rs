//! `git_compare_bases`: the bases the project can be compared against, and the one rule R2
//! suggests (local → branch → pr → none). Lane A2 implements it; spec §5.2, §6, D2.

use super::{not_implemented, BaseKind};
use crate::panels::PanelRoots;
use serde::{Deserialize, Serialize};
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
    /// The head commit is not in the local repository: no diff, a fetch is offered.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub head_missing_locally: Option<bool>,
    /// The head commit is present but differs from the local `HEAD`: the diff carries a divergence mark.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub differs_from_local_head: Option<bool>,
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

/// The bases `cwd` can be compared against.
#[tauri::command]
pub async fn git_compare_bases(roots: State<'_, PanelRoots>, view: Webview, cwd: String) -> Result<CompareBases, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        return remote.panel(&cwd, "git_compare_bases", serde_json::json!({})).await;
    }
    let _root = roots.require_project(view.label(), &cwd)?;
    not_implemented("git_compare_bases")
}

#[cfg(test)]
mod tests {
    use super::*;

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
}

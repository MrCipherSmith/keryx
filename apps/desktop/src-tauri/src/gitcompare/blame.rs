//! `git_blame`: who last changed each line of one side of a diff. Lane A4 implements it; spec
//! §5.2, §6 and AC6. On `WORKTREE` blame runs without a revision so git marks uncommitted lines;
//! a file absent from `HEAD` on `WORKTREE` is not blamed at all and every line comes back
//! uncommitted.

use super::not_implemented;
use crate::panels::PanelRoots;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use tauri::{Manager, State, Webview};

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
pub async fn git_blame(roots: State<'_, PanelRoots>, view: Webview, cwd: String, rev: String, path: String) -> Result<BlameLines, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        return remote.panel(&cwd, "git_blame", serde_json::json!({"rev": rev, "path": path})).await;
    }
    let _root = roots.require_project(view.label(), &cwd)?;
    not_implemented("git_blame")
}

#[cfg(test)]
mod tests {
    use super::*;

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
}

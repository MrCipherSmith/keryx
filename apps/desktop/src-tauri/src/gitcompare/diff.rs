//! `git_compare_changes` and `git_compare_file_diff`: the files that differ between the two
//! revisions of a base, and one file's diff. Lane A3 implements them; spec §5.2, §6. The limits
//! are those of the Changes tab (`gitinfo`): `MAX_CHANGES` files, `DIFF_CAP` bytes per diff, and a
//! path is served only from the last listing of the same base.

use super::{not_implemented, BaseRef};
use crate::gitinfo::FileDiff;
use crate::panels::PanelRoots;
use serde::{Deserialize, Serialize};
use tauri::{Manager, State, Webview};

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

/// The files that differ between `base.from_rev` and `base.to_rev`.
#[tauri::command]
pub async fn git_compare_changes(roots: State<'_, PanelRoots>, view: Webview, cwd: String, base: BaseRef) -> Result<CompareChanges, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        return remote.panel(&cwd, "git_compare_changes", serde_json::json!({"base": base})).await;
    }
    let _root = roots.require_project(view.label(), &cwd)?;
    not_implemented("git_compare_changes")
}

/// The unified diff of `path` from the last `git_compare_changes` listing of the same base.
#[tauri::command]
pub async fn git_compare_file_diff(roots: State<'_, PanelRoots>, view: Webview, cwd: String, base: BaseRef, path: String) -> Result<FileDiff, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        return remote.panel(&cwd, "git_compare_file_diff", serde_json::json!({"base": base, "path": path})).await;
    }
    let _root = roots.require_project(view.label(), &cwd)?;
    not_implemented("git_compare_file_diff")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::gitcompare::{BaseKind, WORKTREE};

    #[test]
    fn git_compare_changes_json_matches_the_spec_shape() {
        let changes = CompareChanges {
            base: BaseRef { kind: BaseKind::Local, from_rev: "HEAD".into(), to_rev: WORKTREE.into() },
            files: vec![
                CompareFile { path: "to.ts".into(), orig_path: Some("from.ts".into()), status: "R".into(), added: 1, removed: 2, binary: false },
                CompareFile { path: "img.png".into(), status: "A".into(), binary: true, ..CompareFile::default() },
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
                ],
                "truncated": false,
            })
        );
        assert_eq!(serde_json::from_value::<CompareChanges>(json).unwrap(), changes);
    }
}

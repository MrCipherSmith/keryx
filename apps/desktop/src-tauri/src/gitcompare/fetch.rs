//! `git_fetch_pr_head`: fetch only `refs/pull/<N>/head` of the linked pull request, on the
//! user's request. Lane A5 implements it; spec §5.2 and AC3. A failure is reported in the
//! result (`ok: false` with the reason), not as a command error.

use super::not_implemented;
use crate::panels::PanelRoots;
use serde::{Deserialize, Serialize};
use tauri::{Manager, State, Webview};

#[derive(Debug, Default, Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchPrHead {
    pub ok: bool,
    /// The reason a fetch failed, as text the view shows inline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Fetch the head of pull request `pr_number` (`prNumber` in the invoke arguments). Tauri refuses a
/// value that is not a non-negative integer before the command runs.
#[tauri::command]
pub async fn git_fetch_pr_head(roots: State<'_, PanelRoots>, view: Webview, cwd: String, pr_number: u64) -> Result<FetchPrHead, String> {
    if let Some(remote) = crate::ssh_workspace::RemoteProject::for_view(view.app_handle(), &view)? {
        return remote.panel(&cwd, "git_fetch_pr_head", serde_json::json!({"prNumber": pr_number})).await;
    }
    let _root = roots.require_project(view.label(), &cwd)?;
    not_implemented("git_fetch_pr_head")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn git_compare_fetch_result_omits_an_absent_message() {
        assert_eq!(serde_json::to_value(FetchPrHead { ok: true, message: None }).unwrap(), serde_json::json!({"ok": true}));
        let failed = FetchPrHead { ok: false, message: Some("could not fetch".into()) };
        assert_eq!(serde_json::to_value(&failed).unwrap(), serde_json::json!({"ok": false, "message": "could not fetch"}));
    }
}

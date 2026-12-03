//! Issues runs a fixed CLI verb in the project registered to the calling webview.
use crate::{projects::ProjectWindows, review::{invoke_local_github, invoke_review, LocalGithubRead}, ssh_workspace::RemoteProject};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Webview};

fn issue_args(action: &str, login: &str, request: &Value) -> Result<(Vec<String>, bool), String> {
    let read = match action {
        "origin" | "viewer" | "list" | "detail" | "comments" | "project" | "workspace" => true,
        "move" | "open-session" | "prepare-flow" => false,
        _ => return Err("Unsupported Issues action.".into()),
    };
    if login.is_empty() || login.len() > 100 || login.starts_with('-')
        || !login.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
        return Err("Choose a connected GitHub account.".into());
    }
    let payload = request.to_string();
    if !request.is_object() || payload.len() > 32 * 1024 {
        return Err("Invalid Issues request.".into());
    }
    Ok((vec!["issues".into(), action.into(), "--login".into(), login.into(), "--request".into(), payload, "--json".into()], read))
}

#[tauri::command]
pub async fn issues_request(app: AppHandle, view: Webview, cwd: String, login: String, action: String, request: Value, local_github: Option<LocalGithubRead>) -> Result<Value, String> {
    let (mut argv, read) = issue_args(&action, &login, &request)?;
    if let Some(local) = local_github {
        let remote = RemoteProject::for_view(&app, &view)?.ok_or("Open an SSH project to read GitHub locally.")?;
        remote.require_cwd(&cwd)?;
        local.validate()?;
        if local.login != login || !matches!(action.as_str(), "viewer" | "list" | "detail" | "comments" | "project") {
            return Err("configuration: Invalid local GitHub Issues read.".into());
        }
        argv.extend(["--desktop-repository".into(), local.repository]);
        return invoke_local_github(app, argv, true).await;
    }
    invoke_review(app, view, cwd, argv, read).await
}

/// Pass only the pending navigation to the destination project view. Work begins there, after
/// the regular account-scoped reader has verified the issue and the actual checkout again.
#[derive(Default)]
pub struct IssueTransfers(std::sync::Mutex<std::collections::HashMap<String, Value>>);

#[tauri::command]
pub fn issues_take_transfer(app: AppHandle, view: Webview) -> Option<Value> {
    let cwd = app.state::<ProjectWindows>().cwd_for(view.label())?;
    app.state::<IssueTransfers>().0.lock().ok()?.remove(&cwd)
}

// A checkout returned by the remote Issues CLI has a host-local absolute path. Keep both the
// destination view and its pending intent bound to the same host as the invoking project.
fn transfer_destination(host: Option<&str>, target: &str) -> Result<String, String> {
    let invalid = "Invalid issue checkout.";
    let path = match (host, target.strip_prefix("ssh:")) {
        (Some(host), Some(identity)) => {
            let (other, path) = identity.split_once(':').ok_or(invalid)?;
            if other != host { return Err(invalid.into()); }
            path
        }
        (None, Some(_)) => return Err(invalid.into()),
        (_, None) => target,
    };
    if !std::path::Path::new(path).is_absolute() || path.len() > 4096 || path.chars().any(char::is_control) {
        return Err(invalid.into());
    }
    Ok(host.map_or_else(|| path.to_owned(), |host| format!("ssh:{host}:{path}")))
}

#[tauri::command]
pub async fn issues_transfer(app: AppHandle, view: Webview, target: String, intent: Value) -> Result<(), String> {
    let projects = app.state::<ProjectWindows>();
    let remote = RemoteProject::for_view(&app, &view)?;
    let target = transfer_destination(remote.as_ref().map(|remote| remote.host.as_str()), &target)?;
    if projects.cwd_for(view.label()).is_none() || intent.to_string().len() > 16384 || !matches!(intent.get("action").and_then(Value::as_str), Some("open-session"|"prepare-flow"|"open-flow")) {
        return Err("Invalid issue navigation.".into());
    }
    {
        let transfers = app.state::<IssueTransfers>();
        let mut map = transfers.0.lock().map_err(|_| "Issue navigation unavailable")?;
        if map.contains_key(&target) {
            return Err("This checkout already has an issue waiting to open.".into());
        }
        map.insert(target.clone(), intent);
    }
    if let Err(error) = crate::projects::project_switch(app.clone(), view, projects, target.clone(), None).await {
        if let Ok(mut map) = app.state::<IssueTransfers>().0.lock() { map.remove(&target); }
        return Err(error);
    }
    let _ = app.emit("issues://transfer", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn issue_transfers_keep_the_source_host() {
        assert_eq!(transfer_destination(Some("box"), "/repo").unwrap(), "ssh:box:/repo");
        assert_eq!(transfer_destination(Some("box"), "ssh:box:/repo").unwrap(), "ssh:box:/repo");
        assert!(transfer_destination(Some("box"), "ssh:other:/repo").is_err());
        assert!(transfer_destination(None, "ssh:box:/repo").is_err());
        assert_eq!(transfer_destination(None, "/repo").unwrap(), "/repo");
        assert!(transfer_destination(Some("box"), "repo").is_err());
    }

    #[test]
    fn restricted_argv_preserves_request_as_data() {
        let body = serde_json::json!({"search": "--help"});
        let (args, _) = issue_args("list", "test-user", &body).unwrap();
        assert_eq!(args[5], body.to_string());
        assert!(issue_args("flow", "user", &body).is_err());
        assert!(issue_args("list", "--help", &body).is_err());
        assert!(!issue_args("move", "user", &body).unwrap().1);
    }
}

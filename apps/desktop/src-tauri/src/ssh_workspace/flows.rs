use super::RemoteProject;
use crate::flows::{self, actions::{self, ActionResult, FlowAction}, parse, FlowCard, FlowDetail};
use serde::Deserialize;
use std::{collections::HashMap, time::Duration};

const READER: &str = include_str!("read-flows.cjs");
const TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    name: String,
    summary: Option<serde_json::Value>,
    criteria_count: Option<usize>,
}

fn cards(raw: &str) -> Result<Vec<FlowCard>, String> {
    let mut rows: Vec<Row> = serde_json::from_str(raw).map_err(|e| format!("Invalid remote flow list: {e}"))?;
    rows.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(rows.into_iter().map(|row| match row.summary {
        Some(summary) => parse::card_from_value(&summary, &row.name, row.criteria_count),
        None => parse::broken_card(&row.name, "flow.json is missing, invalid or unreadable".into()),
    }).collect())
}

/// The answer of the reader's `exists` operation.
#[derive(Deserialize)]
struct Existing {
    status: Option<String>,
}

/// The argv for `action` on the remote package `name`, or why it is refused:
/// the remote twin of `flows::prepare_action`. `read_existing` is the one read
/// that both proves the package exists and returns its status; an error of it
/// refuses the action.
fn prepare_remote_action(
    name: &str,
    action: &FlowAction,
    read_existing: impl FnOnce() -> Result<String, String>,
) -> Result<Vec<String>, String> {
    let args = actions::build_argv(name, action)?;
    let existing: Existing = serde_json::from_str(&read_existing()?).map_err(|e| format!("Invalid remote flow status: {e}"))?;
    // Flow 565: a closed flow takes no action, here as on a local project.
    actions::refuse_if_closed(existing.status.as_deref())?;
    Ok(args)
}

fn detail(package: &str, raw: &str) -> Result<FlowDetail, String> {
    let files: HashMap<String, Option<String>> = serde_json::from_str(raw).map_err(|e| format!("Invalid remote flow detail: {e}"))?;
    Ok(flows::detail_from_files(package, |file| files.get(file).cloned().flatten()))
}

impl RemoteProject {
    fn read_flow(&self, op: &str, package: Option<&str>) -> Result<String, String> {
        let mut args = vec!["-e".into(), READER.into(), "--".into(), op.into()];
        if let Some(package) = package {
            actions::validate_flow_dir(package)?;
            args.push(package.into());
        }
        self.run("node", &args, TIMEOUT)
    }

    pub fn flow_snapshot(&self) -> Option<String> {
        self.read_flow("snapshot", None).ok()
    }

    pub fn list_flows(&self) -> Result<Vec<FlowCard>, String> {
        cards(&self.read_flow("list", None)?)
    }

    pub fn get_flow(&self, name: &str) -> Result<FlowDetail, String> {
        detail(name, &self.read_flow("detail", Some(name))?)
    }

    pub fn flow_action(&self, name: &str, action: &FlowAction) -> Result<ActionResult, String> {
        let args = prepare_remote_action(name, action, || self.read_flow("exists", Some(name)))?;
        if *action == FlowAction::CheckComplete {
            // A failed gate (1) and a CLI diagnostic (2) both carry JSON on stdout.
            let output = self.run_with_exit_codes("keryx", &args, actions::ACTION_TIMEOUT, &[], &[1, 2])?;
            return Ok(ActionResult {
                ok: output.status.success(),
                exit_code: output.status.code(),
                stdout: output.stdout,
                stderr: output.stderr,
            });
        }
        self.run_flow(&args)
    }

    pub fn run_flow(&self, args: &[String]) -> Result<ActionResult, String> {
        self.run("keryx", args, actions::ACTION_TIMEOUT)
            .map(|stdout| ActionResult { ok: true, exit_code: Some(0), stdout, stderr: String::new() })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{path::{Path, PathBuf}, process::Command};

    fn fixture() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/flows/project")
    }

    /// Runs the reader in the fixture project, as the connected host does.
    fn read(args: &[&str]) -> Result<String, String> {
        let result = Command::new("node").args(["-e", READER, "--"]).args(args).current_dir(fixture()).output().unwrap();
        if result.status.success() {
            Ok(String::from_utf8(result.stdout).unwrap())
        } else {
            Err(String::from_utf8_lossy(&result.stderr).into_owned())
        }
    }

    #[test]
    fn a_remote_action_is_refused_for_a_closed_unreadable_or_missing_flow() {
        let prepare = |name: &str, action: &FlowAction| prepare_remote_action(name, action, || read(&["exists", name]));
        let block = FlowAction::Block { reason: "waiting".into() };
        assert_eq!(
            prepare("103-2026-01-04-duplicate-id", &block).unwrap(),
            ["flow", "block", "103-2026-01-04-duplicate-id", "--reason", "waiting"]
        );
        for action in [FlowAction::Start, FlowAction::Next, FlowAction::CheckComplete, block.clone(), FlowAction::TaskDone { task_id: "T1".into() }] {
            let refusal = prepare("104-2026-01-05-closed-flow", &action).unwrap_err();
            assert!(refusal.contains("This flow is closed"), "{action:?}: {refusal}");
        }
        assert!(prepare("102-2026-01-02-broken-flow", &block).unwrap_err().contains("could not be read"));
        assert!(prepare("999-2026-01-01-gone", &block).is_err());

        let failed_read = prepare_remote_action("103-2026-01-04-duplicate-id", &block, || Err("timed out".into()));
        assert_eq!(failed_read.unwrap_err(), "timed out");
        // An answer that is not the reader's is a failed read too.
        assert!(prepare_remote_action("103-2026-01-04-duplicate-id", &block, || Ok("true".into())).is_err());
    }

    #[test]
    fn remote_flow_contents_match_the_desktop_contract_including_broken_packages() {
        let project = fixture();
        let run = |args: &[&str]| read(args).unwrap();
        let actual = cards(&run(&["list"])).unwrap();
        let expected = flows::list_flows(&project).unwrap();
        assert_eq!(actual.len(), expected.len());
        for (remote, local) in actual.iter().zip(expected) {
            if local.error.is_some() { assert!(remote.error.is_some()); } else { assert_eq!(remote, &local); }
        }
        // The closed package keeps the closure projection under this comparison.
        let closed = actual.iter().find(|card| card.status == "closed").unwrap();
        assert_eq!(closed.closure_kind.as_deref(), Some("abandoned"));
        assert_eq!(closed.closure_reason.as_deref(), Some("no longer needed"));
        assert_eq!(closed.closed_at.as_deref(), Some("2026-01-06T10:00:00.000Z"));
        let name = &actual[0].dir;
        let remote = detail(name, &run(&["detail", name])).unwrap();
        let local = flows::get_flow(&project, name).unwrap();
        assert_eq!(serde_json::to_value(remote).unwrap(), serde_json::to_value(local).unwrap());
    }
}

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
        let args = actions::build_argv(name, action)?;
        self.read_flow("exists", Some(name))?;
        // Flow 565: a closed flow takes no action, here as on a local project.
        if let Some(status) = self.get_flow(name).ok().filter(|d| d.card.error.is_none()).map(|d| d.card.status) {
            actions::refuse_if_closed(&status)?;
        }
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
    use std::{path::Path, process::Command};

    #[test]
    fn remote_flow_contents_match_the_desktop_contract_including_broken_packages() {
        let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/flows/project");
        let run = |args: &[&str]| {
            let result = Command::new("node").args(["-e", READER, "--"]).args(args).current_dir(&project).output().unwrap();
            assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
            String::from_utf8(result.stdout).unwrap()
        };
        let actual = cards(&run(&["list"])).unwrap();
        let expected = flows::list_flows(&project).unwrap();
        assert_eq!(actual.len(), expected.len());
        for (remote, local) in actual.iter().zip(expected) {
            if local.error.is_some() { assert!(remote.error.is_some()); } else { assert_eq!(remote, &local); }
        }
        let name = &actual[0].dir;
        let remote = detail(name, &run(&["detail", name])).unwrap();
        let local = flows::get_flow(&project, name).unwrap();
        assert_eq!(serde_json::to_value(remote).unwrap(), serde_json::to_value(local).unwrap());
    }
}

// Flow 291 — per-project aggregation and filtering (AC1, AC2, AC3, AC4, AC7,
// AC9). Read-only: every function here reads already-recorded artifacts
// (`flow.json`, review manifests, the trigger ledger) and writes nothing
// (AC5).

import { readFile } from "node:fs/promises";
import path from "node:path";
import { readAcKindRecords } from "../flow/ac-kinds";
import { flowIdOf, flowsRoot, listFlowDirs, readAcCriteria, readFlow } from "../flow/store";
import { readTriggerRuns, type TriggerRunsRead } from "../trigger/record";
import { readStandalonePackages } from "../review/package-location";
import {
  collectFlowDispatch,
  readFlowReviewManifests,
  summarizeProjectTriggerSpend,
  summarizeReviewSpend,
} from "./spend";
import { summarizeAcceptance, summarizeConfirmations, summarizeGateOutcomes } from "./accountability";
import { summarizeEffect, summarizeWork } from "./flow-narrative";
import type { FlowGovernance, GovernanceFilters, PolicyDecisionsSummary, ProjectGovernance } from "./types";

/**
 * AC1: stated once, everywhere the report surfaces policy decisions. Narrowed
 * to INTERACTIVE sessions specifically — since flow 290 shipped in the same
 * release as this one, every unattended dispatch run's denials ARE recorded
 * (`.metaproject/data/trigger/runs.jsonl`, `TriggerDispatchRecord.denials`)
 * and surfaced per flow in `FlowGovernance.dispatch` below, not here. What
 * has no durable log in this build is specifically an interactive session's
 * own allow/ask/deny decisions.
 */
export const POLICY_DECISIONS_NOT_RECORDED: PolicyDecisionsSummary = {
  recorded: false,
  reason:
    "no durable log of an interactive session's own allow/ask/deny policy decisions exists in this build " +
    "(unattended dispatch runs are different: their denials are recorded per run, and reported under each " +
    "flow's own dispatch section below)",
};

/**
 * Every flow in `cwd`'s `.metaproject/flows/`, aggregated, unfiltered.
 * `ledger` is the project's trigger-run record, read once by the caller
 * (`collectProjectGovernance`) and shared with every flow's dispatch view
 * (AC1, AC2) so the ledger file is read once per project, not once per flow. The standalone review packages' manifest
 * heads are read once here for the same reason (review HL-R3-002): a flow's bound packages are picked from them.
 */
export async function collectFlowGovernance(cwd: string, ledger: TriggerRunsRead): Promise<FlowGovernance[]> {
  const dirs = await listFlowDirs(cwd);
  const standalone = await readStandalonePackages(cwd);
  const flows: FlowGovernance[] = [];
  for (const dir of dirs) {
    const flow = await readFlow(cwd, dir);
    const manifests = await readFlowReviewManifests(cwd, dir, standalone);
    // Only a flow with no `acKinds` needs its criteria file counted: that is the
    // one case where the total cannot come from the derived field.
    let criteriaInFile: number | undefined;
    if (readAcKindRecords(flow.acKinds) === undefined) {
      try {
        criteriaInFile = (await readAcCriteria(cwd, dir)).length;
      } catch {
        criteriaInFile = undefined;
      }
    }
    // Flow 364: the effect and summary are read from the description; an
    // unreadable file is its own state, never an empty effect.
    let description: string | undefined;
    try {
      description = await readFile(path.join(flowsRoot(cwd), dir, "description.md"), "utf8");
    } catch {
      description = undefined;
    }
    flows.push({
      id: flow.id,
      dir,
      slug: flow.slug,
      title: flow.title,
      status: flow.status,
      createdAt: flow.createdAt,
      updatedAt: flow.updatedAt,
      owner: flow.owner,
      spend: summarizeReviewSpend(manifests),
      confirmations: summarizeConfirmations(flow),
      gateOutcomes: summarizeGateOutcomes(flow),
      acceptance: summarizeAcceptance(flow, criteriaInFile),
      dispatch: collectFlowDispatch(ledger, flow.id),
      effect: summarizeEffect(description),
      summary: summarizeWork(flow, description),
      closure: flow.closure === undefined ? undefined : { kind: flow.closure.kind, reason: flow.closure.reason, closedAt: flow.closure.closedAt },
      localStorage: flow.gates?.folderCommitted === false ? true : undefined,
    });
  }
  return flows;
}

/**
 * AC7: `--flow`, `--owner`, `--since`/`--until` — applied to each flow's own
 * timestamp (`updatedAt`, the flow's most recent recorded activity).
 * `--flow` matches the bare id (e.g. `291`); `--owner` matches the owner
 * identity's value exactly, and excludes a flow with no owner set.
 */
export function filterFlows(flows: readonly FlowGovernance[], filters: GovernanceFilters): FlowGovernance[] {
  return flows.filter((flow) => {
    if (filters.flow !== undefined && flow.id !== filters.flow) {
      return false;
    }
    if (filters.owner !== undefined && flow.owner?.value !== filters.owner) {
      return false;
    }
    if (filters.since !== undefined && flow.updatedAt < filters.since) {
      return false;
    }
    if (filters.until !== undefined && flow.updatedAt > filters.until) {
      return false;
    }
    return true;
  });
}

/**
 * One project's governance slice: its flows (filtered), project-wide trigger
 * spend, and the static policy-decisions note. `--since`/`--until` also
 * bound which trigger runs are summed, by the run's own `at` — the same
 * "each record's own timestamp" rule AC7 states.
 */
export async function collectProjectGovernance(
  root: string,
  filters: GovernanceFilters,
  displayName?: string,
): Promise<ProjectGovernance> {
  // A project with no flows yet reads as an empty `flows` array below — a
  // real, reportable state, not a skip. `.metaproject` itself missing (or
  // unreadable) is what `state: "skipped"` on the CALLER side is for — see
  // `collectAllProjectsGovernance` in `report.ts`, which wraps this call in
  // a try/catch per project so one bad registry entry cannot fail the whole
  // report.
  const ledger = await readTriggerRuns(root);
  const flows = filterFlows(await collectFlowGovernance(root, ledger), filters);
  const triggerSpend = summarizeProjectTriggerSpend(ledger);
  return {
    root,
    displayName,
    state: "ok",
    reason: undefined,
    flows,
    triggerSpend,
    policyDecisions: POLICY_DECISIONS_NOT_RECORDED,
  };
}

/** Re-export for callers that only need the bare id from a flow dir name. */
export { flowIdOf };

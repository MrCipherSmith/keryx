// Flow 364 (AC3, AC5, AC6): the governance modal's Flows tab, as pure
// projections — which flows it lists, how an entry reads, what a check says,
// and when close is offered. No renderer here, so every rule is testable
// without OpenTUI; `governance-inspector.ts` paints what these return.

import path from "node:path";
import { completionFixHint, isTerminalFlowStatus } from "../flow/service";
import type { FlowCompleteResult, FlowCompletionCheck, GateOutcome } from "../flow/types";
import { closedCountsByKind } from "../governance/service";
import { renderEffectLine, renderSummaryLine, type FlowGovernance, type GovernanceReport } from "../governance/service";
import { formatHygieneTags, type FlowHygiene } from "./flow-hygiene";

/** What the Flows tab lists, and why it lists nothing when it does. */
export type FlowEntries = { flows: FlowGovernance[]; note: string | undefined };

/**
 * The current project's flows, open ones first, newest first within each
 * group. Check and close act on this project only, so a stored
 * `--all-projects` report contributes only its entry for `cwd`.
 */
export function flowEntriesFrom(report: GovernanceReport, cwd: string): FlowEntries {
  const project = report.projects.find((candidate) => path.resolve(candidate.root) === path.resolve(cwd));
  if (project === undefined) return { flows: [], note: "This report does not cover the current project. Press r to run one for it." };
  if (project.state === "skipped") return { flows: [], note: `The current project was skipped: ${project.reason ?? "unknown reason"}.` };
  // Flow 565: `closed` is its own group between open and done — never folded into either.
  const open = project.flows.filter((flow) => !isTerminalFlowStatus(flow.status));
  const closed = project.flows.filter((flow) => flow.status === "closed");
  const done = project.flows.filter((flow) => flow.status === "done");
  const newestFirst = (a: FlowGovernance, b: FlowGovernance): number => b.id.localeCompare(a.id, "en", { numeric: true });
  const flows = [...open.sort(newestFirst), ...closed.sort(newestFirst), ...done.sort(newestFirst)];
  return { flows, note: flows.length === 0 ? "No flows in this project yet." : undefined };
}

/** Whether close is offered for a flow, and if not, why. */
export type CloseOffer = { kind: "close" } | { kind: "confirm-in-terminal" } | { kind: "none"; reason: string };

/**
 * AC6: close is offered only on a check that passed every gate, saw the PR
 * merged (or a verified direct merge), and is no older than the state the list
 * shows. A flow that requires a confirmation token is pointed at the terminal
 * instead — the modal never mints one.
 */
export function closeOffer(flow: Pick<FlowGovernance, "id" | "status" | "updatedAt">, check: FlowCompletionCheck | undefined): CloseOffer {
  if (flow.status === "done") return { kind: "none", reason: "already done" };
  if (flow.status === "closed") return { kind: "none", reason: "closed by an operator — reopen it from a terminal first" };
  if (check === undefined) return { kind: "none", reason: "press c to check first" };
  if (check.updatedAt < flow.updatedAt) return { kind: "none", reason: "the flow changed since the check — press c again" };
  // Review L-005: a direct merge has no PR to read, and the modal never names a commit.
  if (check.merge.state === "no-pr" && flow.status === "in-progress") {
    return { kind: "none", reason: `no PR recorded — for a direct merge, run \`keryx flow complete ${flow.id} --merged <sha>\` in a terminal` };
  }
  if (check.merge.state !== "merged") return { kind: "none", reason: `PR not merged (${check.merge.state})` };
  if (check.confirmationRequired) {
    // Without a token the confirmation gate always fails here; every OTHER gate decides.
    const othersPass = check.transition.allowed && check.gates.every((gate) => gate.name === "confirmation" || gate.status !== "fail");
    return othersPass ? { kind: "confirm-in-terminal" } : { kind: "none", reason: "the check did not pass" };
  }
  if (!check.passed) return { kind: "none", reason: "the check did not pass" };
  return { kind: "close" };
}

function gateMark(gate: GateOutcome): string {
  return gate.status === "pass" ? "✓" : gate.status === "skipped" ? "·" : "✗";
}

/** AC5: the check, one line per gate, with the fix under each failing one. */
export function formatCheckLines(check: FlowCompletionCheck): string[] {
  const lines = [
    `check at ${check.checkedAt.replace("T", " ").slice(0, 16)}: ${check.passed ? "complete would pass" : "complete would not pass"}`,
    `  ${check.transition.allowed ? "✓" : "✗"} status (${check.transition.detail})`,
    `  ${check.merge.state === "merged" ? "✓" : "·"} merge: ${check.merge.state} (${check.merge.detail})`,
  ];
  for (const gate of check.gates) {
    lines.push(`  ${gateMark(gate)} ${gate.name} (${gate.detail})`);
    const fix = completionFixHint(gate, check.id);
    if (fix !== undefined) lines.push(`      → ${fix}`);
  }
  return lines;
}

/** AC7: what a close attempt did. */
export function formatCloseLines(result: Pick<FlowCompleteResult, "passed" | "gates">): string[] {
  if (result.passed) return ["closed: flow complete passed — the flow is done"];
  return [
    "close failed: flow complete returned the flow to in-progress",
    ...result.gates.filter((gate) => gate.status === "fail").map((gate) => `  ✗ ${gate.name} (${gate.detail})`),
  ];
}

export type FlowEntryState = {
  selected: boolean;
  check: FlowCompletionCheck | undefined;
  checking: boolean;
  closing: boolean;
  closeResult: Pick<FlowCompleteResult, "passed" | "gates"> | undefined;
  error: string | undefined;
  /** Flow 384 (AC7): what `flow check` finds wrong with this folder; a tag on the row, the message on the selected entry. */
  hygiene?: FlowHygiene | undefined;
};

/** One flow in the list: a title row, the summary and effect, and for the selected flow its check and actions. */
export function formatFlowEntryLines(flow: FlowGovernance, state: FlowEntryState): string[] {
  const marker = state.selected ? "▸" : " ";
  const verdict = state.check === undefined ? "" : state.check.passed ? "  [check: would pass]" : "  [check: would not pass]";
  const lines = [
    `${marker} ${flow.id} ${flowStatusLabel(flow)}  ${flow.title}${formatHygieneTags(state.hygiene)}${verdict}`,
    `    ${renderSummaryLine(flow.summary)}`,
    `    ${renderEffectLine(flow.effect)}`,
  ];
  const closed = closureLine(flow);
  if (closed !== undefined) lines.push(`    ${closed}`);
  if (!state.selected) return lines;
  for (const note of state.hygiene?.notes ?? []) lines.push(`    ${note}`);
  if (state.checking) lines.push("    Checking… (every completion gate, read-only)");
  else if (state.check !== undefined) lines.push(...formatCheckLines(state.check).map((line) => `    ${line}`));
  if (state.closing) lines.push("    Closing… (running flow complete)");
  else if (state.closeResult !== undefined) lines.push(...formatCloseLines(state.closeResult).map((line) => `    ${line}`));
  if (state.error !== undefined) lines.push(`    error: ${state.error}`);
  return lines;
}

/**
 * Word-wrap one line to `width`, continuation rows indented two past the
 * line's own indent, so a wrapped summary or effect still reads as part of
 * its flow. A word longer than the room left is cut, never dropped.
 */
export function wrapHanging(line: string, width: number | undefined): string[] {
  if (width === undefined || width < 16 || line.length <= width) return [line];
  const lead = /^ */.exec(line)?.[0] ?? "";
  const indent = " ".repeat(Math.min(lead.length + 2, Math.floor(width / 2)));
  const rows: string[] = [];
  let current = lead;
  let empty = true;
  for (const word of line.slice(lead.length).split(" ")) {
    const candidate = empty ? `${current}${word}` : `${current} ${word}`;
    if (candidate.length <= width) {
      current = candidate;
      empty = false;
      continue;
    }
    if (!empty) {
      rows.push(current);
      current = indent;
    }
    let piece = `${current}${word}`;
    while (piece.length > width) {
      rows.push(piece.slice(0, width));
      piece = `${indent}${piece.slice(width)}`;
    }
    current = piece;
    empty = false;
  }
  rows.push(current);
  return rows;
}

/** Flow 565: `closed:<kind>` for a closed flow, the plain status otherwise. */
export function flowStatusLabel(flow: Pick<FlowGovernance, "status" | "closure">): string {
  return flow.status === "closed" ? `closed:${flow.closure?.kind ?? "unknown"}` : flow.status;
}

/** Flow 565: why a closed flow was closed, for the row under its title. The ACP view shows the same line. */
export function closureLine(flow: Pick<FlowGovernance, "status" | "closure">): string | undefined {
  return flow.status === "closed" && flow.closure !== undefined ? `closed ${flow.closure.kind}: ${flow.closure.reason}` : undefined;
}

/** Flow 565: closed flows counted per kind, for the list header. */
export function closedSummaryLine(flows: readonly FlowGovernance[]): string | undefined {
  const counts = closedCountsByKind(flows);
  const parts = Object.entries(counts).map(([kind, count]) => `${kind} ${count}`);
  return parts.length === 0 ? undefined : `closed (not done): ${parts.join(", ")}`;
}

/** The actions row under the list, for the selected flow. */
export function formatActionLine(
  flow: FlowGovernance | undefined,
  offer: CloseOffer | undefined,
  confirming: { id: string; typed: string; branch: string | undefined } | undefined,
): string {
  if (confirming !== undefined) {
    const branch = confirming.branch !== undefined ? ` on branch ${confirming.branch}` : "";
    return `Close flow ${confirming.id}${branch}: type ${confirming.id} and press Enter — ${confirming.typed || "…"} (any other key cancels)`;
  }
  if (flow === undefined) return "";
  if (flow.status === "done") return `${flow.id} is done — nothing to check or close`;
  // The row is cut at the panel width (42 characters on an 80-column terminal), so the command comes first.
  if (flow.status === "closed") return `keryx flow reopen ${flow.id} --reason "<why>" — ${flow.id} is closed; run it in a terminal to reopen`;
  const close =
    offer === undefined || offer.kind === "none"
      ? `close: ${offer?.reason ?? "press c to check first"}`
      : offer.kind === "confirm-in-terminal"
        ? `close needs \`keryx flow confirm ${flow.id}\` in a terminal, then \`keryx flow complete ${flow.id} --confirm-token <token>\``
        : `[d] complete ${flow.id}`;
  return `[c] check ${flow.id}   ${close}`;
}

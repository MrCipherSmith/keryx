// Flow 291 — assembling, rendering and persisting the governance report
// (AC1-AC9 combined). Read-only over recorded artifacts (AC5); the only
// files this module writes are its own report artifacts (AC6).

import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pathExists, writeFileAtomic } from "../lib/fs";
import { readJsonObjectFile } from "../lib/json";
import { formatCompletionException } from "../flow/completion-exceptions";
import type { CompletionException } from "../flow/types";
import { listProjects } from "../lib/project-registry";
import { collectProjectGovernance } from "./aggregate";
import { renderEffectLine, renderSummaryLine } from "./flow-narrative";
import type { FlowAcceptance, FlowDispatch, FlowGovernance, GovernanceFilters, GovernanceReport, GovernanceReportRead, ProjectGovernance } from "./types";

export const GOVERNANCE_SCHEMA_VERSION = 1 as const;

type CompletionMode = { cleanCompletion?: boolean; exceptions?: CompletionException[] };

/** Missing legacy metadata is unknown, not evidence of a clean completion. */
function completionMode(record: CompletionMode): string {
  if (record.cleanCompletion === false || record.exceptions?.length) return "completed with exceptions";
  return record.cleanCompletion === true ? "clean completion" : "not recorded";
}

function renderCompletionExceptions(record: CompletionMode): string[] {
  return (record.exceptions ?? []).map((exception) => {
    const question = exception.hostQuestion;
    return `    exception: ${formatCompletionException(exception)}; confirmed via ${exception.confirmedVia}` +
      ` at ${exception.at}; operator words: ${exception.operatorWords}` +
      (question ? `; host question: ${question.source}:${question.ref} at ${question.time}` +
        `; question: ${question.questionText}; answer: ${question.answerText}` : "");
  });
}

function attemptResult(attempt: CompletionMode & { passed: boolean }): string {
  if (!attempt.passed) return "failed";
  const mode = completionMode(attempt);
  if (mode === "completed with exceptions") return "passed with exceptions";
  return mode === "clean completion" ? "passed (clean completion)" : "passed (completion mode: not recorded)";
}

export function governanceDataRoot(cwd: string): string {
  return path.join(cwd, ".metaproject", "data", "governance");
}

function artifactPaths(cwd: string): { markdown: string; json: string } {
  const artifacts = path.join(governanceDataRoot(cwd), "artifacts");
  return { markdown: path.join(artifacts, "latest.md"), json: path.join(artifacts, "latest.json") };
}

export type BuildGovernanceReportOptions = {
  cwd: string;
  filters: GovernanceFilters;
  allProjects: boolean;
  now: () => Date;
  /** Injectable for tests: overrides where the user-global registry is read from. */
  registryDir?: string | undefined;
};

/**
 * AC8: the current project, plus — only with `--all-projects` — every other
 * project in the user-global registry. A registered project whose path is
 * missing or unreadable is included with `state: "skipped"` and a reason,
 * never dropped and never allowed to fail the whole report (the same
 * warning-collection discipline `listProjects()` itself applies).
 */
export async function buildGovernanceReport(options: BuildGovernanceReportOptions): Promise<GovernanceReport> {
  const { cwd, filters, allProjects, now } = options;
  const roots: Array<{ root: string; displayName: string | undefined }> = [{ root: cwd, displayName: undefined }];

  if (allProjects) {
    const warnings: string[] = [];
    const registered = listProjects(options.registryDir, (message) => warnings.push(message));
    const seen = new Set([path.resolve(cwd)]);
    for (const entry of registered) {
      const resolved = path.resolve(entry.path);
      if (seen.has(resolved)) {
        continue;
      }
      seen.add(resolved);
      roots.push({ root: entry.path, displayName: entry.displayName });
    }
  }

  const projects: ProjectGovernance[] = [];
  for (const { root, displayName } of roots) {
    try {
      if (!(await pathExists(root))) {
        projects.push({
          root,
          displayName,
          state: "skipped",
          reason: "project path does not exist on this machine",
          flows: [],
          triggerSpend: { state: "unreadable", reason: "project path does not exist" },
          policyDecisions: { recorded: false, reason: "project path does not exist; nothing could be read" },
        });
        continue;
      }
      projects.push(await collectProjectGovernance(root, filters, displayName));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      projects.push({
        root,
        displayName,
        state: "skipped",
        reason,
        flows: [],
        triggerSpend: { state: "unreadable", reason },
        policyDecisions: { recorded: false, reason: "project could not be read" },
      });
    }
  }

  return {
    schemaVersion: GOVERNANCE_SCHEMA_VERSION,
    generatedAt: now().toISOString(),
    filters,
    allProjects,
    projects,
  };
}

/** USD as every governance surface prints it: 4 decimals, trailing zeros trimmed; `not recorded` for undefined. */
export function usd(value: number | undefined): string {
  return value === undefined ? "not recorded" : `$${value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
}

function tokens(value: number | undefined): string {
  return value === undefined ? "not recorded" : value.toLocaleString("en-US");
}

function identityLine(identity: { value: string | null; basis: string; source: string } | undefined): string {
  if (identity === undefined) {
    return "not recorded";
  }
  return `${identity.value ?? "unknown"} [${identity.basis}]`;
}

/**
 * Acceptance layer W0: the per-flow coverage column. A flow with no recorded
 * kinds — frozen before they existed, or read from a report stored before this
 * field did (`acceptance` undefined) — is FULLY unclassified, stated as such; it
 * is never printed as `0/0` and never as `none`.
 */
export function renderAcceptanceLine(acceptance: FlowAcceptance | undefined): string {
  if (acceptance === undefined || !acceptance.recorded) {
    const total = acceptance?.total;
    if (acceptance?.frozen === false) {
      return `acceptance coverage: not frozen yet (${total ?? 0} criteria drafted; kinds are read at freeze)`;
    }
    return total === undefined
      ? "acceptance coverage: not recorded (predates verification kinds; every criterion reads unclassified)"
      : `acceptance coverage: 0/${total} runnable (0%) — all ${total} unclassified (predates verification kinds)`;
  }
  const { counts } = acceptance;
  const total = acceptance.total ?? 0;
  const percent = total === 0 ? 0 : Math.round((acceptance.runnable / total) * 100);
  return (
    `acceptance coverage: ${acceptance.runnable}/${total} runnable (${percent}%) — ` +
    `exec ${counts.exec}, invariant ${counts.invariant}, judged ${counts.judged}, none ${counts.none}, unclassified ${counts.unclassified}`
  );
}

/** Flow 565: closed flows counted per closure kind, in a stable order. */
export function closedCountsByKind(flows: readonly FlowGovernance[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const flow of flows) {
    if (flow.status !== "closed") continue;
    const kind = flow.closure?.kind ?? "unknown";
    counts[kind] = (counts[kind] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)));
}

/** Markdown rendering — the human half of the artifact pair (AC6). */
export function renderGovernanceMarkdown(report: GovernanceReport): string {
  const lines: string[] = [
    "# Governance report",
    "",
    `generated_at: ${report.generatedAt}`,
    `filters: ${
      Object.entries(report.filters)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => `${key}=${value}`)
        .join(", ") || "none"
    }`,
    `all_projects: ${report.allProjects}`,
    "",
  ];

  for (const project of report.projects) {
    lines.push(`## Project: ${project.displayName ?? project.root}`);
    lines.push("");
    lines.push(`path: ${project.root}`);
    if (project.state === "skipped") {
      lines.push(`state: skipped (${project.reason ?? "unknown reason"})`);
      lines.push("");
      continue;
    }

    lines.push(`trigger spend (project-wide total): ${renderTriggerSpendLine(project.triggerSpend)}`);
    lines.push(`policy decisions: ${project.policyDecisions.recorded ? "recorded" : "not recorded"} (${project.policyDecisions.reason})`);
    lines.push("");

    if (project.flows.length === 0) {
      lines.push("_No flows matched._");
      lines.push("");
      continue;
    }

    // Flow 565: a closed flow is its own group, split by kind, and is never counted as done.
    const closedByKind = closedCountsByKind(project.flows);
    const closedTotal = project.flows.filter((flow) => flow.status === "closed").length;
    if (closedTotal > 0) {
      lines.push(`closed (not done): ${closedTotal} — ${Object.entries(closedByKind).map(([kind, count]) => `${kind} ${count}`).join(", ")}`);
    }
    const localCount = project.flows.filter((flow) => flow.localStorage === true).length;
    if (localCount > 0) lines.push(`flows with the folder-committed gate skipped by local package storage: ${localCount}`);
    if (closedTotal > 0 || localCount > 0) lines.push("");

    for (const flow of project.flows) {
      lines.push(`### ${flow.id} — ${flow.title}`);
      lines.push("");
      lines.push(`status: ${flow.status}`);
      if (flow.closure !== undefined) lines.push(`closure: ${flow.closure.kind} at ${flow.closure.closedAt} — ${flow.closure.reason}`);
      if (flow.localStorage === true) lines.push("package storage: local (folder-committed gate skipped)");
      lines.push(renderSummaryLine(flow.summary));
      lines.push(renderEffectLine(flow.effect));
      lines.push(`owner: ${identityLine(flow.owner)}`);
      lines.push(
        `review spend: spent=${usd(flow.spend.spentUsd)} (rounds_with_spent=${flow.spend.roundsWithSpentUsd}), ` +
          `input_tokens=${tokens(flow.spend.inputTokens)} (rounds=${flow.spend.roundsWithInputTokens}), ` +
          `output_tokens=${tokens(flow.spend.outputTokens)} (rounds=${flow.spend.roundsWithOutputTokens}), ` +
          `rounds_with_cost=${flow.spend.roundsWithCost}/${flow.spend.roundsTotal}`,
      );

      lines.push(renderAcceptanceLine(flow.acceptance));

      if (!flow.confirmations.recorded) {
        lines.push("confirmations: not recorded (predates signing)");
      } else {
        if (flow.confirmations.criteria.length === 0) {
          lines.push("confirmations: none yet");
        } else {
          for (const criterion of flow.confirmations.criteria) {
            lines.push(`  ${criterion.criterion}: confirmed_at=${criterion.confirmedAt} by ${identityLine(criterion.identity)}`);
          }
        }
        lines.push(
          `completion signature: ${
            flow.confirmations.completionSignature === undefined
              ? "not recorded"
              : `${identityLine(flow.confirmations.completionSignature.identity)} at ${flow.confirmations.completionSignature.at}${
                  flow.confirmations.completionSignature.confirmation
                    ? ` + terminal token ${flow.confirmations.completionSignature.confirmation.tokenRef} ` +
                      `(minted ${flow.confirmations.completionSignature.confirmation.mintedAt}; an interactive step, not proof of who)`
                    : ""
                }`
          }`,
        );
        const signature = flow.confirmations.completionSignature;
        if (signature !== undefined) {
          lines.push(`completion mode: ${completionMode(signature)}`);
          lines.push(...renderCompletionExceptions(signature));
        }
      }

      if (!flow.gateOutcomes.recorded) {
        lines.push("gate outcomes: not recorded");
      } else {
        lines.push(`gate outcomes: ${flow.gateOutcomes.attempts.length} attempt(s) recorded`);
        flow.gateOutcomes.attempts.forEach((attempt, index) => {
          lines.push(
            `  attempt ${index + 1} (${attempt.at}): ${attemptResult(attempt)} — ` +
              attempt.gates.map((gate) => `${gate.name}=${gate.status}`).join(", "),
          );
          lines.push(...renderCompletionExceptions(attempt));
        });
      }
      lines.push(...renderFlowDispatchLines(flow.dispatch));
      lines.push("");
    }
  }

  return `${lines.join("\n").trimEnd()}\n`;
}

/**
 * AC1, AC2: this flow's unattended trigger-dispatch runs — spend, outcome and
 * denials, joined from the same ledger `renderTriggerSpendLine` reads at the
 * project level. An open reservation is its own line, "reserved, not spent"
 * — never folded into `spent=`.
 *
 * Review fix (PR #659): this flow's `spent=` is included in the project's
 * trigger spend above, not an amount on top of it — the line says so
 * explicitly so the two are never read as additive.
 */
function renderFlowDispatchLines(dispatch: FlowDispatch): string[] {
  if (dispatch.state === "absent") {
    return ["dispatch runs: none (no trigger has ever fired for this flow)"];
  }
  if (dispatch.state === "unreadable") {
    return [`dispatch runs: not recorded (${dispatch.reason})`];
  }
  const { spend, runs, openReservations } = dispatch;
  if (runs.length === 0 && openReservations.length === 0) {
    return ["dispatch runs: none"];
  }
  const lines = [
    `dispatch runs: spent=${usd(spend.spentUsd)} across ${spend.runsWithCostRecorded} run(s) with recorded cost; ` +
      `${spend.runsWithCostNotRecorded} run(s) with cost not recorded (never counted as $0); ` +
      `${openReservations.length} open reservation(s) totaling ${usd(spend.openReservedUsd)} (reserved, not spent); ` +
      `${spend.runsTotal} run(s) total ` +
      `(included in the project's trigger spend above — not additive)`,
  ];
  for (const run of runs) {
    lines.push(
      `  ${run.trigger} run ${run.runId}${run.task !== undefined ? ` (task ${run.task})` : ""} at ${run.at}: ` +
        `outcome=${run.outcome} cost=${run.cost.recorded ? usd(run.cost.usd) : "not recorded"}` +
        (run.denials.length > 0 ? `, ${run.denials.length} denial(s)` : ""),
    );
    for (const denial of run.denials) {
      lines.push(`    denied: ${denial.tool} — ${denial.reason}`);
    }
  }
  for (const reservation of openReservations) {
    lines.push(
      `  ${reservation.trigger} run ${reservation.runId} at ${reservation.at}: ${usd(reservation.usd)} reserved, not spent (no closing record yet)`,
    );
  }
  return lines;
}

/**
 * Same `usd()` formatter review spend uses — one place a figure becomes a
 * string, not two. Review fix (PR #659): `spentUsd` is the project's TRUE
 * total; the "of which …" clause states how much of it is ALSO shown under a
 * flow's own dispatch section, so a reader is told in the same line not to
 * add the two together.
 */
function renderTriggerSpendLine(spend: ProjectGovernance["triggerSpend"]): string {
  if (spend.state === "absent") {
    return `${usd(0)} (no trigger has ever run)`;
  }
  if (spend.state === "unreadable") {
    return `not recorded (${spend.reason})`;
  }
  return (
    `${usd(spend.spentUsd)} across ${spend.runsWithCostRecorded} run(s) with recorded cost; ` +
    `${spend.runsWithCostNotRecorded} run(s) fired with cost not recorded (never counted as $0); ` +
    `${spend.openReservations} open reservation(s) totaling ${usd(spend.openReservedUsd)} (reserved, not spent — open until the run closes it or \`keryx trigger resolve\`); ` +
    `${spend.runsTotal} run(s) total (${spend.openReservations} open); ` +
    `of which ${usd(spend.attributedToFlowsUsd)} is shown under flows below (not additive — do not sum project + flows)`
  );
}

/** AC6: write the sibling markdown+json artifact pair, following `keryx health run`'s convention. */
export async function writeGovernanceArtifacts(
  cwd: string,
  report: GovernanceReport,
): Promise<{ markdownPath: string; jsonPath: string }> {
  const { markdown, json } = artifactPaths(cwd);
  await mkdir(path.dirname(markdown), { recursive: true });
  // Flow 300 review F8: each file is replaced atomically (temp + rename), and
  // `latest.json` goes LAST — it is what the TUI's watcher and `show` read, so
  // when it changes, the `latest.md` beside it is already the matching one.
  await writeFileAtomic(markdown, renderGovernanceMarkdown(report));
  await writeFileAtomic(json, `${JSON.stringify(report, null, 2)}\n`);
  return { markdownPath: markdown, jsonPath: json };
}

/**
 * Shape-guarded reader — mirrors `src/health/service.ts`'s `readLatest` /
 * `hasGateShape`: a missing or malformed stored report is "no report yet",
 * never a crash and never silently treated as an empty-but-valid one.
 */
export async function readLatestGovernanceReport(cwd: string): Promise<GovernanceReportRead> {
  const { json } = artifactPaths(cwd);
  if (!(await pathExists(json))) {
    return { state: "absent" };
  }
  const read = await readJsonObjectFile(json);
  if (read.state !== "object") {
    return { state: "malformed", reason: `${json} did not contain a JSON object` };
  }
  const value = read.value;
  if (
    typeof value["schemaVersion"] !== "number" ||
    typeof value["generatedAt"] !== "string" ||
    !Array.isArray(value["projects"])
  ) {
    return { state: "malformed", reason: `${json} is missing schemaVersion/generatedAt/projects` };
  }
  return { state: "present", report: value as unknown as GovernanceReport };
}

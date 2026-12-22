// What Auto mode decided in a review package, for the readiness line and the published body. A gap nobody looked at must
// not read as a clean pass: on 2026-12-22 a round closed READY after Auto mode waived eight gates, 871 unreviewed files
// among them, each recorded as "waived by the operator".

import { readFile } from "node:fs/promises";
import path from "node:path";
import { readCoverageWaiver } from "./coverage-complete";
import { readOperatorDecisions, readPremiseDecisions } from "./operator-decisions";
import type { ReadinessWaiver } from "./types";

const AUTO = "auto-mode";

async function dispatchOf(packageDir: string): Promise<unknown> {
  try {
    return (JSON.parse(await readFile(path.join(packageDir, "research.json"), "utf8")) as { dispatch?: unknown }).dispatch;
  } catch {
    return undefined; // No ledger yet, or one the research gate reports itself.
  }
}

/**
 * One line per decision Auto mode took that leaves something unchecked or drops a finding, in English (it is published).
 * An `uphold` answer is not listed: it keeps the finding. Of several decisions of one kind only the latest stands.
 */
export async function autoModeDecisions(packageDir: string, readinessWaivers: readonly ReadinessWaiver[] = []): Promise<string[]> {
  const lines: string[] = [];
  const coverage = readCoverageWaiver(await dispatchOf(packageDir));
  if (coverage?.confirmedVia === AUTO) lines.push(`coverage: ${coverage.files.length} in-scope file(s) not reviewed`);
  const decisions = await readOperatorDecisions(packageDir);
  const mutation = decisions.filter((decision) => decision.kind === "mutation-waiver").at(-1);
  if (mutation?.confirmedVia === AUTO) lines.push(`mutation pass: ${mutation.subject?.items.length ?? "the"} proposed mutant(s) not run`);
  // The two kinds below are the operator's now; a package closed by an earlier keryx can still carry them.
  const reviewers = decisions.filter((decision) => decision.kind === "reviewer-override").at(-1);
  if (reviewers?.confirmedVia === AUTO) lines.push(`reviewers: ${reviewers.subject?.items.join(", ") || "a smaller set than required"} left out`);
  for (const waiver of readinessWaivers) if (waiver.confirmedVia === AUTO) lines.push(`readiness: ${waiver.item} did not pass`);
  const answers = new Map((await readPremiseDecisions(packageDir)).map((decision) => [decision.finding, decision]));
  const dismissed = [...answers.values()].filter((decision) => decision.answer === "dismiss" && decision.confirmedVia === AUTO);
  if (dismissed.length > 0) lines.push(`dismissed findings: ${dismissed.map((decision) => decision.finding).join(", ")}`);
  return lines;
}

/** The block a published review opens with when Auto mode left something unchecked; "" when it did not. */
export function autoDecisionsNote(lines: readonly string[]): string {
  return lines.length === 0 ? "" : `**Accepted by Auto mode, no person confirmed it:**\n${lines.map((line) => `- ${line}`).join("\n")}`;
}

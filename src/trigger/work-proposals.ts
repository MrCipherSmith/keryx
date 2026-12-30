// The results of working schedules (`action.work`), each waiting for the operator.
//
// A proposal is what a run prepared and did not send: a commit on a local branch, or a finished review.
// `keryx schedule publish <id>` sends exactly one, after showing it; `keryx schedule discard <id>` drops it.
// A schedule that carries the matching permission (`action.work.allow`) sends its own through the same code.
//
//   - `.metaproject/data/trigger/work/<id>.json`, never committed (`./store.ts` lists `work/` in the
//     `.gitignore` there), and out of an unattended agent's reach (`./unattended.ts` protects the directory);
//   - signed with this machine's schedule key, like the schedule itself. A file someone committed or edited
//     does not verify, so it can neither be shown as a result nor published;
//   - `attempts.json` beside them counts work that ended with no result, so the same work is not retried
//     on every fire. It decides only whether to try again, so it is not signed.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { isNotFound, withFileLock, writeFileAtomic } from "../lib/fs";
import { ensureLocksDir, keryxLocksDir } from "../lib/maintenance-lock";
import { readScheduleKey, scheduleMac } from "./schedule-key";
import { triggerDataDir } from "./record";
import { ensureTriggerDataIgnored } from "./store";
import type { WorkItem } from "./work-items";

export type WorkProposalStatus = "pending" | "published" | "discarded" | "superseded";

/** One command the agent ran in the sandbox, as evidence of what was checked. */
export interface WorkCommand {
  readonly command: string;
  readonly ok: boolean;
}

/** The commit a fix consists of, and where publishing it goes. */
export interface WorkChange {
  /** The local branch that holds the commit. */
  readonly branch: string;
  readonly commit: string;
  /** The commit it was made on: the pull request's head, or the default branch's tip. */
  readonly base: string;
  /** The remote branch it is pushed to. */
  readonly target: string;
  /** The pull request's base branch. */
  readonly baseBranch: string;
  readonly message: string;
  readonly files: readonly string[];
  readonly commands: readonly WorkCommand[];
  /** Ids of the review comments this fix answers. */
  readonly answers: readonly string[];
}

export interface WorkProposal {
  readonly version: 1;
  readonly id: string;
  readonly schedule: string;
  readonly runId: string;
  readonly repo: string;
  /** The GitHub account the work was found with; publishing with another one is refused. */
  readonly login: string;
  readonly kind: WorkItem["kind"];
  readonly key: string;
  readonly number: number;
  readonly title: string;
  readonly url: string;
  /** Why this was picked, in keryx's words. */
  readonly reason: string;
  /** The agent's own account of what it did. */
  readonly summary: string;
  readonly createdAt: string;
  readonly status: WorkProposalStatus;
  readonly decidedAt?: string;
  /** Who sent it: the operator, or the schedule under its own permission. */
  readonly sentBy?: "operator" | "schedule";
  /** Where it went once published. */
  readonly resultUrl?: string;
  /** `pr-fix` and `issue-fix`. */
  readonly change?: WorkChange;
  /** `review`: the managed review package, and the reviewed commit. */
  readonly review?: { readonly packageId: string; readonly head: string };
}

const ID = /^(?:pr|issue|review)[1-9][0-9]{0,8}-[0-9a-f]{8}$/;
const ATTEMPTS_KEPT = 500;

export function newProposalId(kind: WorkItem["kind"], number: number): string {
  return `${kind === "pr-fix" ? "pr" : kind === "issue-fix" ? "issue" : "review"}${number}-${randomBytes(4).toString("hex")}`;
}

function workDir(projectRoot: string): string {
  return path.join(triggerDataDir(projectRoot), "work");
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/** The project is part of what is signed: a proposal copied into another checkout does not verify there. */
function mac(projectRoot: string, key: Buffer, proposal: unknown): string {
  return scheduleMac(key, canonical({ workProposal: proposal, project: path.resolve(projectRoot) }));
}

export async function writeProposal(projectRoot: string, proposal: WorkProposal): Promise<void> {
  if (!ID.test(proposal.id)) throw new Error(`invalid proposal id "${proposal.id}"`);
  const key = readScheduleKey();
  if (!key.ok) throw new Error(key.reason);
  await ensureTriggerDataIgnored(projectRoot);
  await mkdir(workDir(projectRoot), { recursive: true });
  await writeFileAtomic(path.join(workDir(projectRoot), `${proposal.id}.json`), `${JSON.stringify({ proposal, mac: mac(projectRoot, key.key, proposal) }, null, 2)}\n`);
}

export type ProposalRead = { readonly ok: true; readonly proposal: WorkProposal } | { readonly ok: false; readonly id: string; readonly reason: string };

export async function readProposal(projectRoot: string, id: string): Promise<ProposalRead> {
  if (!ID.test(id)) return { ok: false, id, reason: `no result "${id}" (keryx schedule proposals lists them)` };
  const key = readScheduleKey();
  if (!key.ok) return { ok: false, id, reason: key.reason };
  let raw: { proposal?: WorkProposal; mac?: unknown };
  try {
    raw = JSON.parse(await readFile(path.join(workDir(projectRoot), `${id}.json`), "utf8")) as typeof raw;
  } catch (error) {
    return { ok: false, id, reason: isNotFound(error) ? `no result "${id}" (keryx schedule proposals lists them)` : `result ${id} could not be read` };
  }
  const claimed = typeof raw?.mac === "string" && /^[0-9a-f]{64}$/.test(raw.mac) ? Buffer.from(raw.mac, "hex") : undefined;
  if (claimed === undefined || raw.proposal?.id !== id || !timingSafeEqual(claimed, Buffer.from(mac(projectRoot, key.key, raw.proposal), "hex"))) {
    return { ok: false, id, reason: `result ${id} is not what a schedule on this machine wrote, so it is not used` };
  }
  return { ok: true, proposal: raw.proposal };
}

/** Every proposal, newest first; unreadable ones are returned with their reason, never dropped. */
export async function listProposals(projectRoot: string): Promise<ProposalRead[]> {
  let names: string[];
  try {
    names = await readdir(workDir(projectRoot));
  } catch (error) {
    if (isNotFound(error)) return [];
    throw error;
  }
  const ids = names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5)).filter((id) => ID.test(id));
  const reads = await Promise.all(ids.map((id) => readProposal(projectRoot, id)));
  const at = (read: ProposalRead): string => (read.ok ? read.proposal.createdAt : "");
  return reads.sort((a, b) => (at(a) < at(b) ? 1 : at(a) > at(b) ? -1 : 0));
}

/** Run `act` on a pending proposal, alone: two publishes of one result cannot both go out. */
export async function withPendingProposal<T>(projectRoot: string, id: string, act: (proposal: WorkProposal) => Promise<T>): Promise<T> {
  await ensureLocksDir(projectRoot);
  if (!ID.test(id)) throw new Error(`no result "${id}" (keryx schedule proposals lists them)`);
  return withFileLock(path.join(keryxLocksDir(projectRoot), `work-${id}.lock`), async () => {
    const read = await readProposal(projectRoot, id);
    if (!read.ok) throw new Error(read.reason);
    if (read.proposal.status !== "pending") {
      throw new Error(`result ${id} is already ${read.proposal.status}${read.proposal.resultUrl !== undefined ? `: ${read.proposal.resultUrl}` : ""}`);
    }
    return act(read.proposal);
  }, { timeoutMs: 0 });
}

/** Close a proposal. The caller holds its lock (`withPendingProposal`). */
export async function decideProposal(
  projectRoot: string, proposal: WorkProposal, status: Exclude<WorkProposalStatus, "pending">, now: Date,
  sent?: { readonly by: "operator" | "schedule"; readonly url: string },
): Promise<WorkProposal> {
  const decided: WorkProposal = { ...proposal, status, decidedAt: now.toISOString(), ...(sent !== undefined ? { sentBy: sent.by, resultUrl: sent.url } : {}) };
  await writeProposal(projectRoot, decided);
  return decided;
}

function attemptsPath(projectRoot: string): string {
  return path.join(workDir(projectRoot), "attempts.json");
}

export async function readAttempts(projectRoot: string): Promise<Record<string, number>> {
  try {
    const raw = JSON.parse(await readFile(attemptsPath(projectRoot), "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter((entry): entry is [string, number] => Number.isSafeInteger(entry[1]) && (entry[1] as number) > 0));
  } catch (error) {
    if (isNotFound(error) || error instanceof SyntaxError) return {};
    throw error;
  }
}

/** Count one attempt at `key`, before the model starts: a run killed midway still counts. */
export async function countAttempt(projectRoot: string, key: string): Promise<void> {
  await ensureLocksDir(projectRoot);
  await withFileLock(path.join(keryxLocksDir(projectRoot), "work-attempts.lock"), async () => {
    const { [key]: count = 0, ...rest } = await readAttempts(projectRoot);
    await ensureTriggerDataIgnored(projectRoot);
    await mkdir(workDir(projectRoot), { recursive: true });
    // Re-inserted last, so the oldest keys are the ones dropped.
    const next = [...Object.entries(rest), [key, count + 1] as const].slice(-ATTEMPTS_KEPT);
    await writeFileAtomic(attemptsPath(projectRoot), `${JSON.stringify(Object.fromEntries(next))}\n`);
  }, { timeoutMs: 10_000 });
}

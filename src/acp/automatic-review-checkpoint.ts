import { createHash, randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { hostname } from "node:os";
import path from "node:path";
import { z } from "zod";

import { DEFAULT_MAX_ROUNDS, ModelRequestBudgetStop } from "../commands/round-limit";

import { MAX_CONFIG_FILE_BYTES, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { acquireLeaseSync, isNotFound, processIsAlive } from "../lib/fs";
import { mapBounded } from "../lib/map-bounded";
import type { ProviderPort } from "../harness/provider/types";
import { deskOptionsKey } from "../review/desk-run-options";
import { splitUsage } from "../review/dispatch-usage";
import { finishedDesktopAssignment } from "../review/desktop-assignment-result";
import { scopedFile } from "../review/report-overlay";
import { readReviewState } from "../review/review-state";
import { reviewLaunchOptions, type HostedAutomaticReview } from "./session-review-store";
import { automaticReviewStart, managedReviewTarget } from "./session-reviews-contract";

const VERSION = 1;
const count = z.number().int().nonnegative();
const verdict = z.enum(["approve", "comment", "request-changes"]);
const stage = z.enum(["planning", "dispatching", "reconciling", "ready", "paused"]);
const plan = z.object({ slices: count, waves: count, assignments: z.object({ done: count, total: count }) });
const resultPath = z.string().regex(/^raw\/[\w-]+-w[1-9]\d*\.txt$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const assignment = z.object({ key: z.string().min(1).max(256), ref: resultPath });
const sliceSchema = z.object({ size: count.min(1).max(DEFAULT_MAX_ROUNDS), requests: count.max(DEFAULT_MAX_ROUNDS), advanced: z.boolean(), exhausted: z.boolean() });
const EMPTY_SLICE_LIMIT = 2;
const progressSchema = z.object({
  startedAt: count, stage, plan: plan.nullable(), planRevision: hash.nullable(),
  results: z.array(assignment.extend({ digest: hash })), pending: z.array(assignment),
  counters: z.object({ requests: count, inputTokens: count, outputTokens: count, tokens: count, waves: count, emptySlices: count }),
  lastDecision: z.enum(["running", "paused", "stopped", "complete"]), verdict: verdict.nullable(),
  slice: sliceSchema.optional(), fixedDispatch: hash.optional(),
  receipts: z.array(assignment.extend({ bodyDigest: hash })).max(256).optional(),
  milestones: z.array(z.enum(["planned", "completion-gate"])).max(2).optional(),
});

export type AutoReviewProgress = z.infer<typeof progressSchema>;
export type AutoReviewCheckpoint = HostedAutomaticReview & { generation: string; progress: AutoReviewProgress };
export const automaticReviewCheckpointPath = (dir: string): string => path.join(dir, "automatic-review-checkpoint.json");

const packageRef = z.object({ id: z.string().regex(/^[a-z0-9][a-z0-9.-]*$/i), dir: z.string(), attemptId: z.string().min(1) });
const storedRun = z.object({ start: z.unknown(), target: z.unknown(), settings: z.unknown(), deadline: count.optional(),
  package: packageRef.optional(), generation: z.uuid(), progress: progressSchema });
const envelope = z.object({ version: z.literal(VERSION), runs: z.array(storedRun) });

function decodeRun(value: z.infer<typeof storedRun>, sessionId: string): AutoReviewCheckpoint {
  const target = managedReviewTarget(value.target);
  const start = target && automaticReviewStart(value.start, sessionId, target);
  const settings = reviewLaunchOptions(value.settings);
  if (!start || target?.round === undefined || settings?.mode !== "auto") throw new Error("Invalid saved launch binding.");
  if (value.package && (!path.isAbsolute(value.package.dir) || path.basename(value.package.dir) !== value.package.id)) {
    throw new Error("Invalid saved package binding.");
  }
  return { start, target: { ...target, round: target.round }, settings, generation: value.generation, progress: value.progress,
    ...(value.deadline !== undefined && { deadline: value.deadline }), ...(value.package && { package: value.package }) };
}

export function readAutoReviewCheckpoints(dir: string, sessionId: string): Map<string, AutoReviewCheckpoint> {
  const file = automaticReviewCheckpointPath(dir);
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || (process.platform !== "win32" && (info.mode & 0o077) !== 0)) {
      throw new Error("Expected an owner-only regular file.");
    }
  } catch (cause) {
    if (isNotFound(cause)) return new Map();
    throw new Error("Auto review checkpoint is unreadable.", { cause });
  }
  const read = readConfigFile(file);
  if (!read.ok) throw new Error("Auto review checkpoint is unreadable.");
  let raw: unknown;
  try { raw = JSON.parse(read.text); }
  catch (cause) { throw new Error("Auto review checkpoint is corrupt.", { cause }); }
  if (raw && typeof raw === "object" && "version" in raw && raw.version !== VERSION) {
    throw new Error("Auto review checkpoint has an unsupported version.");
  }
  try {
    const { runs } = envelope.parse(raw);
    const decoded = new Map(runs.map(value => {
      const run = decodeRun(value, sessionId);
      return [run.target.reviewId, run] as const;
    }));
    if (decoded.size !== runs.length) throw new Error("Duplicate saved launch binding.");
    return decoded;
  } catch (cause) {
    throw new Error("Auto review checkpoint is corrupt.", { cause });
  }
}

function initialProgress(): AutoReviewProgress {
  return { startedAt: Date.now(), stage: "planning", plan: null, planRevision: null, results: [], pending: [],
    counters: { requests: 0, inputTokens: 0, outputTokens: 0, tokens: 0, waves: 0, emptySlices: 0 }, lastDecision: "running", verdict: null };
}

/** Exclusive for the whole Auto turn, including ACP connections sharing a process/session lease. */
export function ownAutoReviewCheckpoint(dir: string, sessionId: string, writable: () => boolean) {
  const file = automaticReviewCheckpointPath(dir);
  const host = hostname();
  const generation = randomUUID();
  const owner = acquireLeaseSync(`${file}.lease`, { host, pid: process.pid, token: generation, heartbeatAt: new Date().toISOString() }, {
    // Never age out a live owner. A dead local process can be reclaimed immediately.
    staleMs: Number.MAX_SAFE_INTEGER,
    reclaimIf: holder => holder.host === host && !processIsAlive(holder.pid),
  });
  if (!owner.ok) throw new Error("Another host owns this Auto review checkpoint.");
  const lease = owner.handle;
  function replace(reviewId: string, expected: string | undefined, next: AutoReviewCheckpoint) {
    if (!writable() || !lease.holds()) throw new Error("Auto review checkpoint owner changed.");
    const runs = readAutoReviewCheckpoints(dir, sessionId);
    if (runs.get(reviewId)?.generation !== expected) throw new Error("Auto review checkpoint generation changed.");
    runs.set(reviewId, next);
    const body = `${JSON.stringify({ version: VERSION, runs: [...runs.values()] })}\n`;
    if (Buffer.byteLength(body) > MAX_CONFIG_FILE_BYTES) throw new Error("Auto review checkpoint exceeds its size limit.");
    writeOwnerOnlyFileAtomic(file, body);
  }
  return {
    claim(run: HostedAutomaticReview, previous?: AutoReviewCheckpoint): AutoReviewCheckpoint {
      const sameRound = previous?.target.round === run.target.round && previous.target.headSha === run.target.headSha && previous.target.baseSha === run.target.baseSha;
      const next = { ...run, generation, progress: sameRound ? structuredClone(previous.progress) : initialProgress() };
      replace(run.target.reviewId, previous?.generation, next);
      return next;
    },
    save(run: AutoReviewCheckpoint): void {
      if (run.generation !== generation) throw new Error("Auto review checkpoint generation changed.");
      replace(run.target.reviewId, generation, run);
    },
    release: () => lease.release(),
  };
}

const digest = (text: string): string => createHash("sha256").update(text).digest("hex");

/** A lost or replaced result is uncertain, not permission to replay its assignment. */
export async function verifyCheckpointResults(run: AutoReviewCheckpoint): Promise<boolean> {
  if (!run.progress.results.length) return true;
  const dir = run.package?.dir;
  if (!dir) return false;
  try {
    const verified = await mapBounded(run.progress.results, 4, async ({ ref, digest: expected }) => {
      const text = await scopedFile(dir, ref, 256 * 1024);
      return text !== undefined && digest(text) === expected;
    });
    return verified.every(Boolean);
  } catch {
    return false; // Unreadable evidence cannot be treated as a missing assignment.
  }
}
const dispatch = z.object({ modelRouting: z.array(z.object({ result: z.string(), assignmentKey: assignment.shape.key, slices: z.array(z.string()) })).max(256) });

/** Workspace observations are evidence only, never launch authority or budget credits. */
export async function observeAutoReviewProgress(root: string, run: AutoReviewCheckpoint): Promise<void> {
  const { target, progress } = run;
  const review = await readReviewState(root, target.reviewId).catch(() => null);
  const round = review?.rounds.at(-1);
  if (!round || round.number !== target.round || round.baseSha !== target.baseSha || round.headSha !== target.headSha ||
      round.sessionId !== run.start.sessionId || round.settingsKey !== deskOptionsKey(run.settings)) return;
  const phase = stage.safeParse(round.state);
  if (!phase.success) return;
  progress.stage = phase.data;
  if (phase.data === "ready" && progress.lastDecision !== "stopped") progress.lastDecision = "complete";
  const parsed = plan.safeParse(round.plan);
  if (parsed.success) {
    progress.plan = parsed.data;
    progress.counters.waves = Math.max(progress.counters.waves, parsed.data.waves);
  }
  progress.verdict = verdict.safeParse(round.verdict).data ?? progress.verdict;
  if (run.package && round.package && path.resolve(root, round.package) === run.package.dir) {
    const before = progress.results.length;
    await observeAssignments(root, run.package.dir, progress);
    // PR round counters and stages are display data. Only validated results in
    // the fixed package dispatch earn continuation credit.
    if (progress.slice && progress.results.length > before) progress.slice.advanced = true;
  }
}

/** Only called at the host-verified planning or completion boundary, never on a PR status change. */
export function recordAutoReviewMilestone(progress: AutoReviewProgress, milestone: "planned" | "completion-gate"): boolean {
  if (!progress.slice) return false;
  const milestones = progress.milestones ??= [];
  if (milestones.includes(milestone)) return false;
  milestones.push(milestone);
  progress.slice.advanced = true;
  return true;
}

/** Bind the native writer's receipt to this package (not to text from the parent or a tool reply). */
export function recordSavedReviewAssignment(run: AutoReviewCheckpoint, receipt: { file: string; key: string; text: string }): boolean {
  if (!run.package || !run.progress.slice) return false;
  const ref = `raw/${path.basename(receipt.file)}`;
  const checked = assignment.safeParse({ key: receipt.key, ref });
  if (!checked.success || receipt.file !== path.join(run.package.dir, ref)) return false;
  const receipts = run.progress.receipts ??= [];
  if (run.progress.results.some(result => result.key === receipt.key || result.ref === ref)) return false;
  const prior = receipts.findIndex(r => r.ref === ref);
  const next = { ...checked.data, bodyDigest: digest(splitUsage(receipt.text).body.trim()) };
  if (prior >= 0) receipts[prior] = next;
  else if (receipts.length < 256) receipts.push(next);
  else return false;
  return true;
}

async function observeAssignments(root: string, dir: string, progress: AutoReviewProgress): Promise<void> {
  const [planText, queue] = await Promise.all([
    scopedFile(dir, "plan.json", 256 * 1024), scopedFile(dir, "desktop-dispatch.json", 256 * 1024),
  ]);
  if (planText && !progress.slice) progress.planRevision = digest(planText);
  if (!queue) return;
  let raw: unknown;
  try { raw = JSON.parse(queue); } catch { return; } // Keep prior evidence if the queue is unreadable.
  const checked = dispatch.safeParse(raw);
  if (!checked.success) return;
  if (progress.slice) {
    if (!planText || !checked.data.modelRouting.length) return;
    // Fix the assignment identities and their coverage, not the queue order or status.
    const revision = digest(planText);
    const routes = checked.data.modelRouting.map(route => JSON.stringify([
      route.assignmentKey, route.result, [...route.slices].sort(),
    ])).sort();
    const fixed = digest(JSON.stringify([revision, routes]));
    if (progress.fixedDispatch !== undefined && progress.fixedDispatch !== fixed) return;
    progress.fixedDispatch = fixed;
    progress.planRevision = revision;
  }
  const results = new Map(progress.results.map(result => [result.key, result]));
  const usedRefs = new Set(progress.results.map(result => result.ref));
  const pending = new Map<string, z.infer<typeof assignment>>();
  const receipts = new Map(progress.receipts?.map(receipt => [receipt.ref, receipt]));
  const observed = await mapBounded(checked.data.modelRouting, 4, async route => {
    const ref = `raw/${path.basename(route.result)}`;
    const file = path.join(dir, ref);
    if (!resultPath.safeParse(ref).success || (path.resolve(dir, route.result) !== file && path.resolve(root, route.result) !== file)) return;
    if (progress.slice && (usedRefs.has(ref) || results.has(route.assignmentKey))) return;
    const receipt = receipts.get(ref);
    if (progress.slice && receipt?.key !== route.assignmentKey) return { key: route.assignmentKey, ref, digest: undefined };
    const text = await scopedFile(dir, ref, 256 * 1024);
    const reviewer = path.basename(ref).replace(/-w[1-9]\d*\.txt$/, "");
    const key = route.assignmentKey;
    const complete = text && (!progress.slice || receipt?.bodyDigest === digest(splitUsage(text).body.trim())) &&
      finishedDesktopAssignment(text, reviewer, key, route.slices);
    return { key, ref, digest: complete ? digest(text) : undefined };
  });
  for (const entry of observed) {
    if (!entry || (progress.slice && (results.has(entry.key) || usedRefs.has(entry.ref)))) continue;
    if (entry.digest) {
      results.set(entry.key, { ...entry, digest: entry.digest });
      usedRefs.add(entry.ref);
    } else pending.set(entry.key, { key: entry.key, ref: entry.ref });
  }
  progress.results = [...results.values()];
  progress.pending = [...pending.values()];
}

/** Explicit Continue can open one more slice without erasing prior spend or empty slices. */
export function openAutoReviewSlice(progress: AutoReviewProgress, size: number): void {
  if (!progress.slice || progress.slice.exhausted) {
    progress.slice = { size, requests: 0, advanced: false, exhausted: false };
  }
}

/** Only a full slice changes the consecutive-empty count. */
export function settleAutoReviewSlice(progress: AutoReviewProgress, nextSize: number): void {
  const { slice, counters } = progress;
  if (!slice || slice.exhausted || slice.requests < slice.size) return;
  counters.emptySlices = slice.advanced ? 0 : counters.emptySlices + 1;
  slice.exhausted = counters.emptySlices >= EMPTY_SLICE_LIMIT;
  slice.requests = 0;
  slice.size = nextSize;
  slice.advanced = false;
}

export const AUTO_REVIEW_NO_PROGRESS = "Auto review paused: two consecutive slices without progress. Use Continue to resume.";

/** Persist before dispatch and on usage; neither compaction nor provider retries reset the slice. */
export function checkpointReviewProvider(provider: ProviderPort, run: AutoReviewCheckpoint, hooks: {
  save(): void; observe(): Promise<void>; sliceSize?: number;
}): ProviderPort {
  return {
    describe: () => provider.describe(),
    async *stream(request, options) {
      if (options.signal?.aborted) return;
      await hooks.observe();
      if (options.signal?.aborted) return;
      if (hooks.sliceSize !== undefined) {
        settleAutoReviewSlice(run.progress, hooks.sliceSize);
        if (run.progress.slice?.exhausted) {
          run.progress.lastDecision = "paused";
          hooks.save();
          throw new ModelRequestBudgetStop(AUTO_REVIEW_NO_PROGRESS);
        }
      }
      const { counters } = run.progress;
      counters.requests += 1;
      if (hooks.sliceSize !== undefined && run.progress.slice) run.progress.slice.requests += 1;
      hooks.save();
      let input = 0, output = 0, total = 0;
      for await (const event of provider.stream(request, options)) {
        const usage = event.kind === "usage_update" ? event.usage : undefined;
        if (usage) {
          const nextInput = Math.max(input, count.safeParse(usage.inputTokens).data ?? 0);
          const nextOutput = Math.max(output, count.safeParse(usage.outputTokens).data ?? 0);
          const nextTotal = Math.max(total, count.safeParse(usage.totalTokens).data ?? 0, nextInput + nextOutput);
          counters.inputTokens += nextInput - input;
          counters.outputTokens += nextOutput - output;
          counters.tokens += nextTotal - total;
          [input, output, total] = [nextInput, nextOutput, nextTotal];
          hooks.save();
        }
        yield event;
      }
    },
  };
}

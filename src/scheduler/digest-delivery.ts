// Flow 389 (AC6): getting the digest to the operator's Telegram.
//
// Delivery goes through `keryx serve`'s own Telegram path (`src/remote`), never a
// second bot client:
//   - the project has a live remote session   -> the digest goes into that session's topic,
//   - otherwise                               -> into the service topic "Digest"
//                                                (configurable: `action.digest.topic`).
//
// A run only ENQUEUES its message. The queue is `.metaproject/data/digest/<name>/delivery.json`,
// so a run started by `keryx trigger run` while serve is down is not lost: the serve ticker
// flushes it on its next tick. A flush that fails is written into the run's report
// (the "## Delivery" section) and retried with a growing delay, up to MAX_ATTEMPTS.
//
// Flow 562: the same queue also carries the one notification an `agent-task` run report may ask
// for (`../commands/trigger-agent-task.ts`), for every agent-task schedule, digest or not. The
// queue's lock (`delivery.lock`) is held only for file work, never across a network send: a flush
// CLAIMS the due messages under the lock (a lease, {@link CLAIM_LEASE_MS}), sends them with the
// lock released, and writes the outcomes back under the lock. An enqueue therefore never waits on
// Telegram, and a flush that dies mid-send only delays its messages until the lease runs out.
//
// What each answer from the hub means:
//   sent    -> done.
//   queued  -> Telegram or the network refused for now. The hub's durable outbound queue
//              owns the retry (it survives a restart), so the digest does NOT send it again;
//              the report says so.
//   refused -> the topic could not be created, or Telegram refused the text for good.
//              The digest keeps the message and retries it itself.

import { randomUUID } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import path from "node:path";
import { isNotFound, withFileLock, writeFileAtomic } from "../lib/fs";
import type { RemoteHub } from "../remote/hub";
import { digestScheduleDir, ensureDigestDataIgnored } from "./digest-snapshot";

export const DELIVERY_MAX_ATTEMPTS = 12;
const BACKOFF_BASE_MS = 5 * 60_000;
const BACKOFF_MAX_MS = 60 * 60_000;
/** How long a flush owns the messages it claimed. A flush that dies mid-send frees them after this. */
export const CLAIM_LEASE_MS = 10 * 60_000;
/**
 * How many due messages one claim takes. Each send can wait up to its transport timeout (30 s), so a
 * batch of this size stays well inside {@link CLAIM_LEASE_MS}; a longer backlog is claimed batch by batch.
 */
export const CLAIM_BATCH_SIZE = 10;
/** The enqueue and claim lock wait: file work only, so a short wait is plenty. */
const LOCK_WAIT_MS = 2000;
/** Writing a flush's outcomes back waits longer: giving up there would send its messages twice. */
const WRITE_BACK_WAIT_MS = 30_000;

export type DeliveryStatus = "sent" | "queued" | "failed" | "pending" | "gave-up";

export interface PendingDelivery {
  readonly runId: string;
  readonly text: string;
  /** The service topic used when the project has no remote session. */
  readonly topic: string;
  /** Repo-relative path of the run's report; delivery lines are appended to it. */
  readonly reportPath?: string;
  readonly attempts: number;
  readonly firstAt: string;
  readonly nextAt: string;
  /** Set while a flush is sending it: that flush's claim token, and when the claim lapses. */
  readonly claim?: string;
  readonly claimedUntil?: string;
}

export interface LastDelivery {
  readonly at: string;
  readonly runId: string;
  readonly status: DeliveryStatus;
  /** `session` (the project's remote topic) or `topic` (the service topic). */
  readonly target?: "session" | "topic";
  readonly topic?: string;
  readonly detail: string;
}

export interface DeliveryState {
  readonly version: 1;
  readonly last?: LastDelivery;
  readonly pending: readonly PendingDelivery[];
}

export type SinkResult = { readonly ok: true; readonly state: "sent" | "queued" } | { readonly ok: false; readonly reason: string };

/** What delivery needs from serve's Telegram path. A test passes a fake; production wraps the hub. */
export interface DigestSink {
  /** The id of this project's live remote session, if it has one. */
  sessionFor(projectRoot: string): string | undefined;
  sendToSession(sessionId: string, text: string): Promise<SinkResult>;
  sendToTopic(topic: string, text: string): Promise<SinkResult>;
}

/** The production sink: serve's own `RemoteHub`. */
export function hubSink(hub: Pick<RemoteHub, "list" | "sendToSessionTracked" | "sendToServiceTopic">): DigestSink {
  const norm = (p: string): string => path.resolve(p);
  return {
    sessionFor: (projectRoot) => hub.list().find((s) => s.status === "live" && s.project !== undefined && norm(s.project) === norm(projectRoot))?.sessionId,
    sendToSession: async (sessionId, text) => {
      const r = await hub.sendToSessionTracked(sessionId, text);
      return r.ok ? { ok: true, state: r.state } : { ok: false, reason: r.reason };
    },
    sendToTopic: async (topic, text) => {
      const r = await hub.sendToServiceTopic(topic, text);
      return r.ok ? { ok: true, state: r.state } : { ok: false, reason: r.reason };
    },
  };
}

export function deliveryPath(projectRoot: string, name: string): string {
  return path.join(digestScheduleDir(projectRoot, name), "delivery.json");
}

function lockPath(projectRoot: string, name: string): string {
  return path.join(digestScheduleDir(projectRoot, name), "delivery.lock");
}

function emptyState(): DeliveryState {
  return { version: 1, pending: [] };
}

function parseState(text: string): DeliveryState {
  try {
    const raw = JSON.parse(text) as { pending?: unknown; last?: unknown } | null;
    const pending: PendingDelivery[] = [];
    if (raw !== null && Array.isArray(raw.pending)) {
      for (const p of raw.pending as Array<Record<string, unknown>>) {
        if (typeof p?.["runId"] === "string" && typeof p["text"] === "string" && typeof p["topic"] === "string" && typeof p["attempts"] === "number" && typeof p["firstAt"] === "string" && typeof p["nextAt"] === "string") {
          pending.push({
            runId: p["runId"],
            text: p["text"],
            topic: p["topic"],
            ...(typeof p["reportPath"] === "string" ? { reportPath: p["reportPath"] } : {}),
            attempts: p["attempts"],
            firstAt: p["firstAt"],
            nextAt: p["nextAt"],
            ...(typeof p["claim"] === "string" && typeof p["claimedUntil"] === "string" ? { claim: p["claim"], claimedUntil: p["claimedUntil"] } : {}),
          });
        }
      }
    }
    const last = raw?.last as Record<string, unknown> | undefined;
    const validLast = last !== undefined && last !== null && typeof last["at"] === "string" && typeof last["runId"] === "string" && typeof last["status"] === "string" && typeof last["detail"] === "string";
    return {
      version: 1,
      ...(validLast ? { last: last as unknown as LastDelivery } : {}),
      pending,
    };
  } catch {
    return emptyState();
  }
}

/** The damage of a stored delivery state: what identifies it, and whether nothing of it can be used. Undefined when it is sound or absent. */
export async function deliveryStateDamage(projectRoot: string, name: string): Promise<{ readonly what: string; readonly unusable: boolean } | undefined> {
  let text: string;
  try {
    text = await readFile(deliveryPath(projectRoot, name), "utf8");
  } catch (error) {
    return isNotFound(error) ? undefined : { what: "unreadable", unusable: true };
  }
  try {
    const raw = JSON.parse(text) as { pending?: unknown; last?: unknown } | null;
    const kept = parseState(text);
    const sound = raw !== null && Array.isArray(raw.pending) && raw.pending.length === kept.pending.length && (raw.last === undefined) === (kept.last === undefined);
    return sound ? undefined : { what: text, unusable: false };
  } catch {
    return { what: text, unusable: true };
  }
}

/** The stored delivery state: the last delivery and what is still waiting. Empty when nothing was ever delivered. */
export async function readDeliveryState(projectRoot: string, name: string): Promise<DeliveryState> {
  try {
    return parseState(await readFile(deliveryPath(projectRoot, name), "utf8"));
  } catch (error) {
    if (isNotFound(error)) return emptyState();
    return emptyState();
  }
}

async function writeState(projectRoot: string, name: string, state: DeliveryState): Promise<void> {
  await ensureDigestDataIgnored(projectRoot);
  await writeFileAtomic(deliveryPath(projectRoot, name), `${JSON.stringify(state, null, 2)}\n`);
}

async function locked<T>(projectRoot: string, name: string, fn: () => Promise<T>, timeoutMs = LOCK_WAIT_MS): Promise<T | undefined> {
  await ensureDigestDataIgnored(projectRoot);
  try {
    return await withFileLock(lockPath(projectRoot, name), fn, { timeoutMs });
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Timed out waiting for lock:")) return undefined;
    throw error;
  }
}

/** Append one line to the run's report, under its "## Delivery" heading. A missing or pruned report is not an error. */
export async function appendDeliveryLine(projectRoot: string, reportPath: string | undefined, line: string): Promise<void> {
  if (reportPath === undefined) return;
  await appendFile(path.join(projectRoot, reportPath), `- ${line}\n`, "utf8").catch(() => {});
}

/**
 * Queue one message for delivery. It is sent by the next `flushDeliveries`. Returns `false` when
 * the queue's lock could not be taken in time and nothing was written; the caller must then treat
 * the message as NOT queued.
 */
export async function enqueueDelivery(
  projectRoot: string,
  name: string,
  item: { readonly runId: string; readonly text: string; readonly topic: string; readonly reportPath?: string },
  now: Date,
): Promise<boolean> {
  const written = await locked(projectRoot, name, async () => {
    const state = await readDeliveryState(projectRoot, name);
    const entry: PendingDelivery = {
      runId: item.runId,
      text: item.text,
      topic: item.topic,
      ...(item.reportPath !== undefined ? { reportPath: item.reportPath } : {}),
      attempts: 0,
      firstAt: now.toISOString(),
      nextAt: now.toISOString(),
    };
    await writeState(projectRoot, name, { ...state, pending: [...state.pending.filter((p) => p.runId !== item.runId), entry] });
    return true;
  });
  return written === true;
}

export function backoffMs(attempts: number): number {
  return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

export interface FlushResult {
  readonly runId: string;
  readonly status: DeliveryStatus;
  readonly detail: string;
}

function isClaimed(item: PendingDelivery, at: number): boolean {
  return item.claimedUntil !== undefined && Date.parse(item.claimedUntil) > at;
}

/** What happened to one claimed message, decided while no lock is held. */
interface SendOutcome {
  readonly item: PendingDelivery;
  readonly result: FlushResult;
  readonly last: LastDelivery;
  /** The message as it goes back into the queue, or `undefined` when it is done. */
  readonly keep?: PendingDelivery;
  readonly reportLine: string;
}

/**
 * Send every pending message that is due. Safe to call at any time: a second concurrent call finds
 * the due messages already claimed and sends nothing. The lock is held to claim and to write back,
 * never while a message is on its way to Telegram.
 */
export async function flushDeliveries(projectRoot: string, name: string, sink: DigestSink, now: () => Date): Promise<FlushResult[]> {
  // Claim and send in small batches: one lease over a long backlog would lapse before its last
  // messages were sent, and a second flusher could then send them again. A batch that fails stays
  // in the queue with a later `nextAt`, so the loop ends when no due message is left to claim.
  // Only what was due when the flush began is sent by it: a message enqueued meanwhile waits for the next flush.
  const scope: BatchScope = { only: undefined, done: new Set() };
  const results: FlushResult[] = [];
  for (;;) {
    const batch = await flushBatch(projectRoot, name, sink, now, scope);
    if (batch.length === 0) return results;
    results.push(...batch);
  }
}

interface BatchScope {
  only: Set<string> | undefined;
  readonly done: Set<string>;
}

async function flushBatch(projectRoot: string, name: string, sink: DigestSink, now: () => Date, scope: BatchScope): Promise<FlushResult[]> {
  const token = randomUUID();
  const claimed = await locked(projectRoot, name, async () => {
    const state = await readDeliveryState(projectRoot, name);
    const at = now().getTime();
    const allDue = state.pending.filter((item) => Date.parse(item.nextAt) <= at && !isClaimed(item, at));
    if (scope.only === undefined) scope.only = new Set(allDue.map((item) => item.runId));
    const only = scope.only;
    const due = allDue.filter((item) => only.has(item.runId) && !scope.done.has(item.runId)).slice(0, CLAIM_BATCH_SIZE);
    if (due.length === 0) return [] as PendingDelivery[];
    for (const item of due) scope.done.add(item.runId);
    const claimedUntil = new Date(at + CLAIM_LEASE_MS).toISOString();
    const ids = new Set(due.map((item) => item.runId));
    await writeState(projectRoot, name, {
      ...state,
      pending: state.pending.map((item) => (ids.has(item.runId) ? { ...item, claim: token, claimedUntil } : item)),
    });
    return due;
  });
  if (claimed === undefined || claimed.length === 0) return [];

  const outcomes: SendOutcome[] = [];
  for (const item of claimed) {
    const sessionId = sink.sessionFor(projectRoot);
    const target: "session" | "topic" = sessionId !== undefined ? "session" : "topic";
    const where = target === "session" ? "the project's remote session topic" : `the "${item.topic}" topic`;
    let outcome: SinkResult;
    try {
      outcome = sessionId !== undefined ? await sink.sendToSession(sessionId, item.text) : await sink.sendToTopic(item.topic, item.text);
    } catch (error) {
      outcome = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    const at = now().toISOString();
    const attempt = item.attempts + 1;
    const lastOf = (status: DeliveryStatus, detail: string): LastDelivery => ({ at, runId: item.runId, status, target, ...(target === "topic" ? { topic: item.topic } : {}), detail });
    if (outcome.ok && outcome.state === "sent") {
      const detail = `delivered to ${where}`;
      outcomes.push({ item, last: lastOf("sent", detail), result: { runId: item.runId, status: "sent", detail }, reportLine: `${at} ${detail} (attempt ${attempt})` });
    } else if (outcome.ok) {
      const detail = `Telegram did not take it yet — the remote outbound queue holds it for ${where} and retries`;
      outcomes.push({ item, last: lastOf("queued", detail), result: { runId: item.runId, status: "queued", detail }, reportLine: `${at} ${detail} (attempt ${attempt})` });
    } else if (attempt >= DELIVERY_MAX_ATTEMPTS) {
      const detail = `gave up after ${attempt} attempts: ${outcome.reason}`;
      outcomes.push({ item, last: lastOf("gave-up", detail), result: { runId: item.runId, status: "gave-up", detail }, reportLine: `${at} ${detail}` });
    } else {
      const retryAt = new Date(now().getTime() + backoffMs(attempt)).toISOString();
      const detail = `delivery to ${where} failed: ${outcome.reason}`;
      const { claim: _claim, claimedUntil: _until, ...rest } = item;
      outcomes.push({
        item,
        last: lastOf("failed", detail),
        result: { runId: item.runId, status: "failed", detail },
        keep: { ...rest, attempts: attempt, nextAt: retryAt },
        reportLine: `${at} ${detail} (attempt ${attempt}, retrying after ${retryAt})`,
      });
    }
  }

  // Write back under the lock. Only this flush's own claims are touched; a message enqueued (or
  // re-enqueued under the same run id) meanwhile is kept as it is.
  const wroteBack = await locked(
    projectRoot,
    name,
    async () => {
      const state = await readDeliveryState(projectRoot, name);
      const byId = new Map(outcomes.map((o) => [o.item.runId, o]));
      const pending: PendingDelivery[] = [];
      for (const item of state.pending) {
        const mine = item.claim === token ? byId.get(item.runId) : undefined;
        if (mine === undefined) pending.push(item);
        else if (mine.keep !== undefined) pending.push(mine.keep);
      }
      const last = outcomes[outcomes.length - 1]?.last ?? state.last;
      await writeState(projectRoot, name, { version: 1, ...(last !== undefined ? { last } : {}), pending });
      return true;
    },
    WRITE_BACK_WAIT_MS,
  );
  if (wroteBack !== true) {
    // The sends happened; their claims lapse after the lease and the messages go out again then.
    throw new Error(`the delivery queue of "${name}" stayed locked for ${WRITE_BACK_WAIT_MS / 1000}s; ${outcomes.length} outcome(s) were not written back and will be retried after the claim lapses`);
  }
  for (const o of outcomes) await appendDeliveryLine(projectRoot, o.item.reportPath, o.reportLine);
  return outcomes.map((o) => o.result);
}

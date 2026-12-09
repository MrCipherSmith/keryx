// Uploads ONE local session to the Team Hub
// (docs/requirements/hub-session-sync/protocol.md; specification.md 3.2, 5.1-5.3, 6).
//
// `uploadSession` returns a typed outcome and throws only for a programming
// error. It knows nothing about the outbox, the turn signal, timers or the
// command line; those call it.
//
// How one call runs:
//
//   1. Under a lock for the session directory (below), read the sync state. A
//      stopped session makes no request, unless the caller asked to retry a
//      limit stop: then the stop record stays in the state through the attempt
//      and is cleared only when the upload succeeds. A state that names another
//      Hub or project than the binding is refused: a session is never uploaded
//      to a Hub it was not created on.
//   2. One settings read: disabled sync and a token that cannot own a session
//      are refused before any session data leaves the machine; the limits are kept.
//   3. Serialize the session. With no sync state, create the Hub session (an
//      upsert on the origin, so a lost reply or a lost state file finds the same
//      session again) and adopt its counters. The create request carries
//      metadata and no history line.
//   4. Check every line and the totals against the Hub's limits. A violation
//      stops syncing with a record in the sync state; nothing is shortened or
//      partly sent.
//   5. Converge. The step planner (`upload-plan.ts`) looks at the acknowledged
//      counters and names the one request that brings the Hub closer to the
//      local history: a replace, an append, a context upload, a read of the
//      Hub's counters, or nothing. The loop performs it, writes the receipt
//      into the sync state and asks again, so a chunked upload, a resumed upload and a recovery from a stale
//      expectation are the same loop. A Hub refusal for the archive length or
//      the storage budget is checked against the Hub's counters first: the Hub
//      tests those limits before the expectations, so counters that are behind
//      can look like a limit.
//
// The pure part (request sizes, limit checks, the step planner) is `upload-plan.ts`;
// this file does the I/O and maps answers to outcomes.
//
// The lock: `<dataDir>/sync/locks/<sha256 of the session directory>.lock`, so
// nothing but the sync state file is added to the session directory. It is
// taken with the shared file lock (exclusive create, a nonce, stale takeover).
// That lock calls a holder abandoned by the age of the lock file, and an upload
// can run for minutes, so the holder refreshes the file's time every
// `UPLOAD_LOCK_HEARTBEAT_MS` while it still holds it and before each request it
// sends, and a lock is stale after `UPLOAD_LOCK_STALE_MS` without a refresh. A
// second process does not wait for an upload: it reports `busy`.
//
// A holder whose timers did not run for that long (a suspended machine, a
// blocked event loop) is alive and can lose its lock to another process. It
// finds out before it writes: every write of the sync state first checks that
// the lock file still carries this holder's nonce, and a holder that was
// displaced ends its call with `busy` and writes nothing more.
//
// The lock is keyed by the session directory as the store spells it. Every
// caller passes the store's own `handle.dir`, so one directory has one
// spelling; a directory named through a link by one process and directly by
// another would get two locks.

import { createHash } from "node:crypto";
import { utimesSync } from "node:fs";
import path from "node:path";
import type {
  ProjectSessionSyncSettings,
  SessionSyncErrorCode,
  SessionSyncLimits,
  SessionTombstone,
  SyncCounters,
  SyncLimitDetail,
  SyncReceipt,
} from "../../hub/session-sync/contract";
import { ensureKeryxSubdir, keryxDataDir, readConfigFile } from "../../lib/config-dir";
import { withFileLockAsync } from "../../lib/file-lock";
import type { CheckoutGitState } from "./git-state";
import { HubSyncClient, HubSyncRequestError, HubSyncTokenMissingError, HubSyncTransportError, sameHubAddress, type HubSyncFetch } from "./hub-client";
import {
  clearSessionSyncStop,
  readSessionSyncState,
  writeSessionSyncState,
  writeSessionSyncStop,
  type SessionSyncStopCode,
} from "./state";
import {
  createRequestOf,
  limitMessage,
  localLimitViolation,
  materialOf,
  StepPlanner,
  type Acknowledged,
  type SendStep,
  type UploadMaterial,
} from "./upload-plan";
import { SessionUploadUnreadableError, serializeSessionForUpload } from "./upload-serializer";

// ── Public types ────────────────────────────────────────────────────────────

export interface UploadSessionInput {
  sessionDir: string;
  /** The data directory override, as `keryxDataDir` takes it; the upload lock lives under it. */
  dataDir?: string;
  /** The Hub and project the checkout is bound to. */
  binding: { url: string; projectId: string };
  /** Returns the personal token at send time; nothing when it is not set. */
  token: () => string | undefined;
  /** From `ensureInstallationId`. */
  installationId: string;
  machineLabel: string;
  git?: CheckoutGitState;
  fetch?: HubSyncFetch;
  now?: () => Date;
  /** Retry a session stopped by a size limit once; it stays stopped unless the retry succeeds. A deleted session is never retried. */
  retryStopped?: boolean;
  /** Passed to the Hub client; tests use it to end a request that never answers. */
  timeoutSignal?: (milliseconds: number) => AbortSignal;
  /** Waits before a request is sent again; a timer by default. Tests pass one that records the delay and does not wait. */
  wait?: (milliseconds: number) => Promise<void>;
  /** 0..1, the jitter of that wait; `Math.random` by default. */
  random?: () => number;
}

export type UploadMode = "none" | "append" | "replace";

export type UploadBlockedReason =
  | "token-missing"
  | "token-rejected"
  | "personal-identity-required"
  | "access-denied"
  | "project-scope-denied"
  | "sync-disabled-hub"
  | "sync-disabled-project"
  /** The Hub refused an upload as disabled and its settings do not say which side did it. */
  | "sync-disabled"
  | "not-origin-installation"
  | "not-owner"
  | "binding-changed"
  /** The Hub holds as many sessions of this person as one person may hold; it creates no more until some are deleted. */
  | "session-quota-reached";

/** A Hub error code, or: no usable answer, another process holds the session, an answer without a code. */
export type UploadFailureCode = SessionSyncErrorCode | "transport" | "busy" | "unknown";

export type UploadOutcome =
  | {
      kind: "synced";
      hubSessionId: string;
      /** The strongest request this call sent: a replace, else an append, else neither. */
      mode: UploadMode;
      /** Archive lines the Hub accepted in this call. */
      linesSent: number;
      contextSent: boolean;
      generation: number;
      seq: number;
      contextVersion: number;
    }
  /** Syncing this session stopped; the stop record is in its sync state. */
  | { kind: "stopped"; code: SessionSyncStopCode; message: string }
  /** Nothing can be sent until a person changes something; the session is otherwise intact. */
  | { kind: "blocked"; reason: UploadBlockedReason; message: string }
  | { kind: "failed"; code: UploadFailureCode; message: string; retryable: boolean }
  /** The session's files could not be read. */
  | { kind: "unreadable"; message: string };

// ── Constants ───────────────────────────────────────────────────────────────

/** A lock whose holder has not refreshed it for this long is abandoned. */
export const UPLOAD_LOCK_STALE_MS = 60_000;
/** How often the holder of an upload lock refreshes it. */
export const UPLOAD_LOCK_HEARTBEAT_MS = 10_000;
/** A second uploader does not queue behind the first; long enough to take over a stale lock. */
const LOCK_WAIT_MS = 250;

/**
 * The waits before a request is sent again, unchanged, after it got no answer; each is taken
 * between half and one and a half times its value, so clients that lost one Hub together do not
 * come back together. As many resends as there are waits.
 */
export const TRANSPORT_RESEND_DELAYS_MS: readonly number[] = [200, 800];
/** Stale expectations one call recovers from before it gives up. */
const MAX_STALE_ROUNDS = 3;
/** Requests one call may make besides one per archive line; a guard against a loop that makes no progress. */
const STEP_SLACK = 16;

// ── Small helpers ───────────────────────────────────────────────────────────

const blocked = (reason: UploadBlockedReason, message: string): UploadOutcome => ({ kind: "blocked", reason, message });
const failed = (code: UploadFailureCode, message: string, retryable: boolean): UploadOutcome => ({ kind: "failed", code, message, retryable });

/**
 * Sends a request, and again after a wait when no answer came back for a reason a resend can
 * change: the connection failed or the request timed out. An answer that came and cannot be used
 * (not JSON, too long) would come again, so it is not asked for twice. The lock's time is
 * refreshed before every send, also when the heartbeat timer could not fire.
 */
async function withTransportRetry<T>(env: RunEnvironment, send: () => Promise<T>): Promise<T> {
  for (let resends = 0; ; resends += 1) {
    env.lock.refresh();
    try {
      return await send();
    } catch (error) {
      const delay = TRANSPORT_RESEND_DELAYS_MS[resends];
      if (!(error instanceof HubSyncTransportError) || error.reason === "invalid-response" || delay === undefined) throw error;
      await env.wait(delay * (0.5 + env.random()));
    }
  }
}

/** The lock of the session was taken over by another process while this call ran. */
class UploadLockLostError extends Error {
  constructor() {
    super("the upload lock of this session was taken over by another process");
    this.name = "UploadLockLostError";
  }
}

/** Before a write of the sync state: a holder that lost the lock must not write over the new holder's state. */
function assertLockHeld(env: RunEnvironment): void {
  if (!env.lock.held()) throw new UploadLockLostError();
}

// ── What one call works with ────────────────────────────────────────────────

interface RunEnvironment {
  sessionDir: string;
  hubUrl: string;
  projectId: string;
  installationId: string;
  machineLabel: string;
  git: CheckoutGitState | undefined;
  client: HubSyncClient;
  /** ISO time of the injected clock. */
  now: () => string;
  lock: UploadLockHold;
  wait: (milliseconds: number) => Promise<void>;
  random: () => number;
}

function environmentOf(input: UploadSessionInput, lock: UploadLockHold): RunEnvironment {
  const clock = input.now ?? (() => new Date());
  return {
    sessionDir: input.sessionDir,
    hubUrl: input.binding.url,
    projectId: input.binding.projectId,
    installationId: input.installationId,
    machineLabel: input.machineLabel,
    git: input.git,
    client: new HubSyncClient({
      hubUrl: input.binding.url,
      projectId: input.binding.projectId,
      token: input.token,
      ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
      ...(input.timeoutSignal !== undefined ? { timeoutSignal: input.timeoutSignal } : {}),
    }),
    now: () => clock().toISOString(),
    lock,
    wait: input.wait ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))),
    random: input.random ?? Math.random,
  };
}

// ── Messages a person acts on ───────────────────────────────────────────────

const BLOCKED_MESSAGES: Record<UploadBlockedReason, string> = {
  "token-missing": "No personal Hub token is set. Set the environment variable the Hub binding names, then sync again.",
  "token-rejected": "The Hub rejected the token: it is unknown or revoked. Create a new personal token on the Hub and set it.",
  "personal-identity-required":
    "The token is a shared or agent credential. Session sync needs a personal token, created on the Hub under your own sign-in.",
  "access-denied": "The Hub refused access: your account has no role on this Hub. Ask the Hub operator.",
  "project-scope-denied": "The token does not cover this Hub project. Create a personal token that includes the project.",
  "sync-disabled-hub": "Session sync is disabled for this Hub by its administrator. Nothing was sent.",
  "sync-disabled-project": "Session sync is disabled for this Hub project by its administrator. Nothing was sent.",
  "sync-disabled": "The Hub refused the upload because session sync is disabled by its administrator, for the Hub or for the project.",
  "not-origin-installation":
    "The Hub session was created from another installation. Only the installation that created a synced session writes it; restore it here instead.",
  "not-owner": "The Hub session belongs to another person. Only its owner writes it.",
  "binding-changed":
    "This session was synced to another Hub or Hub project than the one this checkout is bound to now. It is never uploaded to a Hub it was not created on.",
  "session-quota-reached":
    "The Hub already holds as many synced sessions of yours as one person may hold, deleted ones included, so it did not create this one. Nothing was sent. " +
    "Deleting a session does not free room. Ask the Hub operator, or sync to another Hub.",
};

const blockedBy = (reason: UploadBlockedReason): UploadOutcome => blocked(reason, BLOCKED_MESSAGES[reason]);

const LOCK_LOST_MESSAGE = "Another process took over the upload of this session while this one was not running; it is retried later.";

function hubLimitMessage(limit: SyncLimitDetail | undefined): string {
  if (limit === undefined) return "Session sync stopped for this session: the Hub refused the upload as over a size limit and did not say which.";
  return limitMessage("the upload", limit);
}

function deletedMessage(tombstone: SessionTombstone | undefined): string {
  if (tombstone === undefined) return "The Hub copy of this session was deleted. It is no longer synced and is never created again.";
  const by = tombstone.deletedBy === "retention" ? "by the Hub's retention" : "by its owner";
  return `The Hub copy of this session was deleted ${by} at ${tombstone.deletedAt}. It is no longer synced and is never created again.`;
}

// ── Outcomes of refusals ────────────────────────────────────────────────────

const BLOCKED_BY_CODE: Partial<Record<SessionSyncErrorCode, UploadBlockedReason>> = {
  unauthorized: "token-rejected",
  "personal-identity-required": "personal-identity-required",
  "access-denied": "access-denied",
  "project-scope-denied": "project-scope-denied",
  "not-origin-installation": "not-origin-installation",
  "not-owner": "not-owner",
  // Answered only to the request that creates a session: the bound on the number of sessions one person holds.
  "quota-exceeded": "session-quota-reached",
};

const RETRYABLE_CODES: ReadonlySet<SessionSyncErrorCode> = new Set<SessionSyncErrorCode>(["hub-busy", "hub-stopping"]);

/**
 * Writes the stop record, then returns the `stopped` outcome. A stop needs a sync
 * state to live in: without one and without a Hub session identifier (the Hub
 * refused the create request itself for its size) the refusal is reported as a
 * failure a retry repeats.
 */
function recordStop(env: RunEnvironment, code: SessionSyncStopCode, message: string, hubSessionId?: string): UploadOutcome {
  if (hubSessionId === undefined && readSessionSyncState(env.sessionDir) === undefined) return failed(code, message, false);
  const identifiers = hubSessionId === undefined ? undefined : { hubUrl: env.hubUrl, hubProjectId: env.projectId, hubSessionId };
  assertLockHeld(env);
  writeSessionSyncStop(env.sessionDir, { code, message }, identifiers, env.now);
  return { kind: "stopped", code, message };
}

/**
 * Which side disabled sync, asked of the Hub's settings after it refused a
 * request as disabled. The refusal itself has one code for both. When the read
 * fails, or the settings read enabled again, the reason is the neutral one.
 */
async function disabledReason(env: RunEnvironment): Promise<UploadBlockedReason> {
  try {
    const settings = await env.client.projectSettings();
    if (settings.hubEnabled === false) return "sync-disabled-hub";
    if (settings.projectEnabled === false) return "sync-disabled-project";
  } catch {
    // The refusal stands whatever this read did; only the side stays unknown.
  }
  return "sync-disabled";
}

async function outcomeOfRefusal(env: RunEnvironment, error: HubSyncRequestError): Promise<UploadOutcome> {
  if (error.code === "session-deleted") return recordStop(env, "session-deleted", deletedMessage(error.tombstone), error.tombstone?.id);
  if (error.code === "sync-limit-exceeded") return recordStop(env, "sync-limit-exceeded", hubLimitMessage(error.limit));
  if (error.code === "session-sync-disabled") return blockedBy(await disabledReason(env));
  const reason = error.code === undefined ? undefined : BLOCKED_BY_CODE[error.code];
  if (reason !== undefined) return blockedBy(reason);
  if (error.status === 401) return blockedBy("token-rejected");
  const retryable = error.status >= 500 || (error.code !== undefined && RETRYABLE_CODES.has(error.code));
  return failed(error.code ?? "unknown", error.message, retryable);
}

/** The outcome of an expected failure; anything else is a defect and is thrown on. */
async function outcomeOfFailure(env: RunEnvironment, error: unknown): Promise<UploadOutcome> {
  if (error instanceof HubSyncTokenMissingError) return blockedBy("token-missing");
  if (error instanceof SessionUploadUnreadableError) return { kind: "unreadable", message: error.message };
  if (error instanceof HubSyncTransportError) return failed("transport", error.message, true);
  if (error instanceof HubSyncRequestError) return outcomeOfRefusal(env, error);
  throw error;
}

// ── Before anything is sent ─────────────────────────────────────────────────

/**
 * What the sync state alone decides: a stopped session repeats its stop, and a
 * state of another Hub or project is refused. A limit stop the caller asked to
 * retry lets the upload go on with the stop record still in place; it is
 * cleared only when that upload succeeds. `undefined` when the upload may go on.
 */
function refusalFromState(env: RunEnvironment, retryStopped: boolean): UploadOutcome | undefined {
  const state = readSessionSyncState(env.sessionDir);
  if (state === undefined) return undefined;
  const retrying = retryStopped && state.stopped?.code === "sync-limit-exceeded";
  if (state.stopped !== undefined && !retrying) return { kind: "stopped", code: state.stopped.code, message: state.stopped.message };
  if (!sameHubAddress(state.hubUrl, env.hubUrl) || state.hubProjectId !== env.projectId) {
    return blockedBy("binding-changed");
  }
  return undefined;
}

function isLimit(value: unknown): boolean {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** Refuses on what the settings say, before the session is read. `undefined` when the upload may go on. */
function refusalFromSettings(settings: ProjectSessionSyncSettings): UploadOutcome | undefined {
  const limits: Partial<SessionSyncLimits> | undefined = settings.limits;
  if (limits === undefined || ![limits.maxRequestBytes, limits.maxLineBytes, limits.maxArchiveLines].every(isLimit)) {
    return failed("unknown", "The Hub's session sync settings carry no usable limits; nothing was sent.", false);
  }
  if (settings.canOwn !== true) return blockedBy("personal-identity-required");
  if (settings.hubEnabled !== true) return blockedBy("sync-disabled-hub");
  if (settings.projectEnabled !== true) return blockedBy("sync-disabled-project");
  return undefined;
}

function acknowledgedOf(hubSessionId: string, counters: SyncCounters): Acknowledged {
  return {
    hubSessionId,
    generation: counters.generation,
    seq: counters.nextSeq,
    prefixDigest: counters.prefixDigest,
    contextVersion: counters.contextVersion,
    contextDigest: counters.contextDigest,
    uploadComplete: counters.uploadComplete,
  };
}

/** Writes the acknowledged counters; a stop record already in the file is carried through. */
function saveAcknowledged(env: RunEnvironment, ack: Acknowledged): void {
  assertLockHeld(env);
  const stopped = readSessionSyncState(env.sessionDir)?.stopped;
  writeSessionSyncState(
    env.sessionDir,
    {
      hubUrl: env.hubUrl,
      hubProjectId: env.projectId,
      hubSessionId: ack.hubSessionId,
      generation: ack.generation,
      seq: ack.seq,
      contextVersion: ack.contextVersion,
      prefixDigest: ack.prefixDigest,
      ...(ack.contextDigest !== undefined && ack.contextDigest.length > 0 ? { contextDigest: ack.contextDigest } : {}),
      ...(stopped !== undefined ? { stopped } : {}),
    },
    env.now,
  );
}

/** The acknowledged counters: from the sync state, or from the Hub session created or found again. */
async function acknowledgedState(env: RunEnvironment, material: UploadMaterial): Promise<Acknowledged> {
  const state = readSessionSyncState(env.sessionDir);
  if (state !== undefined) {
    return {
      hubSessionId: state.hubSessionId,
      generation: state.generation,
      seq: state.seq,
      prefixDigest: state.prefixDigest,
      contextVersion: state.contextVersion,
      contextDigest: state.contextDigest,
      uploadComplete: undefined,
    };
  }
  const request = createRequestOf(material, env.installationId, env.machineLabel);
  const { session } = await withTransportRetry(env, () => env.client.createSession(request));
  const ack = acknowledgedOf(session.id, session);
  saveAcknowledged(env, ack);
  return ack;
}

// ── Converging ──────────────────────────────────────────────────────────────

/** Which of two requests of one upload is the stronger: a replace over an append over neither. */
export const MODE_RANK: Record<UploadMode, number> = { none: 0, append: 1, replace: 2 };

function sendStep(client: HubSyncClient, hubSessionId: string, step: SendStep): Promise<SyncReceipt> {
  if (step.kind === "replace") return client.replace(hubSessionId, step.body);
  if (step.kind === "append") return client.append(hubSessionId, step.body);
  return client.uploadContext(hubSessionId, step.body);
}

/** A limit whose verdict counts the lines or bytes the Hub already holds. */
function limitDependsOnCounters(error: HubSyncRequestError): boolean {
  return error.code === "sync-limit-exceeded" && (error.limit?.kind === "archive-lines" || error.limit?.kind === "owner-bytes");
}

function sameCounters(a: Acknowledged, b: Acknowledged): boolean {
  return (
    a.generation === b.generation && a.seq === b.seq && a.prefixDigest === b.prefixDigest &&
    a.contextVersion === b.contextVersion && a.contextDigest === b.contextDigest
  );
}

/** One call's progress: the acknowledged counters, what was sent, and the stale rounds used. */
class UploadRun {
  private mode: UploadMode = "none";
  private linesSent = 0;
  private contextSent = false;
  private staleRounds = 0;
  private readonly planner: StepPlanner;

  constructor(
    private readonly env: RunEnvironment,
    private readonly material: UploadMaterial,
    private ack: Acknowledged,
  ) {
    this.planner = new StepPlanner(material, env.installationId);
  }

  /** Performs steps until none is left. A refusal the Hub's counters explain adopts them and goes on. */
  async converge(): Promise<UploadOutcome> {
    const maxSteps = this.material.archiveBytes.length + STEP_SLACK;
    for (let steps = 0; steps < maxSteps; steps += 1) {
      const step = this.planner.next(this.ack);
      if (step.kind === "done") return this.synced();
      // No request would move the counters: stop with the limit instead of asking again until the step guard ends the call.
      if (step.kind === "unsendable") return recordStop(this.env, "sync-limit-exceeded", step.message);
      try {
        await this.perform(step);
      } catch (error) {
        await this.adoptAfterRefusal(error);
        this.staleRounds += 1;
        if (this.staleRounds > MAX_STALE_ROUNDS) {
          return failed("stale-expectation", `The Hub's counters for this session changed ${this.staleRounds} times during one upload; it is retried later.`, true);
        }
      }
    }
    return failed("unknown", `The upload did not converge within ${maxSteps} requests.`, false);
  }

  /**
   * After a refusal that this call's counters may explain, the Hub's counters
   * become the acknowledged state. Any other refusal, and a limit refusal that
   * the Hub's counters confirm, is thrown on.
   *
   * The Hub checks the archive length and the storage budget before the
   * expectations (protocol.md, "Order of checks"), so an append sent with
   * counters that are behind is counted on top of lines the Hub already holds
   * and can be refused for a limit the real upload does not break. Such a
   * refusal stops the session only when the Hub's counters are the ones the
   * request was built on.
   */
  private async adoptAfterRefusal(error: unknown): Promise<void> {
    if (!(error instanceof HubSyncRequestError)) throw error;
    const stale = error.code === "stale-expectation";
    if (!stale && !limitDependsOnCounters(error)) throw error;
    const sentWith = this.ack;
    await this.adoptHubCounters(stale ? error.current : undefined);
    if (!stale && sameCounters(sentWith, this.ack)) throw error;
  }

  private async perform(step: SendStep | { kind: "refresh" }): Promise<void> {
    if (step.kind === "refresh") {
      await this.adoptHubCounters(undefined);
      return;
    }
    const { client } = this.env;
    const { hubSessionId } = this.ack;
    // The same step object every time: a repeated request has the same operation id and body.
    const receipt = await withTransportRetry(this.env, () => sendStep(client, hubSessionId, step));
    this.acknowledge(receipt);
    this.count(step, receipt);
  }

  /** The Hub's counters become the acknowledged state: those of a refusal, else those read from the Hub. */
  private async adoptHubCounters(current: SyncCounters | undefined): Promise<void> {
    const { client } = this.env;
    const { hubSessionId } = this.ack;
    const counters = current ?? (await withTransportRetry(this.env, () => client.getSession(hubSessionId)));
    this.ack = acknowledgedOf(hubSessionId, counters);
    saveAcknowledged(this.env, this.ack);
  }

  private acknowledge(receipt: SyncReceipt): void {
    this.ack = acknowledgedOf(this.ack.hubSessionId, receipt);
    saveAcknowledged(this.env, this.ack);
  }

  private count(step: SendStep, receipt: SyncReceipt): void {
    if (step.kind === "context") {
      this.contextSent = true;
      return;
    }
    if (MODE_RANK[step.kind] > MODE_RANK[this.mode]) this.mode = step.kind;
    this.linesSent += receipt.acceptedLines;
    if (step.body.context !== undefined) this.contextSent = true;
  }

  private synced(): UploadOutcome {
    return {
      kind: "synced",
      hubSessionId: this.ack.hubSessionId,
      mode: this.mode,
      linesSent: this.linesSent,
      contextSent: this.contextSent,
      generation: this.ack.generation,
      seq: this.ack.seq,
      contextVersion: this.ack.contextVersion,
    };
  }
}

// ── The call ────────────────────────────────────────────────────────────────

async function runUpload(env: RunEnvironment): Promise<UploadOutcome> {
  const settings = await withTransportRetry(env, () => env.client.projectSettings());
  const refusal = refusalFromSettings(settings);
  if (refusal !== undefined) return refusal;
  const upload = serializeSessionForUpload(env.sessionDir);
  const material = materialOf(upload, settings.limits, env.git, env.now());
  const ack = await acknowledgedState(env, material);
  const violation = localLimitViolation(material, ack, env.installationId);
  if (violation !== undefined) return recordStop(env, "sync-limit-exceeded", violation);
  return new UploadRun(env, material, ack).converge();
}

async function attemptUpload(env: RunEnvironment): Promise<UploadOutcome> {
  try {
    const outcome = await runUpload(env);
    if (outcome.kind === "synced") {
      // Only a retried limit stop gets this far with a stop record; the retry succeeded, so it goes.
      assertLockHeld(env);
      clearSessionSyncStop(env.sessionDir, env.now);
    }
    return outcome;
  } catch (error) {
    return await outcomeOfFailure(env, error);
  }
}

async function uploadWhileLocked(env: RunEnvironment, retryStopped: boolean): Promise<UploadOutcome> {
  const refusal = refusalFromState(env, retryStopped);
  if (refusal !== undefined) return refusal;
  try {
    return await attemptUpload(env);
  } catch (error) {
    // Thrown by a state write, also by one that records a refusal: the state is the new holder's now.
    if (error instanceof UploadLockLostError) return failed("busy", LOCK_LOST_MESSAGE, true);
    throw error;
  }
}

/**
 * Where the upload lock of a session directory lives: under the data directory, never in the session directory.
 * Keyed by the directory as it is given, resolved but not followed through links (see the header).
 */
export function sessionSyncLockPath(sessionDir: string, dataDir?: string): string {
  const name = createHash("sha256").update(path.resolve(sessionDir), "utf8").digest("hex");
  return path.join(keryxDataDir(dataDir), "sync", "locks", `${name}.lock`);
}

function lockHolder(lockPath: string): string | undefined {
  const read = readConfigFile(lockPath);
  return read.ok ? read.text : undefined;
}

/** What the holder of an upload lock can ask about it and do to it while its work runs. */
export interface UploadLockHold {
  /** False once the lock file no longer carries this holder's nonce: another process took the lock over, or the file is gone. */
  held(): boolean;
  /** Sets the lock file's time to now while the lock is still this holder's; does nothing otherwise. */
  refresh(): void;
}

/** The hold on the lock at `lockPath`, which the caller has just taken: the nonce in the file is its own. */
function lockHoldOf(lockPath: string): UploadLockHold {
  const nonce = lockHolder(lockPath);
  // A lock file that cannot be read back right after it was taken gives nothing to compare with: the hold is taken on trust.
  const held = (): boolean => nonce === undefined || lockHolder(lockPath) === nonce;
  return {
    held,
    refresh: () => {
      // Only while the lock is still this holder's: one taken over as stale belongs to someone else.
      if (nonce === undefined || !held()) return;
      try {
        const now = new Date();
        utimesSync(lockPath, now, now);
      } catch {
        // The lock file went away between the read and the refresh: there is nothing to keep fresh,
        // and the upload's own requests are still guarded by the Hub's expectations.
      }
    },
  };
}

/** Runs `work` while refreshing the lock file's time, so a long upload is not taken for an abandoned one. */
async function withLockHeartbeat<T>(hold: UploadLockHold, work: (hold: UploadLockHold) => Promise<T>): Promise<T> {
  const timer = setInterval(hold.refresh, UPLOAD_LOCK_HEARTBEAT_MS);
  timer.unref();
  try {
    return await work(hold);
  } finally {
    clearInterval(timer);
  }
}

export type UploadLocked<T> = { held: true; value: T } | { held: false };

/**
 * Runs `work` while this process holds the upload lock of the session directory, kept fresh for as long as it runs.
 * Whatever reads the sync state and writes it back runs here, so that it cannot interleave with an upload. Does
 * not queue behind a holder: `held: false`, with `work` not run, when the lock was not free within the short wait.
 * `work` is given the hold, to ask before a write whether the lock is still its own.
 */
export async function withSessionUploadLock<T>(
  sessionDir: string,
  dataDir: string | undefined,
  work: (hold: UploadLockHold) => Promise<T>,
): Promise<UploadLocked<T>> {
  const lockPath = sessionSyncLockPath(sessionDir, dataDir);
  ensureKeryxSubdir(["sync", "locks"], keryxDataDir(dataDir));
  const locked = await withFileLockAsync<UploadLocked<T>>(
    lockPath,
    async () => ({ held: true, value: await withLockHeartbeat(lockHoldOf(lockPath), work) }),
    { createDir: false, staleMs: UPLOAD_LOCK_STALE_MS, timeoutMs: LOCK_WAIT_MS },
  );
  return locked ?? { held: false };
}

/**
 * Upload one session to the Hub the checkout is bound to.
 *
 * Never throws for an expected condition: a refusal, a lost connection, a
 * deleted or oversized session, a missing token and an unreadable session are
 * all outcomes. Uploads of one session directory are serialized; a call that
 * finds another one running returns `failed` with code `busy`.
 */
export async function uploadSession(input: UploadSessionInput): Promise<UploadOutcome> {
  const locked = await withSessionUploadLock(input.sessionDir, input.dataDir, (hold) =>
    uploadWhileLocked(environmentOf(input, hold), input.retryStopped === true),
  );
  return locked.held ? locked.value : failed("busy", "Another process is uploading this session; it is retried later.", true);
}

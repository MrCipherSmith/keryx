// `keryx sessions sync [<id>] [--json]`: send session history to the Team Hub now
// (hub-session-sync specification 7).
//
// Without an id it sends every session of the current project that a completed
// turn queued, ignoring the retry backoff. With an id it sends that one session
// whether or not it is queued, and retries a session stopped by a size limit.
// It uses the same upload and the same outbox bookkeeping as the background
// sender (`syncSession`), so a command and a drain cannot disagree about what an
// outcome means.
//
// The token is read by the uploader from the environment variable the binding
// names. This file prints that variable's NAME and never its value.

import { rejectUnknownFlags } from "../lib/args";
import { sessionTurnWatch } from "../lib/session-turn-mark";
import { terminalSafe } from "../lib/terminal-safe";
import { findSession, listSessions, resolveProjectRoot, sessionDir, shortSessionId } from "../session";
import { listOutboxEntries, readOutboxEntry } from "../session/sync/outbox";
import {
  HUB_UNREACHABLE_AFTER,
  hubBindingResolver,
  hubSignal,
  sessionSyncUploadDeps,
  syncSession,
  type SessionSyncBinding,
  type SessionSyncBindingResolver,
  type SessionSyncOutcome,
  type SessionSyncRef,
  type SessionSyncUploadOverrides,
} from "../session/sync/sender";
import { readSessionSyncState } from "../session/sync/state";
import { blockedAction } from "../session/sync/status";
import type { UploadBlockedReason } from "../session/sync/uploader";

export interface SessionsSyncDeps extends SessionSyncUploadOverrides {
  cwd?: string;
  resolveBinding?: SessionSyncBindingResolver;
  /** One line of the answer (stdout). */
  write?: (line: string) => void;
  /** One line that is not the answer: a usage error (stderr). */
  writeError?: (line: string) => void;
}

const ACCEPTED_FLAGS = ["--json"] as const;
const USAGE = "Usage: keryx sessions sync [<id>] [--json]";
const TURN_ON = "Turn it on for this checkout with `keryx hub session-sync manual` or `keryx hub session-sync auto`.";

/**
 * The answer for a session a shell has mid-turn, or wrote while this command was reading it: its files may end
 * inside a turn, and a mid-turn checkpoint is never uploaded. It is the uploader's own "not now" outcome, so nothing counts it as an attempt and a queued entry stays.
 */
const TURN_RUNNING: SessionSyncOutcome = {
  kind: "failed", code: "busy", retryable: true,
  message: "A turn of this session is running. Its history is sent when the turn has completed.",
};

type Refusal = { code: "not-connected" | "binding-unreadable" | "sync-off" | "unknown-session"; message: string };

interface Target extends SessionSyncRef {
  title: string;
}

interface SessionResult {
  target: Target;
  outcome: SessionSyncOutcome;
  /** The session has an outbox entry after the attempt: a later drain or a bare `keryx sessions sync` takes it up again. */
  queued: boolean;
}

/** The blocks that hold for every session of one checkout: the token, the identity behind it, the project's scope, the switch on the Hub. */
const CHECKOUT_WIDE_BLOCKS: ReadonlySet<UploadBlockedReason> = new Set<UploadBlockedReason>([
  "token-missing", "token-rejected", "personal-identity-required", "project-scope-denied",
  "sync-disabled-hub", "sync-disabled-project", "sync-disabled",
]);

/** Whether the next session of the same checkout would meet the same outcome: a block that holds for the whole checkout. */
function holdsForEverySession(outcome: SessionSyncOutcome): boolean {
  return outcome.kind === "blocked" && CHECKOUT_WIDE_BLOCKS.has(outcome.reason);
}

/**
 * Whether the session has no Hub session yet, so its upload would have to create one. The Hub's per-person bound on
 * synced sessions refuses only creates; a session with a recorded Hub session still syncs. A state that cannot be read
 * is not known to be missing, so the session is still tried.
 */
function needsCreate(sessionDir: string): boolean {
  try {
    return readSessionSyncState(sessionDir) === undefined;
  } catch {
    return false;
  }
}

function outcomeWords({ target, outcome, queued }: SessionResult, tokenEnv: string): string {
  switch (outcome.kind) {
    case "synced": {
      const lines = `${outcome.linesSent} ${outcome.linesSent === 1 ? "line" : "lines"}`;
      if (outcome.mode === "replace") return `sent ${lines} (replaced under generation ${outcome.generation})`;
      if (outcome.mode === "append") return `sent ${lines} (appended)`;
      return outcome.contextSent ? "sent 0 lines (context window updated)" : "up to date";
    }
    case "stopped":
      return `stopped (${outcome.code}): ${outcome.message}`;
    case "blocked": {
      const action = blockedAction(outcome.reason, tokenEnv);
      return `blocked (${outcome.reason}): ${outcome.message}${action.length > 0 ? ` ${action}` : ""}`;
    }
    case "failed": {
      if (!outcome.retryable) return `failed (${outcome.code}): ${outcome.message}`;
      // A session sent by id without a queued turn has no outbox entry, so nothing takes it up again by itself.
      const next = queued ? "It is tried again later." : `Nothing retries it by itself: run \`keryx sessions sync ${shortSessionId(target.sessionId)}\` again.`;
      return `failed (${outcome.code}): ${outcome.message} ${next}`;
    }
    case "unreadable":
      return `failed (unreadable): ${outcome.message}`;
    case "refused":
      return `not sent (${outcome.runKind}): ${outcome.message}`;
  }
}

/** The JSON form of one result: the same information as the line, in a fixed key order. */
function resultJson({ target, outcome, queued }: SessionResult, tokenEnv: string): Record<string, unknown> {
  const head = { sessionId: target.sessionId, shortId: shortSessionId(target.sessionId), title: target.title, outcome: outcome.kind };
  switch (outcome.kind) {
    case "synced":
      return {
        ...head, hubSessionId: outcome.hubSessionId, mode: outcome.mode, linesSent: outcome.linesSent, contextSent: outcome.contextSent,
        generation: outcome.generation, seq: outcome.seq, contextVersion: outcome.contextVersion,
      };
    case "stopped":
      return { ...head, code: outcome.code, message: outcome.message };
    case "blocked":
      return { ...head, reason: outcome.reason, message: outcome.message, action: blockedAction(outcome.reason, tokenEnv), tokenEnv };
    case "failed":
      // `queued` false with `retryable` true: nothing takes the session up again by itself.
      return { ...head, code: outcome.code, message: outcome.message, retryable: outcome.retryable, queued };
    case "unreadable":
      return { ...head, code: "unreadable", message: outcome.message };
    case "refused":
      return { ...head, runKind: outcome.runKind, message: outcome.message };
  }
}

/**
 * The sessions of this project a completed turn queued, with the titles the store knows: the ones with the fewest failed
 * attempts first, oldest first among those. A session that keeps failing therefore moves behind the others, and the early
 * stop of a run cannot hold the same sessions back on every run.
 */
function queuedTargets(project: string, cwd: string, dataDir: string | undefined): Target[] {
  const titles = new Map(listSessions(cwd, dataDir).map((summary) => [sessionDir(project, summary.id, dataDir), summary.title]));
  return listOutboxEntries(dataDir)
    .entries.filter((entry) => resolveProjectRoot(entry.projectPath) === project)
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => a.entry.attempts - b.entry.attempts || a.index - b.index)
    .map(({ entry }) => entry)
    .map((entry) => ({ sessionId: entry.sessionId, sessionDir: entry.sessionDir, projectPath: entry.projectPath, title: titles.get(entry.sessionDir) ?? "" }));
}

/**
 * Runs the command and returns its exit code: 0 when every session named was
 * sent or was already up to date, 1 when sync is off, the session is unknown or
 * any session was not sent. An unknown flag throws the shared refusal.
 */
export async function sessionsSyncCommand(args: readonly string[], deps: SessionsSyncDeps = {}): Promise<number> {
  const write = deps.write ?? ((line: string) => { console.log(line); });
  const writeError = deps.writeError ?? ((line: string) => { console.error(line); });
  rejectUnknownFlags(args, ACCEPTED_FLAGS, "sessions sync");
  const asJson = args.includes("--json");
  const positionals = args.filter((argument) => !argument.startsWith("-"));
  if (positionals.length > 1 || args.some((argument) => argument.startsWith("-") && argument !== "--json")) {
    writeError(USAGE);
    return 1;
  }
  const id = positionals[0];
  const cwd = deps.cwd ?? process.cwd();
  const project = resolveProjectRoot(cwd);
  const upload = sessionSyncUploadDeps(deps);
  // The binding is looked up for the checkout root: the directory `keryx hub connect` ran in.
  let binding: SessionSyncBinding | undefined;
  let bindingUnreadable = false;
  try {
    binding = await (deps.resolveBinding ?? hubBindingResolver())(project);
  } catch {
    // A binding that exists and cannot be used: nothing is sent, and it is not reported as "not connected".
    bindingUnreadable = true;
  }

  /** `notAttempted`: queued sessions the run did not try, because the outcome before them holds for every session of the checkout. */
  const finish = (mode: SessionSyncBinding["mode"], results: SessionResult[], refusal?: Refusal, note?: string, notAttempted = 0, quotaSkipped = 0): number => {
    const tokenEnv = binding?.tokenEnv ?? "";
    if (asJson) {
      write(JSON.stringify({
        schemaVersion: 1, project, mode, results: results.map((result) => resultJson(result, tokenEnv)),
        ...(notAttempted > 0 ? { notAttempted } : {}),
        ...(quotaSkipped > 0 ? { notSentSessionQuota: quotaSkipped } : {}),
        ...(refusal !== undefined ? { refusal } : {}),
      }, null, 2));
    } else {
      if (refusal !== undefined) write(refusal.message);
      for (const result of results) {
        const { target } = result;
        write(terminalSafe(`${shortSessionId(target.sessionId)}  ${target.title.length > 0 ? `${target.title}  ` : ""}${outcomeWords(result, tokenEnv)}`).text);
      }
      if (notAttempted > 0) {
        const [were, would, stay] = notAttempted === 1 ? ["session was", "it", "It stays"] : ["sessions were", "each", "They stay"];
        write(`${notAttempted} more ${were} not tried: the same would happen to ${would}. ${stay} queued; run \`keryx sessions sync\` again.`);
      }
      if (quotaSkipped > 0) {
        const [were, they] = quotaSkipped === 1 ? ["new session was", "it is"] : ["new sessions were", "each is"];
        write(
          // Said only when the run went to the end of the queue: a run that stopped early did not try every stored one.
          `${quotaSkipped} more ${were} not sent (session-quota-reached): the Hub would refuse to create ${quotaSkipped === 1 ? "it" : "them"} too` +
          `${notAttempted === 0 ? ", and sessions already on the Hub were still synced" : ""}. ` +
          `${blockedAction("session-quota-reached", tokenEnv)} ${quotaSkipped === 1 ? "It stays" : "They stay"} queued and ${they} not sent unless the Hub operator raises the limit.`,
        );
      }
      if (note !== undefined) write(note);
    }
    return refusal !== undefined || notAttempted > 0 || quotaSkipped > 0 || results.some(({ outcome }) => outcome.kind !== "synced") ? 1 : 0;
  };

  if (bindingUnreadable) {
    return finish("off", [], {
      code: "binding-unreadable",
      message: `The Hub binding of this checkout (${terminalSafe(project).text}) cannot be read. Nothing was sent. Connect it again with \`keryx hub connect\`.`,
    });
  }
  if (binding === undefined) {
    return finish("off", [], {
      code: "not-connected",
      message: `Session sync is off: this checkout (${terminalSafe(project).text}) is not connected to a Team Hub. Nothing was sent. Connect it with \`keryx hub connect\`, then: ${TURN_ON}`,
    });
  }
  if (binding.mode === "off") {
    return finish("off", [], { code: "sync-off", message: `Session sync is off for this checkout. Nothing was sent. ${TURN_ON}` });
  }

  let targets: Target[];
  if (id === undefined) {
    targets = queuedTargets(project, cwd, upload.dataDir);
    if (targets.length === 0) return finish(binding.mode, [], undefined, "Nothing to sync: no session of this project has unsent history.");
  } else {
    const found = findSession(cwd, id, upload.dataDir);
    if (found === undefined) {
      return finish(binding.mode, [], { code: "unknown-session", message: `No session "${terminalSafe(id).text}" in this project. Nothing was sent. Use \`keryx sessions list\`.` });
    }
    targets = [{ sessionId: found.id, sessionDir: sessionDir(project, found.id, upload.dataDir), projectPath: found.projectPath, title: found.title }];
  }

  const results: SessionResult[] = [];
  /**
   * Transport failures in a row: one can be the session's own, a second one in a row is taken as the Hub's. An
   * outcome decided on this machine (a refusal, an unreadable summary, a session another process is uploading)
   * neither adds to the row nor ends it.
   */
  let unanswered = 0;
  /** The Hub refused to create a session for the person's bound: sessions that would need a create are not tried again. */
  let quotaReached = false;
  let quotaSkipped = 0;
  // One after another: each upload takes the session's lock and the Hub's answer decides the next request.
  for (const target of targets) {
    if (quotaReached && needsCreate(target.sessionDir)) {
      quotaSkipped += 1;
      continue;
    }
    // Asked before the read and again at every request: the upload reads the files after its first request, and a
    // turn of a shell in another process can start, or start and settle, in between. A request that finds the
    // session disturbed is not sent, and the outbox entry is left as it was.
    const watch = sessionTurnWatch(target.sessionDir);
    let outcome: SessionSyncOutcome = TURN_RUNNING;
    if (!watch.disturbed()) {
      const send = upload.fetch ?? ((input: string, init: RequestInit) => fetch(input, init));
      const guarded = {
        ...upload,
        fetch: async (input: string, init: RequestInit): Promise<Response> => {
          if (watch.disturbed()) throw new Error("a turn of the session started during the upload");
          return send(input, init);
        },
      };
      const attempt = await syncSession(guarded, binding, target, {
        ...(id !== undefined ? { retryStopped: true } : {}),
        discardFailure: () => watch.disturbed(),
      });
      outcome = attempt.outcome.kind === "failed" && watch.disturbed() ? TURN_RUNNING : attempt.outcome;
    }
    results.push({ target, outcome, queued: readOutboxEntry(target.sessionDir, upload.dataDir) !== undefined });
    // The rest of the queue would wait on the same Hub or meet the same block, and each failure would count against its entry.
    const signal = hubSignal(outcome);
    if (signal === "unanswered") unanswered += 1;
    else if (signal === "answered") unanswered = 0;
    if (outcome.kind === "blocked" && outcome.reason === "session-quota-reached") quotaReached = true;
    if (holdsForEverySession(outcome) || unanswered >= HUB_UNREACHABLE_AFTER) break;
  }
  return finish(binding.mode, results, undefined, undefined, targets.length - results.length - quotaSkipped, quotaSkipped);
}

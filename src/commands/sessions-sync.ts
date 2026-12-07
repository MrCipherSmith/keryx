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
import { terminalSafe } from "../lib/terminal-safe";
import { findSession, listSessions, resolveProjectRoot, sessionDir, shortSessionId } from "../session";
import { listOutboxEntries } from "../session/sync/outbox";
import {
  hubBindingResolver,
  sessionSyncUploadDeps,
  syncSession,
  type SessionSyncBinding,
  type SessionSyncBindingResolver,
  type SessionSyncOutcome,
  type SessionSyncRef,
  type SessionSyncUploadOverrides,
} from "../session/sync/sender";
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

type Refusal = { code: "not-connected" | "binding-unreadable" | "sync-off" | "unknown-session"; message: string };

interface Target extends SessionSyncRef {
  title: string;
}

interface SessionResult {
  target: Target;
  outcome: SessionSyncOutcome;
}

/** What the person does about a block, beyond the uploader's own sentence. */
function blockedAction(reason: UploadBlockedReason, tokenEnv: string): string {
  switch (reason) {
    case "token-missing":
      return `Set the environment variable ${tokenEnv} to your personal Hub token.`;
    case "token-rejected":
      return `Set ${tokenEnv} to a personal token the Hub still accepts.`;
    case "personal-identity-required":
      return `A personal token created in the Hub web application under your own sign-in is needed; set ${tokenEnv} to it.`;
    case "project-scope-denied":
      return `Set ${tokenEnv} to a personal token that covers this project.`;
    case "sync-disabled-hub":
      return "Ask the Hub administrator to enable session sync for the Hub.";
    case "sync-disabled-project":
      return "Ask the Hub administrator to enable session sync for this project.";
    case "sync-disabled":
      return "Ask the Hub administrator whether session sync is disabled for the Hub or for this project.";
    case "access-denied":
    case "not-origin-installation":
    case "not-owner":
    case "binding-changed":
      return "";
  }
}

function outcomeWords(outcome: SessionSyncOutcome, tokenEnv: string): string {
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
    case "failed":
      return `failed (${outcome.code}): ${outcome.message}${outcome.retryable ? " It is tried again later." : ""}`;
    case "unreadable":
      return `failed (unreadable): ${outcome.message}`;
    case "refused":
      return `not sent (${outcome.runKind}): ${outcome.message}`;
  }
}

/** The JSON form of one result: the same information as the line, in a fixed key order. */
function resultJson({ target, outcome }: SessionResult, tokenEnv: string): Record<string, unknown> {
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
      return { ...head, code: outcome.code, message: outcome.message, retryable: outcome.retryable };
    case "unreadable":
      return { ...head, code: "unreadable", message: outcome.message };
    case "refused":
      return { ...head, runKind: outcome.runKind, message: outcome.message };
  }
}

/** The sessions of this project a completed turn queued, oldest first, with the titles the store knows. */
function queuedTargets(project: string, cwd: string, dataDir: string | undefined): Target[] {
  const titles = new Map(listSessions(cwd, dataDir).map((summary) => [sessionDir(project, summary.id, dataDir), summary.title]));
  return listOutboxEntries(dataDir)
    .entries.filter((entry) => resolveProjectRoot(entry.projectPath) === project)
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

  const finish = (mode: SessionSyncBinding["mode"], results: SessionResult[], refusal?: Refusal, note?: string): number => {
    const tokenEnv = binding?.tokenEnv ?? "";
    if (asJson) {
      write(JSON.stringify({
        schemaVersion: 1, project, mode, results: results.map((result) => resultJson(result, tokenEnv)),
        ...(refusal !== undefined ? { refusal } : {}),
      }, null, 2));
    } else {
      if (refusal !== undefined) write(refusal.message);
      for (const { target, outcome } of results) {
        write(terminalSafe(`${shortSessionId(target.sessionId)}  ${target.title.length > 0 ? `${target.title}  ` : ""}${outcomeWords(outcome, tokenEnv)}`).text);
      }
      if (note !== undefined) write(note);
    }
    return refusal !== undefined || results.some(({ outcome }) => outcome.kind !== "synced") ? 1 : 0;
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
  // One after another: each upload takes the session's lock and the Hub's answer decides the next request.
  for (const target of targets) {
    const { outcome } = await syncSession(upload, binding, target, id !== undefined ? { retryStopped: true } : {});
    results.push({ target, outcome });
  }
  return finish(binding.mode, results);
}

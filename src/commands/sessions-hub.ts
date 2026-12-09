// `keryx sessions list --hub | pull | share | forget`: the sessions stored on the Team Hub, from the command line
// (hub-session-sync specification 7). The logic is in `session/sync/hub-library.ts` (list, share, forget, the
// identifiers, the words for a failure) and `session/sync/restore.ts` (pull); this file reads the argument vector,
// asks the person what has to be asked, prints, and returns the exit code.
//
// Every command is an exported async function taking `(args, deps)` and returning its exit code: 0 when it did
// what was asked, 1 when it refused or the Hub did. A refusal is one line on stderr; under `--json` the same refusal
// is also one document on stdout (`{ schemaVersion: 1, refusal: { reason, message } }`). An unknown flag throws the
// shared refusal.
//
// The token is read from the environment variable the checkout's binding names, at request time, by the Hub
// client. This file prints that variable's NAME and never its value. Text that comes from the Hub (titles, owner and
// machine labels, repositories, branches, paths) is escaped for the terminal before it is printed.

import { statSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { HISTORY_PRIVATE_TO_AUTHOR, HISTORY_STORED_UNENCRYPTED } from "../hub/session-history-statement";
import type { SessionVisibility } from "../hub/session-sync/contract";
import { rejectUnknownFlags } from "../lib/args";
import { terminalSafe } from "../lib/terminal-safe";
import { resolveProjectRoot, shortSessionId } from "../session";
import { collectCheckoutGitState, type CheckoutGitState } from "../session/sync/git-state";
import type { HubSyncFetch } from "../session/sync/hub-client";
import {
  connectHubLibrary,
  describeHubFailure,
  forgetHubSessionAndStopSync,
  listHubSessions,
  localSessionDirsOfHubSession,
  resolveHubSessionId,
  shareHubSession,
  type HubConnection,
  type HubSessionRow,
} from "../session/sync/hub-library";
import { modelUnavailableLine, restoreHubSession, type RecordedAndCurrent, type RepositoryComparison, type RepositoryMismatchQuestion, type RestoredHubSession } from "../session/sync/restore";
import { hubBindingResolver, type SessionSyncBindingResolver } from "../session/sync/sender";
import { readInstallationId } from "../session/sync/state";
import type { SessionRecordedModel } from "../session/store";
import { hubRestoreModelCheck } from "./hub-restore-model";

export interface SessionsHubDeps {
  cwd?: string;
  /** The data directory override, as `keryxDataDir` takes it. */
  dataDir?: string;
  /** The environment the token variable is read from. */
  env?: Readonly<Record<string, string | undefined>>;
  fetch?: HubSyncFetch;
  timeoutSignal?: (milliseconds: number) => AbortSignal;
  now?: () => Date;
  resolveBinding?: SessionSyncBindingResolver;
  collectGitState?: (projectPath: string) => Promise<CheckoutGitState | undefined>;
  /** One line of the answer (stdout). */
  write?: (line: string) => void;
  /** One line that is not the answer: a refusal or a usage error (stderr). */
  writeError?: (line: string) => void;
  /** Whether a person can be asked; false when input or output is not a terminal. */
  isTerminal?: boolean;
  /** Asks a yes-or-no question on the terminal. */
  confirm?: (question: string) => Promise<boolean>;
  /** Sessions asked for per page of the listing (tests use a small one). */
  listPageSize?: number;
  /** Most pages of the listing read before it is cut (tests use a small one). */
  listMaxPages?: number;
  /**
   * Whether this machine can run the model a pulled session was recorded with (`hubRestoreModelCheck`). When not
   * given, the shell's check runs, unless `env` was handed in: a caller with its own environment brings its own check.
   */
  isModelConfigured?: (recorded: SessionRecordedModel) => boolean | Promise<boolean>;
}

/** Why a command ended without doing what was asked; `reason` is stable, `message` is for a person. */
interface Refusal {
  reason: string;
  message: string;
}

interface Io {
  cwd: string;
  /** The checkout root: where the binding is looked up and the sessions of the project are kept. */
  project: string;
  dataDir: string | undefined;
  env: Readonly<Record<string, string | undefined>>;
  json: boolean;
  write: (line: string) => void;
  writeError: (line: string) => void;
  now: () => Date;
  isTerminal: boolean;
  confirm: (question: string) => Promise<boolean>;
  resolveBinding: SessionSyncBindingResolver;
  collectGitState: (projectPath: string) => Promise<CheckoutGitState | undefined>;
  deps: SessionsHubDeps;
}

const safe = (text: string): string => terminalSafe(text).text;

function defaultIsTerminal(): boolean {
  return process.stdin.isTTY === true && process.stdout.isTTY === true;
}

async function askOnTerminal(question: string): Promise<boolean> {
  // The question goes to stderr, so a pipe on stdout carries only the answer.
  const lines = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return /^y(es)?$/i.test((await lines.question(`${question} [y/N] `)).trim());
  } finally {
    lines.close();
  }
}

function ioOf(deps: SessionsHubDeps, json: boolean): Io {
  const cwd = deps.cwd ?? process.cwd();
  return {
    cwd,
    project: resolveProjectRoot(cwd),
    dataDir: deps.dataDir,
    env: deps.env ?? process.env,
    json,
    write: deps.write ?? ((line: string) => { console.log(line); }),
    writeError: deps.writeError ?? ((line: string) => { console.error(line); }),
    now: deps.now ?? (() => new Date()),
    isTerminal: deps.isTerminal ?? defaultIsTerminal(),
    confirm: deps.confirm ?? askOnTerminal,
    resolveBinding: deps.resolveBinding ?? hubBindingResolver(),
    collectGitState: deps.collectGitState ?? collectCheckoutGitState,
    deps,
  };
}

/** The usage line, on stderr, with exit code 1. */
function usage(io: Io, line: string): number {
  io.writeError(line);
  return 1;
}

/** One line on stderr; under `--json` the same refusal as a document on stdout. Exit code 1. */
function refuse(io: Io, { reason, message }: Refusal): number {
  io.writeError(safe(message));
  if (io.json) io.write(JSON.stringify({ schemaVersion: 1, refusal: { reason, message: safe(message) } }, null, 2));
  return 1;
}

const isRefusal = (value: unknown): value is Refusal => typeof value === "object" && value !== null && "reason" in value && "message" in value;

/** The Hub, the project and the token of the checkout the command runs in; a refusal when any of them is missing. */
function connect(io: Io): Promise<HubConnection | Refusal> {
  const { deps } = io;
  return connectHubLibrary({
    project: io.project,
    env: io.env,
    resolveBinding: io.resolveBinding,
    ...(deps.fetch !== undefined ? { fetch: deps.fetch } : {}),
    ...(deps.timeoutSignal !== undefined ? { timeoutSignal: deps.timeoutSignal } : {}),
  });
}

type HubResult<T> = { ok: true; value: T } | { ok: false; refusal: Refusal };

/** `work` against the Hub; what the Hub client throws becomes a refusal a person can act on, anything else is a defect and is thrown. */
async function viaHub<T>(connection: HubConnection, work: () => Promise<T>): Promise<HubResult<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    const failure = describeHubFailure(error, { tokenEnv: connection.binding.tokenEnv });
    if (failure === undefined) throw error;
    return { ok: false, refusal: { reason: failure.reason, message: failure.message } };
  }
}

/**
 * `idOrPrefix` as a Hub session id: a local session first (its id, the short form the local listing prints, or a
 * prefix), else the identifier is taken to be a Hub session id. One rule for pull, share and forget.
 */
function hubSessionIdOf(io: Io, idOrPrefix: string): { hubSessionId: string } | Refusal {
  try {
    return { hubSessionId: resolveHubSessionId(io.cwd, io.dataDir, idOrPrefix).hubSessionId };
  } catch (error) {
    const failure = describeHubFailure(error);
    if (failure === undefined) throw error;
    return { reason: failure.reason, message: failure.message };
  }
}

const pad = (text: string, width: number): string => (text.length >= width ? `${text.slice(0, width - 1)} ` : text + " ".repeat(width - text.length));
const clip = (text: string, width: number): string => (text.length > width ? `${text.slice(0, width - 1)}…` : text);
const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`;
const shortCommit = (commit: string): string => commit.slice(0, 7);

const positionalsOf = (args: readonly string[]): string[] => args.filter((argument) => !argument.startsWith("-"));

// ── list --hub ──────────────────────────────────────────────────────────────

const LIST_USAGE = "Usage: keryx sessions list --hub [--json]";

function gitCell(git: HubSessionRow["git"]): string {
  if (git.branch.length === 0 && git.head.length === 0 && !git.dirty) return "-";
  return `${clip(git.branch.length > 0 ? git.branch : "-", 14)}@${git.head.length > 0 ? shortCommit(git.head) : "-"}${git.dirty ? "+" : ""}`;
}

function rowJson(row: HubSessionRow): Record<string, unknown> {
  return {
    id: row.id, title: row.title, ownerLabel: row.ownerLabel, ownerId: row.ownerId, visibility: row.visibility, machineLabel: row.machineLabel,
    projectPath: row.projectPath, localSessionId: row.localSessionId, syncedAt: row.syncedAt,
    git: { remote: row.git.remote, branch: row.git.branch, head: row.git.head, dirty: row.git.dirty },
    generation: row.generation, lineCount: row.lineCount, fromThisInstallation: row.fromThisInstallation,
  };
}

/**
 * `keryx sessions list --hub [--json]`: the sessions stored on the Hub that the caller may read, for the project this
 * checkout is connected to. Pages to the end, up to the library's page bound, and says so when it cut the list.
 */
export async function sessionsListHubCommand(args: readonly string[], deps: SessionsHubDeps = {}): Promise<number> {
  rejectUnknownFlags(args, ["--hub", "--json"], "sessions list", { shortFlags: true });
  const io = ioOf(deps, args.includes("--json"));
  if (positionalsOf(args).length > 0) return usage(io, LIST_USAGE);
  const connection = await connect(io);
  if (isRefusal(connection)) return refuse(io, connection);

  const installationId = readInstallationId(io.dataDir);
  const listed = await viaHub(connection, () =>
    listHubSessions(connection.target, {
      ...(installationId !== undefined ? { installationId } : {}),
      ...(deps.listPageSize !== undefined ? { pageSize: deps.listPageSize } : {}),
      ...(deps.listMaxPages !== undefined ? { maxPages: deps.listMaxPages } : {}),
    }),
  );
  if (!listed.ok) return refuse(io, listed.refusal);
  const { rows, truncated } = listed.value;
  const { url, projectId } = connection.binding;

  if (io.json) {
    io.write(JSON.stringify({ schemaVersion: 1, project: io.project, hub: { url, projectId }, sessions: rows.map(rowJson), truncated }, null, 2));
    return 0;
  }
  io.write(`Hub:     ${safe(url)} (project ${safe(projectId)})`);
  io.write(`Project: ${safe(io.project)}`);
  io.write("");
  if (rows.length === 0) {
    io.write("No session stored on the Hub is visible to you for this project.");
  } else {
    io.write(`  ${pad("ID", 38)}${pad("VISIBILITY", 12)}${pad("OWNER", 18)}${pad("MACHINE", 18)}${pad("SYNCED", 18)}${pad("GIT", 24)}TITLE`);
    for (const row of rows) {
      io.write(
        `${row.fromThisInstallation ? "* " : "  "}${safe(row.id).padEnd(38)}${pad(safe(row.visibility), 12)}${pad(clip(safe(row.ownerLabel), 16), 18)}` +
          `${pad(clip(safe(row.machineLabel), 16), 18)}${pad(safe(row.syncedAt.slice(0, 16).replace("T", " ")), 18)}${pad(safe(gitCell(row.git)), 24)}${safe(row.title)}`,
      );
    }
    io.write("");
    const marks = [
      ...(rows.some((row) => row.fromThisInstallation) ? ["* written by this installation"] : []),
      ...(rows.some((row) => row.git.dirty) ? ["+ uncommitted changes when it was synced"] : []),
    ];
    if (marks.length > 0) io.write(marks.join("   "));
    io.write("Restore one with: keryx sessions pull <id>");
  }
  if (truncated) io.write(`The list was cut after ${plural(rows.length, "session")} (page limit reached); the Hub holds more.`);
  return 0;
}

// ── pull ────────────────────────────────────────────────────────────────────

const PULL_USAGE = "Usage: keryx sessions pull <hub-session-id> [--into <path>] [--yes] [--json]";

interface PullArgs {
  /** As typed: a Hub session id, or an identifier of a local session that was synced. */
  id: string;
  into: string | undefined;
  yes: boolean;
}

/** `--into <path>` and `--into=<path>`; undefined when the arguments do not fit the usage line. */
function parsePullArgs(args: readonly string[]): PullArgs | undefined {
  const positionals: string[] = [];
  let into: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string;
    if (argument === "--into") {
      const next = args[index + 1];
      if (next === undefined || next.startsWith("--")) return undefined;
      into = next;
      index += 1;
    } else if (argument.startsWith("--into=")) {
      into = argument.slice("--into=".length);
    } else if (!argument.startsWith("-")) {
      positionals.push(argument);
    }
  }
  const [id] = positionals;
  if (positionals.length !== 1 || id === undefined || id.length === 0 || into === "") return undefined;
  return { id, into, yes: args.includes("--yes") };
}

function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** What the person is asked when the session was recorded in another repository than the target checkout's. */
function mismatchQuestion({ recorded, current }: RepositoryMismatchQuestion): string {
  const here = current === undefined ? "is not a checkout of a known repository" : `is a checkout of ${safe(current)}`;
  return `This session was recorded in the repository ${safe(recorded)}, and the target checkout ${here}. Restore it into this checkout anyway?`;
}

const yesNo = (value: boolean | undefined): string => (value === undefined ? "unknown" : value ? "yes" : "no");

function comparisonLine(label: string, pair: RecordedAndCurrent<string | undefined>, none: string, show: (value: string) => string = (value) => value): string {
  const recorded = pair.recorded === undefined ? none : show(pair.recorded);
  const current = pair.current === undefined ? "unknown" : show(pair.current);
  return `  ${`${label}:`.padEnd(22)}${safe(recorded)} -> ${safe(current)}`;
}

function comparisonLines(comparison: RepositoryComparison): string[] {
  return [
    "Recorded with the session -> this checkout:",
    `${comparisonLine("repository", comparison.repository, "none recorded")}${comparison.repositoryDiffers ? "   (a different repository)" : ""}`,
    comparisonLine("branch", comparison.branch, "none recorded"),
    comparisonLine("commit", comparison.commit, "none recorded", shortCommit),
    `  ${"uncommitted changes:".padEnd(22)}${yesNo(comparison.uncommittedChanges.recorded)} -> ${yesNo(comparison.uncommittedChanges.current)}`,
  ];
}

const comparisonJson = (comparison: RepositoryComparison): Record<string, unknown> => ({
  repository: { recorded: comparison.repository.recorded ?? null, current: comparison.repository.current ?? null },
  branch: { recorded: comparison.branch.recorded ?? null, current: comparison.branch.current ?? null },
  commit: { recorded: comparison.commit.recorded ?? null, current: comparison.commit.current ?? null },
  uncommittedChanges: { recorded: comparison.uncommittedChanges.recorded, current: comparison.uncommittedChanges.current ?? null },
  repositoryDiffers: comparison.repositoryDiffers,
});

function printRestored(io: Io, restored: RestoredHubSession, hubSessionId: string, targetGiven: boolean): void {
  const { session } = restored;
  const short = shortSessionId(session.id);
  const origin = session.restoredFrom;
  const confirmed = origin?.repositoryMismatch !== undefined;
  const resume = `keryx shell -r ${short}`;
  if (io.json) {
    io.write(
      JSON.stringify(
        {
          schemaVersion: 1, hubSessionId, sessionId: session.id, shortId: short, title: session.title, project: session.projectPath,
          contextLines: restored.contextLines, archiveLines: restored.archiveLines, withheldOutputs: restored.withheldOutputs,
          repositoryMismatchConfirmed: confirmed, comparison: comparisonJson(restored.comparison), resume,
          ...(restored.modelUnavailable !== undefined ? { modelUnavailable: restored.modelUnavailable } : {}),
        },
        null,
        2,
      ),
    );
    return;
  }
  io.write(`Restored Hub session ${safe(hubSessionId)} as a new local session.`);
  io.write(`  session:    ${session.id} (${short})`);
  io.write(`  title:      ${safe(session.title)}`);
  io.write(`  checkout:   ${safe(session.projectPath)}`);
  io.write(`  history:    ${plural(restored.contextLines, "context line")}, ${plural(restored.archiveLines, "archive line")}`);
  io.write(`  withheld:   ${plural(restored.withheldOutputs, "tool output")} withheld (the full output stayed on the machine that wrote it)`);
  if (origin !== undefined) io.write(`  origin:     ${safe(origin.originMachineLabel)} (${safe(origin.originProjectPath)})`);
  for (const line of comparisonLines(restored.comparison)) io.write(line);
  if (confirmed) io.write("You confirmed the restore into a different repository; the session records it with the time.");
  if (restored.modelUnavailable !== undefined) io.write(safe(modelUnavailableLine(restored.modelUnavailable)));
  io.write("A pulled session is a new local session: it has no slate and no rewind data, and its first turn carries a note naming where it came from.");
  io.write(targetGiven ? `Continue it in ${safe(session.projectPath)}: ${resume}` : `Continue it with: ${resume}`);
}

/**
 * `keryx sessions pull <hub-session-id> [--into <path>] [--yes] [--json]`: restores a session stored on the Hub as a new
 * local session. The identifier is a Hub session id, or a local session of this checkout that was synced (full, short or a unique
 * prefix). The comparison with the target checkout is printed; a different repository is confirmed on a terminal, or
 * with `--yes` where there is none.
 */
export async function sessionsPullCommand(args: readonly string[], deps: SessionsHubDeps = {}): Promise<number> {
  rejectUnknownFlags(args, ["--into", "--yes", "--json"], "sessions pull", { shortFlags: true, valueFlags: ["--into"] });
  const io = ioOf(deps, args.includes("--json"));
  const parsed = parsePullArgs(args);
  if (parsed === undefined) return usage(io, PULL_USAGE);

  const targetCwd = parsed.into === undefined ? undefined : path.resolve(io.cwd, parsed.into);
  if (targetCwd !== undefined && !isDirectory(targetCwd)) {
    return refuse(io, { reason: "target-not-a-directory", message: `${safe(targetCwd)} is not a directory, so nothing was downloaded.` });
  }

  const resolved = hubSessionIdOf(io, parsed.id);
  if (isRefusal(resolved)) return refuse(io, resolved);
  const { hubSessionId } = resolved;

  let needsYes = false;
  const isModelConfigured = deps.isModelConfigured ?? (deps.env === undefined ? hubRestoreModelCheck() : undefined);
  const result = await restoreHubSession({
    hubSessionId,
    sourceCwd: io.cwd,
    ...(targetCwd !== undefined ? { targetCwd } : {}),
    ...(io.dataDir !== undefined ? { dataDir: io.dataDir } : {}),
    resolveBinding: io.resolveBinding,
    env: io.env,
    ...(deps.fetch !== undefined ? { fetch: deps.fetch } : {}),
    ...(deps.timeoutSignal !== undefined ? { timeoutSignal: deps.timeoutSignal } : {}),
    now: io.now,
    collectGitState: io.collectGitState,
    ...(isModelConfigured !== undefined ? { isModelConfigured } : {}),
    confirmRepositoryMismatch: async (question) => {
      if (parsed.yes) return true;
      if (io.isTerminal) return io.confirm(mismatchQuestion(question));
      needsYes = true;
      return false;
    },
  });
  if (result.kind === "refused") {
    const hint = needsYes ? " Without a terminal this is not asked: pass `--yes` to confirm it." : "";
    return refuse(io, { reason: result.reason, message: `${result.message}${hint}` });
  }
  printRestored(io, result, hubSessionId, targetCwd !== undefined && resolveProjectRoot(targetCwd) !== io.project);
  return 0;
}

// ── share ───────────────────────────────────────────────────────────────────

const SHARE_USAGE = "Usage: keryx sessions share <id> --project | --private [--json]";

/** One sentence on who can read the session now; the facts are those of `SYNCED_HISTORY_STATEMENT`. */
function visibilitySentence(visibility: SessionVisibility): string {
  return visibility === "project"
    ? `It can now be read by everyone with access to this project, agents and shared tokens included; it is ${HISTORY_STORED_UNENCRYPTED}, and whoever runs the Hub can read all of it.`
    : `It is ${HISTORY_PRIVATE_TO_AUTHOR.replace(" by default", "")} again.`;
}

/**
 * `keryx sessions share <id> --project | --private [--json]`: the owner of a session decides whether everyone with
 * access to the project can read it. `<id>` is a local session (full, short or a unique prefix), else a Hub session id.
 */
export async function sessionsShareCommand(args: readonly string[], deps: SessionsHubDeps = {}): Promise<number> {
  rejectUnknownFlags(args, ["--project", "--private", "--json"], "sessions share", { shortFlags: true });
  const io = ioOf(deps, args.includes("--json"));
  const positionals = positionalsOf(args);
  const [id] = positionals;
  if (positionals.length !== 1 || id === undefined || args.includes("--project") === args.includes("--private")) return usage(io, SHARE_USAGE);
  const visibility: SessionVisibility = args.includes("--project") ? "project" : "private";

  const connection = await connect(io);
  if (isRefusal(connection)) return refuse(io, connection);
  const resolved = hubSessionIdOf(io, id);
  if (isRefusal(resolved)) return refuse(io, resolved);
  const shared = await viaHub(connection, () => shareHubSession(connection.target, resolved.hubSessionId, visibility));
  if (!shared.ok) return refuse(io, shared.refusal);

  const row = shared.value;
  if (io.json) {
    io.write(JSON.stringify({ schemaVersion: 1, hubSessionId: row.id, title: row.title, visibility: row.visibility }, null, 2));
    return 0;
  }
  io.write(`Session ${safe(row.id)} is now ${row.visibility === "project" ? "shared with the project" : "private"}.`);
  io.write(visibilitySentence(row.visibility));
  return 0;
}

// ── forget ──────────────────────────────────────────────────────────────────

const FORGET_USAGE = "Usage: keryx sessions forget <id> [--yes] [--json]";

const forgetQuestion = (hubSessionId: string): string =>
  `Delete the Hub copy of session ${safe(hubSessionId)}? The Hub copy is removed, your local session stays, sync stops for it, and this cannot be undone.`;

/** Asks on a terminal; a refusal, with nothing deleted, when there is none or the answer is no. `undefined` when the person said yes. */
async function confirmDeletion(io: Io, hubSessionId: string): Promise<Refusal | undefined> {
  if (!io.isTerminal) {
    return {
      reason: "confirmation-required",
      message: "Deleting the Hub copy cannot be undone, and it is not asked without a terminal: pass `--yes` to confirm it. Nothing was deleted.",
    };
  }
  return (await io.confirm(forgetQuestion(hubSessionId))) ? undefined : { reason: "declined", message: "Nothing was deleted." };
}

/**
 * `keryx sessions forget <id> [--yes] [--json]`: the owner deletes the Hub copy of a session. Asks first, on a
 * terminal; without one it needs `--yes`. After the Hub confirms, the local session's sync state records the stop
 * and its outbox entry is dropped; the session's history files are not touched. While the session is being uploaded
 * it refuses, with nothing deleted: the stop could not be recorded without the upload writing over it.
 */
export async function sessionsForgetCommand(args: readonly string[], deps: SessionsHubDeps = {}): Promise<number> {
  rejectUnknownFlags(args, ["--yes", "--json"], "sessions forget", { shortFlags: true });
  const io = ioOf(deps, args.includes("--json"));
  const positionals = positionalsOf(args);
  const [id] = positionals;
  if (positionals.length !== 1 || id === undefined) return usage(io, FORGET_USAGE);

  const connection = await connect(io);
  if (isRefusal(connection)) return refuse(io, connection);
  const resolved = hubSessionIdOf(io, id);
  if (isRefusal(resolved)) return refuse(io, resolved);
  const { hubSessionId } = resolved;

  const notConfirmed = args.includes("--yes") ? undefined : await confirmDeletion(io, hubSessionId);
  if (notConfirmed !== undefined) return refuse(io, notConfirmed);

  // The delete and the stop records of the local sessions of this Hub session are one step that no upload of them
  // runs beside; only after the Hub answered do they stop syncing, and nothing queued for them is sent.
  const directories = localSessionDirsOfHubSession(io.cwd, io.dataDir, hubSessionId);
  const forgotten = await viaHub(connection, () => forgetHubSessionAndStopSync(connection.target, hubSessionId, directories, io.dataDir));
  if (!forgotten.ok) return refuse(io, forgotten.refusal);
  if (forgotten.value.kind === "upload-running") {
    return refuse(io, {
      reason: "upload-in-progress",
      message: "This session is being uploaded to the Hub right now, so its sync could not be stopped. Nothing was deleted. Try again in a moment.",
    });
  }
  const { alreadyDeleted } = forgotten.value;
  const localSessions = forgotten.value.localSessions.map((session) => ({ id: path.basename(session.sessionDir), stopped: session.stopped }));
  const outcome = alreadyDeleted ? "already-deleted" : "deleted";
  if (io.json) {
    io.write(JSON.stringify({ schemaVersion: 1, hubSessionId, outcome, localSessions }, null, 2));
    return 0;
  }
  io.write(alreadyDeleted ? `The Hub copy of session ${safe(hubSessionId)} was already deleted.` : `Deleted the Hub copy of session ${safe(hubSessionId)}.`);
  if (localSessions.length > 0) {
    io.write(`The local session stays: ${localSessions.map((session) => shortSessionId(session.id)).join(", ")}. Sync is stopped for it; nothing is sent for it again.`);
  } else {
    io.write("No local session of this checkout was synced to it; the local session stays wherever it is.");
  }
  return 0;
}

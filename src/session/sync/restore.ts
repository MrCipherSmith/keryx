// Restore: a session stored on the Team Hub becomes a NEW local session
// (docs/requirements/hub-session-sync/specification.md, sections 5.4 and 5.5;
// protocol.md for the wire).
//
// The order is the point of this module. Nothing is asked of the Hub before the
// checkouts' connections are known to agree, and nothing is written to this
// machine before everything that can refuse a restore has had its say:
//
//   1. the binding of the checkout the command runs in and of the target checkout;
//   2. the session record: an upload still in progress is not restored;
//   3. the recorded repository against the target checkout's, with a question
//      to the person when they differ. Asked here, before the history is read:
//      the record and one local git query are all it needs, and a no (or an
//      agent server's first request, which answers with the question) then
//      costs one small request instead of the whole download;
//   4. the context, then every page of the archive, each stating the generation of 2;
//   5. the session record again: it must not have moved since 2;
//   6. the digests of the downloaded lines against the ones the Hub states;
//   7. every line converted (`restore-lines.ts`): an invalid one refuses the restore,
//      so a yes to the question of 3 can still end in a refusal;
//   8. only now the session, through the store's normal write path
//      (`createSession`, `persistHistory`), removed again if a write fails;
//   9. the new session, the comparison and the counts.
//
// The Hub is only read. No slate, no rewind data, no tool-output file and no
// sync state is created: the restored session is a plain local session whose
// summary says where it came from.
//
// A restore that cannot complete is answered with a reason from a closed set
// and a message a person can act on, never with a throw. A message holds no
// token, no request address and no text of a history line. An error that is
// neither a refusal nor a failure of the Hub is a defect and is thrown.
//
// Everything from outside is passed in: the checkouts, the data directory, the
// binding resolver, the environment, the transport, the clock, the git state
// collector and the question to the person.

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import type { NormalizedMessage } from "../../harness/provider/types";
import type { SyncedSessionGit } from "../../hub/session-sync/contract";
import { resolveProjectRoot, sessionDir } from "../paths";
import { createSession, isInjectedUserMessage, isReplaceableTitle, persistHistory, type SessionRecordedModel, type SessionRepositoryMismatch, type SessionRestoredFrom, type SessionSummary } from "../store";
import { canonicalLine, contextDigest, EMPTY_CONTEXT_DIGEST, prefixDigest } from "./canonical";
import type { CheckoutGitState } from "./git-state";
import { HubSyncClient, HubSyncRequestError, HubSyncTransportError, sameHubAddress, type HubSyncFetch } from "./hub-client";
import { describeHubFailure, type HubFailureReason } from "./hub-library";
import { oneLineText } from "./hub-text";
import { restoreUploadedLines } from "./restore-lines";
import { WITHHELD_MODEL_FIELD } from "./upload-serializer";
import type { SessionSyncBinding, SessionSyncBindingResolver } from "./sender";

// ── What goes in and what comes out ─────────────────────────────────────────

/** What the person is asked when the session was recorded in another repository than the target checkout's. */
export interface RepositoryMismatchQuestion {
  /** The repository recorded with the session, as `host/path`. */
  recorded: string;
  /** The target checkout's repository; nothing when it has none. */
  current: string | undefined;
}

export interface RestoreHubSessionInput {
  /** The Hub's identifier of the session to restore. */
  hubSessionId: string;
  /** The checkout the command runs in. Its binding names the Hub, the project and the token variable. */
  sourceCwd: string;
  /** The checkout the session is created in; the source checkout when not given. */
  targetCwd?: string;
  /** The data directory override, as `keryxDataDir` takes it. */
  dataDir?: string;
  resolveBinding: SessionSyncBindingResolver;
  /** The environment the token variable is read from, at request time. */
  env: Readonly<Record<string, string | undefined>>;
  fetch?: HubSyncFetch;
  timeoutSignal?: (milliseconds: number) => AbortSignal;
  now: () => Date;
  collectGitState: (projectPath: string) => Promise<CheckoutGitState | undefined>;
  /** Asked once, and only when the repositories differ. `false` ends the restore with nothing created. */
  confirmRepositoryMismatch: (question: RepositoryMismatchQuestion) => Promise<boolean>;
  /**
   * Whether this machine can run the provider and model the session was recorded with. Asked once,
   * before anything is written, with the Hub record's values. `false`: the new session is created
   * without a provider and a model, so it starts on this machine's default model, and the result and
   * the origin record name the model that was left out. Not given, or a check that throws: nothing
   * is known about this machine, and the recorded model is kept as it is.
   */
  isModelConfigured?: (recorded: SessionRecordedModel) => boolean | Promise<boolean>;
  /** Archive lines asked for per page; the Hub's default when not given. */
  archivePageLimit?: number;
  /** The store's write path; the real one when not given. A test passes one that fails. */
  store?: { createSession: typeof createSession; persistHistory: typeof persistHistory };
}

export type RestoreRefusalReason =
  | "not-connected"
  | "binding-unreadable"
  | "different-project"
  | "upload-in-progress"
  | "changed-during-download"
  | "digest-mismatch"
  | "invalid-line"
  | "repository-mismatch-declined"
  | "write-failed"
  | HubFailureReason;

/** A recorded value beside the target checkout's; `undefined` is a value nobody knows. */
export interface RecordedAndCurrent<T> {
  recorded: T;
  current: T | undefined;
}

export interface RepositoryComparison {
  repository: RecordedAndCurrent<string | undefined>;
  branch: RecordedAndCurrent<string | undefined>;
  commit: RecordedAndCurrent<string | undefined>;
  uncommittedChanges: RecordedAndCurrent<boolean>;
  /** The Hub record names a repository and the target checkout's is another one, or it has none. */
  repositoryDiffers: boolean;
}

export interface RestoredHubSession {
  kind: "restored";
  /** The summary of the new local session, as the store wrote it. */
  session: SessionSummary;
  sessionDir: string;
  hubSession: { id: string; generation: number; seq: number };
  contextLines: number;
  archiveLines: number;
  /** Restored lines whose spilled output stayed on the origin machine. */
  withheldOutputs: number;
  comparison: RepositoryComparison;
  /** The recorded model, when this machine cannot run it: the session has none and starts on the local default. */
  modelUnavailable?: SessionRecordedModel;
}

export interface RestoreRefused {
  kind: "refused";
  reason: RestoreRefusalReason;
  /** For a person. */
  message: string;
}

export type RestoreHubSessionResult = RestoredHubSession | RestoreRefused;

// ── The repository comparison ───────────────────────────────────────────────

const known = (value: string | undefined): string | undefined => (value === undefined || value.length === 0 ? undefined : value);

/**
 * The repository state recorded with a session beside the target checkout's.
 * The Hub stores an empty string for a value nobody recorded; it is `undefined`
 * here. The repository differs only when a remote was recorded and the target's
 * normalized remote is another one or is absent: with no recorded remote there
 * is nothing to compare. A remote's path keeps its case, so the comparison is exact.
 */
export function compareRepository(recorded: SyncedSessionGit, current: CheckoutGitState | undefined): RepositoryComparison {
  const recordedRemote = known(recorded.remote);
  const currentRemote = known(current?.remote);
  return {
    repository: { recorded: recordedRemote, current: currentRemote },
    branch: { recorded: known(recorded.branch), current: known(current?.branch) },
    commit: { recorded: known(recorded.head), current: known(current?.head) },
    uncommittedChanges: { recorded: recorded.dirty, current: current?.dirty },
    repositoryDiffers: recordedRemote !== undefined && recordedRemote !== currentRemote,
  };
}

// ── Refusals ────────────────────────────────────────────────────────────────

const refused = (reason: RestoreRefusalReason, message: string): RestoreRefused => ({ kind: "refused", reason, message });

/** A refusal raised inside a step; turned into the result at the step's edge. Never leaves this module. */
class RestoreRefusal extends Error {
  constructor(
    readonly reason: RestoreRefusalReason,
    message: string,
  ) {
    super(message);
    this.name = "RestoreRefusal";
  }
}

const CHANGED_MESSAGE = "The session changed on the Hub while it was being downloaded, so nothing was created. Try again.";

/** The Hub's answer is not in the form the protocol states; mapped with every other transport failure. */
const invalidAnswer = (what: string): HubSyncTransportError => new HubSyncTransportError("GET synced session", "invalid-response", what);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

// ── Step 1: the two checkouts ───────────────────────────────────────────────

interface Checkouts {
  binding: SessionSyncBinding;
  targetRoot: string;
}


async function bindingOf(resolve: SessionSyncBindingResolver, root: string, which: "This checkout" | "The target checkout"): Promise<SessionSyncBinding> {
  let binding: SessionSyncBinding | undefined;
  try {
    binding = await resolve(root);
  } catch {
    // Anything the resolver throws means a binding that exists and cannot be used; its text may hold a path or file content.
    throw new RestoreRefusal("binding-unreadable", `${which}'s connection to the Team Hub cannot be read, so nothing was downloaded. Run \`keryx hub status\` in it.`);
  }
  if (binding === undefined) {
    throw new RestoreRefusal("not-connected", `${which} is not connected to a Team Hub, so nothing was downloaded. Run \`keryx hub connect\` in it first.`);
  }
  return binding;
}

async function resolveCheckouts(input: RestoreHubSessionInput): Promise<Checkouts> {
  const sourceRoot = resolveProjectRoot(input.sourceCwd);
  const targetRoot = resolveProjectRoot(input.targetCwd ?? input.sourceCwd);
  const binding = await bindingOf(input.resolveBinding, sourceRoot, "This checkout");
  if (targetRoot === sourceRoot) return { binding, targetRoot };
  const target = await bindingOf(input.resolveBinding, targetRoot, "The target checkout");
  if (!sameHubAddress(target.url, binding.url) || target.projectId !== binding.projectId) {
    throw new RestoreRefusal(
      "different-project",
      "The target checkout is connected to another Hub project or another Hub address than this checkout, so nothing was downloaded. " +
        "A session is restored only into a checkout of the Hub project it is stored in.",
    );
  }
  return { binding, targetRoot };
}

// ── Steps 2 to 5: the download ──────────────────────────────────────────────

// The most characters of each string of the Hub's record this machine keeps. The Hub bounds them by length
// only, and far higher; these are what a summary, a printed line and the origin note have room for.
const MAX_TITLE_CHARS = 200;
const MAX_PROVIDER_CHARS = 120;
const MAX_MODEL_CHARS = 200;
const MAX_MACHINE_LABEL_CHARS = 200;
const MAX_PROJECT_PATH_CHARS = 1024;
const MAX_REMOTE_CHARS = 500;
const MAX_BRANCH_CHARS = 250;
const MAX_HEAD_CHARS = 100;
/** The longest title derived from a restored line, as the store derives one from a prompt. */
const MAX_DERIVED_TITLE_CHARS = 60;
/** An identifier the Hub made: printable ASCII without a space, of a length an identifier has. */
const HUB_SESSION_ID = /^[\x21-\x7e]{1,200}$/;

/**
 * The fields of the Hub's session record a restore uses, each checked: they end up in a file on this machine.
 * Every string another machine wrote is one line of printable text of a bounded length (`oneLineText`): the
 * summary, the repository question and the comparison all read the record from here, so they hold the same value.
 * The digests and the history lines are not part of the record and stay as the Hub holds them.
 */
interface SessionRecord {
  id: string;
  generation: number;
  nextSeq: number;
  prefixDigest: string;
  contextDigest: string;
  uploadComplete: boolean;
  title: string;
  provider: string;
  model: string;
  machineLabel: string;
  projectPath: string;
  git: SyncedSessionGit;
}

/**
 * The provider and model as a restore reads them. The uploading machine sends `[withheld]`
 * (`WITHHELD_MODEL_FIELD`) in place of a value that was not a plain model name; that is no
 * recorded model, and half a pair is none either: both are then empty, so nothing is adopted
 * and no note names the placeholder.
 */
function recordedModelOf(provider: string, model: string): SessionRecordedModel {
  return provider === WITHHELD_MODEL_FIELD || model === WITHHELD_MODEL_FIELD ? { provider: "", model: "" } : { provider, model };
}

function sessionRecord(value: unknown): SessionRecord {
  const broken = invalidAnswer("the session record is not in the expected form");
  if (!isRecord(value) || !isRecord(value.origin) || !isRecord(value.git)) throw broken;
  const { id, generation, nextSeq, prefixDigest: prefix, contextDigest: context, uploadComplete, title, provider, model } = value;
  const { machineLabel, projectPath } = value.origin;
  const { remote, branch, head, dirty } = value.git;
  if (typeof id !== "string" || !isCount(generation) || !isCount(nextSeq) || typeof prefix !== "string" || typeof context !== "string") throw broken;
  if (typeof uploadComplete !== "boolean" || typeof title !== "string" || typeof provider !== "string" || typeof model !== "string") throw broken;
  if (typeof machineLabel !== "string" || typeof projectPath !== "string") throw broken;
  if (typeof remote !== "string" || typeof branch !== "string" || typeof head !== "string" || typeof dirty !== "boolean") throw broken;
  // The identifier is asked for again and stored: it is refused when it is not one, never rewritten.
  if (!HUB_SESSION_ID.test(id)) throw broken;
  const recorded = recordedModelOf(oneLineText(provider, MAX_PROVIDER_CHARS), oneLineText(model, MAX_MODEL_CHARS));
  return {
    id, generation, nextSeq, prefixDigest: prefix, contextDigest: context, uploadComplete,
    title: oneLineText(title, MAX_TITLE_CHARS),
    provider: recorded.provider,
    model: recorded.model,
    machineLabel: oneLineText(machineLabel, MAX_MACHINE_LABEL_CHARS),
    projectPath: oneLineText(projectPath, MAX_PROJECT_PATH_CHARS),
    git: { remote: oneLineText(remote, MAX_REMOTE_CHARS), branch: oneLineText(branch, MAX_BRANCH_CHARS), head: oneLineText(head, MAX_HEAD_CHARS), dirty },
  };
}

/** The context lines; nothing when the Hub holds no context for the session yet. */
async function readContextLines(client: HubSyncClient, session: SessionRecord): Promise<unknown[] | undefined> {
  let answer: unknown;
  try {
    answer = await client.readContext(session.id);
  } catch (error) {
    // A session with no context upload yet: the store reads such a session's archive as its context.
    if (error instanceof HubSyncRequestError && error.code === "context-not-found") return undefined;
    throw error;
  }
  if (!isRecord(answer) || !Array.isArray(answer.lines)) throw invalidAnswer("the context is not in the expected form");
  if (answer.generation !== session.generation) throw new RestoreRefusal("changed-during-download", CHANGED_MESSAGE);
  return answer.lines;
}

/** Every archive line from `seq` 0, one page after another. Ends: each further page must add a line, and the lines never exceed what the record states. */
async function readArchiveLines(client: HubSyncClient, session: SessionRecord, pageLimit: number | undefined): Promise<unknown[]> {
  const lines: unknown[] = [];
  for (;;) {
    const page: unknown = await client.readArchive(session.id, { fromSeq: lines.length, ...(pageLimit !== undefined ? { limit: pageLimit } : {}) });
    if (!isRecord(page) || !Array.isArray(page.lines)) throw invalidAnswer("an archive page is not in the expected form");
    if (page.generation !== session.generation) throw new RestoreRefusal("changed-during-download", CHANGED_MESSAGE);
    for (const entry of page.lines as unknown[]) {
      if (!isRecord(entry) || entry.seq !== lines.length) throw invalidAnswer("an archive page holds lines out of order");
      lines.push(entry.line);
    }
    if (lines.length > session.nextSeq) throw new RestoreRefusal("changed-during-download", CHANGED_MESSAGE);
    if (page.hasMore !== true) return lines;
    if (page.lines.length === 0) throw invalidAnswer("an archive page is empty while more lines are said to follow");
  }
}

/** The canonical form of each downloaded line; a line that is not a JSON object has none and refuses the restore. */
function canonicalLines(lines: readonly unknown[], what: "archive" | "context"): string[] {
  return lines.map((line, index) => {
    if (!isRecord(line)) throw new RestoreRefusal("invalid-line", invalidLineMessage(what, index, "it is not a JSON object"));
    return canonicalLine(line);
  });
}

const invalidLineMessage = (what: "archive" | "context", index: number, reason: string): string =>
  `The Hub holds a line this version of keryx cannot restore (${what} line ${index}: ${reason}), so nothing was created.`;

const digestMessage = (what: "archive" | "context"): string =>
  `The downloaded ${what} does not match the digest the Hub states for it, so nothing was created. Try again.`;

interface Download {
  session: SessionRecord;
  archive: unknown[];
  /** Nothing when the Hub holds no context for the session. */
  context: unknown[] | undefined;
}

/** The session record of step 2; an upload still in progress refuses the restore. */
async function readSessionRecord(client: HubSyncClient, hubSessionId: string): Promise<SessionRecord> {
  const session = sessionRecord(await client.getSession(hubSessionId));
  if (!session.uploadComplete) {
    throw new RestoreRefusal("upload-in-progress", "This session is still being uploaded from the machine it was written on. Try again when that upload has finished.");
  }
  return session;
}

/** Steps 4 to 6: the lines of the session `session` describes, checked against it. */
async function download(client: HubSyncClient, session: SessionRecord, pageLimit: number | undefined): Promise<Download> {
  const hubSessionId = session.id;
  // In this order on purpose (plan.md, restore sequence): the context first, then the archive.
  const context = await readContextLines(client, session);
  const archive = await readArchiveLines(client, session, pageLimit);
  const after = sessionRecord(await client.getSession(hubSessionId));
  if (after.generation !== session.generation || after.nextSeq !== session.nextSeq || after.prefixDigest !== session.prefixDigest || after.contextDigest !== session.contextDigest) {
    throw new RestoreRefusal("changed-during-download", CHANGED_MESSAGE);
  }
  if (prefixDigest(canonicalLines(archive, "archive")) !== session.prefixDigest) throw new RestoreRefusal("digest-mismatch", digestMessage("archive"));
  // With no context on the Hub there are no lines to hash; the record must then state the digest of an empty context.
  const digestOfContext = context === undefined ? EMPTY_CONTEXT_DIGEST : contextDigest(canonicalLines(context, "context"));
  if (digestOfContext !== session.contextDigest) throw new RestoreRefusal("digest-mismatch", digestMessage("context"));
  return { session, archive, context };
}

// ── Step 6: the lines ───────────────────────────────────────────────────────

interface RestoredHistory {
  archive: NormalizedMessage[];
  context: NormalizedMessage[];
  withheldOutputs: number;
}

function convert(downloaded: Download): RestoredHistory {
  const archive = restoreUploadedLines(downloaded.archive);
  if (!archive.ok) throw new RestoreRefusal("invalid-line", invalidLineMessage("archive", archive.error.index, archive.error.reason));
  if (downloaded.context === undefined) {
    return { archive: archive.messages, context: [...archive.messages], withheldOutputs: archive.withheldOutputs };
  }
  const context = restoreUploadedLines(downloaded.context);
  if (!context.ok) throw new RestoreRefusal("invalid-line", invalidLineMessage("context", context.error.index, context.error.reason));
  // Counted over the archive, which is the whole history; the context is a window of it.
  return { archive: archive.messages, context: context.messages, withheldOutputs: archive.withheldOutputs };
}

// ── Step 8: the write ───────────────────────────────────────────────────────

interface WriteInput {
  input: RestoreHubSessionInput;
  targetRoot: string;
  session: SessionRecord;
  history: RestoredHistory;
  restoredFrom: SessionRestoredFrom;
}

/** The title of a restored session that has no usable one: a literal the store keeps, unlike its own default titles. */
const RESTORED_SESSION_TITLE = "Restored session";

/**
 * The title of the new session: the Hub's, or the first line a person wrote in it, or a literal.
 *
 * Never a title the store replaces (`isReplaceableTitle`): the store would put its own derivation in its
 * place, now and on every later save, and what is stored would no longer be what was chosen here. So a Hub
 * title that reads as a default one (`New session`), or as an injected note's, counts as no title at all.
 */
function restoredTitle(session: SessionRecord, history: RestoredHistory): string {
  const kept = (title: string): boolean => title.length > 0 && !isReplaceableTitle(title, history.archive);
  if (kept(session.title)) return session.title;
  const written = (line: NormalizedMessage): boolean => line.role === "user" && !isInjectedUserMessage(line) && !line.content.startsWith("[Compacted");
  const first = history.archive.find(written) ?? history.context.find(written);
  // Cleaned here because the line is another machine's text too, and a title is printed.
  const derived = first === undefined ? "" : oneLineText(first.content, MAX_DERIVED_TITLE_CHARS);
  return kept(derived) ? derived : RESTORED_SESSION_TITLE;
}

function writeSession({ input, targetRoot, session, history, restoredFrom }: WriteInput): { summary: SessionSummary; dir: string } | undefined {
  const store = input.store ?? { createSession, persistHistory };
  // The identifier is made here, so the directory is known even when the store fails before it returns one.
  const id = randomUUID();
  const directory = sessionDir(targetRoot, id, input.dataDir);
  // A model this machine cannot run is not adopted: with neither field the session starts on the local default.
  const adopt = restoredFrom.modelUnavailable === undefined;
  const identity = {
    title: restoredTitle(session, history),
    ...(adopt && session.provider.length > 0 ? { provider: session.provider } : {}),
    ...(adopt && session.model.length > 0 ? { model: session.model } : {}),
  };
  try {
    const created = store.createSession({ cwd: targetRoot, id, restoredFrom, ...identity, ...(input.dataDir !== undefined ? { dataDir: input.dataDir } : {}) });
    return store.persistHistory(created, history.context, { archive: history.archive, ...identity });
  } catch {
    // The failure is answered as `write-failed`; its text may hold a path of this machine and is not repeated.
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
      // best effort: the directory could not be written, and may not be removable either
    }
    return undefined;
  }
}

/**
 * The line a person reads when a restored session did not take its recorded model. The values are
 * the Hub's, already bounded and free of control characters by the restore.
 */
export function modelUnavailableLine(recorded: SessionRecordedModel): string {
  const named = [recorded.provider, recorded.model].filter((part) => part.length > 0).join(" / ");
  return `The model this session was recorded with (${named}) is not configured on this machine, so the session starts on this machine's default model.`;
}

/** The recorded model when the caller's check says this machine cannot run it; nothing when it can, or when nothing is known. */
async function unavailableModel(input: RestoreHubSessionInput, session: SessionRecord): Promise<SessionRecordedModel | undefined> {
  if (input.isModelConfigured === undefined || (session.provider.length === 0 && session.model.length === 0)) return undefined;
  const recorded: SessionRecordedModel = { provider: session.provider, model: session.model };
  try {
    return (await input.isModelConfigured(recorded)) ? undefined : recorded;
  } catch {
    return undefined;
  }
}

// ── The restore ─────────────────────────────────────────────────────────────

async function restore(input: RestoreHubSessionInput): Promise<RestoreHubSessionResult> {
  const { binding, targetRoot } = await resolveCheckouts(input);
  const client = new HubSyncClient({
    hubUrl: binding.url,
    projectId: binding.projectId,
    // Read at request time, from the variable the binding names, and nowhere else.
    token: () => input.env[binding.tokenEnv],
    ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
    ...(input.timeoutSignal !== undefined ? { timeoutSignal: input.timeoutSignal } : {}),
  });
  // A failure of the Hub becomes the refusal it describes; anything else is thrown as it is.
  const fromHub = async <T>(step: () => Promise<T>): Promise<T> => {
    try {
      return await step();
    } catch (error) {
      const failure = describeHubFailure(error, { tokenEnv: binding.tokenEnv });
      if (failure === undefined) throw error;
      throw new RestoreRefusal(failure.reason, failure.message);
    }
  };
  const session = await fromHub(() => readSessionRecord(client, input.hubSessionId));

  const comparison = compareRepository(session.git, await input.collectGitState(targetRoot));
  let repositoryMismatch: SessionRepositoryMismatch | undefined;
  if (comparison.repositoryDiffers) {
    const recorded = comparison.repository.recorded ?? "";
    const { current } = comparison.repository;
    if (!(await input.confirmRepositoryMismatch({ recorded, current }))) {
      return refused(
        "repository-mismatch-declined",
        `Not restored: the session was recorded in the repository ${recorded}, and the target checkout is ${current === undefined ? "not a checkout of a known repository" : `a checkout of ${current}`}.`,
      );
    }
    repositoryMismatch = { recorded, current: current ?? "", confirmedAt: input.now().toISOString() };
  }

  const history = convert(await fromHub(() => download(client, session, input.archivePageLimit)));

  const modelUnavailable = await unavailableModel(input, session);
  const restoredFrom: SessionRestoredFrom = {
    hubUrl: binding.url,
    hubSessionId: session.id,
    generation: session.generation,
    seq: session.nextSeq,
    originMachineLabel: session.machineLabel,
    originProjectPath: session.projectPath,
    git: session.git,
    restoredAt: input.now().toISOString(),
    withheldOutputs: history.withheldOutputs,
    ...(repositoryMismatch !== undefined ? { repositoryMismatch } : {}),
    ...(modelUnavailable !== undefined ? { modelUnavailable } : {}),
    notePending: true,
  };
  const written = writeSession({ input, targetRoot, session, history, restoredFrom });
  if (written === undefined) {
    return refused("write-failed", "The restored session could not be written to this machine, so nothing was kept. Check the free space and the permissions of the keryx data directory.");
  }
  return {
    kind: "restored",
    session: written.summary,
    sessionDir: written.dir,
    hubSession: { id: session.id, generation: session.generation, seq: session.nextSeq },
    contextLines: history.context.length,
    archiveLines: history.archive.length,
    withheldOutputs: history.withheldOutputs,
    comparison,
    ...(modelUnavailable !== undefined ? { modelUnavailable } : {}),
  };
}

/**
 * Restore the Hub session `input.hubSessionId` as a new local session in the
 * target checkout (the nine steps in the module comment).
 *
 * Answers `restored` with the new session, or `refused` with a reason and a
 * message; nothing is left on this machine after a refusal. Throws only for an
 * error that is neither a refusal nor a failure of the Hub.
 */
export async function restoreHubSession(input: RestoreHubSessionInput): Promise<RestoreHubSessionResult> {
  try {
    return await restore(input);
  } catch (error) {
    if (error instanceof RestoreRefusal) return refused(error.reason, error.message);
    throw error;
  }
}

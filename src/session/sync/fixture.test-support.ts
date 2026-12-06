// Test support: one session directory that holds everything session sync must
// keep on the machine, written through the real store, slate, lease and
// spill writers, so a serializer or uploader is tested against the files a
// real session leaves rather than against a hand-shaped copy.
//
// Every credential below is assembled at run time from fragments. No literal
// in this file has the shape of a real token, and each assembled value is
// checked against the project's own detectors before it is planted: a fixture
// credential the redactor does not recognise would prove nothing.

import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { NormalizedMessage } from "../../harness/provider/types";
import { renderSpillPreview, writeToolOutputFile } from "../../harness/tool/output-spill";
import { redactSensitiveText } from "../../security/redact";
import { openLeasedSession, releaseSessionLease } from "../lease";
import { commitHistoryCheckpoint, readPendingHistory } from "../preservation";
import { COLLAPSED_HEADER } from "../prune";
import { archiveSlate, writeSlate } from "../slate";
import { createSession, persistCompacted, persistHistory, recordRemoteOn, type SessionHandle } from "../store";

const execFileAsync = promisify(execFile);

/** The strings the fixture plants, by what they stand for. */
export interface SyncFixtureMarkers {
  /** Credential in a tool result; the store redacts it on write. */
  toolResultCredential: string;
  /** Credential in tool-call arguments; the store redacts it on write. */
  toolCallCredential: string;
  /** Credential in the text of a line that never went through the store's redaction. */
  rawContentCredential: string;
  /** Credential in the tool-call arguments of that same line. */
  rawToolCallCredential: string;
  /** Password in the checkout's remote URL; only with `withGitRepo`. */
  remoteUrlPassword?: string;
  reasoningText: string;
  rawReasoningText: string;
  replayData: string;
  /** Value of a field no transcript version defines, on the raw line. */
  unknownField: string;
  slate: string;
  slateArchive: string;
  spillPath: string;
  spillFileName: string;
  /**
   * The spill file name without its leading timestamp, and without its hash too. The store's
   * own redaction masks the start of the name inside stored text, so a scrubber that stops at
   * the mask would leak exactly these tails while the whole name stays absent.
   */
  spillFileNameAfterTimestamp: string;
  spillFileNameAfterHash: string;
  spillBody: string;
  leaseToken: string;
  leaseInstanceId: string;
  projectKey: string;
  remoteTopic: string;
  rewind: string;
}

export interface SyncFixtureSession {
  root: string;
  dataDir: string;
  /** The project checkout the session belongs to. */
  cwd: string;
  sessionDir: string;
  sessionId: string;
  /** Every string that must never appear in an upload of this session. */
  forbidden: string[];
  markers: SyncFixtureMarkers;
  /** The session as the store last returned it; lets a test persist again. */
  handle: SessionHandle;
  /** The model context and the full archive the store was given (messages carry no `ts`). */
  context: NormalizedMessage[];
  archive: NormalizedMessage[];
  /** Releases the lease and removes what the builder created. */
  cleanup(): Promise<void>;
}

/** Git with hooks and signing off: a machine-wide template hook must not decide whether a fixture commit lands. */
async function fixtureGit(cwd: string, args: readonly string[]): Promise<void> {
  await execFileAsync(
    "git",
    ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=Sync Fixture", "-c", "user.email=sync-fixture@example.test", ...args],
    { cwd },
  );
}

/** Throws unless the project's redaction removes `credential` from `text`. */
function requireDetected(text: string, credential: string, label: string): void {
  if (!text.includes(credential) || redactSensitiveText(text).includes(credential)) {
    throw new Error(`sync fixture: the ${label} credential is not one the redaction pass removes`);
  }
}

/**
 * Builds the fixture session under a temporary root (or `options.root`):
 *
 * - a credential in a tool result and another in tool-call arguments, persisted through the store;
 * - an assistant message whose `reasoning` has visible text and provider replay data;
 * - a tool result with a `spillPath` to a real file under `<sessionDir>/tool-output/`, whose
 *   text names that path exactly as the harness's spill preview does, and a collapsed record
 *   naming the same file;
 * - a compaction (`compactCount` 1) with a context shorter than the archive;
 * - a remote-control record, a live and an archived slate, a held lease, a `rewind/` directory;
 * - one line that never went through the store's redaction, carrying two more credentials, a
 *   reasoning field and a field no transcript version defines. The store reads history from
 *   its checkpoint and treats the files beside it as copies, so the line is committed through
 *   the checkpoint writer, which also rewrites `context.jsonl` and `archive.jsonl`.
 *
 * With `withGitRepo` the checkout is a git repository with one commit and an `origin` whose
 * URL embeds a password.
 */
export async function buildSyncFixtureSession(options?: { root?: string; withGitRepo?: boolean }): Promise<SyncFixtureSession> {
  const ownsRoot = options?.root === undefined;
  const root = await realpath(options?.root ?? (await mkdtemp(path.join(tmpdir(), "keryx-sync-fixture-"))));
  const dataDir = path.join(root, "data");
  const cwd = path.join(root, "checkout");
  await mkdir(dataDir, { recursive: true });
  await mkdir(cwd, { recursive: true });

  const toolResultCredential = `gh${"p_"}${"Rk7".repeat(12)}`;
  const toolCallCredential = `AK${"IA"}${"T4".repeat(8)}`;
  const rawContentCredential = `xo${"xb-"}${"48213".repeat(3)}-${"QwErTy".repeat(3)}`;
  const rawToolCallCredential = `sk${"_live_"}${"m9N2".repeat(6)}`;
  const remoteUrlPassword = options?.withGitRepo === true ? `fx-${"h7K2".repeat(5)}` : undefined;

  if (remoteUrlPassword !== undefined) {
    await fixtureGit(cwd, ["init", "-q", "-b", "trunk"]);
    await writeFile(path.join(cwd, "README.md"), "sync fixture checkout\n");
    await fixtureGit(cwd, ["add", "README.md"]);
    await fixtureGit(cwd, ["commit", "-q", "--no-verify", "-m", "fixture commit"]);
    await fixtureGit(cwd, ["remote", "add", "origin", `https://fixture-user:${remoteUrlPassword}@Git.Example.Test/Fixture-Org/Fixture-Repo.git`]);
  }

  const created = createSession({
    cwd,
    dataDir,
    provider: "fixture-provider",
    model: "fixture-model",
    parentSessionId: "00000000-0000-4000-8000-00000000f1f1",
  });
  const dir = created.dir;

  const spillBody = "SYNC-FIXTURE-SPILL-BODY-MARKER";
  // Long enough that the marker sits outside the head and the tail the preview keeps.
  const spilledOutput = `${"deploy log line\n".repeat(2500)}${spillBody}\n${"deploy log line\n".repeat(2500)}`;
  const spillPath = await writeToolOutputFile(dir, "call_logs", spilledOutput);
  if (spillPath === undefined) {
    throw new Error(`sync fixture: could not write a tool-output file under ${dir}`);
  }

  const reasoningText = "SYNC-FIXTURE-REASONING-TEXT-MARKER";
  const replayData = "SYNC-FIXTURE-REPLAY-DATA-MARKER";
  const toolCallArguments = JSON.stringify({ command: `curl -H "X-Api-Key: ${toolCallCredential}" https://deploy.example.test/status` });
  const toolResultText = `DEPLOY_TOKEN=${toolResultCredential}\nstatus: ok`;
  requireDetected(toolCallArguments, toolCallCredential, "tool-call");
  requireDetected(toolResultText, toolResultCredential, "tool-result");

  const archive: NormalizedMessage[] = [
    { role: "user", content: "Rotate the deploy key and show me the deploy log" },
    {
      role: "assistant",
      content: "Checking the deploy service first.",
      toolCalls: [{ id: "call_env", name: "shell_exec", arguments: toolCallArguments }],
      reasoning: {
        text: `${reasoningText}: the operator wants the key rotated before the log is read.`,
        replay: [{ providerId: "fixture-provider", kind: "thinking", data: { signature: replayData } }],
      },
    },
    { role: "tool", content: toolResultText, toolCallId: "call_env" },
    {
      role: "assistant",
      content: "",
      toolCalls: [{ id: "call_logs", name: "shell_exec", arguments: JSON.stringify({ command: "cat deploy.log" }) }],
    },
    { role: "tool", content: renderSpillPreview(spilledOutput, spillPath), toolCallId: "call_logs", spillPath },
    { role: "assistant", content: "The key is rotated and the deploy log shows no errors." },
  ];
  const context: NormalizedMessage[] = [
    { role: "user", content: "[Compacted] The operator asked to rotate the deploy key and read the deploy log.", provenance: "harness", injected: true },
    {
      role: "assistant",
      content: `${COLLAPSED_HEADER}\nshell_exec(cat deploy.log) → ok, full output: ${spillPath}`,
      collapsed: true,
    },
    { role: "assistant", content: "The key is rotated and the deploy log shows no errors." },
  ];

  const persisted = persistHistory(created, archive, { archive });
  const compacted = persistCompacted(persisted, context, archive).handle;
  const remoteTopic = "sync-fixture-remote-topic";
  const handle = recordRemoteOn(compacted, remoteTopic, "2026-01-02T03:04:05.000Z");

  const slateArchive = "SYNC-FIXTURE-SLATE-ARCHIVE-MARKER";
  const slate = "SYNC-FIXTURE-SLATE-MARKER";
  const seedAt = "2026-01-02T03:04:06.000Z";
  await writeSlate(dir, () => ({ anchors: { root: cwd, touched: [] }, course: {}, seeds: [{ id: "seed-1", text: slateArchive, ts: seedAt }] }));
  await archiveSlate(dir, "sync-fixture-attempt-1");
  await writeSlate(dir, () => ({
    anchors: { root: cwd, touched: ["deploy.log"] },
    course: {},
    seeds: [{ id: "seed-2", text: slate, ts: seedAt }],
    notes: { plan: { text: `${slate} note`, ts: seedAt } },
  }));

  const rewind = "SYNC-FIXTURE-REWIND-MARKER";
  await mkdir(path.join(dir, "rewind"), { recursive: true });
  await writeFile(path.join(dir, "rewind", "marker.txt"), `${rewind}\n`);

  const rawReasoningText = "SYNC-FIXTURE-RAW-REASONING-MARKER";
  const unknownField = "SYNC-FIXTURE-UNKNOWN-FIELD-MARKER";
  const rawContent = `legacy line: SERVICE_TOKEN=${rawContentCredential}`;
  const rawArguments = JSON.stringify({ command: `deploy --key ${rawToolCallCredential}` });
  requireDetected(rawContent, rawContentCredential, "raw-content");
  requireDetected(rawArguments, rawToolCallCredential, "raw tool-call");
  const rawLine = JSON.stringify({
    role: "assistant",
    content: rawContent,
    ts: "2025-12-31T23:59:59.000Z",
    kind: "message",
    toolCalls: [{ id: "call_raw", name: "shell_exec", arguments: rawArguments, futureCallField: unknownField }],
    reasoning: { text: rawReasoningText },
    futureField: unknownField,
  });
  const checkpoint = readPendingHistory(dir);
  if (checkpoint === undefined) {
    throw new Error(`sync fixture: the store left no history checkpoint in ${dir}`);
  }
  const rawContext = `${checkpoint.files["context.jsonl"] ?? ""}${rawLine}\n`;
  commitHistoryCheckpoint(dir, {
    "context.jsonl": rawContext,
    "archive.jsonl": `${checkpoint.files["archive.jsonl"] ?? ""}${rawLine}\n`,
    "transcript.jsonl": rawContext,
    "summary.json": checkpoint.files["summary.json"] ?? "",
  });

  const { lease } = openLeasedSession({ cwd, dataDir, resumeId: handle.summary.id });
  const spillFileName = path.basename(spillPath);

  const markers: SyncFixtureMarkers = {
    toolResultCredential,
    toolCallCredential,
    rawContentCredential,
    rawToolCallCredential,
    ...(remoteUrlPassword !== undefined ? { remoteUrlPassword } : {}),
    reasoningText,
    rawReasoningText,
    replayData,
    unknownField,
    slate,
    slateArchive,
    spillPath,
    spillFileName,
    spillFileNameAfterTimestamp: spillFileName.split("-").slice(1).join("-"),
    spillFileNameAfterHash: spillFileName.split("-").slice(2).join("-"),
    spillBody,
    leaseToken: lease.owner.token,
    leaseInstanceId: lease.owner.instanceId,
    projectKey: handle.summary.projectKey,
    remoteTopic,
    rewind,
  };

  return {
    root,
    dataDir,
    cwd,
    sessionDir: dir,
    sessionId: handle.summary.id,
    forbidden: [...Object.values(markers).filter((value): value is string => typeof value === "string"), dir],
    markers,
    handle,
    context,
    archive,
    async cleanup(): Promise<void> {
      releaseSessionLease(lease);
      if (ownsRoot) {
        await rm(root, { recursive: true, force: true });
        return;
      }
      await Promise.all([dataDir, cwd].map((builtDir) => rm(builtDir, { recursive: true, force: true })));
    },
  };
}

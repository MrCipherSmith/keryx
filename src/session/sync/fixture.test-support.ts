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
import { redactSensitiveText } from "../../security/service";
import { openLeasedSession, releaseSessionLease } from "../lease";
import { commitHistoryCheckpoint, readPendingHistory } from "../preservation";
import { COLLAPSED_HEADER } from "../prune";
import { archiveSlate, writeSlate } from "../slate";
import { buildSlateFrame } from "../slate-frame";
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
  /** Note text inside a working-memory frame line of the context, and the control nonce that delimits it. */
  slateFrame: string;
  slateFrameNonce: string;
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
  /** Key of a second project in the same data directory, and a file in one of its sessions that a line names. */
  otherProjectKey: string;
  otherSessionFile: string;
  otherSessionFileName: string;
  /** File names of the same spill directory spelled home-relative, as a `file:` link, and with JSON-escaped slashes. */
  tildeFileName: string;
  fileUrlFileName: string;
  escapedSlashFileName: string;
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

/**
 * Environment for fixture git commands: no variable that points git at another repository, and
 * neither the machine's nor the user's configuration.
 */
export function isolatedGitEnvironment(): NodeJS.ProcessEnv {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, ...rest } = process.env;
  return { ...rest, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
}

/** Options every fixture git command starts with: no hooks, no file-system monitor, no signing, a fixture identity. */
export const ISOLATED_GIT_OPTIONS: readonly string[] = [
  "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false",
  "-c", "user.name=Sync Fixture", "-c", "user.email=sync-fixture@example.test",
];

/** Git that honours no ambient or machine-wide configuration: a template hook must not decide whether a fixture commit lands. */
async function fixtureGit(cwd: string, args: readonly string[]): Promise<void> {
  await execFileAsync("git", [...ISOLATED_GIT_OPTIONS, ...args], { cwd, env: isolatedGitEnvironment() });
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
 *   naming the same file. The checkout's directory name holds a phone-like digit run, so the
 *   store's own redaction masks the project key inside every such stored path;
 * - a line naming a file of another session, under another project's key in the same data
 *   directory, and the spill directory spelled home-relative, as a `file:` link with the key
 *   encoded again, and with JSON-escaped slashes;
 * - two working-memory frame lines at the front of the context, built by the real frame builder;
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
  // Assembled at run time, like the credentials: a digit run the redaction pass reads as a phone number.
  const cwd = path.join(root, `acme-${["415", "555", "0132"].join("-")}`);
  const otherCwd = path.join(root, "other-project");
  await mkdir(dataDir, { recursive: true });
  await mkdir(cwd, { recursive: true });
  await mkdir(otherCwd, { recursive: true });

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

  const other = createSession({ cwd: otherCwd, dataDir, provider: "fixture-provider", model: "fixture-model" });
  const otherSessionFileName = "SYNC-FIXTURE-OTHER-SESSION-MARKER.txt";
  const otherSessionFile = path.join(other.dir, "tool-output", otherSessionFileName);
  await mkdir(path.dirname(otherSessionFile), { recursive: true });
  await writeFile(otherSessionFile, "output of another session\n");
  const tildeFileName = "SYNC-FIXTURE-TILDE-FILE-MARKER.txt";
  const fileUrlFileName = "SYNC-FIXTURE-FILE-URL-MARKER.txt";
  const escapedSlashFileName = "SYNC-FIXTURE-ESCAPED-SLASH-MARKER.txt";
  const ownKey = created.summary.projectKey;
  const otherSpellings = [
    `The earlier run kept its output in ${otherSessionFile} and this one beside it.`,
    `Home-relative: ~/.local/share/keryx/sessions/${ownKey}/${created.summary.id}/tool-output/${tildeFileName}`,
    `As a link: file://${dataDir}/sessions/${encodeURIComponent(ownKey)}/${created.summary.id}/tool-output/${fileUrlFileName}`,
    `In JSON text: ${path.join(dir, "tool-output", escapedSlashFileName).replaceAll("/", "\\/")}`,
  ].join("\n");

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
    { role: "assistant", content: otherSpellings },
    { role: "assistant", content: "The key is rotated and the deploy log shows no errors." },
  ];
  const slateFrame = "SYNC-FIXTURE-SLATE-FRAME-MARKER";
  const slateFrameNonce = "sync-fixture-frame-nonce";
  const frameAt = "2026-01-02T03:04:04.000Z";
  const frames = buildSlateFrame(
    { anchors: { root: cwd, touched: ["deploy.log"] }, course: {}, seeds: [], notes: { plan: { text: `${slateFrame} note`, ts: frameAt } } },
    { nonce: slateFrameNonce, scrub: (text) => text },
  );
  if (frames.length !== 2 || !frames.every((frame) => frame.slateFrame === true)) {
    throw new Error("sync fixture: the frame builder did not return an anchors frame and a memory frame");
  }
  const context: NormalizedMessage[] = [
    ...frames,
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
    slateFrame,
    slateFrameNonce,
    spillPath,
    spillFileName,
    spillFileNameAfterTimestamp: spillFileName.split("-").slice(1).join("-"),
    spillFileNameAfterHash: spillFileName.split("-").slice(2).join("-"),
    spillBody,
    leaseToken: lease.owner.token,
    leaseInstanceId: lease.owner.instanceId,
    projectKey: handle.summary.projectKey,
    otherProjectKey: other.summary.projectKey,
    otherSessionFile,
    otherSessionFileName,
    tildeFileName,
    fileUrlFileName,
    escapedSlashFileName,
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
      await Promise.all([dataDir, cwd, otherCwd].map((builtDir) => rm(builtDir, { recursive: true, force: true })));
    },
  };
}

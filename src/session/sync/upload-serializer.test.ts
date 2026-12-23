import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../../security/entropy-gate";
import { redactSensitiveText } from "../../security/redact";
import { readPendingHistory } from "../preservation";
import { COLLAPSED_HEADER } from "../prune";
import { createSession, persistHistory } from "../store";
import type { NormalizedMessage } from "../../harness/provider/types";
import { duePlanNotes } from "../plan-notes";
import { EMPTY_CONTEXT_DIGEST, EMPTY_PREFIX_DIGEST, canonicalLine, contextDigest, decideArchiveUpload, prefixDigest } from "./canonical";
import { buildSyncFixtureSession, type SyncFixtureSession } from "./fixture.test-support";
import { collectCheckoutGitState } from "./git-state";
import { metaOf } from "./upload-plan";
import {
  PROJECT_KEY_WITHHELD_MARKER,
  SESSION_FILE_WITHHELD_MARKER,
  SessionUploadUnreadableError,
  serializeSessionForUpload,
  type UploadLine,
  WITHHELD_MODEL_FIELD,
} from "./upload-serializer";

const LINE_KEYS = new Set([
  "role", "content", "ts", "kind", "source", "provenance", "injected", "toolCalls", "toolCallId", "isError",
  "collapsed", "trailStep", "packed", "terminalContinuation", "outputWithheld",
]);
const UPLOAD_KEYS = ["archive", "context", "localSessionId", "projectPath", "schemaVersion", "skippedLines", "summary", "withheldLines"];

const HUNTER = "hunter2".repeat(2);
const OPAQUE = ["K9dQnR2zVbT8", "pXeYfWmC1oLa", "HsJtUvBgNq3r", "DcZk0AI"].join("");
/** Inputs on which one redaction pass is not the last word: a second pass changes its output. */
const NON_IDEMPOTENT_INPUTS: ReadonlyArray<readonly [string, string]> = [
  ["a secret glued to a masked number is only seen once the number is a mask", `078-05-1120client_secret: ${HUNTER}`],
  ["a name glued to a masked number is only seen once the number is a mask", "078-05-1120customer: Jane Smithson"],
  ["a sensitive path segment swallows the bracket after a masked link", "/token/![x](https://evil.example.test/p.png)"],
  ["an opaque token glued to a credential URL is only masked on the second pass", `Bearer ${OPAQUE}=https://user:${HUNTER}@host.example.test/path`],
];
const SUMMARY_KEYS = ["archiveMessageCount", "compactCount", "createdAt", "messageCount", "model", "parentSessionId", "provider", "title", "updatedAt"];

/** Every file path and file body under `root`, as one searchable text. */
function everythingUnder(root: string): string {
  const parts: string[] = [];
  for (const relative of readdirSync(root, { recursive: true })) {
    const file = path.join(root, String(relative));
    parts.push(file);
    if (statSync(file).isFile()) {
      parts.push(readFileSync(file, "utf8"));
    }
  }
  return parts.join("\n");
}

describe("serializeSessionForUpload on the fixture session", () => {
  let fixture: SyncFixtureSession;

  beforeAll(async () => {
    setEntropyBackendEnabledForTests(true);
    fixture = await buildSyncFixtureSession({ withGitRepo: true });
  });

  afterAll(async () => {
    await fixture.cleanup();
    resetEntropyGateForTests();
  });

  const allLines = (): UploadLine[] => {
    const upload = serializeSessionForUpload(fixture.sessionDir);
    return [...upload.archive.lines, ...upload.context.lines];
  };

  test("the fixture really holds what it forbids", () => {
    const onDisk = everythingUnder(fixture.root);
    const { toolResultCredential, toolCallCredential } = fixture.markers;

    for (const forbidden of fixture.forbidden) {
      if (forbidden === toolResultCredential || forbidden === toolCallCredential) {
        // The store redacted these two on write; the raw-line credentials are the ones still on disk.
        expect(onDisk).not.toContain(forbidden);
        continue;
      }
      expect(onDisk).toContain(forbidden);
    }
    // The list is the marker map and the session directory: a marker added to the fixture is forbidden without an edit here.
    const markerValues = Object.values(fixture.markers);
    expect(markerValues.length).toBeGreaterThan(0);
    expect(fixture.forbidden).toEqual(expect.arrayContaining([...markerValues, fixture.sessionDir]));
    expect(fixture.forbidden.every((value) => value.length >= 8)).toBe(true);
  });

  test("the fixture's stored spill path has a masked project key, and its context holds working-memory frames", () => {
    const stored = readPendingHistory(fixture.sessionDir)?.files ?? {};
    const archive = stored["archive.jsonl"] ?? "";
    const context = stored["context.jsonl"] ?? "";
    const { projectKey, otherProjectKey, slateFrame, slateFrameNonce } = fixture.markers;

    // The store's own redaction read the digit run in the checkout's name as a phone number, so
    // the path it stored names neither the session directory nor the project key literally.
    expect(projectKey).toMatch(/acme-\d{3}-\d{3}-\d{4}$/);
    expect(archive.includes(`full output saved to ${fixture.sessionDir}`)).toBe(false);
    const maskedPrefix = new RegExp(`full output saved to [^\\s"]*/sessions/[^/\\s"]*acme-\\[REDACTED:[a-z]+\\]/${fixture.sessionId}/tool-output/`);
    expect(maskedPrefix.test(archive)).toBe(true);
    // The other project's key reaches the stored text as it is.
    expect(archive.includes(`/sessions/${otherProjectKey}/`)).toBe(true);

    const frames = context.split("\n").filter((raw) => raw.includes('"slateFrame":true'));
    expect(frames).toHaveLength(2);
    expect(frames.some((raw) => raw.includes(slateFrame) && raw.includes(`<<<MEMORY-DATA ${slateFrameNonce}>>>`))).toBe(true);
  });

  test("AC5: the serialized output, and the metadata made from it and the git state, contain nothing the fixture forbids", async () => {
    const git = await collectCheckoutGitState(fixture.cwd);
    const upload = serializeSessionForUpload(fixture.sessionDir);
    const serialized = JSON.stringify({ upload, meta: metaOf(upload, git, "2026-01-01T00:00:00.000Z") });

    for (const [name, value] of Object.entries(fixture.markers)) {
      expect({ name, leaked: serialized.includes(value) }).toEqual({ name, leaked: false });
    }
    expect(serialized).not.toContain(fixture.sessionDir);
    expect(serialized).not.toContain(path.join(fixture.dataDir, "sessions"));
    expect(serialized).not.toContain("tool-output");
    // No project key in any spelling: every key is an encoded absolute path.
    expect(serialized).not.toContain("%2F");
    expect(serialized).not.toContain("%252F");
    expect(/sessions[\\/]+[^\s"\\/]+[\\/]+[0-9a-f]{8}-/.test(serialized)).toBe(false);
  });

  test("working-memory frame lines are not uploaded, and are counted apart from skipped lines", () => {
    const upload = serializeSessionForUpload(fixture.sessionDir);
    const texts = [...upload.archive.lines, ...upload.context.lines].map((line) => line.content);

    expect(upload.withheldLines).toBe(2);
    expect(upload.skippedLines).toBe(0);
    expect(texts.some((text) => text.includes("MEMORY-DATA") || text.includes("Working memory") || text.startsWith("Anchors:"))).toBe(false);
    expect(upload.context.lines.map((line) => line.role)).toEqual(["user", "assistant", "assistant", "assistant"]);
  });

  test("a path into another session, and the spill directory in other spellings, are withheld as whole tokens", () => {
    const { lines } = serializeSessionForUpload(fixture.sessionDir).archive;
    const m = SESSION_FILE_WITHHELD_MARKER;

    expect(lines[5]?.content).toBe(
      [
        `The earlier run kept its output in ${m} and this one beside it.`,
        `Home-relative: ${m}`,
        `As a link: ${m}`,
        `In JSON text: ${m}`,
      ].join("\n"),
    );
  });

  test("no line carries reasoning, a spill path or a field outside the allowlist", () => {
    const lines = allLines();

    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(Object.keys(line).filter((key) => !LINE_KEYS.has(key))).toEqual([]);
      expect("reasoning" in line).toBe(false);
      expect("spillPath" in line).toBe(false);
      for (const call of line.toolCalls ?? []) {
        expect(Object.keys(call).sort()).toEqual(["arguments", "id", "name"]);
      }
    }
  });

  test("the spilled line is marked as withheld and keeps its text", () => {
    const upload = serializeSessionForUpload(fixture.sessionDir);
    const withheld = upload.archive.lines.filter((line) => line.outputWithheld === true);

    expect(withheld).toHaveLength(1);
    const [spilled] = withheld;
    expect(spilled?.role).toBe("tool");
    expect(spilled?.toolCallId).toBe("call_logs");
    // Boolean checks: a failed `toContain` would print the whole 16 KB preview.
    const text = spilled?.content ?? "";
    const has = (part: string): boolean => text.includes(part);
    expect(text.startsWith("deploy log line\n")).toBe(true);
    expect(has("[output truncated: 5002 lines, 80031 bytes in total;")).toBe(true);
    expect(has(`full output saved to ${SESSION_FILE_WITHHELD_MARKER} — read it with read_file`)).toBe(true);
    expect(has(`{"path": "${SESSION_FILE_WITHHELD_MARKER}", "start_line": <line>}`)).toBe(true);
    expect(has(`{"pattern": "<regex>", "path": "${SESSION_FILE_WITHHELD_MARKER}"}]`)).toBe(true);
    expect(text.split(SESSION_FILE_WITHHELD_MARKER)).toHaveLength(4);
    expect(has(".txt")).toBe(false);
    expect(upload.context.lines.some((line) => line.outputWithheld === true)).toBe(false);
  });

  test("a collapsed record keeps its calls and loses the file it names", () => {
    const upload = serializeSessionForUpload(fixture.sessionDir);
    const collapsed = upload.context.lines.find((line) => line.collapsed === true);

    expect(collapsed?.content).toBe(`${COLLAPSED_HEADER}\nshell_exec(cat deploy.log) → ok, full output: ${SESSION_FILE_WITHHELD_MARKER}`);
  });

  test("AC4: the summary has exactly the allowed fields", () => {
    const upload = serializeSessionForUpload(fixture.sessionDir);
    const onDisk = fixture.handle.summary;

    expect(Object.keys(upload.summary).sort()).toEqual(SUMMARY_KEYS);
    expect(upload.summary).toEqual({
      title: "Rotate the deploy key and show me the deploy log",
      createdAt: onDisk.createdAt,
      updatedAt: onDisk.updatedAt,
      provider: "fixture-provider",
      model: "fixture-model",
      // The store's count of the context, the two working-memory frames included.
      messageCount: 5,
      archiveMessageCount: 7,
      compactCount: 1,
      parentSessionId: "00000000-0000-4000-8000-00000000f1f1",
    });
    expect(onDisk.remote?.name).toBe(fixture.markers.remoteTopic);
    expect(Object.keys(upload).sort()).toEqual(UPLOAD_KEYS);
    expect(upload.schemaVersion).toBe(1);
    expect(upload.localSessionId).toBe(fixture.sessionId);
    expect(upload.projectPath).toBe(fixture.cwd);
    expect(upload.skippedLines).toBe(0);
  });

  test("AC4: the git state is not the serializer's; it reaches the metadata exactly as given, by one way", async () => {
    const git = await collectCheckoutGitState(fixture.cwd);

    expect(git).toMatchObject({ remote: "git.example.test/Fixture-Org/Fixture-Repo", branch: "trunk", dirty: false });
    expect(git?.head).toMatch(/^[0-9a-f]{40}$/);
    if (git === undefined) throw new Error("the fixture checkout has no git state");
    const upload = serializeSessionForUpload(fixture.sessionDir);
    expect("git" in upload).toBe(false);
    expect<unknown>(metaOf(upload, git, "2026-01-01T00:00:00.000Z").git).toEqual(git);
  });

  test("tool calls and tool results are uploaded in full, redacted", () => {
    const { lines } = serializeSessionForUpload(fixture.sessionDir).archive;

    expect(lines.map((line) => line.role)).toEqual(["user", "assistant", "tool", "assistant", "tool", "assistant", "assistant", "assistant"]);
    expect(lines.every((line) => typeof line.ts === "string" && line.kind === "message")).toBe(true);

    const [, firstCall, firstResult, secondCall] = lines;
    expect(firstCall?.content).toBe("Checking the deploy service first.");
    expect(firstCall?.toolCalls).toHaveLength(1);
    expect(firstCall?.toolCalls?.[0]).toMatchObject({ id: "call_env", name: "shell_exec" });
    const args = JSON.parse(firstCall?.toolCalls?.[0]?.arguments ?? "null") as { command: string };
    expect(args.command).toBe('curl -H "X-Api-Key: [REDACTED:secret]" https://deploy.example.test/status');
    expect(firstResult).toMatchObject({ role: "tool", toolCallId: "call_env", content: "DEPLOY_TOKEN=[REDACTED:secret]\nstatus: ok" });
    expect(secondCall?.toolCalls).toEqual([{ id: "call_logs", name: "shell_exec", arguments: '{"command":"cat deploy.log"}' }]);
  });

  test("a line the store never redacted is redacted here, and its unknown fields stay behind", () => {
    const upload = serializeSessionForUpload(fixture.sessionDir);
    const raw = upload.archive.lines.at(-1);

    expect(raw).toEqual({
      role: "assistant",
      content: "legacy line: SERVICE_TOKEN=[REDACTED:secret]",
      ts: "2025-12-31T23:59:59.000Z",
      kind: "message",
      toolCalls: [{ id: "call_raw", name: "shell_exec", arguments: '{"command":"deploy --key [REDACTED:secret]"}' }],
    });
    expect(upload.context.lines.at(-1)).toEqual(raw as UploadLine);
  });

  test("uploaded text is a fixed point of the redaction pass", () => {
    for (const line of allLines()) {
      expect(redactSensitiveText(line.content)).toBe(line.content);
      for (const call of line.toolCalls ?? []) {
        expect(redactSensitiveText(call.arguments)).toBe(call.arguments);
      }
    }
  });

  test("the digests are those of the uploaded lines", () => {
    const upload = serializeSessionForUpload(fixture.sessionDir);

    expect(upload.archive.canonical).toEqual(upload.archive.lines.map(canonicalLine));
    expect(upload.archive.prefixDigest).toBe(prefixDigest(upload.archive.canonical));
    expect(upload.context.digest).toBe(contextDigest(upload.context.lines.map(canonicalLine)));
    expect(upload.context.digest).not.toBe(upload.archive.prefixDigest);
    expect(upload.archive.canonical.every((line) => !line.includes('"ts"'))).toBe(true);
  });

  test("serializing the same directory twice gives a deep-equal result", () => {
    expect(serializeSessionForUpload(fixture.sessionDir)).toEqual(serializeSessionForUpload(fixture.sessionDir));
  });

  test("the history checkpoint supersedes the files beside it, as it does for the store", () => {
    const before = serializeSessionForUpload(fixture.sessionDir);
    const stale = `${JSON.stringify({ role: "user", content: "a stale copy", ts: "2020-01-01T00:00:00.000Z", kind: "message" })}\n`;
    const files = ["archive.jsonl", "context.jsonl"].map((name) => path.join(fixture.sessionDir, name));
    const originals = files.map((file) => readFileSync(file, "utf8"));

    try {
      for (const file of files) writeFileSync(file, stale);
      expect(serializeSessionForUpload(fixture.sessionDir)).toEqual(before);
    } finally {
      files.forEach((file, index) => writeFileSync(file, originals[index] ?? ""));
    }
  });
});

describe("serializeSessionForUpload on a restored session's lines", () => {
  test("a line that carries outputWithheld is uploaded with it, with or without a spill path, and restored is never uploaded", () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-upload-restored-")));
    try {
      const cwd = path.join(root, "checkout");
      mkdirSync(cwd);
      const created = createSession({ cwd, dataDir: path.join(root, "data") });
      const spillPath = path.join(created.dir, "tool-output", "later.txt");
      persistHistory(created, [
        { role: "user", content: "restored question", restored: true },
        { role: "tool", content: "restored preview", toolCallId: "c1", restored: true, outputWithheld: true },
        { role: "tool", content: "pruned again after the restore", toolCallId: "c2", restored: true, outputWithheld: true, spillPath },
        { role: "tool", content: "spilled on this machine", toolCallId: "c3", spillPath },
        { role: "user", content: "typed after the restore" },
      ]);

      const { lines } = serializeSessionForUpload(created.dir).archive;

      expect(lines.map((line) => line.outputWithheld)).toEqual([undefined, true, true, true, undefined]);
      expect(lines.map((line) => Object.keys(line).includes("outputWithheld"))).toEqual([false, true, true, true, false]);
      for (const line of lines) {
        expect(Object.keys(line).filter((key) => !LINE_KEYS.has(key))).toEqual([]);
        expect(Object.keys(line)).not.toContain("restored");
        expect(Object.keys(line)).not.toContain("spillPath");
      }
      // The flag is part of the uploaded form, so it is part of the digest: without it the line would hash as another one.
      const [, withheld] = lines;
      const { outputWithheld: _flag, ...unflagged } = withheld ?? { role: "tool" as const, content: "" };
      expect(canonicalLine(withheld ?? {})).not.toBe(canonicalLine(unflagged));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("serializeSessionForUpload across store rewrites", () => {
  let fixture: SyncFixtureSession;

  beforeAll(async () => {
    setEntropyBackendEnabledForTests(true);
    fixture = await buildSyncFixtureSession();
  });

  afterAll(async () => {
    setSystemTime();
    await fixture.cleanup();
    resetEntropyGateForTests();
  });

  test("a rewrite that only restamps ts keeps the canonical lines and both digests", () => {
    setSystemTime(new Date("2026-03-01T10:00:00.000Z"));
    persistHistory(fixture.handle, fixture.context, { archive: fixture.archive });
    const first = serializeSessionForUpload(fixture.sessionDir);

    setSystemTime(new Date("2026-03-02T11:30:00.000Z"));
    persistHistory(fixture.handle, fixture.context, { archive: fixture.archive });
    const second = serializeSessionForUpload(fixture.sessionDir);

    expect(first.archive.lines.every((line) => line.ts === "2026-03-01T10:00:00.000Z")).toBe(true);
    expect(second.archive.lines.every((line) => line.ts === "2026-03-02T11:30:00.000Z")).toBe(true);
    expect(second.archive.lines).not.toEqual(first.archive.lines);
    expect(second.archive.canonical).toEqual(first.archive.canonical);
    expect(second.archive.prefixDigest).toBe(first.archive.prefixDigest);
    expect(second.context.digest).toBe(first.context.digest);

    const acknowledged = { seq: first.archive.canonical.length, prefixDigest: first.archive.prefixDigest };
    expect(decideArchiveUpload(second.archive.canonical, acknowledged)).toEqual({ mode: "none" });

    const longer = [...fixture.archive, { role: "user" as const, content: "And the staging key?" }];
    persistHistory(fixture.handle, fixture.context, { archive: longer });
    expect(decideArchiveUpload(serializeSessionForUpload(fixture.sessionDir).archive.canonical, acknowledged)).toEqual({ mode: "append", fromSeq: 7 });

    persistHistory(fixture.handle, fixture.context, { archive: fixture.archive.slice(0, 4) });
    expect(decideArchiveUpload(serializeSessionForUpload(fixture.sessionDir).archive.canonical, acknowledged)).toEqual({ mode: "replace" });
  });
});

describe("serializeSessionForUpload on hand-written session directories", () => {
  const roots: string[] = [];

  beforeAll(() => setEntropyBackendEnabledForTests(true));
  afterAll(() => resetEntropyGateForTests());
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  const line = (fields: Record<string, unknown>): string => JSON.stringify({ ts: "2026-01-01T00:00:00.000Z", kind: "message", ...fields });

  /** A session directory with plain files and no history checkpoint; `null` leaves a file out. */
  function plainSession(files: { summary?: unknown; context?: string | null; archive?: string | null }): string {
    const created = mkdtempSync(path.join(tmpdir(), "keryx-sync-plain-"));
    roots.push(created);
    const dir = path.join(realpathSync(created), "sessions", "project", "11111111-2222-4333-8444-555555555555");
    mkdirSync(dir, { recursive: true });
    const summary = files.summary === undefined ? { id: "11111111-2222-4333-8444-555555555555", projectPath: "/work/project", projectKey: "%2Fwork%2Fproject" } : files.summary;
    if (summary !== null) writeFileSync(path.join(dir, "summary.json"), typeof summary === "string" ? summary : JSON.stringify(summary));
    if (files.context !== null) writeFileSync(path.join(dir, "context.jsonl"), files.context ?? "");
    if (files.archive !== null) writeFileSync(path.join(dir, "archive.jsonl"), files.archive ?? "");
    return dir;
  }

  test("a session with no history yet serializes to no lines and the empty digest", () => {
    const upload = serializeSessionForUpload(plainSession({}));

    expect(upload.archive).toEqual({ lines: [], canonical: [], prefixDigest: EMPTY_PREFIX_DIGEST });
    expect(upload.context).toEqual({ lines: [], digest: EMPTY_CONTEXT_DIGEST });
    expect(upload.summary).toEqual({ title: "Untitled", messageCount: 0, archiveMessageCount: 0, compactCount: 0 });
    expect(upload.skippedLines).toBe(0);
    expect(upload.withheldLines).toBe(0);
    expect(Object.keys(upload).sort()).toEqual(UPLOAD_KEYS);
  });

  test("without a checkpoint the files beside the summary are what is read", () => {
    const dir = plainSession({ archive: `${line({ role: "user", content: "one" })}\n${line({ role: "assistant", content: "two" })}\n`, context: `${line({ role: "assistant", content: "two" })}\n` });
    const upload = serializeSessionForUpload(dir);

    expect(upload.archive.lines.map((entry) => entry.content)).toEqual(["one", "two"]);
    expect(upload.context.lines.map((entry) => entry.content)).toEqual(["two"]);
  });

  test("a session from before the context/archive split is read from transcript.jsonl", () => {
    const dir = plainSession({ context: null, archive: null });
    writeFileSync(path.join(dir, "transcript.jsonl"), `${line({ role: "user", content: "legacy" })}\n`);

    const upload = serializeSessionForUpload(dir);

    expect(upload.context.lines.map((entry) => entry.content)).toEqual(["legacy"]);
    // With no archive file the store reads the context as the archive; so does the upload.
    expect(upload.archive.lines.map((entry) => entry.content)).toEqual(["legacy"]);
  });

  test("an archive that is absent or yields no line is the context, as it is for the store", () => {
    const context = `${line({ role: "user", content: "one" })}\n${line({ role: "assistant", content: "two" })}\n`;
    const variants: ReadonlyArray<readonly [string, string | null, number]> = [
      ["absent", null, 0],
      ["empty", "", 0],
      ["blank lines only", "\n  \n", 0],
      ["corrupt lines only", "{not json\n[1]\n", 2],
    ];

    for (const [name, archive, skipped] of variants) {
      const upload = serializeSessionForUpload(plainSession({ context, archive }));

      expect({ name, archive: upload.archive.lines }).toEqual({ name, archive: upload.context.lines });
      expect(upload.archive.lines.map((entry) => entry.content)).toEqual(["one", "two"]);
      expect(upload.archive.canonical).toEqual(upload.context.lines.map(canonicalLine));
      expect(upload.archive.prefixDigest).toBe(prefixDigest(upload.archive.canonical));
      expect(upload.context.digest).toBe(contextDigest(upload.archive.canonical));
      // The context's lines are read once: nothing of it is counted twice.
      expect({ name, skipped: upload.skippedLines }).toEqual({ name, skipped });
    }
  });

  test("a working-memory frame line is withheld from either file, whatever else it carries", () => {
    const frame = line({ role: "user", content: "Anchors:\n  root: /work/project", provenance: "project", injected: true, slateFrame: true });
    const kept = line({ role: "user", content: "kept" });
    const notAFrame = line({ role: "assistant", content: "not a frame", slateFrame: "true" });
    const upload = serializeSessionForUpload(
      plainSession({ archive: `${frame}\n${kept}\n${notAFrame}\n`, context: `${frame}\n${JSON.stringify({ slateFrame: true })}\n${kept}\n` }),
    );

    expect(upload.archive.lines.map((entry) => entry.content)).toEqual(["kept", "not a frame"]);
    expect(upload.context.lines.map((entry) => entry.content)).toEqual(["kept"]);
    expect(upload.withheldLines).toBe(3);
    expect(upload.skippedLines).toBe(0);
    expect(JSON.stringify(upload)).not.toContain("Anchors");
    expect(JSON.stringify(upload)).not.toContain("slateFrame");
  });

  test("a plan note and its reminder, as the store writes them, are withheld from both files and counted", () => {
    const root = mkdtempSync(path.join(tmpdir(), "keryx-sync-plan-"));
    roots.push(root);
    const history: NormalizedMessage[] = [{ role: "user", content: "kept question" }];
    history.push(...duePlanNotes(history, "Current execution plan (revision 1):\n- secret-step [pending]: A", "plan-reminder-text", "2026-01-01T00:00:00.000Z"));
    history.push({ role: "assistant", content: "kept answer" });
    const handle = createSession({ cwd: realpathSync(root), dataDir: path.join(realpathSync(root), "data"), provider: "p", model: "m" });
    persistHistory(handle, history);

    const upload = serializeSessionForUpload(handle.dir);

    expect(upload.archive.lines.map((entry) => entry.content)).toEqual(["kept question", "kept answer"]);
    expect(upload.context.lines.map((entry) => entry.content)).toEqual(["kept question", "kept answer"]);
    expect(upload.withheldLines).toBe(4);
    expect(upload.skippedLines).toBe(0);
    for (const text of ["Current execution plan", "secret-step", "plan-reminder-text", "planNote"]) {
      expect(JSON.stringify(upload)).not.toContain(text);
    }
  });

  test("a corrupt line is skipped and counted, in either file", () => {
    const good = line({ role: "user", content: "kept" });
    const dir = plainSession({
      archive: [good, "{not json", "[1,2]", line({ role: "narrator", content: "x" }), line({ role: "user", content: 7 }), "", "   ", good].join("\n"),
      context: `${good}\n"just a string"\n`,
    });

    const upload = serializeSessionForUpload(dir);

    expect(upload.archive.lines.map((entry) => entry.content)).toEqual(["kept", "kept"]);
    expect(upload.context.lines).toHaveLength(1);
    expect(upload.skippedLines).toBe(5);
  });

  test("every allowlisted field is carried, and malformed values of them are not", () => {
    const full = {
      role: "user", content: "hi", source: "telegram", provenance: "harness", injected: true, toolCallId: "c9", isError: true,
      collapsed: true, trailStep: 4, packed: true, terminalContinuation: true,
      toolCalls: [{ id: "c1", name: "read_file", arguments: '{"path":"a.ts"}' }, { id: "", name: "x", arguments: "{}" }, { id: "c2", name: "list_dir", arguments: 5 }, "junk"],
    };
    const odd = {
      role: "assistant", content: "odd", ts: 5, kind: "other", source: "carrier-pigeon", provenance: "stranger", injected: "yes", toolCallId: "",
      isError: 1, collapsed: "true", trailStep: 0, packed: 1, slateFrame: null, terminalContinuation: "x", toolCalls: [{ name: "no-id" }], spillPath: "",
    };
    const upload = serializeSessionForUpload(plainSession({ archive: `${line(full)}\n${JSON.stringify(odd)}\n` }));

    expect(upload.archive.lines).toEqual([
      {
        role: "user", content: "hi", ts: "2026-01-01T00:00:00.000Z", kind: "message", source: "telegram", provenance: "harness", injected: true,
        toolCalls: [{ id: "c1", name: "read_file", arguments: '{"path":"a.ts"}' }, { id: "c2", name: "list_dir", arguments: "" }],
        toolCallId: "c9", isError: true, collapsed: true, trailStep: 4, packed: true, terminalContinuation: true,
      },
      { role: "assistant", content: "odd" },
    ]);
  });

  test("session-directory paths are withheld wherever text names them, and the project key after them", () => {
    const dir = plainSession({ archive: null });
    const inside = path.join(dir, "tool-output", "1733500000000-0a1b2c3d-call_1.txt");
    const content = [
      `saved to ${inside} — read it`,
      `quoted "${inside}" and '${inside}' and \`${inside}\``,
      `[Old tool result cleared — full text: ${inside}]`,
      `(${inside}) {${inside}} <${inside}>`,
      `the directory ${dir} itself`,
      // What the store leaves on disk: its redaction masks the start of the file name.
      `stored as ${path.join(dir, "tool-output", "[REDACTED:phone]0a1b2c3d-call_2.txt")} and [${path.join(dir, "tool-output", "[REDACTED:cc]-call_3.txt")}]`,
      "key %2Fwork%2Fproject in a listing",
      "the project /work/project stays",
    ].join("\n");
    const nestedJson = JSON.stringify({ path: inside, note: JSON.stringify({ inner: inside }) });
    writeFileSync(path.join(dir, "archive.jsonl"), `${line({ role: "assistant", content, toolCalls: [{ id: "c1", name: "read_file", arguments: nestedJson }] })}\n`);

    const upload = serializeSessionForUpload(dir);
    const [entry] = upload.archive.lines;
    const m = SESSION_FILE_WITHHELD_MARKER;

    expect(entry?.content).toBe(
      [
        `saved to ${m} — read it`,
        `quoted "${m}" and '${m}' and \`${m}\``,
        `[Old tool result cleared — full text: ${m}]`,
        `(${m}) {${m}} <${m}>`,
        `the directory ${m} itself`,
        `stored as ${m} and [${m}]`,
        `key ${PROJECT_KEY_WITHHELD_MARKER} in a listing`,
        "the project /work/project stays",
      ].join("\n"),
    );
    expect(JSON.parse(entry?.toolCalls?.[0]?.arguments ?? "null")).toEqual({ path: m, note: JSON.stringify({ inner: m }) });
    expect(JSON.stringify(upload)).not.toContain(dir);
    expect(JSON.stringify(upload)).not.toContain("0a1b2c3d");
    expect(JSON.stringify(upload)).not.toContain(".txt");
  });

  test("a path into the sessions tree is withheld whatever session or project it names and however its key is spelled", () => {
    const dir = plainSession({ archive: null });
    const sessions = path.dirname(path.dirname(dir));
    const id = path.basename(dir);
    const otherId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const m = SESSION_FILE_WITHHELD_MARKER;
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ["this session's key masked by the store", `saved to ${sessions}/%2Fwork%2Facme-[REDACTED:phone]/${id}/tool-output/[REDACTED:phone]a1b2-call.txt — read it`, `saved to ${m} — read it`],
      ["another session of another project in this data directory", `forked from ${sessions}/%2Fwork%2Fother/${otherId}/tool-output/out-1.txt.`, `forked from ${m}`],
      ["a key holding a quote and brackets", `see '${sessions}/%2Fwork%2Fit's%20(old)/${otherId}/tool-output/out-2.txt'`, `see '${m}'`],
      ["another project's directory alone", `ls ${sessions}/%2Fwork%2Fother`, `ls ${m}`],
      ["the sessions root alone", `under (${sessions})`, `under (${m})`],
      ["a home-relative spelling", `cat ~/.local/share/keryx/sessions/%2Fwork%2Fother/${otherId}/tool-output/out-3.txt now`, `cat ${m} now`],
      ["a relative spelling in brackets", `[data/sessions/%2Fwork%2Fother/${otherId}/context.jsonl]`, `[${m}]`],
      ["a file link with the key encoded again", `open file:///elsewhere/keryx/sessions/%252Fwork%252Fother/${otherId}/tool-output/out-4.txt`, `open ${m}`],
      ["slashes escaped as in JSON text", `at ~\\/data\\/sessions\\/%2Fwork%2Fother\\/${otherId}\\/tool-output\\/out-5.txt.`, `at ${m}`],
      ["a Windows spelling", `at C:\\data\\sessions\\C%3A%5Cwork\\${otherId}\\tool-output\\out-6.txt`, `at ${m}`],
      ["a masked session identifier", `at /elsewhere/sessions/%2Fwork%2Fother/aaaaaaaa-[REDACTED:phone]-eeeeeeeeeeee/tool-output/out-7.txt`, `at ${m}`],
      ["a masked directory above the sessions tree", `at /home/[REDACTED:name]/data/sessions/%2Fwork%2Fother/${otherId}/out-8.txt`, `at ${m}`],
      ["a session directory with nothing after it", `in "/elsewhere/sessions/%2Fwork%2Fother/${otherId}"`, `in "${m}"`],
      ["a source path that only looks alike", "edit src/sessions/store/add/index.ts and docs/sessions/overview/notes.md", "edit src/sessions/store/add/index.ts and docs/sessions/overview/notes.md"],
    ];
    const args = JSON.stringify({ path: `/elsewhere/sessions/%2Fwork%2Fother/${otherId}/tool-output/out-9.txt`, note: JSON.stringify({ inner: `~/sessions/k/${otherId}/out-10.txt` }) });
    writeFileSync(
      path.join(dir, "archive.jsonl"),
      `${cases.map(([, content]) => line({ role: "assistant", content })).join("\n")}\n${line({ role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: args }] })}\n`,
    );

    const upload = serializeSessionForUpload(dir);

    cases.forEach(([name, , expected], index) => {
      expect({ name, content: upload.archive.lines[index]?.content }).toEqual({ name, content: expected });
    });
    expect(JSON.parse(upload.archive.lines.at(-1)?.toolCalls?.[0]?.arguments ?? "null")).toEqual({ path: m, note: JSON.stringify({ inner: m }) });
    const serialized = JSON.stringify(upload);
    for (const absent of ["%2F", "%252F", "%5C", otherId, "tool-output", "out-"]) {
      expect({ absent, leaked: serialized.includes(absent) }).toEqual({ absent, leaked: false });
    }
  });

  // A known limit, pinned so that a change of it is seen, not a property to keep: a path token ends at
  // whitespace, so the part of a file name after a space is uploaded. The wanted output is the `todo` below.
  const SPACED_FILE_NAME = "at /elsewhere/sessions/%2Fwork%2Fother/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee/tool-output/my notes";

  test("KNOWN LIMIT: of a session file name that holds a space, the part after the space is not withheld", () => {
    const dir = plainSession({ archive: `${line({ role: "assistant", content: SPACED_FILE_NAME })}\n` });

    expect(serializeSessionForUpload(dir).archive.lines[0]?.content).toBe(`at ${SESSION_FILE_WITHHELD_MARKER} notes`);
  });

  test.todo("a session file name that holds a space is withheld whole", () => {
    const dir = plainSession({ archive: `${line({ role: "assistant", content: SPACED_FILE_NAME })}\n` });

    expect(serializeSessionForUpload(dir).archive.lines[0]?.content).toBe(`at ${SESSION_FILE_WITHHELD_MARKER}`);
  });

  test("the project key is withheld in its masked and its re-encoded spelling too", () => {
    const digits = ["415", "555", "0132"].join("-");
    const key = `%2Fwork%2Facme-${digits}`;
    const content = [`listing: ${key}`, "stored: %2Fwork%2Facme-[REDACTED:phone]", `link: ${encodeURIComponent(key)}`].join("\n");
    const dir = plainSession({ summary: { id: "sid", projectPath: `/work/acme-${digits}`, projectKey: key }, archive: `${line({ role: "tool", content })}\n` });

    const k = PROJECT_KEY_WITHHELD_MARKER;
    expect(redactSensitiveText(key)).toBe("%2Fwork%2Facme-[REDACTED:phone]");
    expect(serializeSessionForUpload(dir).archive.lines[0]?.content).toBe(`listing: ${k}\nstored: ${k}\nlink: ${k}`);
  });

  test("a 200 KB line built to make the path matchers backtrack is scrubbed within a fixed multiple of the time plain prose of that length takes", () => {
    const size = 200 * 1024;
    /**
     * How many times the time of plain prose a hostile line may take. The slowest of these lines takes about ten
     * times the prose (the path matchers and the detectors do more work on it, still once per character); a matcher
     * that backtracks over the line once per character takes thousands of times.
     */
    const MAX_MULTIPLE = 50;
    const fill = (unit: string): string => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
    const dir = plainSession({ archive: null });
    const sessions = path.dirname(path.dirname(dir));
    const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const adversarial = [
      `sessions/${fill("a")}`,
      fill("sessions/"),
      fill(`sessions/k/${id}/)`),
      fill(`sessions/k/${id.slice(0, 30)}/`),
      fill("sessions/[REDACTED:phone]"),
      fill("]"),
      `${fill("[REDACTED:phone]")}/sessions/k/${id}/f`,
      fill("\\/"),
      `${sessions}/${fill("'")}`,
      fill(`${sessions}/k'`),
      `sessions/k/${fill("a-")}`,
    ];
    /** The whole serialization of one line, its redaction passes included: the fastest of `runs`, in milliseconds. */
    const timeOf = (content: string, runs: number): number => {
      writeFileSync(path.join(dir, "archive.jsonl"), `${line({ role: "tool", content })}\n`);
      let fastest = Number.POSITIVE_INFINITY;
      for (let run = 0; run < runs; run += 1) {
        const started = performance.now();
        const upload = serializeSessionForUpload(dir);
        fastest = Math.min(fastest, performance.now() - started);
        expect(upload.archive.lines).toHaveLength(1);
      }
      return fastest;
    };
    // No budget in milliseconds: the bound is measured in this run, on this machine, under this load.
    const prose = timeOf(fill("an ordinary line of plain words. "), 3);

    for (const content of adversarial) {
      const elapsed = timeOf(content, 2);

      // The times are in the compared object so that a failure shows them.
      expect({ line: content.slice(0, 40), elapsed, prose, withinBound: elapsed <= MAX_MULTIPLE * prose }).toMatchObject({ withinBound: true });
    }
  });

  test("a path spelled through the real directory is withheld when the session directory was given through a link", () => {
    // A link made here, so the test does not depend on the temp directory being one. The session directory's name
    // is not a session identifier: the real path is then found by its literal start only, not by its shape.
    const realData = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-sync-real-")));
    const linkedData = `${realData}-link`;
    roots.push(realData, linkedData);
    symlinkSync(realData, linkedData, "dir");
    const realDir = path.join(realData, "sessions", "project", "not-a-session-identifier");
    const dir = path.join(linkedData, "sessions", "project", "not-a-session-identifier");
    mkdirSync(realDir, { recursive: true });
    expect(realpathSync(dir)).toBe(realDir);
    expect(dir).not.toBe(realDir);
    writeFileSync(path.join(dir, "summary.json"), JSON.stringify({ id: "sid", projectPath: "/work/project", projectKey: "%2Fwork%2Fproject" }));
    const real = path.join(realDir, "tool-output", "out.txt");
    writeFileSync(path.join(dir, "archive.jsonl"), `${line({ role: "tool", content: `see ${real} and ${path.join(dir, "tool-output", "out.txt")}` })}\n`);

    expect(serializeSessionForUpload(dir).archive.lines[0]?.content).toBe(`see ${SESSION_FILE_WITHHELD_MARKER} and ${SESSION_FILE_WITHHELD_MARKER}`);
  });

  test("a project key too short to be a real key is not scrubbed out of the text", () => {
    const dir = plainSession({ summary: { id: "s", projectPath: "/work/project", projectKey: "a" }, archive: `${line({ role: "user", content: "a banana" })}\n` });

    expect(serializeSessionForUpload(dir).archive.lines[0]?.content).toBe("a banana");
  });

  test("the title is scrubbed like the lines; run mode, course status, project key and remote record are not uploaded", () => {
    const dir = plainSession({ summary: null });
    const credential = `gh${"p_"}${"Uv3".repeat(12)}`;
    writeFileSync(
      path.join(dir, "summary.json"),
      JSON.stringify({
        schemaVersion: 1, id: "sid", projectKey: "%2Fwork%2Fproject", projectPath: "/work/project",
        title: `deploy with token=${credential} from ${path.join(dir, "tool-output", "x.txt")}`,
        createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z", messageCount: 2, archiveMessageCount: 9, compactCount: 3,
        provider: "p", model: "m", parentSessionId: "parent", runMode: "unattended", courseStatus: "active",
        remote: { name: "topic-name", intervals: [{ on: "2026-01-01T00:00:00.000Z" }] }, futureSummaryField: "future-summary-value",
      }),
    );

    const upload = serializeSessionForUpload(dir);

    expect(upload.summary).toEqual({
      title: `deploy with token=[REDACTED:secret] from ${SESSION_FILE_WITHHELD_MARKER}`,
      createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-02T00:00:00.000Z", provider: "p", model: "m",
      messageCount: 2, archiveMessageCount: 9, compactCount: 3, parentSessionId: "parent",
    });
    const serialized = JSON.stringify(upload);
    for (const absent of ["unattended", "active", "topic-name", "future-summary-value", "%2Fwork%2Fproject", credential]) {
      expect(serialized).not.toContain(absent);
    }
  });

  describe("restoredFrom (AC6)", () => {
    const stored = {
      hubUrl: "https://hub.example.test", hubSessionId: "hub-session-origin", generation: 2, seq: 14,
      originMachineLabel: "origin-laptop-label", originProjectPath: "/work/origin-checkout-path",
      git: { remote: "git.example.test/origin-org/origin-repo", branch: "origin-branch", head: "e".repeat(40), dirty: false },
      restoredAt: "2026-12-08T12:00:00.000Z", withheldOutputs: 3,
      repositoryMismatch: { recorded: "git.example.test/recorded-org/recorded-repo", current: "git.example.test/current-org/current-repo", confirmedAt: "2026-12-08T12:00:01.000Z" },
      notePending: true,
    };
    const withRestoredFrom = (value: unknown) => {
      const dir = plainSession({ summary: null });
      writeFileSync(
        path.join(dir, "summary.json"),
        JSON.stringify({ schemaVersion: 1, id: "sid", projectKey: "%2Fwork%2Fproject", projectPath: "/work/project", title: "t", messageCount: 0, restoredFrom: value }),
      );
      return serializeSessionForUpload(dir);
    };

    test("only the Hub session, the generation and the seq are uploaded; nothing else of the origin record", () => {
      const upload = withRestoredFrom(stored);

      expect(upload.summary.restoredFrom).toEqual({ hubSessionId: "hub-session-origin", generation: 2, seq: 14 });
      const serialized = JSON.stringify(upload);
      for (const absent of [stored.hubUrl, stored.originMachineLabel, stored.originProjectPath, stored.git.remote, stored.git.branch, stored.git.head, stored.restoredAt, "withheldOutputs", "repositoryMismatch", "recorded-org", "notePending"]) {
        expect({ absent, found: serialized.includes(absent) }).toEqual({ absent, found: false });
      }
    });

    test("a session without it has no restoredFrom key; a malformed record is left out", () => {
      expect("restoredFrom" in withRestoredFrom(undefined).summary).toBe(false);
      for (const bad of [null, "text", [], {}, { ...stored, hubSessionId: "" }, { ...stored, hubSessionId: 7 }, { ...stored, generation: -1 }, { ...stored, seq: 1.5 }, { ...stored, seq: "3" }]) {
        expect({ bad, sent: "restoredFrom" in withRestoredFrom(bad).summary }).toEqual({ bad, sent: false });
      }
    });
  });

  test("a text the redaction pass needs two rounds for is uploaded fully redacted", () => {
    const value = "hunter2".repeat(2);
    const dir = plainSession({ archive: `${line({ role: "tool", content: `078-05-1120client_secret: ${value}` })}\n` });

    const [entry] = serializeSessionForUpload(dir).archive.lines;

    expect(entry?.content).not.toContain(value);
    expect(redactSensitiveText(entry?.content ?? "")).toBe(entry?.content ?? "");
  });

  for (const [name, text] of NON_IDEMPOTENT_INPUTS) {
    test(`uploaded text is a fixed point of redaction although one pass is not: ${name}`, () => {
      const dir = plainSession({ archive: `${line({ role: "tool", content: text, toolCalls: [{ id: "c1", name: "shell_exec", arguments: JSON.stringify({ command: text }) }] })}\n` });

      // The premise in the name: one pass is not the last word on this input. When a change of the detectors
      // makes this fail, the input no longer needs the serializer's repeated passes: replace it with one that
      // does (and turn its `counterexample` todo below into a test), or retire it on purpose.
      const once = redactSensitiveText(text);
      expect(redactSensitiveText(once)).not.toBe(once);

      const [entry] = serializeSessionForUpload(dir).archive.lines;
      const uploaded = [entry?.content ?? "", entry?.toolCalls?.[0]?.arguments ?? ""];

      expect(uploaded.every((value) => value.length > 0)).toBe(true);
      for (const value of uploaded) {
        expect(redactSensitiveText(value)).toBe(value);
      }
    });
  }

  test("the nonce of a control-nudge marker is replaced with the placeholder, wherever the marker stands", () => {
    const nonce = ["Zq3", "x_T", "-9k", "LmP"].join("");
    const marker = `[keryx shell — control nudge · ${nonce}]`;
    const scrubbedMarker = "[keryx shell — control nudge · [nonce]]";
    const nudge = line({ role: "user", content: `${marker} Continue with the next step.`, provenance: "harness" });
    const quoted = line({ role: "assistant", content: `it said ${marker} twice: ${marker}`, toolCalls: [{ id: "c1", name: "note", arguments: JSON.stringify({ text: marker }) }] });
    const already = line({ role: "user", content: `${scrubbedMarker} Already scrubbed.` });
    // Not the marker: another label, and a value that is not a nonce's twelve characters.
    const lookalikes = line({ role: "user", content: `[keryx shell — status · ${nonce}] and [keryx shell — control nudge · short]` });
    const dir = plainSession({ archive: [nudge, quoted, already, lookalikes].join("\n"), summary: { id: "sid", projectPath: "/work/project", projectKey: "%2Fwork%2Fproject", title: `${marker} as a title` } });

    const upload = serializeSessionForUpload(dir);

    expect(upload.archive.lines.map((entry) => entry.content)).toEqual([
      `${scrubbedMarker} Continue with the next step.`,
      `it said ${scrubbedMarker} twice: ${scrubbedMarker}`,
      `${scrubbedMarker} Already scrubbed.`,
      `[keryx shell — status · ${nonce}] and [keryx shell — control nudge · short]`,
    ]);
    expect(JSON.parse(upload.archive.lines[1]?.toolCalls?.[0]?.arguments ?? "null")).toEqual({ text: scrubbedMarker });
    expect(upload.summary.title).toBe(`${scrubbedMarker} as a title`);
    expect(JSON.stringify(upload).includes(marker)).toBe(false);
    // The uploaded form is what is hashed, and scrubbing it again changes nothing.
    expect(upload.archive.canonical[0]).toBe(canonicalLine({ role: "user", content: `${scrubbedMarker} Continue with the next step.`, kind: "message", provenance: "harness" }));
    expect(redactSensitiveText(upload.archive.lines[0]?.content ?? "")).toBe(upload.archive.lines[0]?.content ?? "");
  });

  test("identifiers are uploaded as written only when they are opaque identifiers; any other value is scrubbed like text", () => {
    const dir = plainSession({ archive: null });
    const inside = path.join(dir, "tool-output", "out.txt");
    const credential = `gh${"p_"}${"Uv3".repeat(12)}`;
    const wellFormed = ["call_env", "toolu_01XFDUDYJgAACzvnptvVoYEL", "9b2f7c1e-3d4a-4f6b-8a1c-2e5d7f9a0b3c", "functions.read_file:12"];
    const call = line({
      role: "assistant", content: "",
      toolCalls: [
        ...wellFormed.map((id) => ({ id, name: "mcp__server__read.file", arguments: "{}" })),
        { id: inside, name: `run token=${credential}`, arguments: "{}" },
        { id: "key %2Fwork%2Fproject", name: "shell_exec", arguments: "{}" },
        // A credential has the letters of an identifier: its shape does not let it through.
        { id: credential, name: credential, arguments: "{}" },
      ],
    });
    const results = [...wellFormed, inside, "key %2Fwork%2Fproject", credential].map((toolCallId) => line({ role: "tool", content: "ok", toolCallId }));
    writeFileSync(path.join(dir, "archive.jsonl"), `${[call, ...results].join("\n")}\n`);

    const upload = serializeSessionForUpload(dir);
    const [calls, ...answers] = upload.archive.lines;
    const ids = (calls?.toolCalls ?? []).map((entry) => entry.id);

    expect(ids).toEqual([...wellFormed, SESSION_FILE_WITHHELD_MARKER, `key ${PROJECT_KEY_WITHHELD_MARKER}`, "[REDACTED:secret]"]);
    expect((calls?.toolCalls ?? []).map((entry) => entry.name)).toEqual([
      ...wellFormed.map(() => "mcp__server__read.file"), "run token=[REDACTED:secret]", "shell_exec", "[REDACTED:secret]",
    ]);
    // A result still names its call: the same value is scrubbed the same way on both lines.
    expect(answers.map((entry) => entry.toolCallId)).toEqual(ids);
    const serialized = JSON.stringify(upload);
    for (const absent of [dir, credential, "%2Fwork%2Fproject"]) {
      expect({ absent, leaked: serialized.includes(absent) }).toEqual({ absent, leaked: false });
    }
  });

  test("a time that is not an ISO time is left out; a provider, model or parent session that is not a name is not uploaded as written", () => {
    const dir = plainSession({ summary: null });
    const inside = path.join(dir, "tool-output", "out.txt");
    const credential = `gh${"p_"}${"Uv3".repeat(12)}`;
    writeFileSync(
      path.join(dir, "summary.json"),
      JSON.stringify({
        id: "sid", projectKey: "%2Fwork%2Fproject", projectPath: "/work/project", title: "t", messageCount: 1,
        createdAt: `written at ${inside}`, updatedAt: "2026-01-02T00:00:00+02:00",
        provider: `p token=${credential}`, model: `m at ${inside}`, parentSessionId: "key %2Fwork%2Fproject",
      }),
    );
    writeFileSync(
      path.join(dir, "archive.jsonl"),
      [
        JSON.stringify({ role: "user", content: "a time", ts: "2026-01-01T00:00:00.123Z" }),
        JSON.stringify({ role: "user", content: "not a time", ts: `token=${credential}` }),
        JSON.stringify({ role: "user", content: "a date only", ts: "2026-01-01" }),
      ].join("\n"),
    );

    const upload = serializeSessionForUpload(dir);

    expect(upload.archive.lines).toEqual([
      { role: "user", content: "a time", ts: "2026-01-01T00:00:00.123Z" },
      { role: "user", content: "not a time" },
      { role: "user", content: "a date only" },
    ]);
    expect(upload.summary).toEqual({
      title: "t", updatedAt: "2026-01-02T00:00:00+02:00", provider: WITHHELD_MODEL_FIELD, model: WITHHELD_MODEL_FIELD,
      messageCount: 1, archiveMessageCount: 1, compactCount: 0,
    });
    const serialized = JSON.stringify(upload);
    for (const absent of [dir, credential, "%2Fwork%2Fproject"]) {
      expect({ absent, leaked: serialized.includes(absent) }).toEqual({ absent, leaked: false });
    }
  });

  /** The summary and the metadata the Hub lists a session by, as one record: the metadata's fields win. */
  function summaryOf(fields: Record<string, unknown>): Record<string, unknown> {
    const dir = plainSession({ summary: null });
    writeFileSync(
      path.join(dir, "summary.json"),
      JSON.stringify({ id: "sid", projectKey: "%2Fwork%2Fproject", projectPath: "/work/project", title: "t", messageCount: 1, ...fields }),
    );
    const upload = serializeSessionForUpload(dir);
    return { ...upload.summary, ...metaOf(upload, undefined, "2026-01-01T00:00:00.000Z") };
  }

  test("a model and a provider are names, not text: a dated model id, a prefixed one and a parent session reach the Hub as written", () => {
    // The date in a model id is a digit run the detector for phone numbers takes; a session id holds digit runs too.
    const models = [
      "claude-opus-4-20250514", "claude-sonnet-4-20250514", "claude-haiku-4-5-20251001", "claude-opus-4-1-20250805",
      "claude-sonnet-4-5-20250929", "vendor/model@2025-05-14", "registry.example.test/org/model:q4_k_m", "local_model.v2",
    ];
    const parent = "12345678-1234-4123-8123-123456789012";
    for (const model of models) {
      // The premise: read as text, the dated ids do not survive.
      const summary = summaryOf({ provider: "vendor-2025.05", model, parentSessionId: parent });
      expect({ model, uploaded: summary.model, provider: summary.provider, parent: summary.parentSessionId }).toEqual({
        model, uploaded: model, provider: "vendor-2025.05", parent,
      });
    }
    expect(redactSensitiveText("claude-opus-4-20250514")).not.toBe("claude-opus-4-20250514");
  });

  test("a model or provider field that holds a path, a credential or a sentence is replaced whole; such a parent session is left out", () => {
    const credential = `gh${"p_"}${"Uv3".repeat(12)}`;
    const notNames = [
      "/Users/person/models/local.gguf", "~/models/local.gguf", "C:/models/local.gguf", "C:\\models\\local.gguf", "./local.gguf",
      credential, `vendor/${credential}`, "a model with spaces", "call me on +1 202 555 0143", "m\nsecond line", "x".repeat(201),
    ];
    for (const value of notNames) {
      const summary = summaryOf({ provider: value, model: value, parentSessionId: value });
      expect({ value, model: summary.model, provider: summary.provider, parent: summary.parentSessionId }).toEqual({
        value, model: WITHHELD_MODEL_FIELD, provider: WITHHELD_MODEL_FIELD, parent: undefined,
      });
      expect(JSON.stringify(summary)).not.toContain(credential);
    }
    // Absent stays absent: the placeholder stands only for a value that was there.
    for (const absent of [{}, { model: "", provider: "" }]) {
      const dir = plainSession({ summary: null });
      writeFileSync(path.join(dir, "summary.json"), JSON.stringify({ id: "sid", projectKey: "k", projectPath: "/work/project", title: "t", ...absent }));
      const { summary } = serializeSessionForUpload(dir);
      expect("model" in summary || "provider" in summary).toBe(false);
    }
  });

  test("a missing summary throws the typed error and names the file", () => {
    const dir = plainSession({ summary: null, archive: `${line({ role: "user", content: "x" })}\n` });

    let thrown: unknown;
    try {
      serializeSessionForUpload(dir);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(SessionUploadUnreadableError);
    expect(thrown).toMatchObject({ name: "SessionUploadUnreadableError", file: path.join(dir, "summary.json"), reason: "absent" });
    expect(() => serializeSessionForUpload(path.join(dir, "no-such-session"))).toThrow(SessionUploadUnreadableError);
  });

  test("a summary that is not a session summary throws rather than uploading under a guessed identity", () => {
    expect(() => serializeSessionForUpload(plainSession({ summary: "{broken" }))).toThrow(/summary\.json cannot be serialized for upload \(not valid JSON\)/);
    expect(() => serializeSessionForUpload(plainSession({ summary: "[]" }))).toThrow(/not a JSON object/);
    expect(() => serializeSessionForUpload(plainSession({ summary: { projectPath: "/work/project" } }))).toThrow(/no session id or project path/);
    expect(() => serializeSessionForUpload(plainSession({ summary: { id: "sid" } }))).toThrow(SessionUploadUnreadableError);
  });

  test("an unreadable transcript throws; it is never an empty history", () => {
    for (const name of ["archive.jsonl", "context.jsonl"] as const) {
      const dir = plainSession(name === "archive.jsonl" ? { archive: null } : { context: null });
      mkdirSync(path.join(dir, name));

      let thrown: unknown;
      try {
        serializeSessionForUpload(dir);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(SessionUploadUnreadableError);
      expect(thrown).toMatchObject({ file: path.join(dir, name), reason: "not-regular" });
    }
  });

  test("a damaged history checkpoint throws and keeps the cause", () => {
    const dir = plainSession({ archive: `${line({ role: "user", content: "x" })}\n` });
    mkdirSync(path.join(dir, "preservation"));
    writeFileSync(path.join(dir, "preservation", "HISTORY"), "not-a-snapshot-id");

    let thrown: unknown;
    try {
      serializeSessionForUpload(dir);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(SessionUploadUnreadableError);
    expect((thrown as SessionUploadUnreadableError).reason).toBe("history checkpoint unreadable");
    expect((thrown as SessionUploadUnreadableError).cause).toBeInstanceOf(Error);
  });
});

// Specification 5.1 states that one redaction pass is not idempotent and that the serializer
// therefore repeats it until the line stops changing; the code and the specification agree. Why a
// second pass can change the first one's output: a mask can put a word boundary where the first
// pass saw none, and a rule can read a mask that follows a sensitive word as that word's value.
// The corpus below is where a single pass does hold; the `todo` cases are the inputs where it
// does not, kept so a fix to the detectors has a test to turn on.
describe("redactSensitiveText run twice", () => {
  afterEach(() => resetEntropyGateForTests());

  const opaque = OPAQUE;
  const pem = `-----BEGIN ${"PRIVATE"} KEY-----\n${"MIIEvQIBADANBgkqhkiG9w0BAQEF".repeat(3)}\n-----END ${"PRIVATE"} KEY-----`;
  const assigned = ["Kq3nZ8vTt1cLpR7y", "Wx0bA5dGf2HjMn6Q", "sUv9Ye4Z"].join("");
  const hexKey = ["7ab31d0c62f94e8a", "b5c1739de28f406b"].join("");
  const password = HUNTER;

  /** One text per detector rule; together their redactions produce every mask type. */
  const sensitive: readonly string[] = [
    `token=gh${"p_"}${"Ab1".repeat(12)}`,
    `AWS_ACCESS_KEY_ID=AK${"IA"}${"Q7".repeat(8)}`,
    `slack xo${"xb-"}${"12345".repeat(4)} end`,
    `stripe sk${"_live_"}${"a1B2".repeat(6)}`,
    `key sk${"-proj-"}${"zY9x".repeat(8)}`,
    `g AI${"za"}${"Sy9_".repeat(8)}abc`,
    `jwt ey${"J"}${"hbGci".repeat(3)}.ey${"J"}${"zdWIi".repeat(3)}.${"sIgNa".repeat(4)}`,
    pem,
    `https://user:${password}@host.example.test/path`,
    "https://host.example.test/x?token=abcdef123456&a=1",
    "https://host.example.test/token/abcdef123456/x",
    `aws_secret_access_key = ${assigned}`,
    `client_secret: ${password}`,
    `API_KEY="${hexKey}"`,
    `"ZAI_API_KEY": "${hexKey}.Kq3nZt7vXb1mR9wa"`,
    `Authorization: Bearer ${opaque}`,
    `leaked credential: ${opaque}`,
    "mail someone@example.test now",
    "call +1 (415) 555-0132 today",
    "lives at 221 Baker Street.",
    "customer: Jane Smithson",
    "iban DE89 3704 0044 0532 0130 00",
    "card 4111 1111 1111 1111 ok",
    "ssn 078-05-1120",
    "ip 192.168.10.24 and fe80::1ff:fe23:4567:890a",
    "![x](https://evil.example.test/p.png?d=abc)",
    '<img src="https://evil.example.test/a.png">',
    "[a]: https://evil.example.test/q?x=1\n![z][a]",
  ];
  const masks = ["secret", "entropy", "email", "phone", "address", "name", "iban", "cc", "ssn", "ip", "url", "sensitive"].map((kind) => `[REDACTED:${kind}]`);
  const glue = ["", " ", "=", ": ", "/", "-", "@", ".", "\n", "_", '"', "TOKEN=", "password=", "PASSWORD: ", "?token=", "/token/", "user ", "customer ", "Bearer ", "https://u:", "@host.test/x"];

  function corpus(): string[] {
    const texts = new Set<string>([...sensitive, ...masks]);
    for (const text of sensitive) {
      for (const mask of masks) {
        for (const space of [" ", "\n"]) {
          texts.add(`${text}${space}${mask}`);
          texts.add(`${mask}${space}${text}`);
        }
      }
      for (const other of sensitive) {
        texts.add(`${text} ${other}`);
        texts.add(`${text}\n${other}`);
      }
    }
    for (const mask of masks) {
      for (const between of glue) {
        texts.add(`${between}${mask}`);
        texts.add(`${mask}${between}`);
        for (const other of masks) texts.add(`${mask}${between}${other}`);
      }
    }
    return [...texts];
  }

  for (const entropy of [true, false]) {
    test(`is unchanged by a second pass on the corpus (entropy backend ${entropy ? "on" : "off"})`, () => {
      setEntropyBackendEnabledForTests(entropy);
      const texts = corpus();
      const produced = new Set<string>();
      const changed: string[] = [];

      for (const text of texts) {
        const once = redactSensitiveText(text);
        for (const mask of once.match(/\[REDACTED:[a-z]+\]/g) ?? []) produced.add(mask);
        if (redactSensitiveText(once) !== once) changed.push(once);
      }

      expect(changed).toEqual([]);
      expect(texts.length).toBeGreaterThan(4000);
      // Every mask type the detectors emit was produced by a detector here, not only typed in.
      const fromDetectors = new Set(sensitive.flatMap((text) => redactSensitiveText(text).match(/\[REDACTED:[a-z]+\]/g) ?? []));
      expect([...fromDetectors].sort()).toEqual(
        ["address", "cc", "email", ...(entropy ? ["entropy"] : []), "iban", "ip", "name", "phone", "secret", "url"].map((kind) => `[REDACTED:${kind}]`),
      );
      expect(produced.size).toBe(masks.length);
    });
  }

  for (const [name, text] of NON_IDEMPOTENT_INPUTS) {
    test.todo(`counterexample: ${name}`, () => {
      setEntropyBackendEnabledForTests(true);
      const once = redactSensitiveText(text);

      expect(redactSensitiveText(once)).toBe(once);
    });
  }
});

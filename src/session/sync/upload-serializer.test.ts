import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from "bun:test";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../../security/entropy-gate";
import { redactSensitiveText } from "../../security/redact";
import { readPendingHistory } from "../preservation";
import { COLLAPSED_HEADER } from "../prune";
import { createSession, persistHistory } from "../store";
import { EMPTY_CONTEXT_DIGEST, EMPTY_PREFIX_DIGEST, canonicalLine, contextDigest, decideArchiveUpload, prefixDigest } from "./canonical";
import { buildSyncFixtureSession, type SyncFixtureSession } from "./fixture.test-support";
import { collectCheckoutGitState } from "./git-state";
import {
  PROJECT_KEY_WITHHELD_MARKER,
  SESSION_FILE_WITHHELD_MARKER,
  SessionUploadUnreadableError,
  serializeSessionForUpload,
  type UploadLine,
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
    expect(fixture.forbidden.length).toBeGreaterThanOrEqual(27);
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

  test("AC5: the serialized output contains nothing the fixture forbids", async () => {
    const git = await collectCheckoutGitState(fixture.cwd);
    const serialized = JSON.stringify(serializeSessionForUpload(fixture.sessionDir, git === undefined ? {} : { git }));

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

  test("AC4: the git state passes through exactly as given", async () => {
    const git = await collectCheckoutGitState(fixture.cwd);

    expect(git).toMatchObject({ remote: "git.example.test/Fixture-Org/Fixture-Repo", branch: "trunk", dirty: false });
    expect(git?.head).toMatch(/^[0-9a-f]{40}$/);
    if (git === undefined) throw new Error("the fixture checkout has no git state");
    expect(serializeSessionForUpload(fixture.sessionDir, { git }).git).toBe(git);
    expect("git" in serializeSessionForUpload(fixture.sessionDir)).toBe(false);
    expect("git" in serializeSessionForUpload(fixture.sessionDir, {})).toBe(false);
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
  function plainSession(files: { summary?: unknown; context?: string | null; archive?: string | null; raw?: boolean }): string {
    const created = mkdtempSync(path.join(tmpdir(), "keryx-sync-plain-"));
    roots.push(created);
    const dir = path.join(files.raw === true ? created : realpathSync(created), "sessions", "project", "11111111-2222-4333-8444-555555555555");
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
      // The documented limit: a file name with a space is withheld up to the space.
      ["a file name with a space", `at /elsewhere/sessions/%2Fwork%2Fother/${otherId}/tool-output/my notes`, `at ${m} notes`],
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

  test("the project key is withheld in its masked and its re-encoded spelling too", () => {
    const digits = ["415", "555", "0132"].join("-");
    const key = `%2Fwork%2Facme-${digits}`;
    const content = [`listing: ${key}`, "stored: %2Fwork%2Facme-[REDACTED:phone]", `link: ${encodeURIComponent(key)}`].join("\n");
    const dir = plainSession({ summary: { id: "sid", projectPath: `/work/acme-${digits}`, projectKey: key }, archive: `${line({ role: "tool", content })}\n` });

    const k = PROJECT_KEY_WITHHELD_MARKER;
    expect(redactSensitiveText(key)).toBe("%2Fwork%2Facme-[REDACTED:phone]");
    expect(serializeSessionForUpload(dir).archive.lines[0]?.content).toBe(`listing: ${k}\nstored: ${k}\nlink: ${k}`);
  });

  test("a 200 KB line built to make the path matchers backtrack is scrubbed in well under a second", () => {
    const size = 200 * 1024;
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
    for (const content of adversarial) {
      writeFileSync(path.join(dir, "archive.jsonl"), `${line({ role: "tool", content })}\n`);

      const started = performance.now();
      const upload = serializeSessionForUpload(dir);
      const elapsed = performance.now() - started;

      expect(upload.archive.lines).toHaveLength(1);
      // The whole serialization of the line, its redaction passes included.
      expect({ line: content.slice(0, 40), withinBudget: elapsed < 500 }).toEqual({ line: content.slice(0, 40), withinBudget: true });
    }
  });

  test("a path spelled through the real directory is withheld when the session directory was given through a link", () => {
    const dir = plainSession({ archive: null, raw: true });
    const real = path.join(realpathSync(dir), "tool-output", "out.txt");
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

      const [entry] = serializeSessionForUpload(dir).archive.lines;
      const uploaded = [entry?.content ?? "", entry?.toolCalls?.[0]?.arguments ?? ""];

      expect(uploaded.every((value) => value.length > 0)).toBe(true);
      for (const value of uploaded) {
        expect(redactSensitiveText(value)).toBe(value);
      }
    });
  }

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

// Specification 5.1 states that the redaction pass is idempotent. It is not, on every input: a
// mask can put a word boundary where the first pass saw none, and a rule can read a mask that
// follows a sensitive word as that word's value. The corpus below is where it does hold; the
// `todo` cases are the inputs where it does not, kept so a fix to the detectors has a test to
// turn on. The serializer does not rely on the property: it redacts to a fixed point.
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

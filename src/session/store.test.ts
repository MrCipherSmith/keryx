import { clearRestoreNotePending, readSessionRestoredFrom, renameSession, recordRemoteOn, recordRemoteOff } from "./store";
import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  compactSession,
  createSession,
  findSession,
  forkSession,
  latestSession,
  listSessions,
  loadArchive,
  loadContext,
  openSession,
  persistCompacted,
  persistHistory,
  exportSessionMarkdown,
  projectKeyFromPath,
  resolveProjectRoot,
  shortSessionId,
  titleFromPrompt,
  requestFromPrompt,
} from "./index";
import { readSlate, writeSlate } from "./slate";
import { runAgentTurn } from "../commands/agent";
import { callRound, collectingIo, makeDeps, okReply, scriptedProvider } from "../commands/agent.test-helpers";
import { executionPlanTools } from "../harness/tool/builtin/execution-plan-tool";
import { builtinReadOnlyTools } from "../harness/tool/builtin/interactive-tools";
import type { NormalizedMessage, NormalizedRequest } from "../harness/provider/types";
import { setExecutionPlan } from "./execution-plan";
import { duePlanNotes } from "./plan-notes";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../security/entropy-gate";

function tempData(): string {
  return mkdtempSync(path.join(tmpdir(), "keryx-session-"));
}

test("titleFromPrompt and shortSessionId", () => {
  expect(titleFromPrompt("  hello   world  ")).toBe("hello world");
  expect(titleFromPrompt("x".repeat(80)).endsWith("…")).toBe(true);
  expect(shortSessionId("019f8070-95f5-7422-9bde-8862e9f685af")).toHaveLength(8);
});

test("titleFromPrompt takes control and format characters out of a title, and leaves ordinary text as it was", () => {
  const dirty = "x\u001b[2J\u001b]0;owned\u0007‮ tail next​";
  expect(titleFromPrompt(dirty)).toBe("x [2J ]0;owned tail next");
  expect(titleFromPrompt(`${"\u001b[31m".repeat(40)}end`)).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  expect(titleFromPrompt("\u001b\u009b\u0008‮")).toBe("Untitled session");
  // Ordinary text: the same titles as before, cut at the same place.
  expect(titleFromPrompt("Fix the login bug — día 2 🚀")).toBe("Fix the login bug — día 2 🚀");
  expect(titleFromPrompt("line one\n\tline two")).toBe("line one line two");
  expect(titleFromPrompt("x".repeat(60))).toBe("x".repeat(60));
  expect(titleFromPrompt("x".repeat(61))).toBe(`${"x".repeat(57)}…`);
  // A character of two code units at the cut is left out whole, never halved.
  expect(titleFromPrompt(`${"x".repeat(56)}🚀${"y".repeat(20)}`)).toBe(`${"x".repeat(56)}…`);
});

test("titleFromPrompt keeps a joiner between two visible characters: joined emoji and words written with one are unchanged", () => {
  const family = "\u{1f468}‍\u{1f469}‍\u{1f467}";
  const rainbowFlag = "\u{1f3f3}️‍\u{1f308}";
  // Persian "mikhaham", written with a zero-width non-joiner, and a Devanagari conjunct held apart by a zero-width joiner.
  const persian = "می‌خواهم";
  const devanagari = "क्‍ष";
  for (const text of [family, rainbowFlag, persian, devanagari, `family plan ${family} for the trip`, `pride ${rainbowFlag} banner`]) {
    expect(titleFromPrompt(text)).toBe(text);
  }
});

test("titleFromPrompt takes out a joiner with nothing visible on one side of it, and every other format character", () => {
  // Joiners alone are no title.
  expect(titleFromPrompt("‍")).toBe("Untitled session");
  expect(titleFromPrompt("‌‍‍ ‌")).toBe("Untitled session");
  // At either end, doubled, or beside a character that is itself taken out.
  expect(titleFromPrompt("‍ab‌")).toBe("ab");
  expect(titleFromPrompt("a‍‍b")).toBe("a b");
  expect(titleFromPrompt("a ‍ b")).toBe("a b");
  expect(titleFromPrompt("a\u001b‍b")).toBe("a b");
  expect(titleFromPrompt("a‍‮b")).toBe("a b");
  // ESC, BEL, a direction override, an isolate, a byte order mark, a soft hyphen, a zero-width space, a tag character.
  const hostile = "a\u001bb\u0007c‮d⁦e﻿f­g​h\u{e0041}i j k";
  expect(titleFromPrompt(hostile)).toBe("a b c d e f g h i j k");
  // A joiner that stays does not shield what stands beside it.
  const mixed = titleFromPrompt("x‍y‮‍⁦z‌w");
  expect(mixed).toBe("x‍y z‌w");
  expect(mixed.replace(/[‌‍]/g, "")).not.toMatch(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
  // A cut never leaves a joiner hanging in front of the ellipsis.
  expect(titleFromPrompt(`${"x".repeat(56)}‍${"y".repeat(20)}`)).toBe(`${"x".repeat(56)}…`);
});

test("a title the store derives from the first line holds no control or format characters, when stored and when repaired", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-title-"));
  try {
    const first = { role: "user" as const, content: "deploy\u001b[2J\u0007 the‮ fix", provenance: "project" as const };
    const fresh = persistHistory(createSession({ cwd: proj, dataDir }), [first]);
    expect(fresh.summary.title).toBe("deploy [2J the fix");
    // A title taken from an injected note is derived again, from the same line.
    const delegated = persistHistory(createSession({ cwd: proj, dataDir, title: "[delegate x" }), [first]);
    expect(delegated.summary.title).toBe("deploy [2J the fix");
    for (const listed of listSessions(proj, dataDir)) expect(listed.title).not.toMatch(/[\p{Cc}\p{Cf}]/u);
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

const REVIEW_URL = "https://github.com/acme/widgets/pull/1434";
const reviewTurnText = (request?: string): string => [
  `Review pull request ${REVIEW_URL} with the review-orchestrator skill (.metaproject/skills/gdskills/review/review-orchestrator/SKILL.md).`,
  "This is a Desktop review: keep its state with `keryx review state`.",
  `Review this revision: base ${"b".repeat(40)}, head ${"a".repeat(40)}.`,
  `First run: keryx review state open --pr ${REVIEW_URL}`,
  "Launch settings: defaults.",
  ...(request ? [`Request: ${request}`] : []),
].join("\n");

test("a Desktop review is titled by its pull request, then the request or the repository", () => {
  expect(titleFromPrompt(reviewTurnText())).toBe("Review #1434 · widgets");
  expect(titleFromPrompt(reviewTurnText("check the auth flow\nand the migrations"))).toBe("Review #1434 · check the auth flow and the migrations");
  expect(titleFromPrompt(`Continue the Desktop review of ${REVIEW_URL} in this session (review r1).`)).toBe("Review #1434 · widgets");
  const long = titleFromPrompt(reviewTurnText("x".repeat(200)));
  expect(long.startsWith("Review #1434 · xxx")).toBe(true);
  expect(long.length).toBeLessThanOrEqual(60);
  // Only the generated turn texts: a sentence that merely mentions a review keeps its own words.
  expect(titleFromPrompt("Review pull request 12 for me")).toBe("Review pull request 12 for me");
});

test("requestFromPrompt keeps the whole request; a review turn keeps the pull request and the operator's words", () => {
  const long = `first line\n${"word ".repeat(40)}`.trim();
  expect(requestFromPrompt(long)).toBe(long);
  expect(requestFromPrompt("   ")).toBeUndefined();
  expect(requestFromPrompt("y".repeat(5000))!.length).toBe(2000);
  expect(requestFromPrompt(reviewTurnText())).toBe(`Review pull request ${REVIEW_URL}`);
  expect(requestFromPrompt(reviewTurnText("check the auth flow"))).toBe(`Review pull request ${REVIEW_URL}\ncheck the auth flow`);
});

test("persistHistory stores the full request beside the short title and renames a review titled by its turn text", () => {
  const dataDir = tempData();
  const projectDir = tempData();
  try {
    const long = `Explain ${"very ".repeat(30)}long request`;
    const plain = persistHistory(createSession({ cwd: projectDir, dataDir }), [{ role: "user", content: long }]);
    expect(plain.summary.title.length).toBe(58);
    expect(plain.summary.request).toBe(long);
    const listed = listSessions(projectDir, dataDir).find((s) => s.id === plain.summary.id);
    expect(listed?.request).toBe(long);

    const legacy = renameSession(createSession({ cwd: projectDir, dataDir }), "Review pull request https://github.com/acme/widgets/pu…");
    const fixed = persistHistory(legacy, [{ role: "user", content: reviewTurnText() }]);
    expect(fixed.summary.title).toBe("Review #1434 · widgets");
    expect(fixed.summary.request).toBe(`Review pull request ${REVIEW_URL}`);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("projectKeyFromPath is stable and isolates different roots", () => {
  const a = projectKeyFromPath("/tmp/proj-a");
  const b = projectKeyFromPath("/tmp/proj-b");
  expect(a).not.toBe(b);
  expect(projectKeyFromPath("/tmp/proj-a")).toBe(a);
});

test("resolveProjectRoot falls back to absolute cwd without git", () => {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-nongit-"));
  try {
    expect(resolveProjectRoot(root)).toBe(path.resolve(root));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("sessions are isolated per project", () => {
  const dataDir = tempData();
  const projA = mkdtempSync(path.join(tmpdir(), "keryx-pa-"));
  const projB = mkdtempSync(path.join(tmpdir(), "keryx-pb-"));
  try {
    const a = createSession({ cwd: projA, dataDir });
    const b = createSession({ cwd: projB, dataDir });
    persistHistory(a, [{ role: "user", content: "from A", provenance: "project" }]);
    persistHistory(b, [{ role: "user", content: "from B", provenance: "project" }]);

    const listA = listSessions(projA, dataDir);
    const listB = listSessions(projB, dataDir);
    expect(listA).toHaveLength(1);
    expect(listB).toHaveLength(1);
    expect(listA[0]!.id).toBe(a.summary.id);
    expect(listB[0]!.id).toBe(b.summary.id);
    expect(listA[0]!.title).toBe("from A");
    expect(listB[0]!.title).toBe("from B");
    expect(findSession(projB, a.summary.id, dataDir)).toBeUndefined();
    expect(latestSession(projA, dataDir)?.id).toBe(a.summary.id);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(projA, { recursive: true, force: true });
    rmSync(projB, { recursive: true, force: true });
  }
});

// A resumed session must keep the tool-call loop: without the two fields below
// the replayed transcript again reads as "user pastes output", which is the
// shape that made models narrate instead of calling (flow 177).
test("a resumed session preserves assistant tool calls and their result ids", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-toolcalls-"));
  try {
    const created = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    persistHistory(
      created.handle,
      [
        { role: "user", content: "покажи cwd", provenance: "project" },
        {
          role: "assistant",
          content: "",
          provenance: "model",
          toolCalls: [{ id: "c1", name: "get_cwd", arguments: "{}" }],
        },
        { role: "tool", content: "/tmp", provenance: "tool", toolCallId: "c1" },
      ],
      { provider: "p", model: "m" },
    );

    const resumed = openSession({ cwd: proj, dataDir, continueLast: true });
    expect(resumed.history[1]?.toolCalls).toEqual([{ id: "c1", name: "get_cwd", arguments: "{}" }]);
    expect(resumed.history[2]?.toolCallId).toBe("c1");
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// Flow 347 T6 (AC9): a shell-synthesized control nudge (toolless reprompt,
// plan follow-through) persists with provenance "harness" — omitting it from
// `readJsonl`'s allowlist would silently downgrade it to provenance-less
// `role: "user"` on every resume, indistinguishable from operator input.
test("a resumed session preserves the harness provenance on a shell-synthesized control nudge", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-harness-provenance-"));
  try {
    const created = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    persistHistory(
      created.handle,
      [
        { role: "user", content: "продолжай", provenance: "project" },
        {
          role: "user",
          content: "[keryx shell — control nudge] Resend a single compliant tool call now.",
          provenance: "harness",
        },
      ],
      { provider: "p", model: "m" },
    );

    const resumed = openSession({ cwd: proj, dataDir, continueLast: true });
    expect(resumed.history[0]?.provenance).toBe("project");
    expect(resumed.history[1]?.provenance).toBe("harness");
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("a transcript line with malformed tool-call fields drops them instead of replaying them", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-toolcalls-bad-"));
  try {
    const created = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    persistHistory(created.handle, [{ role: "user", content: "hi", provenance: "project" }], {
      provider: "p",
      model: "m",
    });
    const contextFile = path.join(created.handle.dir, "context.jsonl");
    const lines = [
      JSON.stringify({ role: "user", content: "hi", ts: "t", kind: "message" }),
      JSON.stringify({
        role: "assistant",
        content: "",
        ts: "t",
        kind: "message",
        toolCalls: [{ id: "", name: "x" }, { name: "no-id" }, "nonsense"],
        toolCallId: 42,
      }),
    ];
    // Legacy-parser fixture: no authoritative generation exists. Modern
    // checkpoint readers intentionally ignore modified compatibility mirrors.
    rmSync(path.join(created.handle.dir, "preservation"), { recursive: true, force: true });
    writeFileSync(contextFile, `${lines.join("\n")}\n`);

    const resumed = openSession({ cwd: proj, dataDir, continueLast: true });
    // The line itself still loads — only the malformed fields are dropped.
    expect(resumed.history.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(resumed.history[1]?.toolCalls).toBeUndefined();
    expect(resumed.history[1]?.toolCallId).toBeUndefined();
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// --- T7 / AC15: per-message append ts, not a shared checkpoint-flush ts ---

test("AC15: each message keeps the ts it was appended with; messages of one turn no longer share the checkpoint time", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-ts-append-"));
  try {
    const handle = createSession({ cwd: proj, dataDir });
    // Two messages "appended" at distinct, injected times (as agent.ts's
    // push sites do via `deps.now`), and a third with no ts at all — as a
    // push site this change did not touch would still produce.
    persistHistory(handle, [
      { role: "user", content: "first", provenance: "project", ts: "2020-01-01T00:00:00.000Z" },
      { role: "assistant", content: "second", provenance: "model", ts: "2020-01-01T00:00:05.000Z" },
      { role: "tool", content: "third", provenance: "tool" },
    ]);

    const raw = readFileSync(path.join(handle.dir, "context.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { ts: string });
    expect(raw).toHaveLength(3);
    expect(raw[0]!.ts).toBe("2020-01-01T00:00:00.000Z");
    expect(raw[1]!.ts).toBe("2020-01-01T00:00:05.000Z");
    // Distinct from both explicit times above — messages of the same
    // checkpoint no longer collapse onto a single shared ts.
    expect(raw[2]!.ts).not.toBe(raw[0]!.ts);
    expect(raw[2]!.ts).not.toBe(raw[1]!.ts);
    // The no-ts message still falls back to a real ISO timestamp (the
    // checkpoint flush time), rather than being left blank.
    expect(() => new Date(raw[2]!.ts).toISOString()).not.toThrow();
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("AC15: re-persisting an already-seen message keeps its original ts, even across a resumed session", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-ts-reflush-"));
  try {
    const created = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    persistHistory(
      created.handle,
      [{ role: "user", content: "hi", provenance: "project", ts: "2020-06-01T00:00:00.000Z" }],
      { provider: "p", model: "m" },
    );

    // Resume in a fresh load: readJsonl must carry the original ts back onto
    // the reconstructed NormalizedMessage, not drop it.
    const resumed = openSession({ cwd: proj, dataDir, continueLast: true });
    expect(resumed.history[0]?.ts).toBe("2020-06-01T00:00:00.000Z");

    // Flush again (a later checkpoint, e.g. after an assistant reply is
    // appended) — the original message's ts on disk must be UNCHANGED, not
    // bumped to this second flush's time.
    persistHistory(resumed.handle, [
      ...resumed.history,
      { role: "assistant", content: "reply", provenance: "model", ts: "2020-06-01T00:05:00.000Z" },
    ]);
    const raw = readFileSync(path.join(resumed.handle.dir, "context.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { ts: string });
    expect(raw[0]!.ts).toBe("2020-06-01T00:00:00.000Z");
    expect(raw[1]!.ts).toBe("2020-06-01T00:05:00.000Z");
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("AC15: a session written by an older version (one shared ts per line, no per-message field) still loads", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-ts-legacy-"));
  try {
    const created = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    // Exactly the pre-this-change on-disk shape: `writeJsonl` used to stamp
    // ONE shared `ts` across every row of a flush.
    const contextFile = path.join(created.handle.dir, "context.jsonl");
    const lines = [
      JSON.stringify({ role: "user", content: "old turn", ts: "2019-01-01T00:00:00.000Z", kind: "message" }),
      JSON.stringify({ role: "assistant", content: "old reply", ts: "2019-01-01T00:00:00.000Z", kind: "message" }),
    ];
    writeFileSync(contextFile, `${lines.join("\n")}\n`);

    const resumed = openSession({ cwd: proj, dataDir, continueLast: true });
    expect(resumed.history.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(resumed.history[0]?.ts).toBe("2019-01-01T00:00:00.000Z");
    expect(resumed.history[1]?.ts).toBe("2019-01-01T00:00:00.000Z");
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("openSession continue/resume and dual context/archive roundtrip", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-pr-"));
  try {
    const created = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    expect(created.resumed).toBe(false);
    expect(created.history).toEqual([]);
    expect(created.archive).toEqual([]);

    const next = persistHistory(
      created.handle,
      [
        { role: "user", content: "fix auth", provenance: "project" },
        { role: "assistant", content: "looking…", provenance: "model" },
        { role: "tool", content: "ok", provenance: "tool" },
      ],
      { provider: "p", model: "m" },
    );
    expect(next.summary.messageCount).toBe(3);
    expect(next.summary.archiveMessageCount).toBe(3);
    expect(next.summary.title).toBe("fix auth");

    const cont = openSession({ cwd: proj, dataDir, continueLast: true });
    expect(cont.resumed).toBe(true);
    expect(cont.handle.summary.id).toBe(created.handle.summary.id);
    expect(cont.history.map((m) => m.role)).toEqual(["user", "assistant", "tool"]);
    expect(cont.archive).toHaveLength(3);

    const byPrefix = openSession({
      cwd: proj,
      dataDir,
      resumeId: shortSessionId(created.handle.summary.id),
    });
    expect(byPrefix.handle.summary.id).toBe(created.handle.summary.id);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("compactSession shrinks context but keeps archive", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-cp-"));
  try {
    let handle = createSession({ cwd: proj, dataDir });
    const long = [
      { role: "user" as const, content: "t1", provenance: "project" as const },
      { role: "assistant" as const, content: "a1", provenance: "model" as const },
      { role: "user" as const, content: "t2", provenance: "project" as const },
      { role: "assistant" as const, content: "a2", provenance: "model" as const },
      { role: "user" as const, content: "t3", provenance: "project" as const },
      { role: "assistant" as const, content: "a3", provenance: "model" as const },
      { role: "user" as const, content: "t4", provenance: "project" as const },
      { role: "assistant" as const, content: "a4", provenance: "model" as const },
    ];
    handle = persistHistory(handle, long);
    const archiveBefore = loadArchive(proj, handle.summary.id, dataDir);
    expect(archiveBefore).toHaveLength(8);

    const { handle: after, context, result } = compactSession(handle, long, long, {
      keepLastUserTurns: 2,
      focus: "ship it",
    });
    expect(result.noop).toBe(false);
    expect(context.length).toBeLessThan(long.length);
    expect(after.summary.compactCount).toBe(1);
    expect(loadContext(proj, after.summary.id, dataDir).length).toBe(context.length);
    // archive still has full history
    expect(loadArchive(proj, after.summary.id, dataDir).length).toBe(8);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("persistCompacted: a host that already compacted (agent.ts's context guard) persists the same bookkeeping compactSession uses", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-pc-"));
  try {
    let handle = createSession({ cwd: proj, dataDir });
    const long = [
      { role: "user" as const, content: "t1", provenance: "project" as const },
      { role: "assistant" as const, content: "a1", provenance: "model" as const },
      { role: "user" as const, content: "t2", provenance: "project" as const },
      { role: "assistant" as const, content: "a2", provenance: "model" as const },
    ];
    handle = persistHistory(handle, long);

    // The guard already ran `compactMessages` itself (its own contract, see
    // `context-guard.ts`) — `persistCompacted` is handed the ALREADY-compacted
    // context and must never re-run compaction.
    const compacted = [
      { role: "user" as const, content: "[Compacted earlier context]", provenance: "project" as const },
      { role: "user" as const, content: "t2", provenance: "project" as const },
      { role: "assistant" as const, content: "a2", provenance: "model" as const },
    ];

    const persisted = persistCompacted(handle, compacted, long, { provider: "p", model: "m" });
    expect(persisted.handle.summary.compactCount).toBe(1);
    expect(persisted.context).toBe(compacted);
    expect(loadContext(proj, persisted.handle.summary.id, dataDir).length).toBe(compacted.length);
    // Archive keeps the full pre-compaction transcript.
    expect(loadArchive(proj, persisted.handle.summary.id, dataDir).length).toBe(long.length);
    expect(persisted.handle.summary.provider).toBe("p");
    expect(persisted.handle.summary.model).toBe("m");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("persistCompacted: compactSession itself now delegates to it — a resumed session loads the compacted window", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-pc2-"));
  try {
    let handle = createSession({ cwd: proj, dataDir });
    const long = [
      { role: "user" as const, content: "t1", provenance: "project" as const },
      { role: "assistant" as const, content: "a1", provenance: "model" as const },
      { role: "user" as const, content: "t2", provenance: "project" as const },
      { role: "assistant" as const, content: "a2", provenance: "model" as const },
    ];
    handle = persistHistory(handle, long);
    const { handle: after, context } = compactSession(handle, long, long, { keepLastUserTurns: 1 });
    const opened = openSession({ cwd: proj, dataDir, resumeId: after.summary.id });
    expect(opened.history.length).toBe(context.length);
    expect(opened.history.length).toBeLessThan(long.length);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("resume missing id throws with per-project hint", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-miss-"));
  try {
    expect(() => openSession({ cwd: proj, dataDir, resumeId: "no-such-id" })).toThrow(/per-project/);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("AC2: forkSession never carries slate.json across — a forked session opens with a completely empty slate", async () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-fork-slate-"));
  try {
    const source = createSession({ cwd: proj, dataDir });
    persistHistory(source, [{ role: "user", content: "start", provenance: "project" }]);
    await writeSlate(source.dir, () => ({
      anchors: { root: proj, touched: ["a.ts"], tree: "feature/x" },
      course: { flowRef: "001" },
      seeds: [{ id: "s1", text: "a live seed from the source session", ts: "2026-08-16T00:00:00.000Z" }],
    }));
    expect(await readSlate(source.dir)).toBeDefined();

    const { handle } = forkSession({ cwd: proj, sourceIdOrPrefix: source.summary.id, dataDir });

    expect(handle.dir).not.toBe(source.dir);
    expect(await readSlate(handle.dir)).toBeUndefined();
    // The source's own slate is untouched by the fork.
    expect(await readSlate(source.dir)).toBeDefined();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("loadContext returns empty for unknown session", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-empty-"));
  try {
    expect(loadContext(proj, "00000000-0000-4000-8000-000000000099", dataDir)).toEqual([]);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

// --- SessionSummary runMode/courseStatus (flow 165, T2 — plan.md Track A item 5) ---
//
// RED: `readSummaryFile` does not yet read/return `runMode`/`courseStatus` —
// today it silently drops both fields even when present on disk, so the
// assertions below fail against the CURRENT implementation. PINNED shape:
//   runMode?: "interactive" | "unattended";
//   courseStatus?: "unbound" | "active" | "blocked" | "done";
// Validated against the literal union (not just `typeof === "string"`), so a
// corrupt/foreign value degrades to "field absent" rather than passing
// through unchecked — mirroring every other optional field's existing
// `typeof o.field === "string" ? {field: o.field} : {}` pattern, but with a
// literal-membership check in place of the bare `typeof` check.

test("SessionSummary: valid runMode/courseStatus values written directly to summary.json round-trip through findSession/listSessions", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-summary-fields-"));
  try {
    const created = createSession({ cwd: proj, dataDir, title: "valid fields" });
    const summaryPath = path.join(created.dir, "summary.json");
    const raw = JSON.parse(readFileSync(summaryPath, "utf8")) as Record<string, unknown>;
    writeFileSync(summaryPath, JSON.stringify({ ...raw, runMode: "unattended", courseStatus: "blocked" }));

    const found = findSession(proj, created.summary.id, dataDir);
    expect(found?.runMode).toBe("unattended");
    expect(found?.courseStatus).toBe("blocked");
    expect(listSessions(proj, dataDir)[0]?.runMode).toBe("unattended");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("SessionSummary: a corrupt/foreign runMode or courseStatus value degrades to absent, not a throw and not a pass-through — every OTHER field on the same summary still reads correctly", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-summary-bad-fields-"));
  try {
    const created = createSession({ cwd: proj, dataDir, title: "bogus fields" });
    const summaryPath = path.join(created.dir, "summary.json");
    const raw = JSON.parse(readFileSync(summaryPath, "utf8")) as Record<string, unknown>;
    writeFileSync(summaryPath, JSON.stringify({ ...raw, runMode: "not-a-real-run-mode", courseStatus: 42 }));

    const found = findSession(proj, created.summary.id, dataDir);
    expect(found).toBeDefined();
    expect(found?.runMode).toBeUndefined();
    expect(found?.courseStatus).toBeUndefined();
    expect(found?.title).toBe("bogus fields");
    expect(found?.id).toBe(created.summary.id);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("SessionSummary: omitting runMode/courseStatus entirely still parses cleanly — both fields fully optional, every existing consumer unaffected", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-summary-omit-fields-"));
  try {
    const created = createSession({ cwd: proj, dataDir, title: "no new fields at all" });
    const found = findSession(proj, created.summary.id, dataDir);
    expect(found).toBeDefined();
    expect(found?.runMode).toBeUndefined();
    expect(found?.courseStatus).toBeUndefined();
    expect(listSessions(proj, dataDir)).toHaveLength(1);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("persisted history redacts secrets in tool-call arguments, not only in message content", () => {
  // The first version of `redactHistory` rewrote `content` and let the spread
  // carry `toolCalls` through untouched, while `writeJsonl` serialises
  // `toolCalls` verbatim into three files. A credential the model read from one
  // tool result and passed into the NEXT call's arguments therefore landed on
  // disk in the clear — through the function written to prevent exactly that.
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-redact-toolcall-"));
  try {
    const handle = createSession({ cwd: proj, dataDir });
    const secret = `ghp_${"A".repeat(36)}`;
    persistHistory(handle, [
      { role: "user" as const, content: "deploy it", provenance: "project" as const },
      {
        role: "assistant" as const,
        content: "calling the tool",
        provenance: "model" as const,
        toolCalls: [{ id: "call-1", name: "shell_exec", arguments: JSON.stringify({ command: `curl -H "Authorization: Bearer ${secret}" https://example.test` }) }],
      },
    ]);

    // All three files writeJsonl targets, because a leak in any one of them is a
    // leak. The legacy transcript mirror is the easiest to forget.
    for (const file of ["context.jsonl", "archive.jsonl", "transcript.jsonl"]) {
      const raw = readFileSync(path.join(handle.dir, file), "utf8");
      expect(raw).not.toContain(secret);
      expect(raw).toContain("shell_exec");
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

/** The texts among `texts` that a detector read while `run` ran. Every detector pass over a text calls `exec` on it. */
function scannedDuring(texts: readonly string[], run: () => void): string[] {
  const wanted = new Set(texts);
  const scanned = new Set<string>();
  const exec = RegExp.prototype.exec;
  const spy = spyOn(RegExp.prototype, "exec").mockImplementation(function (this: RegExp, text: string) {
    if (wanted.has(text)) scanned.add(text);
    return exec.call(this, text);
  });
  try {
    run();
  } finally {
    spy.mockRestore();
  }
  return [...scanned];
}

test("a save scans only the texts that changed since the previous save", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-redact-once-"));
  try {
    let handle = createSession({ cwd: proj, dataDir });
    const archive: NormalizedMessage[] = [{ role: "user", content: "read the files" }];
    for (let i = 0; i < 20; i += 1) {
      archive.push(
        { role: "assistant", content: `step ${i}`, reasoning: { text: `thinking ${i}` }, toolCalls: [{ id: `c${i}`, name: "read_file", arguments: `{"path":"f${i}.ts"}` }] },
        { role: "tool", content: `file ${i} token=ghp_${"A".repeat(36)}`, toolCallId: `c${i}` },
      );
    }
    const context = archive.slice(-10);
    // Without the first message: its text is the session title, which every save tests.
    const texts = () => archive.slice(1).flatMap((m) => [m.content, m.reasoning?.text ?? "", ...(m.toolCalls ?? []).map((c) => c.arguments)]).filter((t) => t !== "");
    const save = (): void => {
      handle = persistHistory(handle, context, { archive });
    };

    // The control: the first save has to read every text, so the probe sees the detectors.
    expect(scannedDuring(texts(), save).sort()).toEqual(texts().sort());
    expect(scannedDuring(texts(), save)).toEqual([]);

    const streaming: NormalizedMessage = { role: "assistant", content: "The answer" };
    archive.push(streaming);
    context.push(streaming);
    expect(scannedDuring(texts(), save)).toEqual(["The answer"]);
    streaming.content += " is AKIAIOSFODNN7EXAMPLE";
    expect(scannedDuring(texts(), save)).toEqual([streaming.content]);
    expect(readFileSync(path.join(handle.dir, "archive.jsonl"), "utf8")).not.toContain("AKIAIOSFODNN7EXAMPLE");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("a message edited in place after a save is redacted as it is now, in every field and file", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-redact-edited-"));
  try {
    let handle = createSession({ cwd: proj, dataDir });
    const secret = `ghp_${"A".repeat(36)}`;
    const call = { id: "c1", name: "shell_exec", arguments: "{}" };
    const reasoning = { text: "hm" };
    const message: NormalizedMessage = { role: "assistant", content: "ok" };
    const save = (): string => {
      handle = persistHistory(handle, [message], { archive: [message] });
      const bodies = ["context.jsonl", "archive.jsonl", "transcript.jsonl"].map((file) => readFileSync(path.join(handle.dir, file), "utf8"));
      expect(new Set(bodies).size).toBe(1);
      return bodies[0]!;
    };
    save();
    const edits: Array<() => void> = [
      () => { message.content = `now ${secret}`; },
      () => { message.reasoning = reasoning; },
      () => { reasoning.text = `the key is ${secret}`; },
      () => { message.toolCalls = [call]; },
      () => { call.arguments = JSON.stringify({ command: `echo ${secret}` }); },
      () => { message.toolCalls = [{ ...call, id: "c0", arguments: `{"token":"${secret}"}` }, call]; },
      () => { message.content = "done"; },
    ];
    for (const edit of edits) {
      edit();
      const body = save();
      expect(body).not.toContain(secret);
      // A copy that was never saved is redacted from nothing: the same row.
      const fresh = persistHistory(createSession({ cwd: proj, dataDir }), [structuredClone(message)]);
      const row = (text: string): object => ({ ...(JSON.parse(text) as object), ts: "" });
      expect(row(body)).toEqual(row(readFileSync(path.join(fresh.dir, "context.jsonl"), "utf8")));
    }
    expect(save()).toContain("done");
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("a change of the entropy setting reaches messages that were already saved", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-redact-entropy-"));
  try {
    const opaque = "qV7xT2mK9pLwZ4nR8sYb3cHd6fJg1uAe";
    const history: NormalizedMessage[] = [{ role: "tool", content: `token: ${opaque}`, toolCallId: "c1" }];
    let handle = createSession({ cwd: proj, dataDir });
    const save = (): string => {
      handle = persistHistory(handle, history);
      return readFileSync(path.join(handle.dir, "archive.jsonl"), "utf8");
    };
    setEntropyBackendEnabledForTests(false);
    expect(save()).toContain(opaque);
    setEntropyBackendEnabledForTests(true);
    expect(save()).not.toContain(opaque);
  } finally {
    resetEntropyGateForTests();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

// --- flow 268 T11: reasoning on NormalizedMessage (AC6) ---

test("flow 268 T11: a save/resume round-trip preserves reasoning (text, redacted, nested replay data)", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-reasoning-roundtrip-"));
  try {
    const created = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    persistHistory(created.handle, [
      { role: "user", content: "explain", provenance: "project" },
      {
        role: "assistant",
        content: "Because X.",
        provenance: "model",
        reasoning: {
          text: "step 1, step 2",
          redacted: true,
          replay: [
            {
              providerId: "anthropic",
              kind: "thinking_signature",
              data: { signature: "sig-xyz", nested: { depth: 2, list: [1, 2, 3] } },
            },
            { providerId: "openai-compat", kind: "reasoning", data: "step 1", producer: { provider: "cerebras", model: "kimi-k3" }, boundTo: { prefix: "p1", previous: "t0" } },
          ],
          durationMs: 42,
          tokens: 17,
        },
      },
    ]);

    const resumed = openSession({ cwd: proj, dataDir, continueLast: true });
    const assistant = resumed.history.find((m) => m.role === "assistant");
    expect(assistant?.reasoning?.text).toBe("step 1, step 2");
    expect(assistant?.reasoning?.redacted).toBe(true);
    expect(assistant?.reasoning?.replay).toEqual([
      {
        providerId: "anthropic",
        kind: "thinking_signature",
        data: { signature: "sig-xyz", nested: { depth: 2, list: [1, 2, 3] } },
      },
      { providerId: "openai-compat", kind: "reasoning", data: "step 1", producer: { provider: "cerebras", model: "kimi-k3" }, boundTo: { prefix: "p1", previous: "t0" } },
    ]);
    expect(assistant?.reasoning?.durationMs).toBe(42);
    expect(assistant?.reasoning?.tokens).toBe(17);
    // The user message never had reasoning — no key, not an empty object.
    expect(resumed.history.some((m) => m.role === "user" && "reasoning" in m)).toBe(false);
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("flow 268 T11: a transcript line with malformed reasoning is ignored while the message still loads", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-reasoning-bad-"));
  try {
    const created = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    persistHistory(created.handle, [{ role: "user", content: "hi", provenance: "project" }], {
      provider: "p",
      model: "m",
    });
    const contextFile = path.join(created.handle.dir, "context.jsonl");
    const lines = [
      JSON.stringify({ role: "user", content: "hi", ts: "t", kind: "message" }),
      // Whole `reasoning` value is not an object at all.
      JSON.stringify({ role: "assistant", content: "a", ts: "t", kind: "message", reasoning: "not-an-object" }),
      // Object, but every recognizable field is the wrong shape/empty.
      JSON.stringify({
        role: "assistant",
        content: "b",
        ts: "t",
        kind: "message",
        reasoning: { text: 123, redacted: "yes", replay: "nope", durationMs: "42", tokens: -1 },
      }),
      // A malformed replay ENTRY is dropped, a well-formed one in the same
      // array survives — same per-entry drop policy as `readToolCalls`.
      JSON.stringify({
        role: "assistant",
        content: "c",
        ts: "t",
        kind: "message",
        reasoning: {
          replay: [
            { providerId: "", kind: "x", data: 1 }, // empty providerId
            { providerId: "p", data: 1 }, // missing kind
            { providerId: "p", kind: "k" }, // missing data
            "nonsense",
            { providerId: "p", kind: "k", data: null },
            { providerId: "p", kind: "k2", data: 1, producer: { provider: "p" }, boundTo: { previous: "t0" } }, // malformed producer and binding
          ],
        },
      }),
    ];
    // Legacy-parser fixture: no authoritative generation exists. Modern
    // checkpoint readers intentionally ignore modified compatibility mirrors.
    rmSync(path.join(created.handle.dir, "preservation"), { recursive: true, force: true });
    writeFileSync(contextFile, `${lines.join("\n")}\n`);

    const resumed = openSession({ cwd: proj, dataDir, continueLast: true });
    // Every line still loads — only the malformed `reasoning` is dropped.
    expect(resumed.history.map((m) => m.content)).toEqual(["hi", "a", "b", "c"]);
    expect(resumed.history[1]?.reasoning).toBeUndefined();
    expect(resumed.history[2]?.reasoning).toBeUndefined();
    // The well-formed replay entries (data: null is still a present key) survive, without a malformed producer or binding.
    expect(resumed.history[3]?.reasoning?.replay).toEqual([{ providerId: "p", kind: "k", data: null }, { providerId: "p", kind: "k2", data: 1 }]);
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("flow 268 T11: a legacy transcript line with no reasoning field at all still loads, with no reasoning key", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-reasoning-legacy-"));
  try {
    const created = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    const contextFile = path.join(created.handle.dir, "context.jsonl");
    const lines = [
      JSON.stringify({ role: "user", content: "old turn", ts: "2019-01-01T00:00:00.000Z", kind: "message" }),
      JSON.stringify({ role: "assistant", content: "old reply", ts: "2019-01-01T00:00:00.000Z", kind: "message" }),
    ];
    writeFileSync(contextFile, `${lines.join("\n")}\n`);

    const resumed = openSession({ cwd: proj, dataDir, continueLast: true });
    expect(resumed.history.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(resumed.history.every((m) => !("reasoning" in m))).toBe(true);
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("flow 268 T11: persisted reasoning.text is redacted like content; reasoning.replay.data reaches disk byte-exact", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-reasoning-redact-"));
  try {
    const handle = createSession({ cwd: proj, dataDir });
    const secret = `ghp_${"B".repeat(36)}`;
    persistHistory(handle, [
      { role: "user" as const, content: "deploy it", provenance: "project" as const },
      {
        role: "assistant" as const,
        content: "ok",
        provenance: "model" as const,
        reasoning: {
          text: `the token is ${secret}`,
          replay: [{ providerId: "anthropic", kind: "thinking_signature", data: { signature: secret } }],
        },
      },
    ]);

    for (const file of ["context.jsonl", "archive.jsonl", "transcript.jsonl"]) {
      const raw = readFileSync(path.join(handle.dir, file), "utf8");
      // Visible reasoning text is redacted, same as `content`.
      expect(raw).not.toContain(`the token is ${secret}`);
    }
    // The opaque replay payload is NEVER touched — even though it happens to
    // contain the same secret-shaped string, mutating it would break a
    // provider signature, so `redactHistory` deliberately excludes it.
    const raw = readFileSync(path.join(handle.dir, "context.jsonl"), "utf8");
    expect(raw).toContain(secret);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});


test("checkpoint retains metadata mutations across stale-handle saves", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-checkpoint-metadata-"));
  try {
    const saved = persistHistory(createSession({ cwd: proj, dataDir }), [{ role: "user", content: "checkpoint" }]);
    renameSession(saved, "renamed checkpoint");
    expect(findSession(proj, saved.summary.id, dataDir)?.title).toBe("renamed checkpoint");
    recordRemoteOn(saved, "topic", "2026-10-08T10:00:00.000Z");
    recordRemoteOff(saved, "2026-10-08T10:01:00.000Z");
    persistCompacted(saved, [], []);
    persistHistory(saved, []);
    const resumed = openSession({ cwd: proj, dataDir, resumeId: saved.summary.id });
    expect(resumed.handle.summary.title).toBe("renamed checkpoint");
    expect(resumed.handle.summary.compactCount).toBe(1);
    expect(resumed.handle.summary.remote).toEqual({ name: "topic", intervals: [{ on: "2026-10-08T10:00:00.000Z", off: "2026-10-08T10:01:00.000Z" }] });
    expect(listSessions(proj, dataDir)[0]?.compactCount).toBe(1);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("listSessions survives a session whose history generation is gone", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-pd-"));
  try {
    const good = createSession({ cwd: proj, dataDir });
    persistHistory(good, [{ role: "user", content: "good one", provenance: "project" }]);
    const damaged = createSession({ cwd: proj, dataDir });
    persistHistory(damaged, [{ role: "user", content: "damaged one", provenance: "project" }]);
    const marker = readFileSync(path.join(damaged.dir, "preservation", "HISTORY"), "utf8").trim();
    rmSync(path.join(damaged.dir, "preservation", "generations", `${marker}.json`));
    const listed = listSessions(proj, dataDir);
    expect(listed.map((s) => s.id)).toContain(good.summary.id);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});


test("WI-5: context and archive retain timestamp paths but redact neighboring phones", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-wi5-session-"));
  try {
    const handle = createSession({ cwd: proj, dataDir });
    const stamp = "2026-10-25T" + ["08", "19", "00", "123"].join("-") + "Z";
    const artifact = `gdctx/${stamp}-abcdef_tool.txt`;
    const phone = ["415", "555", "2671"].join("-");
    persistHistory(handle, [
      { role: "tool", content: `${artifact} / ${phone}`, provenance: "tool", toolCallId: "wi5" },
      {
        role: "assistant", content: artifact, provenance: "model",
        toolCalls: [{ id: "wi5-read", name: "read_file", arguments: JSON.stringify({ path: artifact }) }],
      },
    ]);
    for (const file of ["context.jsonl", "archive.jsonl", "transcript.jsonl"]) {
      const raw = readFileSync(path.join(handle.dir, file), "utf8");
      expect(raw).toContain(artifact);
      expect(raw).not.toContain(phone);
      expect(raw).toContain("[REDACTED:phone]");
    }
    for (const history of [loadContext(proj, handle.summary.id, dataDir), loadArchive(proj, handle.summary.id, dataDir)]) {
      expect(history[0]?.content).toContain(artifact);
      expect(history[0]?.content).not.toContain(phone);
      expect(history[1]?.toolCalls?.[0]?.arguments).toBe(JSON.stringify({ path: artifact }));
    }
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

// ── Flow 534: where a restored session came from, and the two line flags ─────

const RESTORED_FROM = {
  hubUrl: "https://hub.example.test",
  hubSessionId: "hub-session-1",
  generation: 2,
  seq: 7,
  originMachineLabel: "origin-machine",
  originProjectPath: "/work/origin",
  git: { remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: true },
  restoredAt: "2026-12-08T10:00:00.000Z",
  withheldOutputs: 1,
  repositoryMismatch: { recorded: "git.example.test/team/repo", current: "git.example.test/team/other", confirmedAt: "2026-12-08T10:00:01.000Z" },
  notePending: true as const,
};

test("flow 534: restoredFrom given to createSession survives persistHistory, renameSession, a remote record and a compaction", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-restored-from-"));
  try {
    const created = createSession({ cwd: proj, dataDir, title: "restored", restoredFrom: RESTORED_FROM });
    expect(created.summary.restoredFrom).toEqual(RESTORED_FROM);
    expect(findSession(proj, created.summary.id, dataDir)?.restoredFrom).toEqual(RESTORED_FROM);

    // A stale handle without the field: the store reads the summary on disk, so the field stays.
    const { restoredFrom: _dropped, ...withoutField } = created.summary;
    const stale = { dir: created.dir, summary: withoutField };
    const persisted = persistHistory(stale, [{ role: "user", content: "hello" }]);
    expect(persisted.summary.restoredFrom).toEqual(RESTORED_FROM);
    expect(renameSession(stale, "renamed").summary.restoredFrom).toEqual(RESTORED_FROM);
    expect(recordRemoteOn(stale, "topic").summary.restoredFrom).toEqual(RESTORED_FROM);
    expect(persistCompacted(persisted, [{ role: "user", content: "hello" }], [{ role: "user", content: "hello" }]).handle.summary.restoredFrom).toEqual(RESTORED_FROM);
    expect(findSession(proj, created.summary.id, dataDir)?.restoredFrom).toEqual(RESTORED_FROM);
    expect(readSessionRestoredFrom(created.dir)).toEqual(RESTORED_FROM);
    // A session that was never restored has no such record.
    const plain = createSession({ cwd: proj, dataDir });
    expect("restoredFrom" in plain.summary).toBe(false);
    expect(readSessionRestoredFrom(plain.dir)).toBeUndefined();
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("flow 534: clearRestoreNotePending removes only the pending flag and leaves the history files as they were", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-restored-note-"));
  try {
    const created = createSession({ cwd: proj, dataDir, title: "restored", restoredFrom: RESTORED_FROM });
    const persisted = persistHistory(created, [{ role: "user", content: "kept" }], { archive: [{ role: "user", content: "older" }, { role: "user", content: "kept" }] });
    const historyBytes = (): string[] => ["context.jsonl", "archive.jsonl", "transcript.jsonl"].map((name) => readFileSync(path.join(created.dir, name), "utf8"));
    const before = historyBytes();

    expect(clearRestoreNotePending(created.dir)).toBe(true);

    const { notePending: _pending, ...withoutPending } = RESTORED_FROM;
    const after = findSession(proj, created.summary.id, dataDir);
    expect(after?.restoredFrom).toEqual(withoutPending);
    expect(after?.updatedAt).toBe(persisted.summary.updatedAt);
    expect(after?.title).toBe("restored");
    expect(historyBytes()).toEqual(before);
    expect(loadContext(proj, created.summary.id, dataDir).map((m) => m.content)).toEqual(["kept"]);
    expect(loadArchive(proj, created.summary.id, dataDir).map((m) => m.content)).toEqual(["older", "kept"]);
    // Nothing pending any more: a second call changes nothing and says so.
    expect(clearRestoreNotePending(created.dir)).toBe(false);
    // A session that was never restored has nothing to clear.
    expect(clearRestoreNotePending(createSession({ cwd: proj, dataDir }).dir)).toBe(false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("flow 534: a malformed restoredFrom reads as absent and never makes the summary unreadable", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-restored-bad-"));
  try {
    const created = createSession({ cwd: proj, dataDir, title: "bad origin" });
    const summaryPath = path.join(created.dir, "summary.json");
    const raw = JSON.parse(readFileSync(summaryPath, "utf8")) as Record<string, unknown>;
    const withOrigin = (restoredFrom: unknown): void => writeFileSync(summaryPath, JSON.stringify({ ...raw, restoredFrom }));
    const read = () => findSession(proj, created.summary.id, dataDir);

    const malformed: unknown[] = [
      "hub-session-1",
      42,
      null,
      [],
      { ...RESTORED_FROM, hubUrl: 7 },
      { ...RESTORED_FROM, hubSessionId: "" },
      { ...RESTORED_FROM, generation: "2" },
      { ...RESTORED_FROM, generation: -1 },
      { ...RESTORED_FROM, seq: 1.5 },
      { ...RESTORED_FROM, originMachineLabel: 9 },
      { ...RESTORED_FROM, originProjectPath: {} },
      { ...RESTORED_FROM, git: "trunk" },
      { ...RESTORED_FROM, git: { ...RESTORED_FROM.git, dirty: "yes" } },
      { ...RESTORED_FROM, git: { ...RESTORED_FROM.git, branch: 3 } },
      { ...RESTORED_FROM, restoredAt: 12 },
      { ...RESTORED_FROM, withheldOutputs: "1" },
    ];
    for (const [index, value] of malformed.entries()) {
      withOrigin(value);
      const found = read();
      expect({ index, title: found?.title, restoredFrom: found?.restoredFrom }).toEqual({ index, title: "bad origin", restoredFrom: undefined });
    }

    // A malformed part that is optional is dropped alone, and so is a key nobody defined; the record itself stays.
    const { repositoryMismatch: _mismatch, notePending: _pending, ...required } = RESTORED_FROM;
    withOrigin({ ...RESTORED_FROM, repositoryMismatch: { recorded: "a", current: 5, confirmedAt: "now" }, notePending: "yes", futureField: "x" });
    expect(read()?.restoredFrom).toEqual(required);
    withOrigin(RESTORED_FROM);
    expect(read()?.restoredFrom).toEqual(RESTORED_FROM);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("flow 534: the restored and outputWithheld line flags survive a load-then-persist round trip; any value but true is dropped", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-restored-flags-"));
  try {
    const created = createSession({ cwd: proj, dataDir });
    const history = [
      { role: "user" as const, content: "first", restored: true as const },
      { role: "assistant" as const, content: "", toolCalls: [{ id: "c1", name: "shell_exec", arguments: "{}" }], restored: true as const },
      { role: "tool" as const, content: "preview", toolCallId: "c1", restored: true as const, outputWithheld: true as const },
      { role: "user" as const, content: "typed after the restore" },
    ];
    const flags = (messages: readonly { restored?: true; outputWithheld?: true }[]): unknown[] =>
      messages.map((m) => ({ restored: m.restored, outputWithheld: m.outputWithheld }));
    const expected = [
      { restored: true, outputWithheld: undefined },
      { restored: true, outputWithheld: undefined },
      { restored: true, outputWithheld: true },
      { restored: undefined, outputWithheld: undefined },
    ];

    let handle = persistHistory(created, history, { archive: history });
    const loaded = loadContext(proj, created.summary.id, dataDir);
    expect(flags(loaded)).toEqual(expected);
    expect(flags(loadArchive(proj, created.summary.id, dataDir))).toEqual(expected);
    expect(Object.keys(loaded[3] ?? {})).not.toContain("restored");
    expect(Object.keys(loaded[0] ?? {})).not.toContain("outputWithheld");

    handle = persistHistory(handle, loaded, { archive: loaded });
    expect(flags(loadContext(proj, created.summary.id, dataDir))).toEqual(expected);
    expect(readFileSync(path.join(handle.dir, "transcript.jsonl"), "utf8").split("\n")[2]).toContain('"outputWithheld":true');

    // A file edited by hand: only the literal `true` is a flag.
    const stored = readFileSync(path.join(handle.dir, "context.jsonl"), "utf8").replaceAll('"restored":true', '"restored":"yes"').replaceAll('"outputWithheld":true', '"outputWithheld":1');
    expect(stored).toContain('"restored":"yes"');
    const edited = createSession({ cwd: proj, dataDir });
    writeFileSync(path.join(edited.dir, "context.jsonl"), stored);
    const reread = loadContext(proj, edited.summary.id, dataDir);
    expect(reread).toHaveLength(4);
    expect(flags(reread)).toEqual(expected.map(() => ({ restored: undefined, outputWithheld: undefined })));
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("a fork of a restored session keeps the origin record, and a note that was not handed over yet stays pending for the fork", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-restored-fork-"));
  try {
    const restored = createSession({ cwd: proj, dataDir, title: "restored", restoredFrom: RESTORED_FROM });
    persistHistory(restored, [{ role: "user", content: "from the other machine", restored: true }]);

    // Forked before the first turn: the note was never given, so the fork still owes it.
    const early = forkSession({ cwd: proj, sourceIdOrPrefix: restored.summary.id, dataDir });
    expect(early.handle.summary.restoredFrom).toEqual(RESTORED_FROM);
    expect(readSessionRestoredFrom(early.handle.dir)).toEqual(RESTORED_FROM);
    expect(findSession(proj, early.handle.summary.id, dataDir)?.parentSessionId).toBe(restored.summary.id);

    // The first turn hands the note over: two lines of this machine after the restored one, then the turn itself.
    expect(clearRestoreNotePending(restored.dir)).toBe(true);
    persistHistory(restored, [
      { role: "user", content: "from the other machine", restored: true },
      { role: "user", content: "the record", provenance: "harness", injected: true },
      { role: "user", content: "the notice", provenance: "harness", injected: true },
      { role: "user", content: "the first prompt here" },
    ]);
    const { notePending: _pending, ...withoutPending } = RESTORED_FROM;
    // Forked after the note was handed over: the record travels, the note is not owed twice.
    const late = forkSession({ cwd: proj, sourceIdOrPrefix: restored.summary.id, dataDir });
    expect(readSessionRestoredFrom(late.handle.dir)).toEqual(withoutPending);
    expect(readSessionRestoredFrom(forkSession({ cwd: proj, sourceIdOrPrefix: restored.summary.id, dataDir, throughArchiveCount: 3 }).handle.dir)).toEqual(withoutPending);
    // Forked at a point before the note lines: the fork has restored lines and no note, so it owes one of its own.
    const before = forkSession({ cwd: proj, sourceIdOrPrefix: restored.summary.id, dataDir, throughArchiveCount: 1 });
    expect(loadArchive(proj, before.handle.summary.id, dataDir).map((line) => line.content)).toEqual(["from the other machine"]);
    expect(readSessionRestoredFrom(before.handle.dir)).toEqual(RESTORED_FROM);
    expect(clearRestoreNotePending(before.handle.dir)).toBe(true);
    // Handing the note over in the fork leaves the source's record as it was.
    expect(clearRestoreNotePending(early.handle.dir)).toBe(true);
    expect(readSessionRestoredFrom(restored.dir)).toEqual(withoutPending);

    // A session that was never restored forks without a record.
    const plain = createSession({ cwd: proj, dataDir, title: "plain" });
    expect("restoredFrom" in forkSession({ cwd: proj, sourceIdOrPrefix: plain.summary.id, dataDir }).handle.summary).toBe(false);
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  }
});

test("titleFromPrompt reads only the start of a long line, and the title is the one the whole line gives", () => {
  // Control characters fill the first scan window, so the title text lies past it.
  expect(titleFromPrompt(`${"\u0007".repeat(5_000)}the title text`)).toBe("the title text");
  // A long line of visible text: decided by its first characters, whatever follows.
  expect(titleFromPrompt("word ".repeat(40_000))).toBe(`${"word ".repeat(12).slice(0, 57)}…`);
  expect(titleFromPrompt(`${"x".repeat(1_024)}\u001b`)).toBe(`${"x".repeat(57)}…`);
  // A character of two code units across the scan boundary is not halved into the title.
  expect(titleFromPrompt(`${" ".repeat(1_023)}\u{1f680} launch`)).toBe("\u{1f680} launch");
});

// Flow 542 (review r1 F-024): a text the operator's assistant sent keeps its `assistant` mark across the store, as a
// Telegram line keeps `telegram`; any other value, or a non-user role, is dropped on both the write and the read path.
test("a user message's source mark (assistant, telegram) is written to the transcript and read back; other values are dropped", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-source-mark-"));
  try {
    const handle = createSession({ cwd: proj, dataDir });
    persistHistory(handle, [
      { role: "user", content: "from the assistant", provenance: "project", source: "assistant" },
      { role: "user", content: "from the phone", provenance: "project", source: "telegram" },
      { role: "user", content: "from the operator", provenance: "project" },
    ]);
    const written = readFileSync(path.join(handle.dir, "context.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { content: string; source?: string });
    expect(written.map((row) => [row.content, row.source])).toEqual([
      ["from the assistant", "assistant"],
      ["from the phone", "telegram"],
      ["from the operator", undefined],
    ]);
    expect(loadContext(proj, handle.summary.id, dataDir).map((m) => [m.content, m.source])).toEqual([
      ["from the assistant", "assistant"],
      ["from the phone", "telegram"],
      ["from the operator", undefined],
    ]);

    // The read path alone: a transcript line written by hand keeps `assistant` on a user message and drops it from any
    // other role and any unknown value.
    const lines = [
      { role: "user", content: "hand assistant", ts: "t", kind: "message", source: "assistant" },
      { role: "user", content: "hand unknown", ts: "t", kind: "message", source: "hub" },
      { role: "assistant", content: "hand model", ts: "t", kind: "message", source: "assistant" },
    ];
    rmSync(path.join(handle.dir, "preservation"), { recursive: true, force: true });
    writeFileSync(path.join(handle.dir, "context.jsonl"), `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`);
    expect(loadContext(proj, handle.summary.id, dataDir).map((m) => [m.content, m.source])).toEqual([
      ["hand assistant", "assistant"],
      ["hand unknown", undefined],
      ["hand model", undefined],
    ]);
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

// --- Plan notes: the execution plan as the model was shown it lives in the history ---

/** A request's messages without the append times, which no provider is sent. */
const asSent = (messages: NormalizedRequest["messages"]) => messages.map(({ ts: _ts, ...message }) => message);

test("plan notes survive save and resume, and the resumed turn's request extends the previous turn's last one", async () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-plan-resume-"));
  try {
    writeFileSync(path.join(proj, "a.txt"), "alpha\n");
    const created = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    const dir = created.handle.dir;
    await setExecutionPlan(dir, { expectedRevision: 0, items: [{ id: "implement", title: "Implement it", status: "in_progress" }] });
    const tools = [...builtinReadOnlyTools(proj), ...executionPlanTools(() => dir)];
    const slateSession = { dir, cwd: proj, opened: true };
    const controlNonce = "resume-nonce";
    // One note after the operator's line (merged into it), one after a tool result (a message of its own).
    const first = scriptedProvider(
      [
        callRound("r", "read_file", JSON.stringify({ path: "a.txt" })),
        callRound("u", "plan_update", JSON.stringify({ expectedRevision: 1, updates: [{ itemId: "implement", status: "completed" }] })),
        okReply,
      ],
      { exhausted: "empty" },
    );
    const history = created.history;
    await runAgentTurn(collectingIo().io, makeDeps(first.provider, { tools, controlNonce, maxRounds: 10 }), history, "work", { slateSession });
    const saved = history.filter((message) => message.planNote !== undefined);
    expect(saved).toHaveLength(2);
    persistHistory(created.handle, history, { provider: "p", model: "m" });

    const resumed = openSession({ cwd: proj, dataDir, resumeId: created.handle.summary.id });
    for (const loaded of [resumed.history, resumed.archive]) {
      expect(loaded.filter((message) => message.planNote !== undefined).map((m) => [m.planNote, m.content, m.provenance, m.injected])).toEqual(
        saved.map((m) => [m.planNote, m.content, m.provenance, m.injected]),
      );
    }

    const second = scriptedProvider([okReply], { exhausted: "empty" });
    await runAgentTurn(collectingIo().io, makeDeps(second.provider, { tools, controlNonce, maxRounds: 10 }), resumed.history, "again", { slateSession });

    const last = first.requests.at(-1)!;
    const next = second.requests[0]!;
    expect(next.systemInstruction).toBe(last.systemInstruction);
    expect(asSent(next.messages).slice(0, last.messages.length)).toEqual(asSent(last.messages));
    // The unchanged plan is not appended a second time.
    expect(resumed.history.filter((message) => message.planNote !== undefined)).toHaveLength(2);
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

test("a plan note never names the session: not its title, not its stored request", () => {
  const dataDir = tempData();
  const proj = mkdtempSync(path.join(tmpdir(), "keryx-plan-title-"));
  try {
    const notes: NormalizedMessage[] = duePlanNotes([], "Current execution plan (revision 1):\n- a [pending]: A", "catch up", "t");
    const only = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    const untitled = persistHistory(only.handle, notes);
    expect(untitled.summary.title).toBe("New session");
    expect(untitled.summary.request).toBeUndefined();

    // A rewind or a compaction can leave a note ahead of the first line the operator typed.
    const mixed = openSession({ cwd: proj, dataDir, provider: "p", model: "m" });
    const titled = persistHistory(mixed.handle, [...notes, { role: "user", content: "fix the parser" }]);
    expect(titled.summary.title).toBe("fix the parser");
    expect(titled.summary.request).toBe("fix the parser");

    const exported = exportSessionMarkdown(proj, mixed.handle.summary.id, dataDir);
    expect(exported).toContain("fix the parser");
    expect(exported).not.toContain("Current execution plan");
    expect(exported).not.toContain("catch up");
  } finally {
    rmSync(proj, { recursive: true, force: true });
    rmSync(dataDir, { recursive: true, force: true });
  }
});

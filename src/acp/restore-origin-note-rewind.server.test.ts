// Review LOGIC-W23-001 (hub-session-sync specification 5.4.4): the origin note of a restored session is in
// front of the turn that takes it, so a `/rewind` of that turn with its conversation keeps the note. Taking
// the note clears its pending flag for good; a rewind that removed the two lines left every later turn
// without them.

import { afterEach, expect, test } from "bun:test";
import path from "node:path";
import type { NormalizedMessage } from "../harness/provider/types";
import { createSession, loadContext, persistHistory, readSessionRestoredFrom, type SessionHandle, type SessionRestoredFrom } from "../session/store";
import { restoreUploadedLines } from "../session/sync/restore-lines";
import { isRestoreOriginNoteLine } from "../session/sync/restore-note";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_AGENT_METHODS } from "./protocol";
import { driveTurn, shellHarness, textRound, toolRound, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 30_000;
const FIRST_LINE = "Where did we stop?";
const SECOND_LINE = "Start over from here.";

const open: ShellHarness[] = [];
afterEach(async () => {
  for (const h of open.splice(0)) await h.end();
});

/** A session as a restore leaves it, in the store the server of `h` reads. */
function restoredSession(h: ShellHarness): SessionHandle {
  const restoredFrom: SessionRestoredFrom = {
    hubUrl: "https://hub.example.test",
    hubSessionId: "hub-session-1",
    generation: 0,
    seq: 2,
    originMachineLabel: "origin-machine",
    originProjectPath: "/work/origin-repo",
    git: { remote: "git.example.test/org/repo", branch: "trunk", head: "a".repeat(40), dirty: false },
    restoredAt: "2026-12-08T12:00:00.000Z",
    withheldOutputs: 0,
    notePending: true,
  };
  const lines = restoreUploadedLines([
    { kind: "message", role: "user", content: "List the project files", provenance: "project" },
    { kind: "message", role: "assistant", content: "There are two files.", provenance: "model" },
  ]);
  if (!lines.ok) throw new Error(`the fixture lines are not valid uploaded lines: ${lines.error.reason}`);
  const created = createSession({ cwd: h.projectDir, dataDir: path.join(h.projectDir, "data"), title: "Restored", restoredFrom });
  return persistHistory(created, lines.messages, { archive: lines.messages });
}

async function command(h: ShellHarness, sessionId: string, args?: string): Promise<{ text: string; effects: string[] | undefined }> {
  const id = h.request(KERYX_ACP_EXTENSION_METHODS.command, { sessionId, name: "rewind", ...(args !== undefined ? { args } : {}) });
  const reply = await h.waitFor((f) => f.id === id);
  if (reply.result === undefined) throw new Error(`rewind: ${JSON.stringify(reply.error)}`);
  const effects = (reply.result["_meta"] as { keryx?: { effects?: string[] } } | undefined)?.keryx?.effects;
  return { text: reply.result["text"] as string, effects };
}

const stored = (h: ShellHarness, sessionId: string): NormalizedMessage[] => loadContext(h.projectDir, sessionId, path.join(h.projectDir, "data"));
const noteLines = (messages: readonly NormalizedMessage[]): NormalizedMessage[] => messages.filter(isRestoreOriginNoteLine);

test("a /rewind of the first turn of a restored session keeps the origin note, and the next turn is sent it", async () => {
  const h = shellHarness({
    storedMode: "trust",
    // The mutating call gives the first turn its rewind snapshot.
    rounds: [toolRound("x1", "shell_exec", { command: "echo changed > rewound.txt" }), textRound("first answer"), textRound("second answer")],
  });
  open.push(h);
  await h.initialize();
  const handle = restoredSession(h);
  const sessionId = handle.summary.id;
  const loadId = h.request(ACP_AGENT_METHODS.sessionLoad, { sessionId, cwd: h.projectDir, mcpServers: [] });
  expect((await h.waitFor((f) => f.id === loadId && f.method === undefined)).error).toBeUndefined();

  expect((await driveTurn(h, sessionId, FIRST_LINE)).reply.error).toBeUndefined();
  const afterFirst = stored(h, sessionId);
  expect(noteLines(afterFirst)).toHaveLength(2);
  expect(readSessionRestoredFrom(handle.dir)?.notePending).toBeUndefined();

  expect((await command(h, sessionId, "1 history")).text).toContain("/rewind confirm");
  expect((await command(h, sessionId, "confirm")).effects).toEqual(["transcript"]);

  // The turn is gone; the two lines of the note stay, record first, after the restored lines.
  const afterRewind = stored(h, sessionId);
  expect(afterRewind.some((message) => message.content.includes(FIRST_LINE))).toBe(false);
  expect(afterRewind.map((message) => message.content)).toEqual([
    "List the project files",
    "There are two files.",
    ...noteLines(afterFirst).map((message) => message.content),
  ]);

  // The next turn's history, which is what the model is sent, holds the note once, in front of the person's line.
  expect((await driveTurn(h, sessionId, SECOND_LINE)).reply.error).toBeUndefined();
  const afterSecond = stored(h, sessionId);
  expect(noteLines(afterSecond)).toHaveLength(2);
  const person = afterSecond.findIndex((message) => message.content.includes(SECOND_LINE));
  expect(afterSecond.slice(person - 2, person).every(isRestoreOriginNoteLine)).toBe(true);
}, TIMEOUT_MS);

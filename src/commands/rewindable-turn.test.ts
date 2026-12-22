// The start of a turn in a shell that keeps rewind points (hub-session-sync, owner decision of 2026-12-09):
// `/rewind` to the first turn of a session restored from the Team Hub keeps the note that says where the
// session was restored from.
//
// The readline shell and the full-screen shell both start a turn through `beginRewindableTurn`. The readline
// shell is driven end to end in shell-restored-session.test.ts. The full-screen shell cannot be launched
// without a terminal, so this file is its proof: it runs the function that shell calls against a real stored
// session and applies the same conversation rewind its `/rewind` applies.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NormalizedMessage, ProviderDescription } from "../harness/provider/types";
import { applyConversationRewind } from "../rewind/history";
import { createSession, loadArchive, persistHistory, readSessionRestoredFrom, type SessionHandle, type SessionRestoredFrom } from "../session/store";
import { isRestoreOriginNoteLine } from "../session/sync/restore-note";
import { generateControlNonce, harnessEnvelopePrefix, type AgentDeps } from "./agent";
import { beginRewindableTurn } from "./rewindable-turn";

const NOW = "2026-12-09T09:00:00.000Z";
const DESCRIPTION: ProviderDescription = {
  capabilities: {
    streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false,
    promptCaching: false, vision: false, tokenCounting: false, modelListing: false,
  },
  descriptor: { providerId: "scripted" },
};

let root: string;
let cwd: string;
let savedDataDir: string | undefined;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-rewindable-turn-"));
  cwd = path.join(root, "repo");
  mkdirSync(cwd, { recursive: true });
  savedDataDir = process.env.KERYX_DATA_DIR;
  process.env.KERYX_DATA_DIR = path.join(root, "data");
});

afterEach(() => {
  if (savedDataDir === undefined) delete process.env.KERYX_DATA_DIR;
  else process.env.KERYX_DATA_DIR = savedDataDir;
  rmSync(root, { recursive: true, force: true });
});

const restoredFrom: SessionRestoredFrom = {
  hubUrl: "https://hub.example.test", hubSessionId: "hub-session-1", generation: 0, seq: 4,
  originMachineLabel: "origin-machine", originProjectPath: "/work/origin-repo",
  git: { remote: "git.example.test/org/repo", branch: "trunk", head: "a".repeat(40), dirty: false },
  restoredAt: NOW, withheldOutputs: 0, notePending: true,
};

const RESTORED: NormalizedMessage[] = [
  { role: "user", content: "earlier question" },
  { role: "assistant", content: "earlier answer" },
  { role: "user", content: "another earlier question" },
  { role: "assistant", content: "another earlier answer" },
];

/** A shell's view of one open session: the live history, its archive, and the rewind points it recorded. */
function shellWith(session: SessionHandle, deps: { controlNonce?: string | undefined } = {}) {
  const history = RESTORED.map((message) => ({ ...message }));
  const archive = history.slice();
  const points: { archiveIndex: number | null; prompt: string }[] = [];
  const changes: string[] = [];
  const syncArchive = (): void => { archive.push(...history.slice(archive.length)); };
  /** Set to stop the turn that is being started. */
  const stop = { now: false };
  const begin = (prompt: string, origin?: "agent-message"): Promise<boolean> => beginRewindableTurn({
    cancelled: () => stop.now,
    io: { onHistoryChange: (kind) => { changes.push(kind); } },
    deps: { provider: { describe: () => DESCRIPTION }, cwd, now: () => NOW, controlNonce: generateControlNonce(), ...deps } as unknown as AgentDeps,
    history,
    turn: { slateSession: { dir: session.dir, cwd, opened: false }, ...(origin !== undefined ? { origin } : {}) },
    syncArchive,
    archive: () => archive,
    recorder: { beginTurn: (input) => { points.push(input); } },
    prompt,
  });
  /** What the turn itself then adds: the person's message and the answer. */
  const turn = (line: string): void => {
    history.push({ role: "user", content: line }, { role: "assistant", content: `answer to ${line}` });
    syncArchive();
  };
  /** `/rewind N history`, as both shells apply it. */
  const rewindTo = (archiveIndex: number) => applyConversationRewind({
    history, archive, archiveIndex, canPersist: () => true,
    persist: (nextHistory, nextArchive) => { persistHistory(session, [...nextHistory], { archive: [...nextArchive] }); },
  });
  return { history, archive, points, changes, begin, turn, rewindTo, stop };
}

const restoredSession = (): SessionHandle => persistHistory(createSession({ cwd, title: "restored", restoredFrom }), RESTORED, { archive: RESTORED });

describe("the start of a turn in a shell that keeps rewind points", () => {
  test("the first turn of a restored session records its rewind point behind the origin note", async () => {
    const session = restoredSession();
    const nonce = generateControlNonce();
    const shell = shellWith(session, { controlNonce: nonce });

    await shell.begin("first question");

    // The record and the shell's own line are in the history, and the point names the line after them.
    expect(shell.history).toHaveLength(RESTORED.length + 2);
    expect(shell.history.slice(-2).every(isRestoreOriginNoteLine)).toBe(true);
    expect(shell.history.at(-1)?.content.startsWith(`${harnessEnvelopePrefix(nonce)} `)).toBe(true);
    expect(shell.history.at(-2)?.content).toContain(JSON.stringify("origin-machine"));
    expect(shell.points).toEqual([{ archiveIndex: RESTORED.length + 2, prompt: "first question" }]);
    // The shell was told its history changed, so the note is stored before the turn runs.
    expect(shell.changes).toEqual(["user"]);
    expect(readSessionRestoredFrom(session.dir)?.notePending).toBeUndefined();
  });

  test("a first turn stopped while the note was being prepared leaves no rewind point, and the next turn records its own behind the note", async () => {
    const session = restoredSession();
    const shell = shellWith(session);

    // Esc lands while the start of the turn waits for the state of the checkout.
    const starting = shell.begin("stopped question");
    shell.stop.now = true;
    expect(await starting).toBe(false);

    expect(shell.points).toEqual([]);
    // The note was given and is the session's: it stays, and it is not owed again.
    expect(shell.history).toHaveLength(RESTORED.length + 2);
    expect(shell.history.slice(-2).every(isRestoreOriginNoteLine)).toBe(true);
    expect(readSessionRestoredFrom(session.dir)?.notePending).toBeUndefined();

    shell.stop.now = false;
    expect(await shell.begin("next question")).toBe(true);
    expect(shell.history).toHaveLength(RESTORED.length + 2);
    expect(shell.points).toEqual([{ archiveIndex: RESTORED.length + 2, prompt: "next question" }]);
  });

  test("a rewind to that first turn cuts the person's message and keeps the note", async () => {
    const session = restoredSession();
    const shell = shellWith(session);
    await shell.begin("first question");
    shell.turn("first question");
    const note = shell.history.slice(RESTORED.length, RESTORED.length + 2).map((line) => line.content);

    const rewound = shell.rewindTo(shell.points[0]?.archiveIndex ?? -1);

    expect(rewound).toEqual({ ok: true, removed: 2 });
    expect(shell.history.map((line) => line.content)).toEqual([...RESTORED.map((line) => line.content), ...note]);
    expect(shell.archive.map((line) => line.content)).toEqual(shell.history.map((line) => line.content));
    // What was stored for the session holds the note too, so a later resume still has it.
    expect(loadArchive(cwd, session.summary.id).slice(-2).map((line) => line.content)).toEqual(note);

    // The next turn starts behind the note again and is not given a second one.
    await shell.begin("second question");
    expect(shell.history.filter(isRestoreOriginNoteLine)).toHaveLength(2);
    expect(shell.points.at(-1)).toEqual({ archiveIndex: RESTORED.length + 2, prompt: "second question" });
  });

  test("a turn that is not the person's own gets no note, and the note stays owed", async () => {
    const session = restoredSession();
    const shell = shellWith(session);

    await shell.begin("<hc from=\"peer\">hello</hc>", "agent-message");

    expect(shell.history).toHaveLength(RESTORED.length);
    expect(shell.points).toEqual([{ archiveIndex: RESTORED.length, prompt: "<hc from=\"peer\">hello</hc>" }]);
    expect(readSessionRestoredFrom(session.dir)?.notePending).toBe(true);
  });

  test("a shell without a control nonce of its own leaves the note to the turn", async () => {
    const session = restoredSession();
    const shell = shellWith(session, { controlNonce: undefined });

    await shell.begin("first question");

    expect(shell.history).toHaveLength(RESTORED.length);
    expect(shell.points).toEqual([{ archiveIndex: RESTORED.length, prompt: "first question" }]);
    expect(readSessionRestoredFrom(session.dir)?.notePending).toBe(true);
  });

  test("a session that was not restored starts its turn at the end of the archive", async () => {
    const session = persistHistory(createSession({ cwd, title: "local" }), RESTORED, { archive: RESTORED });
    const shell = shellWith(session);

    await shell.begin("a question");

    expect(shell.history).toHaveLength(RESTORED.length);
    expect(shell.points).toEqual([{ archiveIndex: RESTORED.length, prompt: "a question" }]);
    expect(shell.changes).toEqual([]);
  });
});

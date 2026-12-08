import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSession } from "../store";
import { enqueueOutboxEntry, readOutboxEntry, recordOutboxBlocked, recordOutboxFailure, removeOutboxEntry } from "./outbox";
import { SESSION_SYNC_STATE_FILE, writeSessionSyncState, writeSessionSyncStop } from "./state";
import {
  SESSION_SYNC_SENT_LINE,
  noteSessionSyncOutcome,
  resetSessionSyncStatusFeed,
  sessionSyncOutcomeObserver,
  sessionSyncStatus,
  sessionSyncStatusLine,
  sessionSyncNoticesSlot,
  sessionSyncStatusListenerCount,
  sessionSyncStatusText,
  subscribeSessionSyncNotices,
  subscribeSessionSyncStatus,
  type SessionSyncStatusChange,
} from "./status";

/**
 * The state `keryx sessions list` shows, derived from the records the real
 * outbox and sync-state writers leave. No network and no Hub: this reads files.
 */

const roots: string[] = [];

/** A session in a checkout of its own; under the data directory of `beside` when given, else under its own. */
function fixture(beside?: { dataDir: string }): { dataDir: string; dir: string; ref: { sessionId: string; sessionDir: string; projectPath: string } } {
  const root = mkdtempSync(path.join(tmpdir(), "keryx-sync-status-"));
  roots.push(root);
  const dataDir = beside?.dataDir ?? path.join(root, "data");
  const cwd = path.join(root, "checkout");
  mkdirSync(cwd, { recursive: true });
  const handle = createSession({ cwd, dataDir, provider: "fixture-provider", model: "fixture-model" });
  return { dataDir, dir: handle.dir, ref: { sessionId: handle.summary.id, sessionDir: handle.dir, projectPath: handle.summary.projectPath } };
}

const at = (iso: string) => () => iso;
const SYNCED = { hubUrl: "https://hub.example", hubProjectId: "project-1", hubSessionId: "hub-session-1", generation: 0, seq: 4, contextVersion: 1, prefixDigest: "a".repeat(64) };
const outboxFile = (dataDir: string, dir: string): string =>
  path.join(dataDir, "sync", "outbox", `${createHash("sha256").update(dir).digest("hex")}.json`);

afterEach(() => {
  resetSessionSyncStatusFeed();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("sessionSyncStatus", () => {
  test("no record at all is none", () => {
    const { dataDir, dir } = fixture();
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({ state: "none" });
  });

  test("a queued turn is pending, with zero attempts and the time it was queued", () => {
    const { dataDir, dir, ref } = fixture();
    enqueueOutboxEntry(ref, dataDir, at("2030-01-01T00:00:00.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({ state: "pending", attempts: 0, at: "2030-01-01T00:00:00.000Z" });
  });

  test("a sync state without an entry is synced, at the last acknowledged upload", () => {
    const { dataDir, dir } = fixture();
    writeSessionSyncState(dir, SYNCED, at("2030-01-02T00:00:00.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({ state: "synced", at: "2030-01-02T00:00:00.000Z" });
  });

  test("a synced session with a new queued turn is pending again", () => {
    const { dataDir, dir, ref } = fixture();
    writeSessionSyncState(dir, SYNCED, at("2030-01-02T00:00:00.000Z"));
    enqueueOutboxEntry(ref, dataDir, at("2030-01-03T00:00:00.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toMatchObject({ state: "pending", at: "2030-01-03T00:00:00.000Z" });
  });

  test("retrying and failing carry the last error's code, message, time and the attempt count", () => {
    const { dataDir, dir, ref } = fixture();
    enqueueOutboxEntry(ref, dataDir, at("2030-01-01T00:00:00.000Z"));
    recordOutboxFailure(dir, "retrying", { code: "transport", message: "the Hub did not answer", nextAttemptAt: "2030-01-01T00:00:10.000Z" }, dataDir, at("2030-01-01T00:00:05.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({
      state: "retrying", reason: "transport", detail: "the Hub did not answer", attempts: 1, at: "2030-01-01T00:00:05.000Z",
    });
    recordOutboxFailure(dir, "failing", { code: "not-found", message: "the Hub does not know this session", nextAttemptAt: "2030-01-01T00:20:00.000Z" }, dataDir, at("2030-01-01T00:05:00.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({
      state: "failing", reason: "not-found", detail: "the Hub does not know this session", attempts: 2, at: "2030-01-01T00:05:00.000Z",
    });
  });

  test("blocked names what blocks it and does not count an attempt", () => {
    const { dataDir, dir, ref } = fixture();
    enqueueOutboxEntry(ref, dataDir, at("2030-01-01T00:00:00.000Z"));
    recordOutboxBlocked(dir, { code: "token-missing", message: "no token in the environment", nextAttemptAt: "2030-01-01T00:15:00.000Z" }, dataDir, at("2030-01-01T00:00:01.000Z"));
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({
      state: "blocked", reason: "token-missing", detail: "no token in the environment", attempts: 0, at: "2030-01-01T00:00:01.000Z",
    });
  });

  test("a stop record is stopped whatever the outbox holds", () => {
    const { dataDir, dir, ref } = fixture();
    writeSessionSyncState(dir, SYNCED, at("2030-01-02T00:00:00.000Z"));
    writeSessionSyncStop(dir, { code: "session-deleted", message: "deleted on the Hub" }, undefined, at("2030-01-04T00:00:00.000Z"));
    const stopped = { state: "stopped", reason: "session-deleted", detail: "deleted on the Hub", at: "2030-01-04T00:00:00.000Z" } as const;
    expect(sessionSyncStatus(dir, { dataDir })).toEqual(stopped);
    enqueueOutboxEntry(ref, dataDir);
    expect(readOutboxEntry(dir, dataDir)).toBeDefined();
    expect(sessionSyncStatus(dir, { dataDir })).toEqual(stopped);
  });

  test("a record that cannot be read counts as absent and never throws", () => {
    const { dataDir, dir, ref } = fixture();
    // A damaged sync state alone: nothing is known.
    writeFileSync(path.join(dir, SESSION_SYNC_STATE_FILE), "{ not json");
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({ state: "none" });
    // With a usable entry beside it the entry still shows.
    enqueueOutboxEntry(ref, dataDir);
    expect(sessionSyncStatus(dir, { dataDir }).state).toBe("pending");
    // A damaged entry beside a usable state: the state shows.
    writeSessionSyncState(dir, SYNCED);
    writeFileSync(outboxFile(dataDir, dir), "[1, 2");
    expect(readOutboxEntry(dir, dataDir)).toBeUndefined();
    expect(sessionSyncStatus(dir, { dataDir }).state).toBe("synced");
    // Both damaged, and a directory that does not exist.
    writeFileSync(path.join(dir, SESSION_SYNC_STATE_FILE), "\u0000");
    expect(sessionSyncStatus(dir, { dataDir })).toEqual({ state: "none" });
    expect(sessionSyncStatus(path.join(dir, "no-such-session"), { dataDir })).toEqual({ state: "none" });
    // A data directory that is a file.
    const blocker = path.join(path.dirname(dataDir), "not-a-directory");
    writeFileSync(blocker, "");
    expect(sessionSyncStatus(dir, { dataDir: blocker })).toEqual({ state: "none" });
  });
});

/**
 * The change feed, driven the way the sender drives it: the real outbox and
 * sync-state writers leave a record, then the outcome is noted. Nothing here
 * starts a sender or opens a connection.
 */
describe("the status change feed", () => {
  /** A token-shaped string that must never reach a line; assembled so no scanner reads it as a credential. */
  const FAKE_TOKEN = "khp_" + "f4K3".repeat(8);
  const later = "2030-01-01T00:20:00.000Z";

  function world() {
    const { dataDir, dir, ref } = fixture();
    const changes: SessionSyncStatusChange[] = [];
    const unsubscribe = subscribeSessionSyncStatus((change) => { changes.push(change); });
    const note = (): void => { noteSessionSyncOutcome(dir, { dataDir }); };
    return {
      dataDir, dir, ref, changes, unsubscribe, note,
      states: () => changes.map((change) => change.status.state),
      lines: () => changes.map((change) => sessionSyncStatusLine(change)),
      queue: (): void => { enqueueOutboxEntry(ref, dataDir); },
      fail: (state: "retrying" | "failing", code = "transport", message = "the Hub did not answer"): void => {
        recordOutboxFailure(dir, state, { code, message, nextAttemptAt: later }, dataDir);
      },
      block: (code: string, message: string): void => { recordOutboxBlocked(dir, { code, message, nextAttemptAt: later }, dataDir); },
      synced: (): void => {
        writeSessionSyncState(dir, SYNCED);
        removeOutboxEntry(dir, dataDir);
      },
    };
  }

  test("a session retried ten times for one reason is one notification, and the listener hears it before the call returns", () => {
    const w = world();
    w.queue();
    for (let attempt = 0; attempt < 10; attempt += 1) {
      w.fail("retrying");
      const before = w.changes.length;
      w.note();
      // Synchronous: the first note has told the listener by the time it returns, the other nine tell nobody.
      expect(w.changes.length).toBe(attempt === 0 ? before + 1 : before);
    }
    expect(w.states()).toEqual(["retrying"]);
    expect(w.changes[0]).toEqual({
      sessionDir: w.dir,
      status: expect.objectContaining({ state: "retrying", reason: "transport", detail: "the Hub did not answer", attempts: 1 }),
      before: { state: "none", synced: false },
    });
  });

  test("each changed state is one notification, an unchanged one is none, and a new reason in the same state is a change", () => {
    const w = world();
    w.note();
    expect(w.states()).toEqual([]); // nothing recorded: still none
    w.queue();
    w.note();
    w.note();
    w.fail("retrying");
    w.note();
    w.fail("failing", "transport");
    w.note();
    w.note();
    w.fail("failing", "not-found", "the Hub does not know this session");
    w.note();
    w.block("token-missing", "No personal Hub token is set.");
    w.note();
    w.synced();
    w.note();
    w.note();
    expect(w.states()).toEqual(["pending", "retrying", "failing", "failing", "blocked", "synced"]);
    expect(w.changes.map((change) => change.status.reason)).toEqual([undefined, "transport", "transport", "not-found", "token-missing", undefined]);
    expect(w.changes.map((change) => change.before.state)).toEqual(["none", "pending", "retrying", "failing", "failing", "blocked"]);
  });

  test("sessions are told apart: what one was notified does not silence or wake another", () => {
    const a = world();
    const b = fixture();
    a.queue();
    a.fail("failing");
    a.note();
    enqueueOutboxEntry(b.ref, b.dataDir);
    recordOutboxFailure(b.dir, "failing", { code: "transport", message: "the Hub did not answer", nextAttemptAt: later }, b.dataDir);
    noteSessionSyncOutcome(b.dir, { dataDir: b.dataDir });
    expect(a.changes.map((change) => change.sessionDir)).toEqual([a.dir, b.dir]);
  });

  test("the sent line appears on the first synced and on a recovery, never for a synced that follows a synced", () => {
    const w = world();
    w.synced();
    w.note();
    w.queue();
    w.note();
    w.synced();
    w.note();
    expect(w.states()).toEqual(["synced", "pending", "synced"]);
    expect(w.lines()).toEqual([SESSION_SYNC_SENT_LINE, undefined, undefined]);
    w.queue();
    w.fail("failing");
    w.note();
    // The upload that follows a new turn: pending in between does not spend the recovery.
    removeOutboxEntry(w.dir, w.dataDir);
    w.queue();
    w.note();
    w.synced();
    w.note();
    expect(w.states().slice(3)).toEqual(["failing", "pending", "synced"]);
    expect(w.lines().slice(4)).toEqual([undefined, SESSION_SYNC_SENT_LINE]);
    expect(w.changes.at(-1)?.before).toEqual({ state: "pending", problem: "failing", synced: true });
    // Recovered: the next synced after a quiet turn says nothing again.
    w.queue();
    w.note();
    w.synced();
    w.note();
    expect(w.lines().at(-1)).toBeUndefined();
    expect(w.changes.at(-1)?.before.problem).toBeUndefined();
  });

  test("a retry after a block is still the block until an upload succeeds", () => {
    const w = world();
    w.queue();
    w.block("token-rejected", "The Hub rejected the token.");
    w.note();
    w.fail("retrying");
    w.note();
    w.synced();
    w.note();
    expect(w.changes.map((change) => change.before.problem)).toEqual([undefined, "blocked", "blocked"]);
  });

  test("a throwing listener is contained: the others still hear the change and the call does not throw", () => {
    const w = world();
    const heard: string[] = [];
    subscribeSessionSyncStatus(() => { throw new Error("an observer failed"); });
    subscribeSessionSyncStatus((change) => { heard.push(change.status.state); });
    w.queue();
    expect(() => { w.note(); }).not.toThrow();
    expect(heard).toEqual(["pending"]);
    expect(w.states()).toEqual(["pending"]);
  });

  test("unsubscribe ends the notifications of that listener only", () => {
    const w = world();
    const other: string[] = [];
    subscribeSessionSyncStatus((change) => { other.push(change.status.state); });
    w.queue();
    w.note();
    expect(sessionSyncStatusListenerCount()).toBe(2);
    w.unsubscribe();
    w.unsubscribe(); // twice is harmless
    expect(sessionSyncStatusListenerCount()).toBe(1);
    w.fail("failing");
    w.note();
    expect(w.states()).toEqual(["pending"]);
    expect(other).toEqual(["pending", "failing"]);
  });

  test("the sender's observer notes the session it is told about, under its data directory", () => {
    const w = world();
    w.queue();
    w.fail("failing");
    sessionSyncOutcomeObserver(w.dataDir)({ sessionDir: w.dir });
    expect(w.states()).toEqual(["failing"]);
  });

  test("one line per problem state names the state, the reason and what to do; none, pending and synced have none", () => {
    expect(sessionSyncStatusText({ state: "none" })).toBeUndefined();
    expect(sessionSyncStatusText({ state: "pending", attempts: 0 })).toBeUndefined();
    expect(sessionSyncStatusText({ state: "synced" })).toBeUndefined();
    expect(sessionSyncStatusText({ state: "retrying", reason: "transport", detail: "The Hub did not answer." }))
      .toBe("Session sync: retrying (transport): The Hub did not answer. It is tried again later.");
    expect(sessionSyncStatusText({ state: "failing", reason: "not-found", detail: "The Hub does not know this session." }))
      .toBe("Session sync: failing (not-found): The Hub does not know this session. It is tried again at a longer interval; `keryx sessions sync` tries again now.");
    expect(sessionSyncStatusText({ state: "stopped", reason: "session-deleted", detail: "Deleted on the Hub." }))
      .toBe("Session sync: stopped (session-deleted): Deleted on the Hub.");
    // The action is the one `keryx sessions sync` prints for the same block.
    expect(sessionSyncStatusText({ state: "blocked", reason: "token-missing", detail: "No personal Hub token is set." }, { tokenEnv: "KERYX_FIXTURE_SYNC_TOKEN" }))
      .toBe("Session sync: blocked (token-missing): No personal Hub token is set. Set the environment variable KERYX_FIXTURE_SYNC_TOKEN to your personal Hub token. Then `keryx sessions sync` tries again now.");
    expect(sessionSyncStatusText({ state: "blocked", reason: "sync-disabled-project", detail: "Disabled." }))
      .toBe("Session sync: blocked (sync-disabled-project): Disabled. Ask the Hub administrator to enable session sync for this project. Then `keryx sessions sync` tries again now.");
    // Without the variable's name the line still says which variable is meant.
    expect(sessionSyncStatusText({ state: "blocked", reason: "token-rejected", detail: "Rejected." }))
      .toContain("Set KERYX_HUB_TOKEN (or the variable this checkout's Hub binding names) to a personal token the Hub still accepts.");
    // A block with no action of its own, a reason nothing here knows, and a record with no reason at all.
    expect(sessionSyncStatusText({ state: "blocked", reason: "not-owner", detail: "Another person's." }))
      .toBe("Session sync: blocked (not-owner): Another person's. Then `keryx sessions sync` tries again now.");
    expect(sessionSyncStatusText({ state: "blocked", reason: "from-a-newer-version", detail: "Something." }))
      .toBe("Session sync: blocked (from-a-newer-version): Something. Then `keryx sessions sync` tries again now.");
    expect(sessionSyncStatusText({ state: "failing" })).toBe("Session sync: failing It is tried again at a longer interval; `keryx sessions sync` tries again now.");
  });

  test("a line is one line, safe to print, and holds no token: only codes, the recorded message and a variable's name", () => {
    const w = world();
    const previous = process.env.KERYX_FIXTURE_SYNC_TOKEN;
    process.env.KERYX_FIXTURE_SYNC_TOKEN = FAKE_TOKEN;
    try {
      w.queue();
      const steps: (() => void)[] = [
        () => { w.fail("retrying"); },
        () => { w.fail("failing", "unreadable", "The session's summary could not be read."); },
        () => { w.block("token-missing", "No personal Hub token is set."); },
        () => { w.block("token-rejected", "The Hub rejected the token."); },
        () => {
          writeSessionSyncState(w.dir, SYNCED);
          writeSessionSyncStop(w.dir, { code: "session-deleted", message: "deleted on the Hub" });
        },
      ];
      for (const step of steps) {
        step();
        w.note();
      }
      expect(w.states()).toEqual(["retrying", "failing", "blocked", "blocked", "stopped"]);
      for (const change of w.changes) {
        const line = sessionSyncStatusLine(change, { tokenEnv: "KERYX_FIXTURE_SYNC_TOKEN" });
        expect(line).toStartWith(`Session sync: ${change.status.state} (${change.status.reason})`);
        expect(line).not.toContain(FAKE_TOKEN);
        expect(line).not.toContain("\n");
      }
      // A damaged record cannot smuggle an escape sequence or a second line into the terminal.
      const hostile = sessionSyncStatusText({ state: "failing", reason: "unknown", detail: "first\nsecond \u001b[31mred" });
      expect(hostile).not.toContain("\n");
      expect(hostile).not.toContain("\u001b");
    } finally {
      if (previous === undefined) delete process.env.KERYX_FIXTURE_SYNC_TOKEN;
      else process.env.KERYX_FIXTURE_SYNC_TOKEN = previous;
    }
  });

  test("a shell's notices: failing, blocked and stopped print, retrying and pending do not, and synced prints only as a recovery", () => {
    const w = world();
    const other = fixture(w);
    const printed: string[] = [];
    let open: string | undefined = w.dir;
    const notices = subscribeSessionSyncNotices(() => open, (line) => { printed.push(line); }, { dataDir: w.dataDir });
    // A first upload that simply works is not news in a shell.
    w.synced();
    w.note();
    w.queue();
    w.note();
    w.fail("retrying");
    w.note();
    expect(printed).toEqual([]);
    w.fail("failing");
    w.note();
    expect(printed).toEqual(["Session sync: failing (transport): the Hub did not answer It is tried again at a longer interval; `keryx sessions sync` tries again now."]);
    w.synced();
    w.note();
    expect(printed.slice(1)).toEqual([SESSION_SYNC_SENT_LINE]);
    // A retry that recovers without ever failing is silent on both ends.
    w.queue();
    w.fail("retrying");
    w.note();
    w.synced();
    w.note();
    expect(printed).toHaveLength(2);
    w.queue();
    w.block("sync-disabled-hub", "Session sync is disabled for this Hub by its administrator.");
    w.note();
    writeSessionSyncStop(w.dir, { code: "session-deleted", message: "deleted on the Hub" });
    w.note();
    expect(printed.slice(2).map((line) => line.slice(0, 22))).toEqual(["Session sync: blocked ", "Session sync: stopped "]);
    // Another session's failure is not this shell's to print, until the shell has that session open.
    enqueueOutboxEntry(other.ref, other.dataDir);
    recordOutboxFailure(other.dir, "failing", { code: "transport", message: "the Hub did not answer", nextAttemptAt: later }, other.dataDir);
    noteSessionSyncOutcome(other.dir, { dataDir: other.dataDir });
    expect(printed).toHaveLength(4);
    open = other.dir;
    // The same state and reason again: the feed told it once, to nobody, and tells it no second time.
    recordOutboxFailure(other.dir, "failing", { code: "transport", message: "the Hub did not answer", nextAttemptAt: later }, other.dataDir);
    noteSessionSyncOutcome(other.dir, { dataDir: other.dataDir });
    expect(printed).toHaveLength(4);
    // The shell says it switched: the problem of the session it shows now is read and printed, once.
    notices.refresh();
    notices.refresh();
    expect(printed.slice(4)).toEqual(["Session sync: failing (transport): the Hub did not answer It is tried again at a longer interval; `keryx sessions sync` tries again now."]);
    // A new reason in the same state is a change.
    recordOutboxFailure(other.dir, "failing", { code: "not-found", message: "gone", nextAttemptAt: later }, other.dataDir);
    noteSessionSyncOutcome(other.dir, { dataDir: other.dataDir });
    expect(printed.slice(5).map((line) => line.slice(0, 35))).toEqual(["Session sync: failing (not-found): "]);
    // After the shell finalized, nothing more is printed.
    notices.stop();
    recordOutboxFailure(other.dir, "failing", { code: "transport", message: "again", nextAttemptAt: later }, other.dataDir);
    noteSessionSyncOutcome(other.dir, { dataDir: other.dataDir });
    notices.refresh();
    expect(printed).toHaveLength(6);
  });

  /** A shell's notices over one data directory, with the session it has open in the test's hands. */
  function shell(dataDir: string, first: string | undefined) {
    const printed: string[] = [];
    const state = { open: first };
    return { printed, state, start: () => subscribeSessionSyncNotices(() => state.open, (line) => { printed.push(line); }, { dataDir }) };
  }
  const BLOCKED_LINE = "Session sync: blocked (token-missing): No personal Hub token is set. Set the environment variable KERYX_HUB_TOKEN (or the variable this checkout's Hub binding names) to your personal Hub token. Then `keryx sessions sync` tries again now.";

  test("a problem recorded before the shell subscribed is printed once at subscribe, and not again when the feed repeats it", () => {
    const w = world();
    // The start drain of the process: the outcome is noted while no shell listens yet.
    w.queue();
    w.block("token-missing", "No personal Hub token is set.");
    w.note();
    const sh = shell(w.dataDir, w.dir);
    expect(sh.printed).toEqual([]);

    const notices = sh.start();
    expect(sh.printed).toEqual([BLOCKED_LINE]);
    // Every later attempt ends the same way; neither the feed nor a refresh repeats the line.
    w.block("token-missing", "No personal Hub token is set.");
    w.note();
    notices.refresh();
    notices.refresh();
    expect(sh.printed).toHaveLength(1);
    // The token is set: the recovery is said, and the same block after it is news again.
    w.synced();
    w.note();
    expect(sh.printed.slice(1)).toEqual([SESSION_SYNC_SENT_LINE]);
    w.queue();
    w.block("token-missing", "No personal Hub token is set.");
    w.note();
    expect(sh.printed.slice(2)).toEqual([BLOCKED_LINE]);
    notices.stop();
    notices.refresh();
    expect(sh.printed).toHaveLength(3);
  });

  test("a problem an earlier process left, printed from the records at subscribe, gets its recovery line when this process sends the session", () => {
    const w = world();
    // An earlier process recorded the block; the feed of this process has told nothing.
    w.queue();
    w.block("token-missing", "No personal Hub token is set.");
    const sh = shell(w.dataDir, w.dir);
    const notices = sh.start();
    expect(sh.printed).toEqual([BLOCKED_LINE]);
    // The first upload of this process succeeds: its first change of the feed is `synced`.
    w.synced();
    w.note();
    expect(sh.printed.slice(1)).toEqual([SESSION_SYNC_SENT_LINE]);
    // A synced that follows says nothing.
    w.note();
    expect(sh.printed).toHaveLength(2);
    notices.stop();
  });

  test("a silent state between a problem printed from the records and the upload that ends it does not lose the recovery line", () => {
    const w = world();
    w.queue();
    w.block("token-missing", "No personal Hub token is set.");
    const sh = shell(w.dataDir, w.dir);
    const notices = sh.start();
    expect(sh.printed).toEqual([BLOCKED_LINE]);
    // The first attempt of this process fails in a way that is retried: nothing is printed for it.
    w.fail("retrying", "transport", "the Hub did not answer");
    w.note();
    expect(sh.printed).toHaveLength(1);
    w.synced();
    w.note();
    expect(sh.printed.slice(1)).toEqual([SESSION_SYNC_SENT_LINE]);
    notices.stop();
  });

  test("the slot a shell keeps its notices in: a switch prints the problem of the session that became the open one, and does nothing before the notices exist or after the shell ended", () => {
    const w = world();
    const other = fixture(w);
    const sh = shell(w.dataDir, w.dir);
    const slot = sessionSyncNoticesSlot();
    // The startup picker switches sessions before the shell takes input: nothing to refresh, nothing thrown.
    slot.sessionChanged();
    expect(sh.printed).toEqual([]);

    slot.attach(sh.start());
    const listening = sessionSyncStatusListenerCount();
    // A problem is recorded for a session that is not the open one; nothing is printed for it.
    enqueueOutboxEntry(other.ref, w.dataDir);
    recordOutboxBlocked(other.dir, { code: "token-missing", message: "No personal Hub token is set." }, w.dataDir);
    noteSessionSyncOutcome(other.dir, { dataDir: w.dataDir });
    expect(sh.printed).toEqual([]);
    // That session becomes the open one: the shell says so to the slot, and the problem is printed.
    sh.state.open = other.dir;
    slot.sessionChanged();
    expect(sh.printed).toEqual([BLOCKED_LINE]);

    // The shell ended: the subscription is gone and a late switch prints nothing.
    slot.detach();
    expect(sessionSyncStatusListenerCount()).toBe(listening - 1);
    sh.state.open = w.dir;
    w.queue();
    w.block("token-missing", "No personal Hub token is set.");
    slot.sessionChanged();
    expect(sh.printed).toHaveLength(1);
  });

  test("a problem recorded while another session was open is printed on refresh after the switch, and not again when the feed reports it", () => {
    const w = world();
    const other = fixture(w);
    const sh = shell(w.dataDir, other.dir);
    const notices = sh.start();
    // Nothing is wrong with the session that is open.
    expect(sh.printed).toEqual([]);

    // The drain blocks the session the shell does NOT show.
    w.queue();
    w.block("token-missing", "No personal Hub token is set.");
    w.note();
    notices.refresh();
    expect(sh.printed).toEqual([]);

    // The person resumes that session; the shell says so.
    sh.state.open = w.dir;
    notices.refresh();
    notices.refresh();
    expect(sh.printed).toEqual([BLOCKED_LINE]);

    // A problem another process recorded: this process's feed has not told it yet. The refresh prints it,
    // and the feed's first report of the same state and reason then prints nothing.
    enqueueOutboxEntry(other.ref, other.dataDir);
    recordOutboxFailure(other.dir, "failing", { code: "transport", message: "the Hub did not answer", nextAttemptAt: later }, other.dataDir);
    sh.state.open = other.dir;
    notices.refresh();
    expect(sh.printed.slice(1)).toEqual(["Session sync: failing (transport): the Hub did not answer It is tried again at a longer interval; `keryx sessions sync` tries again now."]);
    noteSessionSyncOutcome(other.dir, { dataDir: other.dataDir });
    expect(w.changes.at(-1)).toMatchObject({ sessionDir: other.dir, status: { state: "failing", reason: "transport" } });
    expect(sh.printed).toHaveLength(2);

    // A stop is read the same way; a session with no record and a shell with no session print nothing.
    writeSessionSyncState(other.dir, SYNCED);
    writeSessionSyncStop(other.dir, { code: "session-deleted", message: "deleted on the Hub" });
    notices.refresh();
    expect(sh.printed.slice(2)).toEqual(["Session sync: stopped (session-deleted): deleted on the Hub"]);
    sh.state.open = undefined;
    notices.refresh();
    sh.state.open = fixture(w).dir;
    notices.refresh();
    expect(sh.printed).toHaveLength(3);
    notices.stop();
  });
});

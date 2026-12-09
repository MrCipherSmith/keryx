// The full-screen shell's session-sync notices (flow 531 AC16, the full-screen half): a status change of the open
// session reaches the shell's system line once, a switch brings the notice of the session switched to, and nothing
// is printed once the screen is gone or the shell has let the notices go.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSession, type SessionHandle } from "../session/store";
import { enqueueOutboxEntry, recordOutboxBlocked, recordOutboxFailure } from "../session/sync/outbox";
import { noteSessionSyncOutcome, resetSessionSyncStatusFeed, sessionSyncNoticesSlot } from "../session/sync/status";
import { attachFullScreenSyncNotices } from "./session-sync-notices";

const LATER = "2030-01-01T00:20:00.000Z";

let root: string;
let cwd: string;
let dataDir: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-tui-sync-notices-")));
  cwd = path.join(root, "project");
  dataDir = path.join(root, "data");
  mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  resetSessionSyncStatusFeed();
  rmSync(root, { recursive: true, force: true });
});

const session = (title: string): SessionHandle => createSession({ cwd, dataDir, title });
const refOf = (handle: SessionHandle) => ({ sessionId: handle.summary.id, sessionDir: handle.dir, projectPath: handle.summary.projectPath });

/** What the sender leaves and reports after the Hub refused the session's upload. */
function refuse(handle: SessionHandle): void {
  enqueueOutboxEntry(refOf(handle), dataDir);
  recordOutboxFailure(handle.dir, "failing", { code: "not-found", message: "The Hub does not know this session.", nextAttemptAt: LATER }, dataDir);
  noteSessionSyncOutcome(handle.dir, { dataDir });
}

/** What the sender leaves and reports when no token is set. */
function block(handle: SessionHandle): void {
  enqueueOutboxEntry(refOf(handle), dataDir);
  recordOutboxBlocked(handle.dir, { code: "token-missing", message: "No personal Hub token is set.", nextAttemptAt: LATER }, dataDir);
  noteSessionSyncOutcome(handle.dir, { dataDir });
}

function shell(open: SessionHandle) {
  const printed: string[] = [];
  const state = { open, destroyed: false };
  const slot = sessionSyncNoticesSlot();
  attachFullScreenSyncNotices({
    slot, dataDir,
    sessionDir: () => state.open.dir,
    print: (text) => { printed.push(text); },
    destroyed: () => state.destroyed,
  });
  return { printed, state, slot };
}

test("a sync problem of the open session is printed once, as one system line that ends itself", () => {
  const open = session("open");
  const { printed } = shell(open);
  expect(printed).toEqual([]);

  refuse(open);
  // The feed tells the same state again: nothing more is printed.
  noteSessionSyncOutcome(open.dir, { dataDir });

  expect(printed).toHaveLength(1);
  expect(printed[0]).toStartWith("Session sync: failing (not-found): The Hub does not know this session.");
  expect(printed[0]).toEndWith("\n");
  expect(printed[0]?.indexOf("\n")).toBe((printed[0]?.length ?? 0) - 1);
});

test("a problem of a session the shell does not show is not printed, and a switch to that session prints it", () => {
  const open = session("open");
  const other = session("other");
  const { printed, state, slot } = shell(open);

  block(other);
  expect(printed).toEqual([]);

  state.open = other;
  slot.sessionChanged();
  expect(printed).toHaveLength(1);
  expect(printed[0]).toStartWith("Session sync: blocked (token-missing): No personal Hub token is set.");
});

test("a problem the session already had when the shell opened it is printed when the notices start", () => {
  const open = session("open");
  block(open);

  const { printed } = shell(open);

  expect(printed).toHaveLength(1);
  expect(printed[0]).toStartWith("Session sync: blocked (token-missing)");
});

test("nothing is printed once the screen is gone, and nothing after the shell let the notices go", () => {
  const gone = session("gone");
  const first = shell(gone);
  first.state.destroyed = true;
  refuse(gone);
  expect(first.printed).toEqual([]);

  const left = session("left");
  const second = shell(left);
  second.slot.detach();
  refuse(left);
  second.slot.sessionChanged();
  expect(second.printed).toEqual([]);
});

// The functions above are the shell's own wiring only while the shell calls them: the launch function starts the
// notices through this module, tells them about both of its session switches, and lets them go when it ends.
test("the full-screen shell starts the notices through this module, refreshes them at both session switches and detaches them at its end", () => {
  const source = readFileSync(path.join(import.meta.dir, "tui-shell.ts"), "utf8");
  expect(source).toContain("attachFullScreenSyncNotices({");
  expect(source).toContain("sessionDir: () => liveSession.dir");
  expect(source.split("sessionSyncNotices.sessionChanged();").length - 1).toBe(2);
  expect(source).toContain("try { await done; } finally { sessionSyncNotices.detach(); }");
});

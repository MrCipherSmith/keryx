// Chat mode states the session-sync moments (hub-session-sync 5.2): a chat
// stores a session like the agent shell, so `runShell` says when a turn has
// settled and when it lets the session go. Without the signals a chat session
// never reaches the outbox, and nothing uploads it.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProviderPort } from "../harness/provider/types";
import { sessionTurnOpen } from "../lib/session-turn-mark";
import { openLeasedSession } from "../session/lease";
import { subscribeSessionSync, type SessionSyncSignal } from "../session/sync/signal";
import { runShell } from "./shell";
import type { ShellDeps, ShellSessionOpts } from "./shell-types";

let root: string;
let cwd: string;
let savedDataDir: string | undefined;
let seen: SessionSyncSignal[];
let unsubscribe: () => void;

beforeEach(() => {
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-chat-sync-")));
  cwd = path.join(root, "project");
  mkdirSync(cwd, { recursive: true });
  savedDataDir = process.env.KERYX_DATA_DIR;
  process.env.KERYX_DATA_DIR = path.join(root, "data");
  seen = [];
  unsubscribe = subscribeSessionSync((signal) => { seen.push(signal); });
});

afterEach(() => {
  unsubscribe();
  if (savedDataDir === undefined) delete process.env.KERYX_DATA_DIR;
  else process.env.KERYX_DATA_DIR = savedDataDir;
  rmSync(root, { recursive: true, force: true });
});

/** Chat deps whose provider answers each turn with the next entry of `replies`; an `Error` entry fails that turn. */
function chatDeps(session: ShellSessionOpts, replies: Array<string | Error>): ShellDeps {
  let turn = 0;
  let id = 0;
  return {
    makeProvider: () =>
      ({
        stream: async function* () {
          const reply = replies[turn++];
          if (reply instanceof Error) {
            yield { kind: "provider_error", error: { kind: "network", message: reply.message } };
            return;
          }
          yield { kind: "text_delta", text: reply ?? "" };
          yield { kind: "model_end" };
        },
      }) as unknown as ProviderPort,
    clock: () => "2026-01-01T00:00:00.000Z",
    idSeq: () => `id-${id++}`,
    initial: { provider: "fake", model: "fake-model" },
    session,
  };
}

async function chat(session: ShellSessionOpts, lines: string[], replies: Array<string | Error>): Promise<void> {
  await runShell(
    { lines: (async function* () { yield* lines; })(), write: () => {}, onSystem: () => {} },
    chatDeps(session, replies),
  );
}

test("chat: each stored turn states turn-completed and the end of the loop states session-finalized", async () => {
  await chat({ cwd, interactive: true }, ["first", "second"], ["one", "two"]);

  expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "turn-completed", "session-finalized"]);
  expect(new Set(seen.map((signal) => signal.sessionId)).size).toBe(1);
  expect(seen.every((signal) => signal.surface === "shell-readline" && signal.runKind === "interactive")).toBe(true);
});

test("chat: a turn that stored nothing states nothing, and the full-screen chat names its own surface", async () => {
  await chat({ cwd, interactive: true, busSurface: "tui" }, ["fails", "works"], [new Error("no route"), "fine"]);

  expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "session-finalized"]);
  expect(seen.every((signal) => signal.surface === "shell-tui")).toBe(true);
});

test("chat: a run no person drives is reported as unattended", async () => {
  await chat({ cwd }, ["piped line"], ["answer"]);

  expect(seen.map((signal) => signal.runKind)).toEqual(["unattended", "unattended"]);
});

test("chat: /new states session-finalized for the session it leaves, then works in the new one", async () => {
  await chat({ cwd, interactive: true }, ["first", "/new", "second"], ["one", "two"]);

  expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "session-finalized", "turn-completed", "session-finalized"]);
  expect(seen[1]?.sessionId).toBe(seen[0]?.sessionId as string);
  expect(seen[2]?.sessionId).not.toBe(seen[0]?.sessionId as string);
  expect(seen[3]?.sessionId).toBe(seen[2]?.sessionId as string);
});

test("chat: the session carries the turn-open mark while a reply streams, and not once the turn is stored", async () => {
  const duringStream: boolean[] = [];
  const atSignal: boolean[] = [];
  let dir: string | undefined;
  unsubscribe();
  unsubscribe = subscribeSessionSync((signal) => {
    dir = signal.sessionDir;
    atSignal.push(sessionTurnOpen(signal.sessionDir));
  });
  const leaseBox: NonNullable<ShellSessionOpts["leaseBox"]> = { current: undefined };
  const deps = chatDeps({ cwd, interactive: true, leaseBox }, []);
  deps.makeProvider = () =>
    ({
      stream: async function* () {
        yield { kind: "text_delta", text: "half" };
        duringStream.push(sessionTurnOpen(path.dirname(leaseBox.current?.lockPath ?? "")));
        yield { kind: "model_end" };
      },
    }) as unknown as ProviderPort;
  // The reply has ended and the turn is not stored yet: a reader in another process must still find the mark.
  const beforeStore: boolean[] = [];
  await runShell({
    lines: (async function* () { yield "question"; })(), write: () => {}, onSystem: () => {},
    onTurnEnd: () => { beforeStore.push(sessionTurnOpen(path.dirname(leaseBox.current?.lockPath ?? ""))); },
  }, deps);

  expect(duringStream).toEqual([true]);
  expect(beforeStore).toEqual([true]);
  expect(atSignal).toEqual([false, false]);
  expect(sessionTurnOpen(dir as string)).toBe(false);
});

test("chat: a /new that is refused does not finalize the session it keeps", async () => {
  let opens = 0;
  await chat({
    cwd, interactive: true,
    openLeased: (options) => {
      opens += 1;
      if (opens === 2) throw new Error("the new session could not be opened");
      return openLeasedSession(options);
    },
  }, ["before the switch", "/new", "after the refused switch"], ["one", "two"]);

  // The session's own open, then the refused one.
  expect(opens).toBe(2);
  // The session stayed: both turns and the one finalizer name it, and nothing finalized it at the refused switch.
  expect(seen.map((signal) => signal.type)).toEqual(["turn-completed", "turn-completed", "session-finalized"]);
  expect(new Set(seen.map((signal) => signal.sessionId)).size).toBe(1);
});

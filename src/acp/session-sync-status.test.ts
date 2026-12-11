// The shell profile's `_keryx/session_sync` update, driven in-process: the records the real outbox and
// sync-state writers leave, then the outcome noted the way the sender's observer notes it. No Hub runs
// here; the one upload in this file meets a transport that refuses its token.

import { afterEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { resolveProjectRoot, sessionDir } from "../session";
import { enqueueOutboxEntry, recordOutboxBlocked, recordOutboxFailure, removeOutboxEntry } from "../session/sync/outbox";
import { SESSION_SYNC_SWITCH_ENV, sessionSyncUploadDeps, startSessionSyncSender, syncSession } from "../session/sync/sender";
import { writeSessionSyncState } from "../session/sync/state";
import { SESSION_SYNC_SENT_LINE, resetSessionSyncStatusFeed, sessionSyncOutcomeObserver, sessionSyncStatusListenerCount } from "../session/sync/status";
import { ACP_AGENT_METHODS, KERYX_SESSION_SYNC_UPDATE } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { isUpdate, shellHarness, textRound, updateOf, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 30_000;
const LATER = "2030-01-01T00:20:00.000Z";
const SYNCED = { hubUrl: "https://hub.example", hubProjectId: "project-1", hubSessionId: "hub-session-1", generation: 0, seq: 2, contextVersion: 1, prefixDigest: "a".repeat(64) };
const TOKEN_ENV = "KERYX_FIXTURE_SYNC_TOKEN";
/** A token-shaped string; assembled so no scanner reads it as a credential. */
const FAKE_TOKEN = "khp_" + "f4K3".repeat(8);

afterEach(() => {
  resetSessionSyncStatusFeed();
});

interface Held {
  readonly sessionId: string;
  readonly dir: string;
  readonly ref: { sessionId: string; sessionDir: string; projectPath: string };
}

interface World {
  readonly h: ShellHarness;
  readonly dataDir: string;
  /** A new session with one finished turn, so it is on disk. */
  session(): Promise<Held>;
  /** What the sender's observer does after an upload outcome. */
  note(held: Held): void;
  /** Every `_keryx/session_sync` update so far, with the session it names. */
  sent(): { sessionId: string | undefined; sessionSync: unknown }[];
}

async function world(options: { profile?: "editor" | "shell"; turns?: number; dataDir?: string; shutdown?: AbortSignal } = {}): Promise<World> {
  const rounds = Array.from({ length: options.turns ?? 2 }, (_, index) => textRound(`answer ${index}`));
  const h = shellHarness({
    rounds,
    ...(options.profile !== undefined ? { profile: options.profile } : {}),
    serverOptions: {
      ...(options.dataDir !== undefined ? { dataDir: options.dataDir } : {}),
      ...(options.shutdown !== undefined ? { shutdown: options.shutdown } : {}),
    },
  });
  const dataDir = options.dataDir ?? path.join(h.projectDir, "data");
  await h.initialize();
  return {
    h, dataDir,
    session: async () => {
      const { sessionId } = await h.newSession();
      const promptId = h.prompt(sessionId, "hello");
      await h.waitFor((f) => f.id === promptId && f.method === undefined);
      const dir = sessionDir(resolveProjectRoot(h.projectDir), sessionId, dataDir);
      return { sessionId, dir, ref: { sessionId, sessionDir: dir, projectPath: h.projectDir } };
    },
    note: (held) => { sessionSyncOutcomeObserver(dataDir)(held.ref); },
    sent: () => h.frames.filter(isUpdate(KERYX_SESSION_SYNC_UPDATE)).map((frame) => ({ sessionId: frame.params?.sessionId, sessionSync: updateOf(frame)["sessionSync"] })),
  };
}

const failing = (w: World, held: Held, code: string, message: string): void => {
  enqueueOutboxEntry(held.ref, w.dataDir);
  recordOutboxFailure(held.dir, "failing", { code, message, nextAttemptAt: LATER }, w.dataDir);
};

const initResult = (h: ShellHarness): string => JSON.stringify(h.frames.find((f: Frame) => f.result?.["protocolVersion"] !== undefined)?.result);

describe("AC16 — the shell profile tells the client how a session's sync stands", () => {
  test("the extension is advertised in the shell profile", async () => {
    const w = await world();
    try {
      expect(initResult(w.h)).toContain(`"${KERYX_SESSION_SYNC_UPDATE}"`);
    } finally {
      await w.h.end();
    }
  }, TIMEOUT_MS);

  test("a status change is exactly one update, for the session it is about and no other; an unchanged status is none", async () => {
    const w = await world();
    try {
      const first = await w.session();
      const second = await w.session();
      expect(w.sent()).toEqual([]);

      failing(w, first, "not-found", "The Hub does not know this session.");
      w.note(first);
      // The listener runs before the note returns, so what was sent is already in the frame log.
      expect(w.sent()).toEqual([{
        sessionId: first.sessionId,
        sessionSync: {
          state: "failing",
          reason: "not-found",
          message: "Session sync: failing (not-found): The Hub does not know this session. It is tried again at a longer interval; `keryx sessions sync` tries again now.",
        },
      }]);
      // The same outcome again, and a note about a session nothing here holds: nothing more.
      w.note(first);
      sessionSyncOutcomeObserver(w.dataDir)({ sessionDir: path.join(w.dataDir, "no-such-session") });
      expect(w.sent()).toHaveLength(1);

      // The other session's change names the other session.
      enqueueOutboxEntry(second.ref, w.dataDir);
      recordOutboxBlocked(second.dir, { code: "sync-disabled-hub", message: "Session sync is disabled for this Hub by its administrator.", nextAttemptAt: LATER }, w.dataDir);
      w.note(second);
      expect(w.sent().map((update) => update.sessionId)).toEqual([first.sessionId, second.sessionId]);
      expect(w.sent()[1]?.sessionSync).toMatchObject({ state: "blocked", reason: "sync-disabled-hub" });
    } finally {
      await w.h.end();
    }
  }, TIMEOUT_MS);

  test("every state is sent, the quiet ones too: pending and synced carry no reason, and a recovery says it was sent", async () => {
    const w = await world();
    try {
      const held = await w.session();
      enqueueOutboxEntry(held.ref, w.dataDir);
      w.note(held);
      recordOutboxFailure(held.dir, "retrying", { code: "transport", message: "The Hub did not answer.", nextAttemptAt: LATER }, w.dataDir);
      w.note(held);
      writeSessionSyncState(held.dir, SYNCED);
      removeOutboxEntry(held.dir, w.dataDir);
      w.note(held);
      enqueueOutboxEntry(held.ref, w.dataDir);
      w.note(held);
      removeOutboxEntry(held.dir, w.dataDir);
      w.note(held);
      expect(w.sent().map((update) => update.sessionSync)).toEqual([
        { state: "pending" },
        { state: "retrying", reason: "transport", message: "Session sync: retrying (transport): The Hub did not answer. It is tried again later." },
        { state: "synced", message: SESSION_SYNC_SENT_LINE },
        { state: "pending" },
        { state: "synced" },
      ]);
    } finally {
      await w.h.end();
    }
  }, TIMEOUT_MS);

  test("a turn completed in a `manual` checkout reaches the client as pending through the sender itself: the turn signal, the outbox record, the update", async () => {
    const w = await world();
    const note = sessionSyncOutcomeObserver(w.dataDir);
    let requests = 0;
    // The sender as `keryx acp` starts it, with a binding in `manual` mode and a transport that counts what it is asked.
    const sender = startSessionSyncSender({
      dataDir: w.dataDir,
      env: { [SESSION_SYNC_SWITCH_ENV]: "on" },
      resolveBinding: async () => ({ url: "https://hub.example", projectId: "project-1", tokenEnv: TOKEN_ENV, mode: "manual" }),
      fetch: async () => { requests += 1; throw new TypeError("a manual checkout sends nothing by itself"); },
      collectGitState: async () => undefined,
      machineLabel: "fixture-machine",
      onOutcome: note,
      onRecorded: note,
    });
    try {
      // The prompt's completed turn is the only thing that happens: nothing here calls the observer.
      const held = await w.session();
      const update = await w.h.waitFor(isUpdate(KERYX_SESSION_SYNC_UPDATE));
      expect(update.params?.sessionId).toBe(held.sessionId);
      expect(w.sent()).toEqual([{ sessionId: held.sessionId, sessionSync: { state: "pending" } }]);
      expect(requests).toBe(0);
    } finally {
      sender.stop();
      await w.h.end();
    }
  }, TIMEOUT_MS);

  test("a load of a held session is told the state again, after its reply; a session never queued is told nothing", async () => {
    const w = await world({ turns: 3 });
    try {
      const quiet = await w.session();
      const held = await w.session();
      failing(w, held, "not-found", "The Hub does not know this session.");
      w.note(held);
      expect(w.sent()).toHaveLength(1);

      const load = async (sessionId: string): Promise<Frame> => {
        const id = w.h.request(ACP_AGENT_METHODS.sessionLoad, { sessionId, cwd: w.h.projectDir, mcpServers: [] });
        return w.h.waitFor((f) => f.id === id && f.method === undefined);
      };
      const reply = await load(held.sessionId);
      expect(reply.error).toBeUndefined();
      const resent = await w.h.waitFor((f) => isUpdate(KERYX_SESSION_SYNC_UPDATE)(f) && w.h.frames.indexOf(f) > w.h.frames.indexOf(reply));
      expect(resent.params?.sessionId).toBe(held.sessionId);
      expect(updateOf(resent)["sessionSync"]).toEqual(w.sent()[0]?.sessionSync);
      expect(w.sent()).toHaveLength(2);

      const quietReply = await load(quiet.sessionId);
      expect(quietReply.error).toBeUndefined();
      // A later frame for the quiet session would have to follow its reply; the prompt below proves the connection moved on.
      const promptId = w.h.prompt(quiet.sessionId, "again");
      const promptReply = await w.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(promptReply.error).toBeUndefined();
      expect(w.sent()).toHaveLength(2);
    } finally {
      await w.h.end();
    }
  }, TIMEOUT_MS);

  test("a session opened by a later connection is told the state it was left in", async () => {
    const earlier = await world();
    const held = await earlier.session();
    failing(earlier, held, "not-found", "The Hub does not know this session.");
    await earlier.h.end();

    const w = await world({ dataDir: earlier.dataDir });
    try {
      const id = w.h.request(ACP_AGENT_METHODS.sessionLoad, { sessionId: held.sessionId, cwd: earlier.h.projectDir, mcpServers: [] });
      const reply = await w.h.waitFor((f) => f.id === id && f.method === undefined);
      expect(reply.error).toBeUndefined();
      const resent = await w.h.waitFor(isUpdate(KERYX_SESSION_SYNC_UPDATE));
      expect(w.h.frames.indexOf(resent)).toBeGreaterThan(w.h.frames.indexOf(reply));
      expect(resent.params?.sessionId).toBe(held.sessionId);
      expect(updateOf(resent)["sessionSync"]).toMatchObject({ state: "failing", reason: "not-found" });
    } finally {
      await w.h.end();
    }
  }, TIMEOUT_MS);

  test("the editor profile does not advertise the update and never sends one, on a change or on a load", async () => {
    const w = await world({ profile: "editor" });
    try {
      expect(initResult(w.h)).not.toContain(KERYX_SESSION_SYNC_UPDATE);
      expect(sessionSyncStatusListenerCount()).toBe(0);
      const held = await w.session();
      failing(w, held, "not-found", "The Hub does not know this session.");
      w.note(held);
      const id = w.h.request(ACP_AGENT_METHODS.sessionLoad, { sessionId: held.sessionId, cwd: w.h.projectDir, mcpServers: [] });
      const reply = await w.h.waitFor((f) => f.id === id && f.method === undefined);
      expect(reply.error).toBeUndefined();
      const promptId = w.h.prompt(held.sessionId, "again");
      await w.h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(w.sent()).toEqual([]);
    } finally {
      await w.h.end();
    }
  }, TIMEOUT_MS);

  test("after the connection ended nothing more is sent, and its subscription to the feed is gone", async () => {
    expect(sessionSyncStatusListenerCount()).toBe(0);
    const w = await world();
    const held = await w.session();
    expect(sessionSyncStatusListenerCount()).toBe(1);
    await w.h.end();
    expect(sessionSyncStatusListenerCount()).toBe(0);
    const frames = w.h.frames.length;
    failing(w, held, "not-found", "The Hub does not know this session.");
    w.note(held);
    expect(w.h.frames.length).toBe(frames);
  }, TIMEOUT_MS);

  test("once the server was told to shut down no update is sent, though the connection still listens to the feed while its turns unwind", async () => {
    const shutdown = new AbortController();
    const w = await world({ shutdown: shutdown.signal });
    const held = await w.session();
    let listening = 0;
    // Registered after the server's own abort listener, so it runs right after the server began to stop.
    shutdown.signal.addEventListener("abort", () => {
      listening = sessionSyncStatusListenerCount();
      failing(w, held, "not-found", "The Hub does not know this session.");
      w.note(held);
    });
    shutdown.abort();
    await w.h.end();
    // The subscription was still there when the outcome was noted: only the stop held the update back.
    expect(listening).toBe(1);
    expect(w.sent()).toEqual([]);
  }, TIMEOUT_MS);

  test("an upload the Hub refuses for its token becomes a blocked update that names the variable's default and never the token", async () => {
    const w = await world();
    try {
      const held = await w.session();
      const authorizations: string[] = [];
      // The turn queued the session, as the sender records it.
      enqueueOutboxEntry(held.ref, w.dataDir);
      const attempt = await syncSession(
        sessionSyncUploadDeps({
          dataDir: w.dataDir,
          env: { [TOKEN_ENV]: FAKE_TOKEN },
          collectGitState: async () => undefined,
          machineLabel: "fixture-machine",
          // A transport that refuses the token, whatever is asked of it.
          fetch: async (_input, init) => {
            authorizations.push(new Headers(init.headers).get("authorization") ?? "");
            return new Response(JSON.stringify({ error: { code: "unauthorized", message: "unknown token" } }), { status: 401, headers: { "content-type": "application/json" } });
          },
        }),
        { url: "https://hub.example", projectId: "project-1", tokenEnv: TOKEN_ENV, mode: "auto" },
        held.ref,
      );
      expect(attempt.outcome).toMatchObject({ kind: "blocked", reason: "token-rejected" });
      // The token really was in play: it went out in the request.
      expect(authorizations.some((value) => value.includes(FAKE_TOKEN))).toBe(true);

      w.note(held);
      expect(w.sent()).toHaveLength(1);
      const update = w.sent()[0]?.sessionSync as { state: string; reason: string; message: string };
      expect(update.state).toBe("blocked");
      expect(update.reason).toBe("token-rejected");
      expect(update.message).toContain("Set KERYX_HUB_TOKEN (or the variable this checkout's Hub binding names) to a personal token the Hub still accepts.");
      expect(JSON.stringify(w.h.frames)).not.toContain(FAKE_TOKEN);
    } finally {
      await w.h.end();
    }
  }, TIMEOUT_MS);
});

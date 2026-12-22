// Flow 397 AC4: the calls the full-screen shell makes between its main queue, its session
// switches, its turn stream and the remote-control bridge, driven for real.
//
// The flow 376 review (F-010, F-014, F-015, F-016) found these call sites guarded only by tests
// that read `tui-shell.ts` as text, so a deleted call kept every test green. The calls now live in
// `remote-queue-wiring.ts` behind injected dependencies. These tests run them against a real
// `RemoteBridge` (a fake client under it) and assert what the topic and the queue end up with:
// delete a call in the wiring and the matching test goes red.

import { FORWARDED_TAG } from "../assistant/forwarded-message";
import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import type { RemoteClientOptions, StartResult } from "../remote/client";
import { RemoteBridge, type RemoteBridgeHost, type RemoteClientLike, TG_SOURCE } from "../remote/shell-bridge";
import type { QueuedMainQuestion } from "./main-queue";
import { createRemoteQueueWiring, type RemoteQueueBridge } from "./remote-queue-wiring";

const META = { updateId: 1, threadId: 7, fromId: 9, receivedAt: 0 };

interface Rig {
  bridge: RemoteBridge;
  wiring: ReturnType<typeof createRemoteQueueWiring>;
  /** What the shell would run, as `source|line`. */
  runs: string[];
  /** The transcript lines the shell said. */
  said: string[];
  replies: string[];
  composer: string[];
  queue: () => QueuedMainQuestion[];
  /** A line typed in the shell, queued while busy. */
  queueLocal: (text: string) => void;
  /** A line typed in the Telegram topic; `from` gives it its own update and sender. */
  telegram: (text: string, from?: { updateId: number; fromId: number }) => void;
}

async function rig(): Promise<Rig> {
  let queue: QueuedMainQuestion[] = [];
  let nextId = 0;
  const runs: string[] = [];
  const said: string[] = [];
  const replies: string[] = [];
  const composer: string[] = [];
  let clientOptions!: RemoteClientOptions;

  // The wiring and the bridge need each other: the bridge's host calls the wiring.
  const ref: { bridge?: RemoteBridge } = {};
  const wiring = createRemoteQueueWiring({
    getBridge: () => ref.bridge,
    getQueue: () => queue,
    setQueue: (next) => {
      queue = next;
    },
    nextId: () => `q-${(nextId += 1)}`,
    summarize: (text) => text,
    paint: () => {},
    composer: { setText: (text) => composer.push(text), focus: () => {} },
    say: (text) => said.push(text),
    runLine: (line, _origin, source) => runs.push(`${source ?? "local"}|${line}`),
  });

  const host: RemoteBridgeHost = {
    sessionId: () => "sess-1",
    project: () => "/proj",
    // The shell is always busy here: a Telegram line goes to the queue, as it does mid-turn.
    isBusy: () => true,
    runLine: (text, updateId) => wiring.runTelegramLine(text, updateId),
    enqueue: (text, updateId) => wiring.enqueueTelegramLine(text, updateId),
    notice: () => {},
    cancelTurn: () => {},
    recordOn: () => {},
    recordOff: () => {},
    dropQueuedTelegramLines: () => wiring.dropQueuedTelegramLines(),
  };
  const bridge = new RemoteBridge({
    host,
    approvalTimeoutMs: 50,
    makeClient: (options) => {
      clientOptions = options;
      const start: StartResult = { ok: true, name: "topic-a", threadId: 7, runTimeoutMs: 0 };
      return {
        connected: true,
        name: "topic-a",
        runTimeoutMs: 0,
        lastHeartbeatAt: undefined,
        unconfirmedApprovals: 0,
        start: async () => start,
        close: async () => {},
        reply: async (text: string) => {
          replies.push(text);
          return true;
        },
        requestApproval: async () => "allow",
        requestChoice: async () => undefined,
      } as unknown as RemoteClientLike;
    },
  });
  ref.bridge = bridge;
  const enabled = await bridge.enable("topic-a");
  expect(enabled.ok).toBe(true);

  return {
    bridge,
    wiring,
    runs,
    said,
    replies,
    composer,
    queue: () => queue,
    queueLocal: (text) => {
      queue.push({ id: `q-${(nextId += 1)}`, question: text, displayQuestion: text });
    },
    telegram: (text, from) => clientOptions.onLine(text, from === undefined ? META : { ...META, ...from }),
  };
}

// ---- F-016: a removed Telegram line is reported to its topic -------------------------

test("AC4 F-016: removing a queued Telegram line tells the topic, once", async () => {
  const r = await rig();
  r.telegram("deploy to staging");
  expect(r.queue().map((item) => item.source)).toEqual([TG_SOURCE]);

  r.wiring.removeMainQueue(0);

  expect(r.queue()).toEqual([]);
  expect(r.replies).toHaveLength(1);
  expect(r.replies[0]).toContain("deploy to staging");
  expect(r.replies[0]).toContain("removed from the queue");
});

test("AC4 F-016: removing a line typed in the shell says nothing to the topic", async () => {
  const r = await rig();
  r.queueLocal("local question");

  r.wiring.removeMainQueue(0);

  expect(r.queue()).toEqual([]);
  expect(r.replies).toEqual([]);
});

test("AC4 F-016: removing an index that is not in the queue changes nothing", async () => {
  const r = await rig();
  r.telegram("keep me");

  r.wiring.removeMainQueue(5);
  r.wiring.removeMainQueue(-1);

  expect(r.queue()).toHaveLength(1);
  expect(r.replies).toEqual([]);
});

// ---- F-010: an edited Telegram line stays a Telegram line ----------------------------

test("AC4 F-010: a Telegram line that was edited and re-queued still runs as a Telegram line", async () => {
  const r = await rig();
  r.queueLocal("first");
  r.telegram("from the phone");

  r.wiring.editMainQueue(1);
  expect(r.composer).toEqual(["from the phone"]);
  expect(r.wiring.hasPendingEdit()).toBe(true);
  expect(r.queue().map((item) => item.question)).toEqual(["first"]);

  expect(r.wiring.requeuePendingEdit("from the phone, edited", "from the phone, edited")).toBe(true);
  expect(r.wiring.hasPendingEdit()).toBe(false);
  expect(r.queue().map((item) => `${item.source ?? "local"}|${item.question}`)).toEqual([
    "local|first",
    "tg|from the phone, edited",
  ]);

  // The drain runs it with its source, so the reply goes back to the topic.
  const drained = r.queue()[1];
  expect(drained).toBeDefined();
  if (drained !== undefined) r.wiring.runQueued(drained);
  expect(r.runs).toEqual(["tg|from the phone, edited"]);
});

test("AC4 F-010: a line typed in the shell that was edited and re-queued does not become a Telegram line", async () => {
  const r = await rig();
  r.queueLocal("mine");

  r.wiring.editMainQueue(0);
  r.wiring.requeuePendingEdit("mine, edited", "mine, edited");

  const item = r.queue()[0];
  expect(item?.source).toBeUndefined();
  if (item !== undefined) r.wiring.runQueued(item);
  expect(r.runs).toEqual(["local|mine, edited"]);
});

test("AC4 F-010: with no edit waiting, a submit is not taken for a re-queue", async () => {
  const r = await rig();
  expect(r.wiring.requeuePendingEdit("new line", "new line")).toBe(false);
  expect(r.queue()).toEqual([]);
});

// ---- perimeter review logic-24 F-001: a queued Telegram line is paired by its id, not its text ----

test("two identical Telegram lines: removing the second leaves the first paired with its own sender", async () => {
  const r = await rig();
  r.telegram("deploy staging", { updateId: 100, fromId: 11 });
  r.telegram("deploy staging", { updateId: 101, fromId: 22 });
  r.wiring.removeMainQueue(1);
  const first = r.queue()[0];
  expect(first).toBeDefined();
  if (first !== undefined) r.wiring.runQueued(first);
  r.wiring.turnStarted(TG_SOURCE);
  expect(r.bridge.telegramTurnUserId).toBe(11);
});

test("a Telegram line run out of order (forced) is paired with its own sender", async () => {
  const r = await rig();
  r.telegram("first", { updateId: 100, fromId: 11 });
  r.telegram("second", { updateId: 101, fromId: 22 });
  const second = r.queue()[1];
  expect(second).toBeDefined();
  if (second !== undefined) r.wiring.runQueued(second);
  r.wiring.turnStarted(TG_SOURCE);
  expect(r.bridge.telegramTurnUserId).toBe(22);
});

test("an edited, re-queued and then removed Telegram line leaves no stale pairing behind", async () => {
  const r = await rig();
  r.telegram("deploy staging", { updateId: 100, fromId: 11 });
  r.wiring.editMainQueue(0);
  r.wiring.requeuePendingEdit("deploy staging --dry-run", "deploy staging --dry-run");
  r.wiring.removeMainQueue(0);
  r.telegram("status of tests", { updateId: 101, fromId: 22 });
  const next = r.queue()[0];
  expect(next?.question).toBe("status of tests");
  if (next !== undefined) r.wiring.runQueued(next);
  r.wiring.turnStarted(TG_SOURCE);
  expect(r.bridge.telegramTurnUserId).toBe(22);
});

test("an edited Telegram line that is never re-queued does not take the next Telegram turn (regression-24 F-001)", async () => {
  const r = await rig();
  r.telegram("deploy staging", { updateId: 100, fromId: 11 });
  r.wiring.editMainQueue(0);
  // The operator submits the edit while idle (it runs as an operator line) or drops it: no re-queue.
  r.telegram("status of tests", { updateId: 101, fromId: 22 });
  const next = r.queue()[0];
  expect(next?.question).toBe("status of tests");
  if (next !== undefined) r.wiring.runQueued(next);
  r.wiring.turnStarted(TG_SOURCE);
  expect(r.bridge.telegramTurnUserId).toBe(22);
});

// ---- F-014: a session switch leaves no Telegram line behind --------------------------

test("AC4 F-014: a session switch turns remote control off and no Telegram line stays in the queue", async () => {
  const r = await rig();
  r.queueLocal("mine");
  r.telegram("from the phone");
  expect(r.queue().filter((item) => item.source === TG_SOURCE)).toHaveLength(1);

  r.wiring.stopRemoteForSessionSwitch();

  // Synchronously: the new session must not inherit a line addressed to the old topic.
  expect(r.queue().map((item) => item.question)).toEqual(["mine"]);
  expect(r.said.join("")).toContain("remote control is turning off");
  expect(r.bridge.active).toBe(false);

  // The closing line comes once the topic is really gone.
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(r.said.join("")).toContain("remote control off: the topic is archived.");
});

test("AC4 F-014: with remote control off a session switch says nothing", async () => {
  const r = await rig();
  await r.bridge.disable();
  r.said.length = 0;

  r.wiring.stopRemoteForSessionSwitch();

  expect(r.said).toEqual([]);
});

test("AC4 F-014: a switch asked for from the topic keeps the topic and closes only the history interval", () => {
  const calls: string[] = [];
  const bridge = {
    active: true,
    keepingTopic: true,
    disable: async () => {
      calls.push("disable");
      return true;
    },
    sessionLeaving: () => calls.push("sessionLeaving"),
    queuedLineRemoved: () => {},
    turnStarted: () => {},
    assistantText: () => {},
    toolCall: () => {},
    turnSettled: async () => {},
  } satisfies RemoteQueueBridge;
  const said: string[] = [];
  const wiring = createRemoteQueueWiring({
    getBridge: () => bridge,
    getQueue: () => [],
    setQueue: () => {},
    nextId: () => "q",
    summarize: (text) => text,
    paint: () => {},
    composer: { setText: () => {}, focus: () => {} },
    say: (text) => said.push(text),
    runLine: () => {},
  });

  wiring.stopRemoteForSessionSwitch();

  expect(calls).toEqual(["sessionLeaving"]);
  expect(said).toEqual([]);
});

test("flow 419 AC5: the tool's name reaches the bridge, its input does not", () => {
  const seen: unknown[][] = [];
  const bridge = {
    active: true,
    keepingTopic: false,
    disable: async () => true,
    sessionLeaving: () => {},
    queuedLineRemoved: () => {},
    turnStarted: () => {},
    assistantText: () => {},
    toolCall: (...args: unknown[]) => seen.push(args),
    turnSettled: async () => {},
  } satisfies RemoteQueueBridge;
  const wiring = createRemoteQueueWiring({
    getBridge: () => bridge,
    getQueue: () => [],
    setQueue: () => {},
    nextId: () => "q",
    summarize: (text) => text,
    paint: () => {},
    composer: { setText: () => {}, focus: () => {} },
    say: () => {},
    runLine: () => {},
  });
  const base: string[] = [];
  wiring.wrapOnToolCall((name: string, input: string) => base.push(`${name}:${input}`))("shell_exec", '{"command":"ls"}');
  expect(seen).toEqual([["shell_exec"]]);
  expect(base).toEqual(['shell_exec:{"command":"ls"}']);
});

// ---- F-015: narration before a tool call is not the answer ---------------------------

test("AC4 F-015: text said before a tool call is dropped; a settled turn with no later text says so", async () => {
  const r = await rig();
  r.wiring.turnStarted(TG_SOURCE);
  r.wiring.assistantText("Let me look at the build.");
  r.wiring.wrapOnToolCall(undefined)();
  await r.wiring.turnSettled({ failed: false, aborted: false });

  expect(r.replies).toEqual(["Done. There was no text to show."]);
});

test("AC4 F-015: text said after the last tool call is the reply", async () => {
  const r = await rig();
  r.wiring.turnStarted(TG_SOURCE);
  r.wiring.assistantText("Let me look at the build.");
  r.wiring.wrapOnToolCall(undefined)();
  r.wiring.assistantText("The build is green.");
  await r.wiring.turnSettled({ failed: false, aborted: false });

  expect(r.replies).toHaveLength(1);
  expect(r.replies[0]).toContain("The build is green.");
  expect(r.replies[0]).not.toContain("Let me look");
});

test("AC4 F-015: a failed turn says it failed and never sends the narration as the answer", async () => {
  const r = await rig();
  r.wiring.turnStarted(TG_SOURCE);
  r.wiring.assistantText("Let me look at the build.");
  r.wiring.wrapOnToolCall(undefined)();
  await r.wiring.turnSettled({ failed: true, aborted: false });

  expect(r.replies).toEqual(["The run failed. The details are in the shell."]);
});

test("AC4 F-015: a cancelled turn counts as failed", async () => {
  const r = await rig();
  r.wiring.turnStarted(TG_SOURCE);
  r.wiring.assistantText("Let me look at the build.");
  r.wiring.wrapOnToolCall(undefined)();
  await r.wiring.turnSettled({ failed: false, aborted: true });

  expect(r.replies).toEqual(["The run failed. The details are in the shell."]);
});

test("AC4 F-015: the wrapped tool-call hook still runs the original, with its arguments", async () => {
  const r = await rig();
  const seen: unknown[][] = [];
  const wrapped = r.wiring.wrapOnToolCall((...args: unknown[]) => {
    seen.push(args);
  });

  wrapped("read", { path: "a.ts" });

  expect(seen).toEqual([["read", { path: "a.ts" }]]);
});

test("AC4 F-015: a turn that did not come from Telegram sends nothing to the topic", async () => {
  const r = await rig();
  r.wiring.turnStarted(undefined);
  r.wiring.assistantText("Local answer.");
  await r.wiring.turnSettled({ failed: false, aborted: false });

  expect(r.replies).toEqual([]);
});

// ---- the queue as a whole ------------------------------------------------------------

test("AC4: remote control going off takes the Telegram lines out of the queue and returns them", async () => {
  const r = await rig();
  r.queueLocal("mine");
  r.telegram("one");
  r.telegram("two");

  const dropped = r.wiring.dropQueuedTelegramLines();

  expect(dropped).toEqual(["one", "two"]);
  expect(r.queue().map((item) => item.question)).toEqual(["mine"]);
  expect(r.wiring.dropQueuedTelegramLines()).toEqual([]);
});

test("AC4: a Telegram line while the shell is busy is queued with its label and announced", async () => {
  const r = await rig();
  r.telegram("hello");

  expect(r.queue()).toHaveLength(1);
  expect(r.queue()[0]?.source).toBe(TG_SOURCE);
  expect(r.said.join("")).toContain("a line from Telegram is queued as q1");
});

// The shell closure cannot be mounted in a test, so the delegations from `tui-shell.ts` into the wiring
// are guarded as source text: a deleted `turnSettled` / `turnStarted` / `assistantText` call leaves every
// behavioural test above green, because they drive the wiring directly. This is one reader of the god-file
// (inventoried in docs/requirements/keryx-shell-split/source-text-audit-inventory.md, flow 397). It counts
// call sites and never pins a line number, so moving code does not fail it.
const SHELL_SOURCE = new URL("./tui-shell.ts", import.meta.url);

// Comments are dropped before counting, so commenting a call out turns the test red. A call wrapped in
// a dead branch (`if (false && ...)`) still counts: text cannot tell, which is why these lines are few.
function shellOccurrences(source: string, needle: string): number {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  return code.split(needle).length - 1;
}

test("AC4 F-010 F-014 F-015 F-016: tui-shell.ts still delegates every remote-queue call into the wiring", () => {
  const source = readFileSync(SHELL_SOURCE, "utf8");
  const expected: Array<[string, number]> = [
    ["createTurnLoop({", 1],
    ["const remoteQueue = turnLoop.remote;", 1],
    ["remoteQueue.assistantText(text);", 1],
    ["remoteQueue.wrapOnToolCall(", 1],
    ["remoteQueue.stopRemoteForSessionSwitch()", 1],
    ["remoteQueue.removeMainQueue(", 1],
    ["remoteQueue.editMainQueue(", 1],
    ["remoteQueue.requeuePendingEdit(", 1],
    // the other two (the drain and the recipient choice) are in turn-loop.ts, counted below
    ["remoteQueue.runQueued(", 1],
    ["remoteQueue.turnStarted(source === TG_SOURCE ? source : undefined);", 1],
    // Flow 397 review T-2: the whole argument mapping, so constant flags (no failure reply) turn the test red.
    ["void remoteQueue.turnSettled({ failed: turnFailed, aborted: turnSignal.aborted });", 1],
    ["remoteQueue.runTelegramLine(", 1],
    ["remoteQueue.enqueueTelegramLine(", 1],
    ["remoteQueue.dropQueuedTelegramLines(", 1],
  ];
  const found = expected.map(([needle]) => [needle, shellOccurrences(source, needle)] as const);
  expect(found).toEqual(expected.map(([needle, count]) => [needle, count] as const));
  const loop = readFileSync(new URL("./turn-loop.ts", import.meta.url), "utf8");
  expect(shellOccurrences(loop, "remote.runQueued(")).toBe(2);
});

// Flow 399 review (T-2): the topic-history restore is pure logic (`history-host.ts`, `history.ts`,
// `shell-bridge.ts`, each with its own tests) joined to the shell by eight lines the closure alone can
// hold. Delete one and every behavioural test stays green while the restore silently stops: no session
// entry kind reaches the bridge, `/history` is never routed, or the bridge reads an empty history. Same
// convention as above: count call sites, never pin a line number.
test("flow 399 T-2: tui-shell.ts still feeds the session entry and the history into the bridge", () => {
  const source = readFileSync(SHELL_SOURCE, "utf8");
  const expected: Array<[string, number]> = [
    // A session opened from the picker: the entry is resumed or new, and the bridge learns which.
    ["sessionEntryOf(opened.resumed)", 1],
    ["sessionResumed = entry.resumed;", 1],
    ["remoteBridge.sessionEntered(entry.kind)", 1],
    // A fresh session started with /new.
    ["sessionResumed = NEW_SESSION_ENTRY.resumed;", 1],
    ["remoteBridge.sessionEntered(NEW_SESSION_ENTRY.kind)", 1],
    // The /history command typed in the topic.
    ["bridge.historyForCommand(historyArgsOf(line))", 1],
    // The bridge's reads: what the session says so far, and whether it was resumed.
    ["nativeHistory = (): readonly NormalizedMessage[] => archive.length > 0 ? archive : history", 1],
    ["history: nativeHistory,", 2],
    ["sessionResumed: () => sessionResumed,", 1],
  ];
  const found = expected.map(([needle]) => [needle, shellOccurrences(source, needle)] as const);
  expect(found).toEqual(expected.map(([needle, count]) => [needle, count] as const));
});

// Flow 397 review T-1: a session switch drops the remote bridge and the queued Telegram lines of the old
// session. `applyOpened` (startup picker, /resume) and `startNewSession` (/new, /clear) each replace
// `liveSession`; the stop must sit immediately before that assignment, in both, or the old session keeps
// the remote attached (F-014). Text cannot drive the closure, so the order is read from the source.
test("flow 397 T-1: both session replacements stop the remote immediately before liveSession changes", () => {
  const source = readFileSync(SHELL_SOURCE, "utf8");
  const code = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  expect(code).toMatch(/const stopRemoteForSessionSwitch = \(\): void => \{\s*void closeHubShare\(\);\s*remoteQueue\.stopRemoteForSessionSwitch\(\);\s*\};/);
  expect(code).toMatch(/const closeHubShare = \(\) => \{\s*startingHubShare\?\.abort\(\);\s*startingHubShare = undefined;\s*return hubShare\?\.close\(\);\s*\};/);
  // Every assignment of the live session from an opened handle is a session replacement.
  expect(shellOccurrences(source, "liveSession = opened.handle;")).toBe(2);
  // Each is directly preceded by the stop call (applyOpened, startNewSession).
  const guarded = code.match(/stopRemoteForSessionSwitch\(\);\s*liveSession = opened\.handle;/g) ?? [];
  expect(guarded).toHaveLength(2);
});

// Flow 397 review L-1: the open /remote-control modal follows the bridge's change notice.
test("flow 397 L-1: tui-shell.ts hands the modal a change subscription and notifies it from the bridge's onChange", () => {
  const source = readFileSync(SHELL_SOURCE, "utf8");
  const expected: Array<[string, number]> = [
    ["const remoteModalListeners = new Set<() => void>();", 1],
    ["subscribeChange: (listener) => {", 1],
    ["for (const listener of [...remoteModalListeners]) listener();", 1],
  ];
  const found = expected.map(([needle]) => [needle, shellOccurrences(source, needle)] as const);
  expect(found).toEqual(expected.map(([needle, count]) => [needle, count] as const));
});

// ---- a forwarded Telegram message is somebody else's text -------------------------------------

test("a forwarded line is never a command or a status question: it waits as a line, and an edit keeps its mark", async () => {
  const r = await rig();
  for (const text of ["/stop", "/new", "status?"]) r.telegram(`${FORWARDED_TAG} ${text}`);
  expect(r.queue().map((item) => item.question)).toEqual(["/stop", "/new", "status?"].map((text) => `${FORWARDED_TAG} ${text}`));
  expect(r.replies).toEqual([]);

  r.wiring.editMainQueue(0);
  expect(r.composer).toEqual([`${FORWARDED_TAG} /stop`]);

  // The operator's own command is still handled as one, and queues nothing.
  r.telegram("/stop");
  await r.bridge.idle();
  expect(r.queue()).toHaveLength(2);
  expect(r.replies).toHaveLength(1);
});

test("the shell runs a tagged line with its untrusted block and the options that go with it", () => {
  // The OpenTUI shell is not mounted by a unit test: the call site is pinned, the behaviour is in forwarded-message.test.ts.
  const source = readFileSync(new URL("./tui-shell.ts", import.meta.url), "utf8");
  expect(source).toContain("const forwarded = forwardedTurn(line);");
  expect(source).toMatch(/: forwarded\.line;/);
  expect(source).toMatch(/runAgentTurn\(foregroundIo, deps, history, modelLine, \{\s*\.\.\.forwarded\.options,/);
});

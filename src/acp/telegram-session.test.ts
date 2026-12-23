import { expect, test } from "bun:test";
import { modelFailureNotice, TelegramSessionBindings } from "./telegram-session";
import { parseTelegramSessionRequest, unavailableTelegramSession } from "./telegram-session";

test("session control accepts only the closed request contract", () => {
  expect(parseTelegramSessionRequest({ operation: "attach", sessionId: "s1", topicName: "work" })).toEqual({ operation: "attach", sessionId: "s1", topicName: "work" });
  expect(parseTelegramSessionRequest({ operation: "status", sessionId: "s1" })).toEqual({ operation: "status", sessionId: "s1" });
  expect(parseTelegramSessionRequest({ operation: "detach", sessionId: "s1", topicName: "work" })).toBeUndefined();
  expect(parseTelegramSessionRequest({ operation: "attach", sessionId: "s1", owner: "forged" })).toBeUndefined();
  expect(parseTelegramSessionRequest({ operation: "attach", sessionId: "" })).toBeUndefined();
  expect(parseTelegramSessionRequest({ operation: "attach", sessionId: "s1", topicName: "x".repeat(101) })).toBeUndefined();
});

test("unfinished delegation is reported unavailable", () => {
  expect(unavailableTelegramSession("s1")).toEqual({ sessionId: "s1", state: "unavailable", reason: "capability-unavailable" });
});

test("binding coalesces attach and refuses a stale hold without creating a client", async () => {
  const { TelegramSessionBindings } = await import("./telegram-session");
  const lease = {};
  let valid = true;
  let created = 0;
  let resolveStart!: (value: { ok: true; threadId: number }) => void;
  const start = new Promise<{ ok: true; threadId: number }>((resolve) => { resolveStart = resolve; });
  let closed = 0;
  const manager = new TelegramSessionBindings({
    held: () => ({ project: "/project", lease }), owns: () => valid,
    onStop: () => false, onInput: async () => "accepted", incarnation: "owner1", generation: () => "gen1",
    create: (input) => { created++; expect(input.owner).toEqual({ kind: "desktop", incarnation: "owner1", generation: "gen1" }); return { start: () => start, close: async () => { closed++; }, reply: async () => true }; },
  });
  const first = manager.attach("s1");
  const second = manager.attach("s1");
  expect(first).toBe(second);
  expect(created).toBe(1);
  valid = false;
  resolveStart({ ok: true, threadId: 1 });
  expect(await first).toEqual({ sessionId: "s1", state: "unavailable", reason: "lease-lost" });
  expect(closed).toBe(1);
  expect(await manager.attach("s1")).toEqual({ sessionId: "s1", state: "unavailable", reason: "lease-lost" });
  expect(created).toBe(1);
});

test("late attachment cannot overwrite a newer generation after detach", async () => {
  const { TelegramSessionBindings } = await import("./telegram-session");
  const lease = {};
  let resolveFirst!: (value: { ok: true; threadId: number }) => void;
  const firstStart = new Promise<{ ok: true; threadId: number }>((resolve) => { resolveFirst = resolve; });
  let generations = 0;
  const states: string[] = [];
  const manager = new TelegramSessionBindings({ held: () => ({ project: "/project", lease }), owns: () => true,
    onStop: () => false, onInput: async () => "accepted", incarnation: "owner1", generation: () => `gen${++generations}`,
    create: () => ({ start: () => generations === 1 ? firstStart : Promise.resolve({ ok: true, threadId: 2 }), close: async () => {}, reply: async () => true }),
    onState: (state) => states.push(state.state),
  });
  const old = manager.attach("s1");
  await manager.detach("s1");
  expect(await manager.attach("s1")).toEqual({ sessionId: "s1", state: "active" });
  resolveFirst({ ok: true, threadId: 1 });
  await old;
  expect(manager.status("s1")).toEqual({ sessionId: "s1", state: "active" });
  expect(states).toEqual(["attaching", "detached", "attaching", "active"]);
});

test("disconnect closes admission and exact reconnect reopens it", async () => {
  const { TelegramSessionBindings } = await import("./telegram-session");
  const lease = {};
  let status!: (value: import("../remote/client").ClientStatus) => void;
  let input!: (text: string, meta: import("../remote/client").InboundMeta) => Promise<void>;
  let admitted = 0;
  let stopped = 0;
  const manager = new TelegramSessionBindings({
    held: () => ({ project: "/project", lease }), owns: () => true,
    incarnation: "owner1", generation: () => "generation1", onStop: () => { stopped++; return true; },
    onInput: async () => { admitted++; return "accepted"; },
    create: (args) => { status = args.onStatus; input = args.onLine; return { start: async () => ({ ok: true, threadId: 123 }), close: async () => {}, reply: async () => true }; },
  });
  await manager.attach("s1");
  const meta = { updateId: 1, threadId: 123, fromId: 42, receivedAt: 0 };
  status({ state: "disconnected" });
  expect(manager.status("s1").state).toBe("reconnecting");
  await input("ignore", meta);
  expect(admitted).toBe(0);
  expect(stopped).toBe(0);
  status({ state: "connected" });
  expect(manager.status("s1").state).toBe("active");
  await input("accept", { ...meta, updateId: 2 });
  expect(admitted).toBe(1);
});

test("channel revocation invalidates the exact generation before returning acknowledgement", async () => {
  const { TelegramSessionBindings } = await import("./telegram-session");
  const lease = {};
  let revoke!: (id: string) => boolean;
  let stop = 0;
  const manager = new TelegramSessionBindings({ held: () => ({ project: "/project", lease }), owns: () => true,
    incarnation: "owner1", generation: () => "gen1", onStop: () => { stop++; return true; }, onInput: async () => "accepted",
    create: (input) => { revoke = input.onChannelRevoked; return { start: async () => ({ ok: true, threadId: 1 }), close: async () => {}, reply: async () => true }; },
  });
  await manager.attach("s1");
  expect(revoke("cutover")).toBe(true);
  expect(manager.currentGeneration("s1")).toBeUndefined();
  expect(manager.status("s1").state).toBe("detached");
  expect(stop).toBe(1);
  expect(revoke("cutover")).toBe(false);
});

test("status is scoped to the bound session and does not start a turn", async () => {
  const { TelegramSessionBindings } = await import("./telegram-session");
  const lease = {};
  let input!: (text: string, meta: import("../remote/client").InboundMeta) => Promise<void>;
  const replies: string[] = [];
  let admitted = 0;
  const manager = new TelegramSessionBindings({ held: () => ({ project: "/project", lease }), owns: () => true,
    incarnation: "owner1", generation: () => "gen1", onStop: () => false, isBusy: () => true,
    onInput: async () => { admitted++; return "accepted"; },
    create: (args) => { input = args.onLine; return { start: async () => ({ ok: true, threadId: 1, topicUrl: "https://t.me/c/123/1" }), close: async () => {}, reply: async (text) => { replies.push(text); return true; } }; },
  });
  expect(await manager.attach("s1")).toEqual({ sessionId: "s1", state: "active", topicUrl: "https://t.me/c/123/1" });
  await input("/status", { updateId: 1, threadId: 1, fromId: 42, receivedAt: 0 });
  expect(replies).toEqual(["Connected. A turn is running."]);
  expect(admitted).toBe(0);
});

test("the binding's client reads the Hub link of its own session from the dependencies, each time it asks", async () => {
  const { TelegramSessionBindings } = await import("./telegram-session");
  const lease = {};
  const links = new Map<string, string | undefined>([["s1", "https://hub.example.test/?project=p&view=library&synced=one"], ["s2", "https://hub.example.test/?project=p&view=library&synced=two"]]);
  const readers = new Map<string, () => string | undefined>();
  const manager = new TelegramSessionBindings({
    held: () => ({ project: "/project", lease }), owns: () => true,
    onStop: () => false, onInput: async () => "accepted", incarnation: "owner1", generation: () => "gen1",
    hubLink: (sessionId) => links.get(sessionId),
    create: (input) => { readers.set(input.sessionId, input.hubLink); return { start: async () => ({ ok: true, threadId: 1 }), close: async () => {}, reply: async () => true }; },
  });
  await manager.attach("s1");
  await manager.attach("s2");
  expect(readers.get("s1")?.()).toBe("https://hub.example.test/?project=p&view=library&synced=one");
  expect(readers.get("s2")?.()).toBe("https://hub.example.test/?project=p&view=library&synced=two");
  // The copy appears, changes or is deleted after the topic opened: the reader is asked again, not captured.
  links.set("s1", undefined);
  expect(readers.get("s1")?.()).toBeUndefined();
});

test("without a Hub link dependency the binding's client is told there is no link", async () => {
  const { TelegramSessionBindings } = await import("./telegram-session");
  const lease = {};
  let reader: (() => string | undefined) | undefined;
  const manager = new TelegramSessionBindings({
    held: () => ({ project: "/project", lease }), owns: () => true,
    onStop: () => false, onInput: async () => "accepted", incarnation: "owner1", generation: () => "gen1",
    create: (input) => { reader = input.hubLink; return { start: async () => ({ ok: true, threadId: 1 }), close: async () => {}, reply: async () => true }; },
  });
  await manager.attach("s1");
  expect(typeof reader).toBe("function");
  expect(reader?.()).toBeUndefined();
});

test("a card with only Deny takes no Allow, whatever the service passes on; a service without these questions gets none", async () => {
  const lease = {};
  const claims: string[] = [];
  let press!: (answer: { decision: "allow" | "deny"; fromId: number }) => boolean;
  const manager = (desktopApprovals: boolean): TelegramSessionBindings => new TelegramSessionBindings({ held: () => ({ project: "/project", lease }), owns: () => true,
    create: () => ({ start: async () => ({ ok: true, threadId: 1 }), close: async () => {}, reply: async () => true, desktopApprovals,
      askApproval: async (_prompt, _ms, options) => { press = options.claim; return new Promise<never>(() => {}); } }),
    onStop: () => false, onInput: async () => "accepted", generation: () => "g", incarnation: "i" });
  const ask = (bindings: TelegramSessionBindings, denyOnly: boolean): boolean => bindings.projectApproval("s", "g", { prompt: "p", denyOnly }, {
    timeoutMs: 1_000, outlives: true, signal: new AbortController().signal, claim: (answer) => { claims.push(answer.decision); return true; }, undelivered: () => {},
  });
  const current = manager(true);
  await current.attach("s");
  expect(ask(current, true)).toBe(true);
  expect(press({ decision: "allow", fromId: 1 })).toBe(false);
  expect(press({ decision: "deny", fromId: 1 })).toBe(true);
  expect(ask(current, false)).toBe(true);
  expect(press({ decision: "allow", fromId: 1 })).toBe(true);
  expect(claims).toEqual(["deny", "allow"]);

  const older = manager(false);
  await older.attach("s");
  expect(ask(older, false)).toBe(false);
});

test("a failed model call is told without its secrets, also one that the length limit would cut in two", () => {
  const token = `ghp_${"a1B2".repeat(9)}`;
  expect(modelFailureNotice(`401 for ${token}`)).toBe("The turn stopped: the model call failed. 401 for [REDACTED:secret]");
  // Cut first, the rest of the token would no longer look like one.
  const cut = modelFailureNotice(`${"word ".repeat(37)}${token}`);
  expect(cut).not.toContain("ghp_");
  expect(cut.length).toBeLessThan(260);
});

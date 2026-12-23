// Where a managed child's work began, turn by turn (`work-origin.ts`): the mode each of its requests is decided in, and
// what of that survives a queue, a failed turn and a restart. The child processes are fakes.

import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MANAGED_CHILDREN_DEFAULTS } from "../commands/external-agent-gates";
import { joinOrigins, storedOrigin, WORK_ORIGINS, type WorkOrigin } from "../harness/tool/builtin/work-origin";
import { BRIEF, claudeSessionOf, gate, harness, report, scriptedSpawn, tempRepo, testConfig } from "./child-channel.test-helpers";
import { claudeAsking, interactiveClaude, type FakePort } from "./child-channel-gate.test-helpers";
import type { ChildGateContext, ChildPermissionGate } from "./child-channel-gate";

const T = 60_000;
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

/** The end of a fake turn: a report of that status, text that is no report (keryx asks for one), or a process that dies. */
type End = "DONE" | "DONE_WITH_CONCERNS" | "DONE with AC3" | "NEEDS_CONTEXT" | "unreadable" | "dies";

/** No fake turn changes a file, so "nothing changed" must not end the turns keryx adds. */
const CONFIG = testConfig({ isolation: "shared", escalation: { ...MANAGED_CHILDREN_DEFAULTS.escalation, noChangeTurns: 50 } });

/** A gate that allows everything and keeps what it was told; `hold` keeps the n-th request open. */
function recordingGate(hold: Readonly<Record<number, Promise<void>>> = {}): ChildPermissionGate & { readonly seen: ChildGateContext[] } {
  const seen: ChildGateContext[] = [];
  return {
    seen,
    decide: async (_request, ctx) => {
      seen.push(ctx);
      const held = hold[seen.length - 1];
      const stopped = new Promise<void>((resolve) => ctx.signal.addEventListener("abort", () => resolve(), { once: true }));
      if (held !== undefined) await Promise.race([held, stopped]);
      return { allow: true, by: "policy", message: "" };
    },
  };
}

/** Claude turns that each ask for one command and end as `ends` says. */
const turns = (ends: readonly End[]): FakePort =>
  interactiveClaude((call, n) => {
    const end = ends[n] ?? "DONE";
    const ref = claudeSessionOf(call.argv) ?? "s";
    const lines = claudeAsking(ref, ["touch file"], end === "dies" || end === "unreadable" ? "no report" : JSON.stringify(end === "DONE with AC3" ? report("DONE", { acceptance: ["AC1", "AC2", "AC3"].map((id) => ({ id, status: "met" })) }) : report(end)));
    return { lines: end === "dies" ? lines.slice(0, -1) : lines };
  });

async function setup(ends: readonly End[], hold: Readonly<Record<number, Promise<void>>> = {}) {
  const repo = await tempRepo();
  cleanups.push(repo.cleanup);
  const spawn = turns(ends);
  const permissions = recordingGate(hold);
  const open = () => harness(repo.root, { spawn, permissions, config: CONFIG });
  const h = open();
  return { root: repo.root, spawn, permissions, h, open, modes: () => permissions.seen.map((ctx) => ctx.mode) };
}

const start = (h: ReturnType<typeof harness>, workOrigin: WorkOrigin, agent = "claude") =>
  h.channel.start({ runtime: { kind: "external", agent, managed: true }, brief: BRIEF, workerId: "run-1", workOrigin });
const say = (h: ReturnType<typeof harness>, workOrigin: WorkOrigin, over: Record<string, unknown> = {}) =>
  h.channel.send("@claude-1", { contract_version: "1.0.0", kind: "continue", body: "go on", ...over }, workOrigin === "session" ? "operator" : "parent", workOrigin);

async function until(ready: () => boolean): Promise<void> {
  const end = Date.now() + 10_000;
  while (!ready()) {
    if (Date.now() > end) throw new Error("condition not reached");
    await Bun.sleep(5);
  }
}

test("any part that must ask makes the whole ask, and an origin a file does not give is unknown", () => {
  expect(joinOrigins()).toBe("session");
  expect(joinOrigins("session", "hub", "unknown")).toBe("hub");
  expect(joinOrigins("telegram", "session", "hub")).toBe("telegram");
  expect(joinOrigins("session", "assistant")).toBe("assistant");
  expect(joinOrigins("assistant", "unknown")).toBe("unknown");
  expect(storedOrigin("session")).toBe("session");
  expect(storedOrigin(undefined)).toBe("unknown");
  expect(storedOrigin("desktop")).toBe("unknown");
});

for (const origin of ["telegram", "hub", "unknown"] as const) {
  test(`a child started from ${origin} asks for its whole life, whoever addresses it later`, async () => {
    const { h, modes, spawn } = await setup(["DONE", "DONE"]);
    expect((await start(h, origin)).ok).toBe(true);
    await h.channel.settled();
    await say(h, "session");
    await h.channel.settled();
    expect(modes()).toEqual(["ask", "ask"]);
    // claude decides its own edits under acceptEdits; here they come to the gate as well.
    for (const { argv } of spawn.calls) expect(argv[argv.indexOf("--permission-mode") + 1]).toBe("default");
  }, T);
}

test("a child started in the app asks only for the turn a Telegram message began", async () => {
  const { h, modes, spawn } = await setup(["DONE", "DONE", "DONE"]);
  await start(h, "session");
  await h.channel.settled();
  await say(h, "telegram");
  await h.channel.settled();
  await say(h, "session");
  await h.channel.settled();
  expect(modes()).toEqual(["trust", "ask", "trust"]);
  expect(spawn.calls.map(({ argv }) => argv[argv.indexOf("--permission-mode") + 1])).toEqual(["acceptEdits", "default", "acceptEdits"]);
}, T);

test("a child of work the owner asked the assistant for runs up to Trust, brings its edits to the gate, and never through an agent that cannot ask", async () => {
  const repo = await tempRepo();
  cleanups.push(repo.cleanup);
  const spawn = turns(["DONE", "NEEDS_CONTEXT", "DONE"]);
  const permissions = recordingGate();
  const h = harness(repo.root, { spawn, permissions, config: CONFIG }, { permissionMode: () => "auto" });
  await start(h, "session");
  await h.channel.settled();
  await say(h, "assistant");
  await h.channel.settled();
  await say(h, "session");
  await h.channel.settled();
  expect(permissions.seen.map(({ mode, origin }) => [mode, origin])).toEqual([["auto", "session"], ["trust", "assistant"], ["trust", "assistant"]]);
  expect(spawn.calls.map(({ argv }) => argv[argv.indexOf("--permission-mode") + 1])).toEqual(["acceptEdits", "default", "default"]);
  expect(h.channel.startRefusal({ agent: "grok-build" }, "assistant")?.refused).toBe("agent-cannot-ask");
}, T);

test("the turns keryx adds by itself go on asking", async () => {
  const { h, modes } = await setup(["DONE", "unreadable", "DONE"]);
  await start(h, "session");
  await h.channel.settled();
  await say(h, "telegram");
  await h.channel.settled();
  expect(modes()).toEqual(["trust", "ask", "ask"]);
}, T);

for (const end of ["NEEDS_CONTEXT", "dies"] as const) {
  test(`Telegram work that ended with ${end === "dies" ? "a dead process" : "a question"} still asks when the app continues it`, async () => {
    const { h, modes } = await setup(["DONE", end, "DONE", "DONE"]);
    await start(h, "session");
    await h.channel.settled();
    await say(h, "telegram");
    await h.channel.settled();
    await say(h, "session");
    await h.channel.settled();
    await say(h, "session");
    await h.channel.settled();
    expect(modes()).toEqual(["trust", "ask", "ask", "trust"]);
  }, T);
}

test("a queued Telegram message leaves the running turn alone and asks when its own turn comes", async () => {
  const held = gate();
  const { h, modes, permissions } = await setup(["DONE", "DONE", "DONE"], { 0: held.promise });
  await start(h, "session");
  await until(() => permissions.seen.length === 1);
  expect(await say(h, "session")).toMatchObject({ queued: true });
  expect(await say(h, "telegram")).toMatchObject({ queued: true });
  held.open();
  await h.channel.settled();
  expect(modes()).toEqual(["trust", "trust", "ask"]);
}, T);

test("a queued Telegram message that changed the criteria makes the turns before it ask too, also after a report that is done", async () => {
  const held = gate();
  const { h, modes, permissions } = await setup(["DONE with AC3", "DONE with AC3", "DONE with AC3"], { 0: held.promise });
  await start(h, "session");
  await until(() => permissions.seen.length === 1);
  await say(h, "session");
  expect(await say(h, "telegram", { kind: "extend", acceptance_criteria: { add: [{ id: "AC3", text: "It is pushed." }] } })).toMatchObject({ queued: true });
  held.open();
  await h.channel.settled();
  expect(modes()).toEqual(["trust", "ask", "ask"]);
}, T);

test("a restart in the middle of a Telegram turn does not lose where it began", async () => {
  const held = gate();
  const { h, open, modes, permissions } = await setup(["DONE", "DONE", "DONE"], { 1: held.promise });
  await start(h, "session");
  await h.channel.settled();
  await say(h, "telegram");
  await until(() => permissions.seen.length === 2);
  await h.channel.release();
  held.open();
  const again = open();
  await say(again, "session");
  await again.channel.settled();
  expect(modes()).toEqual(["trust", "ask", "ask"]);
}, T);

test("a child from a registry that does not say where it began asks", async () => {
  const { root, h, open, modes } = await setup(["DONE", "DONE"]);
  await start(h, "session");
  await h.channel.settled();
  await h.channel.release();
  const file = new Bun.Glob("**/registry.json").scanSync({ cwd: root, dot: true, absolute: true }).next().value as string;
  const stored = readFileSync(file, "utf8");
  expect(stored).toContain("startedFrom");
  writeFileSync(file, stored.replace(/"startedFrom":\s*"session",?/, "").replace(/,(\s*})/g, "$1"));
  const again = open();
  await say(again, "session");
  await again.channel.settled();
  expect(modes()).toEqual(["trust", "ask"]);
}, T);

test("a report that is done with concerns ends the Telegram work, like one that is done", async () => {
  const { h, modes } = await setup(["DONE", "DONE_WITH_CONCERNS", "DONE"]);
  await start(h, "session");
  await h.channel.settled();
  await say(h, "telegram");
  await h.channel.settled();
  await say(h, "session");
  await h.channel.settled();
  expect(modes()).toEqual(["trust", "ask", "trust"]);
}, T);

test("a Telegram message that arrives while the turn is ending starts the next turn, and that turn asks", async () => {
  const { root, spawn, permissions, modes } = await setup(["DONE", "DONE"]);
  let sent: ReturnType<typeof say> | undefined;
  // The parent is told after the turn has looked at its queue, and before the child is free again.
  const h = harness(root, { spawn, permissions, config: CONFIG }, { onInboxMessage: () => { sent ??= say(h, "telegram"); } });
  await start(h, "session");
  await until(() => permissions.seen.length === 2);
  await h.channel.settled();
  expect(await sent).toMatchObject({ queued: true });
  expect(modes()).toEqual(["trust", "ask"]);
}, T);

test("a queued Telegram message a failed child never got is reported as Telegram's", async () => {
  const { root, permissions } = await setup([]);
  const held = gate();
  // codex names its session itself: one that dies first leaves nothing to continue.
  const spawn = scriptedSpawn(() => ({ stdout: [], exitCode: 1, hold: held.promise }));
  const h = harness(root, { spawn, permissions, config: CONFIG });
  await start(h, "session", "codex-cli");
  await until(() => spawn.calls.length === 1);
  expect(await h.channel.send("@codex-1", { contract_version: "1.0.0", kind: "continue", body: "go on" }, "parent", "telegram")).toMatchObject({ queued: true });
  held.open();
  await h.channel.settled();
  expect((await h.channel.list())[0]).toMatchObject({ state: "failed", queued: 0 });
  expect(h.channel.pendingOrigin()).toBe("telegram");
}, T);

test("a registry whose unfinished work has an unreadable origin asks for what continues it, once", async () => {
  const { root, h, open, modes } = await setup(["DONE", "NEEDS_CONTEXT", "DONE", "DONE"]);
  await start(h, "session");
  await h.channel.settled();
  await say(h, "telegram");
  await h.channel.settled();
  await h.channel.release();
  const file = new Bun.Glob("**/registry.json").scanSync({ cwd: root, dot: true, absolute: true }).next().value as string;
  const stored = readFileSync(file, "utf8");
  const broken = stored.replace(/"unfinishedFrom":\s*"telegram"/, '"unfinishedFrom": 7');
  expect(broken).not.toBe(stored);
  writeFileSync(file, broken);
  const again = open();
  for (let n = 0; n < 2; n += 1) {
    await say(again, "session");
    await again.channel.settled();
  }
  expect(modes()).toEqual(["trust", "ask", "ask", "trust"]);
}, T);

test("the time a question waits for a person does not count against the child's turn", async () => {
  const { root, spawn } = await setup(["DONE"]);
  const asked: ChildGateContext[] = [];
  const permissions: ChildPermissionGate = {
    decide: async (_request, ctx) => {
      asked.push(ctx);
      ctx.onHumanWait?.(true);
      await Bun.sleep(1_500);
      ctx.onHumanWait?.(false);
      return { allow: true, by: "human", message: "" };
    },
  };
  const h = harness(root, { spawn, permissions, config: { ...CONFIG, defaultTimeoutMs: 700 } });
  await start(h, "session");
  await h.channel.settled();
  expect(asked).toHaveLength(1);
  expect(h.channel.drain()).toBeDefined();
  expect((await h.channel.list())[0]).toMatchObject({ state: "idle", turns: 1 });
  expect(readFileSync(new Bun.Glob("**/events.jsonl").scanSync({ cwd: root, dot: true, absolute: true }).next().value as string, "utf8")).toContain('"status":"DONE"');
}, T);

test("what waits for the parent says where the work began", async () => {
  const { h } = await setup(["DONE", "DONE"]);
  await start(h, "session");
  await h.channel.settled();
  expect(h.channel.pendingOrigin()).toBe("session");
  h.channel.drain();
  await say(h, "telegram");
  await h.channel.settled();
  expect(h.channel.pendingOrigin()).toBe("telegram");
  expect(await h.channel.wait(undefined, 1_000)).toMatchObject({ origin: "telegram" });
}, T);

test("an agent that cannot ask is refused work that must, by name", async () => {
  const { h, spawn } = await setup([]);
  for (const agent of ["antigravity-cli", "grok-build"]) {
    expect(await start(h, "telegram", agent)).toMatchObject({ ok: false, refused: "agent-cannot-ask", message: expect.stringContaining("no way to ask") });
    expect(h.channel.startRefusal({ agent }, "telegram")?.refused).toBe("agent-cannot-ask");
    expect(h.channel.startRefusal({ agent }, "session")).toBeUndefined();
  }
  expect(spawn.calls).toHaveLength(0);
  // One the app started already is not handed Telegram work either.
  expect((await start(h, "session", "antigravity-cli")).ok).toBe(true);
  const [child] = await h.channel.list();
  expect(await h.channel.send(`@${child!.name}`, { contract_version: "1.0.0", kind: "continue", body: "go on" }, "parent", "telegram")).toMatchObject({ refused: "agent-cannot-ask" });
  await h.channel.stop(`@${child!.name}`);
}, T);

test("Keryx Desktop passes on exactly keryx's words: one it does not know makes every call ask", () => {
  const rust = readFileSync(path.join(import.meta.dir, "../../apps/desktop/src-tauri/src/assistant_chat.rs"), "utf8");
  const list = /const WORK_ORIGINS: \[&str; \d+\] = \[([^\]]*)\];/.exec(rust)?.[1] ?? "";
  expect([...list.matchAll(/"([a-z]+)"/g)].map((word) => word[1] as string)).toEqual([...WORK_ORIGINS]);
});

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { registerDom, unregisterDom } from "../test/dom";
import type { AttentionTarget } from "../platform/commands";

// R8 / AC12: the "Not viewed" mark on rows, cleared when the session is shown, and ⌘J acting on the host's answer.
// The ordering itself is the host's (projects.rs); the UI only acts on here:true, here:false and null.

let m: typeof import("./nextToCheck");
let isAppShortcut: typeof import("../panels/chromeInput").isAppShortcut;

beforeAll(async () => {
  registerDom();
  m = await import("./nextToCheck");
  ({ isAppShortcut } = await import("../panels/chromeInput"));
});
afterAll(async () => { await unregisterDom(); });

const target = (over: Partial<AttentionTarget> = {}): AttentionTarget =>
  ({ project: "/work/a", sessionId: "s1", title: "One", reason: "notViewed", here: true, ...over });
const key = (over: Partial<Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">> = {}) =>
  ({ code: "KeyJ", metaKey: true, ctrlKey: false, shiftKey: false, altKey: false, ...over });

describe("Not viewed mark", () => {
  test("only this project's marked sessions are listed", () => {
    const ids = m.notViewedIds([
      { project: "/work/a", sessionId: "s1" },
      { project: "/work/b", sessionId: "s2" },
      { project: "/work/a", sessionId: "s3" },
    ], "/work/a");
    expect([...ids].sort()).toEqual(["s1", "s3"]);
    expect(m.notViewedIds([], "/work/a").size).toBe(0);
  });

  test("an answer that is not a list marks nothing", () => {
    expect(m.notViewedIds(null, "/work/a").size).toBe(0);
    expect(m.notViewedIds(undefined, "/work/a").size).toBe(0);
  });

  test("a marked session shows the mark; an unmarked one does not", () => {
    const ids = new Set(["s1"]);
    expect(m.showsNotViewed("s1", ids, false, null)).toBe(true);
    expect(m.showsNotViewed("s2", ids, false, null)).toBe(false);
  });

  test("waiting keeps precedence over the mark", () => {
    expect(m.showsNotViewed("s1", new Set(["s1"]), true, null)).toBe(false);
  });

  test("the shown session carries no mark, and once the host clears it the list no longer has it", () => {
    expect(m.showsNotViewed("s1", new Set(["s1"]), false, "s1")).toBe(false);
    const cleared = m.notViewedIds([], "/work/a");
    expect(m.showsNotViewed("s1", cleared, false, null)).toBe(false);
  });

  test("the shown session is reported while the Sessions view is in front, else as none", () => {
    expect(m.reportedSessionId(true, "s1")).toBe("s1");
    expect(m.reportedSessionId(false, "s1")).toBe("");
    expect(m.reportedSessionId(true, null)).toBe("");
    expect(m.reportedSessionId(true, undefined)).toBe("");
  });
});

describe("Next to check", () => {
  test("null is Nothing to check", () => {
    expect(m.nextToCheckAction(null)).toEqual({ kind: "notice", text: "Nothing to check" });
    expect(m.NOTHING_TO_CHECK).toBe("Nothing to check");
  });

  test("here:true opens the session in this view", () => {
    expect(m.nextToCheckAction(target({ here: true, sessionId: "s9" }))).toEqual({ kind: "open", sessionId: "s9" });
  });

  test("here:false leaves the opening to the host", () => {
    expect(m.nextToCheckAction(target({ here: false }))).toEqual({ kind: "none" });
  });

  test("runNextToCheck opens, notices or does nothing, and reports a failed ask", async () => {
    const run = async (ask: () => Promise<AttentionTarget | null>) => {
      const calls: string[] = [];
      await m.runNextToCheck(ask, {
        open: id => calls.push(`open:${id}`),
        notice: text => calls.push(`notice:${text}`),
        onError: () => calls.push("error"),
      });
      return calls;
    };
    expect(await run(async () => target({ here: true, sessionId: "s2" }))).toEqual(["open:s2"]);
    expect(await run(async () => target({ here: false }))).toEqual([]);
    expect(await run(async () => null)).toEqual(["notice:Nothing to check"]);
    expect(await run(async () => { throw new Error("boom"); })).toEqual(["error"]);
  });
});

describe("a target that cannot be shown", () => {
  const setup = (loadWith: (options: { onGone: () => void }) => void | Promise<void>, forget?: (id: string) => Promise<void>) => {
    const log: string[] = [];
    const deps = {
      reveal: () => { log.push("reveal"); },
      load: async (id: string, options: { onGone: () => void }) => { log.push(`load:${id}`); await loadWith(options); return false; },
      forget: forget ?? (async (id: string) => { log.push(`forget:${id}`); }),
    };
    return { log, deps };
  };

  test("only keryx's unknown-session answer counts as gone", async () => {
    const { RpcError } = await import("../acp/client");
    expect(m.isUnknownSession(new RpcError(-32002, "unknown session"))).toBe(true);
    expect(m.isUnknownSession(new RpcError(-32603, "internal"))).toBe(false);
    expect(m.isUnknownSession(new RpcError(-32000, "session-leased"))).toBe(false);
    expect(m.isUnknownSession(new Error("boom"))).toBe(false);
  });

  test("a load that fails without saying gone keeps the mark", async () => {
    const { log, deps } = setup(() => {});
    m.openNextToCheck("s1", deps);
    await Promise.resolve();
    expect(log).toEqual(["reveal", "load:s1"]);
  });

  test("a load that says gone is forgotten so the next ⌘J moves on", async () => {
    const { log, deps } = setup(o => o.onGone());
    m.openNextToCheck("s2", deps);
    await Promise.resolve();
    expect(log).toEqual(["reveal", "load:s2", "forget:s2"]);
  });

  test("a host that fails to forget is ignored", async () => {
    const { deps } = setup(o => o.onGone(), async () => { throw new Error("no host"); });
    m.openNextToCheck("s3", deps);
    await Promise.resolve();
  });

  test("a held session from another window is shown, without a load or a forget", () => {
    const { log, deps } = setup(() => {});
    m.openNativeSession("s4", { ...deps, showHeld: id => { log.push(`held:${id}`); return true; } });
    expect(log).toEqual(["held:s4", "reveal"]);
  });

  test("a session this window does not hold is loaded, not forgotten", async () => {
    const { log, deps } = setup(() => {});
    m.openNativeSession("s5", { ...deps, showHeld: id => { log.push(`held:${id}`); return false; } });
    await Promise.resolve();
    expect(log).toEqual(["held:s5", "reveal", "load:s5"]);
  });
});

describe("the ⌘J key", () => {
  test("matches Meta+J only", () => {
    expect(m.isNextToCheckKey(key())).toBe(true);
    expect(m.isNextToCheckKey(key({ metaKey: false }))).toBe(false);
    expect(m.isNextToCheckKey(key({ ctrlKey: true }))).toBe(false);
    expect(m.isNextToCheckKey(key({ shiftKey: true }))).toBe(false);
    expect(m.isNextToCheckKey(key({ altKey: true }))).toBe(false);
    expect(m.isNextToCheckKey(key({ code: "KeyK" }))).toBe(false);
  });

  test("a key aimed at the terminal is skipped", () => {
    const host = document.createElement("div");
    host.className = "xterm";
    const inner = document.createElement("textarea");
    host.appendChild(inner);
    expect(m.inTerminal(inner)).toBe(true);
    expect(m.inTerminal(document.createElement("input"))).toBe(false);
    expect(m.inTerminal(null)).toBe(false);
  });

  test("the browser canvas leaves ⌘J to the app", () => {
    expect(isAppShortcut(key())).toBe(true);
    expect(isAppShortcut(key({ metaKey: false }))).toBe(false);
  });
});

import { afterEach, expect, spyOn, test } from "bun:test";
import type { Principal } from "../contracts";
import type { PushNotice } from "./contract";
import { createPushNotifier, createRecency, mayControl } from "./notifier";
import type { PushOwner } from "./subscriptions";

const notice: PushNotice = { type: "turn-finished", kind: "shell", projectId: "project-1", id: "shell-1" };
const owner = (ownerId: string): PushOwner => ({ ownerId, issuer: "https://issuer.example", subject: ownerId, email: `${ownerId}@example.com` });
const operator = (id: string, projectIds?: string[]): Principal => ({ id, kind: "human", role: "operator", ...(projectIds ? { projectIds } : {}) });

function scene(overrides: Partial<Parameters<typeof createPushNotifier>[0]> = {}) {
  let clock = 1_000_000;
  const sent: { ownerIds: readonly string[]; notice: PushNotice }[] = [];
  const notifier = createPushNotifier({
    owners: () => [owner("a"), owner("b")], notify: (message) => { sent.push(message); },
    principal: (person) => operator(person.ownerId), presenceSeconds: 60, now: () => clock, ...overrides,
  });
  return { notifier, sent, advance: (milliseconds: number) => { clock += milliseconds; } };
}

const errors = spyOn(console, "error");
afterEach(() => { errors.mockReset(); });

test("a notice goes to every owner who may control the project, in one call", () => {
  const { notifier, sent } = scene();
  notifier.trigger(notice);
  expect(sent).toEqual([{ ownerIds: ["a", "b"], notice }]);
});

test("a principal narrowed to other projects, a reviewer and an agent may not control a session", () => {
  expect(mayControl(operator("a"), "project-1")).toBe(true);
  expect(mayControl(operator("a", ["project-1", "project-2"]), "project-1")).toBe(true);
  expect(mayControl(operator("a", ["project-2"]), "project-1")).toBe(false);
  expect(mayControl(operator("a", []), "project-1")).toBe(false);
  expect(mayControl({ id: "r", kind: "human", role: "reviewer" }, "project-1")).toBe(false);
  expect(mayControl({ id: "g", kind: "agent", role: "agent" }, "project-1")).toBe(false);
  expect(mayControl({ id: "g", kind: "agent", role: "operator" }, "project-1")).toBe(false);
});

test("an owner whose principal cannot be rebuilt gets nothing and the others still do", () => {
  const { notifier, sent } = scene({ principal: (person) => { if (person.ownerId === "a") throw new Error("not in the roles file"); return operator(person.ownerId); } });
  notifier.trigger(notice);
  expect(sent).toEqual([{ ownerIds: ["b"], notice }]);
  expect(errors).not.toHaveBeenCalled();
});

test("nothing is handed to the sender when nobody is left", () => {
  const { notifier, sent } = scene({ principal: () => ({ id: "r", kind: "human", role: "reviewer" }) });
  notifier.trigger(notice);
  expect(sent).toEqual([]);
});

test("a failing owner list or a failing sender never reaches the caller and logs a fixed text with the error name only", () => {
  const failures: Partial<Parameters<typeof createPushNotifier>[0]>[] = [
    { owners: () => { throw new RangeError("secret endpoint https://push.example/abc"); } },
    { notify: () => { throw new RangeError("secret endpoint https://push.example/abc"); } },
  ];
  for (const failure of failures) {
    errors.mockReset();
    errors.mockImplementation(() => undefined);
    const { notifier } = scene(failure);
    expect(() => notifier.trigger(notice)).not.toThrow();
    expect(errors.mock.calls).toEqual([["Hub push trigger failed", "RangeError"]]);
  }
});

test("presence holds back one person for one session for the window; activity at the terminal holds back everyone for that shell", () => {
  const { notifier, sent, advance } = scene();
  notifier.present("a", { kind: "shell", id: "shell-1" });
  notifier.trigger(notice);
  notifier.trigger({ ...notice, id: "shell-2" });
  notifier.trigger({ ...notice, kind: "session" });
  expect(sent.map((message) => message.ownerIds)).toEqual([["b"], ["a", "b"], ["a", "b"]]);

  advance(59_999);
  notifier.trigger(notice);
  advance(1);
  notifier.trigger(notice);
  expect(sent.slice(3).map((message) => message.ownerIds)).toEqual([["b"], ["a", "b"]]);

  notifier.locallyActive("shell-1");
  notifier.trigger(notice);
  notifier.trigger({ ...notice, type: "share-lost" });
  expect(sent).toHaveLength(5);
  // A Hub-started session has no terminal: the same id as a session is not held back.
  notifier.trigger({ ...notice, kind: "session" });
  notifier.trigger({ ...notice, id: "shell-2" });
  expect(sent).toHaveLength(7);
  advance(60_000);
  notifier.trigger(notice);
  expect(sent).toHaveLength(8);
});

test("a window of 0 keeps nothing and holds nothing back", () => {
  const { notifier, sent } = scene({ presenceSeconds: 0 });
  notifier.present("a", { kind: "shell", id: "shell-1" });
  notifier.locallyActive("shell-1");
  notifier.trigger(notice);
  expect(sent).toEqual([{ ownerIds: ["a", "b"], notice }]);
  const registry = createRecency(0, () => 0);
  registry.mark("key");
  expect(registry.size()).toBe(0);
  expect(registry.recent("key")).toBe(false);
});

test("the registry prunes entries older than the window and never holds more than its bound", () => {
  let clock = 0;
  const registry = createRecency(1000, () => clock, 3);
  registry.mark("a");
  clock = 400;
  registry.mark("b");
  clock = 999;
  expect(registry.recent("a")).toBe(true);
  clock = 1000;
  expect(registry.recent("a")).toBe(false);
  registry.mark("c");
  // Marking prunes what the window has left behind.
  expect(registry.size()).toBe(2);

  clock = 1100;
  registry.mark("d");
  registry.mark("e");
  expect(registry.size()).toBe(3);
  // Over the bound: the one marked longest ago went, though it was still inside the window.
  expect(registry.recent("b")).toBe(false);
  expect(["c", "d", "e"].map((key) => registry.recent(key))).toEqual([true, true, true]);

  // Marking a key again moves it to the newest place: it outlives one marked after its first mark.
  registry.mark("c");
  registry.mark("f");
  expect(["c", "d", "e", "f"].map((key) => registry.recent(key))).toEqual([true, false, true, true]);
});

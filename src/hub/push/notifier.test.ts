import { afterEach, beforeEach, expect, spyOn, test, type Mock } from "bun:test";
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
    principals: () => (person) => operator(person.ownerId), presenceSeconds: 60, now: () => clock, ...overrides,
  });
  return { notifier, sent, advance: (milliseconds: number) => { clock += milliseconds; } };
}

let errors: Mock<typeof console.error>;
beforeEach(() => { errors = spyOn(console, "error"); });
// Restored, not only reset: the spy must not outlive this file's tests.
afterEach(() => { errors.mockRestore(); });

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
  const { notifier, sent } = scene({ principals: () => (person) => { if (person.ownerId === "a") throw new Error("not in the roles file"); return operator(person.ownerId); } });
  notifier.trigger(notice);
  expect(sent).toEqual([{ ownerIds: ["b"], notice }]);
  expect(errors).not.toHaveBeenCalled();
});

test("nothing is handed to the sender when nobody is left", () => {
  const { notifier, sent } = scene({ principals: () => () => ({ id: "r", kind: "human", role: "reviewer" }) });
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

test("a trigger says whether the terminal held it back; a person left out for their own page does not make it held", () => {
  const { notifier, sent, advance } = scene();
  expect(notifier.trigger(notice)).toBe("offered");
  notifier.present("a", { kind: "shell", id: "shell-1" });
  notifier.present("b", { kind: "shell", id: "shell-1" });
  // Everybody is looking at it: nobody is sent anything, and it is not to be offered again.
  expect(notifier.trigger(notice)).toBe("offered");
  expect(sent).toHaveLength(1);

  notifier.locallyActive("shell-1");
  expect(notifier.trigger(notice)).toBe("held-at-terminal");
  expect(notifier.trigger({ ...notice, kind: "session" })).toBe("offered");
  advance(60_000);
  expect(notifier.trigger(notice)).toBe("offered");
  // A failure is logged and not offered again either.
  errors.mockImplementation(() => undefined);
  expect(scene({ owners: () => { throw new Error("no owners"); } }).notifier.trigger(notice)).toBe("offered");
});

test("one person's presence marks are bounded: the twenty-first drops that person's oldest and nobody else's", () => {
  const { notifier, sent } = scene();
  const held = (id: string, kind: PushNotice["kind"] = "shell"): string[] => { sent.length = 0; notifier.trigger({ ...notice, kind, id }); return ["a", "b"].filter((person) => !(sent[0]?.ownerIds ?? []).includes(person)); };
  notifier.present("b", { kind: "shell", id: "watched" });
  for (let index = 0; index < 20; index += 1) notifier.present("a", { kind: "shell", id: `shell-${index}` });
  expect(held("shell-0")).toEqual(["a"]);
  notifier.present("a", { kind: "shell", id: "shell-20" });
  expect(held("shell-0")).toEqual([]);
  expect(held("shell-1")).toEqual(["a"]);
  expect(held("shell-20")).toEqual(["a"]);
  // Thousands of distinct ids from one person leave the other person's mark where it was.
  for (let index = 0; index < 12_000; index += 1) notifier.present("a", { kind: "session", id: `flood-${index}` });
  expect(held("watched")).toEqual(["b"]);
  expect(held("flood-11980", "session")).toEqual(["a"]);
  expect(held("flood-11979", "session")).toEqual([]);
  // A mark that is renewed is not a new one: the person keeps twenty sessions.
  for (let round = 0; round < 3; round += 1) for (let index = 0; index < 20; index += 1) notifier.present("a", { kind: "shell", id: `kept-${index}` });
  expect(held("kept-0")).toEqual(["a"]);
});

test("the notifier's own registries hold 10,000 entries each: one more drops the one marked longest ago", () => {
  const people = Array.from({ length: 10_001 }, (_, index) => owner(`person-${index}`));
  const { notifier, sent } = scene({ owners: () => [people[0]!, people[1]!] });
  for (const person of people) notifier.present(person.ownerId, { kind: "shell", id: "shell-1" });
  notifier.trigger(notice);
  expect(sent.map((message) => message.ownerIds)).toEqual([["person-0"]]);

  for (let index = 0; index <= 10_000; index += 1) notifier.locallyActive(`terminal-${index}`);
  expect(notifier.trigger({ ...notice, id: "terminal-0" })).toBe("offered");
  expect(notifier.trigger({ ...notice, id: "terminal-1" })).toBe("held-at-terminal");
  expect(notifier.trigger({ ...notice, id: "terminal-10000" })).toBe("held-at-terminal");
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

test("marks made with a group are bounded per group: a full group drops its own oldest, whatever else the registry holds", () => {
  const registry = createRecency(1000, () => 0, 10, 2);
  registry.mark("x1", "x");
  registry.mark("y1", "y");
  registry.mark("free");
  registry.mark("x2", "x");
  registry.mark("x3", "x");
  expect(["x1", "x2", "x3", "y1", "free"].map((key) => registry.recent(key))).toEqual([false, true, true, true, true]);
  expect(registry.size()).toBe(4);
});

test("one trigger reads the roles once, however many people hold a device", () => {
  let readings = 0, lookups = 0;
  const people = Array.from({ length: 50 }, (_, index) => owner(`person-${index}`));
  const { notifier, sent } = scene({
    owners: () => people,
    principals: () => { readings += 1; return (person) => { lookups += 1; return operator(person.ownerId); }; },
  });
  notifier.trigger(notice);
  expect({ readings, lookups }).toEqual({ readings: 1, lookups: 50 });
  expect(sent[0]?.ownerIds).toHaveLength(50);
  notifier.trigger(notice);
  // Read again for the next trigger: a role changed in between is seen.
  expect(readings).toBe(2);
});

test("a person whose page shows the session costs no role lookup, and a trigger with nobody else reads no roles", () => {
  let readings = 0;
  const looked: string[] = [];
  const { notifier, sent } = scene({ principals: () => { readings += 1; return (person) => { looked.push(person.ownerId); return operator(person.ownerId); }; } });
  notifier.present("a", notice);
  notifier.trigger(notice);
  expect(looked).toEqual(["b"]);
  notifier.present("b", notice);
  notifier.trigger(notice);
  expect(readings).toBe(1);
  expect(sent).toEqual([{ ownerIds: ["b"], notice }]);
});

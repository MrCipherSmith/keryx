import { afterEach, beforeEach, expect, test } from "bun:test";
import { liveShellLimits } from "../../remote-control/live-shell";
import type { Person } from "../session-sync/hub-harness.test-support";
import { pushSubscriptionPath } from "./contract";
import { busyTurn, createMachineHub, DEFAULT_ROLES, device, PLANTED, plantedApproval, received, shareShell, type Device, type MachineHub, type SharedShell } from "./machine-hub.test-support";
import { createPushNotifier } from "./notifier";
import { listDevices, recordingFetch, registerDevice, type PushFetchStub } from "./push-receiver.test-support";

let hub: MachineHub;
let service: ReturnType<typeof recordingFetch>;

const open = async (fetch: PushFetchStub = service.fetch): Promise<void> => { hub = await createMachineHub({ prefix: "hub-push-live-shell-", fetch }); };
const other = (): Promise<Person> => hub.signIn({ sub: "other", email: "other@example.com" });
const reviewer = (): Promise<Person> => hub.signIn({ sub: "reviewer", email: "reviewer@example.com" });
const leaver = (): Promise<Person> => hub.signIn({ sub: "leaver", email: "leaver@example.com" });
/** What each device received so far, by type; every payload is checked against the payload rule on the way. */
const types = async (shell: SharedShell, target: Device): Promise<string[]> => {
  await hub.settle();
  return received(service.requests, target, { kind: "shell", projectId: hub.project.id, id: shell.shellId });
};

beforeEach(() => { service = recordingFetch(); });
afterEach(async () => { await hub?.close(); });

/** Two operators (one with two devices), a reviewer and a person who is dropped from the roles file after subscribing. */
async function audience() {
  const ownerPhone = await device(hub, hub.owner);
  const ownerTablet = await device(hub, hub.owner, "ru");
  const colleague = await device(hub, await other());
  const reading = await device(hub, await reviewer());
  const gone = await device(hub, await leaver());
  hub.h.roles(DEFAULT_ROLES.filter((entry) => entry.email !== "leaver@example.com"));
  return { ownerPhone, ownerTablet, colleague, reading, gone, recipients: [ownerPhone, ownerTablet, colleague], outsiders: [reading, gone] };
}
type Audience = Awaited<ReturnType<typeof audience>>;

const asksForAction = (type: string): boolean => type === "approval-waiting" || type === "question-waiting";
/**
 * Every device of the shell's author (the person who paired its machine) holds exactly `expected`. Every device of
 * another operator holds the part of it that only informs: a push that asks for an action goes to the one person
 * who may take it. The reviewer and the removed person hold nothing.
 */
async function expectDelivered(shell: SharedShell, people: Audience, expected: string[]): Promise<void> {
  const informing = expected.filter((type) => !asksForAction(type));
  for (const target of [people.ownerPhone, people.ownerTablet]) expect(await types(shell, target)).toEqual(expected);
  expect(await types(shell, people.colleague)).toEqual(informing);
  for (const target of people.outsiders) expect(await types(shell, target)).toEqual([]);
  expect(service.requests).toHaveLength(expected.length * 2 + informing.length);
}

test("a shell that starts waiting for an approval gives one approval-waiting push per device of its author, none to another operator, and nothing on unchanged repeats", async () => {
  await open();
  const people = await audience();
  const shell = await shareShell(hub);
  const turn = busyTurn();
  await shell.update(turn);
  await expectDelivered(shell, people, []);

  const context = { phase: "working" as const, approval: plantedApproval() };
  await shell.update({ ...turn, context });
  await expectDelivered(shell, people, ["approval-waiting"]);

  // The terminal polls about every second with the same state.
  for (let repeat = 0; repeat < 3; repeat += 1) await shell.update({ ...turn, context });
  await expectDelivered(shell, people, ["approval-waiting"]);
});

test("a shell whose first update already carries an approval counts as started waiting", async () => {
  await open();
  const people = await audience();
  const shell = await shareShell(hub);
  const update = { ...busyTurn(), context: { approval: plantedApproval() } };
  await shell.update(update);
  await shell.update(update);
  await expectDelivered(shell, people, ["approval-waiting"]);
});

test("a shell that starts waiting for a question gives one question-waiting push, and again only after it left that state", async () => {
  await open();
  const people = await audience();
  const shell = await shareShell(hub);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "thinking" } });
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  await expectDelivered(shell, people, ["question-waiting"]);

  await shell.update({ ...turn, context: { phase: "working" } });
  await expectDelivered(shell, people, ["question-waiting"]);
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  await expectDelivered(shell, people, ["question-waiting", "question-waiting"]);
});

test("an approval and a question that start in one update give only the approval push", async () => {
  await open();
  const people = await audience();
  const shell = await shareShell(hub);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "working" } });
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  await expectDelivered(shell, people, ["approval-waiting"]);
});

test("a turn that finishes gives one turn-finished push", async () => {
  await open();
  const people = await audience();
  const shell = await shareShell(hub);
  await shell.update(busyTurn());
  const finished = { busy: false, messages: [{ role: "assistant" as const, text: PLANTED.reply }] };
  await shell.update(finished);
  await shell.update(finished);
  await expectDelivered(shell, people, ["turn-finished"]);
});

test("a share lost by heartbeat expiry while a turn is running gives one share-lost push; an idle shell that expires gives none", async () => {
  await open();
  const people = await audience();
  const running = await shareShell(hub);
  const idle = await shareShell(hub);
  await running.update(busyTurn());
  await idle.update();
  const list = (): Promise<Response> => hub.call(`/hub/v2/projects/${hub.project.id}/live-shells`, { cookie: hub.cookie });

  hub.h.advance(liveShellLimits.heartbeatMs - 1);
  expect(((await (await list()).json()) as { shells: unknown[] }).shells).toHaveLength(2);
  await expectDelivered(running, people, []);

  hub.h.advance(1);
  // Any live-shell call retires the shells whose heartbeat is too old; so does the Hub's own timer.
  expect(((await (await list()).json()) as { shells: unknown[] }).shells).toHaveLength(0);
  expect(((await (await list()).json()) as { shells: unknown[] }).shells).toHaveLength(0);
  await expectDelivered(running, people, ["share-lost"]);
  expect(await types(idle, people.ownerPhone)).toEqual([]);
});

test("a shell the terminal removes itself while a turn is running gives no push", async () => {
  await open();
  const people = await audience();
  const shell = await shareShell(hub);
  await shell.update({ ...busyTurn(), context: { phase: "working" } });
  expect((await shell.remove()).status).toBe(200);
  hub.h.advance(liveShellLimits.heartbeatMs * 2);
  expect((await hub.call(`/hub/v2/projects/${hub.project.id}/live-shells`, { cookie: hub.cookie })).status).toBe(200);
  await expectDelivered(shell, people, []);
});

test("a revoked device receives nothing on a later trigger (AC2)", async () => {
  await open();
  const kept = await device(hub, hub.owner);
  const revoked = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "working" } });
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  expect(await types(shell, kept)).toEqual(["question-waiting"]);
  expect(await types(shell, revoked)).toEqual(["question-waiting"]);

  expect((await hub.h.call(pushSubscriptionPath(revoked.id), "DELETE", hub.owner.headers)).status).toBe(200);
  await shell.update({ busy: false });
  expect(await types(shell, kept)).toEqual(["question-waiting", "turn-finished"]);
  expect(await types(shell, revoked)).toEqual(["question-waiting"]);
});

test("the machine request that causes a push is answered while the push service hangs (AC2: the machine request is neither delayed nor failed)", async () => {
  let release!: () => void;
  const hanging = new Promise<void>((resolve) => { release = resolve; });
  let started = 0;
  await open(async () => { started += 1; await hanging; return new Response(null, { status: 201 }); });
  const { device: registered } = await registerDevice(hub.h, hub.owner);
  const shell = await shareShell(hub);
  await shell.update(busyTurn());

  const answer = await shell.post({ busy: false });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ command: null });
  // The next poll is answered too, while the first push is still unanswered.
  expect((await shell.post({ busy: false })).status).toBe(200);
  let settled = false;
  const settling = hub.settle().then(() => { settled = true; });
  await new Promise<void>((resolve) => { setImmediate(resolve); });
  expect(started).toBe(1);
  expect(settled).toBe(false);
  release();
  await settling;
  expect(hub.h.app.push!.counters()).toMatchObject({ delivered: 1, failed: 0 });
  expect((await listDevices(hub.h, hub.owner)).map((entry) => entry.id)).toEqual([registered.id]);
});

test("the machine request that causes a push is answered when the push service call throws (AC2: the machine request is neither delayed nor failed)", async () => {
  let calls = 0;
  await open(() => { calls += 1; throw new TypeError("fetch failed"); });
  const { device: registered } = await registerDevice(hub.h, hub.owner);
  const shell = await shareShell(hub);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "working" } });

  const answer = await shell.post({ ...turn, context: { phase: "waiting-input" } });
  expect(answer.status).toBe(200);
  expect(await answer.json()).toEqual({ command: null });
  await hub.settle();
  expect(calls).toBe(1);
  expect(hub.h.app.push!.counters()).toMatchObject({ delivered: 0, failed: 1 });
  // The subscription is kept and nothing is retried: the next trigger makes the only new call.
  expect((await listDevices(hub.h, hub.owner)).map((entry) => entry.id)).toEqual([registered.id]);
  await shell.update({ ...turn, context: { phase: "working" } });
  await hub.settle();
  expect(calls).toBe(1);
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  await hub.settle();
  expect(calls).toBe(2);
});

test("a person narrowed to another project gets none: the recipient rule alone, because no per-person sign-in of this Hub carries a project list", async () => {
  await open();
  const sent: string[][] = [];
  const people = [{ ownerId: "inside", issuer: "https://issuer.example", subject: "inside", email: "inside@example.com" }, { ownerId: "outside", issuer: "https://issuer.example", subject: "outside", email: "outside@example.com" }];
  const notifier = createPushNotifier({
    owners: () => people, notify: (message) => { sent.push([...message.ownerIds]); }, presenceSeconds: 60, now: () => hub.h.now(),
    principals: () => (person) => ({ id: person.ownerId, kind: "human", role: "operator", projectIds: [person.ownerId === "inside" ? hub.project.id : "another-project"] }),
  });
  notifier.trigger({ type: "approval-waiting", kind: "shell", projectId: hub.project.id, id: "shell-1" });
  expect(sent).toEqual([["inside"]]);
});

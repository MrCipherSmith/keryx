import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { liveShellLimits } from "../../remote-control/live-shell";
import { success } from "../remote-v2/fixture.test-support";
import type { Person } from "../session-sync/hub-harness.test-support";
import { PUSH_PRESENCE_SECONDS_DEFAULT, pushPresencePath } from "./contract";
import { busyTurn, createMachineHub, device, elapse, plantedApproval, received, shareShell, type Device, type MachineHub, type SharedShell } from "./machine-hub.test-support";
import { recordingFetch } from "./push-receiver.test-support";

/**
 * What the Hub infers from the polls of a real terminal: a terminal is busy
 * for more than a turn, keeps some approvals to itself, and can start and end
 * a turn between two polls.
 */

let hub: MachineHub;
let service: ReturnType<typeof recordingFetch>;

const WINDOW_MS = PUSH_PRESENCE_SECONDS_DEFAULT * 1000;
const open = async (presenceSeconds?: number): Promise<void> => {
  hub = await createMachineHub({ prefix: "hub-push-inference-", fetch: service.fetch, ...(presenceSeconds === undefined ? {} : { push: { presenceSeconds } }) });
};
const other = (): Promise<Person> => hub.signIn({ sub: "other", email: "other@example.com" });
const types = async (shell: SharedShell, target: Device): Promise<string[]> => {
  await hub.settle();
  return received(service.requests, target, { kind: "shell", projectId: hub.project.id, id: shell.shellId });
};
const unshared = () => ({ ...plantedApproval(), canAnswer: false });
const listed = async (): Promise<number> => ((await success<{ shells: unknown[] }>(await hub.call(`/hub/v2/projects/${hub.project.id}/live-shells`, { cookie: hub.cookie }))).shells.length);
/** A message sent through the Hub and handed to the terminal; returns the operation to acknowledge. */
async function sendThroughHub(shell: SharedShell): Promise<string> {
  const clientId = randomUUID();
  const write = (action: string, body: unknown): Promise<Response> => hub.call(`${shell.detailPath}/${action}`, { method: "POST", cookie: hub.cookie, body });
  await success(await write("claim", { clientId }));
  const sent = await success<{ operationId: string }>(await write("message", { clientId, text: "From the phone" }));
  expect((await shell.update()).command).toMatchObject({ id: sent.operationId, kind: "message" });
  return sent.operationId;
}

beforeEach(() => { service = recordingFetch(); });
afterEach(async () => { await hub?.close(); });

// --- An approval the terminal did not share with the Hub ---

test("an approval the terminal did not share with the Hub gives question-waiting, once, and never approval-waiting", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  const state = { ...busyTurn(), context: { phase: "waiting-input" as const, approval: unshared() } };
  await shell.update(state);
  for (let repeat = 0; repeat < 3; repeat += 1) await shell.update(state);
  expect(await types(shell, mine)).toEqual(["question-waiting"]);
});

test("each approval is one wait by its id: an unshared one gives question-waiting and a shared one that follows gives approval-waiting", async () => {
  await open(0);
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: unshared() } });
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: unshared() } });
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  expect(await types(shell, mine)).toEqual(["question-waiting", "question-waiting", "approval-waiting"]);
});

// --- A turn is the terminal's turn id, not its busy flag ---

test("an overlay at the terminal (busy with no turn) held past the window and closed gives no turn-finished", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  await shell.update({ busy: true });
  await elapse(hub, WINDOW_MS + 1000, [shell]);
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual([]);
});

test("a terminal that turns busy with no turn is not taken for a turn started there: a question that follows is announced", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  await shell.update({ busy: true });
  await shell.update({ busy: true, context: { phase: "waiting-input" } });
  expect(await types(shell, mine)).toEqual(["question-waiting"]);
});

test("queued turns that follow each other with the terminal busy throughout give one turn-finished each", async () => {
  await open(0);
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update(busyTurn());
  // The queue is not empty between the turns: busy stays true and only the turn id changes.
  await shell.update(busyTurn());
  expect(await types(shell, mine)).toEqual(["turn-finished"]);
  // The second turn is over and the terminal is still busy with something that is not a turn.
  await shell.update({ busy: true });
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual(["turn-finished", "turn-finished"]);
});

test("a queued turn that starts with no message from the Hub counts as activity at the terminal", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update(busyTurn());
  await shell.update(busyTurn());
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual([]);
});

test("a share that expires while the terminal is busy with no turn gives no share-lost", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update({ busy: true });
  hub.h.advance(liveShellLimits.heartbeatMs);
  expect(await listed()).toBe(0);
  expect(await types(shell, mine)).toEqual([]);
});

// --- The mark of a Hub-started turn ---

test("a Hub-started turn that starts and ends between two polls does not make the next turn typed at the terminal the Hub's", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const operationId = await sendThroughHub(shell);
  // The acknowledging update is idle, as the one before it: the turn was never seen.
  await shell.update({ busy: false, ack: { id: operationId, status: "applied" } });
  await elapse(hub, 5 * 60_000, [shell]);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual([]);
});

test("a Hub-started turn whose acknowledgement comes before its turn id is still the Hub's", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const operationId = await sendThroughHub(shell);
  // The terminal accepted the message and is busy starting the turn; the turn id comes with the next poll.
  await shell.update({ busy: true, ack: { id: operationId, status: "applied" } });
  await shell.update(busyTurn());
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual(["turn-finished"]);
});

// --- A wait that starts while the terminal hold-back is active ---

test("an approval that starts inside the terminal hold-back and still waits when it ends is announced then, once", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const theirs = await device(hub, await other());
  const shell = await shareShell(hub);
  await shell.update();
  const turn = busyTurn();
  await shell.update(turn);
  await elapse(hub, 20_000, [shell]);
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  await elapse(hub, WINDOW_MS - 20_000 - 1, [shell]);
  for (const target of [mine, theirs]) expect(await types(shell, target)).toEqual([]);

  await elapse(hub, 1, [shell]);
  for (const target of [mine, theirs]) expect(await types(shell, target)).toEqual(["approval-waiting"]);
  await elapse(hub, WINDOW_MS * 2, [shell]);
  for (const target of [mine, theirs]) expect(await types(shell, target)).toEqual(["approval-waiting"]);
});

test("a question that starts inside the terminal hold-back and still waits when it ends is announced then, once", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const turn = busyTurn();
  await shell.update(turn);
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  expect(await types(shell, mine)).toEqual([]);
  await elapse(hub, WINDOW_MS, [shell]);
  await elapse(hub, WINDOW_MS, [shell]);
  expect(await types(shell, mine)).toEqual(["question-waiting"]);
});

test("a held approval that is answered at the terminal before the hold-back ends is never announced", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const turn = busyTurn();
  await shell.update(turn);
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  await elapse(hub, 40_000, [shell]);
  await shell.update({ ...turn, context: { phase: "working" } });
  await elapse(hub, WINDOW_MS * 3, [shell]);
  expect(await types(shell, mine)).toEqual([]);
});

test("a person held back by their own page is not told later, and nobody is told twice about one wait", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const theirs = await device(hub, await other());
  const shell = await shareShell(hub);
  const turn = busyTurn();
  await shell.update(turn);
  const seen = await hub.h.call(pushPresencePath(), "POST", { ...hub.owner.headers, "Idempotency-Key": randomUUID() }, { projectId: hub.project.id, kind: "shell", id: shell.shellId });
  expect(seen.status).toBe(200);
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  await elapse(hub, WINDOW_MS * 3, [shell]);
  expect(await types(shell, mine)).toEqual([]);
  expect(await types(shell, theirs)).toEqual(["approval-waiting"]);
});

// --- A shell's own poll ---

test("a shell that was silent for the heartbeat limit is not retired by its own returning poll", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  const state = { ...busyTurn(), context: { phase: "waiting-input" as const, approval: plantedApproval() } };
  await shell.update(state);
  expect(await types(shell, mine)).toEqual(["approval-waiting"]);

  hub.h.advance(liveShellLimits.heartbeatMs * 2);
  await shell.update(state);
  expect(await listed()).toBe(1);
  expect(await types(shell, mine)).toEqual(["approval-waiting"]);

  // Another shell's poll still retires it once it is silent again.
  const neighbour = await shareShell(hub);
  hub.h.advance(liveShellLimits.heartbeatMs);
  await neighbour.update();
  expect(await listed()).toBe(1);
  expect(await types(shell, mine)).toEqual(["approval-waiting", "share-lost"]);
});

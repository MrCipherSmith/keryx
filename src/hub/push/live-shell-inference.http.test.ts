import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { liveShellLimits, type LiveShellUpdate } from "../../remote-control/live-shell";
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
/** A command sent through the Hub and handed to the terminal on its next poll, `state` being what that poll reports; returns the operation to acknowledge. */
async function throughHub(shell: SharedShell, action: string, body: Record<string, unknown>, state?: Partial<LiveShellUpdate>): Promise<string> {
  const clientId = randomUUID();
  const write = (name: string, input: unknown): Promise<Response> => hub.call(`${shell.detailPath}/${name}`, { method: "POST", cookie: hub.cookie, body: input });
  await success(await write("claim", { clientId }));
  const sent = await success<{ operationId: string }>(await write(action, { clientId, ...body }));
  expect((await shell.update(state)).command).toMatchObject({ id: sent.operationId, kind: action });
  return sent.operationId;
}
const sendThroughHub = (shell: SharedShell): Promise<string> => throughHub(shell, "message", { text: "From the phone" });

/**
 * What an operator who is not the author of the shell receives out of `types`: a push that asks for an action
 * (an approval or a question waiting) goes to the author alone, the rest goes to every operator of the project.
 */
const informed = (types: string[]): string[] => types.filter((type) => type !== "approval-waiting" && type !== "question-waiting");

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
  const queued = busyTurn();
  await shell.update(queued);
  // The turn that was replaced ended before the queued one began: its finish is not held back by the queued turn's start.
  expect(await types(shell, mine)).toEqual(["turn-finished"]);
  // Everything after the queued turn's start happens in front of somebody: its approval and its own finish are held.
  await shell.update({ ...queued, context: { phase: "waiting-input", approval: plantedApproval() } });
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual(["turn-finished"]);
});

test("a turn that directly replaces a Hub-started turn does not swallow that turn's turn-finished", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const operationId = await sendThroughHub(shell);
  await shell.update({ ...busyTurn(), ack: { id: operationId, status: "applied" } });
  // The Hub's turn ends and a turn nobody typed (a queued agent message, a wake) starts in the same tick: no poll sees a gap.
  const woken = busyTurn();
  await shell.update(woken);
  expect(await types(shell, mine)).toEqual(["turn-finished"]);
  // The rule for what follows is unchanged: a turn that starts with no Hub message counts as activity at the terminal.
  await shell.update({ ...woken, context: { phase: "waiting-input", approval: plantedApproval() } });
  expect(await types(shell, mine)).toEqual(["turn-finished"]);
});

test("a turn replaced right after its approval was answered at the terminal has its turn-finished held back", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const operationId = await sendThroughHub(shell);
  const turn = { ...busyTurn(), context: { phase: "waiting-input" as const, approval: plantedApproval() } };
  await shell.update({ ...turn, ack: { id: operationId, status: "applied" } });
  expect(await types(shell, mine)).toEqual(["approval-waiting"]);
  // The approval is gone with nothing sent through the Hub and the next turn runs: somebody answered at the terminal.
  await shell.update(busyTurn());
  expect(await types(shell, mine)).toEqual(["approval-waiting"]);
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

test("a Hub message acknowledged in the update that shows its turn makes that turn the Hub's", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const operationId = await sendThroughHub(shell);
  await shell.update({ ...busyTurn(), ack: { id: operationId, status: "applied" } });
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual(["turn-finished"]);
});

test("a Hub message acknowledged by a shell that is busy with no turn does not make a later turn typed at the terminal the Hub's", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const operationId = await sendThroughHub(shell);
  // The Hub's turn started and ended between two polls, and an overlay keeps the terminal busy: the turn was never seen.
  await shell.update({ busy: true, ack: { id: operationId, status: "applied" } });
  await elapse(hub, 5 * 60_000, [shell]);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual([]);
});

test("a Hub-started turn whose turn id comes one poll after its acknowledgement is still the Hub's", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const operationId = await sendThroughHub(shell);
  await shell.update({ busy: true, ack: { id: operationId, status: "applied" } });
  await elapse(hub, liveShellLimits.heartbeatMs, [shell]);
  await shell.update(busyTurn());
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual(["turn-finished"]);
});

test("the mark of a Hub message lasts one heartbeat interval: a turn that starts later is taken for one started at the terminal", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const operationId = await sendThroughHub(shell);
  await shell.update({ busy: true, ack: { id: operationId, status: "applied" } });
  await elapse(hub, liveShellLimits.heartbeatMs + 1, [shell]);
  await shell.update(busyTurn());
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual([]);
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
  expect(await types(shell, mine)).toEqual([]);
  expect(await types(shell, theirs)).toEqual(informed([]));

  await elapse(hub, 1, [shell]);
  expect(await types(shell, mine)).toEqual(["approval-waiting"]);
  expect(await types(shell, theirs)).toEqual(informed(["approval-waiting"]));
  await elapse(hub, WINDOW_MS * 2, [shell]);
  expect(await types(shell, mine)).toEqual(["approval-waiting"]);
  expect(await types(shell, theirs)).toEqual(informed(["approval-waiting"]));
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

test("a question that follows an approval with no other update between them is announced", async () => {
  await open(0);
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  const question = { ...turn, context: { phase: "waiting-input" as const } };
  await shell.update(question);
  await shell.update(question);
  expect(await types(shell, mine)).toEqual(["approval-waiting", "question-waiting"]);
});

test("a question that directly follows a held approval is announced when the hold-back ends, once", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const turn = busyTurn();
  await shell.update(turn);
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  expect(await types(shell, mine)).toEqual([]);
  await elapse(hub, WINDOW_MS, [shell]);
  expect(await types(shell, mine)).toEqual(["question-waiting"]);
  await elapse(hub, WINDOW_MS * 2, [shell]);
  expect(await types(shell, mine)).toEqual(["question-waiting"]);
});

test("a held approval that is answered through the Hub is not announced later", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const turn = busyTurn();
  await shell.update(turn);
  const approval = plantedApproval();
  const waiting = { ...turn, context: { phase: "waiting-input" as const, approval } };
  await shell.update(waiting);
  const operationId = await throughHub(shell, "answer-approval", { approvalId: approval.id, decision: "allow" }, waiting);
  await shell.update({ ...turn, context: { phase: "working" }, ack: { id: operationId, status: "applied" } });
  await elapse(hub, WINDOW_MS * 3, [shell]);
  expect(await types(shell, mine)).toEqual([]);
});

test("a held approval that is replaced by another approval announces the second one, once", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  const turn = busyTurn();
  await shell.update(turn);
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  await elapse(hub, 20_000, [shell]);
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  // The first approval was answered at the terminal, so the hold-back runs anew from that moment.
  await elapse(hub, WINDOW_MS - 1, [shell]);
  expect(await types(shell, mine)).toEqual([]);
  await elapse(hub, 1, [shell]);
  expect(await types(shell, mine)).toEqual(["approval-waiting"]);
  await elapse(hub, WINDOW_MS * 2, [shell]);
  expect(await types(shell, mine)).toEqual(["approval-waiting"]);
});

test("a shell that expires while a wait is held sends nothing for that wait afterwards", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  const neighbour = await shareShell(hub);
  await shell.update();
  await neighbour.update();
  const turn = busyTurn();
  await shell.update(turn);
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  // The machine goes silent inside the hold-back; the other shell keeps polling and retires it.
  await elapse(hub, liveShellLimits.heartbeatMs + WINDOW_MS * 3, [neighbour]);
  expect(await listed()).toBe(1);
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
  expect(await types(shell, theirs)).toEqual(informed(["approval-waiting"]));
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

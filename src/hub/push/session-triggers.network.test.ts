import { afterEach, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { D, hubRun } from "../remote-v2/fixture.test-support";
import { LIVE_SHELL_TRANSITION_BURST, LIVE_SHELL_TRANSITION_REFILL_MS } from "../remote-v2/live-shells";
import type { Person } from "../session-sync/hub-harness.test-support";
import { PUSH_PRESENCE_SECONDS_DEFAULT, pushPresencePath } from "./contract";
import { createMachineHub, DEFAULT_ROLES, device, PLANTED, received, startedTurn, type Device, type MachineHub } from "./machine-hub.test-support";
import { recordingFetch } from "./push-receiver.test-support";

let hub: MachineHub;
let service: ReturnType<typeof recordingFetch>;

const other = (): Promise<Person> => hub.signIn({ sub: "other", email: "other@example.com" });
const types = async (sessionId: string, target: Device): Promise<string[]> => {
  await hub.settle();
  return received(service.requests, target, { kind: "session", projectId: hub.project.id, id: sessionId });
};
const approvalRequest = (approvalId: string, expiresInMs = 240_000) =>
  ({ kind: "approval-request", approvalId, actionFingerprint: D, policyDigest: D, expiresAt: new Date(Date.now() + expiresInMs).toISOString(), summary: PLANTED.summary, localRequired: false });

beforeEach(async () => {
  service = recordingFetch();
  hub = await createMachineHub({ prefix: "hub-push-session-", fetch: service.fetch });
});
afterEach(async () => { await hub?.close(); });

/** Two operators (one with two devices), a reviewer and a person who is dropped from the roles file after subscribing. */
async function audience() {
  const ownerPhone = await device(hub, hub.owner);
  const ownerTablet = await device(hub, hub.owner, "ru");
  const colleague = await device(hub, await other());
  const reading = await device(hub, await hub.signIn({ sub: "reviewer", email: "reviewer@example.com" }));
  const gone = await device(hub, await hub.signIn({ sub: "leaver", email: "leaver@example.com" }));
  hub.h.roles(DEFAULT_ROLES.filter((entry) => entry.email !== "leaver@example.com"));
  return { recipients: [ownerPhone, ownerTablet, colleague], outsiders: [reading, gone] };
}
async function expectDelivered(sessionId: string, people: Awaited<ReturnType<typeof audience>>, expected: string[]): Promise<void> {
  for (const target of people.recipients) expect(await types(sessionId, target)).toEqual(expected);
  for (const target of people.outsiders) expect(await types(sessionId, target)).toEqual([]);
  expect(service.requests).toHaveLength(expected.length * people.recipients.length);
}

test("an applied approval request that is waiting gives one approval-waiting push and a run that succeeds gives one turn-finished push; a replayed event gives none", async () => {
  const people = await audience();
  const run = await startedTurn(hub);
  await run.running();
  await expectDelivered(run.sessionId, people, []);

  const question = approvalRequest(randomUUID());
  expect((await run.runEvent(4, question)).payload).toMatchObject({ localSeq: 4 });
  await expectDelivered(run.sessionId, people, ["approval-waiting"]);
  // The machine replays its outbox after a reconnect: the same event again, acknowledged and applied once.
  for (let replay = 0; replay < 2; replay += 1) expect((await run.runEvent(4, question)).payload).toMatchObject({ localSeq: 4 });
  await expectDelivered(run.sessionId, people, ["approval-waiting"]);

  await run.runEvent(5, { kind: "approval-outcome", approvalId: question.approvalId, decision: "allow-once", application: "applied" });
  await expectDelivered(run.sessionId, people, ["approval-waiting"]);

  await run.state(6, "succeeded");
  await expectDelivered(run.sessionId, people, ["approval-waiting", "turn-finished"]);
  expect(hubRun(hub.dataDir, run.runId)?.state).toBe("succeeded");
  await run.state(6, "succeeded");
  await run.runEvent(4, question);
  await expectDelivered(run.sessionId, people, ["approval-waiting", "turn-finished"]);

  // A later event that only repeats the terminal state moves the run nowhere.
  await run.state(7, "succeeded");
  await expectDelivered(run.sessionId, people, ["approval-waiting", "turn-finished"]);
});

test("a run that fails gives one turn-finished push", async () => {
  const mine = await device(hub, hub.owner);
  const run = await startedTurn(hub);
  await run.running();
  await run.state(4, "failed");
  await run.state(4, "failed");
  expect(await types(run.sessionId, mine)).toEqual(["turn-finished"]);
});

test("a run that is cancelled gives one turn-finished push, and the step before it none", async () => {
  const mine = await device(hub, hub.owner);
  const run = await startedTurn(hub);
  await run.running();
  await run.state(4, "cancelling");
  expect(await types(run.sessionId, mine)).toEqual([]);
  await run.state(5, "cancelled");
  expect(await types(run.sessionId, mine)).toEqual(["turn-finished"]);
});

test("an approval request that arrives already expired is not waiting and gives no push", async () => {
  const mine = await device(hub, hub.owner);
  const run = await startedTurn(hub);
  await run.running();
  // The event is taken and applied; it is the expiry, not a refusal, that keeps it from being a wait.
  expect((await run.runEvent(4, approvalRequest(randomUUID(), -1000))).payload).toMatchObject({ localSeq: 4 });
  expect(await types(run.sessionId, mine)).toEqual([]);
  // The same path with a request that has not expired does announce it.
  expect((await run.runEvent(5, approvalRequest(randomUUID()))).payload).toMatchObject({ localSeq: 5 });
  expect(await types(run.sessionId, mine)).toEqual(["approval-waiting"]);
});

test("a run the Hub itself ends as rejected gives no push", async () => {
  const mine = await device(hub, hub.owner);
  const refused = await startedTurn(hub);
  // The machine refuses the start before running it: the Hub ends the run as rejected, with no run event.
  refused.s.peer.send("command-receipt", { commandId: refused.command.commandId, hubSequence: refused.command.hubSequence, runId: refused.runId, sessionId: refused.sessionId, observedRunVersion: 1, status: "rejected", errorCode: "checkout-dirty" });
  refused.s.peer.send("heartbeat", { daemonId: "daemon-1" });
  await refused.s.peer.next("heartbeat-ack");
  expect(hubRun(hub.dataDir, refused.runId)?.state).toBe("rejected");
  expect(await types(refused.sessionId, mine)).toEqual([]);
});

test("a terminal event that contradicts the stored terminal state is refused and gives no push", async () => {
  const mine = await device(hub, hub.owner);
  const run = await startedTurn(hub);
  await run.running();
  await run.state(4, "succeeded");
  expect(await types(run.sessionId, mine)).toEqual(["turn-finished"]);
  expect((await run.state(5, "failed", "error")).payload).toMatchObject({ code: "recovery-required" });
  expect(hubRun(hub.dataDir, run.runId)?.state).toBe("succeeded");
  expect(await types(run.sessionId, mine)).toEqual(["turn-finished"]);
});

test("a person who reported presence in the session gets no push for it while another operator does, and gets it again after the window", async () => {
  const mine = await device(hub, hub.owner);
  const theirs = await device(hub, await other());
  const run = await startedTurn(hub);
  await run.running();
  const present = await hub.h.call(pushPresencePath(), "POST", hub.owner.headers, { projectId: hub.project.id, kind: "session", id: run.sessionId });
  expect(present.status).toBe(200);

  await run.runEvent(4, approvalRequest(randomUUID()));
  expect(await types(run.sessionId, mine)).toEqual([]);
  expect(await types(run.sessionId, theirs)).toEqual(["approval-waiting"]);

  hub.h.advance(PUSH_PRESENCE_SECONDS_DEFAULT * 1000);
  await run.state(5, "failed");
  expect(await types(run.sessionId, mine)).toEqual(["turn-finished"]);
  expect(await types(run.sessionId, theirs)).toEqual(["approval-waiting", "turn-finished"]);
});

// --- A machine's approval requests are bounded by the same per-machine allowance as its live shells ---
test("a machine that floods approval requests on one run tells people a bounded number of times, and another machine's run is not affected", async () => {
  const mine = await device(hub, hub.owner);
  const flooding = await startedTurn(hub);
  await flooding.running();
  const quiet = await startedTurn(hub);
  await quiet.running();
  const sent = async (): Promise<number> => { await hub.settle(); return service.requests.filter((request) => request.url === mine.subscription.endpoint).length; };
  for (let round = 0; round < LIVE_SHELL_TRANSITION_BURST + 10; round += 1) expect((await flooding.runEvent(4 + round, approvalRequest(randomUUID()))).payload).toMatchObject({ localSeq: 4 + round });
  expect(await sent()).toBe(LIVE_SHELL_TRANSITION_BURST);
  // What was over the allowance is counted where the other push outcomes are.
  expect(hub.h.app.push!.counters()).toMatchObject({ delivered: LIVE_SHELL_TRANSITION_BURST, throttled: 10 });
  // The other machine has its own allowance.
  await quiet.runEvent(4, approvalRequest(randomUUID()));
  expect(await types(quiet.sessionId, mine)).toEqual(["approval-waiting"]);
  expect(await sent()).toBe(LIVE_SHELL_TRANSITION_BURST + 1);
  // The allowance comes back with time.
  hub.h.advance(LIVE_SHELL_TRANSITION_REFILL_MS * 2);
  await flooding.runEvent(4 + LIVE_SHELL_TRANSITION_BURST + 10, approvalRequest(randomUUID()));
  expect(await sent()).toBe(LIVE_SHELL_TRANSITION_BURST + 2);
});

import { afterEach, expect, test } from "bun:test";
import { canonicalDigest, type Control, type FrameOf } from "../../remote-control/protocol";
import { openHubStore } from "../store";
import { expirePendingCommands } from "./delivery";
import type { StoredCommand } from "./model";
import type { EventRefusal } from "./refused-events";
import { admittedSession, appliedController, D, fixture, hubSessionPending, success, type Fixture } from "./fixture.test-support";
/**
 * A machine resends an event until Hub acknowledges it and takes no work before that. Hub therefore keeps, lists and acknowledges an owned
 * event in its exact place that it cannot apply, and leaves without acknowledgement only what must not be taken from this machine.
 */
let f: Fixture;
afterEach(async () => { if (f) await f.close(); });
type RunEvent = FrameOf<"run-event">["payload"];
const adHoc = { mode: "ad-hoc", profileConsentVersion: 1 } as const;
const risk: Control["CommandCatalogueEntry"] = { commandName: "risk", summary: "Fixture workspace command that asks a human", handlerId: "native.fixture.risk", inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] },
  resultSchema: { type: "string", maxLength: 32768 }, mutationClass: "workspace", states: ["idle"], busyPolicy: "reject", confirmation: "human", availability: "available", reason: "explicit-test-fixture" };
const soon = (ms = 60_000) => new Date(Date.now() + ms).toISOString();
/** A session with a held controller, whose machine is a protocol peer that can send any event. */
async function controlled(catalogue: Control["CommandCatalogueEntry"][] = []) {
  f = await fixture(); const s = await admittedSession(f, catalogue), claim = await appliedController(f, s);
  const controller = { controllerLeaseId: claim.lease.controllerLeaseId, expectedControllerVersion: claim.lease.version };
  const common = { sessionId: s.session.sessionId, projectId: f.project.id, checkoutId: "checkout" };
  let seq = 3, record = s.session; const localSeqs = new Map<string, number>();
  /** What Hub answered to one frame: the error, if any, and the sequence it acknowledged, if any. */
  const answered = async (type: "session-event" | "run-event", payload: object) => {
    s.peer.send(type, payload); s.peer.send("heartbeat", { daemonId: "daemon-1" }); await s.peer.next("heartbeat-ack");
    const take = async (frame: string) => s.peer.pendingFrames().some((pending) => pending.type === frame) ? (await s.peer.next(frame)).payload as Record<string, unknown> : undefined;
    const error = await take("error"), ack = await take(`${type}-ack`);
    return { error: error?.code as string | undefined, acknowledged: (ack?.sessionEventSeq ?? ack?.localSeq) as number | undefined };
  };
  const event = (body: object, at = seq + 1) => ({ ...common, sessionEventSeq: at, observedAt: new Date().toISOString(), ...body });
  const emit = async (body: object) => { const answer = await answered("session-event", event(body)); seq++; return answer; };
  const state = async (change: Partial<Control["SessionRecord"]> = {}) => { record = { ...record, ...change, version: record.version + 1, sessionEventCursor: seq + 1 }; return emit({ kind: "session-state", session: record }); };
  const runEvent = (run: { runId: string; turnId: string }, body: object, at = (localSeqs.get(run.runId) ?? 0) + 1) => ({ ...common, runId: run.runId, turnId: run.turnId, localSeq: at, observedAt: new Date().toISOString(), ...body });
  const emitRun = async (run: { runId: string; turnId: string }, body: object) => { const payload = runEvent(run, body), answer = await answered("run-event", payload); localSeqs.set(run.runId, payload.localSeq); return answer; };
  const read = async () => success<Control["SessionRecord"]>(await f.call(s.path, { cookie: f.cookie }));
  const run = async (runId: string) => success<{ state: string; incident?: string; cancelRequested?: boolean; lastLocalSeq: number }>(await f.call(`/hub/v2/projects/${f.project.id}/runs/${runId}`, { cookie: f.cookie }));
  const operation = async (operationId: string) => { const response = await f.call(`${s.path}/operations/${operationId}`, { cookie: f.cookie }); return { status: response.status, body: await response.json() as Record<string, unknown> }; };
  const refused = async () => (await success<{ refusedEvents: EventRefusal[] }>(await f.call(`${s.path}/refused-events`, { cookie: f.cookie }))).refusedEvents;
  const post = async <T>(path: string, body: object, method = "POST") => success<T>(await f.call(`${s.path}${path}`, { method, cookie: f.cookie, body: { expectedSessionVersion: (await read()).version, controller, ...body } }));
  const turn = async () => { const receipt = await post<Control["TurnReceipt"]>("/messages", { expectedConfigVersion: 1, text: "work", interpretation: "literal-message", busyPolicy: "reject", association: adHoc }); const command = (await s.peer.next("command")).payload as FrameOf<"command">["payload"]; return { runId: receipt.runId!, turnId: receipt.turnId!, operationId: receipt.operationId, command }; };
  /** Invokes the workspace command and has the machine answer with its card: Hub then holds a run nothing has started. */
  const waitingCommand = async (card: { expiresAt?: string } = {}) => {
    const current = await read();
    const request = { commandName: "risk", arguments: {}, catalogueDigest: (await success<Control["CommandCatalogue"]>(await f.call(`${s.path}/commands`, { cookie: f.cookie }))).catalogueDigest, expectedConfigVersion: 1, expectedSessionVersion: current.version, controller, busyPolicy: "reject", association: adHoc };
    const receipt = await success<{ operationId: string; runId: string; turnId: string }>(await f.call(`${s.path}/commands/invoke`, { method: "POST", cookie: f.cookie, body: request })); await s.peer.next("session-command");
    const confirmation: Control["CommandConfirmationRequest"] = { confirmationId: `card-${receipt.operationId.slice(0, 8)}`, sessionId: common.sessionId, operationId: receipt.operationId, operationDigest: canonicalDigest(request), policyDigest: D, expectedConfigVersion: 1, proposedConfigDigest: D, controller, actorId: s.session.controller!.actorId, expiresAt: card.expiresAt ?? soon(), summary: "Run it", costEffect: "none", privacyEffect: "none" };
    const outcome = { operationId: receipt.operationId, sessionId: common.sessionId, commandName: "risk", status: "confirmation-required", sessionVersion: current.version, result: null, confirmationId: confirmation.confirmationId, errorCode: null, confirmation, runId: receipt.runId, turnId: receipt.turnId };
    return { ...receipt, confirmation, outcome, answer: await emit({ kind: "command-outcome", outcome }) };
  };
  return { ...s, controller, common, event, answered, emit, state, runEvent, emitRun, read, run, operation, refused, post, turn, waitingCommand, pending: () => hubSessionPending(f.dataDir, s.session.sessionId), seq: () => seq };
}
const nativeIdentity = (run: { turnId: string }, sessionId: string) => ({ sessionId, turnId: run.turnId, daemonId: "daemon-1", supervisorHandleId: "owner" });

test("an event Hub cannot apply is rolled back, listed with its reason and acknowledged, and the events after it apply", async () => {
  const c = await controlled([risk]);
  const outcome = { operationId: "no-such-operation", sessionId: c.common.sessionId, commandName: "risk", status: "applied", sessionVersion: 2, result: { not: "a string" }, confirmationId: null, errorCode: null, confirmation: null, runId: null, turnId: null };
  expect(await c.emit({ kind: "command-outcome", outcome })).toEqual({ error: "invalid-arguments", acknowledged: 4 });
  expect(await c.read()).toMatchObject({ state: "recovery-required", version: 2, sessionEventCursor: 4 });
  expect(await c.refused()).toMatchObject([{ seq: 4, kind: "command-outcome", code: "invalid-arguments", message: "Command result violates selected schema" }]);
  // The event itself is kept, and the machine's next projection says what the session is now. What was lost stays listed.
  const events = await success<Control["SessionEventPage"]>(await f.call(`${c.path}/events?after=3`, { cookie: f.cookie })); expect(events.events).toMatchObject([{ sessionEventSeq: 4, kind: "command-outcome" }]);
  expect(await c.state()).toEqual({ error: undefined, acknowledged: 5 }); expect(await c.read()).toMatchObject({ state: "idle", sessionEventCursor: 5 }); expect(await c.refused()).toHaveLength(1);
});

test("an event that would roll the session back or change its authority is refused, never applied, and no longer blocks the next one", async () => {
  const c = await controlled(); await c.state({ title: "Newer" });
  expect(await c.emit({ kind: "session-state", session: { ...c.session, version: 1, title: "Older" } })).toMatchObject({ error: "stale-version", acknowledged: 5 });
  expect(await c.read()).toMatchObject({ title: "Newer", version: 3, state: "recovery-required", controller: c.session.controller });
  const lost = { messageId: "far", sessionId: c.common.sessionId, historyCursor: 7, role: "assistant", text: "after a hole", createdAt: new Date().toISOString(), runId: null, turnId: null };
  expect(await c.emit({ kind: "message", message: lost })).toMatchObject({ error: "replay-gap", acknowledged: 6 });
  expect(await c.emit({ kind: "message", message: { ...lost, messageId: "next", historyCursor: 8, text: "the next one" } })).toMatchObject({ error: undefined, acknowledged: 7 });
  expect((await success<Control["HistoryPage"]>(await f.call(`${c.path}/history`, { cookie: f.cookie }))).messages.map((message) => message.text)).toEqual(["the next one"]);
  expect((await c.refused()).map((entry) => entry.kind)).toEqual(["session-state", "message"]);
});

test("a gap, a foreign event and a replay with changed content stay refused without an acknowledgement", async () => {
  const c = await controlled(); const run = await c.turn(); await c.emitRun(run, { kind: "state", state: "received", reasonCode: "none" });
  expect(await c.answered("session-event", c.event({ kind: "session-state", session: c.session }, 9))).toEqual({ error: "replay-gap", acknowledged: undefined });
  expect(await c.answered("session-event", c.event({ kind: "session-state", session: c.session }, 3))).toEqual({ error: "payload-conflict", acknowledged: undefined });
  expect(await c.answered("run-event", c.runEvent(run, { kind: "log", stream: "assistant", text: "far" }, 5))).toEqual({ error: "replay-gap", acknowledged: undefined });
  expect(await c.answered("run-event", c.runEvent(run, { kind: "state", state: "rejected", reasonCode: "none" }, 1))).toEqual({ error: "payload-conflict", acknowledged: undefined });
  expect(await c.read()).toMatchObject({ sessionEventCursor: 3 }); expect(await c.run(run.runId)).toMatchObject({ state: "received", lastLocalSeq: 1 }); expect(await c.refused()).toEqual([]);
  // An event of a session this machine does not own ends the connection, as before.
  c.peer.send("session-event", { ...c.event({ kind: "session-state", session: c.session }), sessionId: "foreign" });
  expect((await c.peer.next("error")).payload).toMatchObject({ code: "scope-denied" }); expect(c.peer.pendingFrames().some((frame) => frame.type === "session-event-ack")).toBe(false);
});

for (const first of ["event", "receipt"] as const) test(`a refused card answer of an older host frees the session's slot and says so on the answer, ${first} first`, async () => {
  const c = await controlled([risk]); const waiting = await c.waitingCommand(); await c.state(); expect(c.pending()).toBe(false);
  await c.post("/commands/confirm", { confirmationId: waiting.confirmation.confirmationId, operationDigest: waiting.confirmation.operationDigest, policyDigest: D, decision: "allow-once" });
  const command = (await c.peer.next("session-command")).payload as FrameOf<"session-command">["payload"]; expect(c.pending()).toBe(true);
  const receipt = () => { c.peer.send("session-command-receipt", { commandId: command.commandId, hubSequence: command.hubSequence, sessionId: c.common.sessionId, observedSessionVersion: 3, status: "not-applied", receiptId: "refused-answer", errorCode: "recovery-required" }); };
  if (first === "receipt") receipt();
  expect(await c.emit({ kind: "command-outcome", outcome: { ...waiting.outcome, operationId: command.commandId, commandName: "confirmation", status: "rejected", errorCode: "policy-changed", confirmationId: null, confirmation: null, runId: null, turnId: null } })).toMatchObject({ error: undefined, acknowledged: c.seq() });
  if (first === "event") receipt();
  expect(await c.state()).toMatchObject({ error: undefined }); expect(c.pending()).toBe(false); expect(await c.refused()).toEqual([]);
  // The answer has an operation of its own; the card's operation waits on, exactly as the host left it.
  const store = openHubStore(f.dataDir), answer = store.remote.get<StoredCommand>("remote_command", command.commandId)!.operationId; store.close();
  expect(await c.operation(answer)).toMatchObject({ status: 409, body: { error: { code: "policy-changed" } } });
  expect(await c.operation(waiting.operationId)).toMatchObject({ status: 200, body: { status: "confirmation-required" } });
});

test("a card that arrives after its deadline is kept and cannot be answered; one with an impossible deadline is refused with its reason", async () => {
  const c = await controlled([risk]); const late = await c.waitingCommand({ expiresAt: soon(-1000) });
  expect(late.answer).toMatchObject({ error: undefined, acknowledged: 4 }); await c.state();
  const answered = await f.call(`${c.path}/commands/confirm`, { method: "POST", cookie: f.cookie, body: { expectedSessionVersion: 3, controller: c.controller, confirmationId: late.confirmation.confirmationId, operationDigest: late.confirmation.operationDigest, policyDigest: D, decision: "allow-once" } });
  expect({ status: answered.status, body: await answered.json() }).toMatchObject({ status: 409, body: { error: { code: "approval-expired" } } });
  expect(await c.emit({ kind: "command-outcome", outcome: { ...late.outcome, confirmationId: "far", confirmation: { ...late.confirmation, confirmationId: "far", expiresAt: soon(900_000) } } })).toMatchObject({ error: "stale-reference", acknowledged: 6 });
  expect(await c.refused()).toMatchObject([{ kind: "command-outcome", message: "Command confirmation does not bind original invocation" }]);
});

test("a session that closes while a command waits for its answer ends that command's run", async () => {
  const c = await controlled([risk]); const waiting = await c.waitingCommand(); await c.state();
  expect(await c.state({ state: "closed" })).toMatchObject({ error: undefined, acknowledged: c.seq() });
  expect(await c.read()).toMatchObject({ state: "closed" }); expect(await c.run(waiting.runId)).toMatchObject({ state: "rejected" });
  expect(await c.operation(waiting.operationId)).toMatchObject({ status: 200, body: { status: "rejected", confirmation: null } });
});

test("a close with a run Hub cannot account for needs recovery, and applies once that run has ended", async () => {
  const c = await controlled(); const run = await c.turn(); await c.emitRun(run, { kind: "state", state: "received", reasonCode: "none" });
  expect(await c.state({ state: "closed" })).toMatchObject({ error: "recovery-required", acknowledged: 4 });
  expect(await c.read()).toMatchObject({ state: "recovery-required", sessionEventCursor: 4 }); expect(await c.refused()).toMatchObject([{ kind: "session-state", message: "Unknown or active work prevents a closed projection" }]);
  expect(await c.emitRun(run, { kind: "state", state: "rejected", reasonCode: "none" })).toMatchObject({ error: undefined, acknowledged: 2 });
  expect(await c.read()).toMatchObject({ state: "closed", sessionEventCursor: 4 });
});

test("a queue item Hub can no longer follow is suspended, so nothing runs it without a person", async () => {
  const c = await controlled(); const busy = await c.turn(); await c.state({ state: "busy", activeRunId: busy.runId, activeTurnId: busy.turnId, nextTurnOrdinal: 2 });
  const queued = await c.post<Control["TurnReceipt"]>("/messages", { expectedConfigVersion: 1, text: "later", interpretation: "literal-message", busyPolicy: "enqueue", association: adHoc }); await c.peer.next("session-command");
  const item: Control["QueueItem"] = { queueItemId: "q", version: 2, kind: "message", operationId: queued.operationId, state: "queued", position: 0, text: "later", commandName: null, expectedConfigVersion: 1, replacesOperationId: null };
  await c.emit({ kind: "queue-changed", queueVersion: 1, item });
  expect(await c.emit({ kind: "queue-changed", queueVersion: 2, item: { ...item, version: 1, state: "removed" } })).toMatchObject({ error: "stale-version" });
  expect((await success<Control["QueuePage"]>(await f.call(`${c.path}/queue`, { cookie: f.cookie }))).items).toMatchObject([{ queueItemId: "q", state: "suspended" }]);
});

test("a cancel before the run started is noted, whether the run then starts or not", async () => {
  const c = await controlled(); const run = await c.turn(), identity = { nativeIdentity: nativeIdentity(run, c.common.sessionId) }, state = (value: string, extra: object = {}) => c.emitRun(run, { kind: "state", state: value, reasonCode: "none", ...extra });
  expect(await state("cancelling")).toMatchObject({ error: undefined, acknowledged: 1 }); expect(await c.run(run.runId)).toMatchObject({ state: "dispatching", cancelRequested: true });
  for (const step of ["received", "starting"]) expect(await state(step)).toMatchObject({ error: undefined });
  expect(await state("running", identity)).toMatchObject({ error: undefined }); expect(await state("cancelled", identity)).toMatchObject({ error: undefined, acknowledged: 5 });
  expect(await c.run(run.runId)).toMatchObject({ state: "cancelled" }); expect(await c.refused()).toEqual([]);
});

test("a start whose delivery time ran out goes on when the machine reports it after all", async () => {
  const c = await controlled(); const run = await c.turn();
  const store = openHubStore(f.dataDir); store.writeTransaction((_state, repo) => expirePendingCommands(repo, Date.parse(run.command.expiresAt) + 1)); store.close();
  expect(await c.run(run.runId)).toMatchObject({ state: "unknown" }); expect(await c.operation(run.operationId)).toMatchObject({ status: 409 });
  expect(await c.emitRun(run, { kind: "state", state: "received", reasonCode: "none" })).toMatchObject({ error: undefined, acknowledged: 1 });
  expect(await c.run(run.runId)).toMatchObject({ state: "received" }); expect(await c.operation(run.operationId)).toMatchObject({ status: 200 });
});

test("a run step Hub cannot follow leaves the run unknown with its reason, and a contradicted end keeps the first end", async () => {
  const c = await controlled(); const run = await c.turn();
  expect(await c.emitRun(run, { kind: "state", state: "paused", reasonCode: "none" })).toMatchObject({ error: "stale-reference", acknowledged: 1 });
  expect(await c.run(run.runId)).toMatchObject({ state: "unknown", incident: "refused-run-event", lastLocalSeq: 1 });
  expect(await c.refused()).toMatchObject([{ runId: run.runId, seq: 1, kind: "state", code: "stale-reference" }]);
  expect(await c.emitRun(run, { kind: "approval-outcome", approvalId: "nobody-asked", decision: "deny", application: "not-applied" })).toMatchObject({ error: "stale-reference", acknowledged: 2 });
});

test("a question with a deadline too far ahead is kept as expired, and its outcome still applies", async () => {
  const c = await controlled(); const run = await c.turn(), identity = { nativeIdentity: nativeIdentity(run, c.common.sessionId) };
  for (const step of ["received", "starting"]) await c.emitRun(run, { kind: "state", state: step, reasonCode: "none" }); await c.emitRun(run, { kind: "state", state: "running", reasonCode: "none", ...identity });
  const question: Partial<RunEvent> & Record<string, unknown> = { kind: "approval-request", approvalId: "far", actionFingerprint: D, policyDigest: D, expiresAt: soon(3_600_000), summary: "Write a file", localRequired: false };
  expect(await c.emitRun(run, question)).toMatchObject({ error: undefined, acknowledged: 4 });
  expect(await c.run(run.runId)).toMatchObject({ approvals: [{ approvalId: "far", status: "expired" }] });
  expect(await c.emitRun(run, { kind: "approval-outcome", approvalId: "far", decision: "deny", application: "not-applied" })).toMatchObject({ error: undefined, acknowledged: 5 });
});

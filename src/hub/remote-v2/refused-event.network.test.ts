import { afterEach, expect, test } from "bun:test";
import { canonicalDigest, type Control, type FrameOf } from "../../remote-control/protocol";
import { openHubStore } from "../store";
import { expirePendingCommands } from "./delivery";
import type { RunRow, SessionRow, StoredCommand } from "./model";
import type { EventRefusal } from "./refused-events";
import { admittedSession, appliedController, D, fixture, hubSessionPending, subscribeBrowser, success, type Fixture } from "./fixture.test-support";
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
  expect(await c.refused()).toMatchObject([{ runId: late.runId, kind: "command-outcome", message: "Command confirmation does not bind original invocation" }]);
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

test("a run step Hub cannot follow leaves the run unknown with its reason", async () => {
  const c = await controlled(); const run = await c.turn();
  expect(await c.emitRun(run, { kind: "state", state: "paused", reasonCode: "none" })).toMatchObject({ error: "stale-reference", acknowledged: 1 });
  expect(await c.run(run.runId)).toMatchObject({ state: "unknown", incident: "refused-run-state", lastLocalSeq: 1 });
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

/** Brings a run to `running` and returns how its machine reports the states after that. */
async function running(c: Awaited<ReturnType<typeof controlled>>) {
  const run = await c.turn(), identity = nativeIdentity(run, c.common.sessionId);
  const state = (value: string, native: object = identity) => c.emitRun(run, { kind: "state", state: value, reasonCode: "none", nativeIdentity: native });
  for (const step of ["received", "starting"]) await c.emitRun(run, { kind: "state", state: step, reasonCode: "none" });
  expect(await state("running")).toMatchObject({ error: undefined }); return { ...run, identity, state };
}

test("a cancel that did not stop the run lets it go on to its question and its end", async () => {
  const c = await controlled(); const run = await running(c);
  for (const step of ["cancelling", "waiting-approval", "running", "succeeded"]) expect(await run.state(step)).toMatchObject({ error: undefined });
  expect(await c.run(run.runId)).toMatchObject({ state: "succeeded" }); expect(await c.refused()).toEqual([]);
});

test("a machine that does not say `running` again after an answered question may still report success", async () => {
  const c = await controlled(); const run = await running(c);
  for (const step of ["cancelling", "waiting-approval", "succeeded"]) expect(await run.state(step)).toMatchObject({ error: undefined });
  expect(await c.run(run.runId)).toMatchObject({ state: "succeeded" });
});

test("a run settled by its own state keeps the mark of another report that is still missing", async () => {
  const c = await controlled(); const run = await running(c); const outcome = { kind: "approval-outcome", approvalId: "nobody-asked", decision: "deny", application: "not-applied" };
  await c.emitRun(run, outcome); await run.state("received"); expect(await c.run(run.runId)).toMatchObject({ state: "unknown", incident: "refused-run-event" });
  expect(await run.state("running")).toMatchObject({ error: undefined }); expect(await c.run(run.runId)).toMatchObject({ state: "running", incident: "refused-run-event" });
  await run.state("received"); await c.emitRun(run, outcome); expect(await run.state("succeeded")).toMatchObject({ error: undefined }); expect(await c.run(run.runId)).toMatchObject({ state: "succeeded", incident: "refused-run-event" });
});

test("a run Hub could not follow is settled by its own later end, not by another native run's, and an end is never taken back", async () => {
  const c = await controlled(); const run = await running(c);
  expect(await run.state("received")).toMatchObject({ error: "stale-reference" }); expect(await c.run(run.runId)).toMatchObject({ state: "unknown", incident: "refused-run-state" });
  expect(await run.state("succeeded", { ...run.identity, supervisorHandleId: "other" })).toMatchObject({ error: "stale-reference" }); expect(await c.run(run.runId)).toMatchObject({ state: "unknown" });
  expect(await run.state("succeeded")).toMatchObject({ error: undefined }); const settled = await c.run(run.runId); expect(settled.state).toBe("succeeded"); expect(settled.incident).toBeUndefined();
  // The same end from another native run is refused, and the end Hub has stands.
  expect(await run.state("succeeded", { ...run.identity, supervisorHandleId: "other" })).toMatchObject({ error: "stale-reference", acknowledged: 7 }); expect(await c.run(run.runId)).toMatchObject({ state: "succeeded" });
});

test("a session that needs recovery can still be closed by its controller", async () => {
  const c = await controlled(); await c.emit({ kind: "session-state", session: { ...c.session, version: 1 } }); expect(await c.read()).toMatchObject({ state: "recovery-required" });
  expect(await c.post<object>("/close", { mode: "when-idle" })).toMatchObject({ kind: "close-session" }); expect((await c.peer.next("session-command")).payload).toMatchObject({ kind: "close-session" });
});

test("equal refusals one after another are one entry, so they do not push the others off the list", async () => {
  const c = await controlled(); await c.emit({ kind: "message", message: { messageId: "far", sessionId: c.common.sessionId, historyCursor: 7, role: "assistant", text: "after a hole", createdAt: new Date().toISOString(), runId: null, turnId: null } }); await c.state();
  const run = await c.turn(); for (let n = 0; n < 25; n++) await c.emitRun(run, { kind: "approval-outcome", approvalId: "nobody-asked", decision: "deny", application: "not-applied" });
  expect((await c.refused()).map(({ kind, seq }) => `${kind} ${seq}`)).toEqual(["message 4", "approval-outcome 25"]);
});

test("a late refused answer does not take back what the operation already says", async () => {
  const c = await controlled([risk]); const waiting = await c.waitingCommand();
  const ended = { ...waiting.outcome, status: "rejected", errorCode: "forbidden", confirmationId: null, confirmation: null };
  expect(await c.emit({ kind: "command-outcome", outcome: ended })).toMatchObject({ error: undefined });
  expect(await c.emit({ kind: "command-outcome", outcome: { ...ended, commandName: "confirmation", errorCode: "policy-changed", runId: null, turnId: null } })).toMatchObject({ error: undefined });
  expect(await c.operation(waiting.operationId)).toMatchObject({ status: 200, body: { commandName: "risk", status: "rejected" } });
});

/** The delivery time of the turn's start runs out before the machine answers it. */
function expireDelivery(command: { expiresAt: string }) { const store = openHubStore(f.dataDir); try { store.writeTransaction((_state, repo) => expirePendingCommands(repo, Date.parse(command.expiresAt) + 1)); } finally { store.close(); } }

test("a start the machine refused too late never ran, so it does not hold the session's close back", async () => {
  const c = await controlled(); const run = await c.turn(); expireDelivery(run.command); expect(await c.run(run.runId)).toMatchObject({ state: "unknown" });
  c.peer.send("command-receipt", { commandId: run.command.commandId, hubSequence: run.command.hubSequence, sessionId: c.common.sessionId, runId: run.runId, observedRunVersion: 1, status: "rejected", errorCode: "command-expired" });
  expect(await c.state({ state: "closed" })).toMatchObject({ error: undefined }); expect(await c.read()).toMatchObject({ state: "closed" }); expect(await c.run(run.runId)).toMatchObject({ state: "rejected" });
});

test("a start nobody answered still holds the close back, since it may have run", async () => {
  const c = await controlled(); const run = await c.turn(); expireDelivery(run.command);
  expect(await c.state({ state: "closed" })).toMatchObject({ error: "recovery-required" }); expect(await c.read()).toMatchObject({ state: "recovery-required" }); expect(await c.run(run.runId)).toMatchObject({ state: "unknown" });
});

test("a close waits for the unresolved run only, not for a command that waits on a card beside it", async () => {
  const c = await controlled([risk]); const waiting = await c.waitingCommand(); await c.state(); const run = await c.turn(); await c.emitRun(run, { kind: "state", state: "received", reasonCode: "none" });
  const browser = await subscribeBrowser(f);
  try {
    expect(await c.state({ state: "closed" })).toMatchObject({ error: "recovery-required" });
    // The refusal leaves nothing half-written: the command still waits.
    expect(await c.run(waiting.runId)).toMatchObject({ state: "dispatching" }); expect(await c.operation(waiting.operationId)).toMatchObject({ body: { status: "confirmation-required" } });
    const before = browser.frames.length; await c.emitRun(run, { kind: "state", state: "rejected", reasonCode: "none" });
    expect(await c.read()).toMatchObject({ state: "closed" }); expect(await c.run(waiting.runId)).toMatchObject({ state: "rejected" });
    expect(browser.frames.slice(before)).toContainEqual(expect.objectContaining({ resource: "session", resourceId: c.common.sessionId }));
  } finally { browser.socket.close(); }
});

test("the release a machine reported right after a waiting close applies with it", async () => {
  const c = await controlled(); const run = await c.turn(); await c.emitRun(run, { kind: "state", state: "received", reasonCode: "none" });
  c.peer.send("command-receipt", { commandId: run.command.commandId, hubSequence: run.command.hubSequence, sessionId: c.common.sessionId, runId: run.runId, observedRunVersion: 1, status: "admitted", errorCode: "none" });
  await c.state({ state: "busy", activeRunId: run.runId, activeTurnId: run.turnId, nextTurnOrdinal: 2 });
  // The lease has run out by now, which is what lets the machine's owner release it.
  const lease = { ...(await c.read()).controller!, expiresAt: soon(-1) }; const store = openHubStore(f.dataDir);
  store.writeTransaction((_state, repo) => { const row = repo.get<SessionRow>("remote_session", c.common.sessionId)!; row.record.controller = lease; repo.put("remote_session", c.common.sessionId, row); }); store.close();
  expect(await c.state({ state: "closed", activeRunId: null, activeTurnId: null, controller: lease })).toMatchObject({ error: "recovery-required" });
  const receipt = { receiptId: "released", sessionVersion: (await c.read()).version + 2, lease: { ...lease, state: "released", version: lease.version + 1 } };
  expect(await c.emit({ kind: "controller-changed", receipt })).toMatchObject({ error: "recovery-required", acknowledged: 6 });
  expect(await c.emitRun(run, { kind: "state", state: "rejected", reasonCode: "none" })).toMatchObject({ error: undefined });
  expect(await c.read()).toMatchObject({ state: "closed", version: receipt.sessionVersion, sessionEventCursor: 6, controller: { state: "released", version: receipt.lease.version } });
  expect(await c.operation(lease.controllerLeaseId)).toMatchObject({ status: 200, body: receipt });
});

test("a close also settles when the start it waited for expires undelivered", async () => {
  const c = await controlled(); const run = await c.turn(); expect(await c.state({ state: "closed" })).toMatchObject({ error: "recovery-required" });
  const store = openHubStore(f.dataDir); store.writeTransaction((_state, repo) => { const command = repo.get<StoredCommand>("remote_command", run.command.commandId)!; delete command.deliveredAt; command.envelope.expiresAt = soon(-1); repo.put("remote_command", run.command.commandId, command); }); store.close();
  c.peer.send("heartbeat", { daemonId: "daemon-1" }); await c.peer.next("heartbeat-ack");
  expect(await c.run(run.runId)).toMatchObject({ state: "rejected" }); expect(await c.read()).toMatchObject({ state: "closed" });
});

test("a lease renewal the machine refuses while Hub's session lags behind it frees the slot", async () => {
  const c = await controlled(); const held = (await c.read()).controller!;
  expect(await c.state({ controller: { ...held, actorId: "someone-else" } })).toMatchObject({ error: "stale-reference" }); expect(await c.read()).toMatchObject({ state: "recovery-required", version: 2 });
  await success(await f.call(`${c.path}/controller/renew`, { method: "POST", cookie: f.cookie, body: { expectedSessionVersion: 2, expectedControllerVersion: held.version, controllerLeaseId: held.controllerLeaseId, requestedLeaseSeconds: 60, mode: "renew" } }));
  const command = (await c.peer.next("session-command")).payload as FrameOf<"session-command">["payload"]; expect(c.pending()).toBe(true);
  const receipt = async (observedSessionVersion: number) => { c.peer.send("session-command-receipt", { commandId: command.commandId, hubSequence: command.hubSequence, sessionId: c.common.sessionId, observedSessionVersion, status: "rejected", receiptId: "stale-renewal", errorCode: "stale-version" }); c.peer.send("heartbeat", { daemonId: "daemon-1" }); await c.peer.next("heartbeat-ack"); };
  // An older version than Hub's proves nothing about the session as it is now.
  await receipt(1); expect((await c.peer.next("error")).payload).toMatchObject({ code: "stale-reference" }); expect(c.pending()).toBe(true); await receipt(3); expect(c.pending()).toBe(false);
  expect(await c.state({ controller: held })).toMatchObject({ error: undefined }); expect(await c.read()).toMatchObject({ state: "idle", version: 4 });
});

test("a close does not end a command the machine has admitted, whatever its card said", async () => {
  const c = await controlled([risk]); const waiting = await c.waitingCommand(); await c.state();
  const store = openHubStore(f.dataDir), { snapshot } = store.remote.get<RunRow>("remote_run", waiting.runId)!; store.close();
  expect(await c.emit({ kind: "turn-admitted", runId: waiting.runId, turnId: waiting.turnId, turnOrdinal: 1, snapshot, association: adHoc })).toMatchObject({ error: undefined });
  expect(await c.state({ state: "closed" })).toMatchObject({ error: "recovery-required" }); expect(await c.read()).toMatchObject({ state: "recovery-required" });
  expect((await c.run(waiting.runId)).state).not.toBe("rejected");
});

test("a close waits for a person's decision on the run and applies with it, and nothing reopens it", async () => {
  const c = await controlled(); const run = await running(c); await c.emitRun(run, { kind: "state", state: "unknown", reasonCode: "none", nativeIdentity: run.identity });
  expect(await c.state({ state: "closed" })).toMatchObject({ error: "recovery-required" });
  const { version } = await c.run(run.runId) as unknown as { version: number }, machine = `/hub/v2/machines/${c.machine.machineId}`;
  const report = { ...c.common, runId: run.runId, turnId: run.turnId, ledgerId: "ledger-1", daemonId: "daemon-1", commandDigest: run.command.commandDigest, expectedRunVersion: version, observation: "confirmed-stopped", observedAt: new Date().toISOString() };
  const receipt = await success<Control["ReconciliationReceipt"]>(await f.call(`${machine}/reconciliations`, { method: "POST", token: c.machine.secret, origin: null, body: report }));
  await success(await f.call(`${machine}/resolve-run`, { method: "POST", cookie: f.cookie, body: { runId: run.runId, expectedRunVersion: version, localReconciliationId: receipt.reconciliationId, decision: "lost", reason: "absent" } }));
  expect(await c.run(run.runId)).toMatchObject({ state: "lost" }); expect(await c.read()).toMatchObject({ state: "closed" });
  expect(await c.emit({ kind: "message", message: { messageId: "far", sessionId: c.common.sessionId, historyCursor: 7, role: "assistant", text: "after a hole", createdAt: new Date().toISOString(), runId: null, turnId: null } })).toMatchObject({ error: "replay-gap", acknowledged: 5 });
  expect(await c.read()).toMatchObject({ state: "closed" });
});

test("a question Hub cannot use is kept without the secret in its text", async () => {
  const c = await controlled([risk]); const other = await c.waitingCommand(); await c.state(); const run = await c.turn();
  const question = { kind: "approval-request", approvalId: "taken", actionFingerprint: D, policyDigest: D, expiresAt: soon(), summary: "curl -H 'Authorization: Bearer fixture-token'", localRequired: false };
  // The question's name already belongs to another run, so the store itself refuses it.
  expect(await c.emitRun(other, question)).toMatchObject({ error: undefined }); expect(await c.emitRun(run, question)).toMatchObject({ error: "stale-reference", acknowledged: 1 });
  const { events } = await success<{ events: Array<{ summary?: string }> }>(await f.call(`/hub/v2/projects/${f.project.id}/runs/${run.runId}/events?after=0`, { cookie: f.cookie }));
  expect(events).toMatchObject([{ summary: "curl -H 'Authorization: Bearer [REDACTED]'" }]);
});

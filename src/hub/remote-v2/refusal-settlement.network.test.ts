// Review r7. What the Hub does with the session's one pending slot, and with a queue item's claim, when the machine refuses. A refusal that
// provably changed nothing frees both; one whose effect is unknown keeps the fence. A raw machine peer stands in for the bridge here, so a
// test can send exactly the receipt, order and timing it needs; bridge.refusal-cause.network.test.ts runs the same rule through the real host.
import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fixture, admittedSession, appliedController, hubSessionPending, success, type Fixture } from "./fixture.test-support";
import { openHubStore } from "../store";
import { expirePendingCommands } from "./delivery";
import { trustBaseline } from "./guards";
import type { Control, FrameOf } from "../../remote-control/protocol";
import type { QueueRow, SessionRow, StoredCommand } from "./model";

let f: Fixture;
afterEach(async () => { if (f) await f.close(); });
type SessionCommand = FrameOf<"session-command">["payload"];
const association = (profileConsentVersion: number): Control["FlowAssociation"] => ({ mode: "ad-hoc", profileConsentVersion });

/** An idle-to-be session: one running turn, and behind it one queued item of `kind`, as the machine projects it. */
async function queuedBehindTurn(kind: "message" | "config") {
  f = await fixture(); const s = await admittedSession(f), c = await appliedController(f, s);
  const controller = { controllerLeaseId: c.lease.controllerLeaseId, expectedControllerVersion: c.lease.version };
  let seq = 3;
  const emit = async (event: object) => { seq++; s.peer.send("session-event", { sessionId: s.session.sessionId, projectId: f.project.id, checkoutId: "checkout", sessionEventSeq: seq, observedAt: new Date().toISOString(), ...event });
    try { await s.peer.next("session-event-ack"); } catch (cause) { throw new Error(`Native projection ${seq} was not acknowledged`, { cause }); } };
  const post = (path: string, method: string, body: unknown) => f.call(`${s.path}${path}`, { method, cookie: f.cookie, body });
  const command = async () => (await s.peer.next("session-command")).payload as SessionCommand;
  const run = await success<Control["TurnReceipt"]>(await post("/messages", "POST", { expectedSessionVersion: 2, expectedConfigVersion: 1, controller, text: "running turn", interpretation: "literal-message", busyPolicy: "reject", association: association(1) }));
  await s.peer.next("command");
  let record: Control["SessionRecord"] = { ...s.session, state: "busy", version: 3, activeRunId: run.runId, activeTurnId: run.turnId, nextTurnOrdinal: 2 };
  const state = async (change: Partial<Control["SessionRecord"]>) => { record = { ...record, ...change, sessionEventCursor: seq + 1 }; await emit({ kind: "session-state", session: record }); };
  await state({});
  const operationId = kind === "config"
    ? (await success<Control["ConfigReceipt"]>(await post("/config", "PUT", { expectedSessionVersion: 3, controller, expectedConfigVersion: 1, baselineCandidateId: "local", reasoningEffort: "none", routing: record.config.routing, busyPolicy: "queue-at-idle" }))).operationId
    : (await success<Control["TurnReceipt"]>(await post("/messages", "POST", { expectedSessionVersion: 3, expectedConfigVersion: 1, controller, text: "queued text", interpretation: "literal-message", busyPolicy: "enqueue", association: association(1) }))).operationId;
  await command();
  let item: Control["QueueItem"] = { queueItemId: "native-item", version: 1, kind, operationId, state: "queued", position: 0, text: kind === "message" ? "queued text" : null, commandName: null, expectedConfigVersion: 1, replacesOperationId: null };
  const queue = async (change: Partial<Control["QueueItem"]> = {}) => { item = { ...item, ...change }; record = { ...record, queueVersion: record.queueVersion + 1 }; await emit({ kind: "queue-changed", queueVersion: record.queueVersion, item }); };
  await queue(); await state({ version: 4 });
  const pins = () => ({ expectedSessionVersion: record.version, controller, expectedQueueVersion: record.queueVersion, expectedItemVersion: item.version, queueItemId: item.queueItemId });
  const receipt = (to: SessionCommand, status: string, errorCode: string | null, observedSessionVersion = record.version, receiptId: string = randomUUID()) =>
    s.peer.send("session-command-receipt", { commandId: to.commandId, hubSequence: to.hubSequence, sessionId: s.session.sessionId, observedSessionVersion, status, receiptId, errorCode });
  /** The Hub's own stored rows; `write` changes them in one transaction of its store. */
  const row = <T>(table: string, id: string): T => { const db = new Database(join(f.dataDir, "hub.sqlite"), { readonly: true }); try { return JSON.parse(db.query<{ body: string }, [string]>(`SELECT body FROM ${table} WHERE id=?`).get(id)!.body) as T; } finally { db.close(); } };
  const write = (change: Parameters<ReturnType<typeof openHubStore>["writeTransaction"]>[0]) => { const store = openHubStore(f.dataDir); try { store.writeTransaction(change); } finally { store.close(); } };
  return { s, controller, run, operationId, emit, state, queue, command, post, pins, receipt, row, write,
    stored: () => row<QueueRow>("remote_queue", item.queueItemId),
    pending: () => hubSessionPending(f.dataDir, s.session.sessionId),
    idle: () => state({ state: "idle", version: record.version + 1, activeRunId: null, activeTurnId: null }),
    /** Waits until Hub has read a frame it does not acknowledge. */
    async until(what: string, ready: () => boolean | Promise<boolean>) { for (const end = Date.now() + 5000; !(await ready());) { if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`); await Bun.sleep(5); } },
    async refusal(response: Response) { return { status: response.status, code: ((await response.json()) as { error?: { code: string } }).error?.code }; },
    operation: (id: string) => f.call(`${s.path}/operations/${id}`, { cookie: f.cookie }),
    get item() { return item; }, get record() { return record; } };
}
/** Leaves only the removal the caller is about to answer in flight. */
async function removing(q: Awaited<ReturnType<typeof queuedBehindTurn>>) {
  const operation = await success<Control["SessionOperationReceipt"]>(await q.post(`/queue/${q.item.queueItemId}`, "DELETE", q.pins()));
  const sent = await q.command(); expect(sent.kind).toBe("remove-queue"); expect(q.pending()).toBe(true);
  return { operation, sent };
}

test("review r7: an older machine's refused removal frees the slot only on the machine's own recorded refusal; without it the effect stays unknown and the fence stays", async () => {
  const q = await queuedBehindTurn("message"); const { operation, sent } = await removing(q);
  q.receipt(sent, "not-applied", "recovery-required");
  await q.until("the receipt", () => q.row<StoredCommand>("remote_command", sent.commandId).receipt !== undefined);
  // A crashed machine answers the same way: nothing says the removal was refused.
  expect(q.pending()).toBe(true); expect(await q.refusal(await q.post(`/queue/${q.item.queueItemId}`, "DELETE", q.pins()))).toEqual({ status: 409, code: "session-busy" });
  // The machine's record of the refusal arrives after its receipt: the slot is free and the operator reads the cause.
  await q.emit({ kind: "operation-receipt", receipt: { ...operation, status: "rejected", reason: "stale-version", observedSessionVersion: q.record.version, session: q.record } });
  expect(q.pending()).toBe(false); expect(await q.refusal(await q.operation(operation.operationId))).toEqual({ status: 409, code: "stale-version" });
  expect((await removing(q)).sent.commandId).not.toBe(sent.commandId);
});

test("review r7: a settled answer observed at an earlier session version frees the slot; a refusal ahead of the projection is refused, and is accepted once its events arrived", async () => {
  const q = await queuedBehindTurn("message"); const first = await removing(q);
  await q.state({ version: q.record.version + 1 }); expect(q.pending()).toBe(true);
  q.receipt(first.sent, "not-applied", "stale-version", q.record.version - 1);
  await q.until("the freed slot", () => q.pending() === false);
  const second = await removing(q); q.receipt(second.sent, "not-applied", "stale-version", q.record.version + 1);
  expect((await q.s.peer.next("error")).payload).toMatchObject({ code: "stale-reference" }); expect(q.pending()).toBe(true);
  await q.state({ version: q.record.version + 1 }); q.receipt(second.sent, "not-applied", "stale-version");
  await q.until("the freed slot", () => q.pending() === false);
  // The same holds for an applied receipt. The machine names the version it read after the change, and Hub takes its events in order: a session
  // at or past that version has the change. One ahead of the projection keeps the slot until its events arrived.
  const third = await removing(q); q.receipt(third.sent, "applied", null, q.record.version + 1, "native-removal"); await q.until("the receipt", () => q.row<StoredCommand>("remote_command", third.sent.commandId).receipt !== undefined);
  expect(q.pending()).toBe(true); await q.state({ version: q.record.version + 1 }); await q.until("the freed slot", () => q.pending() === false);
  const fourth = await removing(q); await q.state({ version: q.record.version + 1 }); expect(q.pending()).toBe(true);
  q.receipt(fourth.sent, "applied", null, q.record.version - 1, "late-removal"); await q.until("the freed slot", () => q.pending() === false);
});

test("review r7: a refusal that arrives after the delivered command expired ends the doubt: the slot is free, the operation names the cause and the session takes work", async () => {
  const q = await queuedBehindTurn("message"); const { operation, sent } = await removing(q);
  q.write((_state, repo) => { expirePendingCommands(repo, Date.parse(sent.expiresAt) + 1); });
  expect(q.pending()).toBe(true); expect(await q.refusal(await q.operation(operation.operationId))).toEqual({ status: 409, code: "recovery-required" });
  q.receipt(sent, "not-applied", "session-busy"); await q.until("the freed slot", () => q.pending() === false);
  expect(await q.refusal(await q.operation(operation.operationId))).toEqual({ status: 409, code: "session-busy" });
  expect(q.row<SessionRow>("remote_session", q.s.session.sessionId).baselineVerified).toBe(true);
});

test("review r7: a queued change refused by a refusal that clears by itself is delivered again after a pause that doubles; the operation still reads queued", async () => {
  const q = await queuedBehindTurn("config"); await q.idle(); let sent = await q.command(); expect(sent.kind).toBe("change-config");
  for (const pause of [5_000, 10_000, 20_000]) {
    const before = Date.now(); q.receipt(sent, "not-applied", "session-busy"); await q.until("the released claim", () => q.stored().admissionCommandId === undefined);
    expect(q.stored().retryAfter! - before).toBeGreaterThanOrEqual(pause); expect(q.stored().retryAfter! - Date.now()).toBeLessThanOrEqual(pause); expect(q.pending()).toBe(false);
    expect(await success<Control["ConfigReceipt"]>(await q.operation(q.operationId))).toMatchObject({ status: "queued" });
    // Something new in the session does not shorten the pause; its end does deliver, as a new command.
    await q.state({}); expect(q.pending()).toBe(false);
    q.write((_state, repo) => { const held = q.stored(); repo.put("remote_queue", held.item.queueItemId, { ...held, retryAfter: Date.now() - 1 }, { sessionId: held.sessionId, projectId: held.projectId, machineId: held.machineId, seq: held.item.position }); });
    await q.state({}); const next = await q.command(); expect(next.kind).toBe("change-config"); expect(next.commandId).not.toBe(sent.commandId); sent = next;
  }
});

test("review r7: an admission that expired before it was sent leaves its change queued and free for the next delivery", async () => {
  const q = await queuedBehindTurn("config"); await q.idle(); const sent = await q.command();
  // As after an offline machine: the command was reserved and never delivered.
  q.write((_state, repo) => { const command = repo.get<StoredCommand>("remote_command", sent.commandId)!; delete command.deliveredAt; command.status = "pending"; repo.put("remote_command", sent.commandId, command); expirePendingCommands(repo, Date.parse(sent.expiresAt) + 1); });
  expect(q.pending()).toBe(false); expect(q.stored().admissionCommandId).toBeUndefined(); expect(q.stored().item.state).toBe("queued");
  expect(await success<Control["ConfigReceipt"]>(await q.operation(q.operationId))).toMatchObject({ status: "queued" });
});

test("review r7: a claim whose admission has ended does not hold its item; one still in flight does (mutant M7-HUB-6)", async () => {
  const q = await queuedBehindTurn("config"); await q.idle(); const admission = await q.command(); expect(admission.kind).toBe("change-config");
  expect(q.stored().admissionCommandId).toBe(admission.commandId);
  // The slot alone would refuse the removal while the admission is in flight; without it (a lost run's resolution clears it) the claim does.
  const slot = (free: boolean) => q.write((_state, repo) => { const row = repo.get<SessionRow>("remote_session", q.s.session.sessionId)!; if (free) delete row.pending; repo.put("remote_session", row.record.sessionId, row, { projectId: row.record.projectId, machineId: row.record.machineId }); });
  slot(true); expect(q.pending()).toBe(false);
  expect(await q.refusal(await q.post(`/queue/${q.item.queueItemId}`, "DELETE", q.pins()))).toEqual({ status: 409, code: "stale-version" });
  // An earlier release left the claim of an ended admission at the head for good: now the operator removes the item.
  q.write((_state, repo) => { const command = repo.get<StoredCommand>("remote_command", admission.commandId)!; command.status = "not-applied"; repo.put("remote_command", admission.commandId, command); });
  expect((await removing(q)).sent.kind).toBe("remove-queue");
});

test("review r7: a suspended change is removed but not edited, and an ended item is neither (mutants M7-HUB-4 and M7-HUB-5)", async () => {
  const q = await queuedBehindTurn("config"); await q.queue({ state: "suspended", version: 2 }); await q.state({ version: q.record.version + 1 });
  expect(await q.refusal(await q.post(`/queue/${q.item.queueItemId}`, "PATCH", { ...q.pins(), text: "edited" }))).toEqual({ status: 409, code: "stale-version" });
  const { operation, sent } = await removing(q); await q.queue({ state: "removed", version: 3 });
  await q.emit({ kind: "operation-receipt", receipt: { ...operation, status: "applied", observedSessionVersion: q.record.version + 1, session: { ...q.record, version: q.record.version + 1 } } }); await q.state({ version: q.record.version + 1 });
  q.receipt(sent, "applied", null, q.record.version, operation.receiptId); await q.until("the freed slot", () => q.pending() === false);
  expect(await q.refusal(await q.post(`/queue/${q.item.queueItemId}`, "DELETE", q.pins()))).toEqual({ status: 409, code: "stale-version" });
});

test("review r7: a reauthorized message goes on with the association its reauthorization named (mutant M6-HUB-8)", async () => {
  const q = await queuedBehindTurn("message"); await q.queue({ state: "suspended", version: 2 }); await q.idle();
  const original = q.item, authorization = { ...q.pins(), originalOperationId: q.operationId, expectedConfigVersion: 1, association: association(2) };
  const replacement = await success<Control["SessionOperationReceipt"]>(await q.post(`/queue/${original.queueItemId}/reauthorize`, "POST", authorization)); const sent = await q.command();
  await q.queue({ state: "removed", version: 3 }); await q.queue({ ...original, queueItemId: "native-replacement", version: 1, operationId: replacement.operationId, state: "queued", replacesOperationId: original.operationId });
  expect(q.stored()).toMatchObject({ association: association(2), request: { association: association(2) } });
  await q.emit({ kind: "operation-receipt", receipt: { ...replacement, status: "applied", observedSessionVersion: q.record.version + 1, session: { ...q.record, version: q.record.version + 1 } } }); await q.state({ version: q.record.version + 1 });
  q.receipt(sent, "applied", null, q.record.version, replacement.receiptId);
  expect((await q.s.peer.next("command")).payload).toMatchObject({ kind: "start-turn", body: { request: { association: association(2) } } });
});

test("the end of an unanswered command restores trust in the measured baseline, but not while a crashed run resolved as lost still puts it in doubt", () => {
  const row = (state: string, lost: boolean) => { const value = { baselineVerified: false, record: { state }, ...(lost ? { lostRecovery: { runId: "run", reconciliationId: "r" } } : {}) } as unknown as SessionRow; trustBaseline(value); return value.baselineVerified; };
  expect([row("idle", false), row("opening", false), row("idle", true)]).toEqual([true, false, false]);
});

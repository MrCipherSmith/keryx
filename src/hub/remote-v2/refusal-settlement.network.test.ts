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
import { catalogueDigest, type Control, type FrameOf } from "../../remote-control/protocol";
import type { QueueRow, RunRow, SessionRow, StoredCommand } from "./model";

let f: Fixture;
afterEach(async () => { if (f) await f.close(); });
type SessionCommand = FrameOf<"session-command">["payload"];
const association = (profileConsentVersion: number): Control["FlowAssociation"] => ({ mode: "ad-hoc", profileConsentVersion });

/** An idle-to-be session: one running turn, and behind it one queued item of `kind`, as the machine projects it. */
async function queuedBehindTurn(kind: "message" | "config", catalogue: Control["CommandCatalogueEntry"][] = []) {
  f = await fixture(); const s = await admittedSession(f, catalogue), c = await appliedController(f, s);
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
  /** The queued message's admission, and the machine's refusal of it. */
  const turn = async () => (await s.peer.next("command")).payload as FrameOf<"command">["payload"];
  const turnReceipt = (to: FrameOf<"command">["payload"], status: string, errorCode: string) =>
    s.peer.send("command-receipt", { commandId: to.commandId, hubSequence: to.hubSequence, sessionId: s.session.sessionId, runId: to.runId, observedRunVersion: 1, status, errorCode });
  /** The Hub's own stored rows; `write` changes them in one transaction of its store. */
  const row = <T>(table: string, id: string): T => { const db = new Database(join(f.dataDir, "hub.sqlite"), { readonly: true }); try { return JSON.parse(db.query<{ body: string }, [string]>(`SELECT body FROM ${table} WHERE id=?`).get(id)!.body) as T; } finally { db.close(); } };
  const write = (change: Parameters<ReturnType<typeof openHubStore>["writeTransaction"]>[0]) => { const store = openHubStore(f.dataDir); try { store.writeTransaction(change); } finally { store.close(); } };
  return { s, controller, run, operationId, emit, state, queue, command, post, pins, receipt, turn, turnReceipt, row, write,
    stored: () => row<QueueRow>("remote_queue", item.queueItemId),
    session: () => row<SessionRow>("remote_session", s.session.sessionId),
    changeSession: (change: (row: SessionRow) => void) => write((_state, repo) => { const next = repo.get<SessionRow>("remote_session", s.session.sessionId)!; change(next); repo.put("remote_session", next.record.sessionId, next, { projectId: next.record.projectId, machineId: next.record.machineId }); }),
    changeQueued: (change: (row: QueueRow) => void) => write((_state, repo) => { const next = repo.get<QueueRow>("remote_queue", item.queueItemId)!; change(next); repo.put("remote_queue", next.item.queueItemId, next, { sessionId: next.sessionId, projectId: next.projectId, machineId: next.machineId, seq: next.item.position }); }),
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
    q.changeQueued((row) => { row.retryAfter = Date.now() - 1; });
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

const read = async (response: Response) => ({ http: response.status, body: (await response.json()) as { status?: string; error?: { code: string } } });
/** Every code says whether its cause clears by itself. */
const CODES = {
  config: { "session-busy": true, "stale-version": true, "command-expired": true, "workspace-conflict": false, "scope-denied": false, "recovery-required": false },
  message: { "machine-offline": true, "machine-busy": true, "quota-exceeded": true, "stale-reference": true, "forbidden": false, "checkout-dirty": false, "internal-error": false, "payload-conflict": false },
} as const;
for (const kind of ["config", "message"] as const) for (const [code, again] of Object.entries(CODES[kind])) test(`review r8: a queued ${kind} refused with ${code} is ${again ? "sent again" : "kept for a person, with its cause"} (mutants M8-HUB-13 and M8-HUB-21)`, async () => {
  const q = await queuedBehindTurn(kind); await q.idle();
  if (kind === "config") q.receipt(await q.command(), "rejected", code); else { const sent = await q.turn(); q.turnReceipt(sent, "rejected", code); await q.until("the ended run", () => q.row<RunRow>("remote_run", sent.runId).state === "rejected"); }
  await q.until("the freed slot", () => q.pending() === false);
  expect({ claimed: q.stored().admissionCommandId !== undefined, ...(await read(await q.operation(q.operationId))) }).toMatchObject(again ? { claimed: false, http: 200, body: { status: "queued" } } : { claimed: true, http: 409, body: { error: { code } } });
});

test("review r8: a refused message goes out again after its pause alone, on a session where nothing else happens", async () => {
  const q = await queuedBehindTurn("message"); await q.idle(); let sent = await q.turn();
  // `stale-reference` is what a machine of an earlier release answers for every cause: no reason for a tight loop, nor to wait for an event that may never come.
  for (const pause of [5_000, 10_000]) {
    const cursor = q.session().record.sessionEventCursor, before = Date.now(); q.turnReceipt(sent, "rejected", "stale-reference"); await q.until("the released claim", () => q.stored().admissionCommandId === undefined);
    expect(q.stored().retryAfter! - before).toBeGreaterThanOrEqual(pause); expect(q.pending()).toBe(false);
    // The same receipt again makes Hub look at the queue without anything new in the session.
    q.changeQueued((row) => { row.retryAfter = Date.now() - 1; }); q.turnReceipt(sent, "rejected", "stale-reference");
    const next = await q.turn(); expect(next.commandId).not.toBe(sent.commandId); expect(q.session().record.sessionEventCursor).toBe(cursor); sent = next;
  }
});

test("review r8: the pause between two deliveries never exceeds five minutes, and a projection of the same item keeps its count (mutants M8-HUB-16 and M8-HUB-17)", async () => {
  const q = await queuedBehindTurn("config"); await q.idle(); const released = () => q.until("the released claim", () => q.stored().admissionCommandId === undefined);
  q.receipt(await q.command(), "not-applied", "session-busy"); await released(); await q.queue(); expect(q.stored()).toMatchObject({ retries: 1 });
  q.changeQueued((row) => { row.retries = 10; row.retryAfter = Date.now() - 1; }); await q.state({}); q.receipt(await q.command(), "not-applied", "session-busy"); await released();
  expect(q.stored().retries).toBe(11); expect(q.stored().retryAfter! - Date.now()).toBeLessThanOrEqual(300_000); expect(q.stored().retryAfter! - Date.now()).toBeGreaterThan(290_000);
});

test("review r8: a refused item whose session has another configuration by now gives its claim back, and Hub does not send it with the old pins", async () => {
  const q = await queuedBehindTurn("config"); await q.idle(); const sent = await q.command();
  // The machine has not said yet that it suspended the item for the change.
  await q.state({ version: q.record.version + 1, config: { ...q.record.config, configVersion: 2 } });
  q.receipt(sent, "not-applied", "stale-version"); await q.until("the freed slot", () => q.pending() === false);
  expect(q.stored().admissionCommandId).toBeUndefined(); expect(await read(await q.operation(q.operationId))).toMatchObject({ http: 200, body: { status: "queued" } });
  q.changeQueued((row) => { row.retryAfter = Date.now() - 1; }); await q.state({}); expect(q.pending()).toBe(false); expect(q.s.peer.pendingFrames().filter((frame) => frame.type === "session-command")).toEqual([]);
});

test("review r8: an item is not sent again for a person who may no longer send it: its operation says so", async () => {
  const q = await queuedBehindTurn("config"); await q.idle(); const sent = await q.command();
  q.write((_state, repo) => { const command = repo.get<StoredCommand>("remote_command", sent.commandId)!; repo.put("remote_command", sent.commandId, { ...command, authority: { ...command.authority, sessionDigest: "a-sign-in-that-ended" } }); });
  q.receipt(sent, "not-applied", "session-busy"); await q.until("the freed slot", () => q.pending() === false);
  expect(await read(await q.operation(q.operationId))).toMatchObject({ http: 409, body: { error: { code: "forbidden" } } }); expect(q.stored().admissionCommandId).toBe(sent.commandId);
});

test("review r8: an item the machine suspended before its refusal arrived waits for its reauthorization, and its operation does not fail", async () => {
  const q = await queuedBehindTurn("config"); await q.idle(); const sent = await q.command(); await q.queue({ state: "suspended", version: 2 });
  q.receipt(sent, "not-applied", "controller-conflict"); await q.until("the freed slot", () => q.pending() === false);
  expect(await read(await q.operation(q.operationId))).toMatchObject({ http: 200, body: { status: "queued" } }); expect(q.stored().item.state).toBe("suspended");
  expect((await removing(q)).sent.kind).toBe("remove-queue");
});

/** The machine's own answer to the queued change, as its event. */
const refusedChange = (q: Awaited<ReturnType<typeof queuedBehindTurn>>, reason: Control["ConfigReceipt"]["reason"]) => q.emit({ kind: "config-receipt", receipt: { receiptId: "native-refused", operationId: q.operationId, sessionId: q.record.sessionId, sessionVersion: q.record.version, status: "rejected", configVersion: null, effectiveFromTurnOrdinal: null, reason, confirmation: null } satisfies Control["ConfigReceipt"] });
test("review r8: a refused admission of an operation that already has its own answer leaves the answer and the claim (mutant M8-HUB-24)", async () => {
  const q = await queuedBehindTurn("config"); await q.idle(); const sent = await q.command(); await refusedChange(q, "busy");
  q.receipt(sent, "not-applied", "session-busy"); await q.until("the freed slot", () => q.pending() === false);
  expect((await read(await q.operation(q.operationId))).body.status).toBe("rejected"); expect(q.stored().admissionCommandId).toBe(sent.commandId);
});

test("review r8: a queued change the machine ended frees the slot at the refusal behind it, and its operation keeps the machine's word (mutant M8-HUB-15)", async () => {
  const q = await queuedBehindTurn("config"); await q.idle(); const sent = await q.command(); await refusedChange(q, "candidate-unavailable");
  await q.queue({ state: "rejected", version: 2 }); expect(q.pending()).toBe(true); q.receipt(sent, "not-applied", "invalid-arguments"); await q.until("the freed slot", () => q.pending() === false);
  expect(await read(await q.operation(q.operationId))).toMatchObject({ http: 200, body: { status: "rejected" } });
});

test("review r8: a queued message the machine ended fails its operation at the machine's event (mutant M8-HUB-14)", async () => {
  const q = await queuedBehindTurn("message"); await q.idle(); await q.turn(); await q.queue({ state: "rejected", version: 2 });
  expect(await read(await q.operation(q.operationId))).toMatchObject({ http: 409, body: { error: { code: "machine-rejected" } } });
});

test("review r8: an edit of a message whose admission was refused gives its claim back: it reads queued again and is sent with the new text", async () => {
  const q = await queuedBehindTurn("message"); await q.idle(); q.turnReceipt(await q.turn(), "rejected", "forbidden"); await q.until("the freed slot", () => q.pending() === false);
  await q.state({}); expect(q.pending()).toBe(false);
  const operation = await success<Control["SessionOperationReceipt"]>(await q.post(`/queue/${q.item.queueItemId}`, "PATCH", { ...q.pins(), text: "edited text" })); const sent = await q.command(); expect(sent.kind).toBe("edit-queue");
  await q.queue({ version: 2, text: "edited text" }); expect(q.stored().admissionCommandId).toBeUndefined(); expect(await read(await q.operation(q.operationId))).toMatchObject({ http: 200, body: { status: "queued" } });
  await q.emit({ kind: "operation-receipt", receipt: { ...operation, status: "applied", observedSessionVersion: q.record.version + 1, session: { ...q.record, version: q.record.version + 1 } } }); await q.state({ version: q.record.version + 1 });
  q.receipt(sent, "applied", null, q.record.version, operation.receiptId); expect(await q.turn()).toMatchObject({ kind: "start-turn", body: { request: { text: "edited text" } } });
});

test("review r8: a refusal settles only what is in doubt: a baseline that is unverified for another reason stays so (mutants M8-HUB-9 and M8-HUB-10)", async () => {
  const q = await queuedBehindTurn("message"); const plain = await removing(q); q.changeSession((row) => { row.baselineVerified = false; });
  q.receipt(plain.sent, "not-applied", "stale-version"); await q.until("the freed slot", () => q.pending() === false); expect(q.session().baselineVerified).toBe(false);
  // The removal expired in doubt and the run was resolved lost: only the machine's own resume verifies the baseline of such a session again.
  q.changeSession((row) => { row.baselineVerified = true; }); const late = await removing(q); q.write((_state, repo) => { expirePendingCommands(repo, Date.parse(late.sent.expiresAt) + 1); });
  q.changeSession((row) => { row.baselineVerified = false; row.lostRecovery = { runId: q.run.runId!, reconciliationId: "reconciled" }; });
  q.receipt(late.sent, "not-applied", "stale-version"); await q.until("the freed slot", () => q.pending() === false); expect(q.session().baselineVerified).toBe(false);
});

test("review r8: an older machine's unexplained refusal of an edit keeps the fence, whatever its event calls the operation (mutant M8-HUB-5)", async () => {
  const q = await queuedBehindTurn("message"); const operation = await success<Control["SessionOperationReceipt"]>(await q.post(`/queue/${q.item.queueItemId}`, "PATCH", { ...q.pins(), text: "edited text" })); const sent = await q.command();
  await q.emit({ kind: "operation-receipt", receipt: { ...operation, kind: "remove-queue", status: "rejected", reason: "stale-version", observedSessionVersion: q.record.version, session: q.record } });
  q.receipt(sent, "not-applied", "recovery-required"); await q.until("the receipt", () => q.row<StoredCommand>("remote_command", sent.commandId).receipt !== undefined); expect(q.pending()).toBe(true);
});

test("review r8: a claim whose command is gone still holds its item (mutant M8-HUB-32)", async () => {
  const q = await queuedBehindTurn("config"); q.changeQueued((row) => { row.admissionCommandId = "a-command-hub-no-longer-has"; });
  expect(await q.refusal(await q.post(`/queue/${q.item.queueItemId}`, "DELETE", q.pins()))).toEqual({ status: 409, code: "stale-version" }); expect(q.pending()).toBe(false);
});

const triage: Control["CommandCatalogueEntry"] = { commandName: "ci.triage", summary: "Triage", handlerId: "native.triage", inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] }, resultSchema: { type: "string", maxLength: 1024 }, mutationClass: "workspace", states: ["idle"], busyPolicy: "queue-at-idle", confirmation: "none", availability: "available", reason: "fixture" };
test("review r8: a full queue refuses a workspace command that would wait, and not a change that does not wait (mutants M8-HUB-34 and M8-HUB-37)", async () => {
  const q = await queuedBehindTurn("config", [triage]); await q.queue({ state: "suspended", version: 2 });
  q.write((_state, repo) => { const row = q.stored(); for (let n = 1; n < 100; n++) repo.put("remote_queue", `suspended-${n}`, { ...row, item: { ...row.item, queueItemId: `suspended-${n}`, position: n } }, { sessionId: row.sessionId, projectId: row.projectId, machineId: row.machineId, seq: n }); });
  const invoke = { expectedSessionVersion: q.record.version, controller: q.controller, expectedConfigVersion: 1, catalogueDigest: catalogueDigest([triage]), commandName: "ci.triage", arguments: {}, busyPolicy: "queue-at-idle", association: association(1) };
  expect(await q.refusal(await q.post("/commands/invoke", "POST", invoke))).toEqual({ status: 413, code: "quota-exceeded" });
  await q.idle(); expect((await q.post("/config", "PUT", { expectedSessionVersion: q.record.version, controller: q.controller, expectedConfigVersion: 1, baselineCandidateId: "local", reasoningEffort: "none", routing: q.record.config.routing, busyPolicy: "reject" })).status).toBe(200);
});

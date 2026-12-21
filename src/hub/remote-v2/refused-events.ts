import { canonicalDigest, type Control, type FrameOf } from "../../remote-control/protocol";
import { HubFailure } from "../domain";
import { RemoteStorageFailure, type RemoteRepository } from "./storage";
import type { MachineRecord, OperationRecord, QueueRow, RunRow, SessionRow, StoredCommand } from "./model";
import { iso, saveSession, TERMINAL_RUN } from "./guards";
import { redact } from "./results";
import { claimedQueueRow } from "./queue-request";
/**
 * A machine resends an event until Hub acknowledges it, and is not ready until every event is. So an event Hub answers only with an error
 * keeps the whole machine offline. That is right for an event Hub must not take from this machine: one it does not own, one that leaves a
 * gap, one whose content changed. An owned event in its exact place that does not fit Hub's records will not fit on the next try either:
 * Hub keeps it, applies nothing of it, says on the session what it could not apply, and lets the stream go on.
 */
export type EventRefusal = { runId?: string; seq: number; kind: string; code: string; message: string; at: string };
/** `error` alone is refused and must be sent again; with `seq` the event is kept and acknowledged although Hub could not apply it. */
export type Ingested = { seq: number; error?: string } | { seq?: undefined; error: string };
type Reason = Pick<EventRefusal, "code" | "message">;
const LISTED_REFUSALS = 20;
const REFUSED_RUN_EVENT = "refused-run-event", REFUSED_RUN_STATE = "refused-run-state";
/** The run's own later state, or a person, said where it is. A fact of it that is still missing keeps its mark. */
export function settleRefusedState(run: RunRow): void { delete run.stateRefused; if (run.incident === REFUSED_RUN_STATE) delete run.incident; }
/** Applies in a nested transaction, so a refusal leaves nothing half-written. Overload and unexpected failures still fail the frame, which the machine resends. */
export function refusalOf(repo: RemoteRepository, apply: () => void): Reason | undefined {
  try { repo.atomic(apply); return undefined; }
  catch (error) {
    if (error instanceof HubFailure && error.status >= 400 && error.status < 500) return { code: error.code, message: error.message };
    if (error instanceof RemoteStorageFailure) return { code: "stale-reference", message: error.message };
    throw error;
  }
}
/** A run of equal refusals, such as every further log chunk of a full log, is one entry: it must not push the others off the list. */
function listRefusal(row: SessionRow, refusal: Omit<EventRefusal, "at">): void {
  const listed = row.refusedEvents ?? [], last = listed.at(-1);
  const repeated = last !== undefined && last.runId === refusal.runId && last.kind === refusal.kind && last.code === refusal.code && last.message === refusal.message;
  row.refusedEvents = [...(repeated ? listed.slice(0, -1) : listed), { ...refusal, at: iso() }].slice(-LISTED_REFUSALS);
}
/** The operation a session event reports on, by the identity the machine used: Hub's own, or the command that delivered it. */
function reportedOperation(repo: RemoteRepository, row: SessionRow, event: Control["SessionEvent"]): OperationRecord | undefined {
  const supplied = event.kind === "config-receipt" || event.kind === "operation-receipt" ? event.receipt.operationId : event.kind === "command-outcome" ? event.outcome.operationId
    : event.kind === "queue-changed" ? event.item.operationId : event.kind === "controller-changed" && row.pendingController ? row.pending?.operationId : undefined;
  if (supplied === undefined) return undefined;
  const operation = repo.get<OperationRecord>("remote_operation", repo.get<StoredCommand>("remote_command", supplied)?.operationId ?? supplied);
  return operation?.projectId === row.record.projectId && operation.sessionId === row.record.sessionId ? operation : undefined;
}
/** An answer the operation already has stands: a later report Hub cannot use does not take it back. */
function failOperation(repo: RemoteRepository, row: SessionRow, operation: OperationRecord, error: Reason): void {
  const answered = (operation.response as { status?: string } | undefined)?.status;
  if (answered === "applied" || answered === "rejected") return;
  operation.status = 409; operation.deliveryFailure = { error }; repo.put("remote_operation", operation.id, operation);
  // Its delivery is answered, even if not as Hub expected. A held slot would refuse every later operation as busy.
  if (row.pending?.operationId === operation.id) { delete row.pending; delete row.pendingController; }
}
/** Keeps a session event Hub cannot apply. The session needs recovery until the machine's next accepted projection restates it; the list stays. */
export function keepRefusedSessionEvent(repo: RemoteRepository, m: MachineRecord, event: Control["SessionEvent"], reason: Reason): void {
  const row = repo.get<SessionRow>("remote_session", event.sessionId)!;
  const named = event.kind === "command-outcome" ? event.outcome.runId : "runId" in event ? event.runId : null, run = named ? repo.get<RunRow>("remote_run", named) : undefined;
  const runId = run?.sessionId === event.sessionId ? run.runId : undefined;
  listRefusal(row, { ...(runId === undefined ? {} : { runId }), seq: event.sessionEventSeq, kind: event.kind, ...reason });
  const operation = reportedOperation(repo, row, event);
  if (operation) failOperation(repo, row, operation, { code: "recovery-required", message: `The machine reported on this operation, but Hub could not record the report: ${reason.message}` });
  // The place of a lost message stays empty; the messages after it still have theirs.
  if (event.kind === "message") row.record.historyCursor = Math.max(row.record.historyCursor, event.message.historyCursor);
  if (event.kind === "queue-changed") {
    // Hub no longer knows this item's real state, so nothing may admit it until a person reauthorizes it.
    const queued = repo.get<QueueRow>("remote_queue", event.item.queueItemId);
    if (queued?.sessionId === event.sessionId && queued.item.state === "queued" && !claimedQueueRow(repo, queued)) { queued.item = { ...queued.item, state: "suspended" }; repo.put("remote_queue", queued.item.queueItemId, queued); }
  }
  // The close is a fact; only a run Hub cannot account for keeps it out of the record. It applies once that run is resolved.
  if (event.kind === "session-state" && event.session.state === "closed" && reason.code === "recovery-required") { row.waitingClose = event; delete row.waitingRelease; }
  if (event.kind === "controller-changed" && row.waitingClose?.sessionEventSeq === event.sessionEventSeq - 1) row.waitingRelease = event;
  if (row.record.state !== "closed" || event.kind === "session-state") { row.record = { ...row.record, state: "recovery-required" }; delete row.closedProof; }
  storeSessionEvent(repo, m, row, event);
}
export function storeSessionEvent(repo: RemoteRepository, m: MachineRecord, row: SessionRow, event: Control["SessionEvent"]): void {
  repo.put("remote_session_event", `${event.sessionId}:${event.sessionEventSeq}`, event, { projectId: event.projectId, machineId: m.machineId, sessionId: event.sessionId, seq: event.sessionEventSeq });
  row.record.sessionEventCursor = event.sessionEventSeq; saveSession(repo, row);
}
/**
 * Keeps a run event Hub cannot apply. A lifecycle step Hub cannot follow leaves the run's real state unknown until its next accepted
 * state or a person settles it; an end Hub already has stands.
 */
export function keepRefusedRunEvent(repo: RemoteRepository, m: MachineRecord, event: FrameOf<"run-event">["payload"], reason: Reason): void {
  const run = repo.get<RunRow>("remote_run", event.runId)!, row = repo.get<SessionRow>("remote_session", event.sessionId);
  // The cut text of a log is a gap the run already shows. Anything else is a fact this run's record misses.
  const lostState = event.kind === "state" && !TERMINAL_RUN.has(run.state);
  if (lostState) run.incident ??= REFUSED_RUN_STATE;
  else if (event.kind !== "log" && (run.incident === undefined || run.incident === REFUSED_RUN_STATE)) run.incident = REFUSED_RUN_EVENT;
  if (lostState) { run.state = "unknown"; run.stateRefused = true; run.version++; run.observedAt = event.observedAt; }
  if (event.kind === "log") run.chatUsageGap = true;
  // A log chunk Hub has no room for is a gap in the page, not a stored line.
  const kept = event.kind === "log" ? { ...event, text: "" } : event.kind === "approval-request" ? { ...event, summary: redact(event.summary) } : event;
  storeRunEvent(repo, m, run, kept, { payloadDigest: canonicalDigest(event), retained: event.kind !== "log" });
  if (row) { listRefusal(row, { runId: run.runId, seq: event.localSeq, kind: event.kind, ...reason }); saveSession(repo, row); }
}
export function storeRunEvent(repo: RemoteRepository, m: MachineRecord, run: RunRow, event: FrameOf<"run-event">["payload"], record: { payloadDigest: string; retained: boolean; logBytes?: number }): void {
  const owner = { projectId: run.projectId, machineId: m.machineId, sessionId: run.sessionId, runId: run.runId };
  repo.put("remote_event", `${run.runId}:${event.localSeq}`, { event, ...record }, { ...owner, seq: event.localSeq });
  run.lastLocalSeq = event.localSeq; run.notificationVersion = (run.notificationVersion ?? 0) + 1; repo.put("remote_run", run.runId, run, owner);
}
/**
 * The host refused an answer to a confirmation card: nothing was applied. Hub's card stays spent: a current host ends the card with its
 * refusal, on an older one the command waits until it is cancelled or its session ends. Older hosts reported that as the outcome of a command named `confirmation`, which no catalogue has.
 */
export function observeRefusedAnswer(repo: RemoteRepository, row: SessionRow, event: Extract<Control["SessionEvent"], { kind: "command-outcome" }>): boolean {
  const { commandName, status, errorCode } = event.outcome;
  if (commandName !== "confirmation" || (status !== "rejected" && status !== "recovery-required")) return false;
  const operation = reportedOperation(repo, row, event);
  if (operation) failOperation(repo, row, operation, { code: errorCode ?? "recovery-required", message: "The machine refused this answer; nothing was applied" });
  return true;
}

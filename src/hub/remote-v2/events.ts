import { confirmMessageDelivery, observeMessageDelivery } from "./message-delivery";
import {endRefusedResume,endUnstartedRuns,observeClosureReceipt,settleClosure} from './closure';
import {settledUnknownReceipt,undecidedReceipt} from '../../remote-control/settled-receipt';
import {applicationObserved} from './application-proof';
import {releaseQueuedAttempt,restoreQueued} from './queue-retry';
import { knownNonApplication, type ReceiptPayload } from "./command-status";
import { claimedQueueRow, misfiledQueueRow, parseQueueRequest } from "./queue-request";
import {observeLocalCessation,type ReleasedControllerRow} from "./controller-recovery";
import { LIMITS, canonicalDigest, parseMachineFrame, runCommandDigest, sessionCommandDigest, validateControl, validateArguments, type FrameOf, type Control } from "../../remote-control/protocol";
import { fail } from "../domain";
import type { RemoteRepository } from "./storage";
import type { ApprovalRow, MachineRecord, OperationRecord, Projection, QueueRow, RunRow, SessionRow, StoredCommand } from "./model";
import { commandRunId, control, endRun, projectionKey, saveSession, TERMINAL_RUN as terminal, trustBaseline, unreportedRun } from "./guards";
import { redact } from "./results";
import { addReportedUsage } from "./chat-usage";
import type { ConfirmationRow, CommandConfirmationRow } from "./config";
import { keepRefusedRunEvent, keepRefusedSessionEvent, observeRefusedAnswer, refusalOf, settleRefusedState, storeRunEvent, storeSessionEvent, type Ingested } from "./refused-events";
/** `observe` runs with the event: what it refuses is refused as a whole. */
export function ingestSessionEvent(repo: RemoteRepository, m: MachineRecord, event: Control["SessionEvent"], observe?: () => void): Ingested {
  const row = repo.get<SessionRow>("remote_session", event.sessionId);
  if (!row || row.record.machineId !== m.machineId || row.record.projectId !== event.projectId || row.record.checkoutId !== event.checkoutId || !m.projectIds.includes(event.projectId)) fail(403, "scope-denied", "Session event ownership denied");
  const key = `${event.sessionId}:${event.sessionEventSeq}`;
  const old = repo.get<Control["SessionEvent"]>("remote_session_event", key);
  if (old) { if (canonicalDigest(old) !== canonicalDigest(event)) fail(409, "payload-conflict", "Session event changed"); return { seq: row.record.sessionEventCursor }; }
  if (event.sessionEventSeq !== row.record.sessionEventCursor + 1) fail(409, "replay-gap", "Contiguous critical session events required");
  const refusal = refusalOf(repo, () => { applySessionEvent(repo, m, row, event); storeSessionEvent(repo, m, row, event); observe?.(); });
  if (refusal) keepRefusedSessionEvent(repo, m, event, refusal);
  return { seq: event.sessionEventSeq, ...(refusal ? { error: refusal.code } : {}) };
}
/** Applies a close Hub could not record while a run of the session was unresolved, and the release it proves. True when it did. */
export function settleWaitingClose(repo: RemoteRepository, m: MachineRecord, sessionId: string): boolean {
  const row = repo.get<SessionRow>("remote_session", sessionId), waiting = row?.waitingClose;
  if (!row || !waiting || row.record.machineId !== m.machineId) return false;
  const cursor = row.record.sessionEventCursor, release = row.waitingRelease;
  // The release is proved by the exact event before it, so then the close is applied at its own place, not at the current one.
  if (release && refusalOf(repo, () => { for (const event of [waiting, release]) { applySessionEvent(repo, m, row, event); row.record.sessionEventCursor = event.sessionEventSeq; } row.record.sessionEventCursor = cursor; saveSession(repo, row); }) === undefined) return true;
  const fresh = repo.get<SessionRow>("remote_session", sessionId)!;
  return refusalOf(repo, () => { applySessionEvent(repo, m, fresh, { ...waiting, sessionEventSeq: cursor }); saveSession(repo, fresh); }) === undefined;
}
function applySessionEvent(repo: RemoteRepository, m: MachineRecord, row: SessionRow, event: Control["SessionEvent"]): void {
  if (event.kind === "session-state") {
    const next = event.session;
    if (next.sessionId !== row.record.sessionId || next.projectId !== row.record.projectId || next.machineId !== m.machineId || next.checkoutId !== row.record.checkoutId || next.agentProfileId !== row.record.agentProfileId) fail(409, "stale-reference", "Immutable session identity changed");
    if (canonicalDigest(next.controller) !== canonicalDigest(row.record.controller)) {
      const previous = row.record.controller, lease = next.controller;
      const expiryOnly = previous?.state === "held" && lease?.state === "expired" && Date.parse(previous.expiresAt) <= Date.now() && canonicalDigest({ ...previous, state: "expired" }) === canonicalDigest(lease);
      if (!expiryOnly) fail(409, "stale-reference", "Controller authority changes require an exact accepted controller receipt");
    }
    if(next.state==='closed')endUnstartedRuns(repo,row.record.sessionId);
    if(next.state==='closed'&&repo.unresolvedSessionRuns(row.record.sessionId)>0)fail(409,'recovery-required','Unknown or active work prevents a closed projection');
    // Machine publishes applied projection; never roll back newer accepted controller/queue versions.
    if (next.version < row.record.version) fail(409, "stale-version", "Applied machine projection regressed");
    if (next.workspaceBaseline === "0".repeat(64) && next.state !== "opening") fail(409, "workspace-conflict", "Measured baseline required for ready session");
    if(next.state==='closed')row.closedProof={eventSeq:event.sessionEventSeq,epoch:m.epoch,ledgerId:m.ledgerId,receivedAt:new Date().toISOString()};else delete row.closedProof;
    delete row.waitingClose; delete row.waitingRelease;
    // The machine's own applied projection supersedes Hub's overlay of a human lost resolution, except one that agrees with it: a crashed
    // session the restarted machine re-hosted stays recovery-required without the lost run (a controller change may precede its resume).
    row.record = { ...next, sessionEventCursor: event.sessionEventSeq }; row.baselineVerified = next.state !== "opening";
    if (next.state !== "recovery-required" || next.activeRunId !== null) delete row.lostRecovery;
    row.controllerVersion = next.controller?.version ?? row.controllerVersion;
    const pendingDelivery=row.pending&&repo.get<StoredCommand>('remote_command',row.pending.commandId);
    if (row.pending && next.version >= row.pending.expectedAppliedVersion && applicationObserved(repo,row,pendingDelivery,next)) {
      const admitted = repo.get<StoredCommand>("remote_command", row.pending.commandId);
      if (admitted) { settleExpiredApplication(repo, admitted); admitted.status = "applied"; repo.put("remote_command", admitted.envelope.commandId, admitted, { machineId: admitted.machineId, projectId: admitted.projectId, sessionId: next.sessionId, seq: admitted.envelope.hubSequence }); }
      delete row.pending; delete row.pendingController;
    }
  } else if (event.kind === "controller-changed") {
    const proposed = row.pendingController;
    if (!proposed) observeLocalCessation(repo,row,m,event);
    else if (canonicalDigest(proposed) !== canonicalDigest(event.receipt)) fail(409, "stale-reference", "Controller lease differs from accepted authority");
    if (row.pending) updateOperation(repo,row.pending.operationId,event.receipt);
    if (event.receipt.lease.state === "released" && row.pending) repo.put("remote_controller_release", event.receipt.lease.controllerLeaseId, { receipt: event.receipt, commandId: row.pending.commandId, operationId: row.pending.operationId } satisfies ReleasedControllerRow, { projectId: event.projectId, machineId: m.machineId, sessionId: event.sessionId });
    row.record.controller = event.receipt.lease; row.record.version = event.receipt.sessionVersion; row.controllerVersion = event.receipt.lease.version;
  } else if (event.kind === "turn-admitted") {
    const run = repo.get<RunRow>("remote_run", event.runId);
    if (!run || run.machineId !== m.machineId || run.projectId !== event.projectId || run.sessionId !== event.sessionId || run.checkoutId !== event.checkoutId || run.turnId !== event.turnId || (run.turnOrdinal !== undefined && run.turnOrdinal !== event.turnOrdinal) || canonicalDigest(run.association) !== canonicalDigest(event.association)) fail(409, "stale-reference", "Admitted turn does not match its reserved owner and pins");
    const projection = repo.get<Projection>("remote_projection", projectionKey(m.machineId, event.projectId, event.checkoutId, row.record.agentProfileId));
    const selected = projection?.candidates.find((candidate) => candidate.candidateId === event.snapshot.effectiveCandidateId);
    if (canonicalDigest(event.snapshot.config) !== canonicalDigest(run.snapshot.config) || event.snapshot.configDigest !== canonicalDigest(event.snapshot.config) || !selected?.available || ![event.snapshot.config.baselineCandidateId, ...event.snapshot.config.routing.candidateIds].includes(selected.candidateId)) fail(409, "stale-reference", "Native turn snapshot differs from pinned permitted configuration");
    run.requestedSnapshot ??= run.snapshot; run.snapshot = event.snapshot; run.turnOrdinal = event.turnOrdinal; repo.put("remote_run", run.runId, run, { projectId: run.projectId, machineId: m.machineId, sessionId: run.sessionId, runId: run.runId });
    const command = repo.get<StoredCommand>("remote_command", run.commandId);
    const operation = command && repo.get<OperationRecord>("remote_operation", command.operationId);
    if (operation?.messageDelivery) {
      confirmMessageDelivery(operation, { status: "machine-started", runId: event.runId, turnId: event.turnId, queued: false, reason: null });
      repo.put("remote_operation", operation.id, operation);
    }
  } else if (event.kind === "selection-receipt") {
    const receipt = event.receipt, run = repo.get<RunRow>("remote_run", receipt.runId);
    const projection = repo.get<Projection>("remote_projection", projectionKey(m.machineId, event.projectId, event.checkoutId, row.record.agentProfileId));
    const candidate = projection?.candidates.find((entry) => entry.candidateId === receipt.candidateId);
    if (!run || run.machineId !== m.machineId || run.projectId !== event.projectId || run.sessionId !== event.sessionId || run.turnId !== receipt.turnId || receipt.sessionId !== event.sessionId || receipt.configVersion !== run.snapshot.config.configVersion || receipt.policyDigest !== run.snapshot.config.policyDigest || !candidate) fail(409, "stale-reference", "Selection receipt is not an owned declared provider selection");
    if (receipt.reason === "provider-fallback" && !candidate.available) {
      const command = repo.get<StoredCommand>("remote_command", run.commandId), operation = command && repo.get<OperationRecord>("remote_operation", command.operationId);
      if (!command || command.envelope.kind !== "invoke-command" || !operation || receipt.confirmedOperationDigest !== operation.payloadDigest || candidate.reason !== "local-policy") fail(409, "stale-reference", "Service-only selection requires exact confirmed execution provenance");
    } else if (!candidate.available || ![run.snapshot.config.baselineCandidateId, ...run.snapshot.config.routing.candidateIds].includes(candidate.candidateId)) fail(409, "stale-reference", "Undeclared primary routing candidate");
    const previous = repo.all<Control["SessionEvent"]>("remote_session_event", { sessionId: event.sessionId }).find((prior) => prior.kind === "selection-receipt" && prior.receipt.selectionReceiptId === receipt.selectionReceiptId);
    if (previous && previous.kind === "selection-receipt" && canonicalDigest(previous.receipt) !== canonicalDigest(receipt)) fail(409, "payload-conflict", "Selection receipt changed on replay");
  } else if (event.kind === "config-receipt") {
    const receipt = event.receipt;
    if (receipt.sessionId !== event.sessionId) fail(400, "invalid-frame", "Config receipt session mismatch");
    const operation = resolveEventOperation(repo, m.machineId, event.projectId, event.sessionId, receipt.operationId);
    const delivered = row.pending && repo.get<StoredCommand>("remote_command", row.pending.commandId);
    if (delivered && delivered.operationId === operation.id && receipt.status!=="rejected") { delivered.status = "admitted"; repo.put("remote_command", delivered.envelope.commandId, delivered, { machineId: m.machineId, projectId: event.projectId, sessionId: event.sessionId, seq: delivered.envelope.hubSequence }); }
    const original = receiptRequest(repo, m, event, operation, "ConfigChange");
    if (receipt.status === "confirmation-required") {
      // A card recorded while the machine was offline can arrive after its deadline. It is kept: the confirm route refuses to answer it.
      const card = receipt.confirmation;
      if (!card || card.sessionId !== event.sessionId || card.actorId !== operation.actorId || card.operationDigest !== operation.payloadDigest || card.policyDigest !== row.record.config.policyDigest || card.expectedConfigVersion !== row.record.config.configVersion || canonicalDigest(card.controller) !== canonicalDigest(original.controller) || Date.parse(card.expiresAt) > Date.now() + 300000) fail(409, "stale-reference", "Machine confirmation does not bind original operation");
      if(resolveEventOperation(repo,m.machineId,event.projectId,event.sessionId,card.operationId).id!==operation.id)fail(409,'stale-reference','Configuration confirmation operation alias differs');
      repo.put("remote_confirmation", card.confirmationId, { card, original, authority: { actor: { id: operation.actorId, kind: "human", role: "operator" }, sessionDigest: operation.sessionDigest }, consumed: false, receipt } satisfies ConfirmationRow, { projectId: event.projectId, machineId: m.machineId, sessionId: event.sessionId });
    }
    updateOperation(repo, operation.id, { ...receipt, operationId: operation.id });
    if (receipt.status === "applied") {
      if (!receipt.configVersion || !receipt.effectiveFromTurnOrdinal || row.record.activeRunId) fail(409, "stale-reference", "Applied configuration requires an idle next-turn boundary");
      // Configuration fields and CAS version arrive together in SessionRecord.
    }
  } else if (event.kind === "command-outcome" && !observeRefusedAnswer(repo, row, event)) {
    const outcome = event.outcome;
    const projection = repo.get<Projection>("remote_projection", projectionKey(m.machineId, event.projectId, event.checkoutId, row.record.agentProfileId));
    const entry = projection?.catalogue.find((c) => c.commandName === outcome.commandName);
    if (!entry || (outcome.status === "applied" && !validateArguments(entry.resultSchema, outcome.result).ok)) fail(400, "invalid-arguments", "Command result violates selected schema");
    const operation = resolveEventOperation(repo, m.machineId, event.projectId, event.sessionId, outcome.operationId);
    const original = receiptRequest(repo, m, event, operation, "CommandInvoke");
    if (outcome.sessionId !== event.sessionId || original.commandName !== outcome.commandName) fail(409, "stale-reference", "Command outcome differs from original invocation");
    if (outcome.status === "confirmation-required") {
      const card = outcome.confirmation;
      if (!card || card.confirmationId !== outcome.confirmationId || card.sessionId !== event.sessionId || card.actorId !== operation.actorId || card.operationDigest !== operation.payloadDigest || card.policyDigest !== row.record.config.policyDigest || card.expectedConfigVersion !== row.record.config.configVersion || canonicalDigest(card.controller) !== canonicalDigest(original.controller) || Date.parse(card.expiresAt) > Date.now() + 300000) fail(409, "stale-reference", "Command confirmation does not bind original invocation");
      const cardOperation = resolveEventOperation(repo, m.machineId, event.projectId, event.sessionId, card.operationId);
      if (cardOperation.id !== operation.id) fail(409, "stale-reference", "Confirmation operation alias differs");
      const prior = repo.get<CommandConfirmationRow>("remote_confirmation", card.confirmationId);
      if (prior && canonicalDigest(prior.card) !== canonicalDigest(card)) fail(409, "payload-conflict", "Confirmation identity changed");
      if (!prior) repo.put("remote_confirmation", card.confirmationId, { card, originalOperationId: operation.id, original, authority: { actor: { id: operation.actorId, kind: "human", role: "operator" }, sessionDigest: operation.sessionDigest }, consumed: false, outcome } satisfies CommandConfirmationRow, { projectId: event.projectId, machineId: m.machineId, sessionId: event.sessionId });
    }
    if(row.pending?.operationId===operation.id&&outcome.status!=='rejected'&&outcome.status!=='recovery-required'){const accepted=repo.get<StoredCommand>('remote_command',row.pending.commandId);if(accepted){accepted.domainAccepted=true;repo.put('remote_command',accepted.envelope.commandId,accepted);}}
    updateOperation(repo, operation.id, { ...outcome, operationId: operation.id });
  } else if (event.kind === "operation-receipt") { const operation = resolveEventOperation(repo, m.machineId, event.projectId, event.sessionId, event.receipt.operationId); if(!observeClosureReceipt(repo,row,operation,event.receipt))updateOperation(repo, operation.id, { ...event.receipt, operationId: operation.id });
    const waiting = row.pending?.operationId === operation.id ? repo.get<StoredCommand>("remote_command", row.pending.commandId) : undefined;
    if (waiting?.receipt) settleRefusedRemoval(repo, row, waiting, waiting.receipt as ReceiptPayload);
  }
  else if (event.kind === "queue-changed") {
    const operation = resolveEventOperation(repo, m.machineId, event.projectId, event.sessionId, event.item.operationId);
    const item = { ...event.item, operationId: operation.id };
    if (item.kind === "message") {
      if (item.state === "queued" || item.state === "suspended") {
        confirmMessageDelivery(operation, { status: "hub-accepted", queued: true, queueItemId: item.queueItemId, reason: null });
      } else if (item.state === "removed" || item.state === "rejected") {
        observeMessageDelivery(operation, {
          status: item.state === "removed" ? "queue-removed" : "machine-rejected",
          queued: false, queueItemId: item.queueItemId,
        });
        // Review r7, r8: refused for good at its admission. The turn's receipt says only that the attempt was not applied, so the message fails
        // here: the one that was sent, or the reauthorization that replaced it, which holds no message delivery of its own.
        if (item.state === "rejected") {
          operation.status = 409;
          operation.deliveryFailure = { error: { code: "machine-rejected", message: "The machine refused the queued message before starting it; nothing was started" } };
        }
      }
      repo.put("remote_operation", operation.id, operation);
    }
    const accepted = row.pending && repo.get<StoredCommand>("remote_command", row.pending.commandId);
    // An item the machine ended or suspended while its admission was on the way says nothing of that admission: its refusal still settles the slot.
    if (accepted && accepted.operationId === operation.id && "target" in accepted.envelope && accepted.envelope.target.scope==="session" && item.state !== "rejected" && item.state !== "suspended") { accepted.status = "admitted"; repo.put("remote_command", accepted.envelope.commandId, accepted, { machineId: m.machineId, projectId: event.projectId, sessionId: event.sessionId, seq: accepted.envelope.hubSequence }); }
    const existing = repo.get<QueueRow>("remote_queue", item.queueItemId);
    if (existing && (existing.sessionId !== event.sessionId || existing.item.version > item.version)) fail(409, "stale-version", "Queue projection regressed");
    if (event.queueVersion < row.record.queueVersion) fail(409, "stale-version", "Queue revision regressed");
    // An edit keeps the message's item and operation and raises its version. One whose admission had ended is a new text to send: it gives its
    // claim back, reads as queued again and goes out without the pause of the refusals before it (review r8).
    const edited = existing?.item.operationId === item.operationId && item.kind === "message" && item.state === "queued" && item.version > existing.item.version;
    const resent = edited && !claimedQueueRow(repo, existing);
    if (resent) restoreQueued(repo, operation, existing);
    const replacement = validateControl("QueueReauthorize", operation.request);
    let request: QueueRow["request"];
    if (replacement.ok) {
      const source = repo.get<QueueRow>("remote_queue", replacement.value.queueItemId);
      if (!source || source.item.operationId !== replacement.value.originalOperationId || item.replacesOperationId !== source.item.operationId || item.position !== source.item.position || (!edited && item.text !== (existing ?? source).item.text) || item.kind !== source.item.kind) fail(409, "stale-reference", "Replacement queue lineage differs from original owned item");
      // The replacement carries its source's request under the reauthorization's pins. The request keeps its own shape, so the
      // replacement of a misfiled item (review r5 root B) is misfiled too: listed and removable, never delivered.
      const stored = parseQueueRequest(source.request);
      if (stored === undefined) fail(409, "stale-reference", "Replacement source request is not a queue request");
      const pins = { expectedSessionVersion: replacement.value.expectedSessionVersion, controller: replacement.value.controller, expectedConfigVersion: replacement.value.expectedConfigVersion };
      request = stored.shape === "ConfigChange" ? { ...stored.request, ...pins } : { ...stored.request, ...pins, association: replacement.value.association };
    } else {
      const edit = validateControl("QueueEdit", operation.request);
      if (edit.ok) {
        const source = repo.get<QueueRow>("remote_queue", edit.value.queueItemId);
        if (!source || source.sessionId !== event.sessionId || source.projectId !== event.projectId || source.machineId !== m.machineId || source.item.kind !== "message" || item.kind !== "message" || item.position !== source.item.position || item.text !== edit.value.text || item.replacesOperationId !== source.item.operationId) fail(409,"stale-reference","Edited queue lineage differs from original owned item");
        request = {...control("MessageSubmit",source.request),text:edit.value.text,controller:edit.value.controller,expectedSessionVersion:edit.value.expectedSessionVersion};
      } else {
        // Review r5 root B: an item is projected with the request its operation holds, also when that request is not of the
        // item's own kind. A machine before the RR-201 host fix queued a `reasoning`, `model` or routing CommandInvoke as a
        // `config` item. Projected, it is listed and the operator can remove it; it is never delivered (misfiledQueueRow).
        const own = parseQueueRequest(operation.request);
        if (own === undefined) fail(409, "stale-reference", "Queue item operation is not a queue request");
        request = own.request;
      }
    }
    if (item.kind === "message" && !misfiledQueueRow({ item, request })) request = { ...control("MessageSubmit", request), text: item.text ?? "" };
    const queued: QueueRow = { item, sessionId: event.sessionId, projectId: event.projectId, machineId: m.machineId, authority: { actor: { id: operation.actorId, kind: "human", role: "operator" }, sessionDigest: operation.sessionDigest }, controller: request.controller, request, payloadDigest: operation.payloadDigest, ...(existing && !resent ? deliveryOf(existing, operation.id) : {}), ...("association" in request && request.association ? { association: request.association } : {}) };
    repo.put("remote_queue", item.queueItemId, queued, { sessionId: event.sessionId, projectId: event.projectId, machineId: m.machineId, seq: item.position });
    row.record.queueVersion = event.queueVersion;
  } else if (event.kind === "message") {
    if (event.message.sessionId !== event.sessionId) fail(400, "invalid-frame", "History session mismatch");
    if (event.message.historyCursor !== row.record.historyCursor + 1) fail(409, "replay-gap", "History must be contiguous");
    repo.put("remote_history", event.message.messageId, event.message, { sessionId: event.sessionId, projectId: event.projectId, machineId: m.machineId, seq: event.message.historyCursor }); row.record.historyCursor = event.message.historyCursor; row.record.historyVersion++;
  }
  settleClosure(repo,row);
}
/** What Hub's own deliveries of an item have left on its row: a projection of the item keeps it. The receipt and the pause belong to one operation. */
function deliveryOf(row: QueueRow, operationId: string): Partial<Pick<QueueRow, "admissionCommandId" | "admissionReceipt" | "retryAfter" | "retries">> {
  const { admissionCommandId, admissionReceipt, retryAfter, retries } = row;
  return { ...(admissionCommandId === undefined ? {} : { admissionCommandId }),
    ...(row.item.operationId !== operationId ? {} : { ...(admissionReceipt === undefined ? {} : { admissionReceipt }), ...(retryAfter === undefined ? {} : { retryAfter }), ...(retries === undefined ? {} : { retries }) }) };
}
function receiptRequest<K extends "ConfigChange" | "CommandInvoke">(repo:RemoteRepository,machine:MachineRecord,event:Pick<Control["SessionEvent"],"sessionId"|"projectId"|"checkoutId">,operation:OperationRecord,kind:K):Control[K]{
  const replacement=validateControl("QueueReauthorize",operation.request);
  if(!replacement.ok)return control(kind,operation.request);
  const request=replacement.value,source=repo.get<QueueRow>("remote_queue",request.queueItemId);
  const matches=repo.all<QueueRow>("remote_queue",{projectId:event.projectId,machineId:machine.machineId,sessionId:event.sessionId}).filter(row=>row.item.operationId===operation.id);
  const queued=matches.length===1?matches[0]:undefined;
  if(!source||!queued||source.projectId!==event.projectId||source.machineId!==machine.machineId||source.sessionId!==event.sessionId
    ||source.item.operationId!==request.originalOperationId||queued.item.replacesOperationId!==request.originalOperationId||queued.item.kind!==source.item.kind
    ||queued.item.position!==source.item.position||queued.item.text!==source.item.text||queued.item.expectedConfigVersion!==request.expectedConfigVersion
    ||queued.payloadDigest!==operation.payloadDigest||operation.payloadDigest!==canonicalDigest(request)
    ||(kind==="ConfigChange"?queued.item.kind!=="config":queued.item.kind!=="command"))fail(409,"stale-reference","Replacement receipt requires exact stored queue lineage");
  const original=control(kind,source.request),projected=control(kind,queued.request);
  const expected={...original,expectedSessionVersion:request.expectedSessionVersion,controller:request.controller,expectedConfigVersion:request.expectedConfigVersion,...(kind==="CommandInvoke"?{association:request.association}:{})};
  if(canonicalDigest(expected)!==canonicalDigest(projected))fail(409,"payload-conflict","Replacement projected request changed from authorized lineage");
  return projected;
}
function resolveEventOperation(repo: RemoteRepository, machineId: string, projectId: string, sessionId: string, suppliedId: string): OperationRecord {
  const direct = repo.get<OperationRecord>("remote_operation", suppliedId); const command = repo.get<StoredCommand>("remote_command", suppliedId);
  if (command && direct && command.operationId !== direct.id) fail(409, "payload-conflict", "Ambiguous operation identity");
  if (command && (command.machineId !== machineId || command.projectId !== projectId || ("target" in command.envelope ? command.envelope.target.sessionId : command.envelope.sessionId) !== sessionId)) fail(403, "scope-denied", "Receipt command target denied");
  const operation = command ? repo.get<OperationRecord>("remote_operation", command.operationId) : direct;
  if (!operation || operation.projectId !== projectId || operation.sessionId !== sessionId && operation.derivedSessionId !== sessionId) fail(409, "stale-reference", "Receipt operation ownership denied");
  return operation;
}
function updateOperation(repo: RemoteRepository, operationId: string, response: unknown) { const operation = repo.get<OperationRecord>("remote_operation", operationId); if (!operation) fail(409, "stale-reference", "Operation not owned by Hub"); operation.response = response; operation.status=200; delete operation.deliveryFailure; repo.put("remote_operation", operationId, operation, { projectId: operation.projectId, sessionId: operation.sessionId }); }
// A cancel the host refused, or that came too late, moves nothing: the run goes on from `cancelling` as from the state before it. Such a
// machine does not report `running` again after an answered question, so a waiting run may also be reported as succeeded.
const transitions: Record<RunRow["state"], Set<RunRow["state"]>> = {
  dispatching: new Set(["received", "rejected", "unknown"]), received: new Set(["starting", "rejected", "unknown"]), starting: new Set(["running", "failed", "unknown"]), running: new Set(["waiting-approval", "paused", "cancelling", "succeeded", "failed", "unknown"]), "waiting-approval": new Set(["running", "paused", "cancelling", "succeeded", "failed", "unknown"]), paused: new Set(["running", "cancelling", "succeeded", "failed", "unknown"]), cancelling: new Set(["cancelled", "running", "waiting-approval", "paused", "succeeded", "failed", "unknown"]), unknown: new Set(), succeeded: new Set(), failed: new Set(), cancelled: new Set(), rejected: new Set(), lost: new Set(),
};
/**
 * Hub calls a delivered start unknown when its delivery time ran out unanswered. The machine's first word on that run is the missing
 * answer, so the run goes on from where Hub left it, and its operation is no longer in doubt. The same holds for a run Hub could not
 * follow: its next state, with the same native identity, says where it is.
 */
function observedState(repo: RemoteRepository, run: RunRow, event: Extract<FrameOf<"run-event">["payload"], { kind: "state" }>): RunRow["state"] {
  if (run.state !== "unknown") return run.state;
  if (run.stateRefused && run.nativeIdentity && canonicalDigest(event.nativeIdentity) === canonicalDigest(run.nativeIdentity)) { settleRefusedState(run); return "running"; }
  if (run.lastLocalSeq !== 0) return run.state;
  const command = repo.get<StoredCommand>("remote_command", run.commandId), operation = command && repo.get<OperationRecord>("remote_operation", command.operationId);
  if (command?.status === "unknown") { command.status = "received"; repo.put("remote_command", run.commandId, command); }
  if (operation?.deliveryFailure?.error.code === "recovery-required") { operation.status = 200; delete operation.deliveryFailure; repo.put("remote_operation", operation.id, operation); }
  return "dispatching";
}
/** `logBytes` is a log chunk's size as the machine sent and counted it; Hub's own ingestion mask may change the stored text's size. */
export type StoredRunEvent = { event: FrameOf<"run-event">["payload"]; payloadDigest: string; retained: boolean; logBytes?: number };
export function storedRunEvent(record: StoredRunEvent | FrameOf<"run-event">["payload"]): FrameOf<"run-event">["payload"] { return "event" in record ? record.event : record; }
export function ingestRunEvent(repo: RemoteRepository, m: MachineRecord, raw: FrameOf<"run-event">["payload"]): Ingested {
  const run = repo.get<RunRow>("remote_run", raw.runId);
  if (!run || run.machineId !== m.machineId || run.projectId !== raw.projectId || run.checkoutId !== raw.checkoutId || run.sessionId !== raw.sessionId || run.turnId !== raw.turnId || !m.projectIds.includes(raw.projectId)) fail(403, "scope-denied", "Run event ownership denied");
  const key = `${raw.runId}:${raw.localSeq}`;
  const old = repo.get<StoredRunEvent | FrameOf<"run-event">["payload"]>("remote_event", key);
  if (old) { if (("event" in old ? old.payloadDigest : canonicalDigest(old)) !== canonicalDigest(raw)) {if(raw.kind==='state'&&terminal.has(run.state)&&raw.state!==run.state)return terminalConflict(repo,m,run,raw);fail(409, "payload-conflict", "Run event changed on replay");} return { seq: run.lastLocalSeq }; }
  if (raw.kind === "log-gap") {
    if (raw.fromSeq !== run.lastLocalSeq + 1 || raw.toSeq < raw.fromSeq || raw.localSeq !== raw.toSeq + 1 || raw.toSeq - raw.fromSeq >= 100000) fail(409, "replay-gap", "Gap must cover exactly the next retained discarded-log range");
    const known = repo.all<StoredRunEvent | FrameOf<"run-event">["payload"]>("remote_event", { runId: run.runId }).map(storedRunEvent);
    if (known.some((event) => event.localSeq >= raw.fromSeq && event.localSeq <= raw.toSeq && event.kind !== "log")) fail(409, "replay-gap", "Critical events cannot be covered by a log gap");
  } else if (raw.localSeq !== run.lastLocalSeq + 1) fail(409, "replay-gap", "Contiguous durable event replay required");
  if (raw.kind === "state" && terminal.has(run.state) && raw.state !== run.state) {
    // The first terminal state stands and the contradiction is recorded. The event keeps its place, so the machine does not send it for ever.
    const conflict = terminalConflict(repo, m, run, raw);
    storeRunEvent(repo, m, run, raw, { payloadDigest: canonicalDigest(raw), retained: true });
    return { ...conflict, seq: raw.localSeq };
  }
  const refusal = refusalOf(repo, () => applyRunEvent(repo, m, run, raw));
  if (refusal) keepRefusedRunEvent(repo, m, raw, refusal);
  return { seq: raw.localSeq, ...(refusal ? { error: refusal.code } : {}) };
}
function applyRunEvent(repo: RemoteRepository, m: MachineRecord, run: RunRow, raw: FrameOf<"run-event">["payload"]): void {
  const event = structuredClone(raw); let logBytes: number | undefined;
  if (event.kind === "log-gap") run.chatUsageGap = true;
  if (event.kind === "state") {
    const from = observedState(repo, run, event);
    if (event.state === "cancelling") run.cancelRequested = true;
    // A cancel can overtake the native start. It is noted and moves nothing: the run may still report that it started, or that it never will.
    const early = event.state === "cancelling" && ["dispatching", "received", "starting"].includes(from) && !run.nativeIdentity && !event.nativeIdentity;
    const cancelled = event.state === "cancelled" && run.cancelRequested === true && ["starting", "running", "waiting-approval", "paused"].includes(from);
    if (event.state !== from && !early && !cancelled && !transitions[from].has(event.state)) fail(409, "stale-reference", "Run transition needs actual lifecycle evidence");
    if (run.nativeIdentity && canonicalDigest(event.nativeIdentity) !== canonicalDigest(run.nativeIdentity)) fail(409, "stale-reference", "Native owner identity changed or disappeared");
    if (event.nativeIdentity) { if (event.nativeIdentity.sessionId !== run.sessionId || event.nativeIdentity.turnId !== run.turnId) fail(409, "stale-reference", "Native identity mismatch"); run.nativeIdentity = event.nativeIdentity; }
    run.state = early ? from : event.state; run.version++; run.observedAt = event.observedAt;
    if (event.state === "running") run.chatStartedAt ??= event.observedAt;
    if (terminal.has(run.state)) {
      repo.releaseRunCapacity(run.runId);
      run.terminalAt ??= new Date().toISOString();
      // SessionRecord is updated only by its separate actual native projection.
    }
    if (event.state === "failed" || event.state === "rejected") {
      const command = repo.get<StoredCommand>("remote_command", run.commandId);
      const receipt = command?.receipt as ReceiptPayload | undefined;
      if (command && receipt?.status === "not-applied") observeMessageReceipt(repo, command, receipt, run);
    }
  } else if (event.kind === "log") {
    // The machine's per-run quota counts the bytes it sends; Hub counts the same bytes, so both agree at the exact boundary whatever the mask below does.
    logBytes = Buffer.byteLength(event.text);
    if (logBytes > LIMITS.logChunkBytes) fail(413, "quota-exceeded", "Log chunk exceeds quota");
    if (repo.runLogBytes(run.runId) + logBytes > LIMITS.runLogBytes) fail(413, "quota-exceeded", "Run log storage full; explicit log gap required");
    event.text = redact(event.text);
    if (event.stream === "tool-summary") addReportedUsage(run, event.text);
  } else if (event.kind === "approval-request") {
    const deadline = Date.parse(event.expiresAt);
    // A question the machine recorded while disconnected can arrive after its own deadline: it is kept, already expired and never answerable,
    // because refusing a critical event would wedge the run's replay. One too far ahead, from a wrong machine clock, is no more answerable.
    event.summary = redact(event.summary); repo.put("remote_approval_projection", event.approvalId, { ...event, status: deadline > Date.now() && deadline <= Date.now() + 300000 ? "waiting" : "expired" }, { runId: run.runId, sessionId: run.sessionId, projectId: run.projectId, machineId: m.machineId });
  } else if (event.kind === "approval-outcome") {
    const pending = repo.get<FrameOf<"run-event">["payload"] & { status: string; expiresAt: string }>("remote_approval_projection", event.approvalId);
    if (!pending || pending.runId !== run.runId) fail(409, "stale-reference", "Approval waiter missing");
    // An unanswered question denied at or after its deadline resolved by expiry, which the projection says rather than a bare non-application.
    const expired = (pending.status === "waiting" || pending.status === "expired") && event.decision === "deny" && event.application === "not-applied" && Date.parse(pending.expiresAt) <= Date.parse(event.observedAt);
    repo.put("remote_approval_projection", event.approvalId, { ...pending, status: expired ? "expired" : event.application, decision: event.decision }, { runId: run.runId, sessionId: run.sessionId, projectId: run.projectId, machineId: m.machineId });
  }
  storeRunEvent(repo, m, run, event, { payloadDigest: canonicalDigest(raw), retained: true, ...(logBytes === undefined ? {} : { logBytes }) });
}
/**
 * Review r7 (RR-502): a machine released before its refusals carried their cause answers a refused queue removal with `not-applied` and
 * `recovery-required`. A removal's refusal is always a guard's, but the same answer also closes a command whose effect a crash left
 * unknown, so the slot is freed only on the machine's own recorded refusal of exactly this removal, which it publishes as an event.
 * The operation then fails with that cause. Every other kind, and a removal without that record, keeps the fence.
 */
function settleRefusedRemoval(repo: RemoteRepository, row: SessionRow, command: StoredCommand, p: ReceiptPayload): void {
  if (command.envelope.kind !== "remove-queue" || p.status !== "not-applied" || p.errorCode !== "recovery-required" || row.pending?.commandId !== p.commandId) return;
  const operation = repo.get<OperationRecord>("remote_operation", command.operationId), answer = validateControl("SessionOperationReceipt", operation?.response);
  if (!operation || !answer.ok || answer.value.kind !== "remove-queue" || answer.value.status !== "rejected") return;
  delete row.pending; delete row.pendingController; saveSession(repo, row);
  const code = answer.value.reason === "stale-version" ? "stale-version" : answer.value.reason === "busy" ? "session-busy" : "machine-rejected";
  operation.status = 409; operation.deliveryFailure = { error: { code, message: "The machine refused to remove this queue item; nothing was changed" } };
  repo.put("remote_operation", operation.id, operation);
}
/** A delivered command that expired unanswered left its operation in doubt; its late refusal ends that, whether or not the command held the session's slot. */
function settleExpiredRefusal(repo: RemoteRepository, command: StoredCommand, p: ReceiptPayload): void {
  if (command.status !== "unknown" && command.status !== "expired-unconfirmed") return;
  const operation = repo.get<OperationRecord>("remote_operation", command.operationId);
  if (!operation?.deliveryFailure || !["recovery-required", "command-expired"].includes(operation.deliveryFailure.error.code)) return;
  operation.deliveryFailure = { error: { code: p.errorCode === null || p.errorCode === "none" ? "machine-rejected" : p.errorCode, message: "The machine refused this operation; nothing was applied" } };
  repo.put("remote_operation", operation.id, operation);
}
/** The same for one that did apply: the operation reads its own response again. */
function settleExpiredApplication(repo: RemoteRepository, command: StoredCommand): void {
  if (command.status !== "unknown" && command.status !== "expired-unconfirmed") return;
  const operation = repo.get<OperationRecord>("remote_operation", command.operationId);
  if (!operation?.deliveryFailure || !["recovery-required", "command-expired"].includes(operation.deliveryFailure.error.code)) return;
  operation.status = 200; delete operation.deliveryFailure;
  repo.put("remote_operation", operation.id, operation);
}
/**
 * A session command the machine rejected before starting it fails its operation with the machine's own code, as an expired delivery
 * does. A FIFO admission of a queued item is the exception: its refusal does not reject the still-queued logical operation. A refused
 * answer to a card comes back as not applied, and its operation would otherwise wait for ever.
 */
function failRejectedDelivery(repo: RemoteRepository, command: StoredCommand, p: ReceiptPayload): void {
  if (p.status !== "rejected" && command.envelope.kind !== "confirm-command") return;
  if (repo.all<QueueRow>("remote_queue", { sessionId: p.sessionId }).some((queued) => queued.admissionCommandId === p.commandId)) return;
  const operation = repo.get<OperationRecord>("remote_operation", command.operationId);
  if (!operation || p.errorCode === null) return;
  operation.status = 409; operation.deliveryFailure = { error: { code: p.errorCode, message: "The machine refused this operation before starting it; nothing was applied" } };
  repo.put("remote_operation", operation.id, operation);
}
/**
 * The operator settled a command whose effect cannot be established. The machine reports it only once nothing applies the command any more
 * (its daemon is gone, or its host answered and is idle), and Hub authorizes no command it has a final receipt for. So the session's slot
 * is free, while the operation goes on reading that its effect is not known.
 */
function settleUnknownOutcome(repo: RemoteRepository, command: StoredCommand): void {
  const { commandId } = command.envelope, row = "target" in command.envelope ? repo.get<SessionRow>("remote_session", command.envelope.target.sessionId) : undefined;
  if (!row || (row.pending?.commandId !== commandId && row.pendingClosure?.commandId !== commandId)) return;
  if (row.pending?.commandId === commandId) { delete row.pending; delete row.pendingController; trustBaseline(row); }
  else { delete row.pendingClosure; row.closing = false; }
  saveSession(repo, row); endRefusedResume(repo, command);
  const operation = repo.get<OperationRecord>("remote_operation", command.operationId);
  if (!operation) return;
  operation.status = 409; operation.deliveryFailure = { error: { code: "recovery-required", message: "It is not known whether this operation was applied; the machine confirmed that it can no longer take effect" } };
  repo.put("remote_operation", operation.id, operation);
}
/**
 * A run whose command the machine refused before starting it never ran, and the machine sends no run-event for it: Hub ends it
 * here, frees its run capacity and fails its operation. A queued admission is ended by releaseQueuedAttempt first, so it is
 * past `dispatching` by now. A refusal that comes after the delivery expired ends the run just the same.
 */
function endRefusedRun(repo: RemoteRepository, command: StoredCommand, p: ReceiptPayload): void {
  if (p.status !== "rejected") return;
  const runId = commandRunId(command.envelope);
  const run = runId ? repo.get<RunRow>("remote_run", runId) : undefined;
  if (!run || run.commandId !== command.envelope.commandId || !unreportedRun(run)) return;
  endRun(repo, run, "rejected"); command.capacityReleased = true;
  failRejectedDelivery(repo, command, p);
}
/** A failed FIFO attempt is not a failure of the original queued message. */
function observeMessageReceipt(repo: RemoteRepository, command: StoredCommand, receipt: ReceiptPayload, updatedRun?: RunRow): "unproven" | undefined {
  if (command.envelope.kind !== "start-turn" && command.envelope.kind !== "submit-message") return;
  if (receipt.status !== "rejected" && receipt.status !== "not-applied" && receipt.status !== "unknown") return;
  const operation = repo.get<OperationRecord>("remote_operation", command.operationId);
  if (!operation?.messageDelivery || operation.messageDelivery.queueItemId ||
      operation.messageDelivery.status === "machine-started") return;
  const runId = commandRunId(command.envelope);
  const run = updatedRun ?? (runId ? repo.get<RunRow>("remote_run", runId) : undefined);
  // A generic not-applied from a run is also emitted when classifier cessation
  // is unknown. Require its exact terminal non-admission evidence first.
  const runRefused = run && run.commandId === command.envelope.commandId && !run.nativeIdentity &&
    (run.state === "failed" || run.state === "rejected");
  const rejected = receipt.status === "rejected" ||
    receipt.status === "not-applied" && knownNonApplication(receipt) && (!runId || runRefused);
  const unconfirmed = !rejected;
  const reason = unconfirmed ? "recovery-required" : receipt.errorCode ?? "machine-rejected";
  observeMessageDelivery(operation, { status: rejected ? "machine-rejected" : "unconfirmed", queued: false, reason });
  operation.status = 409;
  operation.deliveryFailure = { error: { code: reason, message: rejected
    ? "The machine refused the message before starting it" : "The machine has not confirmed whether the message started" } };
  repo.put("remote_operation", operation.id, operation);
  return unconfirmed ? "unproven" : undefined;
}

export function commandReceipt(repo: RemoteRepository, machine: MachineRecord, frame: FrameOf<"command-receipt"> | FrameOf<"session-command-receipt">,authorityValid?:(authority:StoredCommand["authority"],projectId:string)=>boolean): void {
  const p = frame.payload; const command = repo.get<StoredCommand>("remote_command", p.commandId);
  if (!command || command.machineId !== machine.machineId || p.hubSequence !== command.envelope.hubSequence) fail(403, "scope-denied", "Command receipt ownership denied");
  const checked = parseMachineFrame(JSON.stringify(frame), "machine-to-hub");
  const targetSession = "target" in command.envelope ? command.envelope.target.sessionId : command.envelope.sessionId;
  if (!checked.ok || p.sessionId !== targetSession || (frame.type === "command-receipt" && (command.frameType !== "command" || !("runId" in command.envelope) || frame.payload.runId !== command.envelope.runId))
    || (frame.type === "session-command-receipt" && command.frameType !== "session-command")) fail(409, "stale-reference", "Receipt target differs from immutable command");
  const digest = command.frameType === "command" && "runId" in command.envelope ? runCommandDigest(command.envelope) : "target" in command.envelope ? sessionCommandDigest(command.envelope) : null;
  if (digest !== command.envelope.commandDigest) fail(409, "payload-conflict", "Stored command integrity changed");
  const settled = frame.type === "session-command-receipt" && settledUnknownReceipt(frame.payload) && undecidedReceipt(command.receipt);
  if (command.receipt && !settled && canonicalDigest(command.receipt) !== canonicalDigest(p) && ["applied", "rejected", "not-applied"].includes((command.receipt as {status:string}).status)) fail(409, "payload-conflict", "Terminal command receipt changed");
  const message = observeMessageReceipt(repo, command, p);
  const stillQueued = releaseQueuedAttempt(repo,command,p,authorityValid?.(command.authority,command.projectId)===true);
  if (knownNonApplication(p) && !stillQueued && message !== "unproven") settleExpiredRefusal(repo, command, p);
  if (knownNonApplication(p) && command.status !== "admitted" && command.status !== "applied") {
    const row = repo.get<SessionRow>("remote_session", targetSession);
    if (row?.pending?.commandId === p.commandId) {
      // After a projection Hub could not record, the machine is ahead of Hub until its next one. Its refusal still applied nothing.
      const lagging = row.record.state === "recovery-required" && row.refusedEvents?.some((refusal) => refusal.kind === "session-state");
      // A refusal that changed nothing stays true while the session moves on, so one that arrives late (a lost connection resends it with the
      // version it observed) still settles its own slot. One ahead of the projection waits for the events it was read after.
      if (row.record.machineId !== machine.machineId || row.record.projectId !== command.projectId
        || (frame.type === "session-command-receipt" && frame.payload.observedSessionVersion > row.record.version && !lagging)) fail(409, "stale-reference", "Rejection is ahead of the applied session projection");
      delete row.pending; delete row.pendingController; if (command.status === "unknown") trustBaseline(row); saveSession(repo, row);
      if (frame.type === "session-command-receipt" && !stillQueued) failRejectedDelivery(repo, command, frame.payload);
      endRefusedResume(repo, command);
    }
  }
  const waiting = repo.get<SessionRow>("remote_session", targetSession); if (waiting) settleRefusedRemoval(repo, waiting, command, p);
  if(command.envelope.kind==='close-session'&&knownNonApplication(p)&&!command.domainAccepted){const row=repo.get<SessionRow>('remote_session',targetSession);if(row?.pendingClosure?.commandId===p.commandId){delete row.pendingClosure;row.closing=false;saveSession(repo,row);if(frame.type==='session-command-receipt')failRejectedDelivery(repo,command,frame.payload);}}
  if (command.envelope.kind === "answer-approval") {
    const question = repo.get<ApprovalRow>("remote_approval_projection", command.envelope.body.approvalId);
    if (question?.answer?.commandId === command.envelope.commandId && ["recorded", "delivered"].includes(question.status)) { question.status = p.status === "not-applied" || p.status === "rejected" ? "not-applied" : "delivered"; repo.put("remote_approval_projection", question.approvalId, question, { projectId: question.projectId, machineId: machine.machineId, sessionId: question.sessionId, runId: question.runId }); const affected = repo.get<RunRow>("remote_run", question.runId); if (affected) { affected.notificationVersion = (affected.notificationVersion ?? 0) + 1; repo.put("remote_run", affected.runId, affected, { projectId: affected.projectId, machineId: machine.machineId, sessionId: affected.sessionId, runId: affected.runId }); } }
  }
  if(p.status==='applied'&&frame.type==='session-command-receipt'){
    const row=repo.get<SessionRow>('remote_session',targetSession);
    // A lost answer comes after the machine's later events: a session that moved on since has the change too. One ahead of them waits.
    if(row?.pending?.commandId===p.commandId&&frame.payload.observedSessionVersion<=row.record.version&&applicationObserved(repo,row,{...command,receipt:p},row.record)){delete row.pending;delete row.pendingController;if(command.status==='unknown')trustBaseline(row);saveSession(repo,row);}
    if(row&&frame.payload.observedSessionVersion<=row.record.version)settleExpiredApplication(repo,command);
  }
  // An answered approval or a cancel holds no slot and changes no session version.
  if(p.status==='applied'&&frame.type==='command-receipt')settleExpiredApplication(repo,command);
  endRefusedRun(repo, command, p);
  if (frame.type === "session-command-receipt" && settledUnknownReceipt(frame.payload)) settleUnknownOutcome(repo, command);
  // The session's own events may have ended the command already: the machine's earlier word that it accepted it takes nothing back.
  const over = ["applied", "rejected", "not-applied"].includes(command.status) && ["received", "admitted", "unknown"].includes(p.status);
  command.receipt = p; if (!over) command.status = p.status; delete command.unanswered; repo.put("remote_command", p.commandId, command, { machineId: machine.machineId, projectId: command.projectId, sessionId: targetSession, ...("runId" in command.envelope ? { runId: command.envelope.runId } : {}), seq: p.hubSequence });
}

function terminalConflict(repo:RemoteRepository,m:MachineRecord,run:RunRow,event:FrameOf<'run-event'>['payload']):{error:'recovery-required'} {
 run.incident='incompatible-late-terminal';run.notificationVersion=(run.notificationVersion??0)+1;repo.put('remote_run',run.runId,run);
 const id=canonicalDigest(['terminal-incident',run.runId,run.lastLocalSeq,event.localSeq]);
 if(!repo.get('remote_operation',id))repo.put('remote_operation',id,{id,key:id,actorId:`machine:${m.machineId}`,sessionDigest:'',projectId:run.projectId,sessionId:run.sessionId,payloadDigest:canonicalDigest(event),request:{runId:run.runId,localSeq:event.localSeq,kind:event.kind,observedAt:event.observedAt},kind:'remote-run-incident',status:409,response:{error:{code:'recovery-required',message:'Incompatible late terminal observation retained; original terminal state preserved'}}} satisfies OperationRecord,{projectId:run.projectId,machineId:m.machineId,sessionId:run.sessionId,runId:run.runId});
 return {error:'recovery-required'};
}

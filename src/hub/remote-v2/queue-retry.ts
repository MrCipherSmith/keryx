import {canonicalDigest,type Control} from '../../remote-control/protocol';
import type {RemoteRepository} from './storage';
import type {StoredCommand,QueueRow,RunRow,SessionRow,OperationRecord} from './model';
import {knownNonApplication,type ReceiptPayload} from './command-status';
import {commandRunId,saveSession,trustBaseline,unreportedRun} from './guards';
import {observeMessageDelivery} from './message-delivery';
/**
 * Refusals whose cause clears by itself. Everything else needs a person: the holder's authority, the machine's local policy, the checkout,
 * or the item itself has to change first.
 */
const CLEARS_BY_ITSELF:ReadonlySet<string>=new Set(['command-expired','machine-offline','machine-busy','quota-exceeded','session-busy','stale-version','stale-reference']);
/**
 * Review r8: the one decision after an admission of a queued item is refused, the same for a message, a configuration change and a command,
 * wherever it was refused:
 * - `again`: the cause clears by itself. The same item is sent again after a pause, and everything behind it waits its turn;
 * - `over`: the machine ended the item (its `queue-changed` event said so before this receipt). Its operation has its answer; the next one goes;
 * - `person`: the item stays, its operation reads the refusal, and it is removed, or a message is edited, before anything is sent again.
 * The machine's queue still holds an item it did not end, so Hub never ends one by itself.
 */
export function admissionOutcome(item:Pick<Control['QueueItem'],'kind'|'state'>,code:string):'again'|'over'|'person'{
 if(item.state!=='queued'&&item.state!=='suspended')return 'over';
 return item.state==='queued'&&CLEARS_BY_ITSELF.has(code)?'again':'person';
}
const RETRY_MS=5000,RETRY_LIMIT_MS=300_000;
/** Gives a refused admission's claim back. Each next delivery waits twice as long as the one before, so a refusal that repeats is never a tight loop. */
function requeue(repo:RemoteRepository,queued:QueueRow):void{
 const retries=queued.retries??0;
 delete queued.admissionCommandId;queued.retries=retries+1;queued.retryAfter=Date.now()+Math.min(RETRY_MS*2**retries,RETRY_LIMIT_MS);
 repo.put('remote_queue',queued.item.queueItemId,queued,{sessionId:queued.sessionId,projectId:queued.projectId,machineId:queued.machineId,seq:queued.item.position});
}
const putOperation=(repo:RemoteRepository,operation:OperationRecord)=>repo.put('remote_operation',operation.id,operation,{projectId:operation.projectId,sessionId:operation.sessionId});
/** The queued operation reads as it did before the admission was sent; the refusal was the delivery's, not its own. */
export function restoreQueued(repo:RemoteRepository,operation:OperationRecord,queued:Pick<QueueRow,'admissionReceipt'>):void{
 if(queued.admissionReceipt===undefined)return;
 operation.response=queued.admissionReceipt;operation.status=200;delete operation.deliveryFailure;observeMessageDelivery(operation,{reason:null});putOperation(repo,operation);
}
/** The item stays queued on the machine and nothing sends it again by itself: its operation says so, with the cause. The ended claim keeps the drain off it. */
function failQueued(repo:RemoteRepository,operation:OperationRecord,code:string):void{
 operation.status=409;operation.deliveryFailure={error:{code,message:'The machine refused to start this queued item; nothing was started. It is not sent again by itself: remove it, or edit a message to send it again'}};
 observeMessageDelivery(operation,{reason:code});putOperation(repo,operation);
}
const claimedBy=(repo:RemoteRepository,command:StoredCommand,sessionId:string)=>repo.all<QueueRow>('remote_queue',{sessionId}).find(q=>q.admissionCommandId===command.envelope.commandId&&q.item.operationId===command.operationId&&q.machineId===command.machineId&&q.projectId===command.projectId);
/** Review r7: an admission that expired before it was ever sent leaves its item queued and free for the next delivery. */
export function requeueUndelivered(repo:RemoteRepository,row:SessionRow,command:StoredCommand):void{
 const queued=claimedBy(repo,command,row.record.sessionId),operation=queued&&repo.get<OperationRecord>('remote_operation',command.operationId);
 if(!queued||!operation||queued.admissionReceipt===undefined||admissionOutcome(queued.item,'command-expired')!=='again')return;
 restoreQueued(repo,operation,queued);requeue(repo,queued);
}
/** The run a refused admission reserved never became a turn: it ends and its capacity is free. False when anything says it may have started. */
function endRefusedAdmission(repo:RemoteRepository,command:StoredCommand,row:SessionRow,runId:string):boolean{
 const run=repo.get<RunRow>('remote_run',runId);
 if(!run||run.commandId!==command.envelope.commandId||run.nativeIdentity||row.record.activeRunId===runId||repo.hasAdmittedTurn(runId)||!(unreportedRun(run)||['received','starting','rejected','failed'].includes(run.state)))return false;
 // Starting included real preparation/classifier activity. Preserve that fact
 // and its usage; never widen the run graph to starting -> rejected.
 const terminal=run.state==='starting'||run.state==='failed'?'failed':'rejected';
 if(run.state!==terminal){run.state=terminal;run.version++;run.notificationVersion=(run.notificationVersion??0)+1;}
 run.terminalAt??=new Date().toISOString();repo.put('remote_run',runId,run);repo.releaseRunCapacity(runId);
 return true;
}
/** The refused attempt has not answered the operation: it still reads as the item's enqueue left it, or as the admission Hub sent for it. */
function unanswered(operation:OperationRecord,queued:QueueRow):boolean{
 const status=(operation.response as {status?:string}|undefined)?.status;
 return status==='queued'||status==='admitted'||canonicalDigest(operation.response)===canonicalDigest(queued.admissionReceipt);
}
/** A refused admission of a queued item: its run ends, and `admissionOutcome` says what becomes of the item. True when it was one and is settled here. */
export function releaseQueuedAttempt(repo:RemoteRepository,command:StoredCommand,receipt:ReceiptPayload,currentAuthority:boolean):boolean{
 if(!knownNonApplication(receipt))return false;
 const envelope=command.envelope,sessionId='target' in envelope?envelope.target.sessionId:envelope.sessionId,runId=commandRunId(envelope);
 const row=repo.get<SessionRow>('remote_session',sessionId),queued=claimedBy(repo,command,sessionId),operation=repo.get<OperationRecord>('remote_operation',command.operationId);
 const code=receipt.errorCode===null||receipt.errorCode==='none'?'machine-rejected':receipt.errorCode;
 if(!row||!queued||!operation||queued.admissionReceipt===undefined||operation.payloadDigest!==queued.payloadDigest)return false;
 const outcome=admissionOutcome(queued.item,code);
 if(outcome==='over'||(runId!==undefined&&!endRefusedAdmission(repo,command,row,runId)))return false;
 if(unanswered(operation,queued)){
  // A suspended item already says that a person has to act; its operation is replaced by the reauthorization, not failed here.
  if(outcome==='again'&&currentAuthority){restoreQueued(repo,operation,queued);requeue(repo,queued);}
  else if(queued.item.state==='suspended')restoreQueued(repo,operation,queued);
  else failQueued(repo,operation,outcome==='again'?'forbidden':code);
 }
 if(runId!==undefined&&row.pending?.commandId===envelope.commandId){delete row.pending;delete row.pendingController;if(command.status==='unknown')trustBaseline(row);saveSession(repo,row);}
 return true;
}

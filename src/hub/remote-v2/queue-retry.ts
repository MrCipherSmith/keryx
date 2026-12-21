import {canonicalDigest,type FrameOf} from '../../remote-control/protocol';
import type {RemoteRepository} from './storage';
import type {StoredCommand,QueueRow,SessionRow,RunRow,OperationRecord} from './model';
import {saveSession,trustBaseline,unreportedRun} from './guards';
const knownRefusals=new Set(['command-expired','machine-offline','stale-reference','unauthorized','forbidden','scope-denied','stale-version','controller-conflict','controller-expired','setup-required','checkout-dirty','machine-busy','workspace-conflict','stale-catalogue','invalid-arguments','unknown-command','ad-hoc-forbidden','session-busy','session-closed','payload-conflict']);
/** Refusals that clear by themselves: the same item is delivered again. Any other one needs a person, or a change of the item. */
const passing=new Set(['command-expired','machine-offline','stale-reference','stale-version','session-busy']);
const RETRY_MS=5000,RETRY_LIMIT_MS=300_000;
/**
 * Gives a refused admission's claim back. Each next delivery waits twice as long as the one before, so a refusal that repeats is never a
 * tight loop. `untilChange` waits for the session to report something new as well.
 */
function requeue(repo:RemoteRepository,row:SessionRow,queued:QueueRow,untilChange:boolean):void{
 const retries=queued.retries??0;
 delete queued.admissionCommandId;delete queued.retryAfterSessionCursor;queued.retries=retries+1;queued.retryAfter=Date.now()+Math.min(RETRY_MS*2**retries,RETRY_LIMIT_MS);
 if(untilChange)queued.retryAfterSessionCursor=row.record.sessionEventCursor;
 repo.put('remote_queue',queued.item.queueItemId,queued,{sessionId:queued.sessionId,projectId:queued.projectId,machineId:queued.machineId,seq:queued.item.position});
}
/** The queued operation reads as it did before the admission was sent; the refusal was the delivery's, not its own. */
function restoreQueued(repo:RemoteRepository,operation:OperationRecord,queued:QueueRow):void{
 operation.response=queued.admissionReceipt;operation.status=200;delete operation.deliveryFailure;repo.put('remote_operation',operation.id,operation,{projectId:operation.projectId,sessionId:operation.sessionId});
}
const claimedBy=(repo:RemoteRepository,command:StoredCommand,sessionId:string)=>repo.all<QueueRow>('remote_queue',{sessionId}).find(q=>q.admissionCommandId===command.envelope.commandId&&q.item.operationId===command.operationId&&q.machineId===command.machineId&&q.projectId===command.projectId);
/** Whether the item may go out again as it was accepted: the same live holder, configuration and policy. */
function stillDeliverable(row:SessionRow,command:StoredCommand,queued:QueueRow,expectedController:unknown):boolean{
 const lease=row.record.controller;
 return queued.item.state==='queued'&&lease?.state==='held'&&lease.actorId===command.authority.actor.id&&lease.controllerLeaseId===queued.controller.controllerLeaseId&&lease.version===queued.controller.expectedControllerVersion&&Date.parse(lease.expiresAt)>Date.now()
  &&row.record.config.configVersion===queued.item.expectedConfigVersion&&row.record.config.policyDigest===command.policyDigest&&canonicalDigest(expectedController)===canonicalDigest(queued.controller);
}
/** Review r7: an admission that expired before it was ever sent leaves its item queued and free for the next delivery. */
export function requeueUndelivered(repo:RemoteRepository,row:SessionRow,command:StoredCommand):void{
 const queued=claimedBy(repo,command,row.record.sessionId),operation=queued&&repo.get<OperationRecord>('remote_operation',command.operationId);
 if(!queued||!operation||queued.item.state!=='queued'||queued.admissionReceipt===undefined)return;
 restoreQueued(repo,operation,queued);requeue(repo,row,queued,false);
}
/** Review r7: a queued configuration change whose admission was refused by a guard is still queued, so its claim is given back like a run's. */
function releaseQueuedConfig(repo:RemoteRepository,command:StoredCommand,errorCode:string,currentAuthority:boolean):boolean{
 const envelope=command.envelope;if(envelope.kind!=='change-config')return false;
 const row=repo.get<SessionRow>('remote_session',envelope.target.sessionId),queued=claimedBy(repo,command,envelope.target.sessionId),operation=repo.get<OperationRecord>('remote_operation',command.operationId);
 if(!row||!queued||!operation||queued.item.state!=='queued'||queued.admissionReceipt===undefined||canonicalDigest(operation.response)!==canonicalDigest(queued.admissionReceipt))return false;
 restoreQueued(repo,operation,queued);
 if(currentAuthority&&passing.has(errorCode)&&stillDeliverable(row,command,queued,envelope.body.controller))requeue(repo,row,queued,false);
 return true;
}
/** A delivery refusal does not reject the already queued logical operation. */
export function releaseQueuedAttempt(repo:RemoteRepository,command:StoredCommand,frame:FrameOf<'command-receipt'>|FrameOf<'session-command-receipt'>,currentAuthority:boolean):boolean{
 const receipt=frame.payload;
 if(!['not-applied','rejected'].includes(receipt.status)||receipt.errorCode===null||!knownRefusals.has(receipt.errorCode))return false;
 const envelope=command.envelope;
 const runId='target' in envelope?(envelope.target.scope==='run'?envelope.target.runId:undefined):envelope.kind==='start-turn'?envelope.runId:undefined;
 const sessionId='target' in envelope?envelope.target.sessionId:envelope.sessionId;
 if(!runId)return releaseQueuedConfig(repo,command,receipt.errorCode,currentAuthority);
 const row=repo.get<SessionRow>('remote_session',sessionId),run=repo.get<RunRow>('remote_run',runId);
 const queued=repo.all<QueueRow>('remote_queue',{sessionId}).find(q=>q.admissionCommandId===envelope.commandId);
 if(!row||!run||!queued||!['queued','suspended'].includes(queued.item.state)||queued.item.operationId!==command.operationId||queued.machineId!==command.machineId||queued.projectId!==command.projectId||run.commandId!==envelope.commandId||run.nativeIdentity||row.record.activeRunId===runId||repo.hasAdmittedTurn(runId)||!(unreportedRun(run)||['received','starting','rejected','failed'].includes(run.state))||queued.admissionReceipt===undefined)return false;
 const operation=repo.get<OperationRecord>('remote_operation',command.operationId);
 if(!operation||operation.payloadDigest!==queued.payloadDigest)return false;
 // Starting included real preparation/classifier activity. Preserve that fact
 // and its usage; never widen the run graph to starting -> rejected.
 const terminal=run.state==='starting'||run.state==='failed'?'failed':'rejected';
 if(run.state!==terminal){run.state=terminal;run.version++;run.notificationVersion=(run.notificationVersion??0)+1;}
 run.terminalAt??=new Date().toISOString();repo.put('remote_run',runId,run);repo.releaseRunCapacity(runId);
 const status=(operation.response as {status?:string}|undefined)?.status;
 const logicalStillQueued=status==='queued'||status==='admitted';
 if(logicalStillQueued)restoreQueued(repo,operation,queued);
 const expectedController='target' in envelope&&envelope.kind==='invoke-command'?envelope.body.controller:'controller' in envelope?envelope.controller:null;
 // A refusal of the pins the session still has repeats until something changes. One of pins it has moved past waits for the pause alone.
 const pinned='target' in envelope?envelope.target.expectedSessionVersion:envelope.expectedSessionVersion;
 if(logicalStillQueued&&currentAuthority&&passing.has(receipt.errorCode)&&stillDeliverable(row,command,queued,expectedController))requeue(repo,row,queued,receipt.errorCode!=='session-busy'&&pinned===row.record.version);
 // A nonretryable holder/policy/role refusal retains the queue fence until an
 // actual suspended event and an explicit new human reauthorization.
 if(row.pending?.commandId===envelope.commandId){delete row.pending;delete row.pendingController;if(command.status==='unknown')trustBaseline(row);}
 saveSession(repo,row);return true;
}

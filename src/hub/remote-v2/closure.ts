import {validateControl,type Control} from '../../remote-control/protocol';
import {fail} from '../domain';
import {saveSession} from './guards';
import type {RemoteRepository} from './storage';
import type {RunRow,SessionRow,StoredCommand,OperationRecord} from './model';
import {endRun} from './guards';
import type {CommandConfirmationRow} from './config';
/** A close intent stays distinct from an ordinary CAS delivery or its projection. */
export function observeClosureReceipt(repo:RemoteRepository,row:SessionRow,operation:OperationRecord,receipt:Control['SessionOperationReceipt']):boolean{
 if(row.pendingClosure?.operationId!==operation.id)return false;
 const command=repo.get<StoredCommand>('remote_command',row.pendingClosure.commandId);
 if(!command||command.envelope.kind!=='close-session'||command.operationId!==operation.id||command.projectId!==row.record.projectId||command.machineId!==row.record.machineId||command.envelope.target.sessionId!==row.record.sessionId||receipt.kind!=='close-session'||receipt.sessionId!==row.record.sessionId)fail(409,'stale-reference','Close receipt differs from exact pending closure');
 if(receipt.session&&(receipt.session.machineId!==row.record.machineId||receipt.session.projectId!==row.record.projectId||receipt.session.checkoutId!==row.record.checkoutId||receipt.session.sessionId!==row.record.sessionId||receipt.session.agentProfileId!==row.record.agentProfileId))fail(403,'scope-denied','Close snapshot ownership differs');
 const normalized={...receipt,operationId:operation.id};row.pendingClosure.receipt=normalized;
 if(receipt.status==='pending'||receipt.status==='recovery-required'||receipt.status==='rejected'){
  operation.response=normalized;operation.status=200;delete operation.deliveryFailure;repo.put('remote_operation',operation.id,operation);
  if(receipt.status==='rejected'){delete row.pendingClosure;row.closing=false;}
 }
 command.domainAccepted=receipt.status!=='rejected';command.status=receipt.status==='recovery-required'?'unknown':receipt.status==='rejected'?'rejected':'admitted';if(receipt.status==='rejected')command.capacityReleased=true;repo.put('remote_command',command.envelope.commandId,command);
 return true;
}
/**
 * Ends the runs Hub reserved that the machine closed without ever starting. Two kinds are known not to have started: a command that waits
 * for a person's answer, since the machine asks before any effect and the host that asked is closed, and a start the machine refused, which
 * Hub had already given up as unknown when the refusal came. Any other unresolved run still holds the close back.
 */
export function endUnstartedRuns(repo:RemoteRepository,sessionId:string):void{
 if(repo.unresolvedSessionRuns(sessionId)===0)return;
 for(const run of repo.all<RunRow>('remote_run',{sessionId})){
  if(!['dispatching','unknown'].includes(run.state)||run.nativeIdentity)continue;
  const command=repo.get<StoredCommand>('remote_command',run.commandId),operation=command&&repo.get<OperationRecord>('remote_operation',command.operationId);
  if(!command||!operation)continue;
  const waiting=validateControl('CommandOutcome',operation.response),refused=command.status==='rejected'&&run.lastLocalSeq===0;
  if(!refused&&!(run.state==='dispatching'&&waiting.ok&&waiting.value.status==='confirmation-required')||repo.hasAdmittedTurn(run.runId))continue;
  if(!refused&&waiting.ok){
   const card=waiting.value.confirmationId===null?undefined:repo.get<CommandConfirmationRow>('remote_confirmation',waiting.value.confirmationId);
   if(card){card.consumed=true;repo.put('remote_confirmation',card.card.confirmationId,card);}
   operation.response={...waiting.value,status:'rejected',confirmationId:null,confirmation:null,errorCode:'forbidden'};repo.put('remote_operation',operation.id,operation);
   command.status='rejected';repo.put('remote_command',run.commandId,command);
  }
  endRun(repo,run,'rejected');
 }
}
export function settleClosure(repo:RemoteRepository,row:SessionRow):void{
 const pending=row.pendingClosure;
 if(pending&&row.record.state==='closed'){
  const parsed=validateControl('SessionOperationReceipt',pending.receipt);
  if(parsed.ok&&parsed.value.kind==='close-session'&&parsed.value.status==='applied'&&parsed.value.sessionId===row.record.sessionId&&parsed.value.observedSessionVersion<=row.record.version&&repo.unresolvedSessionRuns(row.record.sessionId)===0){
   const command=repo.get<StoredCommand>('remote_command',pending.commandId),operation=repo.get<OperationRecord>('remote_operation',pending.operationId);
   if(!command||command.envelope.kind!=='close-session'||!operation||command.operationId!==operation.id)fail(409,'recovery-required','Pending close identity missing');
   operation.response={...parsed.value,operationId:operation.id};operation.status=200;delete operation.deliveryFailure;repo.put('remote_operation',operation.id,operation);command.status='applied';command.capacityReleased=true;repo.put('remote_command',pending.commandId,command);row.lastCloseOperationId=operation.id;delete row.pendingClosure;
  }
 }
 if(row.resumingOperationId&&row.record.state==='idle'){
  const operation=repo.get<OperationRecord>('remote_operation',row.resumingOperationId);const receipt=validateControl('SessionOperationReceipt',operation?.response);
  if(receipt.ok&&receipt.value.kind==='resume-session'&&receipt.value.status==='applied'&&receipt.value.sessionId===row.record.sessionId&&receipt.value.observedSessionVersion<=row.record.version){row.closing=false;delete row.resumingOperationId;}
 }
}
/** A resume that can no longer apply does not mark its target as resuming: a shared shell may use the checkout again. */
export function endRefusedResume(repo:RemoteRepository,command:StoredCommand):void{
 const envelope=command.envelope;if(!('target' in envelope))return;
 const args=envelope.kind==='invoke-command'&&envelope.body.commandName==='sessions.resume'?envelope.body.arguments:undefined;
 const targetId=envelope.kind==='resume-session'?envelope.target.sessionId:args&&typeof args==='object'&&!Array.isArray(args)?args.sessionId:undefined;
 const target=typeof targetId==='string'?repo.get<SessionRow>('remote_session',targetId):undefined;
 if(target?.resumingOperationId!==command.operationId)return;
 delete target.resumingOperationId;saveSession(repo,target);
}
export function resumeProved(repo:RemoteRepository,row:SessionRow):void{
 if(row.record.state==='closed'&&(!row.closedProof||row.pendingClosure||repo.unresolvedSessionRuns(row.record.sessionId)>0))fail(409,'recovery-required','Closed conversation needs actual prior cessation and current native reconciliation');
}

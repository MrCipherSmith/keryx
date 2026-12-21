import { observeMessageDelivery } from "./message-delivery";
import {commandRunId,saveSession} from './guards';
import {endRefusedResume} from './closure';
import {requeueUndelivered} from './queue-retry';
import type {RemoteRepository} from "./storage";
import type {OperationRecord,RunRow,SessionRow,StoredCommand} from "./model";
/**
 * A delivered command that expired without a final answer. Hub asks the machine about it again, once per connection, by sending the same
 * immutable envelope. That can only bring an answer, never an effect: the machine's ledger answers a command it has decided with the
 * receipt it recorded, it refuses one past its deadline before any effect, and no effect starts without an authorization that Hub
 * refuses for an expired command. So neither the author's present authority nor the present inventory matters here.
 */
export function unanswered(command:StoredCommand):boolean {
 return command.deliveredAt!==undefined&&!command.domainAccepted&&(command.status==='unknown'||command.status==='expired-unconfirmed');
}
/** Start expiry never asserts that an unobserved local process stopped. */
export function expirePendingCommands(repo:RemoteRepository,now=Date.now()):{projectId:string;sessionId:string;runId?:string}[] {
 const changes:{projectId:string;sessionId:string;runId?:string}[]=[];
 for(const command of repo.expiringCommands<StoredCommand>(now)) {
  if(!['pending','received','admitted'].includes(command.status)||command.capacityReleased)continue;
  // A when-idle close the machine admitted waits for the current turn's boundary: its outcome is the machine's boundary receipt, never the delivery TTL.
  if(command.envelope.kind==='close-session'&&command.status==='admitted'&&command.domainAccepted===true)continue;
  const control=command.capacity==='cancel'||command.capacity==='denial'||command.envelope.kind==='cancel-run';
  if((command.status!=='pending'&&!control)||Date.parse(command.envelope.expiresAt)>now)continue;
  const uncertain=command.deliveredAt!==undefined;
  command.status=control?'expired-unconfirmed':uncertain?"unknown":"not-applied";if(control)command.capacityReleased=true;
  repo.put("remote_command",command.envelope.commandId,command);
  const operation=repo.get<OperationRecord>("remote_operation",command.operationId);
  if(operation){operation.status=409;operation.deliveryFailure={error:{code:control?"command-expired":uncertain?"recovery-required":"command-expired",message:control?"Control delivery expired; application and cessation remain unconfirmed":uncertain?"Delivered operation has no native admission proof; reconcile local ownership":"Operation expired before delivery"}};if(!operation.messageDelivery?.queueItemId)observeMessageDelivery(operation,{status:uncertain?"unconfirmed":"not-delivered",queued:false,reason:operation.deliveryFailure.error.code});repo.put("remote_operation",operation.id,operation);}
  const envelope=command.envelope,sessionId="target" in envelope?envelope.target.sessionId:envelope.sessionId;
  const row=repo.get<SessionRow>("remote_session",sessionId);
  if(row&&control&&!uncertain&&row.pendingClosure?.commandId===envelope.commandId){delete row.pendingClosure;row.closing=false;}
  if(row&&!uncertain&&!control)requeueUndelivered(repo,row,command);
  if(row){if(row.pending?.commandId===envelope.commandId){if(uncertain&&!control)row.baselineVerified=false;else{delete row.pending;delete row.pendingController;}}saveSession(repo,row);}
  if(!uncertain)endRefusedResume(repo,command);
  const runId=commandRunId(envelope);
  changes.push({projectId:command.projectId,sessionId,...(runId?{runId}:{})});
  const run=runId&&repo.get<RunRow>("remote_run",runId);
  if(run&&run.commandId===envelope.commandId&&run.state==="dispatching"){run.state=uncertain?"unknown":"rejected";run.version++;run.notificationVersion=(run.notificationVersion??0)+1;run.observedAt=new Date(now).toISOString();if(!uncertain)run.terminalAt=run.observedAt;repo.put("remote_run",run.runId,run);}
 }
 return changes;
}

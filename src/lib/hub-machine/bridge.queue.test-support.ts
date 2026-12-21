import {Database} from 'bun:sqlite';
import {join} from 'node:path';
import {gated,wait,type bridgeHarness,type Machine,type Session} from './bridge.test-support';
import {success,hubSessionPending} from '../../hub/remote-v2/fixture.test-support';
import type {Control} from '../../remote-control/protocol';
import type {NativeCommandContribution} from '../../session/commands/handlers';
import type {SessionHostPort} from '../../session/host-types';
import type {GrantApplication} from './client';
import type {MachineLedger} from './ledger';
import type {MachineExecutionPool} from './pool';

export type Lease=Control['ControllerLease'];
export type HubCommand={envelope:{kind:string;hubSequence:number;commandId:string};status:string;operationId:string;receipt?:{status:string;errorCode:string|null}};
/** The bridge's own collaborators, so a test can change when something happens or make one real request fail; what is decided on it is never replaced. */
export type Internals={hosted:Map<string,{host:SessionHostPort}>;runs:Map<string,{terminal?:unknown;nonAdmission?:unknown;nativeIdentity?:unknown}>;ledger:MachineLedger;pool:MachineExecutionPool;options:{decisionTtlMs?:number};ready:boolean;connected:boolean;
 send(frame:{type:string;payload:unknown}):void;connection:{request(route:string,...rest:unknown[]):Promise<unknown>;authorization(...a:unknown[]):Promise<GrantApplication>;socket:{close():void}}};
export const internals=(m:Pick<Machine,'bridge'>)=>m.bridge as unknown as Internals;
export const hostOf=(m:Pick<Machine,'bridge'>,s:Session)=>internals(m).hosted.get(s.sessionId)!.host;
export const hostIdle=(m:Pick<Machine,'bridge'>,s:Session)=>wait(()=>hostOf(m,s).inspect(),v=>v.state==='idle');
/** Retries a mutation that re-reads its pins while Hub still applies the previous accepted operation or a version moved under it. */
export async function settled(attempt:()=>Promise<Response>){let response!:Response;await wait(async()=>{response=await attempt();if(response.status!==409)return true;const body=await response.clone().json() as {error:{code:string;message:string}};return body.error.code!=='stale-version'&&!body.error.message.includes('waiting for machine application');},v=>v);return response;}
export const errorOf=async(r:Response)=>((await r.json()) as {error:{code:string}}).error.code;
export const operationId=async(r:Response)=>(await success<{operationId:string}>(r)).operationId;
export async function putConfig(s:Session,lease:Lease,over:Record<string,unknown>={}){const c=await s.read();return s.post('/config',{expectedSessionVersion:c.version,expectedConfigVersion:c.config.configVersion,controller:s.binding(lease),baselineCandidateId:c.config.baselineCandidateId,reasoningEffort:c.config.reasoningEffort,routing:c.config.routing,busyPolicy:'reject',...over},undefined,'PUT');}
async function pins(s:Session,lease:Lease,queueItemId:string){const c=await s.read();const p=await s.queue();const it=p.items.find(i=>i.queueItemId===queueItemId)!;return {expectedSessionVersion:c.version,controller:s.binding(lease),expectedQueueVersion:p.queueVersion,expectedItemVersion:it.version,queueItemId};}
export const remove=async(s:Session,lease:Lease,id:string)=>s.post(`/queue/${id}`,await pins(s,lease,id),undefined,'DELETE');
export const edit=async(s:Session,lease:Lease,id:string)=>s.post(`/queue/${id}`,{...await pins(s,lease,id),text:'Edited text'},undefined,'PATCH');
export const reauthorize=async(s:Session,lease:Lease,item:Control['QueueItem'],profileConsentVersion=1)=>{const c=await s.read();return s.post(`/queue/${item.queueItemId}/reauthorize`,{...await pins(s,lease,item.queueItemId),originalOperationId:item.operationId,expectedConfigVersion:c.config.configVersion,association:{mode:'ad-hoc',profileConsentVersion}});};
export async function takeover(s:Session,lease:Lease){const released=await success<Control['ControllerReceipt']>(await settled(async()=>{const c=await s.read();return s.post('/controller/release',{expectedSessionVersion:c.version,controller:s.binding(lease)});}));await wait(s.read,v=>v.controller?.state==='released');return (await s.claim(60,'takeover',{previousReleaseReceiptId:released.receiptId})).lease;}
/** The queue as the operator sees it, removed items left out. */
export const queueStates=async(s:Session)=>(await s.queue()).items.filter(i=>i.state!=='removed').sort((a,b)=>a.position-b.position).map(i=>[i.kind,i.state]);
/** A workspace command that may wait for the idle boundary; it records each actual execution. */
export function workspaceCommand(log:string[],confirmation:'none'|'human'):NativeCommandContribution{return {entry:{commandName:'risk',summary:'Queued workspace fixture',handlerId:'native.fixture.risk',inputSchema:{type:'object',additionalProperties:false,properties:{},required:[]},resultSchema:{type:'string',maxLength:32768},mutationClass:'workspace',states:['idle'],busyPolicy:'queue-at-idle',confirmation,availability:'available',reason:'explicit-test-fixture'},async execute(){log.push('command');return {actual:true};}};}
/** The bridge's entries of runs that never ended: one left behind answers every later turn `machine-busy`. */
export const openRuns=(m:Pick<Machine,'bridge'>)=>[...internals(m).runs.values()].filter(run=>!run.terminal&&!run.nonAdmission).length;

/** The same through one test file's Hub. */
export function queueHarness(h:ReturnType<typeof bridgeHarness>){
 const held=(s:Session)=>hubSessionPending(h.hub().dataDir,s.sessionId);
 const free=(s:Session)=>wait(async()=>held(s),v=>v===false);
 const commands=async(kind:string)=>(await h.hubCommands() as unknown as HubCommand[]).filter(c=>c.envelope.kind===kind).sort((a,b)=>a.envelope.hubSequence-b.envelope.hubSequence);
 const answered=async(kind:string,n=1)=>(await wait(()=>commands(kind),v=>v.filter(c=>c.receipt).length>=n)).filter(c=>c.receipt).at(-1)!;
 /** The operation as the panel reads it: its response, or the error it failed with. */
 const shown=async(s:Session,id:string)=>{const r=await h.hub().call(`${s.path}/operations/${id}`,{cookie:h.hub().cookie});return {http:r.status,body:await r.json() as {status?:string;reason?:string;errorCode?:string;error?:{code:string;message:string}}};};
 /** A running turn held until `open`, with the slot free. */
 async function busy(m:Machine,s:Session,lease:Lease){const open=gated(m.provider);const turn=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,'Busy until released')));await s.waitRun(turn.runId!,v=>v.state==='running');await free(s);return {open,runId:turn.runId!};}
 /** Runs `act` after the real Hub authorized the first delivery of `kind` and before the host applies it. Only the timing is injected. */
 function beforeHostApplies(m:Machine,kind:string,act:()=>Promise<void>|void,nth=1){
  const connection=internals(m).connection,original=connection.authorization.bind(connection);let done=false;
  connection.authorization=async(...a)=>{const grant=await original(...a);const all=await commands(kind);if(!done&&all.length>=nth&&all.some(c=>c.envelope.commandId===a[0])){done=true;await act();}return grant;};
 }
 /** Renews the held lease, as an open panel does: an ordinary new session event, at which Hub looks at the queue again. */
 async function renew(s:Session,lease:Lease){await success(await settled(async()=>{const c=await s.read();return s.post('/controller/renew',{expectedSessionVersion:c.version,expectedControllerVersion:c.controller!.version,controllerLeaseId:lease.controllerLeaseId,requestedLeaseSeconds:60,mode:'renew'});}));}
 /** Ends the pause before the next delivery of a refused item, then an ordinary event makes Hub look at the queue. */
 async function afterThePause(s:Session,lease:Lease){
  const db=new Database(join(h.hub().dataDir,'hub.sqlite'));
  try{db.exec('PRAGMA busy_timeout=5000');db.query("UPDATE remote_queue SET body=json_set(body,'$.retryAfter',1) WHERE sessionId=? AND json_extract(body,'$.retryAfter') IS NOT NULL").run(s.sessionId);}finally{db.close();}
  await renew(s,lease);
 }
 return {held,free,commands,answered,shown,busy,beforeHostApplies,renew,afterThePause};
}

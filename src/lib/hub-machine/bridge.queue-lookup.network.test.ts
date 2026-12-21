import {expect,test} from 'bun:test';
import {bridgeHarness,gated,wait,type Machine,type Session} from './bridge.test-support';
import {okReply} from '../../commands/agent.test-helpers';
import {success,hubSessionPending} from '../../hub/remote-v2/fixture.test-support';
import type {Control} from '../../remote-control/protocol';

/** Flow 561, through the real Hub, MachineBridge and native host: queued work is found however many items the session queued before it. */
type Lease=Control['ControllerLease'];
type Row={item:Control['QueueItem']};
const h=bridgeHarness();
const free=(s:Session)=>wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
const idle=(s:Session)=>wait(s.read,v=>v.state==='idle'&&v.activeRunId===null);
const rows=(s:Session)=>h.hubState(db=>db.query<{body:string},[string]>('SELECT body FROM remote_queue WHERE sessionId=?').all(s.sessionId).map(r=>(JSON.parse(r.body) as Row).item));
async function settled(attempt:()=>Promise<Response>){let response!:Response;await wait(async()=>{response=await attempt();if(response.status!==409)return true;const body=await response.clone().json() as {error:{code:string;message:string}};return body.error.code!=='stale-version'&&!body.error.message.includes('waiting for machine application');},v=>v);return response;}
const send=async(s:Session,attempt:()=>Promise<Response>)=>{const receipt=await success<{operationId:string}>(await settled(attempt));await free(s);return receipt.operationId;};
const queued=async(s:Session,operationId:string)=>(await wait(()=>rows(s),v=>v.some(i=>i.operationId===operationId))).find(i=>i.operationId===operationId)!;
const pins=async(s:Session,lease:Lease,item:Control['QueueItem'])=>{const c=await s.read();return {expectedSessionVersion:c.version,controller:s.binding(lease),expectedQueueVersion:c.queueVersion,expectedItemVersion:item.version,queueItemId:item.queueItemId};};
const renew=(s:Session,lease:Lease)=>send(s,async()=>s.post('/controller/renew',{expectedSessionVersion:(await s.read()).version,expectedControllerVersion:lease.version,controllerLeaseId:lease.controllerLeaseId,requestedLeaseSeconds:60,mode:'renew'}));
const change=async(s:Session,lease:Lease)=>{const c=await s.read();return s.post('/config',{expectedSessionVersion:c.version,expectedConfigVersion:c.config.configVersion,controller:s.binding(lease),baselineCandidateId:c.config.baselineCandidateId,reasoningEffort:c.config.reasoningEffort,routing:c.config.routing,busyPolicy:'queue-at-idle'},undefined,'PUT');};
/** Holds a real turn at the model, so what is sent next is queued. */
async function busy(m:Machine,s:Session,lease:Lease){const stream=m.provider.provider.stream;const open=gated(m.provider);const turn=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,'Busy')));await s.waitRun(turn.runId!,v=>v.state==='running');await free(s);return ()=>{m.provider.provider.stream=stream;open();};}
/** Queues and removes `total` real messages: each stays in the host's list. */
async function fill(m:Machine,s:Session,lease:Lease,total:number){
 for(let done=0;done<total;done+=25){await renew(s,lease);const open=await busy(m,s,lease);
  for(let i=0;i<25;i++){const item=await queued(s,await send(s,()=>s.message(lease,'Removed later')));await send(s,async()=>s.post(`/queue/${item.queueItemId}`,await pins(s,lease,item),undefined,'DELETE'));}
  open();await idle(s);}
 await renew(s,lease);
}
const asked=(m:Machine,text:string)=>m.provider.requests.filter(request=>JSON.stringify(request).includes(text)).length;

test('past 100 queued items a message still runs, a configuration change is admitted and a suspended message is reauthorized',async()=>{
 const m=await h.machine({scripts:Array.from({length:12},()=>okReply)});const s=m.session;let lease=(await s.claim()).lease;await free(s);await fill(m,s,lease,100);
 expect((await rows(s)).length).toBe(100);

 let open=await busy(m,s,lease);await send(s,()=>s.message(lease,'Number 101'));open();await wait(async()=>asked(m,'Number 101'),v=>v>0);await idle(s);await free(s);

 open=await busy(m,s,lease);const before=(await s.read()).config.configVersion;const saved=await send(s,()=>change(s,lease));expect(await queued(s,saved)).toMatchObject({kind:'config',state:'queued'});open();
 await wait(s.read,v=>v.config.configVersion>before&&v.state==='idle'&&v.activeRunId===null);await free(s);

 // A new controller suspends the message the earlier one queued; the operator sends it again under the new control.
 open=await busy(m,s,lease);const original=await send(s,()=>s.message(lease,'Sent again'));
 const released=await success<Control['ControllerReceipt']>(await settled(async()=>s.post('/controller/release',{expectedSessionVersion:(await s.read()).version,controller:s.binding(lease)})));await wait(s.read,v=>v.controller?.state==='released');await free(s);
 lease=(await s.claim(60,'takeover',{previousReleaseReceiptId:released.receiptId})).lease;await free(s);open();await idle(s);await free(s);
 const item=(await wait(()=>rows(s),v=>v.some(i=>i.operationId===original&&i.state==='suspended'))).find(i=>i.operationId===original)!;
 await send(s,async()=>{const c=await s.read();return s.post(`/queue/${item.queueItemId}/reauthorize`,{...await pins(s,lease,item),originalOperationId:item.operationId,expectedConfigVersion:c.config.configVersion,association:{mode:'ad-hoc',profileConsentVersion:1}});});
 await wait(async()=>asked(m,'Sent again'),v=>v>0);await idle(s);await free(s);
},90_000);

import {expect,test} from 'bun:test';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {bridgeHarness,wait,type Machine,type Session} from './bridge.test-support';
import {okReply} from '../../commands/agent.test-helpers';
import {success,hubSessionPending} from '../../hub/remote-v2/fixture.test-support';
import {openHubStore} from '../../hub/store';
import {expirePendingCommands} from '../../hub/remote-v2/delivery';
import {endRefusedResume} from '../../hub/remote-v2/closure';
import type {SessionRow,StoredCommand} from '../../hub/remote-v2/model';
import type {Control} from '../../remote-control/protocol';
import type {SessionHostPort} from '../../session/host-types';

/** Flow 561, through the real Hub, MachineBridge and native host: a resume the machine refused before it reopened anything frees the slot. */
type Lease=Control['ControllerLease'];
type Receipt=Control['SessionOperationReceipt'];
const h=bridgeHarness();
const held=(s:Session)=>hubSessionPending(h.hub().dataDir,s.sessionId);
const free=(s:Session)=>wait(async()=>held(s),v=>v===false);
const resuming=(s:Session)=>h.hubState(db=>(JSON.parse(db.query<{body:string},[string]>('SELECT body FROM remote_session WHERE id=?').get(s.sessionId)!.body) as {resumingOperationId?:string}).resumingOperationId);
async function settled(attempt:()=>Promise<Response>){let response!:Response;await wait(async()=>{response=await attempt();if(response.status!==409)return true;const body=await response.clone().json() as {error:{code:string;message:string}};return body.error.code!=='stale-version'&&!body.error.message.includes('waiting for machine application');},v=>v);return response;}
const close=async(s:Session,lease:Lease)=>{await success(await settled(async()=>s.post('/close',{expectedSessionVersion:(await s.read()).version,controller:s.binding(lease),mode:'when-idle'})));await wait(s.read,v=>v.state==='closed');};
const resumePins=async(s:Session,lease:Lease)=>{const c=await s.read();return {expectedSessionVersion:c.version,controller:s.binding(lease),expectedHistoryVersion:c.historyVersion,expectedWorkspaceBaseline:c.workspaceBaseline};};
const resume=async(s:Session,lease:Lease)=>(await success<Receipt>(await settled(async()=>s.post('/resume',await resumePins(s,lease))))).operationId;
const answered=(s:Session,id:string)=>wait(()=>s.operation<Receipt>(id),v=>v.status!=='pending');
/** A new session on the machine's first checkout, through the Hub's own route. */
async function open(m:Machine):Promise<Session>{
 const v=await wait(()=>h.get<{inventory:{inventoryVersion:number;checkouts:Array<{checkoutId:string;headSha:string;available:boolean;busy:boolean}>}}>(`/hub/v2/machines/${m.state.machine.machineId}`),v=>!v.inventory.checkouts.find(c=>c.checkoutId==='checkout')!.busy);
 const checkout=v.inventory.checkouts.find(c=>c.checkoutId==='checkout')!;
 const created=await success<Receipt>(await h.post(`/hub/v2/projects/${h.hub().project.id}/sessions`,{machineId:m.state.machine.machineId,checkoutId:'checkout',agentProfileId:'fixture',expectedInventoryVersion:v.inventory.inventoryVersion,expectedHeadSha:checkout.headSha,capabilityDigest:m.digest,policyDigest:m.digest,title:'Another conversation'}));
 const s=h.sessionHandle(created.sessionId,m.catalogue.catalogueDigest);await wait(s.read,v=>v.state==='idle');return s;
}
async function runs(s:Session,lease:Lease,text:string){const turn=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,text)));await s.waitRun(turn.runId!,v=>v.state==='succeeded');await wait(s.read,v=>v.state==='idle'&&v.activeRunId===null);}

test('a resume refused because another session holds the checkout frees the slot, says so, and works once the checkout is free',async()=>{
 const m=await h.machine({scripts:Array.from({length:4},()=>okReply)});const a=m.session;const la=(await a.claim()).lease;await free(a);
 await runs(a,la,'First conversation');await close(a,la);
 const b=await open(m);const lb=(await b.claim()).lease;await free(b);
 const refused=await resume(a,la);
 expect(await answered(a,refused)).toMatchObject({kind:'resume-session',status:'rejected',reason:'busy'});
 await free(a);expect(await resuming(a)).toBeUndefined();expect((await a.read()).state).toBe('closed');
 // The session takes a further change while the checkout is still taken, and a second attempt is refused the same way.
 const c=await a.read();const renewed=await success<Control['ControllerReceipt']>(await a.post('/controller/renew',{expectedSessionVersion:c.version,expectedControllerVersion:la.version,controllerLeaseId:la.controllerLeaseId,requestedLeaseSeconds:60,mode:'renew'}));await free(a);
 expect((await answered(a,await resume(a,renewed.lease))).status).toBe('rejected');await free(a);
 await runs(b,lb,'The other session still works');await close(b,lb);
 expect((await answered(a,await resume(a,renewed.lease))).status).toBe('applied');await free(a);expect(await resuming(a)).toBeUndefined();
 await runs(a,renewed.lease,'Continue the first conversation');
});

test('a resume refused because the working folder changed says so, frees the slot and gives the checkout back',async()=>{
 const m=await h.machine({scripts:[okReply]});const a=m.session;const la=(await a.claim()).lease;await free(a);await close(a,la);
 writeFileSync(path.join(m.state.cwd,'seed.txt'),'edited by hand');
 for(let attempt=0;attempt<2;attempt++){expect(await answered(a,await resume(a,la))).toMatchObject({status:'rejected',reason:'workspace-conflict'});await free(a);expect(await resuming(a)).toBeUndefined();}
 // The refused resume took the checkout for a moment: another session can have it.
 const b=await open(m);const lb=(await b.claim()).lease;await free(b);await runs(b,lb,'On the edited folder');
});

test('`/sessions resume` of a session whose checkout is taken frees the session it was sent from',async()=>{
 const m=await h.machine({checkouts:2,scripts:[okReply,okReply]});const [a,c]=m.sessions as [Session,Session];const la=(await a.claim()).lease;await free(a);const lc=(await c.claim()).lease;await free(c);
 await close(a,la);const b=await open(m);
 await success(await settled(async()=>c.invoke(lc,'sessions.resume',{sessionId:a.sessionId,...await resumePins(a,la)})));
 await free(c);expect(await resuming(a)).toBeUndefined();expect((await c.read()).state).toBe('idle');expect((await b.read()).state).toBe('idle');
 await runs(c,lc,'The sending session goes on');
});

const shown=async(s:Session,id:string)=>{const r=await h.hub().call(`${s.path}/operations/${id}`,{cookie:h.hub().cookie});const b=await r.json() as {status?:string;errorCode?:string;error?:{code:string}};return {http:r.status,status:b.status,code:b.error?.code??b.errorCode};};
test('`/sessions resume` of a session whose folder changed says so and frees the session it was sent from',async()=>{
 const m=await h.machine({checkouts:2,scripts:[okReply]});const [a,c]=m.sessions as [Session,Session];const la=(await a.claim()).lease;await free(a);const lc=(await c.claim()).lease;await free(c);
 await close(a,la);writeFileSync(path.join(m.state.cwd,'seed.txt'),'edited by hand');
 const {operationId}=await success<{operationId:string}>(await settled(async()=>c.invoke(lc,'sessions.resume',{sessionId:a.sessionId,...await resumePins(a,la)})));
 await free(c);expect(await resuming(a)).toBeUndefined();expect((await shown(c,operationId)).code).not.toBe('recovery-required');expect((await a.read()).state).toBe('closed');await runs(c,lc,'The sending session goes on');
});

test('`/sessions resume` refused after the session it was sent from was closed for it keeps that session held: something did change',async()=>{
 const m=await h.machine({scripts:[okReply]});const a=m.session;const la=(await a.claim()).lease;await free(a);await close(a,la);const b=await open(m);const lb=(await b.claim()).lease;await free(b);
 const host=(m.bridge as unknown as {hosted:Map<string,{host:SessionHostPort}>}).hosted.get(a.sessionId)!.host,apply=host.apply.bind(host);
 host.apply=async operation=>apply(operation.kind==='resume-session'?{...operation,request:{...operation.request,expectedHistoryVersion:operation.request.expectedHistoryVersion+7}}:operation);
 const {operationId}=await success<{operationId:string}>(await settled(async()=>b.invoke(lb,'sessions.resume',{sessionId:a.sessionId,...await resumePins(a,la)})));
 await wait(b.read,v=>v.state==='closed');await wait(async()=>(await h.hubCommands() as unknown as Array<{operationId:string;receipt?:{errorCode:string|null}}>).find(c=>c.operationId===operationId)?.receipt?.errorCode,v=>v==='recovery-required');
 expect(held(b)).toBe(true);
});

test('a resume that expired before it left Hub frees the session, and never ends the mark of a newer one',async()=>{
 const m=await h.machine({scripts:[okReply]});const a=m.session;const la=(await a.claim()).lease;await free(a);await close(a,la);
 // Hub accepted it, and the connection broke before it was sent: the machine never sees it and the stored command has no delivery.
 const i=m.bridge as unknown as {receive(f:{payload:{kind?:string}}):Promise<void>},receive=i.receive.bind(i);i.receive=async f=>f.payload.kind==='resume-session'?undefined:receive(f);
 const id=await resume(a,la);expect(await resuming(a)).toBe(id);const {deliveredAt:_deliveredAt,deliveryEpoch:_deliveryEpoch,...sent}=(await h.hubCommands() as unknown as StoredCommand[]).find(c=>c.operationId===id)!;
 const store=openHubStore(h.hub().dataDir);let marks:Array<string|undefined>=[];
 try{store.writeTransaction((_s,repo)=>{
  repo.put('remote_command',sent.envelope.commandId,sent);expirePendingCommands(repo,Date.parse(sent.envelope.expiresAt)+1);const row=()=>repo.get<SessionRow>('remote_session',a.sessionId)!;marks=[row().resumingOperationId];
  repo.put('remote_session',a.sessionId,{...row(),resumingOperationId:'a-newer-resume'});endRefusedResume(repo,sent);marks.push(row().resumingOperationId);endRefusedResume(repo,{...sent,operationId:'a-newer-resume'});marks.push(row().resumingOperationId);
 });}finally{store.close();}
 expect(marks).toEqual([undefined,'a-newer-resume',undefined]);expect(held(a)).toBe(false);expect(await shown(a,id)).toMatchObject({http:409,code:'command-expired'});
 Reflect.deleteProperty(i,'receive');expect((await answered(a,await resume(a,la))).status).toBe('applied');await free(a);await runs(a,la,'After the late resume');
});

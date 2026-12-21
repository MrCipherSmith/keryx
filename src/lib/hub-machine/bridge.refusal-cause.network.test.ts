import {expect,test} from 'bun:test';
import {writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {bridgeHarness,gated,wait,newFilePatch,localCandidate,type Machine,type Session} from './bridge.test-support';
import {okReply,callRound} from '../../commands/agent.test-helpers';
import {success,hubSessionPending} from '../../hub/remote-v2/fixture.test-support';
import type {Control} from '../../remote-control/protocol';
import type {NativeCommandContribution} from '../../session/commands/handlers';
import type {SessionHostPort} from '../../session/host-types';

/**
 * Review r7 through the real Hub, MachineBridge and native host: a refusal that provably changed nothing frees the session's pending slot
 * and leaves nothing stuck in the queue; a refusal whose effect is unknown keeps the fence.
 */
type Lease=Control['ControllerLease'];
type Command={envelope:{kind:string;hubSequence:number;commandId:string};status:string;operationId:string;receipt?:{status:string;errorCode:string|null}};
const h=bridgeHarness();
const free=(s:Session)=>wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
const held=(s:Session)=>hubSessionPending(h.hub().dataDir,s.sessionId);
const commands=async(kind:string)=>(await h.hubCommands() as unknown as Command[]).filter(c=>c.envelope.kind===kind).sort((a,b)=>a.envelope.hubSequence-b.envelope.hubSequence);
const answered=async(kind:string,n=1)=>(await wait(()=>commands(kind),v=>v.filter(c=>c.receipt).length>=n)).filter(c=>c.receipt).at(-1)!;
const noRecoveryRequired=async()=>expect((await h.hubCommands()).filter(c=>c.receipt?.errorCode==='recovery-required')).toEqual([]);
/** Retries a mutation that re-reads its pins while Hub still applies the previous accepted operation or a version moved under it. */
async function settled(attempt:()=>Promise<Response>){let response!:Response;await wait(async()=>{response=await attempt();if(response.status!==409)return true;const body=await response.clone().json() as {error:{code:string;message:string}};return body.error.code!=='stale-version'&&!body.error.message.includes('waiting for machine application');},v=>v);return response;}
const errorOf=async(r:Response)=>((await r.json()) as {error:{code:string}}).error.code;
const operationId=async(r:Response)=>(await success<{operationId:string}>(r)).operationId;
/** The operation as the panel reads it: its response, or the error it failed with. */
const shown=async(s:Session,id:string)=>{const r=await h.hub().call(`${s.path}/operations/${id}`,{cookie:h.hub().cookie});return {http:r.status,body:await r.json() as {status?:string;reason?:string;errorCode?:string;error?:{code:string;message:string}}};};
async function putConfig(s:Session,lease:Lease,over:Record<string,unknown>={}){const c=await s.read();return s.post('/config',{expectedSessionVersion:c.version,expectedConfigVersion:c.config.configVersion,controller:s.binding(lease),baselineCandidateId:c.config.baselineCandidateId,reasoningEffort:c.config.reasoningEffort,routing:c.config.routing,busyPolicy:'reject',...over},undefined,'PUT');}
async function pins(s:Session,lease:Lease,queueItemId:string){const c=await s.read();const p=await s.queue();const it=p.items.find(i=>i.queueItemId===queueItemId)!;return {expectedSessionVersion:c.version,controller:s.binding(lease),expectedQueueVersion:p.queueVersion,expectedItemVersion:it.version,queueItemId};}
const remove=async(s:Session,lease:Lease,id:string)=>s.post(`/queue/${id}`,await pins(s,lease,id),undefined,'DELETE');
const edit=async(s:Session,lease:Lease,id:string)=>s.post(`/queue/${id}`,{...await pins(s,lease,id),text:'Edited text'},undefined,'PATCH');
const reauthorize=async(s:Session,lease:Lease,item:Control['QueueItem'])=>{const c=await s.read();return s.post(`/queue/${item.queueItemId}/reauthorize`,{...await pins(s,lease,item.queueItemId),originalOperationId:item.operationId,expectedConfigVersion:c.config.configVersion,association:{mode:'ad-hoc',profileConsentVersion:1}});};
async function answerCard(s:Session,lease:Lease,id:string,decision:'allow-once'|'deny',route='/config/confirm'){
 const card=(await wait(()=>s.operation<Control['ConfigReceipt']>(id),v=>v.status==='confirmation-required')).confirmation!;
 return success(await settled(async()=>{const c=await s.read();return s.post(route,{expectedSessionVersion:c.version,controller:s.binding(lease),confirmationId:card.confirmationId,operationDigest:card.operationDigest,policyDigest:card.policyDigest,decision});}));
}
async function takeover(s:Session,lease:Lease){const released=await success<Control['ControllerReceipt']>(await settled(async()=>{const c=await s.read();return s.post('/controller/release',{expectedSessionVersion:c.version,controller:s.binding(lease)});}));await wait(s.read,v=>v.controller?.state==='released');return (await s.claim(60,'takeover',{previousReleaseReceiptId:released.receiptId})).lease;}
const queueStates=async(s:Session)=>(await s.queue()).items.filter(i=>i.state!=='removed').sort((a,b)=>a.position-b.position).map(i=>[i.kind,i.state]);
/** The session accepts and applies a further change: nothing holds its slot. */
async function takesChange(s:Session,lease:Lease){const id=await operationId(await settled(()=>s.invoke(lease,'reasoning',{effort:'low'})));await wait(()=>s.operation<{status:string}>(id),v=>v.status==='applied');await free(s);}

type Internals={hosted:Map<string,{host:SessionHostPort}>;send(frame:{type:string;payload:unknown}):void;connection:{authorization:(...a:unknown[])=>Promise<unknown>;socket:{close():void}}};
const internals=(m:Pick<Machine,'bridge'>)=>m.bridge as unknown as Internals;
const hostOf=(m:Pick<Machine,'bridge'>,s:Session)=>internals(m).hosted.get(s.sessionId)!.host;
/** Runs `act` after the real Hub authorized the first delivery of `kind` and before the host applies it. Only the timing is injected. */
function beforeHostApplies(m:Machine,kind:string,act:()=>Promise<void>){
 const connection=internals(m).connection,original=connection.authorization.bind(connection);let done=false;
 connection.authorization=async(...a)=>{const grant=await original(...a);if(!done&&(await commands(kind)).some(c=>c.envelope.commandId===a[0])){done=true;await act();}return grant;};
}
/** Loses the first receipt of a `kind` command with its connection; returns how often one was lost. */
function loseReceipt(m:Machine,kind:string){
 const bridge=internals(m),send=bridge.send.bind(bridge);const state={lost:0,resent:0};
 bridge.send=frame=>{if(frame.type!=='session-command-receipt'){send(frame);return;}
  const {commandId}=frame.payload as {commandId:string};void commands(kind).then(found=>{if(!found.some(c=>c.envelope.commandId===commandId)){send(frame);return;}if(state.lost===0){state.lost++;bridge.connection.socket.close();return;}state.resent++;send(frame);});};
 return state;
}
/** A running turn held until `open`, with the slot free. */
async function busy(m:Machine,s:Session,lease:Lease){const open=gated(m.provider);const turn=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,'Busy until released')));await s.waitRun(turn.runId!,v=>v.state==='running');await free(s);return {open,runId:turn.runId!};}
const hostIdle=(m:Machine,s:Session)=>wait(()=>hostOf(m,s).inspect(),v=>v.state==='idle');

// Fix 1: a guard's refusal carries its cause, so the Hub frees the slot. The turn ends between the Hub's authorization and the host.
for(const kind of ['remove-queue','edit-queue','reauthorize-queue'] as const)test(`r7: ${kind} refused by the host because the session moved frees the slot, says why, and leaves the queue as it was`,async()=>{
 const behindApproval=kind==='reauthorize-queue';
 const m=await h.machine({scripts:[...(behindApproval?[callRound('patch-waiting','apply_patch',newFilePatch('held.txt','held'))]:[]),okReply,okReply,okReply]});const s=m.session;let lease=(await s.claim()).lease;await free(s);
 let turn:Awaited<ReturnType<typeof busy>>;
 if(behindApproval){
  const first=await s.turn(lease,'Behind an approval');await s.approval(first.runId!);await success(await settled(()=>s.message(lease,'Queued literal message')));lease=await takeover(s,lease);
  await wait(s.read,v=>v.state==='paused');await success(await settled(()=>s.cancel(lease,first.runId!)));await s.waitRun(first.runId!,v=>v.state==='cancelled');await wait(()=>queueStates(s),v=>v[0]?.[1]==='suspended');await wait(s.read,v=>v.state==='idle');await free(s);
  turn=await busy(m,s,lease);
 }else{turn=await busy(m,s,lease);await success(await settled(()=>s.message(lease,'Queued literal message')));await wait(()=>queueStates(s),v=>v.length===1);await free(s);}
 const item=(await s.queue()).items.find(i=>i.state==='queued'||i.state==='suspended')!;
 beforeHostApplies(m,kind,async()=>{turn.open();await hostIdle(m,s);});
 const id=await operationId(await settled(()=>kind==='remove-queue'?remove(s,lease,item.queueItemId):kind==='edit-queue'?edit(s,lease,item.queueItemId):reauthorize(s,lease,item)));
 expect((await answered(kind)).receipt).toMatchObject({status:'not-applied',errorCode:'stale-version'});
 await free(s);expect((await shown(s,id)).body).toMatchObject({status:'rejected',reason:'stale-version'});
 // Nothing was removed, edited or reauthorized; a queued message now runs as it was written.
 if(behindApproval)expect(await queueStates(s)).toEqual([['message','suspended']]);
 else{await wait(async()=>m.provider.requests.length,v=>v===2);expect(JSON.stringify(m.provider.requests[1])).toContain('Queued literal message');expect(JSON.stringify(m.provider.requests[1])).not.toContain('Edited text');await wait(s.read,v=>v.state==='idle');}
 await free(s);if(behindApproval){await success(await settled(()=>reauthorize(s,lease,item)));await wait(async()=>m.provider.requests.length,v=>v===3);}
 await noRecoveryRequired();
});

test('r7: a message refused by the host because the session moved frees the slot and fails with its cause, and nothing of it runs',async()=>{
 const m=await h.machine({scripts:[okReply,okReply]});const s=m.session;const lease=(await s.claim()).lease;await free(s);const turn=await busy(m,s,lease);
 beforeHostApplies(m,'submit-message',async()=>{turn.open();await hostIdle(m,s);});
 const id=await operationId(await settled(()=>s.message(lease,'Sent as the turn ends')));
 expect((await answered('submit-message')).receipt).toMatchObject({status:'not-applied',errorCode:'stale-version'});await free(s);
 expect(await shown(s,id)).toMatchObject({http:409,body:{error:{code:'stale-version'}}});
 expect(await queueStates(s)).toEqual([]);expect(m.provider.requests).toHaveLength(1);
 const next=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,'After the refusal')));await s.waitRun(next.runId!,v=>v.state==='succeeded');
 expect(JSON.stringify(m.provider.requests.at(-1))).not.toContain('Sent as the turn ends');await noRecoveryRequired();
});

// Fix 3: a queued configuration change refused, denied or expired at its admission ends, and the queue goes on.
const routed={routing:{enabled:true,profileId:'local',candidateIds:['scripted:m'],fallbackCandidateId:'scripted:m'}};
/** A busy session with a queued configuration change at the head and a queued message behind it. */
async function queuedChange(over:Record<string,unknown>={},options:Parameters<typeof h.machine>[0]={},level?:'low'){
 const m=await h.machine({scripts:[okReply,okReply,okReply],...options});const s=m.session;const lease=(await s.claim()).lease;await free(s);if(level)await takesChange(s,lease);const turn=await busy(m,s,lease);
 const id=await operationId(await settled(()=>putConfig(s,lease,{...over,busyPolicy:'queue-at-idle'})));
 if('routing' in over)await answerCard(s,lease,id,'allow-once');
 await wait(()=>queueStates(s),v=>v.length===1&&v[0]![1]==='queued');await free(s);
 await success(await settled(()=>s.message(lease,'Behind the change')));await wait(()=>queueStates(s),v=>v.length===2);await free(s);
 return {m,s,lease,turn,id};
}
/** A queued change and the message behind it, both reauthorized by a new holder at idle: the change is admitted next. */
async function reauthorizedChange(over:Record<string,unknown>,options:Parameters<typeof h.machine>[0]={},level?:'low'){
 const q=await queuedChange(over,options,level);const {s}=q;const lease=await takeover(s,q.lease);await wait(()=>queueStates(s),v=>v.length===2&&v.every(i=>i[1]==='suspended'));
 q.turn.open();await wait(s.read,v=>v.state==='idle');await free(s);
 const items=(await s.queue()).items.filter(i=>i.state==='suspended').sort((a,b)=>a.position-b.position);
 await success(await settled(()=>reauthorize(s,lease,items[1]!)));await free(s);const requests=q.m.provider.requests.length;
 const id=await operationId(await settled(()=>reauthorize(s,lease,items[0]!)));return {...q,lease,id,requests};
}
/** The same for a routing change: its card is asked again, at its admission, and nothing behind it runs meanwhile. */
async function askedChange(options:Parameters<typeof h.machine>[0]={}){const q=await reauthorizedChange(routed,options);await wait(()=>q.s.operation<Control['ConfigReceipt']>(q.id),v=>v.status==='confirmation-required');expect(q.m.provider.requests).toHaveLength(q.requests);return q;}
/** The message queued behind the change ran, and the session then takes a further change. */
async function wentOn({m,s,lease,requests}:Awaited<ReturnType<typeof reauthorizedChange>>){
 await wait(async()=>m.provider.requests.length,v=>v===requests+1);expect(JSON.stringify(m.provider.requests.at(-1))).toContain('Behind the change');
 await wait(s.read,v=>v.state==='idle');await free(s);expect((await s.read()).config.baselineCandidateId).toBe('scripted:m');await takesChange(s,lease);await noRecoveryRequired();
}
test('r7: a queued change refused at its admission ends rejected with its cause and is never sent again, and the message behind it runs',async()=>{
 // The stored `low` is not a level `n` publishes, and a reauthorized change may not force another one (review r4 root 5).
 const second={...localCandidate,candidateId:'scripted:n',modelId:'n',reasoningEfforts:['none'] as Array<'none'>};
 const q=await reauthorizedChange({baselineCandidateId:'scripted:n',reasoningEffort:'none',routing:{enabled:false,profileId:'local',candidateIds:['scripted:n'],fallbackCandidateId:'scripted:n'}},{candidates:[{...localCandidate},second]},'low');
 const {s,id}=q;await wait(()=>queueStates(s),v=>v[0]?.[1]==='rejected');expect((await shown(s,id)).body).toMatchObject({status:'rejected',reason:'candidate-unavailable'});
 const refused=(await answered('change-config',2)).receipt;expect(refused).toMatchObject({status:'not-applied',errorCode:'invalid-arguments'});
 await wentOn(q);expect(await commands('change-config')).toHaveLength(2);
});
test('r7: Deny of the card a queued change asks at its admission ends the item rejected, and the message behind it runs',async()=>{
 const q=await askedChange(),{s,lease,id}=q;
 await answerCard(s,lease,id,'deny');await wait(()=>queueStates(s),v=>v[0]?.[1]==='rejected');expect((await shown(s,id)).body).toMatchObject({status:'rejected'});
 await wentOn(q);expect((await s.read()).config).toMatchObject({routing:{enabled:false}});
});
test('r7: a card a queued change asks at its admission that nobody answers ends the item rejected at its deadline, and the message behind it runs',async()=>{
 const q=await askedChange({decisionTtlMs:1500}),{s,id}=q;
 await wait(()=>queueStates(s),v=>v[0]?.[1]==='rejected');expect((await shown(s,id)).body).toMatchObject({status:'rejected',reason:'confirmation-required'});
 await wentOn(q);
});
test('r7: an admission refused for a reason that clears by itself is delivered again after a pause and applies once',async()=>{
 const {m,s,turn,id}=await queuedChange();const host=hostOf(m,s);const start=Date.now();
 const connection=internals(m).connection,original=connection.authorization.bind(connection);let refused=false;
 connection.authorization=async(...a)=>{const grant=await original(...a);if(!refused&&(await commands('change-config')).length===2){refused=true;host.setConnected(false);}return grant;};
 turn.open();expect((await answered('change-config',2)).receipt).toMatchObject({status:'not-applied',errorCode:'session-busy'});host.setConnected(true);
 // Still queued, not failed: the refusal was the delivery's. The claim is given back and the same item goes out again.
 expect(await queueStates(s)).toEqual([['config','queued'],['message','queued']]);expect((await shown(s,id)).body.status).toBe('queued');
 await wait(()=>s.operation<{status:string}>(id),v=>v.status==='applied',4000);expect(Date.now()-start).toBeGreaterThan(4500);
 expect(await commands('change-config')).toHaveLength(3);
 await wait(s.read,v=>v.state==='idle'&&v.config.configVersion===2);await free(s);await wait(()=>queueStates(s),v=>v[0]?.[1]==='applied'&&v[1]?.[1]==='suspended');await noRecoveryRequired();
 // Hub's own maintenance round (every 20 s) delivers it: nothing else happens in this session.
},60_000);

// Coordinator point 2: the run side of a queued workspace command that is denied, or refused when it is admitted.
function workspaceCommand(log:string[],confirmation:'none'|'human'):NativeCommandContribution{return {entry:{commandName:'risk',summary:'Queued workspace fixture',handlerId:'native.fixture.risk',inputSchema:{type:'object',additionalProperties:false,properties:{},required:[]},resultSchema:{type:'string',maxLength:32768},mutationClass:'workspace',states:['idle'],busyPolicy:'queue-at-idle',confirmation,availability:'available',reason:'explicit-test-fixture'},async execute(){log.push('command');return {actual:true};}};}
const runsLeft=()=>h.hubState(db=>db.query<{body:string},[]>('SELECT body FROM remote_run').all().map(r=>(JSON.parse(r.body) as {state:string}).state));
async function queuedCommand(confirmation:'none'|'human',options:Parameters<typeof h.machine>[0]={}){
 const log:string[]=[];const m=await h.machine({...options,contributions:[workspaceCommand(log,confirmation)],scripts:[okReply,okReply,okReply]});const s=m.session;const lease=(await s.claim()).lease;await free(s);const turn=await busy(m,s,lease);
 const id=await operationId(await settled(()=>s.invoke(lease,'risk',{},{busyPolicy:'queue-at-idle',association:{mode:'ad-hoc',profileConsentVersion:1}})));await wait(()=>queueStates(s),v=>v.length===1);await free(s);
 await success(await settled(()=>s.message(lease,'Behind the command')));await wait(()=>queueStates(s),v=>v.length===2);await free(s);
 return {m,s,lease,turn,id,log};
}
test('r7: a queued workspace command refused at its admission ends its item, its run and its capacity, and the message behind it runs',async()=>{
 const {m,s,lease,turn,id,log}=await queuedCommand('none');const host=hostOf(m,s);
 // The catalogue the machine offers changes between the Hub's authorization and the admission.
 const original=host.admitQueued.bind(host);const runtime=m.runtimes[0]!,offered=runtime.commandContributions;
 host.admitQueued=async(...a)=>{runtime.commandContributions=()=>[];try{return await original(...a);}finally{runtime.commandContributions=offered;}};
 turn.open();await wait(()=>queueStates(s),v=>v[0]?.[1]==='rejected');expect((await shown(s,id)).body).toMatchObject({status:'rejected',errorCode:'stale-catalogue'});
 await wait(async()=>m.provider.requests.length,v=>v===2);await wait(s.read,v=>v.state==='idle');await free(s);
 expect(log).toEqual([]);expect((await wait(runsLeft,v=>v.every(state=>['succeeded','rejected'].includes(state)))).filter(state=>state==='rejected')).toHaveLength(1);expect(await h.poolRows(m.state)).toBe(0);
 await takesChange(s,lease);await noRecoveryRequired();
});

for(const end of ['denied','expired','allowed after the checkout changed'] as const)test(`r7: a queued workspace command whose card is ${end} ends its item, its run and its capacity`,async()=>{
 const {m,s,lease,turn,id,log}=await queuedCommand('human',end==='expired'?{decisionTtlMs:1500}:{});turn.open();
 await wait(()=>s.operation<{status:string}>(id),v=>v.status==='confirmation-required');expect(await queueStates(s)).toEqual([['command','queued'],['message','queued']]);expect(await h.poolRows(m.state)).toBe(1);
 const edited=path.join(m.state.cwd,'seed.txt');if(end==='denied')await answerCard(s,lease,id,'deny','/commands/confirm');
 if(end==='allowed after the checkout changed'){writeFileSync(edited,'changed behind the card');await answerCard(s,lease,id,'allow-once','/commands/confirm');}
 await wait(()=>queueStates(s),v=>v[0]?.[1]==='rejected');expect((await shown(s,id)).body).toMatchObject({status:'rejected',errorCode:end==='expired'?'confirmation-expired':'forbidden'});
 expect(log).toEqual([]);await wait(runsLeft,v=>v.includes('rejected'));
 if(end==='allowed after the checkout changed'){
  // The bridge refuses the message behind it for the same changed checkout, which can clear: it stays queued, holds neither slot nor run, and is removable.
  await wait(runsLeft,v=>v.filter(state=>state==='rejected').length===2);await free(s);const message=(await s.queue()).items.find(i=>i.state==='queued')!;
  await success(await settled(()=>remove(s,lease,message.queueItemId)));await wait(()=>queueStates(s),v=>v.length===1);expect(m.provider.requests).toHaveLength(1);
 }else{await wait(async()=>m.provider.requests.length,v=>v===2);await wait(s.read,v=>v.state==='idle');}
 await free(s);expect(await wait(()=>h.poolRows(m.state),v=>v===0)).toBe(0);expect((await wait(runsLeft,v=>v.every(state=>['succeeded','rejected'].includes(state)))).length).toBe(3);await noRecoveryRequired();
});

// Fix 4: an item an earlier release left claimed by an ended admission is removable; one whose admission is in flight is not.
test('r7: a queue head claimed by an admission that has ended is removed through the Hub, and the message behind it runs',async()=>{
 const {m,s,lease,turn,id}=await queuedChange();
 // The wedge as an earlier release left it: the admission ended, the machine refused it, and the item kept its claim.
 const before=(await commands('change-config')).at(-1)!;
 await h.restartHub(async()=>{const {Database}=await import('bun:sqlite');const db=new Database(path.join(h.hub().dataDir,'hub.sqlite'));try{
  const row=db.query<{id:string;body:string},[string]>('SELECT id,body FROM remote_queue WHERE sessionId=?').all(s.sessionId).map(r=>({id:r.id,body:JSON.parse(r.body) as {item:{operationId:string};admissionCommandId?:string}})).find(r=>r.body.item.operationId===id)!;
  row.body.admissionCommandId=before.envelope.commandId;db.query('UPDATE remote_queue SET body=? WHERE id=?').run(JSON.stringify(row.body),row.id);
 }finally{db.close();}});
 await wait(async()=>m.bridge.connected,v=>v===true,3000);turn.open();await wait(s.read,v=>v.state==='idle');await free(s);
 expect(await queueStates(s)).toEqual([['config','queued'],['message','queued']]);
 const head=(await s.queue()).items.find(i=>i.operationId===id)!;await success(await settled(()=>remove(s,lease,head.queueItemId)));
 await wait(async()=>m.provider.requests.length,v=>v===2);await wait(s.read,v=>v.state==='idle');await free(s);await noRecoveryRequired();
});

// Fix 7 (review r7 contract): any suspended configuration change is removable, misfiled or not.
test('r7: a suspended configuration change is removed through the Hub',async()=>{
 const {s,lease:first,turn}=await queuedChange();const lease=await takeover(s,first);await wait(()=>queueStates(s),v=>v.every(i=>i[1]==='suspended'));turn.open();await wait(s.read,v=>v.state==='idle');await free(s);
 const [head,message]=(await s.queue()).items.filter(i=>i.state==='suspended').sort((a,b)=>a.position-b.position);
 expect(head!.kind).toBe('config');await success(await settled(()=>remove(s,lease,head!.queueItemId)));await wait(()=>queueStates(s),v=>v.length===1);await free(s);
 expect(await errorOf(await remove(s,lease,message!.queueItemId))).toBe('stale-version');expect(await queueStates(s)).toEqual([['message','suspended']]);await noRecoveryRequired();
});

// Fix 5: a machine of an earlier release answers a refused removal without a cause.
for(const kind of ['remove-queue','edit-queue'] as const)test(`r7: an older machine's refused ${kind} ${kind==='remove-queue'?'frees the slot and fails with its reason':'keeps the fence: its receipt proves nothing'}`,async()=>{
 const m=await h.machine({scripts:[okReply,okReply,okReply]});const s=m.session;const lease=(await s.claim()).lease;await free(s);const turn=await busy(m,s,lease);
 await success(await settled(()=>s.message(lease,'Queued literal message')));await wait(()=>queueStates(s),v=>v.length===1);await free(s);const item=(await s.queue()).items[0]!;
 const bridge=internals(m),send=bridge.send.bind(bridge);
 bridge.send=frame=>{const p=frame.payload as {status?:string;errorCode?:string|null};send(frame.type==='session-command-receipt'&&p.status==='not-applied'?{...frame,payload:{...p,errorCode:'recovery-required'}}:frame);};
 beforeHostApplies(m,kind,async()=>{turn.open();await hostIdle(m,s);});
 const id=await operationId(await settled(()=>kind==='remove-queue'?remove(s,lease,item.queueItemId):edit(s,lease,item.queueItemId)));
 expect((await answered(kind)).receipt).toMatchObject({status:'not-applied',errorCode:'recovery-required'});
 if(kind==='edit-queue'){expect(held(s)).toBe(true);expect(await queueStates(s)).toEqual([['message','queued']]);return;}
 await free(s);expect(await shown(s,id)).toMatchObject({http:409,body:{error:{code:'stale-version'}}});
 await wait(async()=>m.provider.requests.length,v=>v===2);await wait(s.read,v=>v.state==='idle');await takesChange(s,lease);
});

// Fix 6: the refusal's receipt is lost with the connection, and the session moves on before it is sent again.
for(const during of ['reconnect','hub-restart'] as const)test(`r7: a refusal lost in transit still settles the slot after the session moved on (${during}), and is applied never`,async()=>{
 const m=await h.machine({scripts:[okReply,okReply]});const s=m.session;const lease=(await s.claim()).lease;await free(s);
 const id=await operationId(await settled(()=>putConfig(s,lease,routed)));await wait(()=>s.operation<{status:string}>(id),v=>v.status==='confirmation-required');await free(s);
 const turn=await busy(m,s,lease);const host=hostOf(m,s);let confirms=0;const apply=host.apply.bind(host);host.apply=operation=>{if(operation.kind==='confirm-command')confirms++;return apply(operation);};
 const receipt=loseReceipt(m,'confirm-command');await answerCard(s,lease,id,'allow-once');await wait(async()=>receipt.lost,v=>v===1);const before=(await host.inspect()).version;
 if(during==='hub-restart')await h.restartHub();
 turn.open();await wait(()=>host.inspect(),v=>v.state==='idle'&&v.version>before);
 await wait(async()=>receipt.resent,v=>v>0,3000);await free(s);expect((await answered('confirm-command')).receipt).toMatchObject({status:'not-applied',errorCode:'session-busy'});
 expect(confirms).toBe(1);expect((await s.read()).config).toMatchObject({configVersion:1,routing:{enabled:false}});expect(await commands('confirm-command')).toHaveLength(1);
 await takesChange(s,lease);await noRecoveryRequired();
});

// Fix 2: the Hub counts what the host counts, so a full queue is refused before anything is sent.
test('r7: a queue full of suspended items is refused at the Hub, for a message and for a configuration change, and nothing is sent',async()=>{
 const m=await h.machine({candidates:[localCandidate],scripts:[okReply,okReply]});const s=m.session;const first=(await s.claim()).lease;await free(s);const turn=await busy(m,s,first);
 for(let n=0;n<100;n++){expect((await settled(()=>s.message(first,`Queued ${n}`))).status).toBe(200);await free(s);}
 const lease=await takeover(s,first);await wait(()=>queueStates(s),v=>v.length===100&&v.every(i=>i[1]==='suspended'));await free(s);const sent=(await h.hubCommands()).length;
 for(const attempt of [()=>s.message(lease,'One too many'),()=>putConfig(s,lease,{busyPolicy:'queue-at-idle'})]){const refused=await settled(attempt);expect(refused.status).toBe(413);expect(await errorOf(refused)).toBe('quota-exceeded');}
 expect((await h.hubCommands()).length).toBe(sent);expect(held(s)).toBe(false);turn.open();
},90_000);

// The host refused, its host state is saved, and the daemon died before the ledger recorded the answer. The operator settles that command by hand.
for(const kind of ['submit-message','edit-queue'] as const)test(`r7: a refused ${kind} a serve crash left unanswered is settled with the refusal the host saved, so the slot is free`,async()=>{
 const m=await h.machine({scripts:[okReply,okReply],base:process.platform==='darwin'?'/private/tmp':tmpdir()});const s=m.session;const lease=(await s.claim()).lease;await free(s);const turn=await busy(m,s,lease);
 if(kind==='edit-queue'){await success(await settled(()=>s.message(lease,'Queued literal message')));await wait(()=>queueStates(s),v=>v.length===1);await free(s);}
 // The crash itself: the answer never leaves the machine, and below its ledger row reads as the start marker of a daemon that is gone.
 const bridge=internals(m),send=bridge.send.bind(bridge);bridge.send=frame=>{const p=frame.payload as {status?:string};if(frame.type!=='session-command-receipt'||p.status!=='not-applied')send(frame);};
 beforeHostApplies(m,kind,async()=>{turn.open();await hostIdle(m,s);});
 const item=(await s.queue()).items[0];await operationId(await settled(()=>kind==='submit-message'?s.message(lease,'Sent as the turn ends'):edit(s,lease,item!.queueItemId)));
 const {commandId}=(await commands(kind)).at(-1)!.envelope;const rowOf=()=>{const ledger=h.ledger(m.state);try{return ledger.commandRecord(m.state.hubId,commandId);}finally{ledger.close();}};
 await wait(async()=>rowOf(),v=>v?.phase==='rejected');await m.bridge.stop();expect(held(s)).toBe(true);
 const gone=Bun.spawn(['true']);await gone.exited;const {Database}=await import('bun:sqlite');const db=new Database(h.ledgerFile(m.state));
 try{db.query("UPDATE machine_commands SET phase='starting',receipt=NULL WHERE id=?").run(commandId);}finally{db.close();}
 const ledger=h.ledger(m.state);try{ledger.recordDaemon({daemonId:rowOf()!.daemon!,lockNonce:'gone',pid:gone.pid,pgid:gone.pid,startedAt:'gone'});}finally{ledger.close();}
 const next=await m.restartBridge();await wait(async()=>next.bridge.connected,v=>v===true,3000);const owner=await h.owner(m.state,next.bridge);
 const settle=()=>owner.ask({v:1,requestId:'settle-refused',operation:'settle-crashed-command',hubId:m.state.hubId,target:{commandId}});
 const answer=await settle();expect(answer).toMatchObject({ok:true,value:{kind:'settled-crashed-command',commandId,command:kind,outcome:'not-applied',receipt:{status:'not-applied',errorCode:'stale-version'},resubmit:'yes'}});
 await free(s);expect(await settle()).toEqual(answer);expect(rowOf()).toMatchObject({phase:'rejected',settledBy:'settle-refused'});
});

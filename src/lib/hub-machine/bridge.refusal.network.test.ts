import {expect,test} from 'bun:test';
import {bridgeHarness,gated,wait,newFilePatch,localCandidate,type Session} from './bridge.test-support';
import {okReply,callRound} from '../../commands/agent.test-helpers';
import {success,hubSessionPending} from '../../hub/remote-v2/fixture.test-support';
import type {Control} from '../../remote-control/protocol';
import type {NativeCommandContribution} from '../../session/commands/handlers';

/**
 * Review r6 roots F and G through the real Hub, MachineBridge and native host. A refusal that provably changed nothing leaves no
 * pending slot on the Hub's session, and a misfiled queue item is removable in any state.
 */
const h=bridgeHarness();
const pendingClear=(s:Session)=>wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
const pendingHeld=(s:Session)=>hubSessionPending(h.hub().dataDir,s.sessionId);
/** Retries a mutation that re-reads its pins while Hub still applies the previous accepted operation or a version moved under it. */
async function settled(attempt:()=>Promise<Response>){let response!:Response;await wait(async()=>{response=await attempt();if(response.status!==409)return true;const body=await response.clone().json() as {error:{code:string;message:string}};return body.error.code!=='stale-version'&&!body.error.message.includes('waiting for machine application');},v=>v);return response;}
/** One un-retried PUT /config, pinned to the session as it is now. */
async function putConfig(s:Session,lease:Control['ControllerLease'],over:Record<string,unknown>={}){const c=await s.read();return s.post('/config',{expectedSessionVersion:c.version,expectedConfigVersion:c.config.configVersion,controller:s.binding(lease),baselineCandidateId:c.config.baselineCandidateId,reasoningEffort:c.config.reasoningEffort,routing:c.config.routing,busyPolicy:'reject',...over},undefined,'PUT');}
async function switchRouting(s:Session,lease:Control['ControllerLease']){const c=await s.read();return putConfig(s,lease,{routing:{...c.config.routing,enabled:true},baselineCandidateId:'scripted:m',reasoningEffort:'none'});}
async function deleteItem(s:Session,lease:Control['ControllerLease'],queueItemId:string){return settled(async()=>{const c=await s.read();const p=await s.queue();const it=p.items.find(i=>i.queueItemId===queueItemId)!;return s.post(`/queue/${queueItemId}`,{expectedSessionVersion:c.version,controller:s.binding(lease),expectedQueueVersion:p.queueVersion,expectedItemVersion:it.version,queueItemId},undefined,'DELETE');});}
async function answerCard(s:Session,lease:Control['ControllerLease'],operationId:string,decision:'allow-once'|'deny'){
 const shown=await wait(()=>s.operation<Control['ConfigReceipt']>(operationId),v=>v.status==='confirmation-required');
 return settled(async()=>{const c=await s.read();return s.post('/config/confirm',{expectedSessionVersion:c.version,controller:s.binding(lease),confirmationId:shown.confirmation!.confirmationId,operationDigest:shown.confirmation!.operationDigest,policyDigest:shown.confirmation!.policyDigest,decision});});
}
const opId=async(r:Response)=>(await success<{operationId:string}>(r)).operationId;
const finalOp=<T>(s:Session,id:string)=>wait(()=>s.operation<T>(id),v=>!['pending','queued','confirmation-required'].includes((v as {status:string}).status));
const states=async(s:Session)=>(await s.queue()).items.filter(i=>i.state!=='removed').sort((a,b)=>a.position-b.position).map(i=>[i.kind,i.state]);
const noRecoveryRequired=async()=>expect((await h.hubCommands()).filter(c=>c.receipt?.errorCode==='recovery-required')).toEqual([]);
/** `reasoning` under an entry that lets it wait: the host queues a config item whose request is the CommandInvoke (a misfiled item). */
const waitingReasoning:NativeCommandContribution={entry:{commandName:'reasoning',summary:'Set reasoning effort',handlerId:'native.reasoning',inputSchema:{type:'object',additionalProperties:false,properties:{effort:{type:'string',maxLength:16,enum:['none','minimal','low','medium','high','xhigh','max']}},required:['effort']},resultSchema:{type:'string',maxLength:32768},mutationClass:'session',states:['idle','busy','paused'],busyPolicy:'queue-at-idle',confirmation:'none',availability:'available',reason:'explicit-test-fixture'},async execute(){throw new Error('The host lowers reasoning; this handler never runs');}};
/** An idle session whose queue head is a misfiled config item, and the turn that was running when it queued. */
async function misfiledHead(scripts=[okReply,okReply]){
 const m=await h.machine({contributions:[waitingReasoning],scripts});const s=m.session;const release=gated(m.provider);
 const lease=(await s.claim()).lease;const turn=await s.turn(lease,'Busy until released');await s.waitRun(turn.runId!,v=>v.state==='running');
 const invoked=await success<Control['CommandOutcome']>(await settled(()=>s.invoke(lease,'reasoning',{effort:'low'},{busyPolicy:'queue-at-idle'})));
 const head=(await wait(s.queue,v=>v.items.some(i=>i.operationId===invoked.operationId))).items.find(i=>i.operationId===invoked.operationId)!;
 release();await s.waitRun(turn.runId!,v=>v.state==='succeeded');await wait(s.read,v=>v.state==='idle');await pendingClear(s);
 return {m,s,lease,head,release};
}
/** The follow-up every refusal test ends with: a mutation the session accepts and applies. */
async function acceptsReasoning(s:Session,lease:Control['ControllerLease']){
 const chosen=await success<Control['CommandOutcome']>(await settled(()=>s.invoke(lease,'reasoning',{effort:'low'})));
 expect((await finalOp<Control['CommandOutcome']>(s,chosen.operationId)).status).toBe('applied');
 await pendingClear(s);
}

// Trigger A: a config save sent with `reject` behind a misfiled queue head is refused busy before any effect.
test('r6 root G trigger A: a config save refused busy behind a misfiled head settles the slot, and the head is then removed',async()=>{
 const {s,lease,head,m}=await misfiledHead();
 const saved=await opId(await settled(()=>putConfig(s,lease)));
 expect(await finalOp<Control['ConfigReceipt']>(s,saved)).toMatchObject({status:'rejected',reason:'busy'});
 await pendingClear(s);
 const second=await settled(()=>putConfig(s,lease));expect(second.status).toBe(200);await pendingClear(s);
 expect((await deleteItem(s,lease,head.queueItemId)).status).toBe(200);
 expect(await wait(()=>states(s),v=>v.length===0)).toEqual([]);await pendingClear(s);
 await acceptsReasoning(s,lease);
 const next=await s.turn(lease,'After the refusals');await s.waitRun(next.runId!,v=>v.state==='succeeded');
 expect(m.provider.requests.at(-1)?.options?.reasoning).toBe('low');
 await noRecoveryRequired();
});

// Fact 2 (premise judge): a model or routing switch behind that head gets a card first and is refused busy only after Allow once.
test('r6 root G trigger E (queued head): Allow once on a routing switch behind a misfiled head is refused busy and settles the slot',async()=>{
 const {s,lease,head}=await misfiledHead();
 const saved=await opId(await switchRouting(s,lease));
 expect((await answerCard(s,lease,saved,'allow-once')).status).toBe(200);
 expect(await finalOp<Control['ConfigReceipt']>(s,saved)).toMatchObject({status:'rejected',reason:'busy'});
 await pendingClear(s);
 expect((await s.read()).config.routing.enabled).toBe(false);
 expect((await deleteItem(s,lease,head.queueItemId)).status).toBe(200);await pendingClear(s);
 await acceptsReasoning(s,lease);await noRecoveryRequired();
});

// Trigger B: a reasoning level no candidate publishes is refused candidate-unavailable (`forbidden` for the panel) before any effect.
test('r6 root G trigger B: a reasoning level no candidate publishes is refused forbidden and settles the slot',async()=>{
 const m=await h.machine({scripts:[okReply]});const s=m.session;const lease=(await s.claim()).lease;await pendingClear(s);
 const refused=await opId(await settled(()=>s.invoke(lease,'reasoning',{effort:'high'})));
 expect(await finalOp<Control['CommandOutcome']>(s,refused)).toMatchObject({status:'rejected',errorCode:'forbidden'});
 await pendingClear(s);expect((await s.read()).config).toMatchObject({configVersion:1,reasoningEffort:'none'});
 await acceptsReasoning(s,lease);
 expect((await s.read()).config).toMatchObject({reasoningEffort:'low'});
 await noRecoveryRequired();
});

// Trigger C: a level-only ConfigChange is no choice of a level (policy-changed) and changes nothing.
test('r6 root G trigger C: a level-only config change is refused policy-changed and settles the slot',async()=>{
 const m=await h.machine({scripts:[okReply]});const s=m.session;const lease=(await s.claim()).lease;await pendingClear(s);
 const saved=await opId(await settled(()=>putConfig(s,lease,{reasoningEffort:'low'})));
 expect(await finalOp<Control['ConfigReceipt']>(s,saved)).toMatchObject({status:'rejected',reason:'policy-changed'});
 await pendingClear(s);expect((await s.read()).config).toMatchObject({configVersion:1,reasoningEffort:'none'});
 await acceptsReasoning(s,lease);await noRecoveryRequired();
});

// Trigger D: the same refusal behind a suspended (well-formed) head.
test('r6 root G trigger D: a config save refused busy behind a suspended head settles the slot, and the next one is accepted',async()=>{
 const m=await h.machine({scripts:[callRound('patch-waiting','apply_patch',newFilePatch('held.txt','held')),okReply,okReply]});const s=m.session;
 const first=(await s.claim()).lease;const turn=await s.turn(first,'Busy behind an approval');await s.approval(turn.runId!);
 await s.turn(first,'Queued literal message');
 const released=await success<Control['ControllerReceipt']>(await settled(async()=>{const c=await s.read();return s.post('/controller/release',{expectedSessionVersion:c.version,controller:s.binding(first)});}));await wait(s.read,v=>v.controller?.state==='released');
 const second=(await s.claim(60,'takeover',{previousReleaseReceiptId:released.receiptId})).lease;
 await wait(s.read,v=>v.state==='paused');await success(await s.cancel(second,turn.runId!));await s.waitRun(turn.runId!,v=>v.state==='cancelled');
 await wait(s.queue,v=>v.items.length>0&&v.items.every(i=>i.state==='suspended'));await wait(s.read,v=>v.state==='idle');await pendingClear(s);
 const saved=await opId(await settled(()=>putConfig(s,second)));
 expect(await finalOp<Control['ConfigReceipt']>(s,saved)).toMatchObject({status:'rejected',reason:'busy'});
 await pendingClear(s);
 expect((await settled(()=>putConfig(s,second))).status).toBe(200);await pendingClear(s);
 expect(await states(s)).toEqual([['message','suspended']]);
 await noRecoveryRequired();
});

// Trigger E: Allow once on a configuration card after a turn has started is refused busy; only the card is consumed.
test('r6 root G trigger E: Allow once on a routing card after a turn has started is refused busy and settles the slot',async()=>{
 const m=await h.machine({scripts:[okReply,okReply]});const s=m.session;const release=gated(m.provider);const lease=(await s.claim()).lease;await pendingClear(s);
 const saved=await opId(await switchRouting(s,lease));
 await wait(()=>s.operation<Control['ConfigReceipt']>(saved),v=>v.status==='confirmation-required');await pendingClear(s);
 const turn=await s.turn(lease,'Busy until released');await s.waitRun(turn.runId!,v=>v.state==='running');
 try{
  expect((await answerCard(s,lease,saved,'allow-once')).status).toBe(200);
  expect(await finalOp<Control['ConfigReceipt']>(s,saved)).toMatchObject({status:'rejected',reason:'busy'});
  await pendingClear(s);expect((await s.read()).config.routing.enabled).toBe(false);
 } finally {release();}
 await s.waitRun(turn.runId!,v=>v.state==='succeeded');await wait(s.read,v=>v.state==='idle');
 await acceptsReasoning(s,lease);await noRecoveryRequired();
});

// Fact 3 (premise judge): Deny of a configuration card is the denial itself, nothing else is touched, and the slot settles.
test('r6 root G: Deny of a routing card settles the slot, and the session takes the next change',async()=>{
 const m=await h.machine({scripts:[okReply]});const s=m.session;const lease=(await s.claim()).lease;await pendingClear(s);
 const saved=await opId(await switchRouting(s,lease));
 expect((await answerCard(s,lease,saved,'deny')).status).toBe(200);
 expect(await finalOp<Control['ConfigReceipt']>(s,saved)).toMatchObject({status:'rejected'});
 await pendingClear(s);expect((await s.read()).config).toMatchObject({configVersion:1});
 await acceptsReasoning(s,lease);await noRecoveryRequired();
});

// Root F: a suspended misfiled item is removed through the real bridge; its reauthorization is refused before a command is sent.
test('r6 root F: a suspended misfiled config item is removable, its reauthorization is refused, and the session then takes a level change and a turn',async()=>{
 const {m,s,lease:first,head}=await misfiledHead();
 const released=await success<Control['ControllerReceipt']>(await settled(async()=>{const c=await s.read();return s.post('/controller/release',{expectedSessionVersion:c.version,controller:s.binding(first)});}));await wait(s.read,v=>v.controller?.state==='released');
 const lease=(await s.claim(60,'takeover',{previousReleaseReceiptId:released.receiptId})).lease;
 expect(await wait(()=>states(s),v=>v.length===1&&v[0]![1]==='suspended')).toEqual([['config','suspended']]);await pendingClear(s);
 const before=(await h.hubCommands()).filter(c=>c.envelope.kind==='reauthorize-queue').length;
 const current=await s.read();const page=await s.queue();const now=page.items.find(i=>i.queueItemId===head.queueItemId)!;
 const reauthorized=await s.post(`/queue/${head.queueItemId}/reauthorize`,{expectedSessionVersion:current.version,expectedQueueVersion:page.queueVersion,expectedItemVersion:now.version,queueItemId:head.queueItemId,originalOperationId:head.operationId,expectedConfigVersion:current.config.configVersion,controller:s.binding(lease),association:{mode:'ad-hoc',profileConsentVersion:1}});
 expect(reauthorized.status).toBe(409);expect(await reauthorized.json()).toMatchObject({error:{code:'invalid-arguments'}});
 expect((await h.hubCommands()).filter(c=>c.envelope.kind==='reauthorize-queue').length).toBe(before);expect(pendingHeld(s)).toBe(false);
 expect((await deleteItem(s,lease,head.queueItemId)).status).toBe(200);
 expect(await wait(()=>states(s),v=>v.length===0)).toEqual([]);await pendingClear(s);
 await acceptsReasoning(s,lease);
 const next=await s.turn(lease,'After the removal');await s.waitRun(next.runId!,v=>v.state==='succeeded');
 expect(m.provider.requests.at(-1)?.options?.reasoning).toBe('low');
 await noRecoveryRequired();
});

// Root F, the other direction: a well-formed suspended item keeps today's rule through the real Hub (reauthorize only).
test('r6 root F: a well-formed suspended item is not removable through the Hub',async()=>{
 const m=await h.machine({scripts:[callRound('patch-waiting','apply_patch',newFilePatch('held.txt','held')),okReply]});const s=m.session;
 const first=(await s.claim()).lease;const turn=await s.turn(first,'Busy behind an approval');await s.approval(turn.runId!);
 await s.turn(first,'Queued literal message');
 const released=await success<Control['ControllerReceipt']>(await settled(async()=>{const c=await s.read();return s.post('/controller/release',{expectedSessionVersion:c.version,controller:s.binding(first)});}));await wait(s.read,v=>v.controller?.state==='released');
 const second=(await s.claim(60,'takeover',{previousReleaseReceiptId:released.receiptId})).lease;
 await wait(s.read,v=>v.state==='paused');await success(await s.cancel(second,turn.runId!));await s.waitRun(turn.runId!,v=>v.state==='cancelled');
 const items=await wait(s.queue,v=>v.items.length>0&&v.items.every(i=>i.state==='suspended'));await wait(s.read,v=>v.state==='idle');await pendingClear(s);
 const refused=await deleteItemOnce(s,second,items.items[0]!.queueItemId);
 expect(refused.status).toBe(409);expect(await states(s)).toEqual([['message','suspended']]);
});
async function deleteItemOnce(s:Session,lease:Control['ControllerLease'],queueItemId:string){const c=await s.read();const p=await s.queue();const it=p.items.find(i=>i.queueItemId===queueItemId)!;return s.post(`/queue/${queueItemId}`,{expectedSessionVersion:c.version,controller:s.binding(lease),expectedQueueVersion:p.queueVersion,expectedItemVersion:it.version,queueItemId},undefined,'DELETE');}

// Mutant M6-HUB-9: the Hub's admission of a ConfigChange needs every candidate ready, not only publishing the level.
test('r6: the Hub refuses a config change naming a candidate that publishes the level but is not connected',async()=>{
 const down:Control['RoutingAvailability']['candidates'][number]={candidateId:'down',providerId:'scripted',modelId:'down',reasoningEfforts:['none'],available:false,reason:'not-connected',privacyClass:'local',costClass:'local'};
 const m=await h.machine({candidates:[localCandidate,down],scripts:[okReply]});const s=m.session;const lease=(await s.claim()).lease;await pendingClear(s);
 const refused=await putConfig(s,lease,{baselineCandidateId:'down',routing:{enabled:false,profileId:'local',candidateIds:['down'],fallbackCandidateId:'down'}});
 expect(refused.status).toBe(409);expect(await refused.json()).toMatchObject({error:{code:'candidate-unavailable'}});
 expect(await pendingHeld(s)).toBe(false);
});

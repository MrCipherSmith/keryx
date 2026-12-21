import {expect,test} from 'bun:test';
import path from 'node:path';
import {bridgeHarness,gated,wait,newFilePatch,type Session} from './bridge.test-support';
import {okReply,callRound} from '../../commands/agent.test-helpers';
import {success,hubSessionPending} from '../../hub/remote-v2/fixture.test-support';
import type {Control} from '../../remote-control/protocol';
import type {NativeCommandContribution} from '../../session/commands/handlers';

const h=bridgeHarness();
/** Retries a session mutation that re-reads its pins while Hub still applies the previous accepted operation or a version moved under it. */
async function settled(attempt:()=>Promise<Response>){let response!:Response;await wait(async()=>{response=await attempt();if(response.status!==409)return true;const body=await response.clone().json() as {error:{code:string;message:string}};return body.error.code!=='stale-version'&&!body.error.message.includes('waiting for machine application');},v=>v);return response;}
/** A workspace command that may wait for the idle boundary; it records each actual execution. */
function queuedWorkspaceCommand(log:string[]):NativeCommandContribution{return {entry:{commandName:'risk',summary:'Queued workspace fixture',handlerId:'native.fixture.risk',inputSchema:{type:'object',additionalProperties:false,properties:{},required:[]},resultSchema:{type:'string',maxLength:32768},mutationClass:'workspace',states:['idle'],busyPolicy:'queue-at-idle',confirmation:'none',availability:'available',reason:'explicit-test-fixture'},async execute(){log.push('command');return {actual:true};}};}
async function reauthorize(s:Session,lease:Control['ControllerLease'],item:Control['QueueItem']){return settled(async()=>{const current=await s.read();const page=await s.queue();const now=page.items.find(i=>i.queueItemId===item.queueItemId)!;return s.post(`/queue/${item.queueItemId}/reauthorize`,{expectedSessionVersion:current.version,expectedQueueVersion:page.queueVersion,expectedItemVersion:now.version,queueItemId:item.queueItemId,originalOperationId:item.operationId,expectedConfigVersion:current.config.configVersion,controller:s.binding(lease),association:{mode:'ad-hoc',profileConsentVersion:1}});});}

/** Answers a configuration change's confirmation card with allow-once, pinned to the session as it is now. */
async function allowConfig(s:Session,lease:Control['ControllerLease'],operationId:string){
 const shown=await wait(()=>s.operation<Control['ConfigReceipt']>(operationId),v=>v.status==='confirmation-required');
 await success(await settled(async()=>{const c=await s.read();return s.post('/config/confirm',{expectedSessionVersion:c.version,controller:s.binding(lease),confirmationId:shown.confirmation!.confirmationId,operationDigest:shown.confirmation!.operationDigest,policyDigest:shown.confirmation!.policyDigest,decision:'allow-once'});}));
}
const states=async(s:Session)=>(await s.queue()).items.filter(i=>i.state!=='removed').sort((a,b)=>a.position-b.position).map(i=>[i.kind,i.state]);
test('controller claim refreshes pins when an applied native release overtakes its captured snapshot',async()=>{
 const m=await h.machine();const s=m.session,first=(await s.claim()).lease;
 await wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
 const original=globalThis.fetch,extra:Record<string,unknown>={},statuses:number[]=[];let interleaved=false;
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const request=new Request(input,init),url=new URL(request.url);
  if(!interleaved&&request.method==='GET'&&url.pathname===s.path){
   interleaved=true;
   // Capture the real GET before the native release; return it only after the
   // release has applied. The helper's ensuing CAS must now be stale.
   const captured=await original(request),before=await captured.clone().json() as Control['SessionRecord'];
   const released=await success<Control['ControllerReceipt']>(await s.post('/controller/release',{expectedSessionVersion:before.version,controller:s.binding(first)}));
   extra.previousReleaseReceiptId=released.receiptId;
   await wait(s.read,v=>v.controller?.state==='released');
   await wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
   return captured;
  }
  const response=await original(request);
  if(request.method==='POST'&&url.pathname===s.path+'/controller/claim')statuses.push(response.status);
  return response;
 }) as typeof globalThis.fetch;
 try {
  const second=(await s.claim(60,'takeover',extra)).lease;
  expect(interleaved).toBe(true);expect(statuses).toEqual([409,200]);expect(second.controllerLeaseId).not.toBe(first.controllerLeaseId);
  expect((await s.read()).controller?.controllerLeaseId).toBe(second.controllerLeaseId);
 } finally {globalThis.fetch=original;}
});

test('controller claim does not retry a real controller conflict',async()=>{
 const m=await h.machine(),s=m.session,first=(await s.claim()).lease;
 await wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
 const before=await s.read();await success(await s.post('/controller/release',{expectedSessionVersion:before.version,controller:s.binding(first)}));
 await wait(s.read,v=>v.controller?.state==='released');await wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
 const original=globalThis.fetch,codes:string[]=[];
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const request=new Request(input,init),response=await original(request);
  if(request.method==='POST'&&new URL(request.url).pathname===s.path+'/controller/claim')codes.push((await response.clone().json() as {error:{code:string}}).error.code);
  return response;
 }) as typeof globalThis.fetch;
 try {await expect(s.claim(60,'takeover',{previousReleaseReceiptId:'not-the-accepted-release'})).rejects.toThrow();expect(codes).toEqual(['controller-conflict']);}
 finally {globalThis.fetch=original;}
});

test('controller claim bounds repeated stale-version refusals to four fresh reads',async()=>{
 const m=await h.machine(),s=m.session,original=globalThis.fetch,codes:string[]=[];let reads=0;
 const staleVersion=(await s.read()).version+1;
 globalThis.fetch=(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const request=new Request(input,init),url=new URL(request.url),response=await original(request);
  if(request.method==='GET'&&url.pathname===s.path)reads++;
  if(request.method==='POST'&&url.pathname===s.path+'/controller/claim')codes.push((await response.clone().json() as {error:{code:string}}).error.code);
  return response;
 }) as typeof globalThis.fetch;
 try {await expect(s.claim(60,'claim',{expectedSessionVersion:staleVersion})).rejects.toThrow();expect(codes).toEqual(Array(4).fill('stale-version'));expect(reads).toBe(4);expect((await s.read()).controller).toBeNull();}
 finally {globalThis.fetch=original;}
});

test('R2.1 a mixed queue across a controller generation change keeps FIFO, suspends every item and applies each exactly once after fresh grants',async()=>{
 const log:string[]=[];
 const m=await h.machine({contributions:[queuedWorkspaceCommand(log)],scripts:[callRound('patch-waiting','apply_patch',newFilePatch('held.txt','held')),okReply,okReply]});const s=m.session;
 const first=(await s.claim()).lease;const turn=await s.turn(first,'Busy behind an approval');await s.approval(turn.runId!);
 // Behind the busy run: a literal message, a queued configuration and a queued workspace command, then a replacement of the message.
 const message=await s.turn(first,'Queued literal message');expect(message.status).toBe('queued');
 // Flow 550: a configuration change keeps the stored level, so the queued change turns routing on; a routing change asks first, and the allowed change queues.
 const queuedConfig=await success<Control['ConfigReceipt']>(await settled(async()=>{const c=await s.read();return s.post('/config',{expectedSessionVersion:c.version,expectedConfigVersion:1,controller:s.binding(first),baselineCandidateId:'scripted:m',reasoningEffort:'none',routing:{...c.config.routing,enabled:true},busyPolicy:'queue-at-idle'},undefined,'PUT');}));expect(queuedConfig.status).toBe('queued');
 await allowConfig(s,first,queuedConfig.operationId);await wait(s.queue,v=>v.items.some(i=>i.operationId===queuedConfig.operationId&&i.state==='queued'));
 expect((await success<Control['CommandOutcome']>(await settled(()=>s.invoke(first,'risk',{},{busyPolicy:'queue-at-idle',association:{mode:'ad-hoc',profileConsentVersion:1}})))).status).toBe('queued');
 const original=(await wait(s.queue,v=>v.items.length>=3)).items.find(i=>i.operationId===message.operationId)!;
 await success(await settled(async()=>{const c=await s.read();const p=await s.queue();const it=p.items.find(i=>i.queueItemId===original.queueItemId)!;return s.post(`/queue/${original.queueItemId}`,{expectedSessionVersion:c.version,controller:s.binding(first),expectedQueueVersion:p.queueVersion,expectedItemVersion:it.version,text:'Replacement literal message',queueItemId:original.queueItemId},undefined,'PATCH');}));
 expect(await wait(()=>states(s),v=>v.length===3&&v.every(([,state])=>state==='queued'))).toEqual([['message','queued'],['config','queued'],['command','queued']]);
 // The generation changes: an applied release and a takeover. The waiting approval is denied and the paused run is cancelled by the new holder.
 const released=await success<Control['ControllerReceipt']>(await settled(async()=>{const c=await s.read();return s.post('/controller/release',{expectedSessionVersion:c.version,controller:s.binding(first)});}));await wait(s.read,v=>v.controller?.state==='released');
 const second=(await s.claim(60,'takeover',{previousReleaseReceiptId:released.receiptId})).lease;expect(second.controllerLeaseId).not.toBe(first.controllerLeaseId);
 await wait(s.read,v=>v.state==='paused');await success(await s.cancel(second,turn.runId!));await s.waitRun(turn.runId!,v=>v.state==='cancelled');
 expect(await wait(()=>states(s),v=>v.every(([,state])=>state==='suspended'))).toEqual([['message','suspended'],['config','suspended'],['command','suspended']]);
 expect(m.provider.requests).toHaveLength(1);expect(log).toEqual([]);expect((await s.read()).config.configVersion).toBe(1);expect(await Bun.file(path.join(m.state.cwd,'held.txt')).exists()).toBe(false);
 // Fresh grants in reverse order: the suspended head still fences every later item.
 const suspended=(await s.queue()).items.filter(i=>i.state==='suspended').sort((a,b)=>a.position-b.position);
 for(const item of [suspended[2]!,suspended[1]!])expect((await reauthorize(s,second,item)).status).toBe(200);
 await Bun.sleep(500);expect(await states(s)).toEqual([['message','suspended'],['config','queued'],['command','queued']]);expect(m.provider.requests).toHaveLength(1);expect(log).toEqual([]);expect((await s.read()).config.configVersion).toBe(1);
 expect((await reauthorize(s,second,suspended[0]!)).status).toBe(200);
 // The message turn runs once with the replacement text, then the configuration applies once; the command pinned to the old configuration is suspended again.
 // The reauthorized configuration is a new operation, so its routing change asks again before it applies.
 const replacement=(await s.queue()).items.find(i=>i.kind==='config'&&i.state==='queued')!;await allowConfig(s,second,replacement.operationId);
 await wait(()=>states(s),v=>v[1]?.[1]==='applied'&&v[2]?.[1]==='suspended');const config=await s.read();expect(config.config.configVersion).toBe(2);expect(config.config.routing.enabled).toBe(true);expect(config.config.reasoningEffort).toBe('none');
 expect(m.provider.requests).toHaveLength(2);expect(JSON.stringify(m.provider.requests[1])).toContain('Replacement literal message');expect(JSON.stringify(m.provider.requests[1])).not.toContain('Queued literal message');expect(log).toEqual([]);
 const pinned=(await s.queue()).items.find(i=>i.kind==='command'&&i.state==='suspended')!;expect((await reauthorize(s,second,pinned)).status).toBe(200);
 await wait(async()=>log.length,v=>v===1);const admitted=await wait(async()=>(await s.queue()).items.find(i=>i.kind==='command'&&i.state==='admitted'),v=>v!==undefined);expect((await wait(()=>s.operation<Control['CommandOutcome']>(admitted!.operationId),v=>v.status==='applied')).result).toBe('{"actual":true}');await Bun.sleep(300);
 expect(log).toEqual(['command']);expect(m.provider.requests).toHaveLength(2);expect((await s.read()).config.configVersion).toBe(2);
 expect((await h.hubCommands()).filter(c=>c.receipt?.errorCode==='recovery-required')).toEqual([]);
},60000);
import {localCandidate} from './bridge.test-support';
const metered:Control['RoutingAvailability']['candidates'][number]={candidateId:'metered',providerId:'scripted',modelId:'metered',reasoningEfforts:['none'],available:true,reason:'none',privacyClass:'approved-egress',costClass:'metered'};
async function card(s:Session,lease:Control['ControllerLease'],busyPolicy:'reject'|'queue-at-idle'='reject'){
 const pending=await success<Control['ConfigReceipt']>(await settled(async()=>{const c=await s.read();return s.post('/config',{expectedSessionVersion:c.version,expectedConfigVersion:c.config.configVersion,controller:s.binding(lease),baselineCandidateId:'metered',reasoningEffort:'none',routing:{enabled:false,profileId:'local',candidateIds:['metered'],fallbackCandidateId:'metered'},busyPolicy},undefined,'PUT');}));
 return {pending,card:busyPolicy==='reject'?await wait(()=>s.operation<Control['ConfigReceipt']>(pending.operationId),v=>v.status==='confirmation-required'):undefined};}
const confirm=(s:Session,lease:Control['ControllerLease'],c:Control['ConfigReceipt'],digest:string,key?:string)=>s.post('/config/confirm',{expectedSessionVersion:c.sessionVersion,controller:s.binding(lease),confirmationId:c.confirmation!.confirmationId,operationDigest:c.confirmation!.operationDigest,policyDigest:digest,decision:'allow-once'},key);
test('R2.3 two concurrent answers to one native confirmation card apply it at most once',async()=>{
 const m=await h.machine({candidates:[localCandidate,metered],scripts:[okReply]});const s=m.session;const lease=(await s.claim()).lease;
 const {pending,card:shown}=await card(s,lease);expect((await s.read()).config.baselineCandidateId).toBe('scripted:m');
 const answers=await Promise.all([confirm(s,lease,shown!,m.digest,'confirm-one'),confirm(s,lease,shown!,m.digest,'confirm-two')]);
 expect(answers.map(a=>a.status).sort()).toEqual([200,409]);
 const applied=await wait(()=>s.operation<Control['ConfigReceipt']>(pending.operationId),v=>v.status==='applied');expect(applied.configVersion).toBe(2);
 await Bun.sleep(300);const config=(await s.read()).config;expect(config.configVersion).toBe(2);expect(config.baselineCandidateId).toBe('metered');expect(m.provider.requests).toHaveLength(0);
 // A late repeat of the applied answer changes nothing.
 expect((await confirm(s,lease,shown!,m.digest,'confirm-three')).status).toBe(409);expect((await s.read()).config.configVersion).toBe(2);
});
test('R2.3 an answer after the controller changed is refused for the old and the new holder and the card never applies',async()=>{
 const m=await h.machine({candidates:[localCandidate,metered],scripts:[okReply]});const s=m.session;const first=(await s.claim()).lease;const {pending,card:shown}=await card(s,first);
 const released=await success<Control['ControllerReceipt']>(await settled(async()=>{const c=await s.read();return s.post('/controller/release',{expectedSessionVersion:c.version,controller:s.binding(first)});}));await wait(s.read,v=>v.controller?.state==='released');
 const second=(await s.claim(60,'takeover',{previousReleaseReceiptId:released.receiptId})).lease;
 const answer=async(lease:Control['ControllerLease'])=>{const current=await s.read();return s.post('/config/confirm',{expectedSessionVersion:current.version,controller:s.binding(lease),confirmationId:shown!.confirmation!.confirmationId,operationDigest:shown!.confirmation!.operationDigest,policyDigest:m.digest,decision:'allow-once'});};
 for(const lease of [first,second]){const refused=await answer(lease);expect(refused.status).toBe(409);}
 expect((await confirm(s,first,shown!,m.digest)).status).toBe(409);
 await Bun.sleep(300);expect((await s.read()).config.configVersion).toBe(1);expect((await s.read()).config.baselineCandidateId).toBe('scripted:m');expect((await s.operation<Control['ConfigReceipt']>(pending.operationId)).status).not.toBe('applied');
});
test('R2.3 an answer after the confirmation card naturally expired is refused and the card never applies',async()=>{
 // A shortened native decision window: the host computes the card deadline, and Hub refuses the late answer on its own clock.
 const m=await h.machine({decisionTtlMs:3000,candidates:[localCandidate,metered],scripts:[okReply]});const s=m.session;const lease=(await s.claim()).lease;const {pending,card:shown}=await card(s,lease);
 const deadline=Date.parse(shown!.confirmation!.expiresAt);expect(deadline-Date.now()).toBeLessThanOrEqual(3000);
 await Bun.sleep(Math.max(0,deadline-Date.now()+300));
 const late=await confirm(s,lease,shown!,m.digest);expect(late.status).toBe(409);expect(await late.json()).toMatchObject({error:{code:'approval-expired'}});
 await Bun.sleep(300);const after=await s.read();expect(after.config.configVersion).toBe(1);expect(after.config.baselineCandidateId).toBe('scripted:m');
 expect((await s.operation<Control['ConfigReceipt']>(pending.operationId)).status).not.toBe('applied');expect((await h.hubCommands()).filter(c=>c.envelope.kind==='confirm-command')).toEqual([]);
});
test('R2.3 without a composition override a native confirmation card stays answerable for the frozen 120 s',async()=>{
 const m=await h.machine({candidates:[localCandidate,metered],scripts:[okReply]});const s=m.session;const lease=(await s.claim()).lease;const before=Date.now();const {card:shown}=await card(s,lease);
 const window=Date.parse(shown!.confirmation!.expiresAt)-before;expect(window).toBeGreaterThan(115_000);expect(window).toBeLessThanOrEqual(120_000+5_000);
});

// Review r5 root B: `reasoning`'s catalogue entry allows only `reject`. Sent to wait for the idle boundary, it is refused at the
// Hub's invoke route by the host's own rule, so no machine of any release receives it. A machine before the RR-201 host fix
// queued it as a config item that no Hub delivery admits, which fenced the session's queue for good.
test('review r5 root B: the Hub refuses a reasoning command sent to wait for idle at its route, and the session stays healthy',async()=>{
 const m=await h.machine({scripts:[okReply,okReply]});const s=m.session;const release=gated(m.provider);
 const lease=(await s.claim()).lease;const turn=await s.turn(lease,'Busy until the test releases it');await s.waitRun(turn.runId!,v=>v.state==='running');
 try{
  const refused=await settled(()=>s.invoke(lease,'reasoning',{effort:'low'},{busyPolicy:'queue-at-idle'}));
  expect(refused.status).toBe(409);expect(await refused.json()).toMatchObject({error:{code:'session-busy'}});
  // Refused at the route: the machine was sent nothing to refuse, and nothing is queued anywhere.
  expect((await h.hubCommands()).filter(c=>c.envelope.kind==='invoke-command')).toEqual([]);
  expect(await states(s)).toEqual([]);
  release();
  await s.waitRun(turn.runId!,v=>v.state==='succeeded');await wait(s.read,v=>v.state==='idle');
  await wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
  // Idle does not make the policy acceptable either; sent as its entry allows, the same command applies.
  const idleRefused=await settled(()=>s.invoke(lease,'reasoning',{effort:'low'},{busyPolicy:'queue-at-idle'}));expect(idleRefused.status).toBe(409);
  const chosen=await success<Control['CommandOutcome']>(await settled(()=>s.invoke(lease,'reasoning',{effort:'low'})));
  expect((await wait(()=>s.operation<Control['CommandOutcome']>(chosen.operationId),v=>v.status!=='queued')).status).toBe('applied');
  expect((await wait(s.read,v=>v.config.reasoningEffort==='low')).config.configVersion).toBe(2);
  await wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
  const next=await s.turn(lease,'After the refused command');await s.waitRun(next.runId!,v=>v.state==='succeeded');
  expect(m.provider.requests.at(-1)?.options?.reasoning).toBe('low');
  expect(await states(s)).toEqual([]);
 } finally {release();}
});

// Review r5 (verifier observation): the host refuses a lowered `reasoning` sent with `reject` behind a running turn. A busy
// refusal precedes every effect, so it is reported as busy; reported as `forbidden`, the bridge answered recovery-required and
// the Hub's session kept its pending operation, refusing every later mutation as session-busy.
test('review r5: a reasoning command refused busy behind a running turn settles the Hub, and later mutations go through',async()=>{
 const m=await h.machine({scripts:[okReply,okReply]});const s=m.session;const release=gated(m.provider);
 const lease=(await s.claim()).lease;const turn=await s.turn(lease,'Busy until the test releases it');await s.waitRun(turn.runId!,v=>v.state==='running');
 try{
  const invoked=await success<Control['CommandOutcome']>(await settled(()=>s.invoke(lease,'reasoning',{effort:'low'})));
  expect(await wait(()=>s.operation<Control['CommandOutcome']>(invoked.operationId),v=>v.status==='rejected')).toMatchObject({status:'rejected',errorCode:'busy'});
  await wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
  expect((await h.hubCommands()).filter(c=>c.receipt?.errorCode==='recovery-required')).toEqual([]);
  release();
  await s.waitRun(turn.runId!,v=>v.state==='succeeded');await wait(s.read,v=>v.state==='idle');
  const chosen=await success<Control['CommandOutcome']>(await settled(()=>s.invoke(lease,'reasoning',{effort:'low'})));
  expect((await wait(()=>s.operation<Control['CommandOutcome']>(chosen.operationId),v=>v.status!=='queued')).status).toBe('applied');
  expect((await s.read()).config).toMatchObject({configVersion:2,reasoningEffort:'low'});
 } finally {release();}
});

/** `reasoning` under an entry that lets it wait: the host lowers it and queues a config item backed by the CommandInvoke, the item a machine before the RR-201 host fix queued under any entry. */
const waitingReasoning:NativeCommandContribution={entry:{commandName:'reasoning',summary:'Set reasoning effort',handlerId:'native.reasoning',inputSchema:{type:'object',additionalProperties:false,properties:{effort:{type:'string',maxLength:16,enum:['none','minimal','low','medium','high','xhigh','max']}},required:['effort']},resultSchema:{type:'string',maxLength:32768},mutationClass:'session',states:['idle','busy','paused'],busyPolicy:'queue-at-idle',confirmation:'none',availability:'available',reason:'explicit-test-fixture'},async execute(){throw new Error('The host lowers reasoning; this handler never runs');}};
// Review r5 root B: a config item whose request is a lowered command, not a ConfigChange, is listed in the Hub queue, never
// delivered as a config change, and removed through the Hub; the session then takes a turn.
test('review r5 root B: a config item queued from a reasoning command is listed, never delivered, removed through the Hub, and the session then takes a turn',async()=>{
 const m=await h.machine({contributions:[waitingReasoning],scripts:[okReply,okReply]});const s=m.session;const release=gated(m.provider);
 const lease=(await s.claim()).lease;const turn=await s.turn(lease,'Busy until the test releases it');await s.waitRun(turn.runId!,v=>v.state==='running');
 try{
  const invoked=await success<Control['CommandOutcome']>(await settled(()=>s.invoke(lease,'reasoning',{effort:'low'},{busyPolicy:'queue-at-idle'})));
  const listed=(await wait(s.queue,v=>v.items.some(i=>i.operationId===invoked.operationId))).items.find(i=>i.operationId===invoked.operationId)!;
  expect(listed).toMatchObject({kind:'config',state:'queued'});
  release();
  await s.waitRun(turn.runId!,v=>v.state==='succeeded');await wait(s.read,v=>v.state==='idle');
  await wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
  // Idle with the item at the head: the Hub never delivers it as a config change, and it fences the queue. A delivery is written with the
  // idle projection the waits above observed (same transaction), so its command row and pending slot exist by now; no sleep is needed.
  expect(hubSessionPending(h.hub().dataDir,s.sessionId)).toBe(false);
  expect((await h.hubCommands()).filter(c=>c.envelope.kind==='change-config')).toEqual([]);
  expect(await states(s)).toEqual([['config','queued']]);
  expect((await s.read()).config).toMatchObject({configVersion:1,reasoningEffort:'none'});
  // The operator removes it through the Hub: the machine's own remove-queue takes it out.
  const removed=await settled(async()=>{const c=await s.read();const p=await s.queue();const it=p.items.find(i=>i.queueItemId===listed.queueItemId)!;return s.post(`/queue/${listed.queueItemId}`,{expectedSessionVersion:c.version,controller:s.binding(lease),expectedQueueVersion:p.queueVersion,expectedItemVersion:it.version,queueItemId:listed.queueItemId},undefined,'DELETE');});
  expect(removed.status).toBe(200);
  expect(await wait(()=>states(s),v=>v.length===0)).toEqual([]);
  await wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
  const next=await s.turn(lease,'After the removal');await s.waitRun(next.runId!,v=>v.state==='succeeded');
  expect(m.provider.requests).toHaveLength(2);expect((await s.read()).config).toMatchObject({configVersion:1,reasoningEffort:'none'});
  expect((await h.hubCommands()).filter(c=>c.receipt?.errorCode==='recovery-required')).toEqual([]);
 } finally {release();}
});

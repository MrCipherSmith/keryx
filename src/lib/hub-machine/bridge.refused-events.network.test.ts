import {expect,test} from 'bun:test';
import {readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {bridgeHarness,gated,newFilePatch,wait,type Machine,type MachineOptions,type Session} from './bridge.test-support';
import {success} from '../../hub/remote-v2/fixture.test-support';
import {openHubStore} from '../../hub/store';
import {expirePendingCommands} from '../../hub/remote-v2/delivery';
import {callRound,okReply} from '../../commands/agent.test-helpers';
import type {Control} from '../../remote-control/protocol';
import type {NativeCommandContribution} from '../../session/commands/handlers';
import type {MachineBridge} from './bridge';
import {MachineExecutionPool} from './pool';
import {currentProcessIdentity} from './process-identity';

/**
 * One session event the Hub refuses used to stop that session's stream for good and, after one dropped connection, to keep the whole
 * machine offline. Everything here runs through the real Hub, bridge and native host.
 */
type Lease=Control['ControllerLease'];
type Card=Control['CommandConfirmationRequest'];
type StoredCommand={operationId:string;status:string;receipt?:{status:string;errorCode:string|null};envelope:{kind:string;commandId:string}};
const h=bridgeHarness();
/** macOS keeps its temp directory behind a symlink, which the same-checkout resume compares by path. */
const base=process.platform==='darwin'?'/private/tmp':tmpdir();
const adHoc={mode:'ad-hoc',profileConsentVersion:1} as const;
const routed={routing:{enabled:true,profileId:'local',candidateIds:['scripted:m'],fallbackCandidateId:'scripted:m'}};
let executed=0;
const risk:NativeCommandContribution={entry:{commandName:'risk',summary:'Fixture workspace command that asks a human',handlerId:'native.fixture.risk',inputSchema:{type:'object',additionalProperties:false,properties:{},required:[]},
 resultSchema:{type:'string',maxLength:32768},mutationClass:'workspace',states:['idle'],busyPolicy:'reject',confirmation:'human',availability:'available',reason:'explicit-test-fixture'},async execute(){executed++;return 'done';}};
/** The bridge fields these tests watch or interrupt; nothing under test is replaced. */
type CommandFrame={payload:{commandId:string;kind:string;expiresAt:string;target?:{runId?:string}}};
type Inside={hosted:Map<string,{host:{cancel(input:{request:{expectedSessionVersion:number}}):Promise<{status:string}>}}>;command(frame:CommandFrame):Promise<void>;ready:boolean;connection:{socket:WebSocket;authorization(...args:unknown[]):Promise<unknown>};ledger:{appendEvent(stream:string,payload:(seq:number)=>unknown):number;recordDaemon(daemon:object):void};flushOutbox():void};
const inside=(bridge:MachineBridge)=>bridge as unknown as Inside;
const machine=(options:MachineOptions={})=>h.machine({base,checkouts:2,scripts:Array.from({length:8},()=>okReply),...options});
const slot=(s:Session)=>h.hubState(db=>(JSON.parse(db.query<{body:string},[string]>('SELECT body FROM remote_session WHERE id=?').get(s.sessionId)!.body) as {pending?:{kind:string}}).pending?.kind??null);
const free=(s:Session)=>wait(()=>slot(s),value=>value===null);
const commands=async(kind:string)=>(await h.hubState(db=>db.query<{body:string},[]>('SELECT body FROM remote_command').all().map(row=>JSON.parse(row.body) as StoredCommand))).filter(c=>c.envelope.kind===kind);
/** A mutation the Hub refuses only because the previous one is still being applied is asked again. */
async function settled<T>(attempt:()=>Promise<Response>):Promise<T>{
 let response!:Response;
 await wait(async()=>{response=await attempt();if(response.status!==409)return true;const {error}=await response.clone().json() as {error:{code:string;message:string}};return error.code!=='stale-version'&&!error.message.includes('waiting for machine application');},done=>done);
 return success<T>(response);
}
async function runTurn(s:Session,lease:Lease,text:string){const turn=await settled<Control['TurnReceipt']>(()=>s.message(lease,text));await s.waitRun(turn.runId!,run=>run.state==='succeeded');await free(s);}
async function claimed(s:Session):Promise<Lease>{const {lease}=await s.claim(60);await free(s);return lease;}
/** Drops the connection as a network fault does and waits until the machine takes work again. */
async function reconnect(bridge:MachineBridge){const {connection}=inside(bridge);connection.socket.close();await wait(async()=>inside(bridge).ready&&inside(bridge).connection!==connection,ready=>ready);}
/** Asks for the routing change that needs a human answer. */
async function configCard(s:Session,lease:Lease):Promise<{operationId:string;card:Card}>{
 const {operationId}=await settled<{operationId:string}>(async()=>{const c=await s.read();return s.post('/config',{expectedSessionVersion:c.version,expectedConfigVersion:c.config.configVersion,controller:s.binding(lease),baselineCandidateId:c.config.baselineCandidateId,reasoningEffort:c.config.reasoningEffort,...routed,busyPolicy:'reject'},undefined,'PUT');});
 const operation=await wait(()=>s.operation<{status:string;confirmation:Card|null}>(operationId),v=>v.status==='confirmation-required');await free(s);return {operationId,card:operation.confirmation!};
}
/** Starts the workspace command: the Hub reserves its run and the machine its slot, and both wait for the human. */
async function waitingCommand(s:Session,lease:Lease){
 const {operationId}=await settled<{operationId:string}>(()=>s.invoke(lease,'risk',{},{association:adHoc}));
 const operation=await wait(()=>s.operation<{status:string;runId:string;confirmation:Card|null}>(operationId),v=>v.status==='confirmation-required');await free(s);
 return {operationId,runId:operation.runId,card:operation.confirmation!};
}
const answer=(s:Session,lease:Lease,card:Card,route:'/config/confirm'|'/commands/confirm',decision:'allow-once'|'deny'='allow-once')=>settled<{operationId:string}>(async()=>s.post(route,{expectedSessionVersion:(await s.read()).version,controller:s.binding(lease),confirmationId:card.confirmationId,operationDigest:card.operationDigest,policyDigest:card.policyDigest,decision}));
/** What a waiting command leaves once it can no longer be allowed: an ended run, a free slot, and a command that never ran. */
async function commandEnded(m:Machine,s:Session,runId:string){await s.waitRun(runId,run=>run.state==='rejected');await wait(()=>h.poolRows(m.state),rows=>rows===0);expect(executed).toBe(0);}
async function newSession(m:Machine,title:string):Promise<Session>{
 const {inventory}=await h.get<{inventory:{inventoryVersion:number;checkouts:Array<{checkoutId:string;headSha:string}>}}>(`/hub/v2/machines/${m.state.machine.machineId}`);
 const made=await success<{sessionId:string}>(await h.post(`/hub/v2/projects/${h.hub().project.id}/sessions`,{machineId:m.state.machine.machineId,checkoutId:'checkout',agentProfileId:'fixture',expectedInventoryVersion:inventory.inventoryVersion,expectedHeadSha:inventory.checkouts.find(c=>c.checkoutId==='checkout')!.headSha,capabilityDigest:m.digest,policyDigest:m.digest,title}));
 const s=h.sessionHandle(made.sessionId,m.catalogue.catalogueDigest);await wait(s.read,v=>v.state==='idle');await free(s);return s;
}

test('a card answer the host refuses is told to the operator, and its session and machine go on',async()=>{
 const m=await machine();const [s,other]=[m.session,m.sessions[1]!];const lease=await claimed(s);const {card}=await configCard(s,lease);
 const release=gated(m.provider);const running=await settled<Control['TurnReceipt']>(()=>s.message(lease,'Runs while the card waits'));await s.waitRun(running.runId!,run=>run.state==='running');await free(s);
 // The turn ends between the Hub's authorization of the answer and the host's application of it: the answer names a version that is gone.
 const {connection}=inside(m.bridge);const authorize=connection.authorization.bind(connection);
 connection.authorization=async(...args)=>{const grant=await authorize(...args);if((await commands('confirm-command')).some(c=>c.envelope.commandId===args[0])){connection.authorization=authorize;release();await wait(s.read,v=>v.state==='idle'&&v.activeRunId===null);}return grant;};
 await answer(s,lease,card,'/config/confirm');
 const [confirm]=await wait(()=>commands('confirm-command'),all=>all.some(c=>c.receipt!==undefined));
 await free(s);
 const operation=await h.hub().call(`${s.path}/operations/${confirm!.operationId}`,{cookie:h.hub().cookie});
 expect({status:operation.status,body:await operation.json()}).toMatchObject({status:409,body:{error:{code:'stale-version'}}});
 expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
 await runTurn(s,lease,'The session still works');
 await reconnect(m.bridge);
 await runTurn(s,lease,'And after a dropped connection');await runTurn(other,await claimed(other),'So does the other session');
});

test('an answer to a session that lost its native lease applies nothing and frees the slot',async()=>{
 const m=await machine({checkouts:1,contributions:[risk]});const s=m.session;const lease=await claimed(s);const {card}=await waitingCommand(s,lease);
 // Another process owns the conversation now, as after a wrong takeover on the same machine.
 const owners=[...new Bun.Glob('**/active.lease/owner.json').scanSync({cwd:m.state.root,absolute:true,dot:true})];expect(owners).toHaveLength(1);
 const stolen=JSON.parse(readFileSync(owners[0]!,'utf8')) as Record<string,unknown>;writeFileSync(owners[0]!,JSON.stringify({...stolen,token:'11111111-1111-4111-8111-111111111111',instanceId:'22222222-2222-4222-8222-222222222222'}));
 await answer(s,lease,card,'/commands/confirm');const [confirm]=await wait(()=>commands('confirm-command'),all=>all.some(c=>c.receipt!==undefined));
 expect(confirm!.receipt).toMatchObject({status:'rejected',errorCode:'recovery-required'});await free(s);expect(executed).toBe(0);
});

for(const name of ['new','clear'] as const)test(`/${name} while a workspace command waits on its card ends that command and frees its slot`,async()=>{
 const m=await machine({contributions:[risk],maxConcurrentRuns:1});const s=m.session;const lease=await claimed(s);const {operationId,runId}=await waitingCommand(s,lease);expect(await h.poolRows(m.state)).toBe(1);
 const made=await settled<{sessionId:string}>(()=>s.invoke(lease,name));await commandEnded(m,s,runId);
 expect(await s.operation(operationId)).toMatchObject({status:'rejected',runId});expect((await wait(s.read,v=>v.state==='closed')).state).toBe('closed');
 const next=h.sessionHandle(made.sessionId,m.catalogue.catalogueDigest);await wait(next.read,v=>v.state==='idle');const nextLease=await claimed(next);
 await runTurn(next,nextLease,'First turn of the new session');await reconnect(m.bridge);await runTurn(next,nextLease,'And after a dropped connection');
 expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
});

test('/sessions resume on the same checkout ends the waiting command of the session it leaves',async()=>{
 const m=await machine({contributions:[risk],maxConcurrentRuns:1});const target=m.session;const targetLease=await claimed(target);
 await settled(async()=>target.post('/close',{expectedSessionVersion:(await target.read()).version,controller:target.binding(targetLease),mode:'when-idle'}));const closed=await wait(target.read,v=>v.state==='closed');
 const s=await newSession(m,'Source');const lease=await claimed(s);const {runId}=await waitingCommand(s,lease);
 await settled(()=>s.invoke(lease,'sessions.resume',{sessionId:target.sessionId,expectedSessionVersion:closed.version,controller:target.binding(targetLease),expectedHistoryVersion:closed.historyVersion,expectedWorkspaceBaseline:closed.workspaceBaseline}));
 await commandEnded(m,s,runId);await wait(s.read,v=>v.state==='closed');await wait(target.read,v=>v.state==='idle');await free(target);
 await runTurn(target,targetLease,'A turn in the resumed session');await reconnect(m.bridge);expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
});

test('closing a session ends the workspace command that waits on its card',async()=>{
 const m=await machine({contributions:[risk],maxConcurrentRuns:1});const s=m.session;const lease=await claimed(s);const {runId}=await waitingCommand(s,lease);
 const close=await settled<{operationId:string}>(async()=>s.post('/close',{expectedSessionVersion:(await s.read()).version,controller:s.binding(lease),mode:'when-idle'}));
 await commandEnded(m,s,runId);await wait(s.read,v=>v.state==='closed');expect(await wait(()=>s.operation<{status:string}>(close.operationId),v=>v.status==='applied')).toMatchObject({kind:'close-session'});
 const next=await newSession(m,'Next');await runTurn(next,await claimed(next),'A turn after the close');await reconnect(m.bridge);expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
});

test('cancelling a run that still waits on its card ends it, and the session goes on',async()=>{
 const m=await machine({contributions:[risk],maxConcurrentRuns:1});const s=m.session;const lease=await claimed(s);const {operationId,runId}=await waitingCommand(s,lease);
 await success(await s.cancel(lease,runId));await commandEnded(m,s,runId);expect(await s.operation(operationId)).toMatchObject({status:'rejected'});
 const [cancel]=await wait(()=>commands('cancel-run'),all=>all.some(c=>c.receipt!==undefined));expect(cancel!.receipt).toMatchObject({status:'applied',errorCode:'none'});
 await runTurn(s,lease,'A turn after the cancel');await reconnect(m.bridge);expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
});

test('Deny on the card of a workspace command ends it and frees its slot, and the session goes on',async()=>{
 const m=await machine({contributions:[risk],maxConcurrentRuns:1});const s=m.session;const lease=await claimed(s);const {operationId,runId,card}=await waitingCommand(s,lease);
 await answer(s,lease,card,'/commands/confirm','deny');await commandEnded(m,s,runId);await free(s);expect(await s.operation(operationId)).toMatchObject({status:'rejected'});
 await runTurn(s,lease,'A turn after the Deny');await reconnect(m.bridge);expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
});

test('a takeover ends the workspace command the previous controller left waiting',async()=>{
 const m=await machine({contributions:[risk],maxConcurrentRuns:1});const s=m.session;const lease=await claimed(s);const {runId}=await waitingCommand(s,lease);
 const released=await settled<Control['ControllerReceipt']>(async()=>s.post('/controller/release',{expectedSessionVersion:(await s.read()).version,controller:s.binding(lease)}));await commandEnded(m,s,runId);
 await wait(s.read,v=>v.controller?.state==='released');const next=(await s.claim(60,'takeover',{previousReleaseReceiptId:released.receiptId})).lease;await free(s);await runTurn(s,next,'A turn of the next controller');
});

/** The two records below are what the host wrote before this fix. A machine that holds them is stuck and keeps them when only the Hub is updated. */
test('a machine stuck on a refused card answer comes back without an edit of its ledger',async()=>{
 const m=await machine();const [s,other]=[m.session,m.sessions[1]!];await claimed(s);const otherLease=await claimed(other);
 const now=()=>new Date().toISOString(),record=await s.read(),stream=`session:${s.sessionId}`,common={sessionId:s.sessionId,projectId:s.projectId,checkoutId:'checkout'};const {ledger}=inside(m.bridge);
 // The confirm operation itself is not known to the Hub's session either: only its shape and its place in the stream decide.
 const outcome=ledger.appendEvent(stream,seq=>({...common,sessionEventSeq:seq,observedAt:now(),kind:'command-outcome',outcome:{operationId:'confirm-op-of-an-older-host',sessionId:s.sessionId,commandName:'confirmation',status:'rejected',sessionVersion:record.version,result:null,confirmationId:null,errorCode:'forbidden',confirmation:null,runId:null,turnId:null}}));
 ledger.appendEvent(stream,seq=>({...common,sessionEventSeq:seq,observedAt:now(),kind:'session-state',session:{...record,sessionEventCursor:seq}}));
 expect(outcome).toBe(record.sessionEventCursor+1);
 await reconnect(m.bridge);
 expect(await s.read()).toMatchObject({state:'idle',sessionEventCursor:outcome+1});await runTurn(other,otherLease,'The healthy session works again');
});

async function closedByOlderHost(m:Machine,s:Session){
 const record=await s.read();
 inside(m.bridge).ledger.appendEvent(`session:${s.sessionId}`,seq=>({sessionId:s.sessionId,projectId:s.projectId,checkoutId:'checkout',sessionEventSeq:seq,observedAt:new Date().toISOString(),kind:'session-state',session:{...record,version:record.version+1,state:'closed',sessionEventCursor:seq}}));
}
test('a machine stuck on a closed source session comes back, and the Hub ends the run that waited',async()=>{
 const m=await machine({contributions:[risk]});const [s,other]=[m.session,m.sessions[1]!];const lease=await claimed(s);const otherLease=await claimed(other);const {runId}=await waitingCommand(s,lease);
 await closedByOlderHost(m,s);
 await reconnect(m.bridge);
 expect((await s.read()).state).toBe('closed');await commandEnded(m,s,runId);await runTurn(other,otherLease,'The healthy session works again');
});

/** Holds the next command that starts a run until the Hub has given it up, so that the machine refuses it for its deadline. */
function refusedTooLate(m:Machine):Promise<void>{
 const bridge=inside(m.bridge),original=bridge.command.bind(bridge);
 return new Promise(resolve=>{bridge.command=async frame=>{const {payload}=frame;if(payload.kind!=='start-turn'&&!payload.target?.runId)return original(frame);
  Reflect.deleteProperty(bridge,'command');const store=openHubStore(h.hub().dataDir);try{store.writeTransaction((_state,repo)=>{expirePendingCommands(repo,Date.parse(payload.expiresAt)+1);});}finally{store.close();}
  // The deadline is checked before the first await, so only that check reads the later clock.
  const real=Date.now;Date.now=()=>real()+61_000;let done:Promise<void>;try{done=original(frame);}finally{Date.now=real;}
  void done.catch(()=>undefined).then(async()=>{await wait(h.hubCommands,all=>all.some(c=>c.envelope.commandId===payload.commandId&&c.receipt?.status==='rejected'));resolve();});return done;};});
}
const close=(s:Session,lease:Lease)=>settled<{operationId:string}>(async()=>s.post('/close',{expectedSessionVersion:(await s.read()).version,controller:s.binding(lease),mode:'when-idle'}));
const unknownRuns=()=>h.hubState(db=>db.query<{n:number},[]>("SELECT count(*) n FROM remote_run WHERE json_extract(body,'$.state')='unknown'").get()!.n);

for(const kind of ['message','workspace command'] as const)test(`a session whose ${kind} was refused after its deadline still closes, and its machine goes on`,async()=>{
 const m=await machine({contributions:[risk]});const [s,other]=[m.session,m.sessions[1]!];const lease=await claimed(s);const otherLease=await claimed(other);
 const refused=refusedTooLate(m);await settled(()=>kind==='message'?s.message(lease,'Too late'):s.invoke(lease,'risk',{},{association:adHoc}));await refused;await free(s);
 // The refusal itself ends the run Hub had given up as unknown.
 expect(await unknownRuns()).toBe(0);
 const {operationId}=await close(s,lease);await wait(s.read,v=>v.state==='closed');expect(await wait(()=>s.operation<{status:string}>(operationId),v=>v.status==='applied')).toMatchObject({kind:'close-session'});
 expect(await unknownRuns()).toBe(0);await reconnect(m.bridge);await runTurn(other,otherLease,'The healthy session goes on');expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);expect(executed).toBe(0);
});

test('releasing an expired idle session whose start was refused too late closes it, and the next controller takes over',async()=>{
 const m=await machine();const s=m.session;const lease=(await s.claim(5)).lease;await free(s);const refused=refusedTooLate(m);await settled(()=>s.message(lease,'Too late'));await refused;await free(s);
 const owner=await h.owner(m.state,m.bridge);await Bun.sleep(Math.max(0,Date.parse(lease.expiresAt)-Date.now()+150));
 expect(owner.code(await owner.release('owner-release',owner.target(await owner.inspect(s.sessionId))))).toBe('applied');
 const released=await wait(s.read,v=>v.state==='closed'&&v.controller?.state==='released');await reconnect(m.bridge);expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
 const receipt=await s.operation<Control['ControllerReceipt']>(lease.controllerLeaseId);await s.claim(60,'takeover',{previousReleaseReceiptId:receipt.receiptId});expect((await s.read()).version).toBeGreaterThan(released.version);
});

test('releasing an expired idle session whose card a person let go releases its controller too',async()=>{
 const m=await machine({checkouts:1,contributions:[risk]});const s=m.session;const lease=(await s.claim(6)).lease;await free(s);const {runId}=await waitingCommand(s,lease);await success(await s.cancel(lease,runId));await commandEnded(m,s,runId);
 const owner=await h.owner(m.state,m.bridge);await Bun.sleep(Math.max(0,Date.parse(lease.expiresAt)-Date.now()+150));
 expect(owner.code(await owner.release('owner-release',owner.target(await owner.inspect(s.sessionId))))).toBe('applied');
 await wait(s.read,v=>v.state==='closed'&&v.controller?.state==='released');expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
});

/** A routing change that waited in the queue, was suspended by a takeover and asks again after its reauthorization. */
async function reauthorizedChange(m:Machine,s:Session){
 const first=await claimed(s);const release=gated(m.provider);const running=await settled<Control['TurnReceipt']>(()=>s.message(first,'Busy until released'));await s.waitRun(running.runId!,run=>run.state==='running');await free(s);
 const change=await settled<{operationId:string}>(async()=>{const c=await s.read();return s.post('/config',{expectedSessionVersion:c.version,expectedConfigVersion:c.config.configVersion,controller:s.binding(first),baselineCandidateId:c.config.baselineCandidateId,reasoningEffort:c.config.reasoningEffort,...routed,busyPolicy:'queue-at-idle'},undefined,'PUT');});
 const asked=await wait(()=>s.operation<{status:string;confirmation:Card|null}>(change.operationId),v=>v.status==='confirmation-required');await free(s);await answer(s,first,asked.confirmation!,'/config/confirm');await wait(s.queue,v=>v.items.length===1);await free(s);
 const released=await settled<Control['ControllerReceipt']>(async()=>s.post('/controller/release',{expectedSessionVersion:(await s.read()).version,controller:s.binding(first)}));await wait(s.read,v=>v.controller?.state==='released');
 const {lease}=await s.claim(60,'takeover',{previousReleaseReceiptId:released.receiptId});await free(s);await wait(s.queue,v=>v.items[0]?.state==='suspended');release();await wait(s.read,v=>v.state==='idle');await free(s);
 const again=await settled<{operationId:string}>(async()=>{const page=await s.queue(),c=await s.read(),item=page.items.find(i=>i.state==='suspended')!;return s.post(`/queue/${item.queueItemId}/reauthorize`,{expectedSessionVersion:c.version,controller:s.binding(lease),expectedQueueVersion:page.queueVersion,expectedItemVersion:item.version,queueItemId:item.queueItemId,originalOperationId:item.operationId,expectedConfigVersion:c.config.configVersion,association:adHoc});});
 const {confirmation}=await wait(()=>s.operation<{status:string;confirmation:Card|null}>(again.operationId),v=>v.status==='confirmation-required');await free(s);
 return {lease,operationId:again.operationId,card:confirmation!};
}
test('the card of a queued change ends with the session, so it cannot be allowed after a resume',async()=>{
 const m=await machine();const [s,other]=[m.session,m.sessions[1]!];const otherLease=await claimed(other);const {lease,operationId,card}=await reauthorizedChange(m,s);
 await close(s,lease);await wait(s.read,v=>v.state==='closed');await free(s);
 await settled(async()=>{const c=await s.read();return s.post('/resume',{expectedSessionVersion:c.version,controller:s.binding(lease),expectedHistoryVersion:c.historyVersion,expectedWorkspaceBaseline:c.workspaceBaseline});});await wait(s.read,v=>v.state==='idle');await free(s);
 // Whether the Hub still knows the card or not, the change is not applied and not queued a second time.
 const c=await s.read();await s.post('/config/confirm',{expectedSessionVersion:c.version,controller:s.binding(lease),confirmationId:card.confirmationId,operationDigest:card.operationDigest,policyDigest:card.policyDigest,decision:'allow-once'});await free(s);
 expect(await wait(()=>s.operation<{status:string}>(operationId),v=>v.status==='rejected')).toMatchObject({status:'rejected'});expect((await s.read()).config.routing.enabled).toBe(false);
 expect((await s.queue()).items.filter(i=>i.operationId===operationId)).toHaveLength(1);
 await runTurn(s,lease,'The session goes on');await reconnect(m.bridge);await runTurn(other,otherLease,'So does the other one');expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
});

test('a run whose cancel the host refused answers its question and ends as it really ended',async()=>{
 const m=await machine({checkouts:1,scripts:[callRound('p','apply_patch',newFilePatch('a.txt','x')),okReply,okReply]});const s=m.session;const lease=await claimed(s);
 const release=gated(m.provider);const turn=await settled<Control['TurnReceipt']>(()=>s.message(lease,'Create a.txt'));const runId=turn.runId!;await s.waitRun(runId,run=>run.state==='running');await free(s);
 // The session moved on between the Hub's grant and the host's check, so the host sees an old version and refuses.
 const {host}=inside(m.bridge).hosted.get(s.sessionId)!;const cancel=host.cancel;let refused:string|undefined;
 host.cancel=async input=>{host.cancel=cancel;const result=await cancel({...input,request:{...input.request,expectedSessionVersion:input.request.expectedSessionVersion-1}});refused=result.status;return result;};
 await success(await s.cancel(lease,runId));await wait(()=>commands('cancel-run'),all=>all.some(c=>c.receipt!==undefined));expect(refused).toBe('rejected');
 release();const question=await s.approval(runId);await s.waitRun(runId,run=>run.state==='waiting-approval');await success(await s.answer(lease,runId,question,'allow-once'));
 const run=await s.waitRun(runId,run=>run.state==='succeeded'&&run.result!==undefined);expect(run).not.toHaveProperty('incident');
 expect((await s.events(runId)).flatMap(event=>event.kind==='state'?[event.state]:[])).toEqual(['received','starting','running','cancelling','waiting-approval','running','succeeded']);
 await free(s);await runTurn(s,lease,'A turn after that');await reconnect(m.bridge);expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
});

test('/new ends the card of a configuration change in the session it leaves',async()=>{
 const m=await machine({checkouts:1});const s=m.session;const lease=await claimed(s);const {operationId,card}=await configCard(s,lease);
 await settled(()=>s.invoke(lease,'new'));await wait(s.read,v=>v.state==='closed');expect(await wait(()=>s.operation<{status:string}>(operationId),v=>v.status!=='confirmation-required')).toMatchObject({status:'rejected'});
 const c=await s.read();await s.post('/config/confirm',{expectedSessionVersion:c.version,controller:s.binding(lease),confirmationId:card.confirmationId,operationDigest:card.operationDigest,policyDigest:card.policyDigest,decision:'allow-once'});await free(s);
 expect(await s.read()).toMatchObject({state:'closed',config:{routing:{enabled:false}}});await reconnect(m.bridge);expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
});

for(const gone of [true,false])test(`the slot another serve holds for an ended run is ${gone?'freed once that process is gone':'kept while that process may still live'}`,async()=>{
 const m=await machine({checkouts:1,contributions:[risk]});const s=m.session;const lease=await claimed(s);const {runId}=await waitingCommand(s,lease);
 // The slot belongs to an earlier daemon of this installation, as after a restart of `keryx serve`.
 const live=currentProcessIdentity();inside(m.bridge).ledger.recordDaemon({daemonId:'earlier-serve',lockNonce:'earlier-lock',pid:live.pid,pgid:live.pgid,startedAt:gone?`${live.startedAt}-other`:live.startedAt});
 await closedByOlderHost(m,s);await reconnect(m.bridge);await commandEnded(m,s,runId);
 const pool=new MachineExecutionPool(path.join(m.state.configDir,'hub-machines','executions.sqlite'));pool.claim({hubId:m.state.hubId,runId,daemonId:'earlier-serve',limit:1});pool.close();expect(await h.poolRows(m.state)).toBe(1);
 await reconnect(m.bridge);expect(await h.poolRows(m.state)).toBe(gone?0:1);
});

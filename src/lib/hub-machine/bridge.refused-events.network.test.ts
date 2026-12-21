import {expect,test} from 'bun:test';
import {tmpdir} from 'node:os';
import {bridgeHarness,gated,wait,type Machine,type MachineOptions,type Session} from './bridge.test-support';
import {success} from '../../hub/remote-v2/fixture.test-support';
import {okReply} from '../../commands/agent.test-helpers';
import type {Control} from '../../remote-control/protocol';
import type {NativeCommandContribution} from '../../session/commands/handlers';
import type {MachineBridge} from './bridge';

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
type Inside={ready:boolean;connection:{socket:WebSocket;authorization(...args:unknown[]):Promise<unknown>};ledger:{appendEvent(stream:string,payload:(seq:number)=>unknown):number};flushOutbox():void};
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
const answer=(s:Session,lease:Lease,card:Card,route:'/config/confirm'|'/commands/confirm')=>settled<{operationId:string}>(async()=>s.post(route,{expectedSessionVersion:(await s.read()).version,controller:s.binding(lease),confirmationId:card.confirmationId,operationDigest:card.operationDigest,policyDigest:card.policyDigest,decision:'allow-once'}));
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
 expect({status:operation.status,body:await operation.json()}).toMatchObject({status:409,body:{error:{code:'scope-denied'}}});
 expect(h.notices.filter(code=>code.startsWith('hub-'))).toEqual([]);
 await runTurn(s,lease,'The session still works');
 await reconnect(m.bridge);
 await runTurn(s,lease,'And after a dropped connection');await runTurn(other,await claimed(other),'So does the other session');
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

test('a machine stuck on a closed source session comes back, and the Hub ends the run that waited',async()=>{
 const m=await machine({contributions:[risk]});const [s,other]=[m.session,m.sessions[1]!];const lease=await claimed(s);const otherLease=await claimed(other);const {runId}=await waitingCommand(s,lease);
 const record=await s.read(),stream=`session:${s.sessionId}`;
 inside(m.bridge).ledger.appendEvent(stream,seq=>({sessionId:s.sessionId,projectId:s.projectId,checkoutId:'checkout',sessionEventSeq:seq,observedAt:new Date().toISOString(),kind:'session-state',session:{...record,version:record.version+1,state:'closed',sessionEventCursor:seq}}));
 await reconnect(m.bridge);
 expect((await s.read()).state).toBe('closed');await commandEnded(m,s,runId);await runTurn(other,otherLease,'The healthy session works again');
});

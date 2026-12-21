import {expect,test} from 'bun:test';
import {renameSync,unlinkSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {bridgeHarness,gated,wait,type Machine,type Session} from './bridge.test-support';
import {machineStateDir} from './config';
import {okReply} from '../../commands/agent.test-helpers';
import {success,hubSessionPending} from '../../hub/remote-v2/fixture.test-support';
import type {Control} from '../../remote-control/protocol';
import type {NativeCommandContribution} from '../../session/commands/handlers';
import type {SessionHostPort} from '../../session/host-types';

/**
 * Review r8 through the real Hub, MachineBridge and native host: whatever takes a confirmation card away also ends the operation it asked
 * about and the run that operation reserved, the machine's one run slot is free again, and the next work runs.
 */
type Lease=Control['ControllerLease'];
type Shown={status:string;reason?:string;errorCode?:string|null;confirmation?:Control['CommandConfirmationRequest']|null};
const h=bridgeHarness();
const free=(s:Session)=>wait(async()=>hubSessionPending(h.hub().dataDir,s.sessionId),v=>v===false);
/** Retries a mutation that re-reads its pins while Hub still applies the previous accepted operation or a version moved under it. */
async function settled(attempt:()=>Promise<Response>){let response!:Response;await wait(async()=>{response=await attempt();if(response.status!==409)return true;const body=await response.clone().json() as {error:{code:string;message:string}};return body.error.code!=='stale-version'&&!body.error.message.includes('waiting for machine application');},v=>v);return response;}
const operationId=async(r:Response)=>(await success<{operationId:string}>(r)).operationId;
const reads=(s:Session,id:string,status:string)=>wait(()=>s.operation<Shown>(id),v=>v.status===status);
const queueStates=async(s:Session)=>(await s.queue()).items.filter(i=>i.state!=='removed').sort((a,b)=>a.position-b.position).map(i=>[i.kind,i.state]);
const runStates=()=>h.hubState(db=>db.query<{body:string},[]>('SELECT body FROM remote_run').all().map(r=>(JSON.parse(r.body) as {state:string}).state));
const ended=(runs:string[])=>runs.every(state=>['succeeded','rejected'].includes(state));
const hostOf=(m:Pick<Machine,'bridge'>,s:Session)=>(m.bridge as unknown as {hosted:Map<string,{host:SessionHostPort}>}).hosted.get(s.sessionId)!.host;
/** Hub took every event the host sent: none of them stops the session's stream. */
const streamGoesOn=(m:Machine,s:Session)=>wait(async()=>(await s.read()).sessionEventCursor-(await hostOf(m,s).inspect()).sessionEventCursor,v=>v===0);
const remove=(s:Session,lease:Lease,id:string)=>settled(async()=>{const c=await s.read(),p=await s.queue(),item=p.items.find(i=>i.operationId===id)!;return s.post(`/queue/${item.queueItemId}`,{expectedSessionVersion:c.version,controller:s.binding(lease),expectedQueueVersion:p.queueVersion,expectedItemVersion:item.version,queueItemId:item.queueItemId},undefined,'DELETE');});
async function takeover(s:Session,lease:Lease){const released=await success<Control['ControllerReceipt']>(await settled(async()=>{const c=await s.read();return s.post('/controller/release',{expectedSessionVersion:c.version,controller:s.binding(lease)});}));await wait(s.read,v=>v.controller?.state==='released');return (await s.claim(60,'takeover',{previousReleaseReceiptId:released.receiptId})).lease;}
/** A workspace command that asks a human first. It must never run here. */
const asks:NativeCommandContribution={entry:{commandName:'risk',summary:'Workspace fixture behind a card',handlerId:'native.fixture.risk',inputSchema:{type:'object',additionalProperties:false,properties:{},required:[]},resultSchema:{type:'string',maxLength:32768},mutationClass:'workspace',states:['idle'],busyPolicy:'queue-at-idle',confirmation:'human',availability:'available',reason:'explicit-test-fixture'},async execute(){throw new Error('must not run');}};
const association={mode:'ad-hoc',profileConsentVersion:1} as const;
/** One run slot for the whole machine, so a run left reserved stops everything after it. */
async function session(options:Parameters<typeof h.machine>[0]={}){const m=await h.machine({contributions:[asks],maxConcurrentRuns:1,scripts:[okReply,okReply,okReply],...options});const s=m.session;const lease=(await s.claim()).lease;await free(s);return {m,s,lease};}
async function busy(m:Machine,s:Session,lease:Lease){const open=gated(m.provider);const turn=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,'Busy until released')));await s.waitRun(turn.runId!,v=>v.state==='running');await free(s);return open;}
/** The command waits for the idle boundary with a message behind it, and then asks. */
async function queuedCard(options:Parameters<typeof h.machine>[0]={},beforeIdle:(m:Machine,s:Session)=>void=()=>{}){
 const {m,s,lease}=await session(options);const open=await busy(m,s,lease);
 const id=await operationId(await settled(()=>s.invoke(lease,'risk',{},{busyPolicy:'queue-at-idle',association})));await wait(()=>queueStates(s),v=>v.length===1);await free(s);
 await success(await settled(()=>s.message(lease,'Behind the command')));await wait(()=>queueStates(s),v=>v.length===2);await free(s);
 beforeIdle(m,s);open();await reads(s,id,'confirmation-required');await free(s);
 expect(await queueStates(s)).toEqual([['command','queued'],['message','queued']]);expect(await h.poolRows(m.state)).toBe(1);expect(m.provider.requests).toHaveLength(1);
 return {m,s,lease,id};
}
const runEnded=async(s:Session,id:string,errorCode:string)=>{expect(await reads(s,id,'rejected')).toMatchObject({errorCode});expect((await wait(runStates,v=>v.includes('rejected'))).filter(state=>state==='rejected')).toHaveLength(1);};
const poolEmpty=(m:Machine)=>wait(()=>h.poolRows(m.state),v=>v===0);
async function runsNext(m:Machine,s:Session,lease:Lease){
 await poolEmpty(m);await free(s);const n=m.provider.requests.length;
 const turn=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,'After the card')));await s.waitRun(turn.runId!,v=>v.state==='succeeded');expect(m.provider.requests).toHaveLength(n+1);
 expect(ended(await runStates())).toBe(true);await streamGoesOn(m,s);
}

test('r8: a takeover while a queued workspace command waits on its card ends the operation, its run and its capacity, and the next work runs',async()=>{
 const {m,s,lease,id}=await queuedCard();const next=await takeover(s,lease);
 await runEnded(s,id,'forbidden');expect(await queueStates(s)).toEqual([['command','suspended'],['message','suspended']]);await runsNext(m,s,next);
});
test('r8: a close while a queued workspace command waits on its card ends the operation, its run and its capacity, and the resumed session runs the next work',async()=>{
 const {m,s,lease,id}=await queuedCard();
 await success(await settled(async()=>s.post('/close',{expectedSessionVersion:(await s.read()).version,controller:s.binding(lease),mode:'when-idle'})));
 await runEnded(s,id,'forbidden');await wait(s.read,v=>v.state==='closed');await poolEmpty(m);await free(s);
 await success(await settled(async()=>{const c=await s.read();return s.post('/resume',{expectedSessionVersion:c.version,controller:s.binding(lease),expectedHistoryVersion:c.historyVersion,expectedWorkspaceBaseline:c.workspaceBaseline});}));
 await wait(s.read,v=>v.state==='idle');await runsNext(m,s,lease);
});
test('r8: removing a queued workspace command that waits on its card ends the operation, its run and its capacity, and the message behind it runs',async()=>{
 const {m,s,lease,id}=await queuedCard();
 await success(await remove(s,lease,id));
 await runEnded(s,id,'forbidden');await wait(async()=>m.provider.requests.length,v=>v===2);expect(JSON.stringify(m.provider.requests[1])).toContain('Behind the command');
 await wait(s.read,v=>v.state==='idle');await runsNext(m,s,lease);
});

// Hub accepted the answer, the session's version moved before the host took it, and Hub takes no second answer to the card. Only the version is injected.
for(const kind of ['config','command'] as const)test(`r8: a refused answer to a direct ${kind} card ends the card's operation at Hub and the session goes on`,async()=>{
 const {m,s,lease}=await session();
 const id=await operationId(await settled(async()=>{if(kind==='command')return s.invoke(lease,'risk',{},{association});const c=await s.read();return s.post('/config',{expectedSessionVersion:c.version,expectedConfigVersion:c.config.configVersion,controller:s.binding(lease),baselineCandidateId:c.config.baselineCandidateId,reasoningEffort:c.config.reasoningEffort,routing:{enabled:true,profileId:'local',candidateIds:['scripted:m'],fallbackCandidateId:'scripted:m'},busyPolicy:'reject'},undefined,'PUT');}));
 const card=(await reads(s,id,'confirmation-required')).confirmation!;await free(s);const host=hostOf(m,s),apply=host.apply.bind(host);
 host.apply=operation=>apply(operation.kind==='confirm-command'?{...operation,request:{...operation.request,expectedSessionVersion:operation.request.expectedSessionVersion-1}}:operation);
 await success(await settled(async()=>s.post(kind==='config'?'/config/confirm':'/commands/confirm',{expectedSessionVersion:(await s.read()).version,controller:s.binding(lease),confirmationId:card.confirmationId,operationDigest:card.operationDigest,policyDigest:card.policyDigest,decision:'allow-once'})));
 expect(await reads(s,id,'rejected')).toMatchObject(kind==='config'?{reason:'stale-version'}:{errorCode:'policy-changed'});
 const answer=(await wait(h.hubCommands,v=>v.some(c=>c.envelope.kind==='confirm-command'&&c.receipt))).find(c=>c.envelope.kind==='confirm-command')!;expect(answer.receipt).toMatchObject({status:'not-applied',errorCode:'stale-version'});
 await streamGoesOn(m,s);expect((await s.read()).config).toMatchObject({configVersion:1,routing:{enabled:false}});
 await runsNext(m,s,lease);expect((await runStates()).sort()).toEqual(kind==='command'?['rejected','succeeded']:['succeeded']);
});

test('r8: a card whose deadline meets a failed state write ends once the write works again, and a Remove meanwhile says why not: the item, the run and its capacity end, and the message behind it runs',async()=>{
 let deadline=0,mend=()=>{};
 const {m,s,lease,id}=await queuedCard({decisionTtlMs:3000},(m,s)=>{
  // The failure is a real one: from the moment the card is asked, the directory of the host's saved state is not a directory.
  const dir=path.join(machineStateDir(m.state.configDir,m.state.hubId),'remote-sessions'),host=hostOf(m,s),admit=host.admitQueued.bind(host);
  host.admitQueued=async(...a)=>{const receipt=await admit(...a);if('confirmation' in receipt&&receipt.confirmation&&deadline===0){deadline=Date.parse(receipt.confirmation.expiresAt);renameSync(dir,`${dir}.aside`);writeFileSync(dir,'');mend=()=>{unlinkSync(dir);renameSync(`${dir}.aside`,dir);mend=()=>{};};}return receipt;};
 });
 try{
  await Bun.sleep(Math.max(0,deadline-Date.now())+400);
  // Both sides still hold the same item, waiting on the same card.
  expect(await s.operation(id)).toMatchObject({status:'confirmation-required'});expect(await queueStates(s)).toEqual([['command','queued'],['message','queued']]);
  expect((await hostOf(m,s).queue()).items.map(i=>i.state)).toEqual(['queued','queued']);
  // A Remove is refused as one that changed nothing, so it holds no slot and the item stays as it is.
  await success(await remove(s,lease,id));const refused=(await wait(h.hubCommands,v=>v.some(c=>c.envelope.kind==='remove-queue'&&c.receipt))).find(c=>c.envelope.kind==='remove-queue')!;
  expect(refused.receipt).toMatchObject({status:'not-applied',errorCode:'session-busy'});await free(s);expect(await queueStates(s)).toEqual([['command','queued'],['message','queued']]);
 }finally{mend();}
 await runEnded(s,id,'confirmation-expired');await wait(async()=>m.provider.requests.length,v=>v===2);await wait(s.read,v=>v.state==='idle');await runsNext(m,s,lease);
});

// What takes a card away without an answer sends its operation's refusal in the middle of other events: Hub takes each of them, and the session goes on.
const routingOn={enabled:true,profileId:'local',candidateIds:['scripted:m'],fallbackCandidateId:'scripted:m'} as const;
const change=(s:Session,lease:Lease)=>settled(async()=>{const c=await s.read();return s.post('/config',{expectedSessionVersion:c.version,expectedConfigVersion:c.config.configVersion,controller:s.binding(lease),baselineCandidateId:c.config.baselineCandidateId,reasoningEffort:c.config.reasoningEffort,routing:routingOn,busyPolicy:'reject'},undefined,'PUT');});
const applied=async(s:Session,response:Response)=>{await reads(s,await operationId(response),'applied');await free(s);};
for(const cause of ['takeover','a changed configuration'] as const)for(const kind of ['config','level','plan','command'] as const)test(`r8: ${cause} while a direct ${kind} card is open ends the card's operation at Hub and the session goes on`,async()=>{
 const {m,s,lease}=await session();
 if(kind==='plan')await applied(s,await settled(()=>s.invoke(lease,'plan.set',{enabled:true})));
 const id=await operationId(kind==='config'?await change(s,lease):await settled(()=>kind==='level'?s.invoke(lease,'route.set',{enabled:true}):kind==='plan'?s.invoke(lease,'plan.set',{enabled:false}):s.invoke(lease,'risk',{},{association})));
 await reads(s,id,'confirmation-required');await free(s);
 let holder=lease;
 if(cause==='takeover')holder=await takeover(s,lease);else await applied(s,await settled(()=>s.invoke(lease,'mode.ask',{})));
 await reads(s,id,'rejected');await streamGoesOn(m,s);
 // The plan stays on where its card was: a turn runs all the same.
 await runsNext(m,s,holder);
});

test('a card that is open while serve restarts does not make its run unknown: nothing began',async()=>{
 const {m,s,lease}=await session();const id=await operationId(await settled(()=>s.invoke(lease,'risk',{},{association})));await reads(s,id,'confirmation-required');await free(s);
 await m.bridge.stop();const {bridge}=await m.restartBridge();await wait(async()=>bridge.connected,v=>v);await Bun.sleep(300);
 expect(await runStates()).not.toContain('unknown');expect((await s.operation<Shown>(id)).status).not.toBe('unknown');
});

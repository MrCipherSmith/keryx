import {Database} from 'bun:sqlite';
import {expect,test} from 'bun:test';
import {tmpdir} from 'node:os';
import {bridgeHarness,gated,wait,type Machine,type Session} from './bridge.test-support';
import {okReply} from '../../commands/agent.test-helpers';
import {success} from '../../hub/remote-v2/fixture.test-support';
import {settledUnknownReceiptId} from '../../remote-control/settled-receipt';
import {openHubStore} from '../../hub/store';
import {expirePendingCommands} from '../../hub/remote-v2/delivery';
import type {QueueRow} from '../../hub/remote-v2/model';
import type {Control} from '../../remote-control/protocol';
import type {NativeCommandContribution} from '../../session/commands/handlers';
import type {SessionHostPort,SessionHostReceipt} from '../../session/host-types';

/**
 * Flow 561, through the real Hub, MachineBridge and native host: a command whose answer never reached Hub is settled between Hub and the
 * machine once the machine is back. Only what the network loses, and the passing of a command's 60 s life, are injected.
 */
type Lease=Control['ControllerLease'];
type Command={envelope:{kind:string;hubSequence:number;commandId:string;expiresAt:string;runId?:string};status:string;operationId:string;receipt?:{status:string;errorCode:string|null}};
type Frame={type:string;payload:{kind?:string;commandId?:string;status?:string}};
type Internals={send(f:Frame):void;receive(f:Frame):Promise<void>;command(f:Frame):Promise<void>;scheduleReconnect():void;ready:boolean;connection:{socket:{close():void}}};
/** What the network loses: the command itself, the machine's refusal, its receipt, or its receipt and every event. */
type Lost='command'|'refusal'|'receipt'|'everything';
const h=bridgeHarness(),base=process.platform==='darwin'?'/private/tmp':tmpdir();
const inner=(m:Pick<Machine,'bridge'>)=>m.bridge as unknown as Internals;
const hostOf=(m:Machine,s:Session)=>(m.bridge as unknown as {hosted:Map<string,{host:SessionHostPort}>}).hosted.get(s.sessionId)!.host;
const row=(s:Session)=>h.hubState(db=>JSON.parse(db.query<{body:string},[string]>('SELECT body FROM remote_session WHERE id=?').get(s.sessionId)!.body) as {pending?:unknown;pendingClosure?:unknown;closing?:boolean;baselineVerified:boolean});
const held=async(s:Session)=>{const r=await row(s);return r.pending!==undefined||r.pendingClosure!==undefined;};
const free=(s:Session)=>wait(()=>held(s),v=>!v);
const command=async(id:string)=>(await h.hubCommands() as unknown as Command[]).find(c=>c.envelope.commandId===id)!;
const known=async()=>new Set((await h.hubCommands()).map(c=>c.envelope.commandId));
const online=(m:Pick<Machine,'bridge'>)=>wait(async()=>m.bridge.connected&&inner(m).ready,v=>v,3000);
async function settled(attempt:()=>Promise<Response>){let response!:Response;await wait(async()=>{response=await attempt();if(response.status!==409)return true;const body=await response.clone().json() as {error:{code:string;message:string}};return body.error.code!=='stale-version'&&!body.error.message.includes('waiting for machine application');},v=>v);return response;}
/** The operation as the panel reads it: its response, or the error it failed with. */
const shown=async(s:Session,id:string)=>{const r=await h.hub().call(`${s.path}/operations/${id}`,{cookie:h.hub().cookie});const b=await r.json() as {status?:string;errorCode?:string;error?:{code:string;message:string}};return {http:r.status,status:b.status,code:b.error?.code??b.errorCode};};
const takesChange=async(s:Session,lease:Lease,effort='none')=>{const {operationId}=await success<{operationId:string}>(await settled(()=>s.invoke(lease,'reasoning',{effort})));await wait(()=>s.operation<{status:string}>(operationId),v=>v.status==='applied');await free(s);};
const runs=async(s:Session,lease:Lease,text:string)=>{const turn=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,text)));await s.waitRun(turn.runId!,v=>v.state==='succeeded');await wait(s.read,v=>v.state==='idle'&&v.activeRunId===null);await free(s);};
const asked=(m:Machine,text:string)=>m.provider.requests.filter(request=>JSON.stringify(request).includes(text)).length;

/** The machine is gone (a sleeping laptop, a network cut) until `back`. */
function away(m:Pick<Machine,'bridge'>){const i=inner(m);i.scheduleReconnect=()=>{};i.connection.socket.close();}
async function back(m:Pick<Machine,'bridge'>){const i=inner(m);Reflect.deleteProperty(i,'scheduleReconnect');i.scheduleReconnect();await online(m);}
/** Interferes with the next `kind` command: resolves with its id once the machine is away. */
function lose(m:Machine,kind:string,lost:Lost,before:Set<string>):Promise<string>{
 const i=inner(m),send=i.send.bind(i),receive=i.receive.bind(i);
 return new Promise(resolve=>{let id:string|undefined,dead=false;
  const gone=()=>{dead=true;away(m);setTimeout(()=>{Reflect.deleteProperty(i,'send');Reflect.deleteProperty(i,'receive');resolve(id!);},20);};
  i.receive=async f=>{if(id===undefined&&(f.type==='session-command'||f.type==='command')&&f.payload.kind===kind&&!before.has(f.payload.commandId!)){id=f.payload.commandId!;if(lost==='command'){gone();return;}if(lost==='everything')dead=true;}return receive(f);};
  i.send=f=>{if(id!==undefined&&(f.type==='session-command-receipt'||f.type==='command-receipt')&&f.payload.commandId===id){gone();return;}if(!dead)send(f);};
 });
}
/** The command's 60 s life passes: Hub's own expiry with a clock past it, and the machine's deadline check of that command with one too. */
async function expire(m:Pick<Machine,'bridge'>,id:string,machineClock=true){
 const c=await command(id);const store=openHubStore(h.hub().dataDir);try{store.writeTransaction((_s,repo)=>{expirePendingCommands(repo,Date.parse(c.envelope.expiresAt)+1);});}finally{store.close();}
 if(!machineClock)return;
 const i=inner(m),original=i.command.bind(i),now=Date.now;i.command=f=>{if(f.payload.commandId!==id)return original(f);Date.now=()=>now()+61_000;try{return original(f);}finally{Date.now=now;}};
}
const post:Record<string,(s:Session,lease:Lease)=>Promise<Response>>={
 'tasks.kill':(s,lease)=>s.invoke(lease,'tasks.kill',{taskId:'no-such-task'}),
 reasoning:(s,lease)=>s.invoke(lease,'reasoning',{effort:'low'}),
 'start-turn':(s,lease)=>s.message(lease,'Lost on the way'),
 'submit-message':(s,lease)=>s.message(lease,'Lost on the way'),
 'close-session':async(s,lease)=>s.post('/close',{expectedSessionVersion:(await s.read()).version,controller:s.binding(lease),mode:'when-idle'}),
 'release-controller':async(s,lease)=>s.post('/controller/release',{expectedSessionVersion:(await s.read()).version,controller:s.binding(lease)}),
};
const kindOf=(what:string)=>what==='tasks.kill'||what==='reasoning'?'invoke-command':what;
async function loses(m:Machine,s:Session,lease:Lease,what:string,lost:Lost){
 const id=lose(m,kindOf(what),lost,await known());const receipt=await success<{operationId?:string}>(await settled(()=>post[what]!(s,lease)));return {id:await id,operationId:receipt.operationId!};
}
async function start(){const m=await h.machine({scripts:Array.from({length:4},()=>okReply)});const s=m.session;const lease=(await s.claim()).lease;await free(s);return {m,s,lease};}

for(const [what,lost,code] of [['tasks.kill','refusal','scope-denied'],['reasoning','command','command-expired'],['close-session','command','command-expired']] as const)
 test(`AC3 ${what}, ${lost} lost: the machine's answer after the reconnect settles it as not applied`,async()=>{
  const {m,s,lease}=await start();const {id,operationId}=await loses(m,s,lease,what,lost);await expire(m,id);
  expect(await held(s)).toBe(true);
  await back(m);await free(s);
  expect(await wait(()=>shown(s,operationId),v=>v.code!=='recovery-required')).toMatchObject({code});
  expect(await row(s)).toMatchObject({baselineVerified:true});expect((await row(s)).closing??false).toBe(false);
  expect(['rejected','not-applied']).toContain((await command(id)).status);
  await takesChange(s,lease);await runs(s,lease,'After the lost answer');expect(m.bridge.connected).toBe(true);
 });

test('AC3 a Hub restart between the expiry and the reconnect changes nothing, and neither does a new human session',async()=>{
 const {m,s,lease}=await start();const {id,operationId}=await loses(m,s,lease,'reasoning','command');await expire(m,id);await h.restartHub();
 await back(m);await free(s);expect(await wait(()=>shown(s,operationId),v=>v.code!=='recovery-required')).toMatchObject({code:'command-expired'});await takesChange(s,lease);
});

test('AC3 a command the machine still takes for live is refused by Hub and never runs',async()=>{
 // The machine's clock is behind Hub's: only Hub's own authorization stands between the late command and its effect.
 const {m,s,lease}=await start();const effort=(await s.read()).config.reasoningEffort;const {id}=await loses(m,s,lease,'reasoning','command');await expire(m,id,false);
 await back(m);await free(s);expect((await command(id)).status).toBe('rejected');expect((await s.read()).config.reasoningEffort).toBe(effort);await runs(s,lease,'After the late command');
});

for(const [what,lost] of [['reasoning','receipt'],['reasoning','everything'],['release-controller','everything'],['close-session','everything']] as const)
 test(`AC4 ${what} applied, ${lost} lost: Hub reads it applied once the machine is back`,async()=>{
  const {m,s,lease}=await start();const {id,operationId}=await loses(m,s,lease,what,lost);await expire(m,id);
  await back(m);await free(s);expect((await wait(()=>command(id),v=>v.status==='applied')).status).toBe('applied');
  if(what==='reasoning'){expect(await shown(s,operationId)).toMatchObject({status:'applied'});expect((await s.read()).config.reasoningEffort).toBe('low');await runs(s,lease,'After the lost answer');}
  if(what==='release-controller')expect((await s.read()).controller?.state).toBe('released');
  if(what==='close-session')expect((await s.read()).state).toBe('closed');
 });

test('AC4 a queued message whose answers were all lost runs once',async()=>{
 const {m,s,lease}=await start();const open=gated(m.provider);const busy=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,'Busy')));await s.waitRun(busy.runId!,v=>v.state==='running');await free(s);
 const {id}=await loses(m,s,lease,'submit-message','everything');await expire(m,id);await back(m);await free(s);
 open();await wait(async()=>asked(m,'Lost on the way'),v=>v>0);await wait(s.read,v=>v.state==='idle'&&v.activeRunId===null);await free(s);
 expect(m.provider.requests).toHaveLength(2);
});

/** The command ends without anyone knowing its effect: its answer says so, or its serve process dies between the start and the answer. */
const uncertain:Record<'threw'|'answered'|'crashed',(m:Machine,s:Session,id:()=>Promise<string>)=>Promise<Machine['bridge']>>={
 threw:async m=>m.bridge,answered:async m=>m.bridge,
 crashed:async(m,_s,id)=>{
  const commandId=await id();await m.bridge.stop();const gone=Bun.spawn(['true']);await gone.exited;const db=new Database(h.ledgerFile(m.state));
  try{db.query("UPDATE machine_commands SET phase='starting',receipt=NULL WHERE id=?").run(commandId);db.query("UPDATE machine_daemons SET pid=?,pgid=?,startedAt='gone'").run(gone.pid,gone.pid);}finally{db.close();}
  return (await m.restartBridge()).bridge;
 },
};
for(const how of ['threw','answered','crashed'] as const)
 test(`AC5 ${how}: an effect nobody can establish keeps the slot until the operator settles the command, and the machine stays online`,async()=>{
  const m=await h.machine({scripts:[okReply,okReply,okReply],base});const s=m.session;const lease=(await s.claim()).lease;await free(s);
  const before=await known(),host=hostOf(m,s),apply=host.apply.bind(host);let attempts=0;
  host.apply=async operation=>{if(operation.kind!=='command'||operation.request.commandName!=='reasoning'||attempts++>0)return apply(operation);if(how==='answered')return {v:1,status:'recovery-required',commandName:'reasoning',operationId:operation.operationId,errorCode:'execution-failed',output:'',outputTruncated:false,runId:null} as unknown as SessionHostReceipt;throw new Error('the host stopped part way');};
  const {operationId}=await success<{operationId:string}>(await settled(()=>post.reasoning!(s,lease)));
  const sent=async()=>(await h.hubCommands() as unknown as Command[]).find(c=>c.envelope.kind==='invoke-command'&&!before.has(c.envelope.commandId))!;
  await wait(async()=>(await sent()).receipt,v=>v!==undefined);const id=(await sent()).envelope.commandId;
  const bridge=await uncertain[how](m,s,async()=>id);await online({bridge});
  expect(await held(s)).toBe(true);expect((await s.invoke(lease,'reasoning',{effort:'none'})).status).toBe(409);
  const owner=await h.owner(m.state,bridge),ask=(requestId:string)=>owner.ask({v:1,requestId,hubId:m.state.hubId,operation:'settle-crashed-command',target:{commandId:id}});
  const seen=await owner.ask({v:1,requestId:'look',hubId:m.state.hubId,operation:'inspect'});if(!seen.ok||seen.value.kind!=='inspection')throw new Error('inspection');expect(seen.value.unresolved).toMatchObject([{commandId:id}]);
  const answer=await ask('settle');expect(answer).toMatchObject({ok:true,value:{kind:'settled-crashed-command',commandId:id,outcome:'unknown',receipt:{status:'not-applied',errorCode:'recovery-required'},resubmit:'if-absent'}});expect(await ask('settle')).toEqual(answer);
  await free(s);const said=await h.hub().call(`${s.path}/operations/${operationId}`,{cookie:h.hub().cookie});expect(said.status).toBe(409);expect((await said.json() as {error:unknown}).error).toMatchObject({code:'recovery-required',message:expect.stringContaining('not known whether this operation was applied')});
  expect(await row(s)).toMatchObject({baselineVerified:true});expect(attempts).toBe(1);
  if(how!=='crashed')await runs(s,lease,'Right after the settlement, on the same connection');
  // Nothing sends it again, and the session answers its next change: applied by the host that is there, refused at once where none is.
  away({bridge});await back({bridge});expect((await sent()).status).toBe('not-applied');
  if(how!=='crashed'){await takesChange(s,lease);await runs(s,lease,'After the settlement');}
  else {const next=await success<{operationId:string}>(await settled(()=>s.invoke(lease,'reasoning',{effort:'none'})));await wait(()=>shown(s,next.operationId),v=>v.http===409);await free(s);const refused=await h.hub().call(`${s.path}/operations/${next.operationId}`,{cookie:h.hub().cookie});expect((await refused.json() as {error:unknown}).error).toMatchObject({message:expect.stringContaining('nothing was applied')});}
  expect(attempts).toBeLessThanOrEqual(2);expect(bridge.connected).toBe(true);
 });

let executed=0;
const risk:NativeCommandContribution={entry:{commandName:'risk',summary:'Fixture',handlerId:'native.fixture.risk',inputSchema:{type:'object',additionalProperties:false,properties:{},required:[]},resultSchema:{type:'string',maxLength:32768},mutationClass:'workspace',states:['idle'],busyPolicy:'reject',confirmation:'none',availability:'available',reason:'explicit-test-fixture'},async execute(){executed++;return {actual:true};}};
const runStates=()=>h.hubState(db=>db.query<{body:string},[]>('SELECT body FROM remote_run').all().map(r=>(JSON.parse(r.body) as {state:string}).state));
const closes=async(s:Session,lease:Lease)=>{await success(await settled(()=>post['close-session']!(s,lease)));await wait(s.read,v=>v.state==='closed');await free(s);};
for(const what of ['start-turn','risk'] as const)
 test(`AC6 ${what} refused after its deadline: its run ends as rejected, nothing ran, and the session works on and closes`,async()=>{
  executed=0;const m=await h.machine({contributions:[risk],scripts:[okReply,okReply]});const s=m.session;const lease=(await s.claim()).lease;await free(s);
  const lost=lose(m,what==='risk'?'invoke-command':what,'command',await known());await success(await settled(()=>what==='risk'?s.invoke(lease,'risk',{},{association:{mode:'ad-hoc',profileConsentVersion:1}}):s.message(lease,'Lost on the way')));
  await expire(m,await lost);expect(await runStates()).toEqual(['unknown']);
  await back(m);await free(s);expect(await wait(runStates,v=>v[0]!=='unknown')).toEqual(['rejected']);expect(m.provider.requests).toHaveLength(0);expect(executed).toBe(0);
  await runs(s,lease,'After the refusal');await closes(s,lease);away(m);await back(m);
 });

test('AC6 a queued message whose admission expired on the way stays queued, goes out again and runs once',async()=>{
 const m=await h.machine({scripts:[okReply,okReply,okReply]});const s=m.session;const lease=(await s.claim()).lease;await free(s);const open=gated(m.provider);
 const busy=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,'Busy')));await s.waitRun(busy.runId!,v=>v.state==='running');await free(s);await success(await settled(()=>s.message(lease,'Queued literal message')));await wait(()=>s.queue(),v=>v.items.length===1);await free(s);
 const lost=lose(m,'start-turn','command',await known());open();await expire(m,await lost);expect(await runStates()).toContain('unknown');
 await back(m);await free(s);expect(await wait(runStates,v=>!v.includes('unknown'))).toContain('rejected');expect((await s.queue()).items).toMatchObject([{state:'queued'}]);expect(asked(m,'Queued literal message')).toBe(0);
 // The item waits out its pause and for the session to change before it goes out again (queue-retry.ts); the pause is skipped here.
 const store=openHubStore(h.hub().dataDir);try{store.writeTransaction((_s,repo)=>{for(const queued of repo.all<QueueRow>('remote_queue',{sessionId:s.sessionId}))if(queued.retryAfter!==undefined)repo.put('remote_queue',queued.item.queueItemId,{...queued,retryAfter:0},{sessionId:queued.sessionId,projectId:queued.projectId,machineId:queued.machineId,seq:queued.item.position});});}finally{store.close();}
 await success(await settled(()=>s.message(lease,'Behind it')));await wait(async()=>asked(m,'Behind it'),v=>v>0,1500);await wait(s.read,v=>v.state==='idle'&&v.activeRunId===null);await free(s);
 expect((await runStates()).sort()).toEqual(['rejected','succeeded','succeeded','succeeded']);expect(m.provider.requests).toHaveLength(3);
},30_000);

test('AC6 a message that did start while every answer was lost keeps its own run, and that run finishes',async()=>{
 const {m,s,lease}=await start();const open=gated(m.provider);const lost=lose(m,'start-turn','everything',await known());const turn=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,'Started unseen')));
 await expire(m,await lost);expect(await runStates()).toEqual(['unknown']);await back(m);open();
 await s.waitRun(turn.runId!,v=>v.state==='succeeded');await free(s);expect(asked(m,'Started unseen')).toBe(1);await wait(s.read,v=>v.state==='idle'&&v.activeRunId===null);await runs(s,lease,'After the unseen start');
});

test('AC6 once a person resolved the run of a start that a crash cut off as lost, nobody asks about it again and the machine stays online',async()=>{
 const m=await h.machine({scripts:[okReply],base});const s=m.session;const lease=(await s.claim()).lease;await free(s);
 hostOf(m,s).apply=async()=>{throw new Error('serve dies here');};const turn=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,'Cut off')));const runId=turn.runId!;
 const id=(await h.hubCommands() as unknown as Command[]).find(c=>c.envelope.kind==='start-turn')!.envelope.commandId;const phase=()=>h.sqlite(h.ledgerFile(m.state),db=>db.query<{phase:string},[string]>('SELECT phase FROM machine_commands WHERE id=?').get(id)?.phase);
 await wait(phase,v=>v==='starting');const bridge=await uncertain.crashed(m,s,async()=>id);await online({bridge});await expire({bridge},id,false);
 const owner=await h.owner(m.state,bridge);const confirmed=await owner.ask({v:1,requestId:'absent',hubId:m.state.hubId,operation:'confirm-run-absence',target:{runId}});if(!confirmed.ok||confirmed.value.kind!=='run-absence-confirmed')throw new Error(JSON.stringify(confirmed));
 const {reconciliationId,expectedRunVersion}=confirmed.value;await success(await h.post(`/hub/v2/machines/${m.state.machine.machineId}/resolve-run`,{runId,expectedRunVersion,localReconciliationId:reconciliationId,decision:'lost',reason:'The crashed daemon is gone'}));
 expect(await owner.ask({v:1,requestId:'release',hubId:m.state.hubId,operation:'release-resolved-run',target:{runId,reconciliationId}})).toMatchObject({ok:true});expect(await phase()).toBe('lost');
 const i=inner({bridge}),receive=i.receive.bind(i),frames:string[]=[];i.receive=async f=>{if(f.payload.commandId!==undefined)frames.push(f.payload.commandId);return receive(f);};
 for(let round=0;round<2;round++){away({bridge});await back({bridge});await Bun.sleep(200);expect(bridge.connected).toBe(true);}expect(frames).not.toContain(id);
 // A Hub that asks all the same does not cost the machine its connection.
 await receive({type:'command',payload:(await command(id)).envelope} as Frame);await Bun.sleep(200);expect(bridge.connected).toBe(true);
},30_000);

test('Hub asks about unanswered commands one at a time, each once per connection, and the machine keeps one copy of a command it was sent twice',async()=>{
 const m=await h.machine({checkouts:3,scripts:[okReply]});const i=inner(m),receive=i.receive.bind(i),ids:string[]=[],leases:Lease[]=[];for(const s of m.sessions){leases.push((await s.claim()).lease);await free(s);}
 i.receive=async f=>{if(f.type==='session-command'){ids.push(f.payload.commandId!);return;}return receive(f);};
 for(const [n,s] of m.sessions.entries())await success(await settled(()=>post.reasoning!(s,leases[n]!)));await wait(async()=>ids.length,v=>v===3);
 away(m);Reflect.deleteProperty(i,'receive');for(const id of ids)await expire(m,id);
 const seen:string[]=[],inbound=i.receive.bind(i),send=i.send.bind(i);i.receive=async f=>{if(ids.includes(f.payload.commandId!))seen.push(`ask ${f.payload.commandId}`);return inbound(f);};i.send=f=>{if(ids.includes(f.payload.commandId!))seen.push(`answer ${f.payload.commandId}`);send(f);};
 await back(m);for(const s of m.sessions)await free(s);await takesChange(m.sessions[0]!,leases[0]!);
 expect(seen).toEqual(ids.flatMap(id=>[`ask ${id}`,`answer ${id}`]));
 const queue=i as unknown as {pendingFrames:unknown[];pendingBytes:number};i.ready=false;const again={type:'session-command',payload:(await command(ids[0]!)).envelope} as Frame;await inbound(again);const bytes=queue.pendingBytes;await inbound(structuredClone(again));
 expect(queue.pendingFrames).toHaveLength(1);expect(queue.pendingBytes).toBe(bytes);i.ready=true;
},30_000);

/** The host answers the next change of `kind` without knowing what it did. */
async function unsure(kind:string,change:(s:Session,lease:Lease)=>Promise<Response>){
 const m=await h.machine({scripts:[okReply,okReply],base});const s=m.session;const lease=(await s.claim()).lease;await free(s);const before=await known(),host=hostOf(m,s),apply=host.apply.bind(host);let attempts=0;
 host.apply=async operation=>operation.kind===kind&&attempts++===0?{v:1,status:'recovery-required',commandName:'reasoning',operationId:operation.operationId,errorCode:'execution-failed',output:'',outputTruncated:false,runId:null} as unknown as SessionHostReceipt:apply(operation);
 const {operationId}=await success<{operationId:string}>(await settled(()=>change(s,lease)));const sent=await wait(async()=>(await h.hubCommands() as unknown as Command[]).find(c=>!before.has(c.envelope.commandId)&&c.receipt),v=>v!==undefined);
 const id=sent!.envelope.commandId,owner=await h.owner(m.state,m.bridge),settle=(requestId:string)=>owner.ask({v:1,requestId,hubId:m.state.hubId,operation:'settle-crashed-command',target:{commandId:id}});
 return {m,s,lease,id,operationId,settle,listed:async()=>{const seen=await owner.ask({v:1,requestId:'look',hubId:m.state.hubId,operation:'inspect'});if(!seen.ok||seen.value.kind!=='inspection')throw new Error('inspection');return seen.value;}};
}
for(const how of ['the report was lost','an older Hub kept the report without freeing the session'] as const)
 test(`AC5 ${how}: the next connection frees the session with no further step`,async()=>{
  const {m,s,lease,id,operationId,settle}=await unsure('command',post.reasoning!);const i=inner(m),send=i.send.bind(i);let report:unknown;i.send=f=>{if(f.payload.commandId===id)report=f.payload;else send(f);};
  expect(await settle('settle')).toMatchObject({ok:true,value:{outcome:'unknown'}});Reflect.deleteProperty(i,'send');expect(report).toMatchObject({receiptId:settledUnknownReceiptId(id)});expect(await held(s)).toBe(true);
  if(how!=='the report was lost'){const store=openHubStore(h.hub().dataDir);try{store.writeTransaction((_s,repo)=>{repo.put('remote_command',id,{...repo.get<Command>('remote_command',id)!,receipt:report,status:'not-applied'});});}finally{store.close();}}
  away(m);await back(m);await free(s);expect(await shown(s,operationId)).toMatchObject({http:409,code:'recovery-required'});await takesChange(s,lease);await runs(s,lease,'After the late report');
 });

test('AC5 a close nobody can establish opens the session again once the operator settled it',async()=>{
 const {s,lease,settle}=await unsure('close-session',post['close-session']!);expect(await row(s)).toMatchObject({closing:true});expect(await held(s)).toBe(true);
 expect(await settle('settle')).toMatchObject({ok:true,value:{command:'close-session',outcome:'unknown'}});await free(s);expect((await row(s)).closing??false).toBe(false);await takesChange(s,lease);await runs(s,lease,'After the settled close');
});

test('AC5 the settlement waits for records Hub has not acknowledged and for a run that is still going',async()=>{
 const {m,s,settle,listed}=await unsure('command',post.reasoning!);const ledger=(m.bridge as unknown as {ledger:{pendingEvents(stream:string):unknown[]}}).ledger,pending=ledger.pendingEvents.bind(ledger);
 ledger.pendingEvents=()=>[{}];expect(await settle('early')).toMatchObject({ok:false,error:{code:'replay-gap'}});ledger.pendingEvents=pending;expect(await held(s)).toBe(true);
 const host=hostOf(m,s),inspect=host.inspect.bind(host);host.inspect=async()=>({...await inspect(),activeRunId:'run-going'});expect(await settle('running')).toMatchObject({ok:false,error:{code:'session-busy'}});host.inspect=inspect;expect(await held(s)).toBe(true);
 expect(await listed()).toMatchObject({unresolved:[{}],truncated:false});
 // Hub cannot say what it holds: the list says that it is not complete.
 const connection=inner(m).connection as unknown as {request(path:string):Promise<unknown>},request=connection.request.bind(connection);connection.request=path=>path.endsWith('/hold')?Promise.reject(new Error('no answer')):request(path);
 expect(await listed()).toMatchObject({unresolved:[],truncated:true});connection.request=request;
 expect(await settle('early')).toMatchObject({ok:true});await free(s);
});

for(const what of ['remove-queue','edit-queue'] as const)
 test(`AC4 ${what} applied, every answer lost, and the running turn ends meanwhile: the session goes on`,async()=>{
  const {m,s,lease}=await start();const open=gated(m.provider);const busy=await success<Control['TurnReceipt']>(await settled(()=>s.message(lease,'Busy')));await s.waitRun(busy.runId!,v=>v.state==='running');await free(s);
  await success(await settled(()=>s.message(lease,'Waiting in line')));await wait(()=>s.queue(),v=>v.items.length===1);await free(s);
  const lost=lose(m,what,'everything',await known());await success(await settled(async()=>{const c=await s.read(),p=await s.queue(),item=p.items[0]!;return s.post(`/queue/${item.queueItemId}`,{expectedSessionVersion:c.version,controller:s.binding(lease),expectedQueueVersion:p.queueVersion,expectedItemVersion:item.version,queueItemId:item.queueItemId,...(what==='edit-queue'?{text:'Edited in line'}:{})},undefined,what==='edit-queue'?'PATCH':'DELETE');}));
  const id=await lost;await expire(m,id);open();await wait(()=>hostOf(m,s).inspect(),v=>v.activeRunId===null);await back(m);await free(s);expect((await command(id)).status).toBe('applied');
  if(what==='edit-queue')await wait(async()=>asked(m,'Edited in line'),v=>v===1);await wait(s.read,v=>v.state==='idle'&&v.activeRunId===null);await free(s);expect(asked(m,'Waiting in line')).toBe(0);await runs(s,lease,'After the queue change');
 },30_000);

import {expect,test} from 'bun:test';
import {tmpdir} from 'node:os';
import {bridgeHarness,gated,wait,type Machine,type Session} from './bridge.test-support';
import {okReply} from '../../commands/agent.test-helpers';
import {enrollMachine,hubSessionPending,success} from '../../hub/remote-v2/fixture.test-support';
import {openHubStore} from '../../hub/store';
import {expirePendingCommands} from '../../hub/remote-v2/delivery';
import type {Control} from '../../remote-control/protocol';

/**
 * Flow 561, through the real Hub, MachineBridge, native host and owner socket: a local release of an expired idle session publishes events
 * the machine must be able to replay, so it asks Hub first. Where Hub would refuse them it stops nothing, and the machine stays online.
 */
type Lease=Control['ControllerLease'];
type Frame={type:string;payload:{kind?:string;commandId?:string}};
type Internals={command(f:Frame):Promise<void>;scheduleReconnect():void;ready:boolean;connection:{socket:{close():void}}};
const h=bridgeHarness();
const inner=(m:Machine)=>m.bridge as unknown as Internals;
const held=(s:Session)=>hubSessionPending(h.hub().dataDir,s.sessionId);
const free=(s:Session)=>wait(async()=>held(s),v=>!v);
const commands=async()=>(await h.hubCommands()) as unknown as Array<{envelope:{commandId:string;kind:string;expiresAt:string};status:string}>;
const start=async()=>{const m=await h.machine({base:process.platform==='darwin'?'/private/tmp':tmpdir(),scripts:[okReply]});const s=m.session;return {m,s,owner:await h.owner(m.state,m.bridge)};};
/** The controller lease runs out on its own, as it does when nobody can renew it. */
const lapse=async(lease:Lease)=>{await Bun.sleep(Math.max(0,Date.parse(lease.expiresAt)-Date.now())+50);};
async function reconnects(m:Machine){inner(m).connection.socket.close();await wait(async()=>m.bridge.connected&&inner(m).ready,v=>!v).catch(()=>undefined);await wait(async()=>m.bridge.connected&&inner(m).ready,v=>v,1000);}
const unacked=(m:Machine)=>h.sqlite(h.ledgerFile(m.state),db=>db.query<{n:number},[]>('SELECT COUNT(*) AS n FROM machine_events WHERE acked=0').get()!.n);
/** The next `kind` command stays in the machine's queue until released: Hub is waiting for its answer. */
function parks(m:Machine,kind:string){const i=inner(m),command=i.command.bind(i);let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});let arrived!:(id:string)=>void;const id=new Promise<string>(r=>{arrived=r;});
 i.command=async f=>{if(f.payload.kind===kind){arrived(f.payload.commandId!);await gate;}return command(f);};return {id,release};}

test('AC7 while Hub waits for an answer of the session the release refuses, stops nothing, and works once the answer is in',async()=>{
 const {m,s,owner}=await start();const lease=(await s.claim(2)).lease;await free(s);const parked=parks(m,'invoke-command');
 await success(await s.invoke(lease,'reasoning',{effort:'none'}));await parked.id;await lapse(lease);
 const view=await owner.inspect(s.sessionId),before=view.sessions[0]!;expect(before.session.state).toBe('idle');
 expect(owner.code(await owner.release('while-held',owner.target(view)))).toBe('session-busy');expect(owner.code(await owner.release('while-held',owner.target(view)))).toBe('session-busy');
 const after=await owner.inspect(s.sessionId);expect(after.sessions[0]).toEqual(before);expect(after.recoveryClaims).toEqual([{requestId:'while-held',sessionId:s.sessionId,state:'complete'}]);expect(await unacked(m)).toBe(0);
 parked.release();await free(s);await reconnects(m);
 const fresh=await owner.inspect(s.sessionId);expect(await owner.release('once-answered',owner.target(fresh))).toMatchObject({ok:true,value:{kind:'released-expired-idle'}});
 await wait(s.read,v=>v.state==='closed'&&v.controller?.state==='released');await reconnects(m);expect(await unacked(m)).toBe(0);
},30_000);

test('AC7 a run Hub shows without a known end refuses the release, and its refusal by the machine opens it',async()=>{
 const {m,s,owner}=await start();const lease=(await s.claim(2)).lease;await free(s);const parked=parks(m,'start-turn');
 const turn=await success<Control['TurnReceipt']>(await s.message(lease,'Expires on the way'));const id=await parked.id;await lapse(lease);
 const expires=Date.parse((await commands()).find(c=>c.envelope.commandId===id)!.envelope.expiresAt);const store=openHubStore(h.hub().dataDir);try{store.writeTransaction((_s,repo)=>{expirePendingCommands(repo,expires+1);});}finally{store.close();}
 expect((await s.run(turn.runId!)).state).toBe('unknown');
 const view=await owner.inspect(s.sessionId);expect(owner.code(await owner.release('unknown-run',owner.target(view)))).toBe('session-busy');
 const refused=await owner.inspect(s.sessionId);expect(refused.sessions[0]).toEqual(view.sessions[0]);expect(refused.recoveryClaims).toMatchObject([{state:'complete'}]);
 const now=Date.now;Date.now=()=>now()+61_000;try{parked.release();await wait(()=>s.run(turn.runId!),v=>v.state==='rejected');}finally{Date.now=now;}await free(s);await reconnects(m);
 const fresh=await owner.inspect(s.sessionId);expect(await owner.release('after-refusal',owner.target(fresh))).toMatchObject({ok:true});
 await wait(s.read,v=>v.state==='closed'&&v.controller?.state==='released');await reconnects(m);expect(await unacked(m)).toBe(0);expect(m.provider.requests).toHaveLength(0);
},30_000);

for(const [what,answer,code] of [['cannot be asked',undefined,'machine-offline'],['is too old to say','machine-http-405','hub-update-required'],['does not know the session','machine-http-404','stale-reference']] as const)
 test(`AC7 a Hub that ${what} refuses the release before anything stops`,async()=>{
  const {m,s,owner}=await start();const lease=(await s.claim(1)).lease;await free(s);await lapse(lease);const view=await owner.inspect(s.sessionId);
  const i=inner(m) as unknown as {connection:{socket:{close():void};request(p:string):Promise<unknown>};scheduleReconnect():void};
  if(answer===undefined){i.scheduleReconnect=()=>{};i.connection.socket.close();await wait(async()=>m.bridge.connected,v=>!v);}
  else {const {MachineError}=await import('./errors');const request=i.connection.request.bind(i.connection);i.connection.request=p=>p.endsWith('/hold')?Promise.reject(new MachineError(answer)):request(p);}
  expect(owner.code(await owner.release('unasked',owner.target(view)))).toBe(code);expect((await owner.inspect(s.sessionId)).sessions[0]).toEqual(view.sessions[0]);
 });

test('AC7 a command Hub has no final answer for refuses the release with its own code, and only the owning machine can ask',async()=>{
 const {m,s,owner}=await start();const lease=(await s.claim(2)).lease;await free(s);const id=(await commands()).find(c=>c.envelope.kind==='claim-controller')!.envelope.commandId;
 const status=(value:string)=>{const store=openHubStore(h.hub().dataDir);try{store.writeTransaction((_s,repo)=>{repo.put('remote_command',id,{...repo.get<object>('remote_command',id)!,status:value});});}finally{store.close();}};
 const ask=async(secret:string,of:string)=>{const r=await fetch(`${h.hub().origin}/hub/v2/machines/${of}/sessions/${s.sessionId}/hold`,{headers:{Authorization:`Bearer ${secret}`}});return r.status===200?await r.json() as unknown:r.status;};
 expect(await ask(m.state.machine.secret,m.state.machine.machineId)).toEqual({commandId:null,localRelease:'controller-live'});await lapse(lease);
 status('expired-unconfirmed');const view=await owner.inspect(s.sessionId);expect(owner.code(await owner.release('unanswered',owner.target(view)))).toBe('recovery-required');
 const refused=await owner.inspect(s.sessionId);expect(refused.sessions[0]).toEqual(view.sessions[0]);expect(refused.recoveryClaims).toMatchObject([{state:'complete'}]);
 const own=m.state.machine,other=await enrollMachine(h.hub().call,h.hub().cookie,[h.hub().project.id]);
 expect(await ask(own.secret,own.machineId)).toEqual({commandId:null,localRelease:'recovery-required'});expect(await ask(other.secret,other.machineId)).toBe(404);expect(await ask(other.secret,own.machineId)).toBeOneOf([401,403,404]);
 status('applied');expect(await ask(own.secret,own.machineId)).toEqual({commandId:null,localRelease:'accepted'});expect(await owner.release('answered',owner.target(view))).toMatchObject({ok:true});await wait(s.read,v=>v.state==='closed'&&v.controller?.state==='released');await reconnects(m);
},30_000);

test('AC7 a cancel that expired before it left Hub changed nothing, so it does not keep the session from being released',async()=>{
 const {m,s,owner}=await start();const open=gated(m.provider);const lease=(await s.claim(3)).lease;await free(s);
 const turn=await success<Control['TurnReceipt']>(await s.message(lease,'Runs while the machine is away'));await s.waitRun(turn.runId!,v=>v.state==='running');await free(s);
 const i=inner(m);i.scheduleReconnect=()=>{};i.connection.socket.close();await wait(async()=>m.bridge.connected,v=>!v);expect((await s.cancel(lease,turn.runId!)).status).toBe(200);
 const cancel=(await commands()).find(c=>c.envelope.kind==='cancel-run')!;const store=openHubStore(h.hub().dataDir);try{store.writeTransaction((_s,repo)=>{expirePendingCommands(repo,Date.parse(cancel.envelope.expiresAt)+1);});}finally{store.close();}
 expect((await commands()).find(c=>c.envelope.kind==='cancel-run')!.status).toBe('expired-unconfirmed');
 open();Reflect.deleteProperty(i,'scheduleReconnect');i.scheduleReconnect();await wait(async()=>m.bridge.connected&&i.ready,v=>v,3000);await s.waitRun(turn.runId!,v=>v.state==='succeeded');await wait(s.read,v=>v.state==='idle');await lapse(lease);
 const view=await owner.inspect(s.sessionId);expect(await owner.release('after-the-cancel',owner.target(view))).toMatchObject({ok:true,value:{kind:'released-expired-idle'}});await wait(s.read,v=>v.state==='closed'&&v.controller?.state==='released');await reconnects(m);expect(await unacked(m)).toBe(0);
},30_000);

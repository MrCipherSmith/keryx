import {afterEach,expect,test} from 'bun:test';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {bridgeHarness,wait,type Machine} from './bridge.test-support';
import {edit,hostIdle,hostOf,internals,openRuns,operationId,putConfig,queueHarness,queueStates,reauthorize,remove,settled,takeover,workspaceCommand} from './bridge.queue.test-support';
import {MachineError} from './errors';
import {okReply} from '../../commands/agent.test-helpers';
import {success} from '../../hub/remote-v2/fixture.test-support';
import type {QueuedAdmissionAuthority} from '../../session/host-types';

/**
 * Review r8 through the real Hub, MachineBridge and native host: what becomes of a queued item whose admission is refused, for every place
 * that refuses. The cause clears by itself (the item goes out again), the item is over, or a person has to act; the operation says which.
 */
const h=bridgeHarness(),{free,held,commands,answered,shown,busy,afterThePause}=queueHarness(h);
const realFetch=globalThis.fetch,realNow=Date.now;
afterEach(()=>{globalThis.fetch=realFetch;Date.now=realNow;});
type Kind='message'|'config'|'command';
const DELIVERY:Record<Kind,string>={message:'start-turn',config:'change-config',command:'invoke-command'};

/** A busy session with one queued item of `kind` at the head and a queued message behind it. */
async function queued(kind:Kind,options:Parameters<typeof h.machine>[0]={}){
 const ran:string[]=[];const m=await h.machine({contributions:[workspaceCommand(ran,'none')],scripts:[okReply,okReply,okReply,okReply],...options});const s=m.session;const lease=(await s.claim()).lease;await free(s);const turn=await busy(m,s,lease);
 const id=await operationId(await settled(()=>kind==='message'?s.message(lease,'Head message'):kind==='config'?putConfig(s,lease,{busyPolicy:'queue-at-idle'}):s.invoke(lease,'risk',{},{busyPolicy:'queue-at-idle',association:{mode:'ad-hoc',profileConsentVersion:1}})));
 await wait(()=>queueStates(s),v=>v.length===1);await free(s);await success(await settled(()=>s.message(lease,'Behind it')));await wait(()=>queueStates(s),v=>v.length===2);await free(s);
 return {m,s,lease,turn,id,kind,ran,admission:nextAdmission(m,kind)};
}
type Queued=Awaited<ReturnType<typeof queued>>;
/** Follows the next delivery of `kind` through the bridge: `claimed` runs as the bridge takes the frame, `granted` after the Hub's grant and before the host. */
function nextAdmission(m:Machine,kind:Kind){
 const bridge=internals(m),hook:{commandId?:string;claimed?:()=>void;granted?:()=>unknown}={};
 const claim=bridge.ledger.claim.bind(bridge.ledger),authorization=bridge.connection.authorization.bind(bridge.connection);
 bridge.ledger.claim=input=>{const taken=claim(input);const payload=(input.envelope as {payload:{kind:string}}).payload;if(hook.commandId===undefined&&payload.kind===DELIVERY[kind]){hook.commandId=input.commandId;hook.claimed?.();}return taken;};
 bridge.connection.authorization=async(...a)=>{const grant=await authorization(...a);if(a[0]===hook.commandId)await hook.granted?.();return grant;};
 return hook;
}
/** The first request the bridge makes about the admission, to read its operation or to get its grant, meets `fault`. */
function failing(at:'operations'|'commands',fault:(real:()=>Promise<Response>,m:Machine)=>Promise<Response>){return ({m,admission}:Queued)=>{let met=false;
 globalThis.fetch=Object.assign(async(...a:Parameters<typeof fetch>)=>{const url=String(a[0]),real=()=>realFetch(...a);
  if(met||admission.commandId===undefined||!url.includes(`/${at}/${admission.commandId}`))return real();met=true;return fault(real,m);},{preconnect:realFetch.preconnect});};}
const status=(code:number)=>async()=>new Response('{}',{status:code});
/** The connection to the Hub is refused, as while it restarts. */
const refusedConnection=()=>realFetch('http://127.0.0.1:1/');
/** The Hub's socket drops while the request is on its way. */
const dropped=(real:()=>Promise<Response>,m:Machine)=>{const answer=real();internals(m).connection.socket.close();return answer;};
/** The host is asked with other pins than the Hub sent, as when they moved on the way. The refusal is the real host's. */
const askedWith=(change:(authority:QueuedAdmissionAuthority)=>Partial<QueuedAdmissionAuthority>)=>({m,s}:Queued)=>{const host=hostOf(m,s),admit=host.admitQueued.bind(host);let once=true;host.admitQueued=(id,digest,authority)=>{const pins=once?change(authority):{};once=false;return admit(id,digest,{...authority,...pins});};};
const seed=(q:Pick<Queued,'m'>)=>path.join(q.m.state.cwd,'seed.txt');
/** The working folder changes after the bridge looked at it. A host that met a changed folder at a launch takes no further turn on it, also once it is as before. */
const changedAtLaunch=(q:Pick<Queued,'m'|'admission'>):void=>{q.admission.granted=()=>writeFileSync(seed(q),'edited while it was admitted');};

interface Row {where:string;kinds?:Kind[];refuse:(q:Queued)=>void|(()=>void);becomes:'again'|'person'|'over';message?:string;session?:string}
const ROWS:Row[]=[
 {where:'the Hub answers 503 to the operation read',refuse:failing('operations',status(503)),becomes:'again',message:'machine-offline',session:'session-busy'},
 {where:'the Hub is not reached for the operation read',refuse:failing('operations',refusedConnection),becomes:'again',message:'machine-offline',session:'session-busy'},
 {where:'the Hub connection drops during the operation read',refuse:failing('operations',dropped),becomes:'again',message:'machine-offline',session:'session-busy'},
 {where:'the Hub answers 409 to the grant request',refuse:failing('commands',status(409)),becomes:'again',message:'machine-offline',session:'session-busy'},
 {where:'the Hub is not reached for the grant request',refuse:failing('commands',refusedConnection),becomes:'again',message:'machine-offline',session:'session-busy'},
 {where:'the Hub connection drops during the grant request',refuse:failing('commands',dropped),becomes:'again',message:'machine-offline',session:'session-busy'},
 // The pool is shared by every Hub of this installation: runs of two other Hubs take both slots as this session's turn frees its own.
 {where:'every run slot of the machine is taken',kinds:['message','command'],refuse:q=>{const pool=internals(q.m).pool,release=pool.release.bind(pool),taken:Array<[string,string,string]>=[];
  pool.release=(...a)=>{release(...a);if(!taken.length)for(const hub of ['hub-x','hub-y'])taken.push([hub,'its-run',pool.claim({hubId:hub,runId:'its-run',daemonId:'other',limit:1}).nonce]);};return ()=>{for(const t of taken)release(...t);};},becomes:'again',message:'machine-busy',session:'session-busy'},
 {where:'the delivery has expired when the bridge takes it',refuse:q=>{q.admission.claimed=()=>{Date.now=()=>{Date.now=realNow;return realNow()+600_000;};};},becomes:'again',message:'command-expired',session:'command-expired'},
 // Coordinator point: the change's body carries the version it was sent for, so a moved version looked like another content.
 {where:'the session version moved before the bridge reads it',refuse:q=>{const host=hostOf(q.m,q.s),inspect=host.inspect.bind(host);q.admission.claimed=()=>{host.inspect=async()=>{host.inspect=inspect;const now=await inspect();return {...now,version:now.version+1};};};},becomes:'again',message:'stale-reference',session:'stale-version'},
 {where:'the delivery is not the change that was queued',kinds:['config','command'],refuse:q=>{const ledger=internals(q.m).ledger,operation=ledger.operation.bind(ledger);ledger.operation=(id,sessionId)=>{const found=operation(id,sessionId);return found&&id===q.id?{...found,body:{...found.body as object,expectedConfigVersion:99}}:found;};return ()=>{ledger.operation=operation;};},becomes:'person',session:'payload-conflict'},
 {where:'the checkout changed',kinds:['message','command'],refuse:q=>{q.admission.claimed=()=>writeFileSync(seed(q),'edited in the working folder');return ()=>writeFileSync(seed(q),'seed');},becomes:'person',message:'checkout-dirty',session:'workspace-conflict'},
 {where:'the local policy no longer allows ad-hoc work',kinds:['message','command'],refuse:q=>{const policy=q.m.state.policy;policy.allowAdHocSessions=false;return ()=>{policy.allowAdHocSessions=true;};},becomes:'person',message:'forbidden',session:'ad-hoc-forbidden'},
 {where:'the host is not free',refuse:q=>{const host=hostOf(q.m,q.s);q.admission.granted=()=>host.setConnected(false);return ()=>host.setConnected(true);},becomes:'again',message:'machine-offline',session:'session-busy'},
 {where:'the session version moved before the host reads it',refuse:askedWith(a=>({expectedSessionVersion:a.expectedSessionVersion-1})),becomes:'again',message:'stale-reference',session:'stale-version'},
 {where:'the delivery has expired when the host takes it',refuse:askedWith(()=>({expiresAt:new Date(0).toISOString()})),becomes:'again',message:'command-expired',session:'command-expired'},
 {where:'the host has another controller',refuse:askedWith(a=>({controller:{...a.controller,controllerLeaseId:'another-lease'}})),becomes:'person',message:'forbidden',session:'controller-conflict'},
 {where:'the checkout changed between the bridge and the host launch',kinds:['message','command'],refuse:changedAtLaunch,becomes:'over'},
];
/** Exactly one busy turn, the head when it ran, and the message behind it reached the provider. */
async function ranBehind(q:Queued,head:number){await wait(async()=>q.m.provider.requests.length,v=>v===2+head);expect(JSON.stringify(q.m.provider.requests.at(-1))).toContain('Behind it');await wait(q.s.read,v=>v.state==='idle');await free(q.s);}

for(const row of ROWS)for(const kind of row.kinds??(['message','config','command'] as const))test(`r8: a queued ${kind} refused because ${row.where}: ${row.becomes}`,async()=>{
 const q=await queued(kind),{m,s,lease,id}=q;const clear=row.refuse(q);
 q.turn.open();const refused=await answered(DELIVERY[kind],2),code=kind==='message'?row.message:row.session;
 if(row.becomes!=='over'){expect(['rejected','not-applied']).toContain(refused.receipt!.status);expect(refused.receipt!.errorCode).toBe(code!);}
 // Nothing of the refused attempt is left on the machine: no reserved run, no run slot. (A run the machine started would keep both.)
 if(row.becomes!=='over'){await free(s);expect(openRuns(m)).toBe(0);expect(q.ran).toEqual([]);expect(m.provider.requests).toHaveLength(1);}
 if(row.becomes==='again'){
  expect(await queueStates(s)).toEqual([[kind,'queued'],['message','queued']]);expect(await shown(s,id)).toMatchObject({http:200,body:{status:'queued'}});
  clear?.();await wait(async()=>m.bridge.connected&&internals(m).ready,v=>v,6000);await afterThePause(s,lease);
  if(kind==='config'){await wait(()=>s.operation<{status:string}>(id),v=>v.status==='applied');await wait(()=>queueStates(s),v=>v[0]?.[1]==='applied');expect((await s.read()).config.configVersion).toBe(2);}
  else{if(kind==='command'){await wait(async()=>q.ran,v=>v.length===1);await ranBehind(q,0);}else{await ranBehind(q,1);expect(JSON.stringify(m.provider.requests[1])).toContain('Head message');}}
  expect(q.ran).toHaveLength(kind==='command'?1:0);
 }else if(row.becomes==='person'){
  expect(await queueStates(s)).toEqual([[kind,'queued'],['message','queued']]);expect(await shown(s,id)).toMatchObject({http:409,body:{error:{code}}});
  // Nothing sends it again, however often the session moves; the way out is the operator's.
  const sent=(await commands(DELIVERY[kind])).length;await afterThePause(s,lease);await free(s);expect(await commands(DELIVERY[kind])).toHaveLength(sent);clear?.();
  const head=(await s.queue()).items.find(i=>i.operationId===id)!;await success(await settled(()=>remove(s,lease,head.queueItemId)));await ranBehind(q,0);
 }else{
  await wait(()=>queueStates(s),v=>v[0]?.[1]==='rejected');
  // The message behind it was sent next, and says why it does not run either.
  await answered('start-turn',kind==='message'?3:2);await free(s);expect(await queueStates(s)).toEqual([[kind,'rejected'],['message','queued']]);expect(await shown(s,(await s.queue()).items.find(i=>i.state==='queued')!.operationId)).toMatchObject({http:409,body:{error:{code:'checkout-dirty'}}});
  const read=await shown(s,id);expect(kind==='message'?read.http:read.body.status).toBe(kind==='message'?409:'rejected');
  expect(q.ran).toEqual([]);expect(openRuns(m)).toBe(0);
 }
 expect(held(s)).toBe(false);
});

// Fix 4: an edit really makes a refused message go out again, the original one and the one a reauthorization put in its place.
test('r8: a queued message whose admission was refused goes out with its edited text once the operator edits it',async()=>{
 const q=await queued('message'),{m,s,lease,id}=q;const policy=m.state.policy;policy.allowAdHocSessions=false;q.turn.open();
 await answered('start-turn',2);await free(s);expect((await shown(s,id)).http).toBe(409);policy.allowAdHocSessions=true;
 const head=(await s.queue()).items.find(i=>i.operationId===id)!;await success(await settled(()=>edit(s,lease,head.queueItemId)));
 await wait(async()=>m.provider.requests.length,v=>v===3);expect(JSON.stringify(m.provider.requests[1])).toContain('Edited text');expect(JSON.stringify(m.provider.requests)).not.toContain('Head message');
 expect((await shown(s,id)).http).toBe(200);await wait(s.read,v=>v.state==='idle');await free(s);
});
/** A message a new holder reauthorized, waiting behind that holder's own running turn. */
async function reauthorized(){
 const m=await h.machine({scripts:[okReply,okReply,okReply,okReply]});const s=m.session;const first=(await s.claim()).lease;await free(s);const before=await busy(m,s,first);
 await success(await settled(()=>s.message(first,'Head message')));await wait(()=>queueStates(s),v=>v.length===1);await free(s);const lease=await takeover(s,first);await wait(()=>queueStates(s),v=>v[0]?.[1]==='suspended');
 before.open();await hostIdle(m,s);await wait(s.read,v=>v.state==='idle');await free(s);const turn=await busy(m,s,lease);
 const id=await operationId(await settled(async()=>reauthorize(s,lease,(await s.queue()).items.find(i=>i.state==='suspended')!)));await wait(()=>queueStates(s),v=>v.some(i=>i[1]==='queued'));await free(s);
 return {m,s,lease,turn,id,admission:nextAdmission(m,'message'),head:async()=>(await s.queue()).items.find(i=>i.operationId===id)!};
}
for(const refused of [false,true])test(`r8: a reauthorized message ${refused?'refused at its admission':'still waiting'} is edited: the session goes on and the edited text goes out`,async()=>{
 const {m,s,lease,turn,id,head}=await reauthorized();const policy=m.state.policy;
 if(refused){policy.allowAdHocSessions=false;turn.open();await answered('start-turn',3);await free(s);expect(await shown(s,id)).toMatchObject({http:409,body:{error:{code:'forbidden'}}});policy.allowAdHocSessions=true;}
 // The Hub takes the machine's event of the edit: a refused one stops every later event of the session.
 await success(await settled(async()=>edit(s,lease,(await head()).queueItemId)));await wait(head,v=>v.text==='Edited text');await free(s);turn.open();
 await wait(async()=>m.provider.requests.length,v=>v===3);expect(JSON.stringify(m.provider.requests[2])).toContain('Edited text');expect(JSON.stringify(m.provider.requests)).not.toContain('Head message');
 await wait(s.read,v=>v.state==='idle');await free(s);const next=await s.turn(lease,'After the edit');await s.waitRun(next.runId!,v=>v.state==='succeeded');
});
// Fix 5.
test('r8: a reauthorized message the host refuses at launch ends its own operation with the refusal',async()=>{
 const q=await reauthorized(),{s,turn,id,head}=q;changedAtLaunch(q);turn.open();await wait(head,v=>v.state==='rejected');await free(s);
 expect(await shown(s,id)).toMatchObject({http:409,body:{error:{code:'machine-rejected'}}});expect(openRuns(q.m)).toBe(0);expect(q.m.provider.requests).toHaveLength(2);
});
// Fix 3, the other side: only an attempt that never passed its start marker gives its run back.
test('r8: a run that may have started is never dropped with a failed command: not at a connection lost after the grant, nor by a cancellation the Hub does not authorize',async()=>{
 const q=await queued('message'),{m,s,lease}=q;
 const running=openRuns(m);expect(running).toBe(1);const authorization=internals(m).connection.authorization;const connection=internals(m).connection;
 connection.authorization=async()=>{throw new MachineError('machine-http-503');};
 expect((await s.run(q.turn.runId)).state).toBe('running');
 // Also before the machine names the run's process: only the command that reserved the run gives it back, never another one about the run.
 const entry=internals(m).runs.get(q.turn.runId)!,named=entry.nativeIdentity;expect(named).toBeDefined();delete entry.nativeIdentity;
 await success(await settled(()=>s.cancel(lease,q.turn.runId)));await answered('cancel-run');expect(openRuns(m)).toBe(running);entry.nativeIdentity=named;
 connection.authorization=authorization;q.admission.granted=()=>{connection.socket.close();};q.turn.open();await s.waitRun(q.turn.runId,v=>v.state==='succeeded');
 const marked=()=>{const ledger=h.ledger(m.state);try{return ledger.commandRecord(m.state.hubId,q.admission.commandId!)?.phase;}finally{ledger.close();}};
 await wait(async()=>q.admission.commandId!==undefined&&marked()!=='received',v=>v);await wait(async()=>m.bridge.connected,v=>v,6000);expect(openRuns(m)).toBe(1);expect(await h.poolRows(m.state)).toBe(1);expect(held(s)).toBe(true);
});

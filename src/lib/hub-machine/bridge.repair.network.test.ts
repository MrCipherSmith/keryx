import {expect,test} from 'bun:test';
import {existsSync,mkdtempSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {bridgeHarness,wait} from './bridge.test-support';
import {success} from '../../hub/remote-v2/fixture.test-support';
import {hubMachineCommand} from '../../commands/hub-machine';
import {allowCheckout,loadEnrollment,machineStateDir} from './config';
import {MachineConnection,enrollMachine} from './client';
import {scriptedProvider} from '../../commands/agent.test-helpers';
import {MachineLedger,setAsideLedger} from './ledger';

const h=bridgeHarness();

test('a machine that is unpaired and paired again with the same Hub connects, and keeps the old ledger',async()=>{
 const first=await h.machine();
 const {state}=first;
 const oldLedger=h.ledger(state);const oldLedgerId=oldLedger.ledgerId;const oldStreams=oldLedger.cursors().map(c=>c.stream);oldLedger.close();
 expect(oldStreams).toContain(`session:${first.session.sessionId}`);
 await first.bridge.stop();

 const output:string[]=[];const cli=(args:string[],env:Record<string,string>={})=>hubMachineCommand(args,{stateDir:state.configDir,env,write:line=>{output.push(line);}});
 await cli(['unpair']);
 const pairing=await success<{code:string}>(await h.post('/hub/v2/machines/pairings',{displayName:'Native machine again',projectIds:[h.hub().project.id]}));
 await cli(['pair','--url',h.hub().origin,'--code-env','PAIRING_CODE'],{PAIRING_CODE:pairing.code});
 allowCheckout(state.configDir,{projectId:h.hub().project.id,checkoutId:state.checkoutIds[0]!,cwd:state.cwd,profileId:'fixture'});
 const enrollment=loadEnrollment(state.configDir)!;
 expect(enrollment.machineId).not.toBe(state.machine.machineId);

 const again=await h.startBridge(state,{},scriptedProvider([]));
 await wait(async()=>again.bridge.connected,Boolean);
 const seen=await wait(()=>h.get<{inventory:unknown;recoveryRequired?:boolean}>(`/hub/v2/machines/${enrollment.machineId}`),v=>v.inventory!==null);
 expect(seen.recoveryRequired??false).toBe(false);

 const fresh=h.ledger(state);expect(fresh.ledgerId).not.toBe(oldLedgerId);expect(fresh.cursors()).toEqual([]);fresh.close();
 // The earlier enrollment's history is set aside, never deleted, and the operator is told where.
 const dir=machineStateDir(state.configDir,state.hubId);
 const archived=readdirSync(dir).find(name=>name===`control.${oldLedgerId}.sqlite`);
 expect(archived).toBeDefined();expect(existsSync(path.join(dir,archived!))).toBe(true);
 expect(output.join('\n')).toContain(archived!);
});

test('a Hub that refuses the hello names its reason, and still refuses another machine\'s session cursor',async()=>{
 const first=await h.machine();
 const pairing=await success<{code:string}>(await h.post('/hub/v2/machines/pairings',{displayName:'Other machine',projectIds:[h.hub().project.id]}));
 const other=await enrollMachine(h.hub().origin,{code:pairing.code,agentVersion:'test-native',ledgerId:'other-ledger'});
 const connection=new MachineConnection({hubUrl:h.hub().origin,machineId:other.machineId,secret:other.secret,ledgerId:'other-ledger',daemonId:'other-daemon',agentVersion:'test-native',sessionCursors:[{sessionId:first.session.sessionId,lastSessionEventSeq:1}],onFrame:()=>{}});
 await expect(connection.connect()).rejects.toMatchObject({code:'hub-refused-scope-denied'});
 connection.close();
});

test('a ledger with an unresolved launch is never set aside, and an unused one is reused',()=>{
 const root=mkdtempSync(path.join(tmpdir(),'machine-ledger-'));h.onCleanup(()=>rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'state','control.sqlite');
 new MachineLedger(file).close();
 expect(setAsideLedger(file)).toBeNull();
 const ledger=new MachineLedger(file);ledger.claim({hubId:'hub',commandId:'command',digest:'digest',runId:'run',checkoutId:'checkout'});ledger.close();
 expect(()=>setAsideLedger(file)).toThrow('recovery-required');
 expect(existsSync(file)).toBe(true);
});

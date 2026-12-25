import {expect,test} from 'bun:test';
import {chmodSync,existsSync,lstatSync,mkdtempSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {realpathSync} from 'node:fs';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
const hubId='a'.repeat(64);
const inspect={v:1 as const,requestId:'request-1',operation:'inspect' as const,hubId};
const inspected={kind:'inspection' as const,hubId,machineId:'m',ledgerId:'ledger',daemonId:'daemon',sessions:[],unresolved:[],recoveryClaims:[],uncertainRuns:[],truncated:false};
function root(){return mkdtempSync(path.join(realpathSync(tmpdir()),'owner-rpc-'));}
test('owner control uses a real protected Unix socket and rejects token-shaped extra fields before dispatch',async()=>{
 const api=await import('./local-control');const dir=root();let calls=0;try{const server=await api.startLocalOwnerControl({configDir:dir,handle:async()=>{calls++;return{ok:true,value:inspected};}});try{expect(lstatSync(api.localControlPath(dir)).isSocket()).toBe(true);expect(lstatSync(api.localControlPath(dir)).mode&0o777).toBe(0o600);expect(await api.requestLocalOwnerControl(dir,inspect)).toEqual({ok:true,value:inspected});expect(calls).toBe(1);expect((await api.requestLocalOwnerControl(dir,{...inspect,Authorization:'Bearer synthetic-machine-secret'})).ok).toBe(false);expect(calls).toBe(1);}finally{await server.stop();}expect(()=>lstatSync(api.localControlPath(dir))).toThrow();}finally{rmSync(dir,{recursive:true,force:true});}
});
test('owner RPC never replaces pre-existing endpoints and cleanup cannot unlink a substituted inode',async()=>{
 const api=await import('./local-control');const dir=root();try{const file=api.localControlPath(dir);writeFileSync(file,'pre-existing',{mode:0o600});await expect(api.startLocalOwnerControl({configDir:dir,handle:async()=>({ok:true,value:inspected})})).rejects.toThrow('unsafe-local-control');expect(readFileSync(file,'utf8')).toBe('pre-existing');rmSync(file);const server=await api.startLocalOwnerControl({configDir:dir,handle:async()=>({ok:true,value:inspected})});rmSync(file);writeFileSync(file,'substituted',{mode:0o600});await expect(server.stop()).rejects.toThrow('local-control-owner-mismatch');expect(readFileSync(file,'utf8')).toBe('substituted');}finally{rmSync(dir,{recursive:true,force:true});}
});
const handle=async()=>({ok:true as const,value:inspected});
/** Another process that starts the owner control in `dir` and reports `ready`, or the code it was refused with. */
function ownerProcess(dir:string){
 const script=`import {startLocalOwnerControl} from ${JSON.stringify(path.join(import.meta.dir,'local-control.ts'))};process.stdin.once('data',async()=>{try{await startLocalOwnerControl({configDir:${JSON.stringify(dir)},handle:async()=>({ok:true,value:${JSON.stringify(inspected)}})});console.log('ready');}catch(cause){console.log(cause.code);}});console.log('waiting');`;
 const child=Bun.spawn([process.execPath,'--no-env-file','--config=/dev/null','--eval',script],{stdin:'pipe',stdout:'pipe',stderr:'inherit'});const reader=child.stdout.getReader();
 const line=async()=>new TextDecoder().decode((await reader.read()).value).trim();
 return{child,line,start:()=>{child.stdin.write('go');child.stdin.flush();}};
}
async function killedOwner(dir:string):Promise<void>{const owner=ownerProcess(dir);expect(await owner.line()).toBe('waiting');owner.start();expect(await owner.line()).toBe('ready');owner.child.kill('SIGKILL');await owner.child.exited;}
test('a socket left by a killed owner is replaced on the next start',async()=>{
 const api=await import('./local-control');const dir=root();try{await killedOwner(dir);const file=api.localControlPath(dir);expect(lstatSync(file).isSocket()).toBe(true);expect((await api.requestLocalOwnerControl(dir,inspect)).ok).toBe(false);
  const server=await api.startLocalOwnerControl({configDir:dir,handle});try{expect(await api.requestLocalOwnerControl(dir,inspect)).toEqual({ok:true,value:inspected});expect(lstatSync(file).mode&0o777).toBe(0o600);}finally{await server.stop();}
  expect(existsSync(file)).toBe(false);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('a live owner keeps its socket when another start finds it',async()=>{
 const api=await import('./local-control');const dir=root();try{const server=await api.startLocalOwnerControl({configDir:dir,handle});try{const before=lstatSync(api.localControlPath(dir)).ino;await expect(api.startLocalOwnerControl({configDir:dir,handle})).rejects.toThrow('local-control-busy');expect(lstatSync(api.localControlPath(dir)).ino).toBe(before);expect(await api.requestLocalOwnerControl(dir,inspect)).toEqual({ok:true,value:inspected});}finally{await server.stop();}}finally{rmSync(dir,{recursive:true,force:true});}
});
test('a leftover that is not a private socket of this user is never removed',async()=>{
 const api=await import('./local-control');const dir=root(),outside=root();try{const file=api.localControlPath(dir);const refused=()=>expect(api.startLocalOwnerControl({configDir:dir,handle})).rejects.toThrow('unsafe-local-control');
  // Dead, but open to other users: whoever left it, it is not a socket keryx publishes.
  await killedOwner(dir);chmodSync(file,0o666);await refused();expect(lstatSync(file).isSocket()).toBe(true);rmSync(file);
  // A link to a genuine leftover elsewhere: neither the link nor its target goes.
  await killedOwner(outside);symlinkSync(api.localControlPath(outside),file);await refused();expect(lstatSync(file).isSymbolicLink()).toBe(true);expect(lstatSync(api.localControlPath(outside)).isSocket()).toBe(true);
 }finally{rmSync(dir,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});
test('of several processes that find the same leftover at once exactly one takes over, and its socket stays',async()=>{
 const api=await import('./local-control');for(let round=0;round<5;round++){const dir=root();const owners:ReturnType<typeof ownerProcess>[]=[];try{await killedOwner(dir);
  for(let n=0;n<4;n++)owners.push(ownerProcess(dir));for(const owner of owners)expect(await owner.line()).toBe('waiting');for(const owner of owners)owner.start();
  expect((await Promise.all(owners.map(owner=>owner.line()))).sort()).toEqual(['local-control-busy','local-control-busy','local-control-busy','ready']);
  expect(await api.requestLocalOwnerControl(dir,inspect)).toEqual({ok:true,value:inspected});expect(readdirSync(dir).filter(name=>name.startsWith('.o-'))).toEqual([]);
 }finally{for(const owner of owners){owner.child.kill('SIGKILL');await owner.child.exited;}rmSync(dir,{recursive:true,force:true});}}
},60000);
test('a socket another start publishes after the probe is not removed',async()=>{
 // Two starts in one process both probe the leftover before either replaces it: the second meets the first one's live socket.
 const api=await import('./local-control');const dir=root();try{await killedOwner(dir);const results=await Promise.allSettled([api.startLocalOwnerControl({configDir:dir,handle}),api.startLocalOwnerControl({configDir:dir,handle})]);
  const started=results.flatMap(result=>result.status==='fulfilled'?[result.value]:[]);const refused=results.flatMap(result=>result.status==='rejected'?[(result.reason as {code:string}).code]:[]);
  expect(started).toHaveLength(1);expect(refused).toEqual(['local-control-busy']);expect(await api.requestLocalOwnerControl(dir,inspect)).toEqual({ok:true,value:inspected});await started[0]!.stop();
 }finally{rmSync(dir,{recursive:true,force:true});}
});
/** A process that only listens on the socket path, as an owner from a release without the owner lock does. `busy` blocks it after. */
async function bareListener(file:string,busy:boolean){
 const script=`require('node:net').createServer(()=>{}).listen(${JSON.stringify(file)},()=>{require('node:fs').chmodSync(${JSON.stringify(file)},0o600);console.log('up');${busy?'setTimeout(()=>{const end=Date.now()+5000;while(Date.now()<end);},10);':''}});`;
 const child=Bun.spawn([process.execPath,'--no-env-file','--config=/dev/null','--eval',script],{stdout:'pipe',stderr:'inherit'});await child.stdout.getReader().read();return child;
}
test('a live owner that holds no owner lock keeps its socket, also while it is too busy to answer',async()=>{
 const api=await import('./local-control');for(const busy of [false,true]){const dir=root();const file=api.localControlPath(dir);const child=await bareListener(file,busy);
  try{await Bun.sleep(100);const before=lstatSync(file).ino;await expect(api.startLocalOwnerControl({configDir:dir,handle})).rejects.toThrow('local-control-busy');expect(lstatSync(file).ino).toBe(before);}finally{child.kill('SIGKILL');await child.exited;rmSync(dir,{recursive:true,force:true});}}
},30000);
test('an owner whose backlog is full is not displaced, though a connection to it then says nobody listens',async()=>{
 const api=await import('./local-control');const dir=root();const file=api.localControlPath(dir);
 const script=`import {startLocalOwnerControl} from ${JSON.stringify(path.join(import.meta.dir,'local-control.ts'))};await startLocalOwnerControl({configDir:${JSON.stringify(dir)},handle:async()=>({ok:true,value:${JSON.stringify(inspected)}})});console.log('ready');setTimeout(()=>{const end=Date.now()+5000;while(Date.now()<end);},10);`;
 const child=Bun.spawn([process.execPath,'--no-env-file','--config=/dev/null','--eval',script],{stdout:'pipe',stderr:'inherit'});const waiting:ReturnType<typeof createConnection>[]=[];
 try{await child.stdout.getReader().read();await Bun.sleep(100);for(let n=0;n<700;n++){const socket=createConnection(file);socket.on('error',()=>{});waiting.push(socket);}await Bun.sleep(300);
  const before=lstatSync(file).ino;await expect(api.startLocalOwnerControl({configDir:dir,handle})).rejects.toThrow('local-control-busy');expect(lstatSync(file).ino).toBe(before);
 }finally{for(const socket of waiting)socket.destroy();child.kill('SIGKILL');await child.exited;rmSync(dir,{recursive:true,force:true});}
},30000);
test('a leftover that vanishes or changes between the look and the connection is judged by what is there then',async()=>{
 const api=await import('./local-control');const dir=root();const file=api.localControlPath(dir);try{
  await killedOwner(dir);expect(await api.leftoverSocket(file,async()=>{rmSync(file);return true;})).toBeNull();
  await killedOwner(dir);let child:Awaited<ReturnType<typeof bareListener>>|undefined;
  try{await expect(api.leftoverSocket(file,async()=>{rmSync(file);child=await bareListener(file,false);return true;})).rejects.toThrow('local-control-busy');expect(lstatSync(file).isSocket()).toBe(true);}finally{child?.kill('SIGKILL');await child?.exited;}
 }finally{rmSync(dir,{recursive:true,force:true});}
},30000);
test('client refuses unsafe parent permissions and symlink endpoints without invoking the owner',async()=>{
 const api=await import('./local-control');const dir=root(),outside=root();try{symlinkSync(path.join(outside,'socket'),api.localControlPath(dir));expect((await api.requestLocalOwnerControl(dir,inspect)).ok).toBe(false);rmSync(api.localControlPath(dir));chmodSync(dir,0o755);expect((await api.requestLocalOwnerControl(dir,inspect)).ok).toBe(false);await expect(api.startLocalOwnerControl({configDir:dir,handle:async()=>({ok:true,value:inspected})})).rejects.toThrow('unsafe-config-path');}finally{rmSync(dir,{recursive:true,force:true});rmSync(outside,{recursive:true,force:true});}
});
test('a separate owner process accepts only bounded local requests and drains its own socket',async()=>{
 const api=await import('./local-control');const dir=root();const script=`import {startLocalOwnerControl} from ${JSON.stringify(path.join(import.meta.dir,'local-control.ts'))};const server=await startLocalOwnerControl({configDir:${JSON.stringify(dir)},handle:async()=>({ok:true,value:${JSON.stringify(inspected)}})});console.log('ready');process.on('SIGTERM',async()=>{await server.stop();process.exit(0);});await new Promise(()=>{});`;const child=Bun.spawn([process.execPath,'--no-env-file','--config=/dev/null','--eval',script],{stdout:'pipe',stderr:'pipe'});try{const reader=child.stdout.getReader();const ready=await reader.read();expect(new TextDecoder().decode(ready.value)).toContain('ready');expect(await api.requestLocalOwnerControl(dir,inspect)).toEqual({ok:true,value:inspected});expect((await api.requestLocalOwnerControl(dir,{...inspect,requestId:'x'.repeat(20000)})).ok).toBe(false);}finally{child.kill('SIGTERM');await child.exited;rmSync(dir,{recursive:true,force:true});}
});
test('a crashed-command settlement names the cause of a recorded refusal, and a code that is no refusal never reaches the operator (review r7)',async()=>{
 const api=await import('./local-control');const dir=root();let code='stale-version';
 const value=()=>({kind:'settled-crashed-command',commandId:'command-1',sessionId:'session-1',command:'submit-message',outcome:'not-applied',receipt:{status:'not-applied',errorCode:code},resubmit:'yes'});
 try{const server=await api.startLocalOwnerControl({configDir:dir,handle:async()=>({ok:true,value:value()}) as never});const ask=()=>api.requestLocalOwnerControl(dir,{...inspect,operation:'settle-crashed-command',target:{commandId:'command-1'}});
  try{expect(await ask()).toEqual({ok:true,value:value()} as never);code='recovery-required';expect((await ask()).ok).toBe(true);code='made-up';expect(await ask().then(result=>result.ok,()=>false)).toBe(false);}finally{await server.stop();}
 }finally{rmSync(dir,{recursive:true,force:true});}
});

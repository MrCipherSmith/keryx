import{expect,test}from'bun:test';import{mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync}from'node:fs';import{tmpdir}from'node:os';import path from'node:path';
import{MachineContextSync}from'./context';
test('one project invalidation fetch updates the validated shared machine cache without pollers and leaves every checkout untouched',async()=>{const root=mkdtempSync(path.join(tmpdir(),'machine-context-'));let calls=0;const server=Bun.serve({port:0,async fetch(){calls++;await Bun.sleep(15);return Response.json({revision:2,fullSnapshot:true,manifest:[],documents:[],deletedDocumentIds:[]});}});try{const mappings=['one','two'].map(checkoutId=>{const cwd=path.join(root,checkoutId);mkdirSync(path.join(cwd,'.metaproject'),{recursive:true});writeFileSync(path.join(cwd,'.metaproject','index.md'),'# Local index\n');return {projectId:'project',checkoutId,cwd,profileId:'native'};});const sync=new MachineContextSync({hubUrl:server.url.origin,token:'test-only-token',cacheRoot:path.join(root,'cache'),mappings});await Promise.all([sync.invalidate('project',2),sync.invalidate('project',1),sync.invalidate('project',2)]);expect(calls).toBe(1);
 // Hosted sessions read canonical context from the machine's own cache (hub_context), so a sync never writes a developer's checkout:
 // the tracked index stays byte-identical and no backup or binding file appears next to it.
 expect(await sync.read('project')).toMatchObject({source:'hub-canonical',projectId:'project',revision:2});
 for(const m of mappings){expect(readFileSync(path.join(m.cwd,'.metaproject','index.md'),'utf8')).toBe('# Local index\n');expect(readdirSync(path.join(m.cwd,'.metaproject'))).toEqual(['index.md']);}
 await sync.invalidate('project',1);expect(calls).toBe(1);await expect(sync.invalidate('foreign',3)).rejects.toThrow('scope-denied');}finally{server.stop(true);rmSync(root,{recursive:true,force:true});}});
test('agent context port reads only validated scoped cache documents and reflects the next canonical revision',async()=>{
 const root=mkdtempSync(path.join(tmpdir(),'machine-context-read-'));let revision=1;const{createHash}=await import('node:crypto');const content=()=>`Canonical update ${revision}`;const server=Bun.serve({port:0,fetch(){const text=content(),digest=createHash('sha256').update(text).digest('hex');return Response.json({revision,fullSnapshot:true,manifest:[{id:'doc',path:'wiki/source.md',kind:'wiki',version:revision,contentDigest:digest}],documents:[{id:'doc',projectId:'p',path:'wiki/source.md',kind:'wiki',version:revision,contentDigest:digest,content:text,approval:'accepted',sourceRevision:'source'}],deletedDocumentIds:[]});}});try{const cwd=path.join(root,'repo');mkdirSync(path.join(cwd,'.metaproject'),{recursive:true});writeFileSync(path.join(cwd,'.metaproject','index.md'),'# Index');const sync=new MachineContextSync({hubUrl:server.url.origin,token:'isolated',cacheRoot:path.join(root,'cache'),mappings:[{projectId:'p',checkoutId:'c',cwd,profileId:'native'}]});await sync.initialize();expect(JSON.stringify(await sync.read('p','doc'))).toContain('Canonical update 1');revision=2;await sync.invalidate('p',2);expect(JSON.stringify(await sync.read('p','doc'))).toContain('Canonical update 2');await expect(sync.read('foreign','doc')).rejects.toThrow('scope-denied');await expect(sync.read('p','missing')).rejects.toThrow('not-found');}finally{server.stop(true);rmSync(root,{recursive:true,force:true});}
});
const KINDS=['wiki','spec','memory','rule','skill','decision'] as const;
type ManifestEntry={id:string;path:string;kind:string;version:number;contentDigest:string};
/** A synced machine context holding `count` one-line documents of mixed kinds, listed by the Hub in descending path order. */
async function manifestFixture(count:number,use:(sync:MachineContextSync,entries:ManifestEntry[])=>Promise<void>){
 const{createHash}=await import('node:crypto');const root=mkdtempSync(path.join(tmpdir(),'machine-context-manifest-'));
 const documents=Array.from({length:count},(_,i)=>{const n=String(count-i).padStart(5,'0'),kind=KINDS[i%KINDS.length]!,content=`# Document ${n}`;return{id:`d${n}`,projectId:'p',path:`.metaproject/shared/page-${n}-${kind}.md`,kind,version:1,contentDigest:createHash('sha256').update(content).digest('hex'),content,approval:'accepted',sourceRevision:'source'};});
 const entries=documents.map(({id,path:documentPath,kind,version,contentDigest})=>({id,path:documentPath,kind,version,contentDigest}));
 const server=Bun.serve({port:0,fetch:()=>Response.json({revision:1,fullSnapshot:true,manifest:entries,documents,deletedDocumentIds:[]})});
 try{const cwd=path.join(root,'repo');mkdirSync(cwd,{recursive:true});const sync=new MachineContextSync({hubUrl:server.url.origin,token:'isolated',cacheRoot:path.join(root,'cache'),mappings:[{projectId:'p',checkoutId:'c',cwd,profileId:'native'}]});await sync.initialize();await use(sync,entries);}
 finally{server.stop(true);rmSync(root,{recursive:true,force:true});}
}
const bytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value));
const compactEntries=(entries:ManifestEntry[])=>entries.map(({id,path:documentPath,kind,version})=>({id,path:documentPath,kind,version}));
test('a manifest that fits the read cap comes back whole, digests included, with no truncation fields',async()=>{
 await manifestFixture(12,async(sync,entries)=>{
  expect(JSON.stringify(await sync.read('p'))).toBe(JSON.stringify({source:'hub-canonical',projectId:'p',revision:1,manifest:entries}));
 });
});
test('a manifest of a few hundred mixed-kind documents comes back complete as compact entries instead of failing the read',async()=>{
 await manifestFixture(300,async(sync,entries)=>{
  // The fixture must overflow the cap with digests, or this test proves nothing.
  expect(bytes({source:'hub-canonical',projectId:'p',revision:1,manifest:entries})).toBeGreaterThan(32768);
  const value=await sync.read('p');
  expect(JSON.stringify(value)).toBe(JSON.stringify({source:'hub-canonical',projectId:'p',revision:1,manifest:compactEntries(entries)}));
  expect(new Set(compactEntries(entries).map(entry=>entry.kind))).toEqual(new Set<string>(KINDS));
  expect(bytes(value)).toBeLessThanOrEqual(32768);
  // One document is still read in full, by the id its compact entry carries.
  expect(await sync.read('p','d00001')).toMatchObject({document:{id:'d00001',content:'# Document 00001'}});
 });
});
test('a manifest too large even as compact entries comes back as a path-ordered prefix marked truncated with the total, under the cap',async()=>{
 await manifestFixture(2000,async(sync,entries)=>{
  const value=await sync.read('p') as {manifest:ReturnType<typeof compactEntries>;manifestTruncated?:boolean;manifestTotal?:number};
  expect(value).toMatchObject({source:'hub-canonical',projectId:'p',revision:1,manifestTruncated:true,manifestTotal:2000});
  expect(bytes(value)).toBeLessThanOrEqual(32768);
  const ordered=compactEntries(entries).sort((a,b)=>a.path<b.path?-1:1);
  expect(value.manifest.length).toBeGreaterThan(100);expect(value.manifest.length).toBeLessThan(2000);
  expect(value.manifest).toEqual(ordered.slice(0,value.manifest.length));
  // The prefix is as long as the cap allows: one more entry would not fit.
  expect(bytes({...value,manifest:ordered.slice(0,value.manifest.length+1)})).toBeGreaterThan(32768);
 });
});

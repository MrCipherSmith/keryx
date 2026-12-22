import { test,expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync,mkdtempSync,mkdirSync,readdirSync,readFileSync,writeFileSync,rmSync,copyFileSync } from 'node:fs';
import { join,resolve } from 'node:path';
import { tmpdir } from 'node:os';

const NEVER_LINE='const NEVER = ["/hub/", "/api", "/mcp", "/healthz"];\n';
const WORKER_TEMPLATE='const CACHE_NAME = "__CACHE_NAME__";\nconst SHELL = "__SHELL_ASSETS__";\n'+NEVER_LINE;
/** A stand-in frontend build that writes the given files into dist. */
const buildScript=(files:Record<string,string>)=>"import { mkdirSync,writeFileSync } from 'node:fs';import { dirname,join } from 'node:path';for(const [name,content] of Object.entries("+JSON.stringify(files)+")){const file=join('dist',name);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,content);}\n";
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const cacheNameOf=(script:string)=>/keryx-hub-shell-[0-9a-f]{16}/.exec(script)?.[0];

/** Every path under `dir` with its content digest, so a write anywhere in the fixture changes the result. */
const tree=(dir:string):string[]=>readdirSync(dir,{withFileTypes:true}).flatMap(entry=>{const path=join(dir,entry.name);return entry.isDirectory()?[path+'/',...tree(path)]:[path+' '+createHash('sha256').update(readFileSync(path)).digest('hex')];}).sort();

// `--check` writing nothing, fresh or stale, is what lets the release build run it as a
// non-building step (src/lib/production-graph.test.ts, READ_ONLY_RELEASE_CHECKS).
/** A minimal copy of the frontend inputs with a stand-in build, so the real script runs against it. */
function fixture(root:string){
 for(const path of ['scripts','src/hub','src/remote-control','apps/hub-web/src','apps/hub-web/public'])mkdirSync(join(root,path),{recursive:true});
 copyFileSync(resolve(import.meta.dir,'build-hub-web.ts'),join(root,'scripts/build-hub-web.ts'));
 const shared=join(root,'src/remote-control/owned-controls.ts');copyFileSync(resolve(import.meta.dir,'../src/remote-control/owned-controls.ts'),shared);
 const reviewShared=['review-guide.ts','review-guide-resolution.ts'].map(name=>{const file=join(root,'src/hub',name);copyFileSync(resolve(import.meta.dir,'../src/hub',name),file);return file;});
 const app=join(root,'apps/hub-web');writeFileSync(join(app,'src/main.ts'),"import { isOwnedControlCommand } from '../../../src/remote-control/owned-controls'; import * as guide from '../../../src/hub/review-guide'; import * as resolution from '../../../src/hub/review-guide-resolution'; console.log(isOwnedControlCommand('tasks.kill'),guide,resolution);\n");
 writeFileSync(join(app,'package.json'),JSON.stringify({name:'frontend-input-fixture',scripts:{build:'bun build-fixture.ts'}}));
 writeFileSync(join(app,'build-fixture.ts'),"import { mkdirSync,writeFileSync } from 'node:fs';mkdirSync('dist',{recursive:true});writeFileSync('dist/index.html','<!doctype html><title>Freshness fixture</title>');\n");
 writeFileSync(join(app,'public/sw.js'),WORKER_TEMPLATE);writeFileSync(join(app,'public/manifest.webmanifest'),'{\n "name": "Fixture"\n}\n');
 for(const name of ['bun.lock','tsconfig.json','vite.config.ts'])writeFileSync(join(app,name),'{}\n');writeFileSync(join(app,'index.html'),'<!doctype html><title>Fixture source</title>\n');
 const run=(...args:string[])=>Bun.spawnSync([process.execPath,join(root,'scripts/build-hub-web.ts'),...args],{cwd:root,stdout:'pipe',stderr:'pipe',timeout:10000});
 return{shared,reviewShared,app,run};
}

// `--check` writing nothing, fresh or stale, is what lets the release build run it as a
// non-building step (src/lib/production-graph.test.ts, READ_ONLY_RELEASE_CHECKS).
test('embedded frontend freshness rejects changes to its shared owned-controls runtime input, and --check writes nothing',()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-inputs-'));
 try{
  const{shared,run}=fixture(root);
  const sources=tree(root);const build=run();expect(build.exitCode).toBe(0);
  // Anti-vacuous: the snapshot does see the writes of a real build.
  const built=tree(root);expect(built).not.toEqual(sources);expect(run('--check').exitCode).toBe(0);expect(tree(root)).toEqual(built);
  writeFileSync(shared,readFileSync(shared,'utf8')+'\n// Changed shared browser runtime input.\n');
  const changed=tree(root);
  const stale=run('--check');expect(stale.exitCode).not.toBe(0);expect(stale.stderr.toString()).toContain('Frontend assets are stale');expect(tree(root)).toEqual(changed);
 }finally{rmSync(root,{recursive:true,force:true});}
});

// A changed shell must change the worker script and its cache name, and the template is never embedded as is.
test('the embedded worker is generated from the template with the shell of the build, and a different shell yields a different script',async()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-worker-'));
 try{
  const{app,run}=fixture(root);const generated=join(root,'src/hub/web-assets.generated.ts');
  const worker=async()=>(await import(generated+'?'+Math.random()) as {webAssets:Record<string,{body:string}>}).webAssets['/sw.js']?.body??'';
  expect(run().exitCode).toBe(0);const first=await worker();
  expect(first).not.toContain('__CACHE_NAME__');expect(first).not.toContain('__SHELL_ASSETS__');expect(first).toMatch(/keryx-hub-shell-[0-9a-f]{16}/);
  // The shell pairs each path with the digest of the bytes served there.
  expect(first).toContain('const SHELL = '+JSON.stringify([['/',sha('<!doctype html><title>Freshness fixture</title>')]])+';');
  writeFileSync(join(app,'build-fixture.ts'),"import { mkdirSync,writeFileSync } from 'node:fs';mkdirSync('dist',{recursive:true});writeFileSync('dist/index.html','<!doctype html><title>Other shell</title>');writeFileSync('dist/extra.css','body{}');\n");
  expect(run().exitCode).toBe(0);const second=await worker();
  expect(second).not.toBe(first);expect(second).toContain('"/extra.css"');expect(/keryx-hub-shell-[0-9a-f]{16}/.exec(second)?.[0]).not.toBe(/keryx-hub-shell-[0-9a-f]{16}/.exec(first)?.[0]);
 }finally{rmSync(root,{recursive:true,force:true});}
});

// The cache name must follow the content, not only the path list: a new build that keeps every path still gets its own cache.
test('a rebuild that changes only the content of an existing path yields a different cache name and a different script',async()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-worker-content-'));
 try{
  const{app,run}=fixture(root);const generated=join(root,'src/hub/web-assets.generated.ts');
  const read=async()=>(await import(generated+'?'+Math.random()) as {webAssets:Record<string,{body:string}>}).webAssets;
  const files={'index.html':'<!doctype html><title>One</title>','app.css':'body{color:black}'};
  writeFileSync(join(app,'build-fixture.ts'),buildScript(files));expect(run().exitCode).toBe(0);const first=await read();
  writeFileSync(join(app,'build-fixture.ts'),buildScript({...files,'app.css':'body{color:white}'}));expect(run().exitCode).toBe(0);const second=await read();
  expect(Object.keys(second).sort()).toEqual(Object.keys(first).sort());
  expect(cacheNameOf(first['/sw.js']!.body)).toBeTruthy();expect(cacheNameOf(second['/sw.js']!.body)).toBeTruthy();
  expect(cacheNameOf(second['/sw.js']!.body)).not.toBe(cacheNameOf(first['/sw.js']!.body));
  expect(second['/sw.js']!.body).not.toBe(first['/sw.js']!.body);
  expect(second['/sw.js']!.body).toContain(JSON.stringify(['/app.css',sha('body{color:white}')]));expect(first['/sw.js']!.body).toContain(JSON.stringify(['/app.css',sha('body{color:black}')]));
 }finally{rmSync(root,{recursive:true,force:true});}
});

// A template that lost a placeholder, or names one twice, would ship a worker with a wrong shell or a literal token.
for(const[label,template,token]of [
 ['no cache name placeholder','const SHELL = "__SHELL_ASSETS__";\n'+NEVER_LINE,'"__CACHE_NAME__"'],
 ['two cache name placeholders',WORKER_TEMPLATE+'const OTHER = "__CACHE_NAME__";\n','"__CACHE_NAME__"'],
 ['no shell placeholder','const CACHE_NAME = "__CACHE_NAME__";\n'+NEVER_LINE,'"__SHELL_ASSETS__"'],
 ['two shell placeholders',WORKER_TEMPLATE+'const OTHER = "__SHELL_ASSETS__";\n','"__SHELL_ASSETS__"'],
] as const)test('the build refuses a worker template with '+label+' and names the token',()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-worker-template-'));
 try{
  const{app,run}=fixture(root);writeFileSync(join(app,'public/sw.js'),template);
  const build=run();expect(build.exitCode).not.toBe(0);expect(build.stderr.toString()).toContain('Service worker template must hold exactly one '+token);
  expect(existsSync(join(root,'src/hub/web-assets.generated.ts'))).toBe(false);
 }finally{rmSync(root,{recursive:true,force:true});}
});

// The private prefixes are the NEVER array of the worker template: the build reads them from there, so there is one list.
/** The prefixes of the real worker's NEVER array, read the way a reader of the file sees them. */
const realNever=():string[]=>JSON.parse(/const NEVER\s*=\s*(\[[^\]]*\])/.exec(readFileSync(resolve(import.meta.dir,'../apps/hub-web/public/sw.js'),'utf8'))![1]!);
/** Builds an index plus one extra asset against a worker template and reports whether the build refused the asset as private. */
function refusesAsset(template:string,name:string){
 const root=mkdtempSync(join(tmpdir(),'keryx-web-private-'));
 try{
  const{app,run}=fixture(root);writeFileSync(join(app,'public/sw.js'),template);
  writeFileSync(join(app,'build-fixture.ts'),buildScript({'index.html':'<!doctype html><title>Fixture</title>',[name]:'export {}'}));
  const build=run();const refused=build.exitCode!==0&&build.stderr.toString().includes('Frontend asset under a private path prefix: /'+name);
  if(refused)expect(existsSync(join(root,'src/hub/web-assets.generated.ts'))).toBe(false);else expect(build.exitCode).toBe(0);
  return refused;
 }finally{rmSync(root,{recursive:true,force:true});}
}

test('the build refuses an asset under every prefix of the real worker\'s NEVER array, and nothing one directory away',()=>{
 const real=readFileSync(resolve(import.meta.dir,'../apps/hub-web/public/sw.js'),'utf8');const prefixes=realNever();
 // The four names the worker is documented to keep private; a prefix added to the worker later is covered by the loop below.
 expect(prefixes).toEqual(expect.arrayContaining(['/hub/','/api','/mcp','/healthz']));
 for(const prefix of prefixes){const name=prefix.slice(1).replace(/\/$/,'')+'/leak.js';expect({name,refused:refusesAsset(real,name)}).toEqual({name,refused:true});}
 expect(refusesAsset(real,'assets/hub/leak.js')).toBe(false);
},60_000);

test('a prefix that only the worker template names is refused, and one it does not name is not: the list is the template\'s',()=>{
 const only=WORKER_TEMPLATE.replace(NEVER_LINE,'const NEVER = ["/only/"];\n');
 expect(refusesAsset(only,'only/leak.js')).toBe(true);
 expect(refusesAsset(only,'api/leak.js')).toBe(false);
},30_000);

for(const[label,never]of [['no NEVER array',''],['an array that is not plain JSON','const NEVER = [\'/hub/\'];\n'],['an empty array','const NEVER = [];\n'],['a prefix without a leading slash','const NEVER = ["hub/"];\n']] as const)test('the build refuses a worker template with '+label+' and says why',()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-never-'));
 try{
  const{app,run}=fixture(root);writeFileSync(join(app,'public/sw.js'),WORKER_TEMPLATE.replace(NEVER_LINE,never));
  const build=run();expect(build.exitCode).not.toBe(0);expect(build.stderr.toString()).toContain('Service worker template must hold a NEVER array of double-quoted path prefixes');
  expect(existsSync(join(root,'src/hub/web-assets.generated.ts'))).toBe(false);
 }finally{rmSync(root,{recursive:true,force:true});}
});

// The Vite copy of the template is never embedded: it would put /sw.js into its own shell and ship the literal placeholders.
test('a worker copy in the frontend build output is replaced by the generated worker and is not part of the shell',async()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-worker-copy-'));
 try{
  const{app,run}=fixture(root);const generated=join(root,'src/hub/web-assets.generated.ts');
  writeFileSync(join(app,'build-fixture.ts'),buildScript({'index.html':'<!doctype html><title>Fixture</title>','sw.js':'template copy'}));
  expect(run().exitCode).toBe(0);
  const{webAssets}=await import(generated+'?'+Math.random()) as {webAssets:Record<string,{body:string}>};
  const body=webAssets['/sw.js']!.body;
  expect(body).not.toContain('template copy');expect(body).toMatch(/keryx-hub-shell-[0-9a-f]{16}/);
  expect(body).toContain('const SHELL = '+JSON.stringify([['/',sha('<!doctype html><title>Fixture</title>')]])+';');
  expect(body).not.toContain('"/sw.js"');
 }finally{rmSync(root,{recursive:true,force:true});}
});

// The worker compares the digest of the bytes it is served at install: for a binary asset those are the decoded bytes, not the base64 text.
test('a binary asset is embedded as base64 and the shell carries the digest of its raw bytes',async()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-png-'));
 try{
  const{app,run}=fixture(root);const generated=join(root,'src/hub/web-assets.generated.ts');
  const png=Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0xff,0x00,0xfe,0x80]);
  writeFileSync(join(app,'build-fixture.ts'),"import { mkdirSync,writeFileSync } from 'node:fs';mkdirSync('dist',{recursive:true});writeFileSync('dist/index.html','<!doctype html><title>Fixture</title>');writeFileSync('dist/icon.png',Buffer.from("+JSON.stringify([...png])+"));\n");
  expect(run().exitCode).toBe(0);
  const mod=await import(generated+'?'+Math.random()) as {webAssets:Record<string,{body:string;encoding?:string;contentType:string}>;webAssetDigests:Record<string,string>};
  const icon=mod.webAssets['/icon.png']!;
  expect(icon.encoding).toBe('base64');expect(icon.contentType).toBe('image/png');expect(Buffer.from(icon.body,'base64').equals(png)).toBe(true);
  expect(mod.webAssetDigests['/icon.png']).toBe(sha(icon.body));
  const rawDigest=createHash('sha256').update(png).digest('hex');
  expect(rawDigest).not.toBe(sha(icon.body));
  expect(mod.webAssets['/sw.js']!.body).toContain(JSON.stringify(['/icon.png',rawDigest]));
 }finally{rmSync(root,{recursive:true,force:true});}
});

// A Windows checkout may hold CRLF: the digest is taken over LF text, or the committed artifact could never verify there.
test('embedded frontend freshness is the same for CRLF and LF text inputs, including the script itself',()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-crlf-'));
 try{
  const{shared,reviewShared,app,run}=fixture(root);expect(run().exitCode).toBe(0);expect(run('--check').exitCode).toBe(0);
  const crlf=(file:string)=>writeFileSync(file,readFileSync(file,'utf8').replaceAll('\r\n','\n').replaceAll('\n','\r\n'));
  for(const file of [shared,...reviewShared,join(root,'scripts/build-hub-web.ts'),join(app,'src/main.ts'),join(app,'public/manifest.webmanifest'),join(app,'public/sw.js'),join(app,'index.html'),join(app,'package.json'),join(app,'bun.lock'),join(app,'tsconfig.json'),join(app,'vite.config.ts')])crlf(file);
  expect(readFileSync(shared,'utf8')).toContain('\r\n');
  expect(run('--check').exitCode).toBe(0);
  // A real content change is still stale.
  writeFileSync(shared,readFileSync(shared,'utf8')+'// changed\r\n');
  expect(run('--check').exitCode).not.toBe(0);
 }finally{rmSync(root,{recursive:true,force:true});}
});


for(const name of ['review-guide.ts','review-guide-resolution.ts'])test(`embedded frontend freshness detects ${name} changes without writing during check`,()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-review-input-'));
 try{
  const{run}=fixture(root);expect(run().exitCode).toBe(0);expect(run('--check').exitCode).toBe(0);
  const file=join(root,'src/hub',name);writeFileSync(file,readFileSync(file,'utf8')+'\n// Changed shared review browser behavior.\n');
  const changed=tree(root),stale=run('--check');expect(stale.exitCode).not.toBe(0);expect(stale.stderr.toString()).toContain('Frontend assets are stale');expect(tree(root)).toEqual(changed);
 }finally{rmSync(root,{recursive:true,force:true});}
});

// The outside inputs are whatever the sources import as values, followed through each file found: none is named in the script.
test('a file outside the application is an input as soon as a source imports a value from it, also through another outside file, and a type-only import is not',()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-derived-input-'));
 try{
  const{app,run}=fixture(root);mkdirSync(join(root,'src/shared/deep'),{recursive:true});
  const direct=join(root,'src/shared/contract.ts'),through=join(root,'src/shared/deep/limits.ts'),typed=join(root,'src/shared/shapes.ts'),unused=join(root,'src/shared/unused.ts');
  writeFileSync(direct,"export { LIMIT } from './deep/limits';\nexport const path = '/v1';\n");writeFileSync(through,'export const LIMIT = 1;\n');
  writeFileSync(typed,'export type Shape = { a: number };\n');writeFileSync(unused,'export const nothing = 0;\n');
  writeFileSync(join(app,'src/feature.ts'),"import {\n  path,\n  LIMIT,\n} from '../../../src/shared/contract';\nimport type { Shape } from '../../../src/shared/shapes';\nimport { type Shape as Again } from '../../../src/shared/shapes';\nexport const use = (shape: Shape, again: Again) => [path, LIMIT, shape, again];\n");
  // A test file of the application is not part of the bundle: what only it imports is not an input.
  writeFileSync(join(app,'src/feature.test.ts'),"import { nothing } from '../../../src/shared/unused';\nconsole.log(nothing);\n");
  expect(run().exitCode).toBe(0);expect(run('--check').exitCode).toBe(0);
  const edit=(file:string)=>writeFileSync(file,readFileSync(file,'utf8')+'// changed\n');
  for(const file of [typed,unused]){edit(file);expect({file,exit:run('--check').exitCode}).toEqual({file,exit:0});}
  for(const file of [through,direct]){
   const before=readFileSync(file,'utf8');edit(file);const stale=run('--check');
   expect({file,stale:stale.exitCode!==0&&stale.stderr.toString().includes('Frontend assets are stale')}).toEqual({file,stale:true});
   writeFileSync(file,before);expect(run('--check').exitCode).toBe(0);
  }
 }finally{rmSync(root,{recursive:true,force:true});}
},60_000);

test('a source that imports a value from a missing file outside the application stops the build and the check, naming both',()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-missing-input-'));
 try{
  const{app,run}=fixture(root);writeFileSync(join(app,'src/feature.ts'),"import { gone } from '../../../src/shared/gone';\nconsole.log(gone);\n");
  for(const args of [[],['--check']]){const result=run(...args);expect(result.exitCode).not.toBe(0);expect(result.stderr.toString()).toContain('Frontend source apps/hub-web/src/feature.ts imports ../../../src/shared/gone, which is not a file of this checkout');}
  expect(existsSync(join(root,'src/hub/web-assets.generated.ts'))).toBe(false);
 }finally{rmSync(root,{recursive:true,force:true});}
});

// Each import form the bundle can reach an outside file through is followed; `export * from` and the side-effect form have no clause.
for(const[label,source]of [
 ['a dynamic import',"export const load = () => import('../../../src/shared/lazy');\n"],
 ['a dynamic import split over lines',"export const load = () => import(\n  '../../../src/shared/lazy'\n);\n"],
 ['a side-effect import',"import '../../../src/shared/lazy';\n"],
 ['a re-export of everything',"export * from '../../../src/shared/lazy';\n"],
 ['a default import with a type beside it',"import lazy, { type Lazy } from '../../../src/shared/lazy';\nexport const use = (value: Lazy) => [lazy, value];\n"],
] as const)test('an outside file reached through '+label+' is an input',()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-import-form-'));
 try{
  const{app,run}=fixture(root);mkdirSync(join(root,'src/shared'),{recursive:true});const lazy=join(root,'src/shared/lazy.ts');
  writeFileSync(lazy,'export type Lazy = number;\nexport default 1;\n');writeFileSync(join(app,'src/feature.ts'),source);
  expect(run().exitCode).toBe(0);expect(run('--check').exitCode).toBe(0);
  writeFileSync(lazy,readFileSync(lazy,'utf8')+'// changed\n');
  const stale=run('--check');expect(stale.exitCode).not.toBe(0);expect(stale.stderr.toString()).toContain('Frontend assets are stale');
 }finally{rmSync(root,{recursive:true,force:true});}
});

// A comment may show an import of a path that does not exist (an example, a removed file): it must not stop the build.
for(const[label,source]of [
 ['a line comment',"// was: import { gone } from '../../../src/shared/gone';\nexport const one = 1;\n"],
 ['a trailing line comment',"export const one = 1; // see import('../../../src/shared/gone')\n"],
 ['a block comment',"/* import { gone } from '../../../src/shared/gone'; */\nexport const one = 1;\n"],
 ['a documentation comment',"/**\n * Use it as:\n * import { gone } from '../../../src/shared/gone';\n */\nexport const one = 1;\n"],
] as const)test('import-shaped text naming a missing file in '+label+' stops neither the build nor the check',()=>{
 const root=mkdtempSync(join(tmpdir(),'keryx-web-comment-import-'));
 try{
  const{app,run}=fixture(root);writeFileSync(join(app,'src/feature.ts'),source);
  const build=run();expect(build.stderr.toString()).not.toContain('which is not a file of this checkout');expect(build.exitCode).toBe(0);expect(run('--check').exitCode).toBe(0);
 }finally{rmSync(root,{recursive:true,force:true});}
});

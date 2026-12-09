/** Build and embed the isolated React application, or verify its source/artifact digests. */
import { createHash } from 'node:crypto';
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const application=join(root,'apps/hub-web');
const output=join(root,'src/hub/web-assets.generated.ts');
const check=process.argv.includes('--check');
if(process.argv.slice(2).some(arg=>arg!=='--check'))throw new Error('Usage: bun scripts/build-hub-web.ts [--check]');
const digest=(value:string|Buffer)=>createHash('sha256').update(value).digest('hex');
async function files(directory:string):Promise<string[]>{const result:string[]=[];for(const entry of await readdir(directory,{withFileTypes:true})){const path=join(directory,entry.name);if(entry.isSymbolicLink())throw new Error('Symlinks are not allowed in frontend build inputs');if(entry.isDirectory())result.push(...await files(path));else if(entry.isFile())result.push(path);}return result;}
// The digest must not depend on the platform: POSIX-style relative paths, and text inputs hashed with LF line endings (a Windows checkout may hold CRLF).
const posix=(path:string)=>relative(root,path).split(sep).join('/');
const textInput=/\.(?:tsx?|jsx?|css|html|json|lock|svg|md|txt|webmanifest)$/;
// Files outside the application that its sources import as values are part of the bundle, so they are inputs too. They are found by
// following the relative imports of the sources (and of each file found), never named here: a new shared import cannot be missed.
// The check must not build, so the imports are read from the text with a pattern, not taken from the bundler:
//  - followed: `import ... from`, `export ... from`, a side-effect `import '...'` and a dynamic `import('...')` with a literal relative path;
//  - not followed: a type-only import (it adds nothing to the bundle) and a test file (it is not part of the bundle);
//  - not followed, and so not an input unless it lies under apps/hub-web: a bare or aliased specifier, a computed `import(expr)`,
//    a CSS `@import` or `url(...)`, and `new URL(..., import.meta.url)`. Nothing in the application uses one of these to reach
//    outside it today; one that does must be given a relative import or be added here.
// Import-shaped text in a comment or a string is matched like an import. When its path exists the file becomes an input, which only
// makes the check stricter. When it does not exist, a match in a comment is ignored and any other stops the build and the check.
const importStatement=/\b(?:import|export)\s+(type\s+)?([\w*${}\s,]*?)\s*from\s*(['"])(\.{1,2}\/[^'"\n]+)\3|\bimport\s*\(?\s*(['"])(\.{1,2}\/[^'"\n]+)\5/g;
const typeOnlyClause=(clause:string)=>{const named=/^\{([^}]*)\}$/.exec(clause.trim());return named!==null&&named[1]!.split(',').map(part=>part.trim()).filter(Boolean).every(part=>part.startsWith('type '));};
// Whether the text at `index` reads as part of a comment: after `//` on its line, on a `*` line of a block comment, or behind an unclosed `/*`.
const inComment=(text:string,index:number)=>{const line=text.slice(text.lastIndexOf('\n',index-1)+1,index);return line.includes('//')||/^\s*(?:\*|\/\*)/.test(line)||text.lastIndexOf('/*',index)>text.lastIndexOf('*/',index);};
const isFile=async(path:string)=>{try{return(await lstat(path)).isFile();}catch{return false;}};
async function importedOutside(sources:string[]):Promise<string[]>{
 const inside=application+sep;const found=new Set<string>();const seen=new Set<string>();const queue=sources.filter(path=>/\.(?:tsx?|jsx?)$/.test(path)&&!/\.test\.[tj]sx?$/.test(path));
 for(let file=queue.pop();file!==undefined;file=queue.pop()){
  if(seen.has(file))continue;seen.add(file);
  const text=await readFile(file,'utf8');
  for(const match of text.matchAll(importStatement)){
   if(match[4]!==undefined&&(match[1]!==undefined||typeOnlyClause(match[2]!)))continue;
   const specifier=(match[4]??match[6]!).replace(/[?#].*$/,'');const base=resolve(dirname(file),specifier);if(base.startsWith(inside))continue;
   let target:string|undefined;for(const suffix of ['','.ts','.tsx','.js','.jsx','.json','/index.ts','/index.tsx'])if(await isFile(base+suffix)){target=base+suffix;break;}
   if(target===undefined&&inComment(text,match.index))continue;
   if(target===undefined||!target.startsWith(root+sep))throw new Error('Frontend source '+posix(file)+' imports '+specifier+', which is not a file of this checkout');
   found.add(target);queue.push(target);
  }
 }
 return[...found];
}
const sources=await files(join(application,'src'));
const inputs=[...sources,...await files(join(application,'public')),...['package.json','bun.lock','index.html','tsconfig.json','vite.config.ts'].map(name=>join(application,name)),join(root,'scripts/build-hub-web.ts'),...await importedOutside(sources)].sort((a,b)=>posix(a)<posix(b)?-1:posix(a)>posix(b)?1:0);
const hash=createHash('sha256');for(const path of inputs){hash.update(posix(path)+'\0');let bytes=await readFile(path);if(textInput.test(path)&&bytes.includes(13))bytes=Buffer.from(bytes.toString('latin1').replaceAll('\r\n','\n'),'latin1');hash.update(String(bytes.length)+'\0');hash.update(bytes);}
const inputDigest=hash.digest('hex');
if(check){
 try{const generated=await import(pathToFileURL(output).href) as {webInputDigest:string;webAssetDigests:Record<string,string>;webAssets:Record<string,{body:string;contentType:string;encoding?:'base64'}>};if(generated.webInputDigest!==inputDigest)throw new Error('Frontend assets are stale');for(const[path,asset]of Object.entries(generated.webAssets))if(digest(asset.body)!==generated.webAssetDigests[path])throw new Error('Frontend asset digest mismatch');if(!generated.webAssets['/'])throw new Error('Frontend index missing');console.log('Hub frontend freshness verified: '+inputDigest);}
 catch(error){throw new Error('Hub frontend missing or stale. Run bun run build:hub-web from the complete checkout. '+(error instanceof Error?error.message:'Invalid artifact'), {cause:error});}
}else{
 const child=Bun.spawn([process.execPath,'run','--cwd',application,'build'],{cwd:root,stdout:'inherit',stderr:'inherit'});if(await child.exited!==0)throw new Error('Frontend build failed');
 const dist=join(application,'dist');const assets:Record<string,{contentType:string;body:string;encoding?:'base64'}>={};const assetDigests:Record<string,string>={};const servedDigests:Record<string,string>={};
 // Paths the worker never answers: the NEVER array of the worker template is the one list, so an asset there (never a shell path) is refused here instead of making the worker throw at install.
 let worker=await readFile(join(application,'public/sw.js'),'utf8');
 const never=/const NEVER\s*=\s*(\[[^\]]*\])/.exec(worker)?.[1];let privatePrefixes:unknown;try{privatePrefixes=never===undefined?undefined:JSON.parse(never);}catch{/* Reported below. */}
 if(!Array.isArray(privatePrefixes)||privatePrefixes.length===0||privatePrefixes.some(prefix=>typeof prefix!=='string'||!prefix.startsWith('/')))throw new Error('Service worker template must hold a NEVER array of double-quoted path prefixes');
 const prefixes=privatePrefixes as string[];const isPrivate=(key:string)=>prefixes.some(prefix=>key===prefix||key.startsWith(prefix.endsWith('/')?prefix:prefix+'/'));
 const types:Record<string,string>={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.webmanifest':'application/manifest+json','.png':'image/png'};
 for(const path of (await files(dist)).sort()){
  const name=relative(dist,path).replaceAll('\\','/');if(name.startsWith('/')||name.split('/').some(part=>!part||part==='..'||part==='.')||name.endsWith('.map'))throw new Error('Unsafe frontend asset');
  // The worker is generated below from its template, after every other asset is known; the copy Vite made of the template is never embedded.
  if(name==='sw.js')continue;
  const meta=await lstat(path);if(meta.size>5*1024*1024)throw new Error('Frontend asset too large');
  const type=types[name.slice(name.lastIndexOf('.'))];if(!type)throw new Error('Unsupported frontend asset type: '+name);
  const key=name==='index.html'?'/':'/'+name;if(isPrivate(key))throw new Error('Frontend asset under a private path prefix: '+key);
  // Text assets keep the plain string; a binary asset is stored base64 and says so, and its digest is the digest of the stored string.
  // The served digest is taken over the bytes the Hub answers with (the decoded bytes of a base64 asset): the worker compares it at install.
  const binary=type==='image/png';const bytes=await readFile(path);const body=binary?bytes.toString('base64'):bytes.toString('utf8');assets[key]=binary?{contentType:type,body,encoding:'base64'}:{contentType:type,body};assetDigests[key]=digest(body);servedDigests[key]=digest(binary?bytes:Buffer.from(body,'utf8'));
 }
 // Service worker: the shell is every other embedded path with the digest of its served bytes; the cache name carries a digest of those pairs, so a changed path or content changes the script bytes and the name.
 const shell=Object.keys(assets).sort().map(key=>[key,servedDigests[key]!]);const cacheName='keryx-hub-shell-'+digest(JSON.stringify(shell)).slice(0,16);
 const replacements:Array<[string,string]>=[['"__CACHE_NAME__"',JSON.stringify(cacheName)],['"__SHELL_ASSETS__"',JSON.stringify(shell)]];
 for(const[token,value]of replacements){if(worker.split(token).length!==2)throw new Error('Service worker template must hold exactly one '+token);worker=worker.replace(token,()=>value);}
 assets['/sw.js']={contentType:types['.js']!,body:worker};assetDigests['/sw.js']=digest(worker);
 const source='// Generated by scripts/build-hub-web.ts. Do not edit.\nexport const webInputDigest = '+JSON.stringify(inputDigest)+';\nexport const webAssetDigests: Record<string,string> = '+JSON.stringify(assetDigests)+';\nexport const webAssets: Record<string,{contentType:string;body:string;encoding?:"base64"}> = '+JSON.stringify(assets)+';\n';
 let current='';try{current=await readFile(output,'utf8');}catch{/* First build. */}if(source!==current)await writeFile(output,source);
 console.log('Embedded '+Object.keys(assets).length+' Hub frontend assets; input '+inputDigest);
}

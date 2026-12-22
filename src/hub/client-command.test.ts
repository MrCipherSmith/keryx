import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { HubConnector } from './connector';
import { resolveProjectRoot } from '../session/paths';
import { checkoutRoot, hubCommand, HUB_HELP } from './client-command';

test('context-only client cannot start a server while the full CLI can inject its server handler', async () => {
    await expect(hubCommand(['serve'])).rejects.toThrow('Server commands require');
    let starts=0;
    await hubCommand(['serve'],undefined,'help',async()=>{starts++;});
    expect(starts).toBe(1);
    await expect(hubCommand(['serve','--unexpected'],undefined,'help',async()=>{starts++;})).rejects.toThrow('Unknown or repeated');
    expect(starts).toBe(1);
});
test('compiled standalone context client excludes the server and generated browser assets', async () => {
    const built=await Bun.build({entrypoints:[resolve(import.meta.dir,'client-main.ts')],target:'bun'});
    expect(built.success).toBe(true);
    const bundle=await built.outputs[0]!.text();
    expect(bundle.includes('function startHub(')).toBe(false);
    expect(bundle.includes('// src/hub/server.ts')).toBe(false);
    expect(bundle.includes('var webAssets')).toBe(false);
});
test('import needs the injected secret scanner and the standalone client does not advertise it', async () => {
    let built=0;
    await expect(hubCommand(['import'])).rejects.toThrow('Import requires the full Keryx installation');
    await expect(hubCommand(['import','--unexpected'],undefined,'help',undefined,async()=>{built++;return async()=>({policies:[]});})).rejects.toThrow('Unknown or repeated');
    expect(built).toBe(0);
    expect(HUB_HELP).toContain('OpenSpec, wiki, memory, rules, skills and decisions Markdown');
    expect(HUB_HELP).toContain('secret finding are withheld');
    const p=Bun.spawn([process.execPath,'--no-env-file','--config=/dev/null',resolve(import.meta.dir,'client-main.ts'),'--help'],{stdout:'pipe',stderr:'pipe'});
    const help=await new Response(p.stdout).text();
    expect(await p.exited).toBe(0);
    expect(help).toContain('  sync ');
    expect(help).toContain('  connect ');
    expect(help).not.toMatch(/^\s+import\s/m);
    expect(help).not.toContain('withheld');
    expect(help).not.toContain('  serve ');
});
test('import prints the result, lists each withheld document on standard error and exits 0', async () => {
    const root=realpathSync(mkdtempSync(join(tmpdir(),'hub-import-command-')));
    const uploaded:string[]=[];
    const server=Bun.serve({port:0,async fetch(request){
        if(!new URL(request.url).pathname.endsWith('/import')) return Response.json({id:'p',version:1});
        uploaded.push(...(await request.json() as {documents:{path:string}[]}).documents.map(document=>document.path));
        return Response.json({documents:[],proposals:[],project:{id:'p',version:2},receipt:{}});
    }});
    try {
        const cwd=join(root,'checkout'),config=join(root,'config');
        mkdirSync(join(cwd,'.metaproject','wiki'),{recursive:true});
        for(const name of ['broken','fine','flagged']) writeFileSync(join(cwd,'.metaproject','wiki',name+'.md'),'# '+name+'\n');
        // The binding the child process finds through XDG_CONFIG_HOME; the token reaches it by environment only.
        await new HubConnector({cwd,token:'test-only-token',cacheRoot:join(config,'keryx','hub')}).connect(server.url.toString(),'p');
        // The full CLI path of the command with a stub in place of the security module: one finding, one scanner failure, one clean document.
        const script=`import { hubCommand } from ${JSON.stringify(resolve(import.meta.dir,'client-command.ts'))};
await hubCommand(['import'], undefined, 'help', undefined, async () => async document => {
    if (document.path.endsWith('broken.md')) throw Error('scanner detail that must not be printed');
    return { policies: document.path.endsWith('flagged.md') ? ['secrets.stub-policy', 'secrets.other-policy'] : [] };
});`;
        const child=Bun.spawn([process.execPath,'--no-env-file','--config=/dev/null','-e',script],{cwd,stdout:'pipe',stderr:'pipe',env:{...process.env,KERYX_HUB_TOKEN:'test-only-token',XDG_CONFIG_HOME:config}});
        const [stdout,stderr,exitCode]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);
        expect(stderr.split('\n').filter(line=>line.startsWith('withheld '))).toEqual([
            'withheld .metaproject/wiki/broken.md: scan-failed',
            'withheld .metaproject/wiki/flagged.md: secret-finding (secrets.stub-policy, secrets.other-policy)',
        ]);
        expect(stderr).not.toContain('scanner detail');
        expect(exitCode).toBe(0);
        expect(JSON.parse(stdout)).toEqual({imported:1,proposals:0,withheld:[
            {path:'.metaproject/wiki/broken.md',kind:'wiki',reason:'scan-failed',policies:[]},
            {path:'.metaproject/wiki/flagged.md',kind:'wiki',reason:'secret-finding',policies:['secrets.stub-policy','secrets.other-policy']},
        ]});
        expect(uploaded).toEqual(['.metaproject/wiki/fine.md']);
    } finally { server.stop(true); rmSync(root,{recursive:true,force:true}); }
});

test('the checkout root session sync is set on is the project root the session sender reads, for every kind of directory', () => {
    const root=realpathSync(mkdtempSync(join(tmpdir(),'hub-checkout-root-')));
    try {
        const checkout=join(root,'checkout'), worktree=join(root,'worktree'), plain=join(root,'plain');
        mkdirSync(join(checkout,'.git'),{recursive:true});
        mkdirSync(join(checkout,'packages','deep','er'),{recursive:true});
        mkdirSync(join(worktree,'src'),{recursive:true});
        // A linked worktree has a .git file, not a directory.
        writeFileSync(join(worktree,'.git'),'gitdir: /elsewhere/.git/worktrees/worktree\n');
        mkdirSync(join(plain,'nested'),{recursive:true});
        // A checkout inside a checkout: the nearest one wins.
        mkdirSync(join(checkout,'vendor','inner','.git'),{recursive:true});
        mkdirSync(join(checkout,'vendor','inner','lib'),{recursive:true});
        const expected: [string,string][] = [
            [checkout,checkout], [join(checkout,'packages','deep','er'),checkout],
            [worktree,worktree], [join(worktree,'src'),worktree],
            [join(checkout,'vendor','inner','lib'),join(checkout,'vendor','inner')],
        ];
        for (const [directory,projectRoot] of expected) {
            expect(checkoutRoot(directory)).toBe(projectRoot);
            expect(resolveProjectRoot(directory)).toBe(projectRoot);
        }
        // Outside any checkout both answer the same, whatever lies above the temporary directory on this machine.
        for (const directory of [plain,join(plain,'nested'),join(plain,'nested','..','nested')])
            expect(checkoutRoot(directory)).toBe(resolveProjectRoot(directory));
    } finally { rmSync(root,{recursive:true,force:true}); }
});

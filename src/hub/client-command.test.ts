import { expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { hubCommand, HUB_HELP } from './client-command';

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
    expect(help).not.toContain('import');
    expect(help).not.toContain('withheld');
    expect(help).not.toContain('  serve ');
});

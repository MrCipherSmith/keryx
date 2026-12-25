import { afterEach, expect, test } from 'bun:test';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { acquireMachineDaemon, hubIdentity, machineStateDir, saveEnrollment } from './config';
import { acquireServeDaemon } from './daemon-lock';
import { MachineLedger } from './ledger';
import { localControlPath } from './local-control';
import { machineNoticeText } from './notice';
import { writeMachinePolicy } from './policy';
import { startConfiguredMachineBridges } from './startup';

// Nothing listens there: a bridge starts and keeps reconnecting, which is all these tests need of a Hub.
const hubUrl = 'http://127.0.0.1:9', hubId = hubIdentity(hubUrl);
const roots: string[] = [], children: Bun.Subprocess[] = [];
afterEach(async () => {
    for (const child of children.splice(0)) { child.kill('SIGKILL'); await child.exited; }
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function enrolled(): { dir: string; lockFile: string } {
    // A short root: the owner socket's path must fit the Unix limit.
    const dir = mkdtempSync(path.join(process.platform === 'darwin' ? '/private/tmp' : realpathSync(tmpdir()), 'daemon-lock-')); roots.push(dir);
    saveEnrollment(dir, { hubUrl, machineId: 'm', secret: 's'.repeat(43) });
    writeMachinePolicy(dir, { version: 2, hubId, enabled: true, maxConcurrentRuns: 1, checkouts: [], allowAdHocSessions: false, allowedCandidateIds: [], profiles: [] });
    return { dir, lockFile: path.join(machineStateDir(dir, hubId), 'daemon.lock') };
}
/** What `keryx serve` starts for the Hub, in its own process; `line` reads the bridge count and the lock-related notices. */
function serveProcess(dir: string) {
    const script = `import {startConfiguredMachineBridges} from ${JSON.stringify(path.join(import.meta.dir, 'startup.ts'))};
console.log('waiting');process.stdin.once('data',async()=>{const notices=[];const {count}=await startConfiguredMachineBridges({configDir:${JSON.stringify(dir)},onNotice:code=>notices.push(code)});
console.log(JSON.stringify({count,notices:notices.filter(code=>/busy|unproven|unsafe/.test(code))}));});setInterval(()=>{},1000);`;
    const child = Bun.spawn([process.execPath, '--no-env-file', '--eval', script], { stdin: 'pipe', stdout: 'pipe', stderr: 'inherit' }); children.push(child);
    const reader = child.stdout.getReader();
    const line = async (): Promise<string> => new TextDecoder().decode((await reader.read()).value).trim();
    return { child, line, start: () => { child.stdin.write('go'); child.stdin.flush(); } };
}
async function crashedServe(dir: string): Promise<void> {
    const serve = serveProcess(dir);
    expect(await serve.line()).toBe('waiting');
    serve.start();
    expect(JSON.parse(await serve.line())).toEqual({ count: 1, notices: [] });
    serve.child.kill('SIGKILL'); await serve.child.exited;
}

test('after a killed serve the next start takes over its daemon lock and its owner socket', async () => {
    const { dir, lockFile } = enrolled();
    await crashedServe(dir);
    const left = readFileSync(lockFile, 'utf8');
    expect(lstatSync(localControlPath(dir)).isSocket()).toBe(true);
    const notices: string[] = [];
    const startup = await startConfiguredMachineBridges({ configDir: dir, onNotice: (code) => notices.push(code) });
    try {
        expect(startup.count).toBe(1);
        expect(readFileSync(lockFile, 'utf8')).not.toBe(left);
        for (const code of ['machine-busy', 'daemon-lock-unproven', 'local-control-busy']) expect(notices).not.toContain(code);
    } finally { await startup.stop(); }
    expect(existsSync(lockFile)).toBe(false);
    expect(existsSync(localControlPath(dir))).toBe(false);
}, 30000);

test('a live serve keeps its lock, and the second one says the machine is busy', async () => {
    const { dir, lockFile } = enrolled();
    const serve = serveProcess(dir);
    expect(await serve.line()).toBe('waiting'); serve.start();
    expect(JSON.parse(await serve.line())).toEqual({ count: 1, notices: [] });
    const held = readFileSync(lockFile, 'utf8');
    expect(() => acquireServeDaemon(dir, hubId)).toThrow('machine-busy');
    expect(readFileSync(lockFile, 'utf8')).toBe(held);
}, 30000);

test('a lock whose writer is not proven gone stays and is reported as unproven', () => {
    const { dir, lockFile } = enrolled();
    // No ledger yet, so nobody recorded who holds it.
    const lock = acquireMachineDaemon(dir, hubId);
    expect(() => acquireServeDaemon(dir, hubId)).toThrow('daemon-lock-unproven');
    // A ledger that does not know this lock.
    const ledger = new MachineLedger(path.join(machineStateDir(dir, hubId), 'control.sqlite'));
    ledger.recordDaemon({ daemonId: 'other', lockNonce: 'other-lock', pid: 1, pgid: 1, startedAt: 'gone' }); ledger.close();
    expect(() => acquireServeDaemon(dir, hubId)).toThrow('daemon-lock-unproven');
    expect(readFileSync(lockFile, 'utf8')).toBe(lock.nonce);
    // A torn write is no proof either.
    writeFileSync(lockFile, '');
    expect(() => acquireServeDaemon(dir, hubId)).toThrow('daemon-lock-unproven');
    expect(existsSync(lockFile)).toBe(true);
});

test('of several serves started at once after a crash exactly one takes the machine', async () => {
    const { dir } = enrolled();
    await crashedServe(dir);
    const serves = Array.from({ length: 4 }, () => serveProcess(dir));
    for (const serve of serves) expect(await serve.line()).toBe('waiting');
    for (const serve of serves) serve.start();
    const results = (await Promise.all(serves.map((serve) => serve.line()))).map((line) => JSON.parse(line) as { count: number; notices: string[] });
    expect(results.map((result) => result.count).sort()).toEqual([0, 0, 0, 1]);
    // The winner may not have recorded itself yet when another start looks, so a loser may also call the holder unproven.
    for (const result of results) for (const code of result.notices) expect(result.count === 0 && ['machine-busy', 'daemon-lock-unproven'].includes(code)).toBe(true);
}, 60000);

test('a notice keeps its code first and explains the ones that name no cause', () => {
    for (const code of ['machine-busy', 'daemon-lock-unproven', 'local-control-busy', 'unsafe-local-control', 'checkout-busy', 'local-policy', 'quota-exceeded']) expect(machineNoticeText(code)).toStartWith(`${code} (`);
    expect(machineNoticeText('machine-disconnected')).toBe('machine-disconnected');
    expect(machineNoticeText('toString')).toBe('toString');
    expect(machineNoticeText('quota-exceeded', 'app')).toEndWith(' · checkout app');
});

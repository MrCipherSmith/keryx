import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hubMachineCommand } from '../../commands/hub-machine';
import { acquireCheckoutLease, readCheckoutLease } from './checkout-lease';
import { hubIdentity, machineStateDir, saveEnrollment } from './config';
import { MachineLedger } from './ledger';
import { readProcessIdentity, type ProcessIdentity } from './process-identity';
import { releaseStaleCheckout } from './stale-checkout';

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const HUB = 'https://hub.example', hubId = hubIdentity(HUB);

/** A paired machine with one mapped checkout, held by a session of `old-daemon`. */
function heldCheckout() {
    const root = mkdtempSync(path.join(tmpdir(), 'stale-')); dirs.push(root);
    const cwd = path.join(root, 'app'), configDir = path.join(root, 'state');
    mkdirSync(cwd); expect(Bun.spawnSync(['git', 'init', '-q', cwd]).exitCode).toBe(0);
    saveEnrollment(configDir, { hubUrl: HUB, machineId: 'm', secret: 's'.repeat(43) });
    acquireCheckoutLease(cwd, { hubId, runId: 'old-session', daemonId: 'old-daemon' });
    const record = (file: string, identity: ProcessIdentity): void => {
        const ledger = new MachineLedger(path.join(machineStateDir(configDir, hubId), file));
        try { ledger.recordDaemon({ daemonId: 'old-daemon', lockNonce: 'nonce', ...identity }); } finally { ledger.close(); }
    };
    return { cwd, record, release: () => releaseStaleCheckout(configDir, hubId, { checkoutId: 'app', cwd }), configDir };
}
/** A process that ran and is gone, with the identity recorded while it lived. */
async function goneProcess(): Promise<ProcessIdentity> {
    const child = Bun.spawn([process.execPath, '-e', 'setInterval(()=>{},1000)'], { stdout: 'ignore', stderr: 'ignore' });
    const identity = readProcessIdentity(child.pid)!;
    child.kill('SIGKILL'); await child.exited;
    return identity;
}

test('a lock an earlier enrollment left is released once its set-aside ledger proves the daemon gone', async () => {
    const held = heldCheckout();
    held.record('control.earlier.sqlite', await goneProcess());
    expect(held.release()).toEqual({ kind: 'checkout-lease', checkoutId: 'app', state: 'released', daemonId: 'old-daemon', sessionId: 'old-session' });
    expect(readCheckoutLease(held.cwd)).toBeNull();
    expect(held.release()).toEqual({ kind: 'checkout-lease', checkoutId: 'app', state: 'absent' });
});
test('a lock whose daemon still runs stays', () => {
    const held = heldCheckout();
    held.record('control.earlier.sqlite', readProcessIdentity(process.pid)!);
    expect(held.release).toThrow('daemon-live');
    expect(readCheckoutLease(held.cwd)).not.toBeNull();
});
test('a lock of the current enrollment is left to its recovery, even when the daemon is gone', async () => {
    const held = heldCheckout();
    held.record('control.sqlite', await goneProcess());
    expect(held.release).toThrow('recovery-required');
    expect(readCheckoutLease(held.cwd)).not.toBeNull();
});
test('a lock nothing knows the owner of stays, and the answer names its file', () => {
    const held = heldCheckout(), outcome = held.release();
    expect(outcome).toMatchObject({ state: 'unproven', daemonId: 'old-daemon' });
    expect(existsSync(outcome.lockFile!)).toBe(true);
});
test('a lock of another Hub is never released', () => {
    const held = heldCheckout();
    expect(() => releaseStaleCheckout(held.configDir, hubIdentity('https://other.example'), { checkoutId: 'app', cwd: held.cwd })).toThrow('lease-owner-mismatch');
});
test('the command takes only a checkout this machine maps', async () => {
    const held = heldCheckout();
    const recover = (...rest: string[]) => hubMachineCommand(['recover', '--hub', hubId, '--action', 'release-stale-checkout', ...rest], { stateDir: held.configDir, write: () => undefined });
    await expect(recover('--checkout', 'unknown')).rejects.toThrow('unknown-checkout');
    await expect(recover('--checkout', 'app', '--run', 'x')).rejects.toThrow('invalid-local-request');
});

import { existsSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { acquireMachineDaemon, machineStateDir } from './config';
import { MachineError } from './errors';
import { MachineLedger } from './ledger';
import { processPresence } from './process-identity';
import { protectedRead } from './secure-state';

export interface StaleDaemonLock { kind: 'daemon-lock'; state: 'absent' | 'released'; daemonId?: string }

function lockNonce(file: string): string | null {
    try { return protectedRead(file, 128); }
    catch (cause) { if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return null; throw cause; }
}
/**
 * Removes the per-Hub daemon lock of a crashed `serve`, only when the daemon that wrote it (bound by the lock nonce recorded
 * in the ledger) is proven gone by its PID plus start time and process group. A PID alone, the lock's age, an unknown nonce
 * or a live daemon never unlock it. Run fences are untouched.
 */
export function releaseStaleDaemonLock(configDir: string, hubId: string): StaleDaemonLock {
    const state = machineStateDir(configDir, hubId), file = path.join(state, 'daemon.lock'), ledgerFile = path.join(state, 'control.sqlite');
    if (lockNonce(file) === null) return { kind: 'daemon-lock', state: 'absent' };
    // Without a ledger no daemon recorded who it is.
    if (!existsSync(ledgerFile)) throw new MachineError('recovery-required');
    const ledger = new MachineLedger(ledgerFile);
    try {
        // The ledger's write lock spans the read and the unlink: of two concurrent releases, the second reads the lock the first
        // one's daemon has written since, never the nonce it saw before. A crashed holder's write lock ends with its process.
        return ledger.exclusive((): StaleDaemonLock => {
            const nonce = lockNonce(file);
            if (nonce === null) return { kind: 'daemon-lock', state: 'absent' };
            const daemon = ledger.daemonByLockNonce(nonce);
            if (!daemon) throw new MachineError('recovery-required');
            const presence = processPresence(daemon);
            if (presence === 'live') throw new MachineError('daemon-live');
            if (presence !== 'absent') throw new MachineError('recovery-required');
            unlinkSync(file);
            return { kind: 'daemon-lock', state: 'released', daemonId: daemon.daemonId };
        });
    } finally { ledger.close(); }
}
/**
 * The daemon lock for a starting `serve`. A lock left by a crashed daemon is released first, on the same proof the operator's
 * `release-stale-daemon` needs. `machine-busy` means a live holder; `daemon-lock-unproven`, that nothing proves the holder gone.
 */
export function acquireServeDaemon(configDir: string, hubId: string): ReturnType<typeof acquireMachineDaemon> {
    try { return acquireMachineDaemon(configDir, hubId); }
    catch (cause) { if (!(cause instanceof MachineError) || cause.code !== 'machine-busy') throw cause; }
    try { releaseStaleDaemonLock(configDir, hubId); }
    catch (cause) {
        if (cause instanceof MachineError && cause.code === 'daemon-live') throw new MachineError('machine-busy', { cause });
        if (cause instanceof MachineError && cause.code === 'recovery-required') throw new MachineError('daemon-lock-unproven', { cause });
        throw cause;
    }
    // Once: a start that took the lock in between is a live holder.
    return acquireMachineDaemon(configDir, hubId);
}

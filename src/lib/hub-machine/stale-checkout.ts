import { Database } from 'bun:sqlite';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { readCheckoutLease, releaseRecoveredCheckoutLease } from './checkout-lease';
import { machineStateDir } from './config';
import { MachineError } from './errors';
import { MachineLedger } from './ledger';
import { processPresence, type ProcessIdentity } from './process-identity';

export interface StaleCheckout { kind: 'checkout-lease'; checkoutId: string; state: 'absent' | 'released' | 'unproven'; daemonId?: string; sessionId?: string; lockFile?: string }

/** The daemon's identity in a ledger an earlier enrollment left (`setAsideLedger`). Read-only: an archive is evidence and is never migrated. */
function archivedDaemon(stateDir: string, daemonId: string): ProcessIdentity | null {
    for (const name of readdirSync(stateDir)) {
        if (!/^control\..+\.sqlite$/.test(name)) continue;
        let archive: Database | undefined;
        try {
            archive = new Database(path.join(stateDir, name), { readonly: true });
            const row = archive.query<ProcessIdentity, [string]>('SELECT pid,pgid,startedAt FROM machine_daemons WHERE daemonId=?').get(daemonId);
            if (row) return row;
        } catch { /* An archive that cannot be read proves nothing. */ }
        finally { archive?.close(); }
    }
    return null;
}

/**
 * Releases the lock a session of an EARLIER enrollment left in a mapped checkout. Pairing again starts a new ledger, so none of the
 * recovery actions can name that session any more and the checkout would refuse every new one. Only on proof: the lock names this Hub,
 * its daemon stands in a set-aside ledger, and that exact process is gone. A daemon of the current enrollment is refused: its session
 * is still the Hub's to resolve. An owner nothing proves gone keeps the lock: `unproven` names the file, and only a person may move it.
 */
export function releaseStaleCheckout(configDir: string, hubId: string, checkout: { checkoutId: string; cwd: string }): StaleCheckout {
    const { checkoutId, cwd } = checkout, lease = readCheckoutLease(cwd);
    if (lease === null) return { kind: 'checkout-lease', checkoutId, state: 'absent' };
    if (lease.hubId !== hubId) throw new MachineError('lease-owner-mismatch');
    const stateDir = machineStateDir(configDir, hubId), ledgerFile = path.join(stateDir, 'control.sqlite');
    if (existsSync(ledgerFile)) {
        const ledger = new MachineLedger(ledgerFile);
        try {
            const current = ledger.daemonRecord(lease.daemonId);
            if (current) throw new MachineError(processPresence(current) === 'live' ? 'daemon-live' : 'recovery-required');
        } finally { ledger.close(); }
    }
    const daemon = existsSync(stateDir) ? archivedDaemon(stateDir, lease.daemonId) : null;
    const presence = daemon ? processPresence(daemon) : 'uncertain';
    if (presence === 'live') throw new MachineError('daemon-live');
    if (presence !== 'absent') return { kind: 'checkout-lease', checkoutId, state: 'unproven', daemonId: lease.daemonId, sessionId: lease.runId, lockFile: lease.file };
    const state = releaseRecoveredCheckoutLease(cwd, lease);
    return { kind: 'checkout-lease', checkoutId, state, daemonId: lease.daemonId, sessionId: lease.runId };
}

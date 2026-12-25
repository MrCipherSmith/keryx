import type { FrameOf } from '../../remote-control/protocol';
import type { ReceiptErrorCode, RefusalCode } from '../../session/refusal';

/** What a `command-receipt` (a turn) and a `session-command-receipt` (everything else) say about the same refusal: their closed code lists differ. */
export type RunRefusalCode = Exclude<FrameOf<'command-receipt'>['payload']['errorCode'], 'none'>;
export interface RefusalCodes { run: RunRefusalCode; session: NonNullable<ReceiptErrorCode> }

/** Hub was not asked, or did not answer: the connection dropped, or the grant did not survive it. The session command list has no `machine-offline`. */
const NO_ANSWER: RefusalCodes = { run: 'machine-offline', session: 'session-busy' };
const DENIED: RefusalCodes = { run: 'scope-denied', session: 'scope-denied' };
const CHECKOUT_CHANGED: RefusalCodes = { run: 'checkout-dirty', session: 'workspace-conflict' };
/** A failure nobody classified. Nothing was started, and nothing says it goes away, so it is not one that clears by itself. */
const UNCLASSIFIED: RefusalCodes = { run: 'internal-error', session: 'recovery-required' };
const BEFORE_START: Readonly<Record<string, RefusalCodes>> = {
    'command-expired': { run: 'command-expired', session: 'command-expired' },
    'payload-conflict': { run: 'payload-conflict', session: 'payload-conflict' },
    'stale-reference': { run: 'stale-reference', session: 'stale-version' },
    'machine-busy': { run: 'machine-busy', session: 'session-busy' },
    // Another session, or a lock an earlier daemon left, holds the checkout. A queued turn may find it free later; a session cannot open now.
    'checkout-busy': { run: 'machine-busy', session: 'workspace-conflict' },
    'quota-exceeded': { run: 'quota-exceeded', session: 'session-busy' },
    'checkout-dirty': CHECKOUT_CHANGED, 'workspace-conflict': CHECKOUT_CHANGED,
    'local-policy': { run: 'forbidden', session: 'ad-hoc-forbidden' },
    'setup-required': { run: 'setup-required', session: 'recovery-required' },
    'recovery-required': { run: 'recovery-required', session: 'recovery-required' },
    'scope-denied': DENIED, 'machine-http-401': DENIED, 'machine-http-403': DENIED,
    'machine-offline': NO_ANSWER, 'machine-disconnected': NO_ANSWER, 'machine-stopping': NO_ANSWER, 'machine-request-failed': NO_ANSWER, 'machine-request-aborted': NO_ANSWER,
    'authorization-not-applied': NO_ANSWER, 'machine-http-408': NO_ANSWER, 'machine-http-409': NO_ANSWER, 'machine-http-429': NO_ANSWER,
};
/**
 * Review r8: what the bridge's own refusal of a command it never started says to Hub. Only a command before its start marker comes here, so
 * nothing was applied whatever the code; the code says whether the cause clears by itself (queue-retry.ts `admissionOutcome`).
 */
export function refusalBeforeStart(code: string, expired: boolean): RefusalCodes {
    // Hub denies the grant of a command whose time ran out the same way as one whose authority is gone.
    if (expired && code === 'machine-http-403') return BEFORE_START['command-expired']!;
    return BEFORE_START[code] ?? (/^machine-http-5\d\d$/.test(code) ? NO_ANSWER : UNCLASSIFIED);
}
/** The host's refusal of a turn in the turn receipt's own code list. A busy session is `machine-offline`: an earlier Hub sends a queued message again on that code, and not on `machine-busy`. */
export const RUN_CODE_OF_HOST: Readonly<Record<RefusalCode, RunRefusalCode>> = {
    'session-busy': 'machine-offline', 'stale-version': 'stale-reference', 'command-expired': 'command-expired', 'workspace-conflict': 'checkout-dirty', 'payload-conflict': 'payload-conflict',
    'invalid-arguments': 'payload-conflict', 'scope-denied': 'scope-denied', 'controller-conflict': 'forbidden', 'controller-expired': 'forbidden', 'ad-hoc-forbidden': 'forbidden',
    'session-closed': 'forbidden', 'stale-catalogue': 'forbidden', 'unknown-command': 'forbidden', 'confirmation-required': 'forbidden',
};

/** What an operator should know about a `Hub machine:` notice whose code alone names no cause or next step. */
const EXPLANATIONS: Readonly<Record<string, string>> = {
    'machine-busy': 'another running keryx process holds this machine for the Hub, so this one stays without the Hub connection',
    'daemon-lock-unproven': 'daemon.lock is held and nothing proves its owner is gone, so this process stays without the Hub connection; stop any other keryx serve and see "After a serve crash" in the recovery runbook',
    'local-control-busy': 'another running process answers on owner-control.sock; the Hub connection is not affected, but `keryx hub machine recover` does not reach this process',
    'unsafe-local-control': 'owner-control.sock is not a private socket of this user and was left alone; the Hub connection is not affected, but `keryx hub machine recover` does not reach this process',
    'checkout-busy': 'the checkout is held by another session, or by a lock an earlier keryx serve left; close that session, or release a leftover lock with `keryx hub machine recover --hub <hub-id> --action release-stale-checkout --checkout <id>`',
    'local-policy': 'the local policy does not allow this checkout with the provider and model saved on this machine, for example after the model was changed; stop keryx serve, run `keryx hub machine configure --candidate current` with your --ad-hoc and --max-runs values, and start it again',
    'quota-exceeded': 'the checkout has more files or bytes than a Hub session can take as a snapshot',
};
/** The code first, always: logs are searched by it. */
export function machineNoticeText(code: string, checkoutId?: string): string {
    const text = Object.hasOwn(EXPLANATIONS, code) ? `${code} (${EXPLANATIONS[code]})` : code;
    return checkoutId === undefined ? text : `${text} · checkout ${checkoutId}`;
}

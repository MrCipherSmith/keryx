/** What an operator should know about a `Hub machine:` notice whose code alone names no cause or next step. */
const EXPLANATIONS: Readonly<Record<string, string>> = {
    'machine-busy': 'another running keryx process holds this machine for the Hub, so this one stays without the Hub connection',
    'daemon-lock-unproven': 'daemon.lock is held and nothing proves its owner is gone, so this process stays without the Hub connection; stop any other keryx serve and see "After a serve crash" in the recovery runbook',
    'local-control-busy': 'another running process answers on owner-control.sock; the Hub connection is not affected, but `keryx hub machine recover` does not reach this process',
    'unsafe-local-control': 'owner-control.sock is not a private socket of this user and was left alone; the Hub connection is not affected, but `keryx hub machine recover` does not reach this process',
};
/** The code first, always: logs are searched by it. */
export function machineNoticeText(code: string): string {
    return Object.hasOwn(EXPLANATIONS, code) ? `${code} (${EXPLANATIONS[code]})` : code;
}

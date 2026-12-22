import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {existsSync,unlinkSync} from 'node:fs';
import {processPresence} from '../lib/hub-machine/process-identity';
import {parseLocalOwnerRequest,requestLocalOwnerControl} from '../lib/hub-machine/local-control';
import { keryxConfigDir } from '../lib/config-dir';
import { nestedAgentCardRefusal } from './operator-confirm-tools';
import { allowCheckout, hubIdentity, machineStateDir, loadEnrollment, removeEnrollment, pairEnrollment } from '../lib/hub-machine/config';
import {canonicalDigest,type Control} from '../remote-control/protocol';
import {encodeLocalModelCandidate} from '../lib/hub-machine/model-candidates';
import {loadShellConfig} from '../lib/shell-config';
import {readMachinePolicy,writeMachinePolicy} from '../lib/hub-machine/policy';
import { MachineLedger, setAsideLedger, targetRun } from '../lib/hub-machine/ledger';
import { MachineError } from '../lib/hub-machine/errors';
import { ensurePrivateDirectory, protectedRead } from '../lib/hub-machine/secure-state';
import { enrollMachine } from '../lib/hub-machine/client';
import { currentNativeCoverageSubject, validateNativeCoverageDescriptor } from '../session/commands/coverage';
import { NATIVE_COVERAGE_DESCRIPTOR } from '../session/native-coverage.generated';
/**
 * Explicit operator action after a serve crash: the per-Hub daemon lock is removed only when the daemon that wrote it
 * (bound by the lock nonce recorded in the ledger) is proven gone by its PID plus start time and process group.
 * A PID alone, the lock's age, an unknown nonce or a live daemon never unlock it. Run fences are untouched.
 */
function releaseStaleDaemonLock(stateDir:string,hubId:string):{kind:'daemon-lock';state:'absent'|'released';daemonId?:string}{
    const file=path.join(machineStateDir(stateDir,hubId),'daemon.lock');
    if(!existsSync(file))return{kind:'daemon-lock',state:'absent'};
    const nonce=protectedRead(file,128);
    const ledger=new MachineLedger(path.join(machineStateDir(stateDir,hubId),'control.sqlite'));
    try{
        const daemon=ledger.daemonByLockNonce(nonce);if(!daemon)throw new MachineError('recovery-required');
        const presence=processPresence(daemon);if(presence==='live')throw new MachineError('daemon-live');if(presence!=='absent')throw new MachineError('recovery-required');
        // Compare-and-delete: only the very lock the absent daemon wrote. A new daemon can create one only after this unlink.
        if(protectedRead(file,128)!==nonce)throw new MachineError('lease-owner-mismatch');
        unlinkSync(file);return{kind:'daemon-lock',state:'released',daemonId:daemon.daemonId};
    }finally{ledger.close();}
}
interface CommandOptions {
    stateDir?: string;
    env?: Record<string, string | undefined>;
    write?: (message: string) => void;
    /** Test seam only: replaces the build-time embedded descriptor; `null` models an absent one. */
    nativeCoverageDescriptor?: unknown;
}
/** Every `keryx hub machine` subcommand and the flags it accepts; the usage error and the help are checked against it. */
const allowed: Record<string, string[]> = { pair: ['--url', '--code-env'], allow: ['--project', '--checkout', '--path', '--profile','--hub'], configure:['--hub','--candidate','--ad-hoc','--max-runs','--models'], readiness: [], recover: ['--hub','--action','--session','--native-session','--controller-lease','--controller-version','--session-version','--history-version','--workspace-baseline','--request-id','--run','--reconciliation','--command'], unpair: ['--hub'] };
export const MACHINE_SUBCOMMANDS: readonly string[] = Object.keys(allowed);
/** Subcommands that enroll this machine, widen what the Hub may run here, or drop the enrollment: the operator's own decision. */
const OPERATOR_SUBCOMMANDS: ReadonlySet<string> = new Set(['pair', 'allow', 'configure', 'unpair']);
export async function hubMachineCommand(args: string[], options: CommandOptions = {}): Promise<void> {
    const stateDir = keryxConfigDir(options.stateDir);
    const env = options.env ?? process.env;
    const write = options.write ?? console.log;
    const [command, ...rest] = args;
    if (!command || !allowed[command])
        throw new MachineError(`Use hub machine ${MACHINE_SUBCOMMANDS.join(' | ')}`);
    // A keryx started from an agent's shell_exec (KERYX_TOOL_CALL=1) never grants lasting remote execution on its own say.
    // Defence in depth only: the agent controls its child's environment (`env -u KERYX_TOOL_CALL keryx hub machine pair`
    // removes the marker), so the gate that holds is the approval floor in command-risk.ts (touchesOperatorDecision),
    // which asks in every permission mode. A terminal check would not hold either: a pseudo-terminal driver
    // (`script -q /dev/null keryx …`) hands the agent one.
    if (OPERATOR_SUBCOMMANDS.has(command)) {
        const nested = nestedAgentCardRefusal(env);
        if (nested)
            throw new MachineError(`hub machine ${command} ${nested}`);
    }
    const flags = new Map<string, string>();
    for (let i = 0; i < rest.length; i++) {
        const key = rest[i]!;
        const value = rest[++i];
        if (!allowed[command]!.includes(key) || flags.has(key) || !value || value.startsWith('--'))
            throw new MachineError('Invalid hub machine arguments');
        flags.set(key, value);
    }
    const required = (key: string) => { const value = flags.get(key); if (!value)
        throw new MachineError(`Required ${key}`); return value; };
    if (command === 'readiness') {
        // Shipped readiness reads only the embedded build-time descriptor, checked against the shipped registry and command contract.
        const check = validateNativeCoverageDescriptor('nativeCoverageDescriptor' in options ? options.nativeCoverageDescriptor : NATIVE_COVERAGE_DESCRIPTOR, currentNativeCoverageSubject());
        if (!check.ok)
            throw new MachineError(`native-coverage-${check.code}`);
        const { descriptor } = check;
        write(JSON.stringify({ descriptorValid: true, releaseReady: check.releaseReady, descriptorDigest: descriptor.descriptorDigest, counts: descriptor.counts, requiredGaps: descriptor.requiredGaps.map(gap => gap.variantId) }));
        if (!check.releaseReady)
            throw new MachineError('native-coverage-not-ready');
        return;
    }
    if (command === 'pair') {
        const hubId=hubIdentity(required('--url'));
        if (loadEnrollment(stateDir,hubId))
            throw new MachineError('already-paired');
        const codeEnv = required('--code-env');
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(codeEnv))
            throw new MachineError('Invalid code environment reference');
        const code = env[codeEnv];
        if (!code)
            throw new MachineError('Pairing environment variable is missing');
        await pairEnrollment(stateDir,required('--url'),async()=>{
            ensurePrivateDirectory(machineStateDir(stateDir,hubId));
            const file=path.join(machineStateDir(stateDir,hubId),'control.sqlite');
            const archived=setAsideLedger(file);
            if(archived)write(`The ledger of the previous enrollment was kept as ${path.join(machineStateDir(stateDir,hubId),archived)}.`);
            const ledger=new MachineLedger(file);
            try{return await enrollMachine(required('--url'),{code,agentVersion:'keryx-native-v1',ledgerId:ledger.ledgerId});}finally{ledger.close();}
        });
        write('Machine paired. Add an explicit local checkout allowance before execution.');
        return;
    }
    if (command === 'allow') {
        allowCheckout(stateDir, { projectId: required('--project'), checkoutId: required('--checkout'), cwd: required('--path'), profileId: required('--profile') }, flags.get('--hub'));
        write('Local checkout allowance saved.');
        return;
    }
    if(command==='configure'){
        const e=loadEnrollment(stateDir,flags.get('--hub'));if(!e)throw new MachineError('not-paired');
        if(required('--candidate')!=='current'||!['allow','deny'].includes(required('--ad-hoc'))||!['1','2'].includes(required('--max-runs')))throw new MachineError('invalid-policy');
        const saved=loadShellConfig(stateDir);if(!saved.provider||saved.provider==='fake'||!saved.model)throw new MachineError('provider-setup');
        const provider = saved.provider;
        const models = [...new Set(flags.get('--models')?.split(',') ?? [])].filter(model => model !== saved.model);
        if (models.length > 15) throw new MachineError('invalid-policy');
        const candidateIds = [canonicalDigest([provider, saved.model])];
        for (const model of models) {
            const id = encodeLocalModelCandidate(provider, model);
            if (!id) throw new MachineError('invalid-policy');
            candidateIds.push(id);
        }
        const adHoc = required('--ad-hoc') === 'allow';
        const prior = readMachinePolicy(stateDir, e.hubId);
        const policy: Control['LocalMachinePolicy'] = {
            version: 2, hubId: e.hubId, enabled: true, maxConcurrentRuns: Number(required('--max-runs')),
            allowAdHocSessions: adHoc, allowedCandidateIds: candidateIds,
            checkouts: e.mappings.map(m => ({ projectId: m.projectId, checkoutId: m.checkoutId,
                localBindingId: canonicalDigest([e.hubId, m.checkoutId]), path: m.cwd, profileIds: [m.profileId] })),
            profiles: [...new Set(e.mappings.map(m => m.profileId))].map(profileId => ({ profileId, allowAdHocTurns: adHoc,
                consentVersion: (prior?.profiles.find(p => p.profileId === profileId)?.consentVersion ?? 0) + 1,
                allowedCandidateIds: candidateIds })),
        };
        writeMachinePolicy(stateDir, policy);
        write('Local policy saved for the approved models. Readiness still requires supported native commands, credentials and containment.');
        return;
    }
    // Neither command may infer process absence or delete unresolved launch identities.
    const enrollment=loadEnrollment(stateDir,flags.get('--hub'));
    if(!enrollment)throw new MachineError('not-paired');
    if(command==='recover'){
        const action=flags.get('--action')??'inspect';if(!['inspect','release-expired-idle','confirm-run-absence','release-resolved-run','settle-crashed-command','release-stale-daemon'].includes(action))throw new MachineError('invalid-local-request');
        const integer=(key:string)=>{const raw=required(key);if(!/^[1-9][0-9]*$/.test(raw)||!Number.isSafeInteger(Number(raw)))throw new MachineError('invalid-local-request');return Number(raw);};
        const only=(keys:string[])=>{if([...flags.keys()].some(key=>!keys.includes(key)))throw new MachineError('invalid-local-request');};
        if(action==='inspect')only(['--hub','--action','--session','--request-id']);
        if(action==='confirm-run-absence')only(['--hub','--action','--run','--request-id']);
        if(action==='release-resolved-run')only(['--hub','--action','--run','--reconciliation','--request-id']);
        if(action==='settle-crashed-command')only(['--hub','--action','--command','--request-id']);
        if(action==='release-stale-daemon'){only(['--hub','--action']);write(JSON.stringify(releaseStaleDaemonLock(stateDir,enrollment.hubId)));return;}
        const target=()=>action==='confirm-run-absence'?{runId:required('--run')}:action==='release-resolved-run'?{runId:required('--run'),reconciliationId:required('--reconciliation')}:action==='settle-crashed-command'?{commandId:required('--command')}
            :{sessionId:required('--session'),nativeSessionId:required('--native-session'),controllerLeaseId:required('--controller-lease'),controllerVersion:integer('--controller-version'),expectedSessionVersion:integer('--session-version'),expectedHistoryVersion:integer('--history-version'),expectedWorkspaceBaseline:required('--workspace-baseline')};
        const request=parseLocalOwnerRequest({v:1,hubId:enrollment.hubId,requestId:flags.get('--request-id')??(action==='inspect'?randomUUID():required('--request-id')),operation:action,
            ...(action==='inspect'?(flags.has('--session')?{sessionId:required('--session')}:{}) : {target:target()})});
        if(!request.ok)throw new MachineError(request.error.code);const result=await requestLocalOwnerControl(stateDir,request.value);
        if(result.ok){write(JSON.stringify(result.value));return;}
        if(action!=='inspect'||!['local-control-unavailable','ENOENT'].includes(result.error.code))throw new MachineError(result.error.code);
        // Offline inspection is evidence only, never a stop/unlock/launch operation.
    }
    const ledger = new MachineLedger(path.join(machineStateDir(stateDir,enrollment.hubId),'control.sqlite'));
    try {
        const unresolved = ledger.unresolved();
        if (command === 'recover') {
            write(JSON.stringify({ ledgerId: ledger.ledgerId, unresolved:unresolved.map(row=>({commandId:row.id,runId:row.run??targetRun(row.envelope),checkoutId:row.checkout,phase:row.phase})),localRecovery:ledger.localRecoveryClaims(), next: 'Verify native ownership locally; no lease or command tombstone was changed.' }));
            return;
        }
        if (unresolved.length)
            throw new MachineError('recovery-required');
        removeEnrollment(stateDir,enrollment.hubId,()=>{if(ledger.unresolved().length)throw new MachineError('recovery-required');});
        write('Local enrollment removed. Durable ledger preserved; revoke the machine separately in Hub.');
    }
    finally {
        ledger.close();
    }
}

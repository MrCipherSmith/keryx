import { withoutGitDiscoveryOverrides } from '../git-env';
import { MachineError } from './errors';
import { isMetaprojectManagedPath } from '../metaproject-gitignore';
import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, readlinkSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
function git(cwd: string, args: string[]): Buffer { const r = Bun.spawnSync(['git', '--no-optional-locks', '-C', cwd, ...args],{env:withoutGitDiscoveryOverrides(process.env)}); if (r.exitCode !== 0)
    throw new MachineError('invalid-checkout'); return Buffer.from(r.stdout); }
export function currentCheckoutHead(cwd: string): string { return git(cwd, ['rev-parse', 'HEAD']).toString().trim(); }
export function acquireCheckoutLease(cwd: string, owner: {
    hubId: string;
    runId: string;
    daemonId: string;
}) {
    const canonical = realpathSync(cwd);
    const admin = realpathSync(git(canonical, ['rev-parse', '--absolute-git-dir']).toString().trim());
    const file = path.join(admin, 'keryx-machine-lease.json');
    let nonce = randomUUID();let released=false;
    let bytes = JSON.stringify({ ...owner, nonce, cwd: canonical });
    let fd: number;
    try {
        fd = openSync(file, 'wx', 0o600);
    }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST')
            throw new MachineError('checkout-busy', { cause: error });
        throw error;
    }
    try {
        writeFileSync(fd, bytes);
        fsyncSync(fd);
    }
    finally {
        closeSync(fd);
    }
    const assertOwnership=()=>{let descriptor:number|undefined;try{descriptor=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);const stat=fstatSync(descriptor);if(!stat.isFile()||stat.size!==Buffer.byteLength(bytes)||readFileSync(descriptor,'utf8')!==bytes)throw new MachineError('lease-owner-mismatch');}catch(cause){throw new MachineError('lease-owner-mismatch',{cause});}finally{if(descriptor!==undefined)closeSync(descriptor);}};
    return {get nonce(){return nonce;},get released(){return released;},assertOwnership,reacquire(){
     if(!released)throw new MachineError('lease-owner-mismatch');const next=randomUUID(),nextBytes=JSON.stringify({...owner,nonce:next,cwd:canonical});let descriptor:number;
     try{descriptor=openSync(file,'wx',0o600);}catch(cause){if((cause as NodeJS.ErrnoException).code==='EEXIST')throw new MachineError('checkout-busy',{cause});throw cause;}
     try{writeFileSync(descriptor,nextBytes);fsyncSync(descriptor);}finally{closeSync(descriptor);}nonce=next;bytes=nextBytes;released=false;
    },release(proof:string){if(proof!==nonce||released)throw new MachineError('lease-owner-mismatch');assertOwnership();unlinkSync(file);released=true;}};
}
/**
 * Removes a checkout lease a crashed daemon left behind, only for its exact recorded owner (hub, session, daemon, canonical
 * path). The caller has already proven that daemon's absence and seen the human Hub resolution. Never a force-unlock:
 * any other or unreadable owner is refused, and an absent lease is the idempotent replay.
 */
export function releaseRecoveredCheckoutLease(cwd:string,owner:{hubId:string;runId:string;daemonId:string}):'released'|'absent'{
    const canonical=realpathSync(cwd),admin=realpathSync(git(canonical,['rev-parse','--absolute-git-dir']).toString().trim()),file=path.join(admin,'keryx-machine-lease.json');
    let descriptor:number;
    try{descriptor=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);}catch(cause){if((cause as NodeJS.ErrnoException).code==='ENOENT')return 'absent';throw new MachineError('lease-owner-mismatch',{cause});}
    try{const stat=fstatSync(descriptor);if(!stat.isFile()||stat.size>4096)throw new MachineError('lease-owner-mismatch');const value:unknown=JSON.parse(readFileSync(descriptor,'utf8'));
        if(value===null||typeof value!=='object'||Object.keys(value).sort().join(',')!=='cwd,daemonId,hubId,nonce,runId')throw new MachineError('lease-owner-mismatch');
        const lease=value as Record<string,unknown>;if(lease.hubId!==owner.hubId||lease.runId!==owner.runId||lease.daemonId!==owner.daemonId||lease.cwd!==canonical||typeof lease.nonce!=='string')throw new MachineError('lease-owner-mismatch');}
    catch(cause){throw cause instanceof MachineError?cause:new MachineError('lease-owner-mismatch',{cause});}
    finally{closeSync(descriptor);}
    unlinkSync(file);return 'released';
}
/** Who the checkout's lease file names, or null when there is none. Evidence only: an unreadable file is refused, never repaired. */
export function readCheckoutLease(cwd:string):{file:string;hubId:string;runId:string;daemonId:string}|null{
    const canonical=realpathSync(cwd),admin=realpathSync(git(canonical,['rev-parse','--absolute-git-dir']).toString().trim()),file=path.join(admin,'keryx-machine-lease.json');
    let descriptor:number;
    try{descriptor=openSync(file,constants.O_RDONLY|constants.O_NOFOLLOW);}catch(cause){if((cause as NodeJS.ErrnoException).code==='ENOENT')return null;throw new MachineError('lease-owner-mismatch',{cause});}
    try{const stat=fstatSync(descriptor);if(!stat.isFile()||stat.size>4096)throw new MachineError('lease-owner-mismatch');
        const value=JSON.parse(readFileSync(descriptor,'utf8')) as Record<string,unknown>|null;
        if(value===null||typeof value!=='object'||typeof value.hubId!=='string'||typeof value.runId!=='string'||typeof value.daemonId!=='string')throw new MachineError('lease-owner-mismatch');
        return{file,hubId:value.hubId,runId:value.runId,daemonId:value.daemonId};}
    catch(cause){throw cause instanceof MachineError?cause:new MachineError('lease-owner-mismatch',{cause});}
    finally{closeSync(descriptor);}
}
export interface WorkspaceBaseline {
    head: string;
    digest: string;
    indexDigest:string;
    files:Record<string,{mode:number;hash:string;symlink?:string}>;
    /** What a fresh capture measured against the snapshot quota; not part of the digest. */
    usage?:{bytes:number;entries:number};
    /** Whether captured bytes, modes and staged changes match the commit for full-file result publication. */
    matchesCommit?: boolean;
}
/** The bounded provenance snapshot: beyond either limit a capture refuses with quota-exceeded. */
export const SNAPSHOT_QUOTA={bytes:20*1024*1024,entries:10000} as const;
const GIT_OPERATION_MARKERS = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge', 'index.lock'];
const operationMarked = (admin: string): boolean => GIT_OPERATION_MARKERS.some(p => existsSync(path.join(admin, p)));
const gitOperationActive = (cwd: string): boolean => operationMarked(git(cwd, ['rev-parse', '--absolute-git-dir']).toString().trim());
// Keryx's own runtime data (the paths `keryx init` ignores) is never a foreign change, ignore block present or not; tracked files always stay observed.
const untrackedNames = (cwd: string): string[] => git(cwd, ['ls-files', '-z', '--others', '--exclude-standard']).toString().split('\0').filter(name => name.length > 0 && !isMetaprojectManagedPath(name));
const trackedChanges = (cwd: string): boolean => git(cwd, ['status', '--porcelain=v1', '-z', '--untracked-files=no']).length > 0;
/**
 * The inventory-visible state of a checkout, measured without reading file content: HEAD, an active Git operation, and whether
 * it is clean exactly as {@link captureBaseline} judges it. Cheap enough to re-measure while connected.
 */
export function observeCheckout(cwd: string): { head: string; clean: boolean; operation: boolean } {
    // One rev-parse answers both; HEAD is the last line, so the git directory path cannot be mistaken for it.
    const parsed = git(cwd, ['rev-parse', '--absolute-git-dir', 'HEAD']).toString().trim(), split = parsed.lastIndexOf('\n');
    const head = parsed.slice(split + 1), operation = operationMarked(parsed.slice(0, split).trim());
    return { head, clean: !trackedChanges(cwd) && untrackedNames(cwd).length === 0, operation };
}
type CommittedObject = {mode: string; id: string};
function committedObjects(cwd: string, head: string): Map<string, CommittedObject> {
    const objects = new Map<string, CommittedObject>();
    for (const entry of git(cwd, ['ls-tree', '-r', '-z', '--full-tree', head]).toString().split('\0').filter(Boolean)) {
        const tab = entry.indexOf('\t');
        const [mode, type, id] = entry.slice(0, tab).split(' ');
        if (tab < 0 || !mode || type !== 'blob' || !id)
            continue;
        objects.set(entry.slice(tab + 1), {mode, id});
    }
    return objects;
}
function matchesBlob(object: CommittedObject | undefined, mode: string, bytes: Buffer): boolean {
    if (object?.mode !== mode)
        return false;
    const hash = createHash(object.id.length === 40 ? 'sha1' : 'sha256');
    return hash.update(`blob ${bytes.length}\0`).update(bytes).digest('hex') === object.id;
}
const snapshotNames = (cwd: string, untracked: string[]): string[] => [...new Set([...git(cwd, ['ls-files', '-z', '--cached']).toString().split('\0').filter(Boolean), ...untracked])].sort();
const overQuota = (bytes: number, entries: number): boolean => bytes > SNAPSHOT_QUOTA.bytes || entries >= SNAPSHOT_QUOTA.entries;
/**
 * Refuses with quota-exceeded where {@link captureBaseline} would, from file sizes alone. For an edited checkout, whose
 * capture with `requireClean` stops at checkout-dirty before it measures anything.
 */
export function assertSnapshotFits(cwd: string): void {
    let total = 0, entries = 0;
    for (const name of snapshotNames(cwd, untrackedNames(cwd))) {
        const file = path.join(cwd, name);
        const stat = existsSync(file) ? lstatSync(file) : undefined;
        if (stat?.isFile()) {
            total += stat.size;
            if (overQuota(total, entries))
                throw new MachineError('quota-exceeded');
        }
        entries++;
    }
}
export function captureBaseline(cwd: string, options: {
    requireClean: boolean;
    verifyCommitContents?: boolean;
}): WorkspaceBaseline {
    const head = currentCheckoutHead(cwd);
    if (gitOperationActive(cwd))
        throw new MachineError('git-operation-active');
    const untracked = untrackedNames(cwd);
    if (options.requireClean && (trackedChanges(cwd) || untracked.length))
        throw new MachineError('checkout-dirty');
    const names = snapshotNames(cwd, untracked);
    // Git status can hide working bytes via index flags and clean/smudge filters. Full-file upload needs the raw bytes.
    const committed = options.verifyCommitContents && untracked.length === 0 ? committedObjects(cwd, head) : undefined;
    let matchesCommit = committed !== undefined;
    const entries: unknown[] = [];
    const files:WorkspaceBaseline['files']={};
    let total = 0;
    for (const name of names) {
        if (name.split('/').includes('..') || path.isAbsolute(name))
            throw new MachineError('unsafe-workspace-path');
        const file = path.join(cwd, name);
        if (!existsSync(file)) {
            entries.push([name, 'deleted']);
            matchesCommit = false;
            continue;
        }
        const resolved = realpathSync(file);
        if (!resolved.startsWith(realpathSync(cwd) + path.sep))
            throw new MachineError('unsafe-workspace-path');
        const stat = lstatSync(file);
        if (stat.isSymbolicLink()) {
            const link = readlinkSync(file, {encoding:'buffer'});
            const target = link.toString();
            entries.push([name, 'symlink', target]);files[name]={mode:stat.mode&0o777,hash:'symlink',symlink:target};
            if (matchesCommit)
                matchesCommit = matchesBlob(committed!.get(name), '120000', link);
            continue;
        }
        if (!stat.isFile())
            throw new MachineError('unsupported-workspace-file');
        total += stat.size;
        if (overQuota(total, entries.length))
            throw new MachineError('quota-exceeded');
        const bytes = readFileSync(file);
        const hash=createHash('sha256').update(bytes).digest('hex');files[name]={mode:stat.mode&0o777,hash};entries.push([name,stat.mode&0o777,hash]);
        if (matchesCommit)
            matchesCommit = matchesBlob(committed!.get(name), stat.mode & 0o111 ? '100755' : '100644', bytes);
    }
    const index=git(cwd,['diff','--cached','--binary']);return {head,files,usage:{bytes:total,entries:entries.length},indexDigest:createHash('sha256').update(index).digest('hex'),digest:createHash('sha256').update(JSON.stringify([head,index.toString(),entries])).digest('hex'),
        ...(options.verifyCommitContents ? {matchesCommit: matchesCommit && committed?.size === entries.length && index.length === 0} : {})};
}
export function verifyBaseline(cwd: string, baseline: WorkspaceBaseline): boolean { const actual = captureBaseline(cwd, { requireClean: false }); return actual.head === baseline.head && actual.digest === baseline.digest; }

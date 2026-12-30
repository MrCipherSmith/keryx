import { withoutGitDiscoveryOverrides } from '../git-env';
import { MachineError } from './errors';
import { isMetaprojectManagedPath } from '../metaproject-gitignore';
import { createHash, randomUUID } from 'node:crypto';
import { constants, closeSync, fstatSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, readSync, readlinkSync, realpathSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs';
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
export const SNAPSHOT_QUOTA={bytes:2*1024*1024*1024,entries:50_000} as const;
export type SnapshotQuota = { readonly bytes: number; readonly entries: number };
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
const snapshotNames = (cwd: string, untracked: string[]): string[] => [...new Set([...git(cwd, ['ls-files', '-z', '--cached']).toString().split('\0').filter(Boolean), ...untracked])].sort();
type SnapshotPath = { name: string; file: string; stat?: BigIntStats };
/**
 * Every path of the snapshot in order, checked to stay inside the checkout and measured from file sizes alone; `stat` is absent
 * for a deleted file. The one place that decides what a snapshot may hold, so an inventory and a capture refuse alike.
 */
function* snapshotPaths(cwd: string, names: string[], quota: SnapshotQuota): Generator<SnapshotPath, void> {
    if (names.length > quota.entries)
        throw new MachineError('quota-exceeded');
    const root = realpathSync(cwd), inside = (target: string): boolean => target === root || target.startsWith(root + path.sep);
    // Resolved once per walk: thousands of files share a few folders.
    const folders = new Map<string, boolean>();
    let bytes = 0;
    for (const name of names) {
        if (name.split('/').includes('..') || path.isAbsolute(name))
            throw new MachineError('unsafe-workspace-path');
        const file = path.join(root, name), folder = path.dirname(file);
        let present = folders.get(folder);
        if (present === undefined) {
            present = existsSync(folder);
            if (present && !inside(realpathSync(folder)))
                throw new MachineError('unsafe-workspace-path');
            folders.set(folder, present);
        }
        const stat = present ? lstatSync(file, { bigint: true, throwIfNoEntry: false }) : undefined;
        if (stat === undefined || (stat.isSymbolicLink() && !existsSync(file))) {
            yield { name, file };
            continue;
        }
        if (stat.isSymbolicLink()) {
            if (!inside(realpathSync(file)))
                throw new MachineError('unsafe-workspace-path');
        }
        else if (!stat.isFile())
            throw new MachineError('unsupported-workspace-file');
        else {
            bytes += Number(stat.size);
            if (bytes > quota.bytes)
                throw new MachineError('quota-exceeded');
        }
        yield { name, file, stat };
    }
}
/** Refuses where {@link captureBaseline} of the same files would, without reading any content. */
export function assertSnapshotFits(cwd: string, quota: SnapshotQuota = SNAPSHOT_QUOTA): void {
    for (const _ of snapshotPaths(cwd, snapshotNames(cwd, untrackedNames(cwd)), quota)) { /* measured by the walk */ }
}
type FileHash = { fingerprint: string; hash: string; blob?: string };
/**
 * Content hashes of the last capture per checkout. A session captures several times around every tool call, and reading a large
 * checkout again each time would stop the daemon for seconds. As Git's index does, a file counts as unchanged while its identity,
 * size, mode, mtime and ctime are; ctime cannot be set back by a program that edits a file.
 */
const capturedHashes = new Map<string, Map<string, FileHash>>();
/** A file changed this recently may change again within the same timestamp, so its hash is not reused. */
const SETTLED_MS = 2000;
const fingerprintOf = (stat: BigIntStats): string => [stat.dev, stat.ino, stat.mode, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
/** Hashes the raw bytes in pieces, never holding a whole file; `reusable` only when the file was settled and did not change meanwhile. */
function hashFile(file: string, buffer: Buffer, blobAlgorithm: 'sha1' | 'sha256' | undefined): { value: FileHash; reusable: boolean } {
    const started = Date.now(), fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
        const stat = fstatSync(fd, { bigint: true }), fingerprint = fingerprintOf(stat);
        const hash = createHash('sha256'), blob = blobAlgorithm && createHash(blobAlgorithm).update(`blob ${stat.size}\0`);
        for (let read = readSync(fd, buffer); read > 0; read = readSync(fd, buffer)) {
            const chunk = buffer.subarray(0, read);
            hash.update(chunk);
            blob?.update(chunk);
        }
        const reusable = fingerprintOf(fstatSync(fd, { bigint: true })) === fingerprint && Number(stat.ctimeMs) < started - SETTLED_MS;
        return { value: { fingerprint, hash: hash.digest('hex'), ...(blob ? { blob: blob.digest('hex') } : {}) }, reusable };
    }
    finally {
        closeSync(fd);
    }
}
const blobAlgorithmOf = (object: CommittedObject): 'sha1' | 'sha256' => object.id.length === 40 ? 'sha1' : 'sha256';
export function captureBaseline(cwd: string, options: {
    requireClean: boolean;
    verifyCommitContents?: boolean;
    quota?: SnapshotQuota;
}): WorkspaceBaseline {
    const head = currentCheckoutHead(cwd);
    if (gitOperationActive(cwd))
        throw new MachineError('git-operation-active');
    const untracked = untrackedNames(cwd);
    if (options.requireClean && (trackedChanges(cwd) || untracked.length))
        throw new MachineError('checkout-dirty');
    const paths = [...snapshotPaths(cwd, snapshotNames(cwd, untracked), options.quota ?? SNAPSHOT_QUOTA)];
    // Git status can hide working bytes via index flags and clean/smudge filters. Full-file upload needs the raw bytes.
    const committed = options.verifyCommitContents && untracked.length === 0 ? committedObjects(cwd, head) : undefined;
    let matchesCommit = committed !== undefined;
    const entries: unknown[] = [];
    const files:WorkspaceBaseline['files']={};
    const root = realpathSync(cwd), known = capturedHashes.get(root), captured = new Map<string, FileHash>();
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let total = 0;
    for (const { name, file, stat } of paths) {
        if (!stat) {
            entries.push([name, 'deleted']);
            matchesCommit = false;
            continue;
        }
        const mode = Number(stat.mode) & 0o777, object = committed?.get(name);
        if (stat.isSymbolicLink()) {
            const link = readlinkSync(file, {encoding:'buffer'});
            const target = link.toString();
            entries.push([name, 'symlink', target]);files[name]={mode,hash:'symlink',symlink:target};
            matchesCommit &&= object?.mode === '120000' && createHash(blobAlgorithmOf(object)).update(`blob ${link.length}\0`).update(link).digest('hex') === object.id;
            continue;
        }
        total += Number(stat.size);
        const algorithm = object && blobAlgorithmOf(object), old = known?.get(name);
        let value: FileHash;
        if (old?.fingerprint === fingerprintOf(stat) && (algorithm === undefined || old.blob !== undefined)) {
            value = old;
            captured.set(name, old);
        }
        else {
            const read = hashFile(file, buffer, algorithm);
            value = read.value;
            if (read.reusable)
                captured.set(name, value);
        }
        files[name]={mode,hash:value.hash};entries.push([name,mode,value.hash]);
        matchesCommit &&= object?.mode === (mode & 0o111 ? '100755' : '100644') && value.blob === object.id;
    }
    capturedHashes.set(root, captured);
    const index=git(cwd,['diff','--cached','--binary']);return {head,files,usage:{bytes:total,entries:entries.length},indexDigest:createHash('sha256').update(index).digest('hex'),digest:createHash('sha256').update(JSON.stringify([head,index.toString(),entries])).digest('hex'),
        ...(options.verifyCommitContents ? {matchesCommit: matchesCommit && committed?.size === entries.length && index.length === 0} : {})};
}
export function verifyBaseline(cwd: string, baseline: WorkspaceBaseline): boolean { const actual = captureBaseline(cwd, { requireClean: false }); return actual.head === baseline.head && actual.digest === baseline.digest; }

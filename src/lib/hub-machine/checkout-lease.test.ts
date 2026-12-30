import { afterEach, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { acquireCheckoutLease, assertSnapshotFits, captureBaseline, observeCheckout, verifyBaseline } from './checkout-lease';
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0))
    rmSync(d, { recursive: true, force: true }); });
function repo() { const d = mkdtempSync(path.join(tmpdir(), 'machine-checkout-')); dirs.push(d); for (const args of [['init', '-q'], ['config', 'user.email', 'fixture@example.invalid'], ['config', 'user.name', 'Fixture']])
    expect(Bun.spawnSync(['git', '-C', d, ...args]).exitCode).toBe(0); writeFileSync(path.join(d, 'a.txt'), 'baseline'); Bun.spawnSync(['git', '-C', d, 'add', '.']); const commit = Bun.spawnSync(['git', '-C', d, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'fixture']); expect(commit.stderr.toString()).toBe(''); expect(commit.exitCode).toBe(0); return d; }
test('Git admin nonce lease excludes a different Hub and cannot be released by a foreign owner', () => {
    const cwd = repo();
    const a = acquireCheckoutLease(cwd, { hubId: 'hub-a', runId: 'run-a', daemonId: 'daemon-a' });
    expect(() => acquireCheckoutLease(cwd, { hubId: 'hub-b', runId: 'run-b', daemonId: 'daemon-b' })).toThrow('checkout-busy');
    expect(() => a.release('foreign')).toThrow('owner');
    a.release(a.nonce);
    const b = acquireCheckoutLease(cwd, { hubId: 'hub-b', runId: 'run-b', daemonId: 'daemon-b' });
    b.release(b.nonce);
});
test('initial dirty admission refuses; owned dirty baseline permits continuation but detects external edits', () => {
    const cwd = repo();
    const initial = captureBaseline(cwd, { requireClean: true });
    writeFileSync(path.join(cwd, 'a.txt'), 'owned change');
    expect(() => captureBaseline(cwd, { requireClean: true })).toThrow('checkout-dirty');
    expect(verifyBaseline(cwd, initial)).toBe(false);
    const owned = captureBaseline(cwd, { requireClean: false });
    expect(verifyBaseline(cwd, owned)).toBe(true);
    writeFileSync(path.join(cwd, 'other.txt'), 'external');
    expect(verifyBaseline(cwd, owned)).toBe(false);
});
test('full-file publication verifies captured bytes even when Git status hides a tracked edit', () => {
    const cwd = repo();
    const capture = () => captureBaseline(cwd, { requireClean: false, verifyCommitContents: true });
    expect(capture().matchesCommit).toBe(true);
    expect(Bun.spawnSync(['git', '-C', cwd, 'update-index', '--assume-unchanged', 'a.txt']).exitCode).toBe(0);
    writeFileSync(path.join(cwd, 'a.txt'), 'local contents hidden by Git status');
    expect(observeCheckout(cwd).clean).toBe(true);
    const initial = capture();
    expect(initial.matchesCommit).toBe(false);
    expect(verifyBaseline(cwd, initial)).toBe(true);
});
test('baseline refuses tracked files redirected through an external directory symlink', () => {
    const cwd = repo();
    const fs = require('node:fs');
    fs.mkdirSync(path.join(cwd, 'sub'));
    writeFileSync(path.join(cwd, 'sub', 'safe'), 'tracked');
    Bun.spawnSync(['git', '-C', cwd, 'add', '.']);
    Bun.spawnSync(['git', '-C', cwd, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'sub']);
    const outside = repo();
    writeFileSync(path.join(outside, 'safe'), 'outside');
    fs.rmSync(path.join(cwd, 'sub'), { recursive: true });
    fs.symlinkSync(outside, path.join(cwd, 'sub'));
    expect(() => captureBaseline(cwd, { requireClean: false })).toThrow('unsafe-workspace-path');
});
test('displaced Git admin ownership is detected before any later workspace effect',()=>{
 const cwd=repo();const lease=acquireCheckoutLease(cwd,{hubId:'one',runId:'r',daemonId:'d'});expect(()=>lease.assertOwnership()).not.toThrow();const admin=Bun.spawnSync(['git','-C',cwd,'rev-parse','--absolute-git-dir']).stdout.toString().trim();writeFileSync(path.join(admin,'keryx-machine-lease.json'),'foreign owner');expect(()=>lease.assertOwnership()).toThrow('lease-owner-mismatch');
});
test('explicit same-owner resume reacquires a fresh nonce only after a proved release and never displaces another Hub',()=>{
 const cwd=repo(),owner={hubId:'hub-a',runId:'session',daemonId:'daemon'};const lease=acquireCheckoutLease(cwd,owner),old=lease.nonce;expect(()=>lease.reacquire()).toThrow('lease-owner-mismatch');lease.release(old);const other=acquireCheckoutLease(cwd,{hubId:'hub-b',runId:'other',daemonId:'other'});expect(()=>lease.reacquire()).toThrow('checkout-busy');other.release(other.nonce);lease.reacquire();expect(lease.nonce).not.toBe(old);expect(()=>lease.assertOwnership()).not.toThrow();expect(()=>lease.release(old)).toThrow('lease-owner-mismatch');lease.release(lease.nonce);
});
test('a checkout observation sees HEAD, cleanliness and an active Git operation exactly as a baseline capture judges them, without reading content', () => {
    const cwd = repo();
    const head = captureBaseline(cwd, { requireClean: true }).head;
    expect(observeCheckout(cwd)).toEqual({ head, clean: true, operation: false });
    // Keryx's own runtime data is never a change, exactly as for a baseline capture.
    mkdirSync(path.join(cwd, '.metaproject', 'data', 'learning', 'observations'), { recursive: true });
    writeFileSync(path.join(cwd, '.metaproject', 'data', 'learning', 'observations', 'events.jsonl'), '{}\n');
    expect(observeCheckout(cwd)).toEqual({ head, clean: true, operation: false });
    writeFileSync(path.join(cwd, 'a.txt'), 'edited');
    expect(observeCheckout(cwd)).toEqual({ head, clean: false, operation: false });
    writeFileSync(path.join(cwd, 'a.txt'), 'baseline');
    writeFileSync(path.join(cwd, 'new.txt'), 'untracked');
    expect(observeCheckout(cwd)).toEqual({ head, clean: false, operation: false });
    expect(Bun.spawnSync(['git', '-C', cwd, 'add', 'new.txt']).exitCode).toBe(0);
    expect(Bun.spawnSync(['git', '-C', cwd, '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'developer commit']).exitCode).toBe(0);
    const committed = observeCheckout(cwd);
    expect(committed.head).not.toBe(head);
    expect(committed).toEqual({ head: captureBaseline(cwd, { requireClean: true }).head, clean: true, operation: false });
    writeFileSync(path.join(cwd, '.git', 'MERGE_HEAD'), `${committed.head}\n`);
    expect(observeCheckout(cwd)).toEqual({ ...committed, operation: true });
});
test('the size check refuses exactly where a baseline capture of the same edited checkout does', () => {
    const cwd = repo();
    const verdict = (check: () => unknown) => { try { check(); return 'fits'; } catch (cause) { return (cause as Error).message; } };
    const quota = { bytes: 4096, entries: 20 };
    const both = () => [verdict(() => assertSnapshotFits(cwd, quota)), verdict(() => captureBaseline(cwd, { requireClean: false, quota }))];
    const large = path.join(cwd, 'large.bin');
    const free = quota.bytes - 'baseline'.length;
    writeFileSync(large, Buffer.alloc(free, 1));
    expect(both()).toEqual(['fits', 'fits']);
    writeFileSync(large, Buffer.alloc(free + 1, 1));
    expect(both()).toEqual(['quota-exceeded', 'quota-exceeded']);
    rmSync(large);
    mkdirSync(path.join(cwd, 'many'));
    for (let i = 0; i < quota.entries - 1; i++) writeFileSync(path.join(cwd, 'many', `${i}`), '');
    expect(both()).toEqual(['fits', 'fits']);
    writeFileSync(path.join(cwd, 'many', 'one-more'), '');
    expect(both()).toEqual(['quota-exceeded', 'quota-exceeded']);
    // A tracked file that is gone still takes an entry but no bytes, for both.
    rmSync(path.join(cwd, 'a.txt'));
    expect(both()).toEqual(['quota-exceeded', 'quota-exceeded']);
});
test('a checkout over the former 20 MiB and 10,000 entry limits is captured', () => {
    const cwd = repo();
    writeFileSync(path.join(cwd, 'large.bin'), Buffer.alloc(21 * 1024 * 1024, 1));
    mkdirSync(path.join(cwd, 'many'));
    for (let i = 0; i < 10_001; i++) writeFileSync(path.join(cwd, 'many', `${i}`), '');
    assertSnapshotFits(cwd);
    expect(captureBaseline(cwd, { requireClean: false }).usage).toEqual({ bytes: 21 * 1024 * 1024 + 'baseline'.length, entries: 10_003 });
}, 30_000);
test('a repeated capture reuses settled hashes and still sees an edit that keeps size and mtime', async () => {
    const cwd = repo(), file = path.join(cwd, 'a.txt');
    const capture = () => captureBaseline(cwd, { requireClean: false, verifyCommitContents: true });
    const first = capture();
    // Past the settling time the next capture stores the hash and the one after it reuses the stored one.
    await Bun.sleep(2100);
    expect(capture()).toEqual(first);
    expect(capture()).toEqual(first);
    // A capture that needed no blob id does not leave a stored hash that later passes for one.
    captureBaseline(cwd, { requireClean: false });
    expect(capture().matchesCommit).toBe(true);
    const before = statSync(file);
    writeFileSync(file, 'BASELINE');
    utimesSync(file, before.atime, before.mtime);
    expect(verifyBaseline(cwd, first)).toBe(false);
    // Two edits within one timestamp tick: a fresh file is read again every time.
    const upper = capture();
    writeFileSync(file, 'bASELINE');
    utimesSync(file, before.atime, before.mtime);
    expect(verifyBaseline(cwd, upper)).toBe(false);
    writeFileSync(file, 'baseline');
    expect(verifyBaseline(cwd, first)).toBe(true);
}, 15_000);

import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat as statFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, relative } from "node:path";
import { revisionOperand } from "../lib/git-revision";
import { hasControls, hubGit, safeHubPath, validateHubRemote } from "./git-delivery";
import type { CodeRevision, Delivery, HubDocumentKind, ImportResponse, Project, RevisionChange, RevisionFile } from "./contracts";
import { HUB_DOCUMENT_KINDS, HUB_IMPORT_ROOTS, importKindForPath } from "./document-kinds";
import { FileLockBusyError, FileLockLostError, removeIf, withFileLock, type FileLock, type FileLockOptions } from "./binding-lock";
import { acquireContextLock, HubSyncCancelled, HubSyncError, mergeContext, readContext, replaceContextFile, requestContext } from "./context-sync";
export type HubBinding = {
    url: string;
    projectId: string;
    checkoutId: string;
    tokenEnv: string;
    gitCommonDir?: string;
    lastRevisionId?: string;
    lastAppliedRevisionId?: string;
    /** Whether this checkout's interactive sessions sync to the Hub; absent means `off`. Read it with `readSessionSyncMode`. */
    sessionSync?: SessionSyncMode;
};
/** The environment variable a binding reads the token from when it names none. */
export const DEFAULT_HUB_TOKEN_ENV = "KERYX_HUB_TOKEN";
/** Whether a value is a valid environment variable name. */
export function isEnvName(value: unknown): value is string {
    return typeof value === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(value);
}
/** `off` sends nothing, `manual` sends on command, `auto` sends after every completed turn. */
export type SessionSyncMode = "off" | "manual" | "auto";
/** Revisions kept beside the binding until its next write. */
type PendingRevisions = Pick<HubBinding, "lastRevisionId" | "lastAppliedRevisionId">;
/** The mode a stored binding value names; anything that is not exactly `manual` or `auto` is `off`, so a damaged value never enables sync. */
export function readSessionSyncMode(value: unknown): SessionSyncMode {
    return value === "manual" || value === "auto" ? value : "off";
}
type ImportDocument = { path: string; kind: HubDocumentKind; content: string };
/**
 * Secret scan of one document about to be uploaded: the policy ids it matched, empty when clean. Injected, because the Team Hub
 * package ships `src/hub` alone and holds no security module.
 */
export type HubDocumentScanner = (document: ImportDocument) => Promise<{ policies: string[] }>;
/** A document an import did not upload. Carries the path and policy ids only, never content or a matched value. */
export type HubWithheldDocument = { path: string; kind: HubDocumentKind; reason: "secret-finding" | "scan-failed"; policies: string[] };
export type HubImportResult = { imported: number; proposals: number; withheld: HubWithheldDocument[] };
/** A Hub answer outside 2xx: its HTTP status and the error code of its body, when it sent one. */
export class HubRequestError extends Error {
    constructor(readonly status: number, readonly code: string | undefined, message: string) {
        super(message);
        this.name = "HubRequestError";
    }
}
/** Roots no other root contains: walking each once reaches every nested root's files exactly once. */
const OUTERMOST_IMPORT_ROOTS = HUB_IMPORT_ROOTS.map(entry => entry.root).filter(root => !HUB_IMPORT_ROOTS.some(other => root.startsWith(`${other.root}/`)));
type HubConnectionStatus =
    | { ok: true; connection: Pick<HubBinding, "url" | "projectId" | "checkoutId"> | null }
    | { ok: false; error: "unreadable-binding" | "invalid-binding" };
type Options = {
    cwd: string;
    token?: string;
    tokenEnv?: string;
    cacheRoot?: string;
    /**
     * Whether a sync also maintains the checkout's `.metaproject/index.md` pointer to the shared cache (default true: standalone
     * `keryx hub sync`/watch). False keeps the synced context in the cache alone and never writes the checkout.
     */
    checkoutIndex?: boolean;
    /** Extra headers on the context read only (an edge service token); held in memory, never written to the binding or cache. */
    accessHeaders?: Readonly<Record<string, string>>;
    /** Required by `importDocuments`: without it no document leaves the checkout. */
    scanDocument?: HubDocumentScanner;
    /** How long a binding write waits for another process's write, and when a lock left behind is taken over; the defaults suit every caller but a test. */
    bindingLock?: FileLockOptions;
};
const digest = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
async function atomic(path: string, value: unknown) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
    await rename(tmp, path);
    await chmod(path, 0o600);
}
async function exists(path: string) {
    try {
        return await lstat(path);
    }
    catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT")
            return undefined;
        throw e;
    }
}
/**
 * Keep the operator's index before the first Hub block goes in. Two syncs in one millisecond (a cancelled index write
 * followed by the next sync) name the same backup, so a taken name moves to the next suffix instead of failing the sync.
 */
async function writePreHubBackup(index: string, text: string) {
    const stamp = Date.now();
    for (let n = 0; ; n++) {
        try {
            return await writeFile(`${index}.pre-hub-${stamp}${n ? `-${n}` : ""}`, text, { flag: "wx", mode: 0o600 });
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code !== "EEXIST" || n >= 99)
                throw e;
        }
    }
}
export async function snapshotTrackedFiles(cwd: string): Promise<RevisionFile[]> {
    const entries = String(await hubGit(cwd, ["ls-files", "--stage", "-z"])).split("\0").filter(Boolean);
    const files: RevisionFile[] = [];
    let size = 0;
    for (const entry of entries) {
        const tab = entry.indexOf("\t");
        const [mode, , stage] = entry.slice(0, tab).split(" ");
        const path = entry.slice(tab + 1);
        safeHubPath(path);
        if (stage !== "0" || !['100644', '100755'].includes(mode ?? ""))
            throw Error("Unsupported tracked mode or unresolved merge");
        const target = join(cwd, path);
        const stat = await exists(target);
        if (!stat)
            continue;
        if (!stat.isFile() || stat.isSymbolicLink())
            throw Error("Unsupported tracked file");
        const canonical = await realpath(target);
        if (relative(await realpath(cwd), canonical).startsWith(".."))
            throw Error("Tracked path escapes checkout");
        const bytes = await readFile(target);
        size += bytes.length;
        if (size > 20 * 1024 * 1024 || files.length >= 5000)
            throw Error("Snapshot quota exceeded");
        files.push({
            path, mode: (stat.mode & 0o111) ? "100755" : "100644", contentBase64: bytes.toString("base64"), contentDigest: digest(bytes)
        });
    }
    return files.sort((a, b) => a.path.localeCompare(b.path));
}
export class HubConnector {
    private readonly cwd: string;
    private readonly bindingPath: string;
    private readonly trustedBindingPath: string;
    constructor(private readonly options: Options) {
        this.cwd = resolve(options.cwd);
        this.bindingPath = join(this.cwd, ".metaproject", "hub.json");
        this.trustedBindingPath = join(options.cacheRoot ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "keryx", "hub"), "bindings", `${digest(this.cwd)}.json`);
    }
    /** The stored binding, with the revisions a command reached but could not yet write into it (see `rememberRevisions`). */
    async binding(): Promise<HubBinding> {
        const stored = JSON.parse(await readFile(this.trustedBindingPath, "utf8")) as HubBinding;
        return { ...stored, ...(await this.pendingRevisions())?.value };
    }
    private get pendingPath(): string {
        return `${this.trustedBindingPath}.pending`;
    }
    private async pendingRevisions(): Promise<{ content: string; value: PendingRevisions } | undefined> {
        let content: string;
        try {
            content = await readFile(this.pendingPath, "utf8");
        }
        catch (e) {
            if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
            throw e;
        }
        const value: PendingRevisions = {};
        try {
            const parsed = JSON.parse(content) as Record<string, unknown>;
            if (typeof parsed.lastRevisionId === "string") value.lastRevisionId = parsed.lastRevisionId;
            if (typeof parsed.lastAppliedRevisionId === "string") value.lastAppliedRevisionId = parsed.lastAppliedRevisionId;
        }
        catch {
            // Written in one atomic step, so a text that does not parse is damage: it names no revision.
        }
        return { content, value };
    }
    /**
     * Keeps a revision the command already reached (posted to the Hub, or applied to the checkout) when the binding
     * could not be written because another keryx process held its lock for the whole wait. The work cannot be undone
     * and must not be repeated, so the value goes into a small file beside the binding, written in one atomic step
     * with no lock. Every read of the binding sees it, and the next write of the binding folds it in and removes it.
     */
    private async rememberRevisions(reached: PendingRevisions): Promise<void> {
        await atomic(this.pendingPath, { ...(await this.pendingRevisions())?.value, ...reached });
    }
    async status(): Promise<HubConnectionStatus> {
        let contents: string;
        try {
            contents = await readFile(this.trustedBindingPath, "utf8");
        } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT")
                return { ok: true, connection: null };
            return { ok: false, error: "unreadable-binding" };
        }
        try {
            const value: unknown = JSON.parse(contents);
            if (!value || typeof value !== "object" || Array.isArray(value) ||
                !("url" in value) || typeof value.url !== "string" ||
                !("projectId" in value) || typeof value.projectId !== "string" ||
                !("checkoutId" in value) || typeof value.checkoutId !== "string")
                return { ok: false, error: "invalid-binding" };
            const { url, projectId, checkoutId } = value;
            const parsed = new URL(url);
            if (url.trim() !== url || hasControls(url, true) ||
                !["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash ||
                (parsed.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)) ||
                !/^[A-Za-z0-9._-]+$/.test(projectId) || !/^[A-Za-z0-9._-]+$/.test(checkoutId))
                return { ok: false, error: "invalid-binding" };
            return { ok: true, connection: { url, projectId, checkoutId } };
        } catch {
            return { ok: false, error: "invalid-binding" };
        }
    }
    /** The session sync mode of the trusted binding; `off` when there is no binding or it cannot be read or is invalid. Never throws. */
    async sessionSyncMode(): Promise<SessionSyncMode> {
        try {
            const status = await this.status();
            if (!status.ok || !status.connection)
                return "off";
            return readSessionSyncMode((await this.binding()).sessionSync);
        }
        catch {
            return "off";
        }
    }
    /** Stores the mode in both binding copies and keeps every other field; refuses a checkout that is not connected. */
    async setSessionSyncMode(mode: SessionSyncMode): Promise<HubBinding> {
        const status = await this.status();
        if (!status.ok)
            throw Error(status.error === "unreadable-binding" ? "Cannot read Hub connection binding." : "Invalid Hub connection binding.");
        if (!status.connection)
            throw Error("This checkout is not connected to Team Hub; run keryx hub connect first.");
        // A notice names the token variable, so an unusable stored name refuses the change before anything is written.
        return this.updateBinding(current => {
            if (mode !== "off" && !isEnvName(current.tokenEnv ?? DEFAULT_HUB_TOKEN_ENV))
                throw Error("The stored Hub token variable name is not a valid environment variable name; reconnect with keryx hub connect --token-env <NAME>.");
            return { sessionSync: mode };
        });
    }
    /**
     * Every write of the binding goes through here: the stored binding is read, changed and written to both copies while this
     * process holds the binding's lock file, so two keryx processes on one checkout never write over each other's field.
     */
    private lockedBinding<T>(work: (lock: FileLock) => Promise<T>): Promise<T> {
        return withFileLock(`${this.trustedBindingPath}.lock`, work, this.options.bindingLock);
    }
    /**
     * Re-reads the stored binding right before writing and changes only the fields `change` returns, so a field another command
     * wrote while this one waited on the network (the session sync mode above all) is not rolled back to an older value.
     */
    private updateBinding(change: (current: HubBinding) => Partial<HubBinding>): Promise<HubBinding> {
        return this.lockedBinding(lock => this.changeBinding(lock, change));
    }
    /** The read-change-write of `updateBinding`. Called with the binding lock held. */
    private async changeBinding(lock: FileLock, change: (current: HubBinding) => Partial<HubBinding>): Promise<HubBinding> {
        return this.saveBinding(lock, async () => {
            const current = await this.binding();
            return { ...current, ...change(current) };
        });
    }
    /**
     * Builds the binding and writes both copies. Called with the binding lock held, and checks that it still is:
     * a process that was paused past the lock's stale age must not write over its successor.
     * Revisions kept beside the binding are part of what `build` reads; once written they are removed, unless a
     * newer value was kept meanwhile.
     */
    private async saveBinding(lock: FileLock, build: () => Promise<HubBinding>): Promise<HubBinding> {
        const pending = await this.pendingRevisions();
        const binding = await build();
        const meta = await exists(dirname(this.bindingPath));
        if (meta?.isSymbolicLink())
            throw Error("Metaproject directory cannot be a symlink");
        await lock.assertHeld();
        await atomic(this.trustedBindingPath, binding);
        await atomic(this.bindingPath, binding);
        if (pending) await removeIf(this.pendingPath, file => file.content === pending.content);
        return binding;
    }
    private token(binding?: HubBinding): string {
        const token = this.options.token ?? process.env[this.options.tokenEnv ?? binding?.tokenEnv ?? DEFAULT_HUB_TOKEN_ENV];
        if (!token)
            throw Error("Hub token environment variable is empty");
        return token;
    }
    async request<T>(path: string, body?: unknown, key = randomUUID(), binding?: HubBinding): Promise<T> {
        const b = binding ?? await this.binding();
        const response = await fetch(`${b.url}/hub/v1${path}`, {
            method: body === undefined ? "GET" : "POST", headers: {
                Authorization: `Bearer ${this.token(b)}`, "Content-Type": "application/json", ...(body === undefined ? {} : { "Idempotency-Key": key })
            }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(30000), redirect: "error"
        });
        const result = await response.json() as T & {
            error?: {
                code?: unknown;
                message: string;
            };
        };
        if (!response.ok)
            throw new HubRequestError(response.status, typeof result.error?.code === "string" ? result.error.code : undefined, `Hub ${response.status}: ${result.error?.message ?? "request failed"}`);
        return result;
    }
    async connect(url: string, projectId: string): Promise<HubBinding> {
        if (hasControls(url, true)) throw Error("Invalid Hub URL");
        const parsed = new URL(url);
        if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash)
            throw Error("Invalid Hub URL");
        if (parsed.protocol === "http:" && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))
            throw Error("Remote Hub requires HTTPS");
        if (!/^[A-Za-z0-9._-]+$/.test(projectId) || hasControls(projectId, true))
            throw Error("Invalid project ID");
        // Session sync reads the stored name later and refuses one that is not a name; refuse it here, where it is given.
        if (this.options.tokenEnv !== undefined && !isEnvName(this.options.tokenEnv))
            throw Error("Invalid --token-env: an environment variable name has letters, digits and underscores and does not start with a digit");
        const target = url.replace(/\/$/, "");
        const stored = async (): Promise<HubBinding | undefined> => {
            let found: HubBinding | undefined;
            try {
                found = await this.binding();
            }
            catch (e) {
                if ((e as NodeJS.ErrnoException).code !== "ENOENT")
                    throw e;
            }
            if (found && (found.projectId !== projectId || found.url !== target))
                throw Error("Checkout already bound to another Hub/project");
            return found;
        };
        const old = await stored();
        // A repeated connect names the token variable only when it changes it.
        const tokenEnv = this.options.tokenEnv ?? old?.tokenEnv ?? DEFAULT_HUB_TOKEN_ENV;
        const checkoutId = old?.checkoutId ?? randomUUID();
        await this.request(`/projects/${encodeURIComponent(projectId)}`, undefined, undefined, { url: target, projectId, checkoutId, tokenEnv });
        let gitCommonDir: string | undefined;
        try {
            gitCommonDir = String(await hubGit(this.cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trim();
        }
        catch {
            // Documentation-only checkouts do not require Git metadata.
        }
        return this.lockedBinding(lock => this.saveBinding(lock, async () => {
            // Built on what the stored binding holds now, not on what it held before the request above: the session sync
            // mode, the revisions and a checkout id another connect stored meanwhile are kept, not listed field by field.
            const current = await stored();
            return {
                ...current, url: target, projectId, checkoutId: current?.checkoutId ?? checkoutId,
                tokenEnv: this.options.tokenEnv ?? current?.tokenEnv ?? tokenEnv, ...(gitCommonDir === undefined ? {} : { gitCommonDir })
            };
        }));
    }
    private cache(binding: HubBinding) {
        return join(this.options.cacheRoot ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "keryx", "hub"), digest(`${binding.url}/${binding.projectId}`));
    }
    /** Uploads the documents below the import roots that pass the secret scan; `imported` counts uploaded documents only. */
    async importDocuments(): Promise<HubImportResult> {
        const scanDocument = this.options.scanDocument;
        if (!scanDocument)
            throw Error("Hub import needs the secret scan of the full Keryx installation; no document was read or sent");
        const binding = await this.binding();
        const collected = await this.collectImportDocuments();
        const documents: ImportDocument[] = [];
        const withheld: HubWithheldDocument[] = [];
        // Every document is scanned before the first request, one at a time: the scan is CPU work, not I/O to fan out.
        for (const document of collected) {
            let policies: string[];
            try {
                policies = [...(await scanDocument(document)).policies];
            }
            catch {
                // An unscanned document is never uploaded; the failure is reported per document, without the scanner's own text.
                withheld.push({ path: document.path, kind: document.kind, reason: "scan-failed", policies: [] });
                continue;
            }
            if (policies.length)
                withheld.push({ path: document.path, kind: document.kind, reason: "secret-finding", policies });
            else
                documents.push(document);
        }
        let project = await this.request<Project>(`/projects/${binding.projectId}`);
        let proposals = 0;
        let sourceRevision = "local";
        try {
            sourceRevision = String(await hubGit(this.cwd, ["rev-parse", "HEAD"])).trim();
        }
        catch {
            // Documentation-only checkouts do not require Git metadata.
        }
        for (let i = 0; i < documents.length;) {
            const batch: typeof documents = [];
            let bytes = 0;
            while (i < documents.length && batch.length < 500) {
                const next = documents[i]!;
                const size = Buffer.byteLength(JSON.stringify(next));
                if (batch.length && bytes + size > 8 * 1024 * 1024)
                    break;
                batch.push(next);
                bytes += size;
                i++;
            }
            const response = await this.request<ImportResponse>(`/projects/${binding.projectId}/import`, {
                expectedVersion: project.version, sourceRevision, documents: batch
            }).catch((error: unknown) => {
                // A Hub on an earlier build knows fewer kinds. Mixed versions are not supported: no fallback upload, the Hub is updated first.
                if (error instanceof HubRequestError && error.code === "invalid-kind")
                    throw Error(`The Hub does not accept this client's document kinds (${HUB_DOCUMENT_KINDS.join(", ")}); update the Hub before importing`, { cause: error });
                throw error;
            });
            project = response.project;
            proposals += response.proposals.length;
        }
        return { imported: documents.length, proposals, withheld };
    }
    private async collectImportDocuments(): Promise<ImportDocument[]> {
        const documents: ImportDocument[] = [];
        // Resolved once per import: the checkout does not move while it is walked.
        const checkout = await realpath(this.cwd);
        const assertContained = async (file: string) => {
            if (relative(checkout, await realpath(file)).startsWith(".."))
                throw Error("Import root escapes checkout");
        };
        const walk = async (path: string): Promise<void> => {
            const file = join(this.cwd, path);
            const stat = await exists(file);
            if (!stat)
                return;
            if (stat.isSymbolicLink()) {
                // A link is never followed or read. One that no kind would import (a helper file beside a skill) is passed over;
                // one whose path would be imported, and any link to a directory, would silently drop documents, so it is refused.
                if (!importKindForPath(path)?.accepted && !(await statFile(file).then(linked => linked.isDirectory(), () => false)))
                    return;
                throw Error(`Import symlinks are unsupported: ${path}`);
            }
            if (stat.isDirectory()) {
                await assertContained(file);
                for (const name of (await readdir(file)).sort())
                    await walk(`${path}/${name}`);
                return;
            }
            // Kind and extension first: most files below a root are not documents and need no further I/O.
            const target = stat.isFile() ? importKindForPath(path) : undefined;
            if (!target?.accepted)
                return;
            await assertContained(file);
            safeHubPath(path);
            if (stat.size > 1024 * 1024)
                throw Error(`Document exceeds 1 MiB: ${path}`);
            if (documents.length >= 10000)
                throw Error(`Import exceeds 10000 documents; the limit was reached at ${path}`);
            documents.push({ path, kind: target.kind, content: await readFile(file, "utf8") });
        };
        for (const root of OUTERMOST_IMPORT_ROOTS)
            await walk(root);
        return documents;
    }
    private async validateMetaIndex(): Promise<void> {
        const meta = await exists(dirname(this.bindingPath));
        if (meta && (!meta.isDirectory() || meta.isSymbolicLink()))
            throw Error("Metaproject directory must be a real directory");
        const index = join(this.cwd, ".metaproject", "index.md");
        const stat = await exists(index);
        if (stat && (!stat.isFile() || stat.isSymbolicLink()))
            throw Error("Metaproject index must be a regular file");
        if (meta && relative(await realpath(this.cwd), await realpath(dirname(index))).startsWith(".."))
            throw Error("Metaproject index escapes checkout");
    }
    async sync(options: { signal?: AbortSignal } = {}): Promise<{ cacheDir: string; revision: number; changed: boolean }> {
        const { signal } = options;
        signal?.throwIfAborted();
        let binding: HubBinding, token: string;
        try {
            binding = await this.binding();
            if (!(await this.status()).ok) throw new HubSyncError("configuration");
            token = this.token(binding);
        } catch { throw new HubSyncError("configuration"); }
        const cacheDir = this.cache(binding);
        let release: (() => Promise<void>) | undefined;
        let revision: number | undefined;
        try {
            release = await acquireContextLock(cacheDir);
            signal?.throwIfAborted();
            await this.validateMetaIndex();
            const cacheFile = join(cacheDir, "context.json");
            const prior = await readContext(cacheFile, binding.projectId);
            revision = prior.value?.revision;
            const response = await requestContext(`${binding.url}/hub/v1/projects/${encodeURIComponent(binding.projectId)}/context${prior.value ? `?after=${prior.value.revision}` : ""}`, token, signal, this.options.accessHeaders);
            signal?.throwIfAborted();
            const context = mergeContext(response, prior.value, binding.projectId);
            const bytes = JSON.stringify(context, null, 2);
            const changed = bytes !== prior.bytes;
            if (changed) await replaceContextFile(cacheFile, bytes, signal);
            revision = context.revision;
            if (this.options.checkoutIndex !== false) {
                try { await this.updateContextIndex(binding, cacheDir, signal); }
                catch (_error) {
                    signal?.throwIfAborted();
                    throw new HubSyncError("index-update-failed", revision);
                }
            }
            return { cacheDir, revision, changed };
        } catch (error) {
            if (signal?.aborted) throw new HubSyncCancelled(revision);
            const failure = error instanceof HubSyncError ? error : new HubSyncError("filesystem");
            if (revision !== undefined) failure.revision = revision;
            throw failure;
        } finally { if (release) await release(); }
    }
    /** Refresh an explicit checkout's reference to an already validated shared cache; no network. */
    async refreshContextIndex(options: { signal?: AbortSignal } = {}): Promise<void> {
        const binding = await this.binding();
        const cacheDir = this.cache(binding);
        const cached = await readContext(join(cacheDir, "context.json"), binding.projectId);
        if (!cached.value) throw new HubSyncError("invalid-cache");
        options.signal?.throwIfAborted();
        await this.validateMetaIndex();
        if (this.options.checkoutIndex !== false) await this.updateContextIndex(binding, cacheDir, options.signal);
    }
    private async updateContextIndex(binding: HubBinding, cacheDir: string, signal?: AbortSignal): Promise<void> {
        const index = join(this.cwd, ".metaproject", "index.md");
        const before = (await exists(index)) ? await readFile(index, "utf8") : "# Metaproject Index\n";
        const begin = "<!-- keryx:hub:begin -->";
        const end = "<!-- keryx:hub:end -->";
        // The kinds line follows the closed list; a block written before it existed differs in text and is replaced in place below.
        const block = `${begin}\n## Team Hub context\nProject: ${binding.projectId}; checkout: ${binding.checkoutId}. Canonical documents cache: ${join(cacheDir, "context.json")}\nThe cache holds shared documents of these kinds: ${HUB_DOCUMENT_KINDS.join(", ")}.\nHub context is canonical; imported pages are unreviewed until human approval.\n${end}`;
        let text: string;
        if (before.includes(begin)) {
            const first = before.indexOf(begin), last = before.indexOf(end, first);
            if (last < 0)
                throw Error("Malformed Hub index block; repair manually");
            text = before.slice(0, first) + block + before.slice(last + end.length);
        }
        else {
            text = `${before}\n${block}\n`;
            if (await exists(index))
                await writePreHubBackup(index, before);
        }
        if (text === before) return;
        await mkdir(dirname(index), { recursive: true });
        await this.validateMetaIndex();
        await replaceContextFile(index, text, signal);
    }
    async submit(message: string): Promise<CodeRevision> {
        const binding = await this.binding();
        const base = binding.lastRevisionId ? await this.request<CodeRevision>(`/projects/${binding.projectId}/revisions/${binding.lastRevisionId}`) : undefined;
        if (base?.purpose === "review-bundle")
            throw Error("Review bundles cannot be used as checkout snapshot bases");
        const files = await snapshotTrackedFiles(this.cwd);
        const previous = new Map(base?.files.map(f => [f.path, f]) ?? []);
        const changes: RevisionChange[] = [];
        for (const file of files) {
            const old = previous.get(file.path);
            if (!old || old.contentDigest !== file.contentDigest || old.mode !== file.mode)
                changes.push({
                    path: file.path, contentBase64: file.contentBase64, mode: file.mode
                });
            previous.delete(file.path);
        }
        for (const path of previous.keys())
            changes.push({ path, deleted: true });
        const revision = await this.request<CodeRevision>(`/projects/${binding.projectId}/revisions`, {
            baseRevisionId: base?.id ?? null, gitBaseSha: base?.gitBaseSha ?? String(await hubGit(this.cwd, ["rev-parse", "HEAD"])).trim(), message, changes
        });
        try {
            await this.updateBinding(() => ({ lastRevisionId: revision.id }));
        }
        catch (error) {
            // The revision exists on the Hub whatever happens here, so it is not lost and not posted twice: it is kept
            // beside the binding, and the next submit is compared with it.
            if (!(error instanceof FileLockBusyError || error instanceof FileLockLostError)) throw error;
            await this.rememberRevisions({ lastRevisionId: revision.id });
        }
        return revision;
    }
    async fetchDelivery(deliveryId: string): Promise<{
        deliveryId: string;
        commitSha: string;
        treeSha: string;
        ref: string;
        reanchor: "manual";
        preview: {
            path: string;
            change: "added" | "modified" | "deleted";
        }[];
    }> {
        const binding = await this.binding();
        const { deliveries } = await this.request<{
            deliveries: Delivery[];
        }>(`/projects/${binding.projectId}/deliveries`);
        const delivery = deliveries.find(d => d.id === deliveryId);
        if (!delivery || delivery.status !== "published" || !delivery.branch || !delivery.commitSha || !delivery.treeSha)
            throw Error("Published delivery receipt required");
        const revision = await this.request<CodeRevision>(`/projects/${binding.projectId}/revisions/${delivery.revisionId}`);
        if (revision.purpose === "review-bundle")
            throw Error("Review bundles cannot have Git delivery receipts");
        validateHubRemote(delivery.remoteUrl);
        if (!/^codex\/hub-[a-f0-9]+-[a-f0-9]+$/.test(delivery.branch) || !/^[a-f0-9]{40,64}$/.test(delivery.commitSha) || !/^[a-f0-9]{40,64}$/.test(delivery.treeSha))
            throw Error("Invalid managed delivery receipt");
        const ref = `refs/keryx-hub/${digest(delivery.id)}`;
        // The receipt and the revision are the Hub's: `--end-of-options` keeps each URL and revision an operand.
        await hubGit(this.cwd, ["fetch", "--no-tags", "--end-of-options", delivery.remoteUrl, `refs/heads/${delivery.branch}:${ref}`]);
        const actual = String(await hubGit(this.cwd, ["rev-parse", "--verify", ...revisionOperand(ref)])).trim();
        const tree = String(await hubGit(this.cwd, ["rev-parse", "--verify", ...revisionOperand(`${ref}^{tree}`)])).trim();
        if (actual !== delivery.commitSha || tree !== delivery.treeSha)
            throw Error("Remote branch differs from delivery receipt; automatic reanchor refused");
        const parseTree = (data: Buffer) => new Map(String(data).split("\0").filter(Boolean).map(entry => {
            const tab = entry.indexOf("\t");
            const [mode, , oid] = entry.slice(0, tab).split(" ");
            return [entry.slice(tab + 1), { mode, oid }] as const;
        }));
        const delivered = parseTree(await hubGit(this.cwd, ["ls-tree", "-r", "-z", ...revisionOperand(actual)]));
        const base = parseTree(await hubGit(this.cwd, ["ls-tree", "-r", "-z", ...revisionOperand(revision.gitBaseSha)]));
        const blobOid = (bytes: Buffer) => createHash(revision.gitBaseSha.length === 64 ? "sha256" : "sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
        // Verify only the selected delta. Untouched baseline files may legitimately contain independent remote edits.
        const selected = new Set(revision.files.map(file => file.path));
        for (const file of revision.files) {
            safeHubPath(file.path);
            const oid = blobOid(Buffer.from(file.contentBase64, "base64"));
            const before = base.get(file.path);
            if (before?.oid === oid && before.mode === file.mode)
                continue;
            const published = delivered.get(file.path);
            if (published?.oid !== oid || published.mode !== file.mode)
                throw Error("Published selected delta differs; automatic reanchor refused");
        }
        for (const path of base.keys())
            if (!selected.has(path) && delivered.has(path))
                throw Error("Published selected deletion differs; reanchor refused");
        const local = new Map((await snapshotTrackedFiles(this.cwd)).map(file => [file.path, { oid: blobOid(Buffer.from(file.contentBase64, "base64")), mode: file.mode }]));
        const preview: {
            path: string;
            change: "added" | "modified" | "deleted";
        }[] = [];
        for (const [path, file] of delivered) {
            safeHubPath(path);
            const before = local.get(path);
            if (!before)
                preview.push({ path, change: "added" });
            else if (before.oid !== file.oid || before.mode !== file.mode)
                preview.push({ path, change: "modified" });
            local.delete(path);
        }
        for (const path of local.keys())
            preview.push({ path, change: "deleted" });
        return {
            deliveryId, commitSha: actual, treeSha: tree, ref, reanchor: "manual", preview
        };
    }
    async pull(revisionId?: string, apply = false): Promise<{
        revisionId: string;
        changes: RevisionChange[];
        applied: boolean;
        checkpoint?: string;
    }> {
        const binding = await this.binding();
        const project = await this.request<Project>(`/projects/${binding.projectId}`);
        const target = revisionId ?? project.lineRevisionId;
        if (!target)
            throw Error("Project has no selected code revision");
        const revision = await this.request<CodeRevision>(`/projects/${binding.projectId}/revisions/${encodeURIComponent(target)}`);
        if (revision.purpose === "review-bundle")
            throw Error("Review bundles cannot be applied to a checkout");
        const current = await snapshotTrackedFiles(this.cwd);
        const applied = binding.lastAppliedRevisionId ? await this.request<CodeRevision>(`/projects/${binding.projectId}/revisions/${binding.lastAppliedRevisionId}`) : undefined;
        for (const file of applied?.files ?? []) {
            safeHubPath(file.path);
            if (current.some(f => f.path === file.path))
                continue;
            const p = join(this.cwd, file.path);
            const stat = await exists(p);
            if (!stat)
                continue;
            if (!stat.isFile() || stat.isSymbolicLink())
                throw Error("Applied file became unsupported");
            if (relative(await realpath(this.cwd), await realpath(p)).startsWith(".."))
                throw Error("Applied path escapes checkout");
            const bytes = await readFile(p);
            current.push({
                path: file.path, contentBase64: bytes.toString("base64"), mode: (stat.mode & 0o111) ? "100755" : "100644", contentDigest: digest(bytes)
            });
        }
        const wanted = new Map(revision.files.map(f => [f.path, f]));
        const changes: RevisionChange[] = [];
        for (const f of current) {
            const to = wanted.get(f.path);
            if (!to)
                changes.push({ path: f.path, deleted: true });
            else if (to.contentDigest !== f.contentDigest || to.mode !== f.mode)
                changes.push({
                    path: to.path, contentBase64: to.contentBase64, mode: to.mode
                });
            wanted.delete(f.path);
        }
        for (const f of wanted.values())
            changes.push({
                path: f.path, contentBase64: f.contentBase64, mode: f.mode
            });
        for (const c of changes) {
            safeHubPath(c.path);
            if (c.path === ".metaproject/hub.json")
                throw Error("Revision contains checkout binding; remove it from source tracking");
        }
        if (!apply)
            return {
                revisionId: target, changes, applied: false
            };
        const status = String(await hubGit(this.cwd, ["status", "--porcelain=v1", "--untracked-files=all"]));
        const entries = status.split("\n").filter(Boolean).filter(line => line !== "?? .metaproject/hub.json" && !/^\?\? \.metaproject\/index\.md\.pre-hub-/.test(line));
        if (entries.some(line => line[0] !== " " && line[0] !== "?"))
            throw Error("Staged changes; pull refused");
        if (applied) {
            const same = current.length === applied.files.length && current.every(f => applied.files.some(a => a.path === f.path && a.mode === f.mode && a.contentDigest === f.contentDigest));
            if (!same || entries.some(line => line.startsWith("??") && !applied.files.some(f => line.slice(3) === f.path)))
                throw Error("Local changes since last applied Hub revision; pull refused");
        }
        else if (entries.length)
            throw Error("Refusing pull into dirty, staged or untracked checkout");
        for (const state of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply", "index.lock"]) {
            const p = String(await hubGit(this.cwd, ["rev-parse", "--git-path", state])).trim();
            if (await exists(resolve(this.cwd, p)))
                throw Error("Active Git operation; pull refused");
        }
        const tracked = new Set(current.map(f => f.path));
        for (const c of changes) {
            const parts = c.path.split("/");
            for (let i = 1; i <= parts.length; i++) {
                const path = join(this.cwd, ...parts.slice(0, i));
                const stat = await exists(path);
                if (stat && (stat.isSymbolicLink() || (i < parts.length && !stat.isDirectory()) || (i === parts.length && (!tracked.has(c.path) || !stat.isFile()))))
                    throw Error("Untracked, ignored or symlink collision; pull refused");
            }
        }
        const gitPath = String(await hubGit(this.cwd, ["rev-parse", "--git-path", "hub-checkpoints"])).trim();
        const checkpoint = join(resolve(this.cwd, gitPath), randomUUID());
        // The binding lock is taken before the first file is touched and held until the applied revision is recorded:
        // a binding another process holds refuses the pull here, with the checkout as it was, not after every file is written.
        return this.lockedBinding(async lock => {
        await mkdir(checkpoint, { recursive: true, mode: 0o700 });
        const journal = {
            status: "prepared", revisionId: target, files: current.filter(f => changes.some(c => c.path === f.path)), changes
        };
        await atomic(join(checkpoint, "journal.json"), journal);
        try {
            for (const c of changes) {
                const p = join(this.cwd, c.path);
                if (c.deleted)
                    await rm(p);
                else {
                    await mkdir(dirname(p), { recursive: true });
                    await writeFile(p, Buffer.from(c.contentBase64!, "base64"), { mode: c.mode === "100755" ? 0o755 : 0o644 });
                    await chmod(p, c.mode === "100755" ? 0o755 : 0o644);
                }
            }
            await atomic(join(checkpoint, "journal.json"), { ...journal, status: "applied" });
            try {
                await this.changeBinding(lock, () => ({ lastAppliedRevisionId: target }));
            }
            catch (error) {
                // Every file is applied. A lock lost while this process was paused refuses the binding write, not the pull:
                // the applied revision is kept beside the binding instead of being reported as a half-applied pull.
                if (!(error instanceof FileLockLostError)) throw error;
                await this.rememberRevisions({ lastAppliedRevisionId: target });
            }
        }
        catch (error) {
            await atomic(join(checkpoint, "journal.json"), { ...journal, status: "partial-apply-recovery-required" });
            throw Error(`Pull interrupted; recovery journal ${checkpoint}: ${error instanceof Error ? error.message : "write failure"}`, { cause: error });
        }
        return {
            revisionId: target, changes, applied: true, checkpoint
        };
        });
    }
}

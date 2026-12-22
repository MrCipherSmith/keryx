import { test, expect } from "bun:test";
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubConnector, snapshotTrackedFiles } from "./connector";
import type { HubDocumentScanner } from "./connector";
import type { ContextResponse, HubDocument, HubDocumentKind, Proposal } from "./contracts";

const cleanScanner: HubDocumentScanner = async () => ({ policies: [] });
const HUMAN = "human-token-at-least-32-characters-long";
/**
 * A real in-process Hub with one project and a bound checkout; `requests` counts every HTTP request the Hub received and
 * `context` records each context read: the `after` cursor the client sent and the body the Hub answered with.
 */
async function importFixture(scanDocument?: HubDocumentScanner) {
    const { createHubApplication } = await import("./server");
    const root = await mkdtemp(join(tmpdir(), "hub-import-"));
    const app = createHubApplication({ dataDir: join(root, "db"), operatorToken: HUMAN, agentToken: "agent-token-at-least-32-characters-long" });
    const state: { requests: number; context: { after: string | null; body: ContextResponse }[] } = { requests: 0, context: [] };
    const server = Bun.serve({ port: 0, async fetch(request) {
        state.requests++;
        const response = await app.fetch(request);
        const url = new URL(request.url);
        if (url.pathname.endsWith("/context") && response.ok) state.context.push({ after: url.searchParams.get("after"), body: await response.clone().json() as ContextResponse });
        return response;
    } });
    const headers = { Authorization: `Bearer ${HUMAN}`, "Content-Type": "application/json" };
    const created = await fetch(`${server.url}hub/v1/projects`, { method: "POST", headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ name: "import kinds" }) });
    const project = await created.json() as { id: string };
    const cwd = join(root, "checkout");
    await mkdir(cwd);
    const options = { cwd, token: HUMAN, cacheRoot: join(root, "cache") };
    await new HubConnector(options).connect(server.url.toString(), project.id);
    const connector = new HubConnector({ ...options, ...(scanDocument ? { scanDocument } : {}) });
    return {
        root, cwd, connector, state,
        async write(path: string, content: string) {
            await mkdir(join(cwd, path, ".."), { recursive: true });
            await writeFile(join(cwd, path), content);
        },
        async documents() {
            const response = await fetch(`${server.url}hub/v1/projects/${project.id}/documents`, { headers });
            return (await response.json() as { documents: HubDocument[] }).documents;
        },
        /** Another checkout of the same project: its own directory, binding and cache root. */
        async secondCheckout() {
            const other = join(root, "checkout-b");
            await mkdir(other);
            const second = new HubConnector({ cwd: other, token: HUMAN, cacheRoot: join(root, "cache-b") });
            await second.connect(server.url.toString(), project.id);
            return { cwd: other, cacheRoot: join(root, "cache-b"), connector: second };
        },
        /** A human accepts every pending proposal at its exact version and digest. */
        async acceptPendingProposals() {
            const listed = await (await fetch(`${server.url}hub/v1/projects/${project.id}/proposals`, { headers })).json() as { proposals: Proposal[] };
            const pending = listed.proposals.filter(proposal => proposal.status === "pending");
            for (const proposal of pending) {
                const reviewed = await fetch(`${server.url}hub/v1/projects/${project.id}/proposals/${proposal.id}/review`, { method: "POST", headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ decision: "accepted", expectedVersion: proposal.version, contentDigest: proposal.contentDigest }) });
                if (!reviewed.ok) throw Error(`Proposal review failed: ${reviewed.status}`);
            }
            return pending.length;
        },
        async close() {
            server.stop(true);
            app.close();
            await rm(root, { recursive: true, force: true });
        }
    };
}
const KIND_BY_PATH: Record<string, HubDocumentKind> = {
    "openspec/specs/feature/spec.md": "spec",
    "openspec/changes/add-x/proposal.md": "spec",
    ".metaproject/wiki/architecture/overview.md": "wiki",
    ".metaproject/wiki/decisions/d.md": "decision",
    ".metaproject/memory/lessons/l.md": "memory",
    ".metaproject/rules/x.mdc": "rule",
    ".metaproject/rules/core/style.md": "rule",
    ".metaproject/skills/project-rules/README.md": "rule",
    ".metaproject/skills/gdskills/review/SKILL.md": "skill",
    ".metaproject/project-skills/m/s/SKILL.md": "skill"
};

test("review bundles cannot be pulled or fetched as a delivery receipt", async () => {
    const root = await mkdtemp(join(tmpdir(), "hub-review-only-"));
    const revision = { id: "bundle", projectId: "p", purpose: "review-bundle", baseRevisionId: null, gitBaseSha: "a".repeat(40), message: "review only", files: [] };
    const server = Bun.serve({ port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (path.endsWith("/revisions/bundle")) return Response.json(revision);
        if (path.endsWith("/deliveries")) return Response.json({ deliveries: [{ id: "delivery", revisionId: "bundle", status: "published", branch: "codex/hub-a-b", commitSha: "b".repeat(40), treeSha: "c".repeat(40), remoteUrl: join(root, "must-not-fetch.git") }] });
        return Response.json({ id: "p", lineRevisionId: "bundle", version: 1 });
    } });
    try {
        await git(root, "init");
        await writeFile(join(root, "keep.txt"), "unfinished local work\n");
        await git(root, "add", "keep.txt");
        await git(root, "-c", "core.hooksPath=/dev/null", "-c", "user.name=Hub Test", "-c", "user.email=hub@example.test", "-c", "commit.gpgsign=false", "commit", "-m", "base");
        const connector = new HubConnector({ cwd: root, token: "agent", cacheRoot: join(root, "cache") });
        await connector.connect(server.url.toString(), "p");
        const bindingPath = join(root, ".metaproject", "hub.json");
        const beforeBinding = await readFile(bindingPath, "utf8");
        const beforeHead = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root }).stdout.toString();
        const beforeRefs = Bun.spawnSync(["git", "show-ref"], { cwd: root }).stdout.toString();
        await expect(connector.pull("bundle", false)).rejects.toThrow("Review bundles cannot be applied to a checkout");
        await expect(connector.pull("bundle", true)).rejects.toThrow("Review bundles cannot be applied to a checkout");
        await expect(connector.pull(undefined, true)).rejects.toThrow("Review bundles cannot be applied to a checkout");
        await expect(connector.fetchDelivery("delivery")).rejects.toThrow("Review bundles cannot have Git delivery receipts");
        expect(await readFile(join(root, "keep.txt"), "utf8")).toBe("unfinished local work\n");
        expect(await readFile(bindingPath, "utf8")).toBe(beforeBinding);
        expect(Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: root }).stdout.toString()).toBe(beforeHead);
        expect(Bun.spawnSync(["git", "show-ref"], { cwd: root }).stdout.toString()).toBe(beforeRefs);
    } finally {
        server.stop(true);
        await rm(root, { recursive: true, force: true });
    }
});
async function git(cwd: string, ...args: string[]) {
    const p = Bun.spawn(["git", ...args], {
        cwd, stdout: "pipe", stderr: "pipe"
    });
    if (await p.exited)
        throw Error(await new Response(p.stderr).text());
}
// The receipt and the revision come from the Hub, so a hostile Hub picks every operand fetchDelivery hands to git.
test("fetchDelivery refuses a dash-leading base revision or remote from the Hub before git reads it as an option", async () => {
    const root = await mkdtemp(join(tmpdir(), "hub-delivery-operand-"));
    const marker = join(root, "upload-pack-ran");
    const origin = join(root, "origin");
    const branch = "codex/hub-a1-b2";
    let gitBaseSha = "";
    let remoteUrl = origin;
    const shas = { commit: "", tree: "" };
    const server = Bun.serve({ port: 0, fetch(request) {
        const path = new URL(request.url).pathname;
        if (path.endsWith("/revisions/rev"))
            return Response.json({ id: "rev", projectId: "p", baseRevisionId: null, gitBaseSha, message: "selected", files: [] });
        if (path.endsWith("/deliveries"))
            return Response.json({ deliveries: [{ id: "delivery", revisionId: "rev", status: "published", branch, commitSha: shas.commit, treeSha: shas.tree, remoteUrl }] });
        return Response.json({ id: "p", version: 1 });
    } });
    const commit = ["-c", "core.hooksPath=/dev/null", "-c", "user.name=Hub Test", "-c", "user.email=hub@example.test", "-c", "commit.gpgsign=false", "commit", "-q", "-m"];
    try {
        await git(root, "init", "-q", "origin");
        await writeFile(join(origin, "a"), "delivered\n");
        await git(origin, "add", "a");
        await git(origin, ...commit, "delivered");
        await git(origin, "branch", branch);
        shas.commit = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: origin }).stdout.toString().trim();
        shas.tree = Bun.spawnSync(["git", "rev-parse", "HEAD^{tree}"], { cwd: origin }).stdout.toString().trim();
        const work = join(root, "work");
        await git(root, "init", "-q", "work");
        await writeFile(join(work, "keep.txt"), "local\n");
        await git(work, "add", "keep.txt");
        await git(work, ...commit, "base");
        const connector = new HubConnector({ cwd: work, token: "agent", cacheRoot: join(root, "cache") });
        await connector.connect(server.url.toString(), "p");
        for (const hostile of [`--upload-pack=touch ${marker}`, `-cprotocol.ext.allow=always`]) {
            gitBaseSha = hostile;
            await expect(connector.fetchDelivery("delivery")).rejects.toThrow(`Refusing the revision "${hostile}"`);
        }
        gitBaseSha = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd: work }).stdout.toString().trim();
        remoteUrl = `--upload-pack=touch ${marker}`;
        await expect(connector.fetchDelivery("delivery")).rejects.toThrow("Unsupported remote URL");
        expect(await Bun.file(marker).exists()).toBe(false);
        remoteUrl = origin;
        const fetched = await connector.fetchDelivery("delivery");
        expect(fetched).toMatchObject({ commitSha: shas.commit, treeSha: shas.tree, reanchor: "manual" });
        expect(fetched.preview).toEqual(expect.arrayContaining([{ path: "a", change: "added" }, { path: "keep.txt", change: "deleted" }]));
    } finally {
        server.stop(true);
        await rm(root, { recursive: true, force: true });
    }
});
test("snapshot includes executable/binary tracked changes and rejects symlinks", async () => {
    const root = await mkdtemp(join(tmpdir(), "hub-client-"));
    try {
        await git(root, "init");
        await writeFile(join(root, "binary"), Buffer.from([0, 255, 2]));
        await git(root, "add", ".");
        const files = await snapshotTrackedFiles(root);
        expect(files[0]?.contentBase64).toBe("AP8C");
        await git(root, "update-index", "--add", "--cacheinfo", "120000,0000000000000000000000000000000000000001,link");
        await expect(snapshotTrackedFiles(root)).rejects.toThrow();
    }
    finally {
        await rm(root, { recursive: true, force: true });
    }
});
test("explicit bindings are distinct and never persist token", async () => {
    const root = await mkdtemp(join(tmpdir(), "hub-bind-"));
    const server = Bun.serve({ port: 0, fetch: () => Response.json({ id: "p", version: 1 }) });
    try {
        const c = new HubConnector({
            cwd: root, token: "secret", cacheRoot: join(root, "cache")
        });
        const a = await c.connect(server.url.toString(), "p");
        const b = await c.connect(server.url.toString(), "p");
        expect(a.checkoutId).toBe(b.checkoutId);
        expect(await readFile(join(root, ".metaproject", "hub.json"), "utf8")).not.toContain("secret");
    }
    finally {
        server.stop(true);
        await rm(root, { recursive: true, force: true });
    }
});
test("live HTTP import/sync, incremental submit/delete and successive guarded pulls across clones", async () => {
    const { createHubApplication } = await import("./server");
    const root = await mkdtemp(join(tmpdir(), "hub-http-"));
    const app = createHubApplication({
        dataDir: join(root, "db"), operatorToken: "human-token-at-least-32-characters-long", agentToken: "agent-token-at-least-32-characters-long"
    });
    const server = Bun.serve({ port: 0, fetch: app.fetch });
    try {
        const human = "human-token-at-least-32-characters-long";
        const headers = {
            Authorization: `Bearer ${human}`, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID()
        };
        const response = await fetch(`${server.url}hub/v1/projects`, {
            method: "POST", headers, body: JSON.stringify({ name: "two clients" })
        });
        expect(response.ok).toBe(true);
        const project = await response.json() as {
            id: string;
            lineVersion: number;
        };
        const one = join(root, "one"), two = join(root, "two");
        await git(root, "init", "one");
        await git(one, "config", "user.name", "Hub Test");
        await git(one, "config", "user.email", "hub@example.test");
        await writeFile(join(one, "a"), "base\n");
        await writeFile(join(one, "untouched"), "base other\n");
        await git(one, "add", ".");
        await git(one, "-c", "core.hooksPath=/dev/null", "commit", "-m", "base");
        await git(root, "clone", one, "two");
        await git(root, "init", "--bare", "remote.git");
        await git(one, "push", join(root, "remote.git"), "HEAD:refs/heads/main");
        await mkdir(join(one, "openspec", "specs"), { recursive: true });
        await writeFile(join(one, "openspec", "specs", "feature.md"), "# Imported spec\n");
        const a = new HubConnector({
            cwd: one, token: human, cacheRoot: join(root, "cache"), scanDocument: cleanScanner
        }), b = new HubConnector({
            cwd: two, token: human, cacheRoot: join(root, "cache")
        });
        const ba = await a.connect(server.url.toString(), project.id), bb = await b.connect(server.url.toString(), project.id);
        expect(ba.checkoutId).not.toBe(bb.checkoutId);
        expect((await a.importDocuments()).imported).toBe(1);
        await writeFile(join(one, ".metaproject", "index.md"), "# Existing routing\n");
        const syncA = await a.sync();
        expect(await readFile(join(one, ".metaproject", "index.md"), "utf8")).toContain("# Existing routing");
        const syncB = await b.sync();
        expect(syncA.cacheDir).toBe(syncB.cacheDir);
        expect((await readFile(join(syncB.cacheDir, "context.json"), "utf8"))).toContain("Imported spec");
        await rm(join(one, "openspec"), { recursive: true });
        await rm(join(one, ".metaproject", "index.md"));
        await rm(join(two, ".metaproject", "index.md"));
        await writeFile(join(one, "a"), "first\n");
        const first = await a.submit("first");
        expect(first.files.length).toBe(2);
        const select = async (id: string, version: number) => {
            const r = await fetch(`${server.url}hub/v1/projects/${project.id}/line`, {
                method: "POST", headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({ revisionId: id, expectedVersion: version })
            });
            expect(r.ok).toBe(true);
        };
        await select(first.id, 0);
        expect((await b.pull()).applied).toBe(false);
        expect(await readFile(join(two, "a"), "utf8")).toBe("base\n");
        expect((await b.pull(undefined, true)).checkpoint).toBeDefined();
        await writeFile(join(one, "a"), "second\n");
        await writeFile(join(one, "new"), "new\n");
        await git(one, "add", "new");
        const second = await a.submit("second");
        await select(second.id, 1);
        await writeFile(join(two, "new"), "untracked work\n");
        await expect(b.pull(undefined, true)).rejects.toThrow();
        expect(await readFile(join(two, "new"), "utf8")).toBe("untracked work\n");
        await rm(join(two, "new"));
        await b.pull(undefined, true);
        expect(await readFile(join(two, "a"), "utf8")).toBe("second\n");
        await writeFile(join(two, "a"), "my work\n");
        await expect(b.pull(undefined, true)).rejects.toThrow();
        expect(await readFile(join(two, "a"), "utf8")).toBe("my work\n");
        await git(root, "clone", "--branch", "main", join(root, "remote.git"), "remote-edit");
        const remoteEdit = join(root, "remote-edit");
        await git(remoteEdit, "config", "user.name", "Test");
        await git(remoteEdit, "config", "user.email", "hub@example.test");
        await writeFile(join(remoteEdit, "untouched"), "remote other\n");
        await git(remoteEdit, "-c", "core.hooksPath=/dev/null", "commit", "-am", "remote independent edit");
        await git(remoteEdit, "push", "origin", "main");
        const publication = await fetch(`${server.url}hub/v1/projects/${project.id}/deliveries`, {
            method: "POST", headers: { ...headers, "Idempotency-Key": crypto.randomUUID() }, body: JSON.stringify({
                revisionId: second.id, remoteUrl: join(root, "remote.git"), baseBranch: "main", expectedLineVersion: 2
            })
        });
        expect(publication.ok).toBe(true);
        const receipt = await publication.json() as {
            id: string;
            status: string;
        };
        expect(receipt.status).toBe("published");
        const fetched = await b.fetchDelivery(receipt.id);
        expect(fetched.reanchor).toBe("manual");
        expect(fetched.preview.some(change => change.path === "untouched" && change.change === "modified")).toBe(true);
        expect(await readFile(join(two, "a"), "utf8")).toBe("my work\n");
        await rm(join(one, "a"));
        const third = await a.submit("delete");
        expect(third.files.map(f => f.path)).toEqual(["new", "untouched"]);
    }
    finally {
        server.stop(true);
        app.close();
        await rm(root, { recursive: true, force: true });
    }
});
test("import batches over 500 bounded documents with sequential expected versions", async () => {
    const root = await mkdtemp(join(tmpdir(), "hub-batch-"));
    let version = 1;
    const counts: number[] = [];
    const server = Bun.serve({ port: 0, async fetch(request) {
            const url = new URL(request.url);
            if (url.pathname.endsWith("/import")) {
                const body = await request.json() as {
                    documents: unknown[];
                    expectedVersion: number;
                };
                expect(body.expectedVersion).toBe(version);
                counts.push(body.documents.length);
                version++;
                return Response.json({
                    documents: [], proposals: [], project: { id: "p", version }, receipt: {}
                });
            }
            return Response.json({ id: "p", version });
        } });
    try {
        await mkdir(join(root, "openspec", "specs"), { recursive: true });
        await Promise.all(Array.from({ length: 501 }, (_, i) => writeFile(join(root, "openspec", "specs", `${i}.md`), "# Spec")));
        const connector = new HubConnector({
            cwd: root, token: "t", cacheRoot: join(root, "cache"), scanDocument: cleanScanner
        });
        await connector.connect(server.url.toString(), "p");
        expect((await connector.importDocuments()).imported).toBe(501);
        expect(counts).toEqual([500, 1]);
    }
    finally {
        server.stop(true);
        await rm(root, { recursive: true, force: true });
    }
});
test("sync refuses a symlink index without altering the outside target", async () => {
    const { symlink } = await import("node:fs/promises");
    const root = await mkdtemp(join(tmpdir(), "hub-index-"));
    const server = Bun.serve({ port: 0, fetch(request) {
            if (new URL(request.url).pathname.endsWith("/context"))
                return Response.json({
                    revision: 0, fullSnapshot: true, manifest: [], documents: [], deletedDocumentIds: []
                });
            return Response.json({ id: "p" });
        } });
    try {
        const cwd = join(root, "checkout");
        await mkdir(cwd);
        const connector = new HubConnector({
            cwd, token: "t", cacheRoot: join(root, "cache")
        });
        await connector.connect(server.url.toString(), "p");
        const outside = join(root, "outside.md");
        await writeFile(outside, "private original\n");
        await symlink(outside, join(cwd, ".metaproject", "index.md"));
        await expect(connector.sync()).rejects.toThrow();
        expect(await readFile(outside, "utf8")).toBe("private original\n");
        await rm(join(cwd, ".metaproject"), { recursive: true });
        const outsideMeta = join(root, "outside-meta");
        await mkdir(outsideMeta);
        await writeFile(join(outsideMeta, "index.md"), "external routing\n");
        await symlink(outsideMeta, join(cwd, ".metaproject"));
        await expect(connector.sync()).rejects.toThrow();
        expect(await readFile(join(outsideMeta, "index.md"), "utf8")).toBe("external routing\n");
    }
    finally {
        server.stop(true);
        await rm(root, { recursive: true, force: true });
    }
});
test('connect refuses raw Hub URL whitespace and controls before reading checkout bindings', async () => {
    const root=await mkdtemp(join(tmpdir(),'hub-connect-url-'));
    try {
        const connector=new HubConnector({cwd:root,token:'agent',cacheRoot:join(root,'cache')});
        for(const url of [' https://hub.test','https://hub.test ','https://hu\nb.test','http://local\thost']) await expect(connector.connect(url,'p')).rejects.toThrow('Invalid Hub URL');
        expect(await Bun.file(join(root,'.metaproject','hub.json')).exists()).toBe(false);
    } finally { await rm(root,{recursive:true,force:true}); }
});
test("import uploads one document under every root with the kind of its longest root", async () => {
    const hub = await importFixture(cleanScanner);
    try {
        for (const path of Object.keys(KIND_BY_PATH)) await hub.write(path, `# ${path}\n`);
        const result = await hub.connector.importDocuments();
        expect(result).toEqual({ imported: Object.keys(KIND_BY_PATH).length, proposals: 0, withheld: [] });
        expect(Object.fromEntries((await hub.documents()).map(document => [document.path, document.kind]))).toEqual(KIND_BY_PATH);
    } finally { await hub.close(); }
});
test("import reads nothing outside the roots and takes .mdc only as a rule", async () => {
    const scanned: string[] = [];
    const hub = await importFixture(async document => { scanned.push(document.path); return { policies: [] }; });
    try {
        const outside = [
            ".metaproject/data/cache/page.md", ".metaproject/flows/1/plan.md", ".metaproject/reviews/r1/report.md", ".metaproject/core/index.md",
            ".metaproject/runtime/state.md", ".metaproject/index.md", "README.md", "docs/guide.md",
            ".metaproject/skills/catalog.json", ".metaproject/memory/lessons/l.mdc", ".metaproject/wiki/page.MD"
        ];
        for (const path of outside) await hub.write(path, "# not a Hub document\n");
        await hub.write(".metaproject/memory/lessons/l.md", "# kept\n");
        const result = await hub.connector.importDocuments();
        expect(result.imported).toBe(1);
        expect(scanned).toEqual([".metaproject/memory/lessons/l.md"]);
        expect((await hub.documents()).map(document => document.path)).toEqual([".metaproject/memory/lessons/l.md"]);
    } finally { await hub.close(); }
});
test("a changed memory document becomes a proposal and the stored document keeps content and version", async () => {
    const hub = await importFixture(cleanScanner);
    try {
        const path = ".metaproject/memory/lessons/l.md";
        await hub.write(path, "# original lesson\n");
        expect(await hub.connector.importDocuments()).toEqual({ imported: 1, proposals: 0, withheld: [] });
        await hub.write(path, "# changed lesson\n");
        expect(await hub.connector.importDocuments()).toEqual({ imported: 1, proposals: 1, withheld: [] });
        const stored = await hub.documents();
        expect(stored.map(({ path, kind, content, version }) => ({ path, kind, content, version }))).toEqual([{ path, kind: "memory", content: "# original lesson\n", version: 1 }]);
    } finally { await hub.close(); }
});
test("import refuses a symlink, an escaping root and an oversized document under a new root before any upload", async () => {
    const { symlink } = await import("node:fs/promises");
    const hub = await importFixture(cleanScanner);
    try {
        const outside = join(hub.root, "outside");
        await mkdir(outside);
        await writeFile(join(outside, "private.md"), "# private\n");
        await hub.write(".metaproject/wiki/page.md", "# fine\n");
        await hub.write(".metaproject/memory/lessons/l.md", "# fine\n");
        const link = join(hub.cwd, ".metaproject", "memory", "lessons", "link.md");
        await symlink(join(outside, "private.md"), link);
        const before = hub.state.requests;
        await expect(hub.connector.importDocuments()).rejects.toThrow("Import symlinks are unsupported: .metaproject/memory/lessons/link.md");
        await rm(link);
        await symlink(outside, join(hub.cwd, ".metaproject", "rules"));
        await expect(hub.connector.importDocuments()).rejects.toThrow("Import symlinks are unsupported: .metaproject/rules");
        await rm(join(hub.cwd, ".metaproject", "rules"));
        // A linked directory is refused wherever it sits and whatever it is called: skipping it would drop its documents unnoticed.
        const linkedDirectory = join(hub.cwd, ".metaproject", "memory", "lessons", "shared");
        await symlink(outside, linkedDirectory);
        await expect(hub.connector.importDocuments()).rejects.toThrow("Import symlinks are unsupported: .metaproject/memory/lessons/shared");
        await rm(linkedDirectory);
        await hub.write(".metaproject/rules/big.mdc", "x".repeat(1024 * 1024 + 1));
        await expect(hub.connector.importDocuments()).rejects.toThrow("Document exceeds 1 MiB: .metaproject/rules/big.mdc");
        expect(hub.state.requests).toBe(before);
        expect(await hub.documents()).toEqual([]);
    } finally { await hub.close(); }
});
test("import passes over a symlink no kind would import, without following or reading it", async () => {
    const { symlink } = await import("node:fs/promises");
    const scanned: string[] = [];
    const marker = ["linked", "helper", "content"].join("-");
    const hub = await importFixture(async document => { scanned.push(document.path); return { policies: [] }; });
    try {
        const outside = join(hub.root, "outside");
        await mkdir(outside);
        await writeFile(join(outside, "helper.py"), `# ${marker}\n`);
        await writeFile(join(outside, "notes.md"), `# ${marker}\n`);
        await hub.write(".metaproject/skills/review/SKILL.md", "# skill\n");
        // A script beside a skill, a Markdown target behind a name no kind takes, and a link whose target is gone.
        await symlink(join(outside, "helper.py"), join(hub.cwd, ".metaproject", "skills", "review", "helper.py"));
        await symlink(join(outside, "notes.md"), join(hub.cwd, ".metaproject", "skills", "review", "notes.txt"));
        await symlink(join(outside, "missing.py"), join(hub.cwd, ".metaproject", "skills", "review", "dangling.py"));
        expect(await hub.connector.importDocuments()).toEqual({ imported: 1, proposals: 0, withheld: [] });
        expect(scanned).toEqual([".metaproject/skills/review/SKILL.md"]);
        const stored = await hub.documents();
        expect(stored.map(document => document.path)).toEqual([".metaproject/skills/review/SKILL.md"]);
        expect(JSON.stringify(stored)).not.toContain(marker);
    } finally { await hub.close(); }
});
test("import refuses a root that resolves outside the checkout", async () => {
    const { symlink } = await import("node:fs/promises");
    const hub = await importFixture(cleanScanner);
    try {
        // The checkout itself is reached through a symlinked parent, and `.metaproject/memory` is a real directory whose
        // canonical path lies elsewhere: only the containment check can refuse it.
        const outside = join(hub.root, "outside-meta");
        await mkdir(join(outside, "memory"), { recursive: true });
        await writeFile(join(outside, "memory", "private.md"), "# private\n");
        await rm(join(hub.cwd, ".metaproject"), { recursive: true });
        await symlink(outside, join(hub.cwd, ".metaproject"));
        const before = hub.state.requests;
        await expect(new HubConnector({ cwd: hub.cwd, token: HUMAN, cacheRoot: join(hub.root, "cache"), scanDocument: cleanScanner }).importDocuments()).rejects.toThrow("Import root escapes checkout");
        expect(hub.state.requests).toBe(before);
    } finally { await hub.close(); }
});
test("documents with a secret finding are withheld by path and the rest of the import is uploaded", async () => {
    const marker = ["with", "held", "content"].join("-");
    const flagged = [".metaproject/wiki/architecture/overview.md", "openspec/specs/feature/spec.md", ".metaproject/memory/lessons/l.md"];
    const seen: string[] = [];
    const hub = await importFixture(async document => {
        seen.push(document.path);
        return { policies: document.content.includes(marker) ? ["secrets.stub-policy"] : [] };
    });
    try {
        for (const path of Object.keys(KIND_BY_PATH)) await hub.write(path, flagged.includes(path) ? `# ${marker}\n` : `# ${path}\n`);
        const result = await hub.connector.importDocuments();
        const uploaded = Object.keys(KIND_BY_PATH).filter(path => !flagged.includes(path));
        expect(result.imported).toBe(uploaded.length);
        expect(result.proposals).toBe(0);
        expect([...result.withheld].sort((a, b) => a.path.localeCompare(b.path))).toEqual([...flagged].sort((a, b) => a.localeCompare(b)).map(path => ({ path, kind: KIND_BY_PATH[path]!, reason: "secret-finding", policies: ["secrets.stub-policy"] })));
        expect(JSON.stringify(result)).not.toContain(marker);
        const stored = await hub.documents();
        expect(stored.map(document => document.path).sort()).toEqual([...uploaded].sort());
        expect(JSON.stringify(stored)).not.toContain(marker);
        expect([...seen].sort()).toEqual(Object.keys(KIND_BY_PATH).sort());
    } finally { await hub.close(); }
});
test("import without a secret scanner refuses before any network request", async () => {
    const hub = await importFixture();
    try {
        await hub.write(".metaproject/wiki/page.md", "# page\n");
        const before = hub.state.requests;
        await expect(hub.connector.importDocuments()).rejects.toThrow("secret scan of the full Keryx installation");
        expect(hub.state.requests).toBe(before);
        expect(await hub.documents()).toEqual([]);
    } finally { await hub.close(); }
});
test("every document is scanned before the first upload request", async () => {
    let scans = 0, requestsAtLastScan = -1, requestsAtFirstScan = -1;
    const state: { requests: () => number } = { requests: () => 0 };
    const hub = await importFixture(async () => {
        if (!scans++) requestsAtFirstScan = state.requests();
        requestsAtLastScan = state.requests();
        return { policies: [] };
    });
    state.requests = () => hub.state.requests;
    try {
        // More documents than one upload batch holds: scanning batch by batch would send the first batch before the last scan.
        await mkdir(join(hub.cwd, ".metaproject", "memory"), { recursive: true });
        await Promise.all(Array.from({ length: 501 }, (_, i) => writeFile(join(hub.cwd, ".metaproject", "memory", `${i}.md`), "# page\n")));
        expect((await hub.connector.importDocuments()).imported).toBe(501);
        expect(scans).toBe(501);
        expect(requestsAtLastScan).toBe(requestsAtFirstScan);
        // The project read and one request per batch, all after the last scan.
        expect(hub.state.requests - requestsAtLastScan).toBe(3);
        expect(await hub.documents()).toHaveLength(501);
    } finally { await hub.close(); }
});
test("an import the Hub refuses for its document kinds says the Hub must be updated, and nothing is retried", async () => {
    const root = await mkdtemp(join(tmpdir(), "hub-older-"));
    let code = "invalid-kind";
    const imports: string[][] = [];
    // A Hub on a build that knows fewer kinds: it answers the whole import request with 400 invalid-kind.
    const server = Bun.serve({ port: 0, async fetch(request) {
        if (!new URL(request.url).pathname.endsWith("/import")) return Response.json({ id: "p", version: 1 });
        imports.push((await request.json() as { documents: { kind: string }[] }).documents.map(document => document.kind));
        return Response.json({ error: { code, message: "Expected wiki or spec" } }, { status: 400 });
    } });
    try {
        await mkdir(join(root, ".metaproject", "memory"), { recursive: true });
        await mkdir(join(root, ".metaproject", "wiki"), { recursive: true });
        await writeFile(join(root, ".metaproject", "memory", "lesson.md"), "# lesson\n");
        await writeFile(join(root, ".metaproject", "wiki", "page.md"), "# page\n");
        const connector = new HubConnector({ cwd: root, token: "t", cacheRoot: join(root, "cache"), scanDocument: cleanScanner });
        await connector.connect(server.url.toString(), "p");
        const failure = await connector.importDocuments().then(() => undefined, (error: unknown) => error);
        expect(failure).toBeInstanceOf(Error);
        expect((failure as Error).message).toBe("The Hub does not accept this client's document kinds (wiki, spec, memory, rule, skill, decision); update the Hub before importing");
        // One request with every kind, and no second attempt with fewer.
        expect(imports).toEqual([["wiki", "memory"]]);
        // Any other refusal keeps the Hub's own status and message.
        code = "invalid-field";
        await expect(connector.importDocuments()).rejects.toThrow("Hub 400: Expected wiki or spec");
    } finally {
        server.stop(true);
        await rm(root, { recursive: true, force: true });
    }
});
test("a scanner that throws withholds that document as scan-failed and the rest upload", async () => {
    const hub = await importFixture(async document => {
        if (document.path.endsWith("broken.md")) throw Error("scanner crashed on scan-failure-detail");
        return { policies: [] };
    });
    try {
        await hub.write(".metaproject/wiki/broken.md", "# broken\n");
        await hub.write(".metaproject/wiki/fine.md", "# fine\n");
        await hub.write(".metaproject/rules/x.mdc", "# rule\n");
        const result = await hub.connector.importDocuments();
        expect(result).toEqual({ imported: 2, proposals: 0, withheld: [{ path: ".metaproject/wiki/broken.md", kind: "wiki", reason: "scan-failed", policies: [] }] });
        expect(JSON.stringify(result)).not.toContain("scan-failure-detail");
        expect((await hub.documents()).map(document => document.path).sort()).toEqual([".metaproject/rules/x.mdc", ".metaproject/wiki/fine.md"]);
    } finally { await hub.close(); }
});
// AC5: a second checkout, with its own binding and cache, receives every shared kind, and a later accepted change arrives as a delta.
const SYNC_SOURCES: Record<string, HubDocumentKind> = {
    ".metaproject/wiki/architecture/overview.md": "wiki",
    "openspec/specs/feature/spec.md": "spec",
    ".metaproject/memory/lessons/l.md": "memory",
    ".metaproject/rules/x.mdc": "rule",
    ".metaproject/skills/gdskills/review/SKILL.md": "skill",
    ".metaproject/wiki/decisions/d.md": "decision"
};
test("a second checkout syncs all six kinds, then merges an accepted memory change from an incremental response", async () => {
    const hub = await importFixture(cleanScanner);
    try {
        const memory = ".metaproject/memory/lessons/l.md";
        for (const path of Object.keys(SYNC_SOURCES)) await hub.write(path, `# ${path}\n`);
        expect(await hub.connector.importDocuments()).toEqual({ imported: 6, proposals: 0, withheld: [] });
        const b = await hub.secondCheckout();
        const first = await b.connector.sync();
        expect(first.cacheDir.startsWith(`${b.cacheRoot}/`)).toBe(true);
        const cached = async () => JSON.parse(await readFile(join(first.cacheDir, "context.json"), "utf8")) as { revision: number; documents: HubDocument[] };
        const initial = await cached();
        expect(hub.state.context.at(-1)).toMatchObject({ after: null, body: { fullSnapshot: true } });
        expect(Object.fromEntries(initial.documents.map(document => [document.path, { kind: document.kind, content: document.content }])))
            .toEqual(Object.fromEntries(Object.entries(SYNC_SOURCES).map(([path, kind]) => [path, { kind, content: `# ${path}\n` }])));
        expect(initial.revision).toBe(first.revision);

        await hub.write(memory, "# changed lesson\n");
        expect(await hub.connector.importDocuments()).toEqual({ imported: 6, proposals: 1, withheld: [] });
        expect(await hub.acceptPendingProposals()).toBe(1);
        const second = await b.connector.sync();
        const delta = hub.state.context.at(-1)!;
        expect(delta.after).toBe(String(first.revision));
        expect(delta.body.fullSnapshot).toBe(false);
        expect(delta.body.documents.map(({ path, kind, content, version }) => ({ path, kind, content, version }))).toEqual([{ path: memory, kind: "memory", content: "# changed lesson\n", version: 2 }]);
        expect(second.changed).toBe(true);
        expect(second.revision).toBeGreaterThan(first.revision);
        const merged = await cached();
        expect(merged.revision).toBe(second.revision);
        expect(merged.documents.filter(document => document.path !== memory)).toEqual(initial.documents.filter(document => document.path !== memory));
        expect(merged.documents.find(document => document.path === memory)).toMatchObject({ kind: "memory", content: "# changed lesson\n", version: 2, approval: "accepted" });
        expect(merged.documents).toHaveLength(6);

        const contextReads = hub.state.context.length;
        expect(await b.connector.sync()).toMatchObject({ changed: false, revision: second.revision });
        expect(hub.state.context).toHaveLength(contextReads + 1);
        expect(hub.state.context.at(-1)).toMatchObject({ after: String(second.revision), body: { fullSnapshot: false, documents: [] } });
    } finally { await hub.close(); }
});
test("sync replaces an index block written before the kinds were listed, in place and without a second backup", async () => {
    const hub = await importFixture();
    try {
        const index = join(hub.cwd, ".metaproject", "index.md");
        const { cacheDir } = await hub.connector.sync();
        const binding = await hub.connector.binding();
        const oldBlock = `<!-- keryx:hub:begin -->\n## Team Hub context\nProject: ${binding.projectId}; checkout: ${binding.checkoutId}. Canonical documents cache: ${join(cacheDir, "context.json")}\nHub context is canonical; imported pages are unreviewed until human approval.\n<!-- keryx:hub:end -->`;
        await writeFile(index, `# Local routing\nBefore the block.\n\n${oldBlock}\n\nAfter the block.\n`);
        await hub.connector.sync();
        const text = await readFile(index, "utf8");
        expect(text.split("<!-- keryx:hub:begin -->")).toHaveLength(2);
        expect(text.split("<!-- keryx:hub:end -->")).toHaveLength(2);
        expect(text.startsWith("# Local routing\nBefore the block.\n\n<!-- keryx:hub:begin -->\n")).toBe(true);
        expect(text.endsWith("<!-- keryx:hub:end -->\n\nAfter the block.\n")).toBe(true);
        expect(text).toContain("kinds: wiki, spec, memory, rule, skill, decision.");
        expect(text).toContain(`Canonical documents cache: ${join(cacheDir, "context.json")}`);
        expect(text).toContain("imported pages are unreviewed until human approval.");
        expect(text.split("## Team Hub context")).toHaveLength(2);
        expect((await readdir(join(hub.cwd, ".metaproject"))).filter(name => name.includes(".pre-hub-"))).toEqual([]);
        // A further sync with the current block leaves the file byte-identical.
        await hub.connector.sync();
        expect(await readFile(index, "utf8")).toBe(text);
    } finally { await hub.close(); }
});

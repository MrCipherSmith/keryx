import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_HUB_TOKEN_ENV, HubConnector, isEnvName, readSessionSyncMode } from "./connector";
import type { HubBinding } from "./connector";
import { FileLockLostError, withFileLock } from "./binding-lock";
import { hubCommand, HUB_HELP, STANDALONE_HUB_HELP } from "./client-command";

const HUMAN = "human-token-at-least-32-characters-long";
type Fixture = Awaited<ReturnType<typeof fixture>>;

/** An in-process Hub with one project and a checkout bound to it; the config root follows XDG_CONFIG_HOME so the command finds the same binding. */
async function fixture() {
    const { createHubApplication } = await import("./server");
    const root = await realpath(await mkdtemp(join(tmpdir(), "hub-session-sync-")));
    const app = createHubApplication({ dataDir: join(root, "db"), operatorToken: HUMAN, agentToken: "agent-token-at-least-32-characters-long" });
    const server = Bun.serve({ port: 0, fetch: request => app.fetch(request) });
    const headers = { Authorization: `Bearer ${HUMAN}`, "Content-Type": "application/json", "Idempotency-Key": crypto.randomUUID() };
    const created = await fetch(`${server.url}hub/v1/projects`, { method: "POST", headers, body: JSON.stringify({ name: "session sync" }) });
    const project = await created.json() as { id: string };
    const cwd = join(root, "checkout");
    await mkdir(cwd);
    const xdg = join(root, "xdg");
    const cacheRoot = join(xdg, "keryx", "hub");
    const options = { cwd, token: HUMAN, cacheRoot, tokenEnv: "TEAM_SYNC_TOKEN" };
    const connector = new HubConnector(options);
    const url = server.url.toString();
    await connector.connect(url, project.id);
    return {
        root, cwd, xdg, url, projectId: project.id, connector, options,
        mirror: () => join(cwd, ".metaproject", "hub.json"),
        async copies(): Promise<[HubBinding, HubBinding]> {
            const trusted = await connector.binding();
            return [trusted, JSON.parse(await readFile(join(cwd, ".metaproject", "hub.json"), "utf8")) as HubBinding];
        },
        async close() {
            server.stop(true);
            app.close();
            await rm(root, { recursive: true, force: true });
        }
    };
}

let current: Fixture | undefined;
const previous = { cwd: process.cwd(), xdg: process.env.XDG_CONFIG_HOME, log: console.log };
let printed: string[] = [];
beforeEach(() => {
    printed = [];
    console.log = (...parts: unknown[]) => { printed.push(parts.join(" ")); };
});
afterEach(async () => {
    console.log = previous.log;
    process.chdir(previous.cwd);
    if (previous.xdg === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previous.xdg;
    await current?.close();
    current = undefined;
});
async function open(): Promise<Fixture> {
    current = await fixture();
    process.env.XDG_CONFIG_HOME = current.xdg;
    process.chdir(current.cwd);
    return current;
}

test("a freshly connected checkout has session sync off", async () => {
    const f = await open();
    expect(await f.connector.sessionSyncMode()).toBe("off");
    await hubCommand(["session-sync"]);
    expect(printed).toEqual(["Session sync: off"]);
});

test("each mode is stored and read back", async () => {
    const f = await open();
    for (const mode of ["manual", "auto", "off"] as const) {
        await f.connector.setSessionSyncMode(mode);
        expect(await f.connector.sessionSyncMode()).toBe(mode);
        expect(await new HubConnector(f.options).sessionSyncMode()).toBe(mode);
    }
});

test("a hand-edited bad value reads as off and the pure reader fails closed", async () => {
    const f = await open();
    await f.connector.setSessionSyncMode("auto");
    const trusted = await f.connector.binding();
    const path = join(f.xdg, "keryx", "hub", "bindings");
    const { readdir } = await import("node:fs/promises");
    const [file] = await readdir(path);
    await writeFile(join(path, file!), JSON.stringify({ ...trusted, sessionSync: "AUTO" }));
    expect(await f.connector.sessionSyncMode()).toBe("off");
    for (const value of ["", "Manual", "on", 1, true, null, undefined, {}, ["auto"]])
        expect(readSessionSyncMode(value)).toBe("off");
    expect(readSessionSyncMode("manual")).toBe("manual");
    expect(readSessionSyncMode("auto")).toBe("auto");
});

test("an unconnected or unreadable binding reads as off without throwing", async () => {
    const f = await open();
    const lone = join(f.root, "lone");
    await mkdir(lone);
    expect(await new HubConnector({ cwd: lone, cacheRoot: f.options.cacheRoot }).sessionSyncMode()).toBe("off");
    const { readdir } = await import("node:fs/promises");
    const dir = join(f.xdg, "keryx", "hub", "bindings");
    const [file] = await readdir(dir);
    await writeFile(join(dir, file!), "{not json");
    expect(await f.connector.sessionSyncMode()).toBe("off");
});

test("re-connecting to the same Hub and project keeps the mode", async () => {
    const f = await open();
    await f.connector.setSessionSyncMode("manual");
    const again = await new HubConnector(f.options).connect(f.url, f.projectId);
    expect(again.sessionSync).toBe("manual");
    expect(await f.connector.sessionSyncMode()).toBe("manual");
});

test("an unknown argument is refused with the usage line", async () => {
    const f = await open();
    for (const args of [["session-sync", "sometimes"], ["session-sync", "auto", "extra"], ["session-sync", "--watch"]])
        await expect(hubCommand(args)).rejects.toThrow("Usage: keryx hub session-sync [off|manual|auto]");
    expect(await f.connector.sessionSyncMode()).toBe("off");
});

test("a checkout that is not connected refuses to set a mode", async () => {
    const f = await open();
    const lone = join(f.root, "lone");
    await mkdir(lone);
    process.chdir(lone);
    await expect(hubCommand(["session-sync", "auto"])).rejects.toThrow("not connected");
    await expect(new HubConnector({ cwd: lone, cacheRoot: f.options.cacheRoot }).setSessionSyncMode("manual")).rejects.toThrow("not connected");
    await hubCommand(["session-sync"]);
    expect(printed).toEqual(["Session sync: off"]);
});

test("setting a mode keeps every other binding field and updates both copies", async () => {
    const f = await open();
    await f.connector.submit("nothing").catch(() => undefined);
    const [before] = await f.copies();
    const withExtras: HubBinding = { ...before, lastRevisionId: "rev-1", lastAppliedRevisionId: "rev-0" };
    await writeFile(f.mirror(), JSON.stringify(withExtras));
    const dir = join(f.xdg, "keryx", "hub", "bindings");
    const { readdir } = await import("node:fs/promises");
    const [file] = await readdir(dir);
    await writeFile(join(dir, file!), JSON.stringify(withExtras));
    await f.connector.setSessionSyncMode("manual");
    const [trusted, mirror] = await f.copies();
    expect(trusted).toEqual({ ...withExtras, sessionSync: "manual" });
    expect(mirror).toEqual(trusted);
});

test("the command prints the privacy notice and the token variable for manual and auto only", async () => {
    const f = await open();
    await hubCommand(["session-sync", "manual"]);
    expect(printed[0]).toBe("Session sync: manual");
    expect(printed[1]).toContain("private to its author by default");
    expect(printed[1]).toContain("without application-level encryption");
    expect(printed[1]).toContain("Hub operator");
    expect(printed[1]).toContain("TEAM_SYNC_TOKEN");
    printed = [];
    await hubCommand(["session-sync", "auto"]);
    expect(printed).toHaveLength(2);
    printed = [];
    await hubCommand(["session-sync", "off"]);
    expect(printed).toEqual(["Session sync: off"]);
    printed = [];
    await hubCommand(["session-sync"]);
    expect(printed).toEqual(["Session sync: off"]);
    expect(await f.connector.sessionSyncMode()).toBe("off");
});

test("hub status output is unchanged by the mode", async () => {
    const f = await open();
    const before = await f.connector.status();
    await f.connector.setSessionSyncMode("auto");
    expect(await f.connector.status()).toEqual(before);
});

test("the help lists the subcommand, also after the standalone client rewrites it", () => {
    expect(HUB_HELP).toContain("session-sync [off|manual|auto]");
    expect(STANDALONE_HUB_HELP).toContain("session-sync [off|manual|auto]");
    expect(STANDALONE_HUB_HELP).not.toContain("  serve ");
    expect(STANDALONE_HUB_HELP).not.toContain("  import ");
    expect(STANDALONE_HUB_HELP).toContain("  sync [--watch");
});

/** Runs git in a directory with an identity of its own; the checkout gets one commit so a snapshot has a base. */
async function git(cwd: string, ...args: string[]): Promise<void> {
    const run = Bun.spawn(["git", "-c", "user.name=sync-test", "-c", "user.email=sync-test@sync.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, stdout: "ignore", stderr: "ignore" });
    expect(await run.exited).toBe(0);
}
async function gitCheckout(f: Fixture, name: string): Promise<{ root: string; sub: string; connector: HubConnector }> {
    const root = join(f.root, name);
    const sub = join(root, "packages", "app");
    await mkdir(sub, { recursive: true });
    await writeFile(join(root, "file.txt"), "one");
    await git(root, "init", "--template=");
    await git(root, "add", "file.txt");
    await git(root, "commit", "-m", "first");
    return { root, sub, connector: new HubConnector({ ...f.options, cwd: root }) };
}

test("from a subdirectory the mode of the checkout root is shown and set", async () => {
    const f = await open();
    const c = await gitCheckout(f, "repo");
    await c.connector.connect(f.url, f.projectId);
    process.chdir(c.sub);
    await hubCommand(["session-sync", "auto"]);
    expect(await c.connector.sessionSyncMode()).toBe("auto");
    printed = [];
    await hubCommand(["session-sync"]);
    expect(printed).toEqual(["Session sync: auto"]);
    await hubCommand(["session-sync", "off"]);
    expect(await c.connector.sessionSyncMode()).toBe("off");
    expect(await new HubConnector({ ...f.options, cwd: c.sub }).status()).toEqual({ ok: true, connection: null });
});

test("a binding made in a subdirectory is refused with the checkout root named, and nothing is set", async () => {
    const f = await open();
    const c = await gitCheckout(f, "repo");
    const inSub = new HubConnector({ ...f.options, cwd: c.sub });
    await inSub.connect(f.url, f.projectId);
    process.chdir(c.sub);
    for (const args of [["session-sync", "auto"], ["session-sync"]])
        await expect(hubCommand(args)).rejects.toThrow(`checkout root, ${c.root}`);
    await expect(hubCommand(["session-sync", "auto"])).rejects.toThrow("keryx hub connect");
    expect(await inSub.sessionSyncMode()).toBe("off");
    expect(await c.connector.status()).toEqual({ ok: true, connection: null });
});

test("a directory outside any git checkout uses its own binding", async () => {
    const f = await open();
    process.chdir(f.cwd);
    await hubCommand(["session-sync", "manual"]);
    expect(await f.connector.sessionSyncMode()).toBe("manual");
});

/** Runs `during` once, when the first request matching `match` is made, then lets that request through. */
function interceptFetch(match: (url: string, init?: RequestInit) => boolean, during: () => Promise<unknown>): () => void {
    const original = globalThis.fetch;
    let fired = false;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
        if (!fired && match(String(input), init)) {
            fired = true;
            await during();
        }
        return original(input, init);
    }) as typeof fetch;
    return () => { globalThis.fetch = original; };
}

test("a mode change made while submit is in flight survives its save", async () => {
    const f = await open();
    const c = await gitCheckout(f, "repo");
    await c.connector.connect(f.url, f.projectId);
    await c.connector.setSessionSyncMode("auto");
    const restore = interceptFetch((url, init) => url.endsWith("/revisions") && init?.method === "POST", () => c.connector.setSessionSyncMode("off"));
    try {
        const revision = await c.connector.submit("one");
        const stored = await c.connector.binding();
        expect(stored.sessionSync).toBe("off");
        expect(stored.lastRevisionId).toBe(revision.id);
    } finally { restore(); }
});

test("a mode change made while connect is in flight survives its save", async () => {
    const f = await open();
    await f.connector.setSessionSyncMode("auto");
    const restore = interceptFetch(url => url.endsWith(`/projects/${f.projectId}`), () => f.connector.setSessionSyncMode("off"));
    try {
        await new HubConnector(f.options).connect(f.url, f.projectId);
        expect(await f.connector.sessionSyncMode()).toBe("off");
        const [trusted, mirror] = await f.copies();
        expect(mirror).toEqual(trusted);
    } finally { restore(); }
});

test("a mode change made while pull --apply is in flight survives its save", async () => {
    const f = await open();
    const c = await gitCheckout(f, "repo");
    await c.connector.connect(f.url, f.projectId);
    const revision = await c.connector.submit("one");
    await writeFile(join(c.root, "file.txt"), "two");
    await git(c.root, "commit", "-am", "second");
    await c.connector.setSessionSyncMode("auto");
    const restore = interceptFetch(url => url.endsWith(`/revisions/${revision.id}`), () => c.connector.setSessionSyncMode("off"));
    try {
        await c.connector.pull(revision.id, true);
        const stored = await c.connector.binding();
        expect(stored.sessionSync).toBe("off");
        expect(stored.lastAppliedRevisionId).toBe(revision.id);
    } finally { restore(); }
});

test("a stored token variable name that is not a name refuses manual and auto and sets nothing", async () => {
    const f = await open();
    const bad = { ...await f.connector.binding(), tokenEnv: "BAD NAME\u001b[31m" };
    const dir = join(f.xdg, "keryx", "hub", "bindings");
    const { readdir } = await import("node:fs/promises");
    const [file] = await readdir(dir);
    await writeFile(join(dir, file!), JSON.stringify(bad));
    for (const mode of ["manual", "auto"])
        await expect(hubCommand(["session-sync", mode])).rejects.toThrow("reconnect with keryx hub connect --token-env <NAME>");
    expect(printed).toEqual([]);
    expect((await f.connector.binding()).sessionSync).toBeUndefined();
    await hubCommand(["session-sync", "off"]);
    expect(printed).toEqual(["Session sync: off"]);
});

test("the token variable helpers accept names only", () => {
    expect(DEFAULT_HUB_TOKEN_ENV).toBe("KERYX_HUB_TOKEN");
    for (const ok of ["KERYX_HUB_TOKEN", "_a1", "a"]) expect(isEnvName(ok)).toBe(true);
    for (const bad of ["", "1A", "A-B", "A B", "A\n", undefined, 3, null]) expect(isEnvName(bad)).toBe(false);
});

/** The trusted binding file of the fixture's checkout; its lock is the same path with `.lock`. */
async function trustedPath(f: Fixture): Promise<string> {
    const dir = join(f.xdg, "keryx", "hub", "bindings");
    const { readdir } = await import("node:fs/promises");
    const [file] = (await readdir(dir)).filter(name => name.endsWith(".json"));
    return join(dir, file!);
}

test("a binding write waits for the write another process is in the middle of, and both fields survive", async () => {
    const f = await open();
    const trusted = await trustedPath(f);
    let pending!: Promise<HubBinding>;
    // The other process: it has read the binding, holds the lock, and writes its field before it lets go.
    await withFileLock(`${trusted}.lock`, async () => {
        const read = await f.connector.binding();
        pending = f.connector.setSessionSyncMode("auto");
        await Bun.sleep(150);
        expect((await f.connector.binding()).sessionSync).toBeUndefined();
        const written = JSON.stringify({ ...read, lastRevisionId: "revision-of-the-other-process" });
        await writeFile(trusted, written);
        await writeFile(f.mirror(), written);
    });
    await pending;
    const [stored, mirror] = await f.copies();
    expect(stored.sessionSync).toBe("auto");
    expect(stored.lastRevisionId).toBe("revision-of-the-other-process");
    expect(mirror).toEqual(stored);
});

test("connect waits for the same lock before its save and keeps a field written meanwhile", async () => {
    const f = await open();
    const trusted = await trustedPath(f);
    let pending!: Promise<HubBinding>;
    await withFileLock(`${trusted}.lock`, async () => {
        const read = await f.connector.binding();
        pending = new HubConnector(f.options).connect(f.url, f.projectId);
        await Bun.sleep(300);
        const written = JSON.stringify({ ...read, sessionSync: "manual", lastAppliedRevisionId: "applied-meanwhile" });
        await writeFile(trusted, written);
        await writeFile(f.mirror(), written);
    });
    const connected = await pending;
    expect(connected.sessionSync).toBe("manual");
    expect((await f.connector.binding()).lastAppliedRevisionId).toBe("applied-meanwhile");
});

test("a binding another process holds for the whole wait is not written, and the refusal says to try again", async () => {
    const f = await open();
    const trusted = await trustedPath(f);
    const impatient = new HubConnector({ ...f.options, bindingLock: { waitMs: 50 } });
    await withFileLock(`${trusted}.lock`, async () => {
        await expect(impatient.setSessionSyncMode("auto")).rejects.toThrow("try again");
    });
    expect((await f.connector.binding()).sessionSync).toBeUndefined();
});

test("re-connecting keeps the revisions and the token variable unless --token-env names another", async () => {
    const f = await open();
    const trusted = await trustedPath(f);
    const before = await f.connector.binding();
    const withRevisions = JSON.stringify({ ...before, lastRevisionId: "submitted", lastAppliedRevisionId: "applied" });
    await writeFile(trusted, withRevisions);
    const { tokenEnv: _named, ...unnamed } = f.options;
    const again = await new HubConnector(unnamed).connect(f.url, f.projectId);
    expect(again).toMatchObject({ checkoutId: before.checkoutId, tokenEnv: "TEAM_SYNC_TOKEN", lastRevisionId: "submitted", lastAppliedRevisionId: "applied" });
    const renamed = await new HubConnector({ ...f.options, tokenEnv: "OTHER_TOKEN" }).connect(f.url, f.projectId);
    expect(renamed).toMatchObject({ tokenEnv: "OTHER_TOKEN", lastRevisionId: "submitted" });
});

test("connect refuses a --token-env value that is not a variable name, names the flag and stores nothing", async () => {
    const f = await open();
    const before = await f.copies();
    await expect(new HubConnector({ ...f.options, tokenEnv: "MY-HUB-TOKEN" }).connect(f.url, f.projectId)).rejects.toThrow("Invalid --token-env");
    expect(await f.copies()).toEqual(before);
});

/** The trusted binding file that holds the given binding: a fixture with a second checkout has more than one. */
async function trustedPathOf(f: Fixture, binding: HubBinding): Promise<string> {
    const dir = join(f.xdg, "keryx", "hub", "bindings");
    const { readdir } = await import("node:fs/promises");
    for (const name of (await readdir(dir)).filter(file => file.endsWith(".json")))
        if ((JSON.parse(await readFile(join(dir, name), "utf8")) as HubBinding).checkoutId === binding.checkoutId) return join(dir, name);
    throw new Error("no trusted binding for this checkout");
}

test("pull --apply on a binding another process holds is refused before any file is touched, and applies once the binding is free", async () => {
    const f = await open();
    const c = await gitCheckout(f, "repo");
    await c.connector.connect(f.url, f.projectId);
    const revision = await c.connector.submit("one");
    await writeFile(join(c.root, "file.txt"), "two");
    await git(c.root, "commit", "-am", "second");
    const trusted = await trustedPathOf(f, await c.connector.binding());
    const impatient = new HubConnector({ ...f.options, cwd: c.root, bindingLock: { waitMs: 50 } });
    const { readdir } = await import("node:fs/promises");
    await withFileLock(`${trusted}.lock`, async () => {
        const refused = await impatient.pull(revision.id, true).then(() => undefined, (error: Error) => error.message);
        expect(refused).toContain("try again");
        // Not the report of a half-applied pull: nothing was applied, so there is nothing to recover.
        expect(refused).not.toContain("Pull interrupted");
    });
    expect(await readFile(join(c.root, "file.txt"), "utf8")).toBe("two");
    expect(await readdir(join(c.root, ".git", "hub-checkpoints")).catch(() => [])).toEqual([]);
    expect((await c.connector.binding()).lastAppliedRevisionId).toBeUndefined();
    expect((await impatient.pull(revision.id, true)).applied).toBe(true);
    expect(await readFile(join(c.root, "file.txt"), "utf8")).toBe("one");
    expect((await c.connector.binding()).lastAppliedRevisionId).toBe(revision.id);
});

test("a submit whose binding write was refused keeps its revision: the next submit is compared with it, and the binding records it", async () => {
    const f = await open();
    const c = await gitCheckout(f, "repo");
    await c.connector.connect(f.url, f.projectId);
    const trusted = await trustedPathOf(f, await c.connector.binding());
    const impatient = new HubConnector({ ...f.options, cwd: c.root, bindingLock: { waitMs: 50 } });
    let first: Awaited<ReturnType<HubConnector["submit"]>> | undefined;
    // Another process holds the binding for longer than the submit waits. The revision is on the Hub by then.
    await withFileLock(`${trusted}.lock`, async () => {
        first = await impatient.submit("one");
    });
    // The binding file was not written, and nothing is lost: the revision is kept beside it and every read sees it.
    expect((JSON.parse(await readFile(trusted, "utf8")) as HubBinding).lastRevisionId).toBeUndefined();
    expect((await c.connector.binding()).lastRevisionId).toBe(first!.id);

    await writeFile(join(c.root, "file.txt"), "two");
    const second = await c.connector.submit("two");
    expect(second.baseRevisionId).toBe(first!.id);
    // The next write of the binding folded the kept value in and removed the file beside it.
    expect((JSON.parse(await readFile(trusted, "utf8")) as HubBinding).lastRevisionId).toBe(second.id);
    expect(await readFile(`${trusted}.pending`, "utf8").catch(() => "absent")).toBe("absent");
});

test("a revision kept beside the binding is folded into it by the next write of any other field", async () => {
    const f = await open();
    const trusted = await trustedPath(f);
    await writeFile(`${trusted}.pending`, JSON.stringify({ lastRevisionId: "posted-while-busy", lastAppliedRevisionId: "applied-while-busy" }));
    expect(await f.connector.binding()).toMatchObject({ lastRevisionId: "posted-while-busy", lastAppliedRevisionId: "applied-while-busy" });
    await f.connector.setSessionSyncMode("manual");
    const [stored, mirror] = await f.copies();
    expect(JSON.parse(await readFile(trusted, "utf8"))).toMatchObject({ sessionSync: "manual", lastRevisionId: "posted-while-busy", lastAppliedRevisionId: "applied-while-busy" });
    expect(mirror).toEqual(stored);
    expect(await readFile(`${trusted}.pending`, "utf8").catch(() => "absent")).toBe("absent");
});

test("two keryx processes that change different binding fields of one checkout through the connector lose neither change", async () => {
    const f = await open();
    const rounds = 15;
    const script = (body: string) => `
        const { HubConnector } = await import(${JSON.stringify(join(import.meta.dir, "connector.ts"))});
        const options = ${JSON.stringify(f.options)};
        for (let round = 0; round < ${rounds}; round++) { ${body} }`;
    const env = { ...process.env, XDG_CONFIG_HOME: f.xdg };
    const children = [
        script(`await new HubConnector(options).setSessionSyncMode(round === ${rounds - 1} ? "auto" : "manual");`),
        script(`await new HubConnector({ ...options, tokenEnv: "OTHER_TOKEN_" + round }).connect(${JSON.stringify(f.url)}, ${JSON.stringify(f.projectId)});`),
    ].map(source => Bun.spawn([process.execPath, "-e", source], { cwd: f.cwd, env, stderr: "inherit" }));
    expect(await Promise.all(children.map(child => child.exited))).toEqual([0, 0]);
    const [trusted, mirror] = await f.copies();
    expect(mirror).toEqual(trusted);
    expect(trusted).toMatchObject({ sessionSync: "auto", tokenEnv: `OTHER_TOKEN_${rounds - 1}`, projectId: f.projectId });
}, 60_000);

test("a process whose binding lock was taken over while it was paused writes nothing and says to try again", async () => {
    const f = await open();
    const trusted = await trustedPath(f);
    const before = await f.copies();
    const successor = JSON.stringify({ owner: "successor", pid: process.pid });
    const fs = await import("node:fs/promises");
    const real = fs.readFile;
    let taken = false;
    // The pause: between the read of the binding and its write, another process judges the lock stale and takes it.
    const paused = spyOn(fs, "readFile").mockImplementation((async (...args: Parameters<typeof real>) => {
        if (args[0] === trusted && !taken && await real(`${trusted}.lock`, "utf8").then(() => true, () => false)) {
            taken = true;
            await writeFile(`${trusted}.lock`, successor);
        }
        return real(...args);
    }) as typeof real);
    try {
        await expect(f.connector.setSessionSyncMode("manual")).rejects.toBeInstanceOf(FileLockLostError);
    }
    finally { paused.mockRestore(); }
    expect(taken).toBe(true);
    // Neither copy was written, and the successor's lock is still its own.
    expect(await f.copies()).toEqual(before);
    expect(await readFile(`${trusted}.lock`, "utf8")).toBe(successor);
    await rm(`${trusted}.lock`);
    await f.connector.setSessionSyncMode("manual");
    expect((await f.connector.binding()).sessionSync).toBe("manual");
});

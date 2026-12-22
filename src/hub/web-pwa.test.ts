/** Install assets of the Hub web application: static routes, and the SHIPPED service worker
 * (the `/sw.js` body the Hub serves) evaluated in a simulated worker scope: stub caches and
 * clients, and a stub network that answers with the embedded bytes of each asset. */
import { describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHubApplication } from "./server";
import { webAssets } from "./web";

type Handler = (event: Record<string, unknown>) => void;
interface StubResponse { ok: boolean; redirected: boolean; type: string; tag: string; clone(): { arrayBuffer(): Promise<ArrayBuffer> } }
interface StubRequest { method: string; url: string; mode: string; headers: { get(name: string): string | null } }
type Shell = Array<[path: string, digest: string]>;

const ORIGIN = "https://hub.example";
const PRIVATE_PATHS = ["/hub/v1/leak.js", "/hub/v2/leak.js", "/api", "/api/leak.js", "/mcp", "/mcp/leak.js", "/healthz", "/healthz/leak.js"];
const template = readFileSync(resolve(import.meta.dir, "../../apps/hub-web/public/sw.js"), "utf8");
const shipped = webAssets["/sw.js"]!.body;

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const text = (value: string) => new Uint8Array(Buffer.from(value, "utf8"));
/** The bytes the Hub answers with for an embedded path. */
function servedBytes(path: string): Uint8Array {
  const asset = webAssets[path];
  if (!asset) throw new Error("not an embedded asset: " + path);
  return new Uint8Array(Buffer.from(asset.body, asset.encoding === "base64" ? "base64" : "utf8"));
}
/** The one line of the shipped script that assigns `name`, as the JSON it holds. */
function shippedLiteral<T>(name: string): T {
  const lines = shipped.split("\n").filter((line) => line.startsWith(`const ${name} = `) && line.endsWith(";"));
  if (lines.length !== 1) throw new Error(`the shipped worker must assign ${name} on exactly one line`);
  return JSON.parse(lines[0]!.slice(`const ${name} = `.length, -1)) as T;
}
const SHELL = shippedLiteral<Shell>("SHELL");
const CACHE = shippedLiteral<string>("CACHE_NAME");
const PATHS = SHELL.map(([path]) => path);
const SCRIPT = PATHS.find((path) => path.endsWith(".js"))!;
const STYLE = PATHS.find((path) => path.endsWith(".css"))!;
const ICON = "/icon-192.png";

/** The shipped script with another shell or cache name. Only those two literals differ: every statement that runs is the shipped one. */
function variant(shell: Shell, cacheName: string = CACHE): string {
  return shipped
    .replace(`const SHELL = ${JSON.stringify(SHELL)};`, () => `const SHELL = ${JSON.stringify(shell)};`)
    .replace(`const CACHE_NAME = ${JSON.stringify(CACHE)};`, () => `const CACHE_NAME = ${JSON.stringify(cacheName)};`);
}
const response = (path: string, overrides: Partial<StubResponse> = {}, body?: Uint8Array): StubResponse => ({
  ok: true, redirected: false, type: "basic", tag: "network:" + path,
  clone: () => ({ arrayBuffer: async () => { const bytes = body ?? servedBytes(new URL(path, ORIGIN).pathname); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer; } }),
  ...overrides,
});
const request = (path: string, init: { method?: string; mode?: string; upgrade?: string; origin?: string } = {}): StubRequest => ({
  method: init.method ?? "GET", url: (init.origin ?? ORIGIN) + path, mode: init.mode ?? "no-cors",
  headers: { get: (name) => (name.toLowerCase() === "upgrade" ? (init.upgrade ?? null) : null) },
});

/** Evaluates a worker script in a simulated scope and returns its listeners plus every recorded side effect. */
function scope(script: string, options: { network?: (path: string) => StubResponse | Error | Promise<StubResponse>; existing?: Record<string, Map<string, StubResponse>>; connection?: () => Promise<void> } = {}) {
  const listeners: Record<string, Handler> = {};
  const stores = new Map<string, Map<string, StubResponse>>(Object.entries(options.existing ?? {}));
  const writes: Array<{ cache: string; key: string }> = [];
  const deleted: string[] = [];
  const fetched: string[] = [];
  const inits: unknown[] = [];
  const state = { claimed: false, skipped: false };
  const cacheApi = {
    open: async (name: string) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return {
        put: async (key: string, value: StubResponse) => { writes.push({ cache: name, key }); store.set(key, value); },
        add: async () => { throw new Error("cache.add is not allowed"); },
        addAll: async () => { throw new Error("cache.addAll is not allowed"); },
        match: async (key: string) => store.get(key),
      };
    },
    keys: async () => [...stores.keys()],
    delete: async (name: string) => { deleted.push(name); return stores.delete(name); },
  };
  const networkFetch = async (input: string | StubRequest, init?: unknown) => {
    const url = typeof input === "string" ? input : input.url;
    const path = url.startsWith(ORIGIN) ? url.slice(ORIGIN.length) : url;
    fetched.push(path); inits.push(init);
    await options.connection?.();
    const answer = await (options.network ?? ((p: string) => response(p)))(path);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: Handler) => { listeners[type] = handler; },
    skipWaiting: async () => { state.skipped = true; },
    clients: { claim: async () => { state.claimed = true; } },
  };
  new Function("self", "caches", "fetch", "URL", "crypto", script)(self, cacheApi, networkFetch, URL, crypto);
  const run = async (type: string, extra: Record<string, unknown> = {}) => {
    const pending: Array<Promise<unknown>> = [];
    let answered: Promise<unknown> | undefined;
    listeners[type]!({ ...extra, waitUntil: (value: Promise<unknown>) => { pending.push(value); }, respondWith: (value: Promise<unknown>) => { answered = value; } });
    await Promise.all(pending);
    return answered;
  };
  const fetchEvent = async (req: StubRequest) => {
    fetched.length = 0; inits.length = 0;
    const answered = await run("fetch", { request: req });
    return { answered: answered !== undefined, value: answered === undefined ? undefined : (await answered) as StubResponse };
  };
  return { run, fetchEvent, stores, writes, deleted, fetched, inits, state };
}

describe("static routes (AC1)", () => {
  test("the manifest, icons and worker script are embedded with exact content types", () => {
    expect(webAssets["/manifest.webmanifest"]?.contentType).toBe("application/manifest+json");
    expect(webAssets["/sw.js"]?.contentType).toBe("text/javascript; charset=utf-8");
    for (const icon of ["/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png"]) expect(webAssets[icon]?.contentType).toBe("image/png");
  });
  test("the manifest names the application, starts at the root in standalone mode and lists 192 and 512 px icons that exist", () => {
    const manifest = JSON.parse(webAssets["/manifest.webmanifest"]!.body) as { name: string; start_url: string; display: string; icons: Array<{ src: string; sizes: string; type: string }> };
    expect(manifest.name).toBeTruthy(); expect(manifest.start_url).toBe("/"); expect(manifest.display).toBe("standalone");
    const sizes = manifest.icons.map((icon) => icon.sizes);
    expect(sizes).toContain("192x192"); expect(sizes).toContain("512x512");
    for (const icon of manifest.icons) { expect(icon.type).toBe("image/png"); expect(webAssets[icon.src]).toBeDefined(); }
  });
  test("the application page links the manifest with credentials, so an access proxy in front of the Hub answers it, and the touch icon", () => {
    const html = webAssets["/"]!.body;
    // Without the attribute a browser fetches the manifest without cookies, and a proxy that requires a sign-in answers with its sign-in page.
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials"'); expect(html).toContain('rel="apple-touch-icon" href="/apple-touch-icon.png"');
  });
  test("the server answers each install asset with its exact bytes, the security headers, and refuses other methods and unknown paths", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-pwa-assets-"));
    const app = createHubApplication({ dataDir: dir, operatorToken: randomBytes(32).toString("hex"), agentToken: randomBytes(32).toString("hex") });
    try {
      for (const path of ["/manifest.webmanifest", "/sw.js", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png"]) {
        const asset = webAssets[path]!;
        const result = await app.fetch(new Request(ORIGIN + path));
        expect(result.status).toBe(200); expect(result.headers.get("content-type")).toBe(asset.contentType);
        expect(result.headers.get("cache-control")).toBe("no-store"); expect(result.headers.get("x-content-type-options")).toBe("nosniff");
        expect(result.headers.get("content-security-policy")).toContain("default-src 'self'");
        const bytes = new Uint8Array(await result.arrayBuffer());
        expect(Buffer.from(bytes).equals(Buffer.from(servedBytes(path)))).toBe(true);
        if (path.endsWith(".png")) expect(Buffer.from(bytes).subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
        for (const method of ["POST", "PUT", "DELETE"]) expect((await app.fetch(new Request(ORIGIN + path, { method }))).status).toBe(404);
      }
      expect((await app.fetch(new Request(ORIGIN + "/icon-999.png"))).status).toBe(404);
      expect((await app.fetch(new Request(ORIGIN + "/sw.js.map"))).status).toBe(404);
    } finally { app.close(); rmSync(dir, { recursive: true, force: true }); }
  });
  test("the shipped worker script has its placeholders replaced, and its shell is every other embedded path with the digest of the bytes served there", () => {
    expect(template).toContain('"__CACHE_NAME__"'); expect(template).toContain('"__SHELL_ASSETS__"');
    expect(shipped).not.toContain("__CACHE_NAME__"); expect(shipped).not.toContain("__SHELL_ASSETS__");
    const expected = Object.keys(webAssets).filter((path) => path !== "/sw.js").sort().map((path) => [path, sha256(servedBytes(path))]);
    expect(SHELL).toEqual(expected as Shell);
    expect(PATHS).toContain("/"); expect(PATHS).toContain(ICON); expect(PATHS).not.toContain("/sw.js");
    expect(CACHE).toMatch(/^keryx-hub-shell-[0-9a-f]{16}$/);
  });
  test("the shipped worker installs from the answers of the Hub itself", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hub-pwa-install-"));
    const app = createHubApplication({ dataDir: dir, operatorToken: randomBytes(32).toString("hex"), agentToken: randomBytes(32).toString("hex") });
    try {
      const worker = scope(shipped, { network: async (path) => {
        const answer = await app.fetch(new Request(ORIGIN + path));
        // A response built in a test is not typed "basic" as a browser types the page's own; every other field is the Hub's.
        return { ok: answer.ok, redirected: answer.redirected, type: "basic", tag: "hub:" + path, clone: () => answer.clone() };
      } });
      await worker.run("install");
      expect(worker.writes.map((write) => write.key).sort()).toEqual(PATHS.slice().sort());
    } finally { app.close(); rmSync(dir, { recursive: true, force: true }); }
  });
});

describe("shipped service worker: install and policy (AC2)", () => {
  test("install fetches every shell path without the HTTP cache, stores exactly those paths in the one named cache and takes over at once", async () => {
    const worker = scope(shipped);
    await worker.run("install");
    expect(worker.fetched.slice().sort()).toEqual(PATHS.slice().sort());
    expect(worker.inits).toHaveLength(PATHS.length);
    for (const init of worker.inits) expect(init).toEqual({ cache: "no-store" });
    expect(worker.writes.map((write) => write.key).sort()).toEqual(PATHS.slice().sort());
    expect(new Set(worker.writes.map((write) => write.cache))).toEqual(new Set([CACHE]));
    expect(worker.state.skipped).toBe(true);
  });
  test("a failed install does not take over", async () => {
    const worker = scope(shipped, { network: (path) => response(path, path === "/" ? { ok: false } : {}) });
    await expect(worker.run("install")).rejects.toThrow(); expect(worker.state.skipped).toBe(false);
  });
  test("install completes when the browser has fewer connections than shell assets and a connection is held until its body is read", async () => {
    // A browser opens a few connections per origin, and an unread response body keeps its connection.
    expect(PATHS.length).toBeGreaterThan(2);
    let free = 2;
    const queue: Array<() => void> = [];
    const acquire = () => new Promise<void>((granted) => { if (free > 0) { free--; granted(); } else queue.push(granted); });
    const release = () => { const next = queue.shift(); if (next) next(); else free++; };
    const worker = scope(shipped, { connection: acquire, network: (path) => { const answer = response(path); return { ...answer, clone: () => ({ arrayBuffer: async () => { release(); return answer.clone().arrayBuffer(); } }) }; } });
    // The timer is only the verdict on an install that never settles; a passing run does not wait for it.
    const outcome = await Promise.race([worker.run("install").then(() => "installed"), new Promise<string>((resolve) => setTimeout(() => resolve("stalled"), 500))]);
    expect(outcome).toBe("installed");
    expect(worker.writes.map((write) => write.key).sort()).toEqual(PATHS.slice().sort());
  });
  test("a redirected response is not stored and the install fails", async () => {
    const worker = scope(shipped, { network: (path) => response(path, path === "/" ? { redirected: true } : {}) });
    await expect(worker.run("install")).rejects.toThrow(); expect(worker.writes).toEqual([]);
  });
  test("a non-OK response is not stored and the install fails", async () => {
    const worker = scope(shipped, { network: (path) => response(path, path === SCRIPT ? { ok: false } : {}) });
    await expect(worker.run("install")).rejects.toThrow(); expect(worker.writes).toEqual([]);
  });
  test("a cross-origin-typed (opaque) response is not stored", async () => {
    const worker = scope(shipped, { network: (path) => response(path, { type: "opaque" }) });
    await expect(worker.run("install")).rejects.toThrow(); expect(worker.writes).toEqual([]);
  });
  test("a failed install fetch stores nothing", async () => {
    const worker = scope(shipped, { network: (path) => (path === ICON ? new Error("offline") : response(path)) });
    await expect(worker.run("install")).rejects.toThrow(); expect(worker.writes).toEqual([]);
  });
  const signInPage = text("<!doctype html><title>Sign in</title><form method=post></form>");
  const otherContent: Array<[string, string, Uint8Array]> = [
    ["another page at / with status 200 (the sign-in page of an access proxy)", "/", signInPage],
    ["a page answered for a script with status 200", SCRIPT, signInPage],
    ["a stylesheet of another build", STYLE, text("body{color:red}")],
    ["an empty body for an icon", ICON, new Uint8Array(0)],
    ["the page with one byte appended", "/", new Uint8Array([...servedBytes("/"), 0x0a])],
  ];
  for (const [label, target, body] of otherContent) {
    test(`content that is not the content of this build (${label}) refuses the whole install and nothing is stored`, async () => {
      const worker = scope(shipped, { network: (path) => (path === target ? response(path, {}, body) : response(path)) });
      await expect(worker.run("install")).rejects.toThrow(/content differs/); expect(worker.writes).toEqual([]); expect(worker.state.skipped).toBe(false);
    });
  }
  for (const privatePath of PRIVATE_PATHS) {
    test(`a shell that names the private path ${privatePath} refuses the install before any request, stores nothing, and the path is never answered`, async () => {
      const body = text("leak");
      const worker = scope(variant([...SHELL, [privatePath, sha256(body)]]), { network: (path) => (path === privatePath ? response(path, {}, body) : response(path)) });
      await expect(worker.run("install")).rejects.toThrow(/private/);
      expect(worker.writes).toEqual([]); expect(worker.fetched).toEqual([]); expect(worker.state.skipped).toBe(false);
      const result = await worker.fetchEvent(request(privatePath));
      expect(result.answered).toBe(false); expect(worker.fetched).toEqual([]);
    });
  }
  test("the same shell with an ordinary extra path installs: the refusal above is about the prefix", async () => {
    const body = text("export {}");
    const worker = scope(variant([...SHELL, ["/hubcap.js", sha256(body)]]), { network: (path) => (path === "/hubcap.js" ? response(path, {}, body) : response(path)) });
    await worker.run("install");
    expect(worker.writes.map((write) => write.key)).toContain("/hubcap.js");
  });

  async function installed() {
    const worker = scope(shipped); await worker.run("install");
    const before = worker.writes.length; return { worker, before };
  }
  const neverAnswered: Array<[string, StubRequest]> = [
    ["a /hub/ request", request("/hub/v1/session")], ["a /hub/ remote request", request("/hub/v2/machines")], ["an /api request", request("/api/sessions")],
    ["an /mcp request", request("/mcp")], ["a /healthz request", request("/healthz")],
    ["a WebSocket upgrade of a shell path", request("/", { upgrade: "websocket" })], ["a WebSocket upgrade of a shell path in mixed case", request("/", { upgrade: "WebSocket" })],
    ["a WebSocket upgrade under /hub/", request("/hub/v2/stream", { upgrade: "WebSocket" })],
    ["a POST to a shell path", request("/", { method: "POST" })], ["a PUT to a shell path", request(SCRIPT, { method: "PUT" })], ["a DELETE", request(STYLE, { method: "DELETE" })],
    ["a cross-origin request for a shell path", request(SCRIPT, { origin: "https://elsewhere.example" })],
    ["a path outside the shell list", request("/other.js")], ["an unknown path", request("/arbitrary/file")], ["the worker script itself", request("/sw.js")],
  ];
  for (const [label, req] of neverAnswered) {
    test(`${label} is never answered and never written to a cache`, async () => {
      const { worker, before } = await installed();
      const result = await worker.fetchEvent(req);
      expect(result.answered).toBe(false); expect(worker.writes.length).toBe(before); expect(worker.fetched).toEqual([]);
    });
  }
  test("a shell asset request is answered from the cache, else the network, and writes nothing", async () => {
    const { worker, before } = await installed();
    const hit = await worker.fetchEvent(request(SCRIPT)); expect(hit.answered).toBe(true); expect(hit.value?.tag).toBe("network:" + SCRIPT); expect(worker.fetched).toEqual([]);
    worker.stores.get(CACHE)!.delete(STYLE);
    const miss = await worker.fetchEvent(request(STYLE)); expect(miss.answered).toBe(true); expect(worker.fetched).toEqual([STYLE]); expect(worker.writes.length).toBe(before);
  });
  test("the worker never calls cache.add or cache.addAll and only the install handler writes", async () => {
    expect(shipped).not.toMatch(/cache\.(?:add|addAll)\(/); expect(shipped.match(/\.put\(/g)?.length).toBe(1);
    const { worker, before } = await installed();
    await worker.run("activate");
    for (const req of [request("/", { mode: "navigate" }), request(SCRIPT), request("/hub/v1/x"), request("/other")]) await worker.fetchEvent(req);
    expect(worker.writes.length).toBe(before);
  });
});

describe("shipped service worker: updates and page loads (AC3)", () => {
  test("a navigation to the root takes the page from the network when it is online, with any query", async () => {
    const worker = scope(shipped); await worker.run("install");
    worker.stores.get(CACHE)!.set("/", response("/", { tag: "cached-page" }));
    const plain = await worker.fetchEvent(request("/", { mode: "navigate" })); expect(plain.value?.tag).toBe("network:/"); expect(worker.fetched).toEqual(["/"]);
    const query = await worker.fetchEvent(request("/?project=p&view=flows", { mode: "navigate" })); expect(query.value?.tag).toBe("network:/?project=p&view=flows"); expect(worker.fetched).toEqual(["/?project=p&view=flows"]);
  });
  test("a non-OK network answer to a navigation is returned as is, not replaced by the cache", async () => {
    const worker = scope(shipped, { network: (path) => response(path, path === "/" ? { ok: false, tag: "server-error" } : {}) });
    worker.stores.set(CACHE, new Map([["/", response("/", { tag: "cached-page" })]]));
    const result = await worker.fetchEvent(request("/", { mode: "navigate" })); expect(result.value?.tag).toBe("server-error");
  });
  test("the cached page is used only when the network fails", async () => {
    const worker = scope(shipped, { network: () => new Error("offline") });
    worker.stores.set(CACHE, new Map([["/", response("/", { tag: "cached-page" })]]));
    const result = await worker.fetchEvent(request("/?project=p", { mode: "navigate" })); expect(result.value?.tag).toBe("cached-page");
  });
  test("offline with nothing cached the navigation fails with the network's own error, like without a worker", async () => {
    const offline = new TypeError("Failed to fetch");
    const worker = scope(shipped, { network: () => offline });
    const failure = await worker.fetchEvent(request("/", { mode: "navigate" })).then(() => undefined, (error: unknown) => error);
    expect(failure).toBe(offline);
  });
  test("activation deletes every cache of an earlier build, keeps the current one and claims clients", async () => {
    const worker = scope(shipped, { existing: { "keryx-hub-shell-old": new Map(), "keryx-hub-shell-older": new Map(), [CACHE]: new Map([["/", response("/")]]) } });
    await worker.run("activate");
    expect(worker.deleted.sort()).toEqual(["keryx-hub-shell-old", "keryx-hub-shell-older"]); expect([...worker.stores.keys()]).toEqual([CACHE]); expect(worker.state.claimed).toBe(true);
  });
  test("two builds with different shells keep different caches: the new worker installs its own and removes the old one", async () => {
    const oldWorker = scope(shipped); await oldWorker.run("install");
    const extra = text("export const extra = 1;");
    const next = scope(variant([...SHELL, ["/extra.js", sha256(extra)]], "keryx-hub-shell-next"), { existing: Object.fromEntries(oldWorker.stores), network: (path) => (path === "/extra.js" ? response(path, {}, extra) : response(path)) });
    await next.run("install"); await next.run("activate");
    expect([...next.stores.keys()]).toEqual(["keryx-hub-shell-next"]); expect(next.stores.get("keryx-hub-shell-next")?.has("/extra.js")).toBe(true);
  });
});

/** Install assets of the Hub web application: static routes, and the SHIPPED service worker
 * evaluated in a simulated worker scope (stub caches, fetch and clients). */
import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createHubApplication } from "./server";
import { webAssets } from "./web";

type Handler = (event: Record<string, unknown>) => void;
interface StubResponse { ok: boolean; redirected: boolean; type: string; headers: { get(name: string): string | null }; tag: string; clone(): { arrayBuffer(): Promise<ArrayBuffer> } }
interface StubRequest { method: string; url: string; mode: string; headers: { get(name: string): string | null }; tag?: string }

const ORIGIN = "https://hub.example";
const template = readFileSync(resolve(import.meta.dir, "../../apps/hub-web/public/sw.js"), "utf8");
const CONTENT_TYPES: Record<string, string> = { "/": "text/html; charset=utf-8", "/app.js": "text/javascript; charset=utf-8", "/extra.js": "text/javascript; charset=utf-8", "/app.css": "text/css; charset=utf-8", "/icon-192.png": "image/png", "/manifest.webmanifest": "application/manifest+json" };
const SHELL = ["/", "/app.js", "/app.css", "/icon-192.png", "/manifest.webmanifest"];

function build(shell: string[], cacheName: string): string {
  return template.replace('"__CACHE_NAME__"', JSON.stringify(cacheName)).replace('"__SHELL_PATHS__"', JSON.stringify(shell));
}
const response = (path: string, overrides: Partial<StubResponse> = {}): StubResponse => ({
  ok: true, redirected: false, type: "basic", tag: "network:" + path,
  headers: { get: (name) => (name.toLowerCase() === "content-type" ? (CONTENT_TYPES[path] ?? "text/plain") : null) },
  clone: () => ({ arrayBuffer: async () => new ArrayBuffer(0) }),
  ...overrides,
});
const request = (path: string, init: { method?: string; mode?: string; upgrade?: string; origin?: string } = {}): StubRequest => ({
  method: init.method ?? "GET", url: (init.origin ?? ORIGIN) + path, mode: init.mode ?? "no-cors",
  headers: { get: (name) => (name.toLowerCase() === "upgrade" ? (init.upgrade ?? null) : null) },
});

/** Evaluates a worker script in a simulated scope and returns its listeners plus every recorded side effect. */
function scope(script: string, options: { network?: (path: string) => StubResponse | Error; existing?: Record<string, Map<string, StubResponse>>; connection?: () => Promise<void> } = {}) {
  const listeners: Record<string, Handler> = {};
  const stores = new Map<string, Map<string, StubResponse>>(Object.entries(options.existing ?? {}));
  const writes: Array<{ cache: string; key: string }> = [];
  const deleted: string[] = [];
  const fetched: string[] = [];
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
  const networkFetch = async (input: string | StubRequest) => {
    const url = typeof input === "string" ? input : input.url;
    const path = url.startsWith(ORIGIN) ? url.slice(ORIGIN.length) : url;
    fetched.push(path);
    await options.connection?.();
    const answer = (options.network ?? ((p: string) => response(p)))(path);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: Handler) => { listeners[type] = handler; },
    skipWaiting: async () => { state.skipped = true; },
    clients: { claim: async () => { state.claimed = true; } },
  };
  new Function("self", "caches", "fetch", "URL", script)(self, cacheApi, networkFetch, URL);
  const run = async (type: string, extra: Record<string, unknown> = {}) => {
    const pending: Array<Promise<unknown>> = [];
    let answered: Promise<unknown> | undefined;
    listeners[type]!({ ...extra, waitUntil: (value: Promise<unknown>) => { pending.push(value); }, respondWith: (value: Promise<unknown>) => { answered = value; } });
    await Promise.all(pending);
    return answered;
  };
  const fetchEvent = async (req: StubRequest) => {
    fetched.length = 0;
    const answered = await run("fetch", { request: req });
    return { answered: answered !== undefined, value: answered === undefined ? undefined : (await answered) as StubResponse };
  };
  return { run, fetchEvent, stores, writes, deleted, fetched, state };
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
  test("the application page links the manifest and the touch icon", () => {
    const html = webAssets["/"]!.body;
    expect(html).toContain('rel="manifest" href="/manifest.webmanifest"'); expect(html).toContain('rel="apple-touch-icon" href="/apple-touch-icon.png"');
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
        const expected = (asset as { encoding?: string }).encoding === "base64" ? new Uint8Array(Buffer.from(asset.body, "base64")) : new TextEncoder().encode(asset.body);
        expect(Buffer.from(bytes).equals(Buffer.from(expected))).toBe(true);
        if (path.endsWith(".png")) expect(Buffer.from(bytes).subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
        for (const method of ["POST", "PUT", "DELETE"]) expect((await app.fetch(new Request(ORIGIN + path, { method }))).status).toBe(404);
      }
      expect((await app.fetch(new Request(ORIGIN + "/icon-999.png"))).status).toBe(404);
      expect((await app.fetch(new Request(ORIGIN + "/sw.js.map"))).status).toBe(404);
    } finally { app.close(); rmSync(dir, { recursive: true, force: true }); }
  });
  test("the shipped worker script has its placeholders replaced and lists the assets of this build", () => {
    const script = webAssets["/sw.js"]!.body;
    expect(script).not.toContain("__CACHE_NAME__"); expect(script).not.toContain("__SHELL_PATHS__");
    expect(script).not.toBe(template);
    for (const path of Object.keys(webAssets)) { if (path !== "/sw.js") expect(script).toContain(JSON.stringify(path)); }
    expect(script).not.toContain('"/sw.js"');
  });
});

describe("shipped service worker: install and policy (AC2)", () => {
  test("install fetches every shell path without the HTTP cache and stores exactly those paths in the one named cache", async () => {
    const worker = scope(build(SHELL, "keryx-hub-test"));
    await worker.run("install");
    expect(worker.fetched.slice().sort()).toEqual(SHELL.slice().sort());
    expect(worker.writes.map((write) => write.key).sort()).toEqual(SHELL.slice().sort());
    expect(new Set(worker.writes.map((write) => write.cache))).toEqual(new Set(["keryx-hub-test"]));
  });
  test("install completes when the browser has fewer connections than shell assets and a connection is held until its body is read", async () => {
    // A browser opens a few connections per origin, and an unread response body keeps its connection.
    let free = 2;
    const queue: Array<() => void> = [];
    const acquire = () => new Promise<void>((granted) => { if (free > 0) { free--; granted(); } else queue.push(granted); });
    const release = () => { const next = queue.shift(); if (next) next(); else free++; };
    const worker = scope(build(SHELL, "keryx-hub-test"), { connection: acquire, network: (path) => response(path, { clone: () => ({ arrayBuffer: async () => { release(); return new ArrayBuffer(0); } }) }) });
    // The timer is only the verdict on an install that never settles; a passing run does not wait for it.
    const outcome = await Promise.race([worker.run("install").then(() => "installed"), new Promise<string>((resolve) => setTimeout(() => resolve("stalled"), 500))]);
    expect(outcome).toBe("installed");
    expect(worker.writes.map((write) => write.key).sort()).toEqual(SHELL.slice().sort());
  });
  test("a redirected response is not stored and the install fails", async () => {
    const worker = scope(build(SHELL, "c"), { network: (path) => response(path, path === "/" ? { redirected: true } : {}) });
    await expect(worker.run("install")).rejects.toThrow(); expect(worker.writes).toEqual([]);
  });
  test("a non-OK response is not stored and the install fails", async () => {
    const worker = scope(build(SHELL, "c"), { network: (path) => response(path, path === "/app.js" ? { ok: false } : {}) });
    await expect(worker.run("install")).rejects.toThrow(); expect(worker.writes).toEqual([]);
  });
  test("a wrong-type response (an access proxy sign-in page for a script) is not stored and the install fails", async () => {
    const worker = scope(build(SHELL, "c"), { network: (path) => response(path, path === "/app.js" ? { headers: { get: () => "text/html; charset=utf-8" } } : {}) });
    await expect(worker.run("install")).rejects.toThrow(); expect(worker.writes).toEqual([]);
  });
  test("a cross-origin-typed (opaque) response is not stored", async () => {
    const worker = scope(build(SHELL, "c"), { network: (path) => response(path, { type: "opaque" }) });
    await expect(worker.run("install")).rejects.toThrow(); expect(worker.writes).toEqual([]);
  });
  test("a failed install fetch stores nothing", async () => {
    const worker = scope(build(SHELL, "c"), { network: (path) => (path === "/icon-192.png" ? new Error("offline") : response(path)) });
    await expect(worker.run("install")).rejects.toThrow(); expect(worker.writes).toEqual([]);
  });

  async function installed() {
    const worker = scope(build(SHELL, "keryx-hub-test")); await worker.run("install");
    const before = worker.writes.length; return { worker, before };
  }
  const neverAnswered: Array<[string, StubRequest]> = [
    ["a /hub/ request", request("/hub/v1/session")], ["a /hub/ remote request", request("/hub/v2/machines")], ["an /api request", request("/api/sessions")],
    ["an /mcp request", request("/mcp")], ["a /healthz request", request("/healthz")],
    ["a WebSocket upgrade", request("/", { upgrade: "websocket" })], ["a WebSocket upgrade under /hub/", request("/hub/v2/stream", { upgrade: "WebSocket" })],
    ["a POST to a shell path", request("/", { method: "POST" })], ["a PUT to a shell path", request("/app.js", { method: "PUT" })], ["a DELETE", request("/app.css", { method: "DELETE" })],
    ["a cross-origin request for a shell path", request("/app.js", { origin: "https://elsewhere.example" })],
    ["a path outside the shell list", request("/other.js")], ["an unknown path", request("/arbitrary/file")], ["the worker script itself", request("/sw.js")],
  ];
  for (const [label, req] of neverAnswered) {
    test(`${label} is never answered and never written to a cache`, async () => {
      const { worker, before } = await installed();
      const result = await worker.fetchEvent(req);
      expect(result.answered).toBe(false); expect(worker.writes.length).toBe(before); expect(worker.fetched).toEqual([]);
    });
  }
  test("even a shell list that wrongly named a private prefix would not make the worker answer it", async () => {
    const paths = ["/", "/hub/v1/leak.js", "/api/leak.js", "/mcp/leak.js", "/healthz"];
    const worker = scope(build(paths, "c"), { network: (path) => response(path, { headers: { get: () => (path === "/" ? "text/html" : "javascript") } }) });
    await worker.run("install");
    for (const path of paths.slice(1)) expect((await worker.fetchEvent(request(path))).answered).toBe(false);
  });
  test("a shell asset request is answered from the cache, else the network, and writes nothing", async () => {
    const { worker, before } = await installed();
    const hit = await worker.fetchEvent(request("/app.js")); expect(hit.answered).toBe(true); expect(hit.value?.tag).toBe("network:/app.js"); expect(worker.fetched).toEqual([]);
    worker.stores.get("keryx-hub-test")!.delete("/app.css");
    const miss = await worker.fetchEvent(request("/app.css")); expect(miss.answered).toBe(true); expect(worker.fetched).toEqual(["/app.css"]); expect(worker.writes.length).toBe(before);
  });
  test("the worker never calls cache.add or cache.addAll and only the install handler writes", async () => {
    const script = build(SHELL, "c");
    expect(script).not.toMatch(/cache\.(?:add|addAll)\(/); expect(script.match(/\.put\(/g)?.length).toBe(1);
    const { worker, before } = await installed();
    await worker.run("activate");
    for (const req of [request("/", { mode: "navigate" }), request("/app.js"), request("/hub/v1/x"), request("/other")]) await worker.fetchEvent(req);
    expect(worker.writes.length).toBe(before);
  });
});

describe("shipped service worker: updates and page loads (AC3)", () => {
  test("a navigation to the root takes the page from the network when it is online, with any query", async () => {
    const worker = scope(build(SHELL, "keryx-hub-test")); await worker.run("install");
    worker.stores.get("keryx-hub-test")!.set("/", response("/", { tag: "cached-page" }));
    const plain = await worker.fetchEvent(request("/", { mode: "navigate" })); expect(plain.value?.tag).toBe("network:/"); expect(worker.fetched).toEqual(["/"]);
    const query = await worker.fetchEvent(request("/?project=p&view=flows", { mode: "navigate" })); expect(query.value?.tag).toBe("network:/?project=p&view=flows"); expect(worker.fetched).toEqual(["/?project=p&view=flows"]);
  });
  test("a non-OK network answer to a navigation is returned as is, not replaced by the cache", async () => {
    const worker = scope(build(SHELL, "keryx-hub-test"), { network: (path) => response(path, path === "/" ? { ok: false, tag: "server-error" } : {}) });
    worker.stores.set("keryx-hub-test", new Map([["/", response("/", { tag: "cached-page" })]]));
    const result = await worker.fetchEvent(request("/", { mode: "navigate" })); expect(result.value?.tag).toBe("server-error");
  });
  test("the cached page is used only when the network fails", async () => {
    const worker = scope(build(SHELL, "keryx-hub-test"), { network: () => new Error("offline") });
    worker.stores.set("keryx-hub-test", new Map([["/", response("/", { tag: "cached-page" })]]));
    const result = await worker.fetchEvent(request("/?project=p", { mode: "navigate" })); expect(result.value?.tag).toBe("cached-page");
  });
  test("offline with nothing cached the navigation fails like without a worker", async () => {
    const worker = scope(build(SHELL, "keryx-hub-test"), { network: () => new Error("offline") });
    await expect(worker.fetchEvent(request("/", { mode: "navigate" }))).rejects.toThrow();
  });
  test("a build whose shell differs produces a different script and a different cache name", () => {
    const a = webAssets["/sw.js"]!.body;
    const nameOf = (script: string) => /const CACHE_NAME = ("[^"]*")/.exec(script)?.[1];
    expect(nameOf(a)).toBeTruthy(); expect(nameOf(a)).not.toBe(JSON.stringify("__CACHE_NAME__"));
    // Same template, a second shell list: the script bytes differ.
    expect(build(SHELL, "keryx-hub-shell-aaa")).not.toBe(build([...SHELL, "/extra.js"], "keryx-hub-shell-bbb"));
  });
  test("every embedded build derives the cache name from its shell digest so that a changed shell changes it", () => {
    const script = webAssets["/sw.js"]!.body;
    expect(/const CACHE_NAME = "keryx-hub-shell-[0-9a-f]{16}";/.test(script)).toBe(true);
  });
  test("activation deletes every cache of an earlier build, keeps the current one and claims clients", async () => {
    const worker = scope(build(SHELL, "keryx-hub-new"), { existing: { "keryx-hub-old": new Map(), "keryx-hub-older": new Map(), "keryx-hub-new": new Map([["/", response("/")]]) } });
    await worker.run("activate");
    expect(worker.deleted.sort()).toEqual(["keryx-hub-old", "keryx-hub-older"]); expect([...worker.stores.keys()]).toEqual(["keryx-hub-new"]); expect(worker.state.claimed).toBe(true);
  });
  test("two builds with different shells keep different caches: the new worker installs its own and removes the old one", async () => {
    const oldWorker = scope(build(SHELL, "keryx-hub-v1")); await oldWorker.run("install");
    const shared = oldWorker.stores;
    const next = scope(build([...SHELL, "/extra.js"], "keryx-hub-v2"), { existing: Object.fromEntries(shared) });
    await next.run("install"); await next.run("activate");
    expect([...next.stores.keys()]).toEqual(["keryx-hub-v2"]); expect(next.stores.get("keryx-hub-v2")?.has("/extra.js")).toBe(true);
  });
});

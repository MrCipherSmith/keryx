/* global self, caches */
/* Keryx Hub service worker TEMPLATE. scripts/build-hub-web.ts replaces the two quoted
 * placeholders below and embeds the result as /sw.js; this file is never served as is.
 *
 * Policy: an allowlist. The worker only ever answers a same-origin GET for a path of the
 * application shell it was built with, and it writes to a cache only while installing.
 * Every other request (API, MCP, health, WebSocket, any other method or origin, any other
 * path) is not answered here and goes to the network exactly as without a worker. */
const CACHE_NAME = "__CACHE_NAME__";
// The shell of this build: [path, SHA-256 (hex) of the bytes the Hub serves at that path].
const SHELL = "__SHELL_ASSETS__";
// Never answered and never part of a shell. scripts/build-hub-web.ts refuses an asset under the same prefixes.
const NEVER = ["/hub/", "/api", "/mcp", "/healthz"];

const isNever = (path) => NEVER.some((prefix) => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : prefix + "/"));
const isShell = (path) => SHELL.some((entry) => entry[0] === path);
const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, "0")).join("");

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const refused = SHELL.find((entry) => isNever(entry[0]));
      if (refused) throw new Error("Shell path is private: " + refused[0]);
      const fetched = await Promise.all(
        SHELL.map(async ([path, digest]) => {
          const response = await fetch(path, { cache: "no-store" });
          // Storable only when it is the page's own, direct, successful answer.
          if (!response.ok || response.redirected || response.type !== "basic") throw new Error("Shell asset is not storable: " + path);
          // Read the body through a copy before waiting for the others: an unread body keeps its
          // connection, a browser opens only a few per origin, and nothing is stored until every
          // response has arrived, so unread bodies would stall the install for good.
          const bytes = await response.clone().arrayBuffer();
          // The content is the gate: anything but the exact bytes of this build (a sign-in page of
          // an access proxy, an asset of another build, a rewritten body) refuses the whole install.
          if (hex(await crypto.subtle.digest("SHA-256", bytes)) !== digest) throw new Error("Shell asset content differs from this build: " + path);
          return [path, response];
        }),
      );
      const cache = await caches.open(CACHE_NAME);
      for (const [path, response] of fetched) await cache.put(path, response);
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name !== CACHE_NAME) await caches.delete(name);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  if ((request.headers.get("upgrade") || "").toLowerCase() === "websocket") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (isNever(url.pathname) || !isShell(url.pathname)) return;
  const fromCache = async () => (await caches.open(CACHE_NAME)).match(url.pathname);
  if (request.mode === "navigate") {
    // Page loads take the network first; the cached page is only the answer to a network failure,
    // and with nothing cached the page load fails with that same network error.
    event.respondWith(
      fetch(request).catch(async (error) => {
        const cached = await fromCache();
        if (cached) return cached;
        throw error;
      }),
    );
    return;
  }
  event.respondWith(
    (async () => (await fromCache()) || fetch(request))(),
  );
});

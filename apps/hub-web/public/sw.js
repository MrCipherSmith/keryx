/* global self, caches */
/* Keryx Hub service worker TEMPLATE. scripts/build-hub-web.ts replaces the two quoted
 * placeholders below and embeds the result as /sw.js; this file is never served as is.
 *
 * Policy: an allowlist. The worker only ever answers a same-origin GET for a path of the
 * application shell it was built with, and it writes to a cache only while installing.
 * Every other request (API, MCP, health, WebSocket, any other method or origin, any other
 * path) is not answered here and goes to the network exactly as without a worker. */
const CACHE_NAME = "__CACHE_NAME__";
const SHELL = "__SHELL_PATHS__";
const NEVER = ["/hub/", "/api", "/mcp", "/healthz"];
const TYPES = { ".html": "text/html", ".js": "javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json" };

const expectedType = (path) => {
  if (path === "/") return TYPES[".html"];
  const dot = path.lastIndexOf(".");
  return dot < 0 ? "" : TYPES[path.slice(dot)] || "";
};
const isNever = (path) => NEVER.some((prefix) => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : prefix + "/"));
// A response is storable only when it is the page's own, direct, successful answer of the expected type.
const storable = (path, response) =>
  response.ok && !response.redirected && response.type === "basic" && (response.headers.get("content-type") || "").includes(expectedType(path));

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const fetched = await Promise.all(
        SHELL.map(async (path) => {
          const response = await fetch(path, { cache: "no-store" });
          if (!storable(path, response)) throw new Error("Shell asset is not storable: " + path);
          // Read the body through a copy before waiting for the others: an unread body keeps its
          // connection, a browser opens only a few per origin, and nothing is stored until every
          // response has arrived, so unread bodies would stall the install for good.
          await response.clone().arrayBuffer();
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
  if (isNever(url.pathname) || !SHELL.includes(url.pathname)) return;
  const fromCache = async () => (await caches.open(CACHE_NAME)).match(url.pathname);
  if (request.mode === "navigate") {
    // Page loads take the network first; the cached page is only the answer to a network failure.
    event.respondWith(
      fetch(request).catch(async () => {
        const cached = await fromCache();
        if (cached) return cached;
        throw new Error("offline and not cached");
      }),
    );
    return;
  }
  event.respondWith(
    (async () => (await fromCache()) || fetch(request))(),
  );
});

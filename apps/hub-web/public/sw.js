/* global self, caches */
/* Keryx Hub service worker TEMPLATE. scripts/build-hub-web.ts replaces the two quoted
 * placeholders below and embeds the result as /sw.js; this file is never served as is.
 *
 * Policy: an allowlist. The worker only ever answers a same-origin GET for a path of the
 * application shell it was built with, and it writes to a cache only while installing.
 * Every other request (API, MCP, health, WebSocket, any other method or origin, any other
 * path) is not answered here and goes to the network exactly as without a worker.
 *
 * Push: a message is only ever a pointer ({ v, type, kind, projectId, id, lang }). The text shown comes
 * from the fixed table below, never from the message; the identifiers only build the tag and the
 * same-origin target. The push and click handlers make no request and use no storage. */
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

// Fixed notification texts: [title, body] per language and message type. Nothing from a message is shown.
const TEXTS = {
  en: {
    "approval-waiting": ["Approval needed", "A session is waiting for your approval"],
    "question-waiting": ["Answer needed", "A session is waiting for your answer at the machine"],
    "turn-finished": ["Turn finished", "A session has finished its turn"],
    "share-lost": ["Share lost", "A shared session lost its connection to the Hub"],
    generic: ["Keryx Hub", "Open the Hub to see what needs attention"],
  },
  ru: {
    "approval-waiting": ["Нужно подтверждение", "Сессия ждёт вашего подтверждения"],
    "question-waiting": ["Нужен ответ", "Сессия ждёт вашего ответа на машине"],
    "turn-finished": ["Ход завершён", "Сессия завершила ход"],
    "share-lost": ["Связь потеряна", "Общая сессия потеряла связь с Hub"],
    generic: ["Keryx Hub", "Откройте Hub, чтобы увидеть, что требует внимания"],
  },
};
const ID_PATTERN = /^[A-Za-z0-9._:-]{1,200}$/;
const isId = (value) => typeof value === "string" && ID_PATTERN.test(value);
const hasText = (lang, type) => Object.prototype.hasOwnProperty.call(TEXTS[lang], type) && type !== "generic";

// The notification for a push message; any message that is not exactly the contract gives the generic one.
function describePush(message) {
  const lang = message && message.lang === "ru" ? "ru" : "en";
  const generic = { texts: TEXTS[lang].generic, tag: "keryx-hub:generic", target: "/" };
  if (!message || typeof message !== "object" || message.v !== 1) return generic;
  const { type, kind, projectId, id } = message;
  if (typeof type !== "string" || !hasText(lang, type)) return generic;
  if ((kind !== "shell" && kind !== "session") || !isId(projectId) || !isId(id)) return generic;
  const base = "/?project=" + encodeURIComponent(projectId) + "&view=sessions";
  const target = type === "share-lost" ? base : base + "&" + kind + "=" + encodeURIComponent(id);
  return { texts: TEXTS[lang][type], tag: type + ":" + kind + ":" + id, target };
}

self.addEventListener("push", (event) => {
  let shown;
  try {
    shown = describePush(event.data ? event.data.json() : null);
  } catch {
    shown = describePush(null);
  }
  event.waitUntil(
    // The tag keeps one entry per event and session in the tray. Without renotify a repeat of the same
    // event would replace that entry with no sound or vibration, so the person would not learn of it.
    self.registration.showNotification(shown.texts[0], { body: shown.texts[1], tag: shown.tag, renotify: true, data: shown.target, icon: "/icon-192.png" }),
  );
});

// The path the application is served under: the scope of this worker's registration.
function basePath() {
  try {
    return new URL(self.registration.scope).pathname;
  } catch {
    return "/";
  }
}

// A target is an address of the application on this worker's origin; anything else opens the application's root.
// The decision is made on the parsed address: a parser drops tabs and line breaks and reads a backslash as a
// slash, so the text alone does not say where an address leads. What is returned is a whole address with the
// origin in it, because a window parses its target again and would read a bare path that begins with two
// slashes as another site. Such a path is refused as well.
function safeTarget(data) {
  const origin = self.location.origin;
  const base = basePath();
  const root = origin + base;
  if (typeof data !== "string") return root;
  try {
    const url = new URL(data, origin);
    if (url.origin !== origin || !url.pathname.startsWith(base) || url.pathname.startsWith("//")) return root;
    return origin + url.pathname + url.search;
  } catch {
    return root;
  }
}

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = safeTarget(event.notification.data);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const own = windows.find((client) => {
        try {
          return new URL(client.url).origin === self.location.origin;
        } catch {
          return false;
        }
      });
      // Only a window that can be navigated can show the target. One that cannot, or that refuses the
      // navigation or the focus, is left as it is and not brought forward: the target opens in a new window.
      if (own && typeof own.navigate === "function") {
        try {
          await own.navigate(target);
          await own.focus();
          return;
        } catch {
          // Falls through to a new window.
        }
      }
      await self.clients.openWindow(target);
    })(),
  );
});

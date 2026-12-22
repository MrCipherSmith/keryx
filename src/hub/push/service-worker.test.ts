/** The push and notification-click handlers of the service worker TEMPLATE (apps/hub-web/public/sw.js),
 * evaluated in a simulated worker scope. The template is read from disk, so this test does not depend on a
 * rebuilt bundle. The worker cannot import the contract module, so the click target it builds is compared
 * here with the one the contract exports: as the notification's data, and as the path and query of the address a
 * click opens. */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pushClickTarget } from "./contract";

type Handler = (event: Record<string, unknown>) => void;
interface Shown { title: string; options: { tag: string; data: string; icon?: string; badge?: string; actions?: unknown } & Record<string, unknown> }
interface StubClient { url: string; navigated: string[]; focused: number; navigate?: (url: string) => Promise<unknown>; focus: () => Promise<unknown> }

const ORIGIN = "https://hub.example";
const template = readFileSync(resolve(import.meta.dir, "../../../apps/hub-web/public/sw.js"), "utf8");

const TYPES = ["approval-waiting", "question-waiting", "turn-finished", "share-lost"] as const;
const LANGS = ["en", "ru"] as const;
const TABLE: Record<(typeof LANGS)[number], Record<(typeof TYPES)[number], { title: string; body: string }>> = {
  en: {
    "approval-waiting": { title: "Approval needed", body: "A session is waiting for your approval" },
    "question-waiting": { title: "Answer needed", body: "A session is waiting for your answer at the machine" },
    "turn-finished": { title: "Turn finished", body: "A session has finished its turn" },
    "share-lost": { title: "Share lost", body: "A shared session lost its connection to the Hub" },
  },
  ru: {
    "approval-waiting": { title: "Нужно подтверждение", body: "Сессия ждёт вашего подтверждения" },
    "question-waiting": { title: "Нужен ответ", body: "Сессия ждёт вашего ответа на машине" },
    "turn-finished": { title: "Ход завершён", body: "Сессия завершила ход" },
    "share-lost": { title: "Связь потеряна", body: "Общая сессия потеряла связь с Hub" },
  },
};
const GENERIC = { en: { title: "Keryx Hub", body: "Open the Hub to see what needs attention" }, ru: { title: "Keryx Hub", body: "Откройте Hub, чтобы увидеть, что требует внимания" } };

function scope(options: { clients?: StubClient[]; scope?: string } = {}) {
  const listeners: Record<string, Handler> = {};
  const shown: Shown[] = [];
  const opened: string[] = [];
  const touched: string[] = [];
  const forbidden = (name: string) => () => { touched.push(name); throw new Error(name + " must not be used"); };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, handler: Handler) => { listeners[type] = handler; },
    registration: { scope: options.scope ?? ORIGIN + "/", showNotification: async (title: string, opts: Shown["options"]) => { shown.push({ title, options: opts }); } },
    clients: {
      matchAll: async () => options.clients ?? [],
      openWindow: async (url: string) => { opened.push(url); return null; },
      claim: async () => {},
    },
    skipWaiting: async () => {},
  };
  new Function("self", "caches", "fetch", "URL", "crypto", template)(self, { open: forbidden("caches"), keys: forbidden("caches"), delete: forbidden("caches") }, forbidden("fetch"), URL, crypto);
  const run = async (type: string, event: Record<string, unknown>) => {
    const pending: Array<Promise<unknown>> = [];
    listeners[type]!({ ...event, waitUntil: (value: Promise<unknown>) => { pending.push(value); } });
    await Promise.all(pending);
    return pending.length;
  };
  const push = (payload: unknown) => run("push", { data: payload === undefined ? null : { json: () => { if (typeof payload === "string") return JSON.parse(payload); return payload; } } });
  const click = async (data: unknown) => {
    let closed = 0;
    const waited = await run("notificationclick", { notification: { data, close: () => { closed++; } } });
    return { closed, waited };
  };
  return { listeners, shown, opened, touched, push, click };
}
const client = (url: string, withNavigate = true): StubClient => {
  const stub: StubClient = { url, navigated: [], focused: 0, focus: async () => { stub.focused++; return stub; } };
  if (withNavigate) stub.navigate = async (target: string) => { stub.navigated.push(target); return stub; };
  return stub;
};
const message = (over: Record<string, unknown> = {}) => ({ v: 1, type: "approval-waiting", kind: "session", projectId: "proj.1", id: "sess:42", lang: "en", ...over });

describe("service worker push handler (AC9)", () => {
  test("registers handlers for exactly install, activate, fetch, push and notificationclick", () => {
    expect(Object.keys(scope().listeners).sort()).toEqual(["activate", "fetch", "install", "notificationclick", "push"]);
  });
  for (const lang of LANGS) for (const type of TYPES) {
    test(`${type} in ${lang} shows one notification from the fixed table, with tag, target and no foreign text`, async () => {
      const worker = scope();
      const waited = await worker.push(message({ type, lang, kind: "shell", id: "SHELL-ID-77", projectId: "PROJ-ID-88", title: "SECRET-TITLE", body: "SECRET-BODY", url: "https://evil.example/" }));
      expect(waited).toBe(1);
      expect(worker.shown).toHaveLength(1);
      const { title, options } = worker.shown[0]!;
      expect(title).toBe(TABLE[lang][type].title);
      expect(options["body"]).toBe(TABLE[lang][type].body);
      expect(options.tag).toBe(`${type}:shell:SHELL-ID-77`);
      // The tag keeps one entry per event and session; a repeat must alert again instead of replacing it silently.
      expect(options["renotify"]).toBe(true);
      expect(options.icon).toBe("/icon-192.png");
      expect(options.actions).toBeUndefined();
      const visible = JSON.stringify([title, options["body"]]);
      for (const secret of ["SHELL-ID-77", "PROJ-ID-88", "SECRET-TITLE", "SECRET-BODY", "evil.example"]) expect(visible).not.toContain(secret);
      expect(options.data).toBe(type === "share-lost" ? "/?project=PROJ-ID-88&view=sessions" : "/?project=PROJ-ID-88&view=sessions&shell=SHELL-ID-77");
    });
  }
  test("a repeat of the same event for the same session carries the same tag and asks to alert again", async () => {
    const worker = scope(); await worker.push(message()); await worker.push(message());
    expect(worker.shown).toHaveLength(2);
    expect(worker.shown[1]!.options.tag).toBe(worker.shown[0]!.options.tag);
    for (const { options } of worker.shown) expect(options["renotify"]).toBe(true);
  });
  for (const type of TYPES) for (const kind of ["shell", "session"] as const) {
    test(`the click target of ${type} for a ${kind} is the one the contract module gives`, async () => {
      for (const [projectId, id] of [["proj.1", "sess:42"], ["a:b", "c.d-e_f"]] as const) {
        const worker = scope(); await worker.push(message({ type, kind, projectId, id }));
        expect(worker.shown[0]!.options.data).toBe(pushClickTarget({ type, kind, projectId, id }));
      }
    });
  }
  test("the four types differ from each other in each language", async () => {
    for (const lang of LANGS) {
      const titles = new Set<string>(); const bodies = new Set<string>();
      for (const type of TYPES) { const worker = scope(); await worker.push(message({ type, lang })); titles.add(worker.shown[0]!.title); bodies.add(String(worker.shown[0]!.options["body"])); }
      expect(titles.size).toBe(4); expect(bodies.size).toBe(4);
    }
  });
  test("a session message targets the session view", async () => {
    const worker = scope(); await worker.push(message({ kind: "session", projectId: "p-1", id: "s_1" }));
    expect(worker.shown[0]!.options.data).toBe("/?project=p-1&view=sessions&session=s_1");
    expect(worker.shown[0]!.options.tag).toBe("approval-waiting:session:s_1");
  });
  test("a share-lost message targets the sessions list of the project, for either kind", async () => {
    for (const kind of ["shell", "session"]) {
      const worker = scope(); await worker.push(message({ type: "share-lost", kind, projectId: "p-1", id: "x1" }));
      expect(worker.shown[0]!.options.data).toBe("/?project=p-1&view=sessions");
    }
  });
  test("identifiers are URL-encoded in the target", async () => {
    const worker = scope(); await worker.push(message({ kind: "session", projectId: "a:b", id: "c.d-e_f" }));
    expect(worker.shown[0]!.options.data).toBe("/?project=a%3Ab&view=sessions&session=c.d-e_f");
  });
  test("an unknown language falls back to English", async () => {
    const worker = scope(); await worker.push(message({ lang: "de" }));
    expect(worker.shown).toHaveLength(1);
    expect(worker.shown[0]!.title).toBe(TABLE.en["approval-waiting"].title);
  });
  const generic: Array<[string, unknown]> = [
    ["a missing message", undefined],
    ["a non-JSON message", "not json {"],
    ["a JSON null", null],
    ["a JSON array", [1, 2]],
    ["an unknown version", message({ v: 2 })],
    ["a missing version", (() => { const m = message(); delete (m as Record<string, unknown>)["v"]; return m; })()],
    ["an unknown type", message({ type: "something-else", title: "SECRET-TITLE" })],
    // The table of texts has a `generic` entry and inherits keys from Object: neither is a message type.
    ["the type generic", message({ type: "generic" })],
    ["the type __proto__", message({ type: "__proto__" })],
    ["the type toString", message({ type: "toString" })],
    ["an unknown kind", message({ kind: "other" })],
    ["a path-like project id", message({ projectId: "../x" })],
    ["a path-like session id", message({ id: "../x" })],
    ["a 300-character id", message({ id: "a".repeat(300) })],
    ["an object id", message({ id: { toString: () => "x" } })],
    ["a numeric project id", message({ projectId: 5 })],
    ["an empty id", message({ id: "" })],
    ["an id with a query separator", message({ id: "a&b=c" })],
  ];
  for (const [label, payload] of generic) {
    test(`${label} shows one generic notification that opens the root`, async () => {
      const worker = scope(); const waited = await worker.push(payload);
      expect(waited).toBe(1); expect(worker.shown).toHaveLength(1);
      const { title, options } = worker.shown[0]!;
      expect(title).toBe(GENERIC.en.title); expect(options["body"]).toBe(GENERIC.en.body);
      expect(options.data).toBe("/"); expect(options.icon).toBe("/icon-192.png");
      expect(options.tag).toBe("keryx-hub:generic"); expect(options["renotify"]).toBe(true);
      expect(JSON.stringify(worker.shown)).not.toContain("SECRET-TITLE");
    });
  }
  test("a malformed message in Russian still gets the generic Russian text", async () => {
    const worker = scope(); await worker.push(message({ lang: "ru", id: "../x" }));
    expect(worker.shown[0]!.title).toBe(GENERIC.ru.title); expect(worker.shown[0]!.options["body"]).toBe(GENERIC.ru.body); expect(worker.shown[0]!.options.data).toBe("/");
  });
  test("a push that throws while reading still shows one generic notification", async () => {
    const worker = scope();
    await worker.push({ get v() { throw new Error("hostile"); } } as unknown);
    expect(worker.shown).toHaveLength(1); expect(worker.shown[0]!.options.data).toBe("/");
  });
  test("the push handler touches neither the network nor the caches", async () => {
    const worker = scope(); await worker.push(message()); await worker.push(undefined);
    expect(worker.touched).toEqual([]);
  });
});

/** Where a window ends up when it is given a target of the worker. The target is read against another site's address,
 * as a second parse might read it: only a whole address of the Hub's own origin lands on the Hub. */
const landing = (target: string) => { const url = new URL(target, "https://elsewhere.example/base/"); return { origin: url.origin, path: url.pathname + url.search }; };
const onHub = (path: string) => ({ origin: ORIGIN, path });

describe("service worker notification click handler (AC9)", () => {
  test("closes the notification, navigates and focuses an open window of the application, and opens none", async () => {
    const open = client(ORIGIN + "/?project=old"); const worker = scope({ clients: [open] });
    const target = "/?project=p-1&view=sessions&session=s-1";
    const result = await worker.click(target);
    expect(result.closed).toBe(1); expect(result.waited).toBe(1);
    expect(open.navigated.map(landing)).toEqual([onHub(target)]); expect(open.focused).toBe(1); expect(worker.opened).toEqual([]);
  });
  test("a window of another origin is not reused", async () => {
    const foreign = client("https://elsewhere.example/"); const worker = scope({ clients: [foreign] });
    await worker.click("/?project=p-1&view=sessions");
    expect(foreign.navigated).toEqual([]); expect(foreign.focused).toBe(0); expect(worker.opened.map(landing)).toEqual([onHub("/?project=p-1&view=sessions")]);
  });
  test("with no open window it opens the target and closes the notification", async () => {
    const worker = scope(); const result = await worker.click("/?project=p-1&view=sessions&shell=sh-1");
    expect(result.closed).toBe(1); expect(worker.opened.map(landing)).toEqual([onHub("/?project=p-1&view=sessions&shell=sh-1")]);
  });
  // A window that cannot be navigated cannot show the target, so bringing it forward would show the wrong page.
  test("an open window without navigate is left alone: it is not focused and the target is opened once", async () => {
    const open = client(ORIGIN + "/", false); const worker = scope({ clients: [open] });
    await worker.click("/?project=p-1&view=sessions");
    expect(open.focused).toBe(0); expect(worker.opened.map(landing)).toEqual([onHub("/?project=p-1&view=sessions")]);
  });
  test("a window that cannot be navigated falls back to opening the target", async () => {
    const open = client(ORIGIN + "/"); open.navigate = async () => { throw new Error("uncontrolled"); };
    const worker = scope({ clients: [open] });
    await worker.click("/?project=p-1&view=sessions");
    expect(worker.opened.map(landing)).toEqual([onHub("/?project=p-1&view=sessions")]);
  });
  test("a navigated window that refuses focus is not focused again, and the target is opened", async () => {
    const open = client(ORIGIN + "/"); let attempts = 0;
    open.focus = async () => { attempts++; throw new Error("focus refused"); };
    const worker = scope({ clients: [open] });
    const result = await worker.click("/?project=p-1&view=sessions");
    expect(result.waited).toBe(1); expect(attempts).toBe(1); expect(worker.opened.map(landing)).toEqual([onHub("/?project=p-1&view=sessions")]);
  });
  test("a window without navigate is never asked for focus, so one that would refuse it cannot stop the target from opening", async () => {
    const open = client(ORIGIN + "/", false); let attempts = 0;
    open.focus = async () => { attempts++; throw new Error("focus refused"); };
    const worker = scope({ clients: [open] });
    const result = await worker.click("/?project=p-1&view=sessions");
    expect(result.waited).toBe(1); expect(attempts).toBe(0); expect(worker.opened.map(landing)).toEqual([onHub("/?project=p-1&view=sessions")]);
  });
  // The URL parser drops tabs and line breaks and reads a backslash as a slash, so the tab, line break and backslash
  // entries read as "//evil.example/x": another origin. The entries after them parse as an address of the Hub whose
  // path begins with two slashes: handed on as a path, a second parse would read that path as another site.
  const hostile: Array<[string, unknown]> = [
    ["no data", undefined], ["an absolute URL", "https://evil.example/"], ["a protocol-relative URL", "//evil.example/"], ["a backslash path", "/\\evil.example"], ["a non-string", { a: 1 }],
    ["two backslashes", "\\\\evil.example"], ["a backslash then a slash", "\\/evil.example/x"],
    ["a tab after the first slash", "/\t/evil.example/x"], ["a line feed after the first slash", "/\n/evil.example/x"], ["a carriage return after the first slash", "/\r/evil.example/x"],
    ["a script address", "javascript:alert(1)"], ["an address the parser refuses", "https://"],
    ["a dot segment before two slashes", "/.//evil.example/x"], ["an encoded dot segment before two slashes", "/%2e//evil.example/"],
    ["a parent segment before two slashes", "/x/..//evil.example/x?a=1"], ["a dot segment before a backslash", "/./\\evil.example/x"],
    ["an address of the Hub whose path begins with two slashes", ORIGIN + "//evil.example/x"],
    ["an address of the Hub whose path begins with a slash and a backslash", ORIGIN + "/\\evil.example/x"],
  ];
  for (const [label, data] of hostile) {
    test(`${label} as the notification target opens the root`, async () => {
      const worker = scope(); await worker.click(data);
      expect(worker.opened.map(landing)).toEqual([onHub("/")]);
    });
    test(`${label} as the notification target never navigates an open window anywhere but the root`, async () => {
      const open = client(ORIGIN + "/?project=old"); const worker = scope({ clients: [open] });
      await worker.click(data);
      expect(open.navigated.map(landing)).toEqual([onHub("/")]); expect(worker.opened).toEqual([]);
    });
  }
  test("a same-origin target given as a whole address is opened as that address without its fragment", async () => {
    const worker = scope(); await worker.click(ORIGIN + "/?project=p-1&view=sessions#frag");
    expect(worker.opened).toEqual([ORIGIN + "/?project=p-1&view=sessions"]);
  });
  for (const type of TYPES) for (const kind of ["shell", "session"] as const) {
    test(`a click on the ${type} notification of a ${kind} lands on the path and query the contract module gives`, async () => {
      for (const [projectId, id] of [["proj.1", "sess:42"], ["a:b", "c.d-e_f"]] as const) {
        const expected = onHub(pushClickTarget({ type, kind, projectId, id }));
        const fresh = scope(); await fresh.push(message({ type, kind, projectId, id })); await fresh.click(fresh.shown[0]!.options.data);
        expect(fresh.opened.map(landing)).toEqual([expected]);
        const open = client(ORIGIN + "/?project=old"); const reused = scope({ clients: [open] });
        await reused.push(message({ type, kind, projectId, id })); await reused.click(reused.shown[0]!.options.data);
        expect(open.navigated.map(landing)).toEqual([expected]); expect(reused.opened).toEqual([]);
      }
    });
  }
  test("an application served under a base path opens only targets under that path", async () => {
    const base = { scope: ORIGIN + "/hub-app/" };
    const inside = scope(base); await inside.click("/hub-app/?project=p-1&view=sessions");
    expect(inside.opened.map(landing)).toEqual([onHub("/hub-app/?project=p-1&view=sessions")]);
    for (const outside of ["/?project=p-1&view=sessions", "/hub-application/", "/hub-app/../other", "/hub-app/..//evil.example/x"]) {
      const worker = scope(base); await worker.click(outside);
      expect(worker.opened.map(landing)).toEqual([onHub("/hub-app/")]);
    }
  });
  test("the click handler never adds an action button and touches neither the network nor the caches", async () => {
    const worker = scope(); await worker.push(message()); await worker.click(worker.shown[0]!.options.data);
    expect(worker.shown[0]!.options.actions).toBeUndefined(); expect(worker.touched).toEqual([]);
  });
});

describe("service worker template keeps its hard rules", () => {
  test("one SHELL line, one CACHE_NAME line, each placeholder once, one .put( and no cache.add", () => {
    expect(template.split("\n").filter((line) => line.startsWith("const SHELL = "))).toHaveLength(1);
    expect(template.split("\n").filter((line) => line.startsWith("const CACHE_NAME = "))).toHaveLength(1);
    expect(template.split("__CACHE_NAME__")).toHaveLength(2); expect(template.split("__SHELL_ASSETS__")).toHaveLength(2);
    expect(template.match(/\.put\(/g)?.length).toBe(1);
    expect(template).not.toMatch(/cache\.(?:add|addAll)\(/);
  });
});

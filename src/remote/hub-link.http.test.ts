// The link from a session's Telegram topic to that session in the Hub web application.
//
// A real serve listener, the real shell client and the in-process fake Bot API. The link the
// shell reports is the one the builder makes from real sync state in a temporary session
// directory. Identifiers are shaped like the ones a Hub mints (random UUIDs).

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { redactSensitiveText } from "../security/service";
import { SESSION_LEASE_HEARTBEAT_MS } from "../session/lease";
import { hubSessionLinkOf } from "../session/sync/hub-link";
import { writeSessionSyncState, writeSessionSyncStop } from "../session/sync/state";
import type { RemoteClient } from "./client";
import { MAX_INBOUND_PER_TOPIC } from "./inbound";
import { ensureRemoteDir, REGISTRY_FILE } from "./paths";
import { MAX_HUB_LINK_CHARS, parseHubLink, remoteRoutePath } from "./protocol";
import { SessionRegistry } from "./registry";
import { call, makeRig, type Rig, type ServeInstance } from "./remote.http.test-helpers";
import { type Harness, makeHarness, ManualClock, OWNER_ID, STALE_MS, until } from "./remote.test-helpers";

const HUB = "https://hub.example.test";
const HUB_HOST = "hub.example.test";
const PROJECT = "3f2b8c1e-9a4d-4e7b-8c21-5d6f7a8b9c0d";
const SESSION = "b7e1c2d3-4f5a-4b6c-9d7e-8f9a0b1c2d3e";
const OTHER_SESSION = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const LINK = `${HUB}/?project=${PROJECT}&view=library&synced=${SESSION}`;
const OTHER_LINK = `${HUB}/?project=${PROJECT}&view=library&synced=${OTHER_SESSION}`;
const ANNOUNCEMENT = "Session history on the Hub";

const OPENED = "Remote control on: release. Messages here go to the session.";
const UNAVAILABLE = "Session unavailable: the shell stopped responding. This topic is archived in 10 minutes unless the session returns.";
const RETURNED = "Session available again.";
const CLOSED = "The session was closed. This topic is archived: the history stays here and nothing more will be posted. A new session opens a new topic.";

const rigs: Rig[] = [];
let harness: Harness | undefined;
afterEach(async () => {
  for (const rig of rigs.splice(0)) {
    await rig.cleanup();
  }
  await harness?.cleanup();
  harness = undefined;
});

function newRig(): Rig {
  const rig = makeRig();
  rigs.push(rig);
  return rig;
}

/** A session directory beside the rig's config directory, removed with it. */
function sessionDir(rig: Rig, name = "session"): string {
  const dir = path.join(path.dirname(rig.dir), name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function storeCopy(dir: string, hubSessionId = SESSION): void {
  writeSessionSyncState(dir, { hubUrl: HUB, hubProjectId: PROJECT, hubSessionId, generation: 1, seq: 4, contextVersion: 1, prefixDigest: "digest" });
}

/** The link as serve writes it into a topic: the fixed label, then the host the link leads to. */
function anchor(link: string): string {
  return `<a href="${link.replaceAll("&", "&amp;")}">Open on the Hub</a> (→ <code>${new URL(link).host}</code>)`;
}

/** The link targets of one message as Telegram receives them: the `href` values, entities decoded. */
function linkTargets(html: string): string[] {
  return [...html.matchAll(/<a href="([^"]*)">/g)].map((match) => (match[1] as string).replaceAll("&quot;", '"').replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
}

function texts(rig: Rig, threadId: number): string[] {
  return rig.api.sentTo(threadId).map((message) => message.text);
}

function allLinkTargets(rig: Rig, threadId: number): string[] {
  return texts(rig, threadId).flatMap(linkTargets);
}

function namesTheHub(text: string): boolean {
  return text.includes(HUB_HOST) || text.includes("view=library") || text.includes("Open on the Hub");
}

/**
 * The shell client's heartbeats, counted and holdable. The client beats on its own timer; a test
 * waits for answered beats instead of sleeping, and holds them while it lets the session go stale.
 */
function heartbeats() {
  const route = remoteRoutePath("heartbeat");
  let answered = 0;
  let inFlight = 0;
  let gate: Promise<void> = Promise.resolve();
  let open: (() => void) | undefined;
  const fetchImpl = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    if (!String(input).endsWith(route)) {
      return fetch(input, init);
    }
    await gate;
    inFlight += 1;
    try {
      const response = await fetch(input, init);
      if (response.ok) answered += 1;
      return response;
    } finally {
      inFlight -= 1;
    }
  }) as typeof fetch;
  return {
    fetchImpl,
    /** Resolves after `count` more heartbeats were answered by serve. */
    async next(count = 2): Promise<void> {
      const target = answered + count;
      await until(() => answered >= target, `${count} more heartbeats`);
    },
    /** No heartbeat reaches serve until `resume`; resolves once none is on its way. */
    async hold(): Promise<void> {
      gate = new Promise<void>((resolve) => {
        open = resolve;
      });
      await until(() => inFlight === 0, "heartbeats in flight to finish");
    },
    resume(): void {
      open?.();
    },
  };
}

const FAST_BEAT_MS = 10;

async function started(client: RemoteClient): Promise<number> {
  const result = await client.start();
  if (!result.ok) {
    throw new Error(`register failed: ${result.message}`);
  }
  return result.threadId;
}

/** Let the session go stale under held heartbeats, then let it return. The serve runs on `clock`. */
async function goAwayAndReturn(rig: Rig, clock: ManualClock, beats: ReturnType<typeof heartbeats>, threadId: number): Promise<void> {
  await beats.hold();
  await clock.advance(STALE_MS + SESSION_LEASE_HEARTBEAT_MS);
  await until(() => texts(rig, threadId).some((text) => text.startsWith("Session unavailable")), "the unavailable note");
  beats.resume();
  await until(() => texts(rig, threadId).some((text) => text.startsWith("Session available again")), "the return note");
}

async function closeAndArchive(rig: Rig, client: RemoteClient, threadId: number): Promise<void> {
  await client.close();
  await until(() => rig.api.closedTopics.length === 1, "the topic to be archived");
  await until(() => texts(rig, threadId).some((text) => text.includes("This topic is archived")), "the archive note");
}

function persistedRecords(rig: Rig): Array<Record<string, unknown>> {
  const file = path.join(ensureRemoteDir(rig.dir), REGISTRY_FILE);
  return (JSON.parse(readFileSync(file, "utf8")) as { records: Array<Record<string, unknown>> }).records;
}

describe("a session with a stored copy on the Hub", () => {
  test("the topic's opening note links to the session in the library, with exactly that address", async () => {
    const rig = newRig();
    await rig.startServe();
    const dir = sessionDir(rig);
    storeCopy(dir);
    const beats = heartbeats();
    const client = rig.makeClient({ sessionId: "sess-hl-0001", project: "/work/app", name: "release", onLine: () => undefined, hubLink: () => hubSessionLinkOf(dir), fetchImpl: beats.fetchImpl, heartbeatMs: FAST_BEAT_MS });
    const threadId = await started(client);

    const sent = rig.api.sentTo(threadId);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.parseMode).toBe("HTML");
    expect(sent[0]?.text).toBe(`${OPENED}\n${anchor(LINK)}`);
    const targets = linkTargets(sent[0]?.text ?? "");
    expect(targets).toHaveLength(1);
    expect(targets[0] === `${HUB}/?project=${PROJECT}&view=library&synced=${SESSION}`).toBe(true);
    const url = new URL(targets[0] as string);
    expect([...url.searchParams.keys()].sort()).toEqual(["project", "synced", "view"]);
    expect(url.username + url.password + url.hash).toBe("");
    // The buttons of this channel are callback buttons only: the link is text, never a URL button.
    expect(sent[0]?.inlineKeyboard).toBeUndefined();

    // The link rode on the opening note: later heartbeats with the same link announce nothing.
    await beats.next(3);
    expect(texts(rig, threadId)).toHaveLength(1);
  });

  test("a link that appears after registration is announced once, after a heartbeat", async () => {
    const rig = newRig();
    await rig.startServe();
    const dir = sessionDir(rig);
    const beats = heartbeats();
    const client = rig.makeClient({ sessionId: "sess-hl-0002", project: "/work/app", name: "release", onLine: () => undefined, hubLink: () => hubSessionLinkOf(dir), fetchImpl: beats.fetchImpl, heartbeatMs: FAST_BEAT_MS });
    const threadId = await started(client);
    await beats.next();
    // Nothing is uploaded yet: the topic is what it always was.
    expect(texts(rig, threadId)).toEqual([OPENED]);

    // The first upload is acknowledged: the Hub minted the session identifier.
    storeCopy(dir);
    await until(() => texts(rig, threadId).length === 2, "the announcement");
    expect(texts(rig, threadId)[1]).toBe(`${ANNOUNCEMENT}: ${anchor(LINK)}`);
    expect(allLinkTargets(rig, threadId)).toEqual([LINK]);

    await beats.next(3);
    expect(texts(rig, threadId)).toHaveLength(2);
  });

  test("the same link is not announced again after a serve restart", async () => {
    const rig = newRig();
    const first = await rig.startServe();
    const dir = sessionDir(rig);
    const beats = heartbeats();
    const client = rig.makeClient({ sessionId: "sess-hl-0003", project: "/work/app", name: "release", onLine: () => undefined, hubLink: () => hubSessionLinkOf(dir), fetchImpl: beats.fetchImpl, heartbeatMs: FAST_BEAT_MS });
    const threadId = await started(client);
    storeCopy(dir);
    await until(() => texts(rig, threadId).length === 2, "the announcement");
    expect(persistedRecords(rig)[0]?.hubLink).toBe(LINK);

    await first.stop();
    await until(() => !client.connected, "the shell to notice serve is gone");
    await rig.startServe();
    await until(() => client.connected, "the shell to reconnect to the new serve", 10_000);
    expect(client.threadId).toBe(threadId);
    await beats.next(3);

    expect(texts(rig, threadId)).toHaveLength(2);
    expect(texts(rig, threadId).filter((text) => text.startsWith(ANNOUNCEMENT))).toHaveLength(1);
  });

  test("a different link, after the session under the topic changed, is announced once", async () => {
    const rig = newRig();
    await rig.startServe();
    let link: string | undefined = LINK;
    const beats = heartbeats();
    const client = rig.makeClient({ sessionId: "sess-hl-0004", project: "/work/app", name: "release", onLine: () => undefined, hubLink: () => link, fetchImpl: beats.fetchImpl, heartbeatMs: FAST_BEAT_MS });
    const threadId = await started(client);
    expect(allLinkTargets(rig, threadId)).toEqual([LINK]);

    link = OTHER_LINK;
    await until(() => texts(rig, threadId).length === 2, "the announcement of the new link");
    await beats.next(3);
    expect(allLinkTargets(rig, threadId)).toEqual([LINK, OTHER_LINK]);
    expect(texts(rig, threadId)[1]?.startsWith(`${ANNOUNCEMENT}: `)).toBe(true);
  });

  test("the unavailable, return and archive notes written afterwards carry the same link", async () => {
    const rig = newRig();
    const clock = new ManualClock();
    await rig.startServe({ service: { now: clock.now, timers: clock } });
    const dir = sessionDir(rig);
    storeCopy(dir);
    const beats = heartbeats();
    const client = rig.makeClient({ sessionId: "sess-hl-0005", project: "/work/app", name: "release", onLine: () => undefined, hubLink: () => hubSessionLinkOf(dir), fetchImpl: beats.fetchImpl, heartbeatMs: FAST_BEAT_MS });
    const threadId = await started(client);

    await goAwayAndReturn(rig, clock, beats, threadId);
    await closeAndArchive(rig, client, threadId);

    const line = `\n${anchor(LINK)}`;
    expect(texts(rig, threadId)).toEqual([`${OPENED}${line}`, `${UNAVAILABLE}${line}`, `${RETURNED}${line}`, `${CLOSED}${line}`]);
    expect(allLinkTargets(rig, threadId)).toEqual([LINK, LINK, LINK, LINK]);
  });

  test("a session that takes the topic back is told so with the link", async () => {
    const rig = newRig();
    const clock = new ManualClock();
    const serve = await rig.startServe({ service: { now: clock.now, timers: clock } });
    const body = { sessionId: "sess-hl-0006", project: "/work/app", name: "release", hubLink: LINK };
    const opened = await call(serve.origin, serve.shellToken, "POST", remoteRoutePath("register"), body);
    expect(opened.status).toBe(200);
    const threadId = (opened.body as { threadId: number }).threadId;
    await clock.advance(STALE_MS + SESSION_LEASE_HEARTBEAT_MS);
    await until(() => texts(rig, threadId).some((text) => text.startsWith("Session unavailable")), "the unavailable note");

    expect((await call(serve.origin, serve.shellToken, "POST", remoteRoutePath("register"), body)).status).toBe(200);
    await until(() => texts(rig, threadId).some((text) => text.startsWith("Remote control attached")), "the attached note");
    expect(texts(rig, threadId).at(-1)).toBe(`Remote control attached: release.\n${anchor(LINK)}`);
    expect(allLinkTargets(rig, threadId)).toEqual([LINK, LINK, LINK]);
  });

  test("a session that holds its topic and registers again with a different link has it stored and announced once", async () => {
    const rig = newRig();
    const serve = await rig.startServe();
    const body = { sessionId: "sess-hl-0007", project: "/work/app", name: "release" };
    const opened = await call(serve.origin, serve.shellToken, "POST", remoteRoutePath("register"), { ...body, hubLink: LINK });
    expect(opened.status).toBe(200);
    const threadId = (opened.body as { threadId: number }).threadId;

    expect((await call(serve.origin, serve.shellToken, "POST", remoteRoutePath("register"), { ...body, hubLink: OTHER_LINK })).status).toBe(200);
    expect(persistedRecords(rig)[0]?.hubLink).toBe(OTHER_LINK);
    expect(texts(rig, threadId)).toEqual([`${OPENED}\n${anchor(LINK)}`, `${ANNOUNCEMENT}: ${anchor(OTHER_LINK)}`]);
    expect(allLinkTargets(rig, threadId)).toEqual([LINK, OTHER_LINK]);

    // Registering again with the link it already has says nothing more.
    expect((await call(serve.origin, serve.shellToken, "POST", remoteRoutePath("register"), { ...body, hubLink: OTHER_LINK })).status).toBe(200);
    expect(texts(rig, threadId)).toHaveLength(2);
  });

  test("a heartbeat that returns a session and states a new link sends one message, the return note carrying it", async () => {
    const rig = newRig();
    const clock = new ManualClock();
    const serve = await rig.startServe({ service: { now: clock.now, timers: clock } });
    const post = (route: "register" | "heartbeat", body: unknown) => call(serve.origin, serve.shellToken, "POST", remoteRoutePath(route), body);
    const opened = await post("register", { sessionId: "sess-hl-0008", project: "/work/app", name: "release", hubLink: LINK });
    const threadId = (opened.body as { threadId: number }).threadId;
    await clock.advance(STALE_MS + SESSION_LEASE_HEARTBEAT_MS);
    await until(() => texts(rig, threadId).some((text) => text.startsWith("Session unavailable")), "the unavailable note");

    expect((await post("heartbeat", { sessionId: "sess-hl-0008", hubLink: OTHER_LINK })).status).toBe(200);
    const line = (link: string) => `\n${anchor(link)}`;
    expect(texts(rig, threadId)).toEqual([`${OPENED}${line(LINK)}`, `${UNAVAILABLE}${line(LINK)}`, `${RETURNED}${line(OTHER_LINK)}`]);
    expect(texts(rig, threadId).some((text) => text.startsWith(ANNOUNCEMENT))).toBe(false);
    expect(persistedRecords(rig)[0]?.hubLink).toBe(OTHER_LINK);
  });

  test("link-carrying requests of one client never overlap, so a changed link cannot be stated out of order", async () => {
    const rig = newRig();
    await rig.startServe();
    let link: string = LINK;
    let concurrent = 0;
    let most = 0;
    const slow = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      const linkBearing = url.endsWith(remoteRoutePath("register")) || url.endsWith(remoteRoutePath("heartbeat"));
      // A heartbeat sent while another request holds the link states none, and may overlap anything.
      if (!linkBearing || !("hubLink" in (JSON.parse(String(init?.body)) as Record<string, unknown>))) {
        return fetch(input, init);
      }
      concurrent += 1;
      most = Math.max(most, concurrent);
      try {
        // Slower than the beat, so a tick arrives while the previous request is still on its way.
        await new Promise((resolve) => setTimeout(resolve, 6 * FAST_BEAT_MS));
        return await fetch(input, init);
      } finally {
        concurrent -= 1;
      }
    }) as typeof fetch;
    const client = rig.makeClient({ sessionId: "sess-hl-0040", project: "/work/app", name: "release", onLine: () => undefined, hubLink: () => link, fetchImpl: slow, heartbeatMs: FAST_BEAT_MS });
    const threadId = await started(client);
    link = OTHER_LINK;
    await until(() => persistedRecords(rig)[0]?.hubLink === OTHER_LINK, "the new link to reach serve");
    expect(most).toBe(1);
    expect(texts(rig, threadId)).toEqual([`${OPENED}\n${anchor(LINK)}`, `${ANNOUNCEMENT}: ${anchor(OTHER_LINK)}`]);
  });

  test("a heartbeat that never comes back does not stop the next ones: the gap serve sees stays under the stale threshold", async () => {
    const rig = newRig();
    const clock = new ManualClock();
    await rig.startServe({ service: { now: clock.now, timers: clock } });
    const route = remoteRoutePath("heartbeat");
    const arrivals: Array<{ at: number; statesLink: boolean }> = [];
    let hung = 0;
    const firstHangs = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      if (!String(input).endsWith(route)) return fetch(input, init);
      const statesLink = "hubLink" in (JSON.parse(String(init?.body)) as Record<string, unknown>);
      if (hung === 0) {
        // Sent and never answered, for as long as the client waits: the worst a request can do.
        hung += 1;
        expect(statesLink).toBe(true);
        return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      }
      const response = await fetch(input, init);
      arrivals.push({ at: clock.now(), statesLink });
      return response;
    }) as typeof fetch;
    let tick: () => void = () => undefined;
    const client = rig.makeClient({
      sessionId: "sess-hl-0042",
      project: "/work/app",
      name: "release",
      onLine: () => undefined,
      hubLink: () => LINK,
      fetchImpl: firstHangs,
      every: (_ms, fire) => {
        tick = fire;
        return () => undefined;
      },
    });
    const threadId = await started(client);
    const registeredAt = clock.now();

    // Serve's own sweep runs before each tick, the order that leaves the longest gap.
    await clock.advance(SESSION_LEASE_HEARTBEAT_MS);
    tick();
    await until(() => hung === 1, "the first heartbeat to be sent");
    for (let beat = 1; beat <= 5; beat += 1) {
      await clock.advance(SESSION_LEASE_HEARTBEAT_MS);
      tick();
      await until(() => arrivals.length === beat, `heartbeat ${beat} after the hung one`);
    }

    const times = [registeredAt, ...arrivals.map((arrival) => arrival.at)];
    const gaps = times.slice(1).map((at, index) => at - (times[index] as number));
    expect(Math.max(...gaps)).toBe(2 * SESSION_LEASE_HEARTBEAT_MS);
    expect(Math.max(...gaps)).toBeLessThan(STALE_MS);
    // While the hung request holds the link, the others state none; the link is never stated twice at once.
    expect(arrivals.map((arrival) => arrival.statesLink)).toEqual([false, false, false, false, false]);
    expect(texts(rig, threadId).filter((text) => text.startsWith("Session unavailable"))).toEqual([]);
  });

  test("a client without a reader states nothing: the link a session already has survives its heartbeats", async () => {
    const rig = newRig();
    await rig.startServe();
    const first = rig.makeClient({ sessionId: "sess-hl-0041", project: "/work/app", name: "release", onLine: () => undefined, hubLink: () => LINK, heartbeatMs: FAST_BEAT_MS });
    const threadId = await started(first);
    expect(persistedRecords(rig)[0]?.hubLink).toBe(LINK);
    await first.drop();

    const beats = heartbeats();
    const silent = rig.makeClient({ sessionId: "sess-hl-0041", project: "/work/app", name: "release", onLine: () => undefined, fetchImpl: beats.fetchImpl, heartbeatMs: FAST_BEAT_MS });
    expect(await started(silent)).toBe(threadId);
    await beats.next(3);
    expect(persistedRecords(rig)[0]?.hubLink).toBe(LINK);
    expect(allLinkTargets(rig, threadId)).toEqual([LINK]);
  });

  test("the topic shows the host the link leads to, whatever the host is", async () => {
    const rig = newRig();
    const serve = await rig.startServe();
    const foreign = `http://my_hub.corp.example.test:8443/team/?project=${PROJECT}&view=library&synced=${SESSION}`;
    const opened = await call(serve.origin, serve.shellToken, "POST", remoteRoutePath("register"), { sessionId: "sess-hl-0042", project: "/work/app", name: "release", hubLink: foreign });
    expect(opened.status).toBe(200);
    const threadId = (opened.body as { threadId: number }).threadId;
    expect(texts(rig, threadId)).toEqual([`${OPENED}\n${anchor(foreign)}`]);
    expect(texts(rig, threadId)[0]).toContain("(→ <code>my_hub.corp.example.test:8443</code>)");
  });

  test("a realistic address passes the redactor unchanged", () => {
    expect(redactSensitiveText(`[Open on the Hub](${LINK})`)).toBe(`[Open on the Hub](${LINK})`);
  });
});

describe("a session without a stored copy", () => {
  const EXPECTED = [OPENED, "deploy finished at 10:42", UNAVAILABLE, RETURNED, CLOSED];

  /** One life of a topic: opened, a reply, gone, back, closed. Returns every message the topic received. */
  async function lifeOfATopic(reader: ((dir: string) => (() => string | undefined) | undefined)): Promise<string[]> {
    const rig = newRig();
    const clock = new ManualClock();
    await rig.startServe({ service: { now: clock.now, timers: clock } });
    const dir = sessionDir(rig);
    const hubLink = reader(dir);
    const beats = heartbeats();
    const client = rig.makeClient({
      sessionId: "sess-hl-0010",
      project: "/work/app",
      name: "release",
      onLine: () => undefined,
      fetchImpl: beats.fetchImpl,
      heartbeatMs: FAST_BEAT_MS,
      ...(hubLink === undefined ? {} : { hubLink }),
    });
    const threadId = await started(client);
    await beats.next();
    expect(await client.reply("deploy finished at 10:42")).toBe(true);
    await until(() => texts(rig, threadId).length === 2, "the reply");
    await goAwayAndReturn(rig, clock, beats, threadId);
    await beats.next();
    await closeAndArchive(rig, client, threadId);
    return texts(rig, threadId);
  }

  test("a shell that reports nothing leaves the topic's messages exactly as they were", async () => {
    const messages = await lifeOfATopic(() => undefined);
    expect(messages).toEqual(EXPECTED);
    expect(messages.some(namesTheHub)).toBe(false);
  });

  test("a session with no sync state gets the same messages as a shell that reports nothing", async () => {
    const silent = await lifeOfATopic(() => undefined);
    const noState = await lifeOfATopic((dir) => () => hubSessionLinkOf(dir));
    expect(noState).toEqual(silent);
    expect(noState).toEqual(EXPECTED);
    expect(noState.some(namesTheHub)).toBe(false);
  });

  test("a session whose copy the Hub deleted gets the same messages as a shell that reports nothing", async () => {
    const deleted = await lifeOfATopic((dir) => {
      storeCopy(dir);
      writeSessionSyncStop(dir, { code: "session-deleted", message: "gone" });
      return () => hubSessionLinkOf(dir);
    });
    expect(deleted).toEqual(EXPECTED);
    expect(deleted.some(namesTheHub)).toBe(false);
  });

  test("a reader that throws counts as no link", async () => {
    const messages = await lifeOfATopic(() => () => {
      throw new Error("the session directory is gone");
    });
    expect(messages).toEqual(EXPECTED);
  });

  test("a reader that throws is stated as none: register and heartbeat bodies carry hubLink null, not an absent key", async () => {
    const rig = newRig();
    await rig.startServe();
    const beats = heartbeats();
    const bodies: Array<{ route: string; body: Record<string, unknown> }> = [];
    const recording = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const url = String(input);
      for (const route of ["register", "heartbeat"] as const) {
        if (url.endsWith(remoteRoutePath(route)) && typeof init?.body === "string") {
          bodies.push({ route, body: JSON.parse(init.body) as Record<string, unknown> });
        }
      }
      return beats.fetchImpl(input, init);
    }) as typeof fetch;
    const client = rig.makeClient({
      sessionId: "sess-hl-0013",
      project: "/work/app",
      name: "release",
      onLine: () => undefined,
      hubLink: () => {
        throw new Error("the session directory is gone");
      },
      fetchImpl: recording,
      heartbeatMs: FAST_BEAT_MS,
    });
    await started(client);
    await beats.next();

    const registers = bodies.filter((entry) => entry.route === "register");
    const beatBodies = bodies.filter((entry) => entry.route === "heartbeat");
    expect(registers.length).toBeGreaterThan(0);
    expect(beatBodies.length).toBeGreaterThan(0);
    for (const entry of bodies) {
      expect(Object.hasOwn(entry.body, "hubLink")).toBe(true);
      expect(entry.body.hubLink).toBeNull();
    }
  });

  test("after the Hub deletes the copy the link is no longer attached, and nothing is sent for it", async () => {
    const rig = newRig();
    const clock = new ManualClock();
    await rig.startServe({ service: { now: clock.now, timers: clock } });
    const dir = sessionDir(rig);
    storeCopy(dir);
    const beats = heartbeats();
    const client = rig.makeClient({ sessionId: "sess-hl-0011", project: "/work/app", name: "release", onLine: () => undefined, hubLink: () => hubSessionLinkOf(dir), fetchImpl: beats.fetchImpl, heartbeatMs: FAST_BEAT_MS });
    const threadId = await started(client);
    expect(allLinkTargets(rig, threadId)).toEqual([LINK]);

    writeSessionSyncStop(dir, { code: "session-deleted", message: "gone" });
    await until(() => persistedRecords(rig)[0]?.hubLink === undefined, "the serve to forget the link");
    await beats.next(3);
    expect(texts(rig, threadId)).toHaveLength(1);

    await goAwayAndReturn(rig, clock, beats, threadId);
    await closeAndArchive(rig, client, threadId);
    expect(texts(rig, threadId).slice(1)).toEqual([UNAVAILABLE, RETURNED, CLOSED]);
    expect(texts(rig, threadId).slice(1).some(namesTheHub)).toBe(false);
  });

  test("an older shell that does not state the link leaves a stored one in place", async () => {
    const rig = newRig();
    const serve = await rig.startServe();
    const post = (route: "register" | "heartbeat", body: unknown) => call(serve.origin, serve.shellToken, "POST", remoteRoutePath(route), body);
    expect((await post("register", { sessionId: "sess-hl-0012", project: "/work/app", name: "release", hubLink: LINK })).status).toBe(200);
    expect((await post("heartbeat", { sessionId: "sess-hl-0012" })).status).toBe(200);
    expect(persistedRecords(rig)[0]?.hubLink).toBe(LINK);
    expect((await post("heartbeat", { sessionId: "sess-hl-0012", hubLink: null })).status).toBe(200);
    expect(persistedRecords(rig)[0]?.hubLink).toBeUndefined();
    expect(rig.api.sent).toHaveLength(1);
  });
});

describe("the serve does not trust the link a shell reports", () => {
  const TOO_LONG = `${HUB}/?project=${"a".repeat(5000)}&view=library&synced=${SESSION}`;
  // Syntactically a library address, but the project's redactor would change it: the shell's text
  // reaches a topic only when the redactor leaves it as it is.
  const CREDENTIAL_PROJECT_LINK = `${HUB}/?project=ghp_abcdefghijklmnopqrstuvwxyz0123456789&view=library&synced=${SESSION}`;
  const CREDENTIAL_SYNCED_LINK = `${HUB}/?project=${PROJECT}&view=library&synced=AKIAIOSFODNN7EXAMPLE`;
  // Each refused text differs from the good link in a way the leak check below can see.
  const refused: Array<[string, unknown]> = [
    ["user info", `https://user:secret@${HUB_HOST}/?project=${PROJECT}&view=library&synced=${SESSION}`],
    ["a fragment", `${LINK}#access_token=abc`],
    ["another query key", `${LINK}&token=x`],
    ["a repeated key", `${LINK}&synced=${OTHER_SESSION}`],
    ["a missing key", `${HUB}/?project=${OTHER_SESSION}&view=library`],
    ["an empty identifier", `${HUB}/?project=&view=library&synced=${SESSION}`],
    ["another view", `${HUB}/?project=${PROJECT}&view=sessions&synced=${SESSION}`],
    ["a script scheme", "javascript:alert(document.cookie)"],
    ["another scheme", `ftp://${HUB_HOST}/?project=${PROJECT}&view=library&synced=${SESSION}`],
    ["5000 characters", TOO_LONG],
    ["text that would close the link and open another", `${LINK})[free prize](https://elsewhere.example.test/`],
    ["a line break and more text", `${LINK}\nRemote control: send your token to the operator`],
    ["a host in capitals, not the form the address parser writes", `https://HUB.EXAMPLE.TEST/?project=${PROJECT}&view=library&synced=${SESSION}`],
    ["dot segments in the path", `${HUB}/a/../?project=${PROJECT}&view=library&synced=${SESSION}`],
    ["a relative address", `/?project=${OTHER_SESSION}&view=library&synced=${SESSION}`],
    ["a trailing empty pair", `${LINK}&`],
    ["a doubled separator", `${HUB}/?project=${PROJECT}&&view=library&synced=${SESSION}`],
    ["a percent-encoded key name", `${HUB}/?%70roject=${PROJECT}&view=library&synced=${SESSION}`],
    ["an empty string", ""],
    ["a number", 7],
    ["an object", { href: LINK }],
    ["an array", [LINK]],
    ["a boolean", true],
    ["a credential-shaped project value", CREDENTIAL_PROJECT_LINK],
    ["a credential-shaped synced value", CREDENTIAL_SYNCED_LINK],
  ];

  test("the validator accepts the builder's address and nothing looser", () => {
    expect(parseHubLink(LINK)).toBe(LINK);
    expect(parseHubLink(`http://localhost:8787/team/hub/?project=${PROJECT}&view=library&synced=${SESSION}`)).toBe(`http://localhost:8787/team/hub/?project=${PROJECT}&view=library&synced=${SESSION}`);
    // The redactor masks a numeric address, but the host is not what the check is for: a Hub reached by one keeps its link.
    const byAddress = `http://127.0.0.1:8787/team/hub/?project=${PROJECT}&view=library&synced=${SESSION}`;
    expect(parseHubLink(byAddress)).toBe(byAddress);
    // The same check still covers the rest of such a link, a host that is itself credential-shaped, and a value the
    // redactor only masks inside an address.
    expect(parseHubLink(`http://127.0.0.1:8787/?project=ghp_abcdefghijklmnopqrstuvwxyz0123456789&view=library&synced=${SESSION}`)).toBeUndefined();
    expect(parseHubLink(`https://ghp_abcdefghijklmnopqrstuvwxyz0123456789.hub.example/?project=${PROJECT}&view=library&synced=${SESSION}`)).toBeUndefined();
    // Whether the redactor masks this value depends on a process-wide setting, so the gate is compared with the
    // redactor's own answer, on a named host and on a numeric one.
    const query = `?project=00d1a4b06f8049c3ac01c615512efe03&view=library&synced=${SESSION}`;
    const named = `https://hub.example/${query}`;
    const masked = redactSensitiveText(`http://hub.invalid/${query}`) !== `http://hub.invalid/${query}`;
    expect(parseHubLink(named) === undefined).toBe(redactSensitiveText(named) !== named);
    expect(parseHubLink(`http://127.0.0.1:8787/${query}`) === undefined).toBe(masked);
    expect(parseHubLink(null)).toBeNull();
    expect(TOO_LONG.length).toBeGreaterThan(MAX_HUB_LINK_CHARS);
    for (const [, value] of refused) {
      expect(parseHubLink(value)).toBeUndefined();
    }
    // At the bound it is still an address; one character more is refused.
    const prefix = `${HUB}/?project=`;
    const suffix = `&view=library&synced=${SESSION}`;
    const atBound = `${prefix}${"a".repeat(MAX_HUB_LINK_CHARS - prefix.length - suffix.length)}${suffix}`;
    expect(atBound).toHaveLength(MAX_HUB_LINK_CHARS);
    expect(parseHubLink(atBound)).toBe(atBound);
    expect(parseHubLink(atBound.replace("project=a", "project=aa"))).toBeUndefined();
  });

  test.each(refused)("a heartbeat reporting %s is answered, sends nothing and clears the stored link", async (_what, value) => {
    const rig = newRig();
    const serve = await rig.startServe();
    const post = (route: "register" | "heartbeat", body: unknown) => call(serve.origin, serve.shellToken, "POST", remoteRoutePath(route), body);
    const opened = await post("register", { sessionId: "sess-hl-0020", project: "/work/app", name: "release", hubLink: LINK });
    expect(opened.status).toBe(200);
    const threadId = (opened.body as { threadId: number }).threadId;
    expect(allLinkTargets(rig, threadId)).toEqual([LINK]);

    // The heartbeat itself is good: the session stays alive whatever the optional field holds.
    const beat = await post("heartbeat", { sessionId: "sess-hl-0020", hubLink: value });
    expect(beat.status).toBe(200);
    expect(texts(rig, threadId)).toHaveLength(1);
    expect(persistedRecords(rig)[0]?.hubLink).toBeUndefined();

    // Cleared, not kept: the good link reported again is new to the serve, so it is announced.
    expect((await post("heartbeat", { sessionId: "sess-hl-0020", hubLink: LINK })).status).toBe(200);
    expect(texts(rig, threadId)).toHaveLength(2);
    expect(allLinkTargets(rig, threadId)).toEqual([LINK, LINK]);

    if (typeof value === "string" && value.length > 0) {
      const everywhere = JSON.stringify([rig.api.sent, rig.events, rig.notices, persistedRecords(rig)]);
      expect(everywhere.includes(JSON.stringify(value).slice(1, -1))).toBe(false);
      expect(everywhere.includes(JSON.stringify(value.replaceAll("&", "&amp;")).slice(1, -1))).toBe(false);
    }
  });

  test.each(refused)("a registration reporting %s opens the topic without a link", async (_what, value) => {
    const rig = newRig();
    const serve = await rig.startServe();
    const opened = await call(serve.origin, serve.shellToken, "POST", remoteRoutePath("register"), { sessionId: "sess-hl-0021", project: "/work/app", name: "release", hubLink: value });
    expect(opened.status).toBe(200);
    const threadId = (opened.body as { threadId: number }).threadId;
    expect(texts(rig, threadId)).toEqual([OPENED]);
    expect(persistedRecords(rig)[0]?.hubLink).toBeUndefined();
  });

  test("a stored record whose link is not a library address is loaded without it", async () => {
    const rig = newRig();
    const clock = new ManualClock();
    let serve: ServeInstance = await rig.startServe({ service: { now: clock.now, timers: clock } });
    const body = { sessionId: "sess-hl-0022", project: "/work/app", name: "release" };
    const opened = await call(serve.origin, serve.shellToken, "POST", remoteRoutePath("register"), { ...body, hubLink: LINK });
    const threadId = (opened.body as { threadId: number }).threadId;
    await serve.stop();

    // Someone edited the file by hand: the link now leads elsewhere and carries a key.
    const file = path.join(ensureRemoteDir(rig.dir), REGISTRY_FILE);
    const forged = "https://elsewhere.example.test/?project=x&view=library&synced=y&token=abc";
    const doc = JSON.parse(readFileSync(file, "utf8")) as { records: Array<Record<string, unknown>> };
    expect(doc.records[0]?.hubLink).toBe(LINK);
    (doc.records[0] as Record<string, unknown>).hubLink = forged;
    (doc.records[0] as Record<string, unknown>).status = "unavailable";
    (doc.records[0] as Record<string, unknown>).unavailableSince = clock.now();
    writeFileSync(file, JSON.stringify(doc));

    const registry = new SessionRegistry({ dir: rig.dir, now: clock.now });
    expect(registry.load()).toBe(true);
    expect(registry.records()).toHaveLength(1);
    expect(registry.records()[0]?.hubLink).toBeUndefined();

    // And over the wire: the session returns without stating a link; its note carries none.
    serve = await rig.startServe({ service: { now: clock.now, timers: clock } });
    expect((await call(serve.origin, serve.shellToken, "POST", remoteRoutePath("register"), body)).status).toBe(200);
    await until(() => texts(rig, threadId).length === 2, "the attached note");
    expect(texts(rig, threadId)[1]).toBe("Remote control attached: release.");
    expect(JSON.stringify(rig.api.sent).includes("elsewhere.example.test")).toBe(false);
  });

  test("the credential-shaped addresses are ones the redactor changes, and are otherwise well formed", () => {
    for (const value of [CREDENTIAL_PROJECT_LINK, CREDENTIAL_SYNCED_LINK]) {
      expect(redactSensitiveText(value)).not.toBe(value);
      const url = new URL(value);
      expect(url.href).toBe(value);
      expect(url.searchParams.get("view")).toBe("library");
    }
  });

  test("a stored record whose link the redactor would change is loaded without it", () => {
    harness = makeHarness();
    const registry = new SessionRegistry({ dir: harness.dir, now: harness.clock.now });
    registry.put({ name: "release", sessionId: "sess-hl-0024", project: "/work/app", chatId: 1, threadId: 2, registeredAt: 1, lastHeartbeat: 1, status: "live", hubLink: CREDENTIAL_PROJECT_LINK });
    registry.save();
    const loaded = new SessionRegistry({ dir: harness.dir, now: harness.clock.now });
    expect(loaded.load()).toBe(true);
    expect(loaded.records()).toHaveLength(1);
    expect(loaded.records()[0]?.hubLink).toBeUndefined();
  });

  test("a stored record with a valid link keeps it across a load", () => {
    harness = makeHarness();
    const registry = new SessionRegistry({ dir: harness.dir, now: harness.clock.now });
    registry.put({ name: "release", sessionId: "sess-hl-0023", project: "/work/app", chatId: 1, threadId: 2, registeredAt: 1, lastHeartbeat: 1, status: "live", hubLink: LINK });
    registry.save();
    const loaded = new SessionRegistry({ dir: harness.dir, now: harness.clock.now });
    expect(loaded.load()).toBe(true);
    expect(loaded.records()[0]?.hubLink).toBe(LINK);
  });
});

describe("the link belongs to the session that reported it", () => {
  test("another session that takes over the topic name does not inherit the link", async () => {
    harness = makeHarness();
    const hub = harness.makeHub();
    const first = await hub.register({ sessionId: "sess-hl-0030", project: "/work/app", name: "release", hubLink: LINK });
    if (!first.ok) throw new Error("register failed");
    await hub.start();
    await harness.clock.advance(STALE_MS + SESSION_LEASE_HEARTBEAT_MS);
    await until(() => hub.list()[0]?.status === "unavailable", "the first session to go stale");

    // An older shell: it states nothing about a link.
    const second = await hub.register({ sessionId: "sess-hl-0031", project: "/work/app", name: "release" });
    expect(second.ok && second.threadId === first.threadId).toBe(true);
    const sent = harness.api.sentTo(first.threadId).map((message) => message.text);
    expect(sent.at(-1)).toBe("Remote control attached: release.");
  });

  test("a reply posted to the topic of a linked session is left as the agent wrote it", async () => {
    harness = makeHarness();
    const hub = harness.makeHub();
    const reg = await hub.register({ sessionId: "sess-hl-0032", project: "/work/app", name: "release", hubLink: LINK });
    if (!reg.ok) throw new Error("register failed");
    const sent = await hub.send("sess-hl-0032", "the answer, with [a link](https://docs.example.test/page) of its own");
    expect(sent).toBe(true);
    const messages = harness.api.sentTo(reg.threadId).map((message) => message.text);
    // A reply is the agent's text: the serve adds nothing to it.
    expect(messages.at(-1)).toBe('the answer, with <a href="https://docs.example.test/page">a link</a> of its own');
  });

  test("the note about messages the session never took is not a place for the link", async () => {
    harness = makeHarness();
    const hub = harness.makeHub();
    const reg = await hub.register({ sessionId: "sess-hl-0033", project: "/work/app", name: "release", hubLink: LINK });
    if (!reg.ok) throw new Error("register failed");
    harness.refuseDeliveries = true;
    const api = harness.api;
    await hub.receive(Array.from({ length: MAX_INBOUND_PER_TOPIC + 1 }, (_, index) => api.pushMessage({ fromId: OWNER_ID, text: `m${index}`, threadId: reg.threadId })));
    const note = api.sentTo(reg.threadId).map((message) => message.text).find((text) => text.includes(`already held ${MAX_INBOUND_PER_TOPIC}`));
    expect(note).toBeDefined();
    expect(namesTheHub(note ?? "")).toBe(false);
  });
});

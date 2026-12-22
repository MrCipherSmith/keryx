import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";
import { HUB_SESSION_PULL, HUB_SESSIONS, HubSessions, type HubConnection } from "./hubSessions";
import { HUB_SHARE, HUB_SHARE_STATES, HUB_SHARE_TURN } from "./hubShare";
import { SESSION_SYNC, SESSION_SYNC_STATES } from "./sessionSync";

// The desktop copies keryx's wire names and state lists instead of importing them (hubSessions.ts, hubShare.ts,
// sessionSync.ts). These tests hold each copy to keryx's own module, as terminalRuns.test.ts does for the terminal
// results: a state or a field keryx adds fails here, instead of being dropped silently by the desktop's readers.

const keryxFile = (path: string): URL => new URL(`../../../../src/acp/${path}`, import.meta.url);
const keryxModule = <T,>(path: string): Promise<T> => import(keryxFile(path).href) as Promise<T>;
const keryxSource = (path: string): string => readFileSync(fileURLToPath(keryxFile(path)), "utf8");

/** The string literals of a union written in keryx's source. */
const literals = (union: string): string[] => Array.from(union.matchAll(/"([^"]+)"/g), (match) => match[1]!);

describe("the desktop's copies of keryx's Hub wire contract are keryx's", () => {
  test("the two requests and the three update names", async () => {
    const profile = await keryxModule<{ KERYX_ACP_EXTENSION_METHODS: { hubSessions: string; hubSessionPull: string } }>("profile.ts");
    const protocol = await keryxModule<{ KERYX_HUB_SHARE_UPDATE: string; KERYX_HUB_SHARE_TURN_UPDATE: string; KERYX_SESSION_SYNC_UPDATE: string }>("protocol.ts");
    expect(HUB_SESSIONS).toBe(profile.KERYX_ACP_EXTENSION_METHODS.hubSessions);
    expect(HUB_SESSION_PULL).toBe(profile.KERYX_ACP_EXTENSION_METHODS.hubSessionPull);
    expect(HUB_SHARE).toBe(protocol.KERYX_HUB_SHARE_UPDATE);
    expect(HUB_SHARE_TURN).toBe(protocol.KERYX_HUB_SHARE_TURN_UPDATE);
    expect(SESSION_SYNC).toBe(protocol.KERYX_SESSION_SYNC_UPDATE);
  });

  test("the share states and the sync states are the ones keryx's update types name", () => {
    // keryx declares the states as types only, so they are read from its source.
    const protocol = keryxSource("protocol.ts");
    const share = /readonly hubShare: \{ readonly state: ([^}]+)\}/.exec(protocol)?.[1];
    const sync = /export interface AcpSessionSyncState \{\s*readonly state: ([^;]+);/.exec(protocol)?.[1];
    expect(share).not.toBeUndefined();
    expect(sync).not.toBeUndefined();
    expect([...HUB_SHARE_STATES].sort()).toEqual(literals(share!).sort());
    expect([...SESSION_SYNC_STATES].sort()).toEqual(literals(sync!).sort());
  });

  test("a listed session has the fields keryx's row has, and the desktop reads every one of them", async () => {
    const body = /export interface AcpHubSession \{([\s\S]*?)\n\}/.exec(keryxSource("hub-sessions.ts"))?.[1];
    expect(body).not.toBeUndefined();
    const fields = Array.from(body!.matchAll(/^ {2}(\w+)(\??):/gm), (match) => ({ name: match[1]!, optional: match[2] === "?" }));
    expect(fields.filter((field) => field.optional).map((field) => field.name)).toEqual(["localSessionId"]);

    // A row with exactly keryx's fields is read whole: none is dropped on the way to the group.
    const wire = {
      id: "h1", title: "T", ownerLabel: "O", visibility: "project", machineLabel: "M", projectPath: "/p", syncedAt: "2026-01-01T00:00:00.000Z",
      git: { remote: "r", branch: "b", head: "h", dirty: true }, lineCount: 3, fromThisInstallation: true, localSessionId: "l1",
    };
    expect(Object.keys(wire).sort()).toEqual(fields.map((field) => field.name).sort());
    const connection: HubConnection = { extensions: [HUB_SESSIONS, HUB_SESSION_PULL], request: async <T,>() => ({ sessions: [wire] }) as T };
    const hub = new HubSessions({ opened: async () => {} });
    await hub.load(connection, "/work/here");
    expect(hub.state.rows).toEqual([wire as never]);
  });
});

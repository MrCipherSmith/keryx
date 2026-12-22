// R4: the session feed merges the remote registry, session leases and bus presence, read-only,
// and says which sources it covered. Pending counts come from the assistant's own rows.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ADDRESS_BOOK_ENV, addressBookPath, storeDesktopProjects, writeAddressBook, type AddressBookEntry } from "./address-book";
import { submitRequest } from "./broker";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { listProjects, registerProject } from "../lib/project-registry";
import { ensureRemoteDir } from "../remote/paths";
import { listLiveSessions, type FeedCandidate } from "./session-feed";
import type { AssistantRequest } from "./types";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-feed-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
});

function candidate(sessionId: string, name: string, project = "/work/demo"): FeedCandidate {
  return { sessionId, name, project };
}

function pendingRequest(id: string, sessionId: string): AssistantRequest {
  return {
    id,
    sessionId,
    project: "/work/demo",
    class: "read-only-tool",
    kind: "permission",
    tool: "Read",
    args: {},
    reason: "read",
    raisedAt: "2026-12-14T10:00:00.000Z",
    sessionStateRef: "t1",
  };
}

const noProjects = (): readonly { path: string }[] => [{ path: "/work/demo" }];

describe("the projects the feed walks (ADR-0005)", () => {
  const flagBefore = process.env[ADDRESS_BOOK_ENV];
  afterEach(() => {
    if (flagBefore === undefined) delete process.env[ADDRESS_BOOK_ENV];
    else process.env[ADDRESS_BOOK_ENV] = flagBefore;
  });

  const entry = (handle: string, folder: string, extra: Partial<AddressBookEntry> = {}): AddressBookEntry => ({ handle, name: handle, path: folder, sources: ["desktop"], ...extra });

  async function walked(): Promise<{ walked: string[]; sessions: string[] }> {
    const seen: string[] = [];
    const feed = await listLiveSessions({
      dir,
      remote: () => [],
      presence: () => [],
      leases: (project) => {
        seen.push(path.basename(project));
        return [candidate(`lease-${path.basename(project)}`, "x", project)];
      },
    });
    return { walked: seen, sessions: feed.sessions.map((row) => row.sessionId) };
  }

  /** `registered` is in the registry and the book; `from-desktop` and `hung` (stale) are in the book only. */
  function machine(): void {
    const registered = path.join(dir, "registered");
    mkdirSync(path.join(registered, ".metaproject"), { recursive: true });
    expect(registerProject(registered, { dir, displayName: "registered" }).ok).toBe(true);
    const known = listProjects(dir)[0]?.path ?? registered;
    writeAddressBook(dir, {
      schemaVersion: 1,
      refreshedAt: "2026-12-21T09:00:00.000Z",
      projects: [entry("registered", `${known}/`), entry("from-desktop", "/work/from-desktop"), entry("hung", "/mnt/hung", { stale: true })],
      skipped: 0,
      warnings: [],
    });
  }

  test("flag on: a project only the address book holds is walked too, a registered one once, a stale one never", async () => {
    machine();
    process.env[ADDRESS_BOOK_ENV] = "1";
    const result = await walked();
    expect(result.walked).toEqual(["registered", "from-desktop"]);
    expect([...result.sessions].sort()).toEqual(["lease-from-desktop", "lease-registered"]);
  });

  test("flag off, or a book that cannot be read: the registry alone", async () => {
    machine();
    process.env[ADDRESS_BOOK_ENV] = "0";
    expect((await walked()).walked).toEqual(["registered"]);
    process.env[ADDRESS_BOOK_ENV] = "1";
    writeOwnerOnlyFileAtomic(addressBookPath(dir), "not json");
    expect((await walked()).walked).toEqual(["registered"]);
  });

  /** The lease and bus walks over the default project list, with Desktop's list as the client stated it. */
  async function walkedWithDesktop(desktop: (() => readonly { path: string }[] | undefined) | undefined): Promise<{ leases: string[]; bus: string[]; sessions: string[] }> {
    const leases: string[] = [];
    const bus: string[] = [];
    const feed = await listLiveSessions({
      dir,
      remote: () => [],
      presence: (project) => {
        bus.push(path.basename(project));
        return [];
      },
      leases: (project) => {
        leases.push(path.basename(project));
        return [candidate(`lease-${path.basename(project)}`, "x", project)];
      },
      ...(desktop !== undefined ? { desktop } : {}),
    });
    return { leases, bus, sessions: feed.sessions.map((row) => row.sessionId) };
  }

  test("a project only Desktop knows (never set up with keryx) is walked for leases, not for bus presence; a known one once", async () => {
    machine();
    process.env[ADDRESS_BOOK_ENV] = "1";
    const result = await walkedWithDesktop(() => [{ path: "/work/plain-folder" }, { path: "/work/from-desktop/" }, { path: listProjects(dir)[0]?.path ?? "" }]);
    expect(result.leases).toEqual(["registered", "from-desktop", "plain-folder"]);
    expect(result.bus).toEqual(["registered", "from-desktop"]);
    expect(result.sessions).toContain("lease-plain-folder");
  });

  test("Desktop's projects are walked with the address book off too", async () => {
    machine();
    process.env[ADDRESS_BOOK_ENV] = "0";
    const result = await walkedWithDesktop(() => [{ path: "/work/plain-folder" }]);
    expect(result.leases).toEqual(["registered", "plain-folder"]);
    expect(result.bus).toEqual(["registered"]);
  });

  test("before a client states Desktop's list, the stored copy is used; a stated empty list replaces it", async () => {
    machine();
    process.env[ADDRESS_BOOK_ENV] = "0";
    storeDesktopProjects(dir, [{ path: "/work/stored-folder" }]);
    expect((await walkedWithDesktop(undefined)).leases).toEqual(["registered", "stored-folder"]);
    expect((await walkedWithDesktop(() => undefined)).leases).toEqual(["registered", "stored-folder"]);
    expect((await walkedWithDesktop(() => [])).leases).toEqual(["registered"]);
  });
});

describe("listLiveSessions", () => {
  test("merges the three sources, dedups by session id and keeps the first source in priority order", async () => {
    const feed = await listLiveSessions({
      dir,
      projects: noProjects,
      remote: () => [candidate("s1", "api")],
      presence: () => [candidate("s1", "api-bus"), candidate("s2", "web")],
      leases: () => [candidate("s2", "web-lease"), candidate("s3", "docs")],
    });

    expect(feed.sessions.map((row) => [row.sessionId, row.name, row.source])).toEqual([
      ["s1", "api", "remote-registry"],
      ["s2", "web", "bus-presence"],
      ["s3", "docs", "session-lease"],
    ]);
    expect(feed.sessions.find((row) => row.sessionId === "s2")?.seenBy).toEqual(["bus-presence", "session-lease"]);
    expect(feed.sources.map((entry) => [entry.source, entry.status])).toEqual([
      ["remote-registry", "ok"],
      ["session-lease", "ok"],
      ["bus-presence", "ok"],
    ]);
    expect(feed.sourcesCovered).toEqual(["remote-registry", "session-lease", "bus-presence"]);
  });

  test("a source that throws is recorded as unavailable and the others still answer", async () => {
    const feed = await listLiveSessions({
      dir,
      projects: noProjects,
      remote: () => {
        throw new Error("registry exploded");
      },
      presence: () => Promise.reject(new Error("bus down")),
      leases: () => [candidate("s3", "docs")],
    });

    expect(feed.sessions.map((row) => row.sessionId)).toEqual(["s3"]);
    const remote = feed.sources.find((entry) => entry.source === "remote-registry");
    expect(remote?.status).toBe("unavailable");
    expect(remote?.reason).toContain("registry exploded");
    expect(feed.sources.find((entry) => entry.source === "bus-presence")?.status).toBe("unavailable");
    expect(feed.sourcesCovered).toEqual(["session-lease"]);
  });

  test("pendingCount comes from the assistant's own rows by session id; a session that never opted in reads 0", async () => {
    submitRequest(pendingRequest("r1", "s1"), dir);
    submitRequest(pendingRequest("r2", "s1"), dir);
    submitRequest(pendingRequest("r3", "s2"), dir);

    const feed = await listLiveSessions({
      dir,
      projects: noProjects,
      remote: () => [candidate("s1", "api"), candidate("s2", "web"), candidate("s9", "quiet")],
      presence: () => [],
      leases: () => [],
    });

    expect(Object.fromEntries(feed.sessions.map((row) => [row.sessionId, row.pendingCount]))).toEqual({ s1: 2, s2: 1, s9: 0 });
  });

  test("a project failing in a per-project source does not remove the sessions of the others", async () => {
    const feed = await listLiveSessions({
      dir,
      projects: () => [{ path: "/work/a" }, { path: "/work/b" }],
      remote: () => [],
      presence: (project) => {
        if (project === "/work/a") throw new Error("not a repository");
        return [candidate("s2", "web", project)];
      },
      leases: () => [],
    });

    expect(feed.sessions.map((row) => row.sessionId)).toEqual(["s2"]);
    const bus = feed.sources.find((entry) => entry.source === "bus-presence");
    expect(bus?.status).toBe("partial");
    expect(bus?.reason).toContain("/work/a");
    expect(feed.sourcesCovered).toContain("bus-presence");
  });

  test("the default readers: an absent registry file is unavailable, a present one lists only live records, and the feed never rewrites it", async () => {
    const absent = await listLiveSessions({ dir, projects: () => [], presence: () => [], leases: () => [] });
    expect(absent.sources.find((entry) => entry.source === "remote-registry")?.status).toBe("unavailable");

    ensureRemoteDir(dir);
    const file = path.join(ensureRemoteDir(dir), "sessions.json");
    const record = (name: string, sessionId: string, status: string) => ({
      name,
      sessionId,
      project: "/work/demo",
      chatId: 1,
      threadId: 2,
      registeredAt: 1,
      lastHeartbeat: 1,
      status,
    });
    const body = `${JSON.stringify({ version: 2, records: [record("api", "s1", "live"), record("old", "s0", "unavailable"), { bogus: true }] }, null, 2)}\n`;
    writeOwnerOnlyFileAtomic(file, body);

    const feed = await listLiveSessions({ dir, projects: () => [], presence: () => [], leases: () => [] });
    expect(feed.sessions.map((row) => [row.sessionId, row.name, row.project])).toEqual([["s1", "api", "/work/demo"]]);
    expect(feed.sources.find((entry) => entry.source === "remote-registry")?.status).toBe("ok");
    // Read-only: the stored heartbeat is not reset the way SessionRegistry.load() does.
    const again = await listLiveSessions({ dir, projects: () => [], presence: () => [], leases: () => [] });
    expect(again.sessions.length).toBe(1);
  });

  test("the default project, lease and bus readers run over a registered project with no sessions", async () => {
    const project = path.join(dir, "proj");
    mkdirSync(path.join(project, ".metaproject"), { recursive: true });
    expect(registerProject(project, { dir }).ok).toBe(true);

    const feed = await listLiveSessions({ dir, dataDir: path.join(dir, "data") });
    expect(feed.sessions).toEqual([]);
    expect(feed.sources.find((entry) => entry.source === "session-lease")?.status).toBe("ok");
    expect(feed.sources.find((entry) => entry.source === "bus-presence")?.status).toBe("ok");
  });
});

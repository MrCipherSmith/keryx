import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { liveShellSyncedHeader, type LiveShellSummary } from "../../remote-control/live-shell";
import { syncedSessionArchivePath, syncedSessionPath, syncedSessionsPath, syncedSessionVisibilityPath, type SyncedSession } from "./contract";
import { bearer, createSyncHarness, origin, type Person, type SyncHarness } from "./hub-harness.test-support";
import { browserCall, cookieCall, onlineMachine, seedSession, type Web } from "./library-harness.test-support";

/**
 * A live share that names its stored session (hub-session-sync phase 6b, package AC-32).
 *
 * The machine says which stored session a live shell belongs to; the Hub keeps that apart from the
 * summary every reader gets, and hands it out per reader: only to someone the library would let read
 * that stored session. The identifier is a pointer, never a grant: the library answers for itself.
 */

type Machine = Awaited<ReturnType<typeof onlineMachine>>;
type Archive = { lines?: { seq: number; line: { content?: unknown } }[]; error?: { code: string } };

const LIVE = (projectId: string): string => `/hub/v2/projects/${projectId}/live-shells`;

let h: SyncHarness;
let projectId: string;
let owner: Person;
let member: Person;
let ownerToken: string;
let ownerWeb: Web;
let memberWeb: Web;
let operatorWeb: Web;
let agentWeb: Web;

beforeAll(async () => {
  h = createSyncHarness({
    prefix: "hub-live-share-library-",
    roles: [{ email: "owner@example.com", role: "operator" }, { email: "member@example.com", role: "operator" }],
  });
  owner = await h.signIn();
  member = await h.signIn({ sub: "person-b", email: "member@example.com" });
  ownerWeb = cookieCall(h, owner);
  memberWeb = cookieCall(h, member);
  const project = await ownerWeb("/hub/v1/projects", "POST", { name: "Live share library" });
  expect(project.status).toBeLessThan(300);
  projectId = ((await project.json()) as { id: string }).id;
  ownerToken = (await h.createValue(owner, { name: "owner laptop" })).value;

  // A browser session of the shared bootstrap token, and an agent bearer token: neither is a person.
  const login = await h.call("/hub/v1/session", "POST", { Origin: origin }, { token: h.config.operatorToken });
  expect(login.status).toBe(200);
  operatorWeb = browserCall(h, { Cookie: login.headers.get("set-cookie")!.split(";")[0]! });
  agentWeb = browserCall(h, bearer(h.config.agentToken));
});
afterAll(() => { h?.close(); });

const seed = (visibility: "private" | "project" = "private"): Promise<{ id: string; title: string }> => seedSession(h, projectId, ownerToken, visibility);

/** One live shell of a machine: the updates and the end of the share, the way the shell sends them. */
function shellOf(machine: Machine) {
  const id = randomUUID();
  const call = (method: string, body?: unknown): Promise<Response> =>
    h.call(`/hub/v2/machines/${machine.machineId}/live-shells/${id}`, method, { Authorization: `Bearer ${machine.secret}`, "Idempotency-Key": randomUUID() }, body);
  const update = (extra: Record<string, unknown> = {}): Promise<Response> =>
    call("POST", { projectId, checkoutId: "checkout", title: "Shared shell", busy: false, ...extra });
  return { id, update, end: (): Promise<Response> => call("DELETE") };
}

/** Runs a test body with an online machine and closes it afterwards. */
async function withMachine(body: (machine: Machine) => Promise<void>): Promise<void> {
  const machine = await onlineMachine(h, ownerWeb, projectId);
  try { await body(machine); } finally { machine.close(); }
}

async function liveList(web: Web): Promise<LiveShellSummary[]> {
  const response = await web(LIVE(projectId));
  expect(response.status).toBe(200);
  return ((await response.json()) as { shells: LiveShellSummary[] }).shells;
}
async function liveDetail(web: Web, shellId: string): Promise<LiveShellSummary> {
  const response = await web(`${LIVE(projectId)}/${shellId}`);
  expect(response.status).toBe(200);
  return ((await response.json()) as { shell: LiveShellSummary }).shell;
}
/** What a reader sees of one shell's stored identifier, in the list and in the detail; both must agree. */
async function keyFor(web: Web, shellId: string): Promise<string | undefined> {
  const fromList = (await liveList(web)).find((shell) => shell.id === shellId);
  expect(fromList).toBeDefined();
  const fromDetail = await liveDetail(web, shellId);
  expect(Object.hasOwn(fromList!, "syncedSessionId")).toBe(Object.hasOwn(fromDetail, "syncedSessionId"));
  expect(fromDetail.syncedSessionId).toBe(fromList!.syncedSessionId);
  return fromDetail.syncedSessionId;
}

type Answer = { status: number; body: { error?: { code: string }; session?: SyncedSession } & Archive };
async function read(web: Web, path: string, method = "GET"): Promise<Answer> {
  const response = await web(path, method);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : {} };
}
const sessionOf = (web: Web, id: string, project = projectId): Promise<Answer> => read(web, syncedSessionPath(project, id));
const archiveOf = (web: Web, id: string, project = projectId): Promise<Answer> => read(web, syncedSessionArchivePath(project, id));
const shown = (answer: Answer): string => `${answer.status} ${answer.body.error?.code ?? "ok"}`;
const library = async (web: Web, id: string): Promise<boolean> =>
  ((await read(web, syncedSessionsPath(projectId))).body as { sessions?: SyncedSession[] }).sessions!.some((session) => session.id === id);

describe("AC-32: a session shared live with sync on stays in the library", () => {
  test("AC-32: a session shared live with sync on is still readable in the library after the share ends", async () => {
    const { id } = await seed();
    await withMachine(async (machine) => {
      const shell = shellOf(machine);

      // The machine first learns from the reply that the Hub accepts the identifier, then sends it.
      const first = await shell.update();
      expect(first.status).toBe(200);
      expect(first.headers.get(liveShellSyncedHeader)).toBe("1");
      expect((await shell.update({ syncedSessionId: id })).status).toBe(200);

      // The owner sees the pointer; another project member, who may not read a private session, does not.
      expect(await keyFor(ownerWeb, shell.id)).toBe(id);
      expect(await keyFor(memberWeb, shell.id)).toBeUndefined();
      expect((await sessionOf(memberWeb, id)).status).toBe(404);
      expect((await archiveOf(memberWeb, id)).status).toBe(404);

      expect((await shell.end()).status).toBe(200);
      expect((await liveList(ownerWeb)).map((entry) => entry.id)).not.toContain(shell.id);

      // The share is over; the stored copy is not.
      expect(await library(ownerWeb, id)).toBe(true);
      expect(shown(await sessionOf(ownerWeb, id))).toBe("200 ok");
      const archive = await archiveOf(ownerWeb, id);
      expect(shown(archive)).toBe("200 ok");
      expect(archive.body.lines!.map((entry) => entry.line.content)).toEqual(["first", "second"]);

      // The member is still refused after the share ended, as for an identifier that does not exist.
      expect(await library(memberWeb, id)).toBe(false);
      expect(shown(await sessionOf(memberWeb, id))).toBe("404 not-found");
      expect(shown(await archiveOf(memberWeb, id))).toBe("404 not-found");
    });
  });

  test("AC-32: with project visibility another member sees the pointer on a live share and reads the archive after it ends", async () => {
    const { id } = await seed();
    expect((await ownerWeb(syncedSessionVisibilityPath(projectId, id), "POST", { visibility: "project" })).status).toBe(200);
    await withMachine(async (machine) => {
      const shell = shellOf(machine);
      expect((await shell.update({ syncedSessionId: id })).status).toBe(200);
      expect(await keyFor(ownerWeb, shell.id)).toBe(id);
      expect(await keyFor(memberWeb, shell.id)).toBe(id);
      expect((await shell.end()).status).toBe(200);

      const archive = await archiveOf(memberWeb, id);
      expect(shown(archive)).toBe("200 ok");
      expect(archive.body.lines!.map((entry) => entry.line.content)).toEqual(["first", "second"]);
      expect(await library(memberWeb, id)).toBe(true);
    });
  });

  test("the share's pointer is a pointer and not a grant: made private again, the member loses the key and the session at once", async () => {
    const { id } = await seed("project");
    await withMachine(async (machine) => {
      const shell = shellOf(machine);
      expect((await shell.update({ syncedSessionId: id })).status).toBe(200);
      expect(await keyFor(memberWeb, shell.id)).toBe(id);
      expect((await ownerWeb(syncedSessionVisibilityPath(projectId, id), "POST", { visibility: "private" })).status).toBe(200);
      expect(await keyFor(memberWeb, shell.id)).toBeUndefined();
      expect(await keyFor(ownerWeb, shell.id)).toBe(id);
      expect((await shell.end()).status).toBe(200);
    });
  });
});

describe("AC6: the live shell carries the stored identifier only for a reader of that stored session", () => {
  test("an update that names an identifier the Hub has never stored leaves the key out for every reader", async () => {
    await withMachine(async (machine) => {
      const shell = shellOf(machine);
      expect((await shell.update({ syncedSessionId: randomUUID() })).status).toBe(200);
      expect(await keyFor(ownerWeb, shell.id)).toBeUndefined();
      expect(await keyFor(memberWeb, shell.id)).toBeUndefined();
      expect((await shell.end()).status).toBe(200);
    });
  });

  test("the key is absent, not null, so the answer is the same as for a shell with no stored copy", async () => {
    await withMachine(async (machine) => {
      const plain = shellOf(machine);
      expect((await plain.update()).status).toBe(200);
      const before = await liveDetail(ownerWeb, plain.id);
      expect((await plain.update({ syncedSessionId: randomUUID() })).status).toBe(200);
      const after = await liveDetail(ownerWeb, plain.id);
      expect(JSON.stringify(after)).toBe(JSON.stringify(before));
      expect(JSON.stringify(after)).not.toContain("syncedSessionId");
      expect((await plain.end()).status).toBe(200);
    });
  });

  test("an identifier of a session stored in another project is not returned, even to its owner", async () => {
    const created = await ownerWeb("/hub/v1/projects", "POST", { name: "Another project" });
    const elsewhere = ((await created.json()) as { id: string }).id;
    const stored = await seedSession(h, elsewhere, ownerToken, "project");
    expect(shown(await sessionOf(ownerWeb, stored.id, elsewhere))).toBe("200 ok");
    await withMachine(async (machine) => {
      const shell = shellOf(machine);
      expect((await shell.update({ syncedSessionId: stored.id })).status).toBe(200);
      expect(await keyFor(ownerWeb, shell.id)).toBeUndefined();
      expect(await keyFor(memberWeb, shell.id)).toBeUndefined();
      expect((await shell.end()).status).toBe(200);
    });
  });

  test("a deleted session is not returned, not even to its owner who may still see the tombstone", async () => {
    const { id } = await seed("project");
    await withMachine(async (machine) => {
      const shell = shellOf(machine);
      expect((await shell.update({ syncedSessionId: id })).status).toBe(200);
      expect(await keyFor(memberWeb, shell.id)).toBe(id);
      expect((await ownerWeb(syncedSessionPath(projectId, id), "DELETE")).status).toBe(200);
      expect(shown(await sessionOf(ownerWeb, id))).toBe("410 session-deleted");
      expect(await keyFor(ownerWeb, shell.id)).toBeUndefined();
      expect(await keyFor(memberWeb, shell.id)).toBeUndefined();
      expect((await shell.end()).status).toBe(200);
    });
  });

  test("an update without the key clears it", async () => {
    const { id } = await seed();
    await withMachine(async (machine) => {
      const shell = shellOf(machine);
      expect((await shell.update({ syncedSessionId: id })).status).toBe(200);
      expect(await keyFor(ownerWeb, shell.id)).toBe(id);
      expect((await shell.update()).status).toBe(200);
      expect(await keyFor(ownerWeb, shell.id)).toBeUndefined();
      expect((await shell.update({ syncedSessionId: id })).status).toBe(200);
      expect(await keyFor(ownerWeb, shell.id)).toBe(id);
      expect((await shell.end()).status).toBe(200);
    });
  });

  test("a malformed identifier is refused as invalid arguments and changes nothing", async () => {
    // A stored session, so the pointer is visible to a reader and a refused update that cleared or replaced it would show.
    const { id } = await seed();
    await withMachine(async (machine) => {
      const shell = shellOf(machine);
      expect((await shell.update({ syncedSessionId: id })).status).toBe(200);
      expect(await keyFor(ownerWeb, shell.id)).toBe(id);
      for (const bad of ["", "not-an-id", "../etc", 7, null, ["x"], "A".repeat(500)]) {
        const refused = await shell.update({ syncedSessionId: bad });
        expect(refused.status).toBe(400);
        expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("invalid-arguments");
        expect(await keyFor(ownerWeb, shell.id)).toBe(id);
      }
      expect((await liveList(ownerWeb)).map((entry) => entry.id)).toContain(shell.id);
      expect((await shell.end()).status).toBe(200);
    });
  });

  test("the bootstrap-token browser session follows the library's rule for it, and an agent token never reaches the live routes", async () => {
    const shared = await seed("project");
    const hidden = await seed("private");
    await withMachine(async (machine) => {
      const shell = shellOf(machine);
      expect((await shell.update({ syncedSessionId: shared.id })).status).toBe(200);
      // The library lets the bootstrap session read a project session, and the live summary hands it the pointer.
      expect(shown(await sessionOf(operatorWeb, shared.id))).toBe("200 ok");
      expect(await keyFor(operatorWeb, shell.id)).toBe(shared.id);

      // A private session of a person is no session of the bootstrap session's: no pointer.
      expect((await shell.update({ syncedSessionId: hidden.id })).status).toBe(200);
      expect(shown(await sessionOf(operatorWeb, hidden.id))).toBe("404 not-found");
      expect(await keyFor(operatorWeb, shell.id)).toBeUndefined();

      // The agent token reads the library but is refused by the live routes themselves, so it never sees a summary.
      expect(shown(await sessionOf(agentWeb, shared.id))).toBe("200 ok");
      expect((await agentWeb(LIVE(projectId))).status).toBe(403);
      expect((await agentWeb(`${LIVE(projectId)}/${shell.id}`)).status).toBe(403);
      expect((await shell.end()).status).toBe(200);
    });
  });
});

describe("AC4 (Hub half): the identifier exposes nothing by itself", () => {
  test("the library read of a stored session without sign-in is refused with 401, with or without a live share naming it", async () => {
    const { id } = await seed("project");
    const anonymous = browserCall(h, {});
    const refusedBefore = [await sessionOf(anonymous, id), await archiveOf(anonymous, id)];
    expect(refusedBefore.map(shown)).toEqual(["401 unauthorized", "401 unauthorized"]);
    await withMachine(async (machine) => {
      const shell = shellOf(machine);
      expect((await shell.update({ syncedSessionId: id })).status).toBe(200);
      expect([await sessionOf(anonymous, id), await archiveOf(anonymous, id)].map(shown)).toEqual(["401 unauthorized", "401 unauthorized"]);
      expect((await anonymous(`${LIVE(projectId)}/${shell.id}`)).status).toBe(401);
      expect((await shell.end()).status).toBe(200);
    });
  });

  test("a signed-in person who may not see the session gets 404 for it, as for an identifier that does not exist", async () => {
    const { id } = await seed();
    await withMachine(async (machine) => {
      const shell = shellOf(machine);
      expect((await shell.update({ syncedSessionId: id })).status).toBe(200);
      const missing = randomUUID();
      expect([await sessionOf(memberWeb, id), await archiveOf(memberWeb, id)].map(shown)).toEqual(["404 not-found", "404 not-found"]);
      expect([await sessionOf(memberWeb, missing), await archiveOf(memberWeb, missing)].map(shown)).toEqual(["404 not-found", "404 not-found"]);
      expect((await shell.end()).status).toBe(200);
    });
  });
});

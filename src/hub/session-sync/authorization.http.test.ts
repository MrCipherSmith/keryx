import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  EMPTY_ARCHIVE_DIGEST, extendPrefixDigest, syncedSessionAppendPath, syncedSessionArchivePath, syncedSessionContextPath, syncedSessionPath, syncedSessionReplacePath,
  syncedSessionsPath, syncedSessionVisibilityPath,
  type AppendRequest, type ContextRequest, type CreateSyncedSessionRequest, type ReplaceRequest, type SessionLine, type SessionTombstone, type SetVisibilityRequest,
  type SyncCounters, type SyncedSession, type SyncedSessionMeta, type SyncReceipt,
} from "./contract";
import { bearer, createSyncHarness, type SyncHarness } from "./hub-harness.test-support";

/**
 * The authorization matrix of plan.md section 7 over every synced-session
 * route of plan.md section 6, through the real application. The matrix is
 * data (state x actor x route -> status and error code) and each cell is its
 * own test, so a failure names the cell.
 *
 * Written before the routes exist: every cell is red until they do.
 */

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

type ActorName =
  | "owner" // person A, personal token, origin installation
  | "second-installation" // person A, the same token, another installation
  | "member" // person B, personal token, access to the project
  | "operator-token" // shared: bootstrap operator bearer token
  | "reviewer-token" // shared: bootstrap reviewer bearer token
  | "bootstrap-agent" // agent: bootstrap agent bearer token
  | "scoped-agent" // agent: named agent scoped to the project
  | "non-member" // person B, personal token narrowed to a different project
  | "outside-agent"; // agent: named agent scoped to a different project

type RouteName = "list" | "get" | "archive" | "context" | "append" | "replace" | "contextUpload" | "visibility" | "delete";

type StateName = "private" | "project" | "tombstone of private" | "tombstone of project";

type Expect = { status: number; code?: string; /** list only: whether the session is in the list. */ listed?: boolean };
type Row = Record<RouteName, Expect>;

const ACTORS: readonly ActorName[] = ["owner", "second-installation", "member", "operator-token", "reviewer-token", "bootstrap-agent", "scoped-agent", "non-member", "outside-agent"];
const ROUTES: readonly RouteName[] = ["list", "get", "archive", "context", "append", "replace", "contextUpload", "visibility", "delete"];
const STATES: readonly StateName[] = ["private", "project", "tombstone of private", "tombstone of project"];
const MUTATING: ReadonlySet<RouteName> = new Set<RouteName>(["append", "replace", "contextUpload", "visibility", "delete"]);
/** Actors that are neither the owner nor blocked by project scope: they may or may not see a session. */
const VIEWERS: readonly ActorName[] = ["member", "operator-token", "reviewer-token", "bootstrap-agent", "scoped-agent"];
const BLOCKED: readonly ActorName[] = ["non-member", "outside-agent"];

const FIRST_INSTALLATION = "installation-one";
const SECOND_INSTALLATION = "installation-two";

// ---------------------------------------------------------------------------
// The matrix, as data
// ---------------------------------------------------------------------------

const ok: Expect = { status: 200 };
const refuse = (status: number, code: string): Expect => ({ status, code });
const notFound = refuse(404, "not-found");
const notOwner = refuse(403, "not-owner");
const notOrigin = refuse(403, "not-origin-installation");
const gone = refuse(410, "session-deleted");
const scopeDenied = refuse(403, "project-scope-denied");
const listing = (listed: boolean): Expect => ({ status: 200, listed });
const every = (expectation: Expect): Row => Object.fromEntries(ROUTES.map((route) => [route, expectation])) as Row;

const ownerLive: Row = { ...every(ok), list: listing(true) };
const secondInstallationLive: Row = { ...ownerLive, append: notOrigin, replace: notOrigin, contextUpload: notOrigin };
const ownerTombstoned: Row = { ...every(gone), list: listing(false), delete: ok };
const viewerOfPrivate: Row = { ...every(notFound), list: listing(false) };
const viewerOfProject: Row = { list: listing(true), get: ok, archive: ok, context: ok, append: notOwner, replace: notOwner, contextUpload: notOwner, visibility: notOwner, delete: notOwner };
const blockedByScope: Row = every(scopeDenied);

const matrixFor = (owner: Row, second: Row, viewer: Row): Record<ActorName, Row> => ({
  owner,
  "second-installation": second,
  member: viewer,
  "operator-token": viewer,
  "reviewer-token": viewer,
  "bootstrap-agent": viewer,
  "scoped-agent": viewer,
  "non-member": blockedByScope,
  "outside-agent": blockedByScope,
});

const MATRIX: Record<StateName, Record<ActorName, Row>> = {
  private: matrixFor(ownerLive, secondInstallationLive, viewerOfPrivate),
  project: matrixFor(ownerLive, secondInstallationLive, viewerOfProject),
  // A tombstone answers 410 to its owner and 404 to everyone else, whatever the visibility was.
  "tombstone of private": matrixFor(ownerTombstoned, ownerTombstoned, viewerOfPrivate),
  "tombstone of project": matrixFor(ownerTombstoned, ownerTombstoned, viewerOfPrivate),
};

const CREATE_CELLS: { actor: ActorName; expect: Expect }[] = [
  { actor: "owner", expect: { status: 201 } },
  { actor: "member", expect: { status: 201 } },
  { actor: "operator-token", expect: refuse(403, "personal-identity-required") },
  { actor: "reviewer-token", expect: refuse(403, "personal-identity-required") },
  { actor: "bootstrap-agent", expect: refuse(403, "personal-identity-required") },
  { actor: "scoped-agent", expect: refuse(403, "personal-identity-required") },
  { actor: "non-member", expect: scopeDenied },
  { actor: "outside-agent", expect: scopeDenied },
];

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

type Actor = { headers: Record<string, string>; installationId: string };
type Base = {
  h: SyncHarness;
  projectId: string;
  principals: { owner: string; member: string };
  actors: Record<ActorName, Actor>;
};
type Body = {
  error?: { code: string; message: string; tombstone?: SessionTombstone };
  sessions?: SyncedSession[];
  session?: SyncedSession;
  tombstone?: SessionTombstone;
  receipt?: SyncReceipt;
};
type Snapshot = { session: unknown; archive: unknown; context: unknown };
type World = {
  id: string;
  title: string;
  state: StateName;
  counters: SyncCounters;
  snapshot(): Promise<Snapshot>;
};

const reviewerToken = "reviewer-" + "r".repeat(64);
const scopedAgentToken = "scoped-" + "s".repeat(64);
const outsideAgentToken = "outside-" + "t".repeat(64);
const digestOf = (value: string): string => createHash("sha256").update(value).digest("hex");

let base: Base;

beforeAll(async () => {
  const h = createSyncHarness({
    prefix: "hub-session-authorization-",
    roles: [{ email: "owner@example.com", role: "operator" }, { email: "member@example.com", role: "operator" }],
    config: (directory) => {
      const agentCredentialsFile = join(directory, "agents.json");
      writeFileSync(agentCredentialsFile, JSON.stringify({ agents: [] }), { mode: 0o600 });
      chmodSync(agentCredentialsFile, 0o600);
      return { reviewerToken, agentCredentialsFile };
    },
  });
  const personA = await h.signIn();
  const personB = await h.signIn({ sub: "person-b", email: "member@example.com" });
  const project = async (name: string): Promise<string> => {
    const response = await h.call("/hub/v1/projects", "POST", { ...personA.headers, "Idempotency-Key": randomUUID() }, { name });
    expect(response.status).toBeLessThan(300);
    return ((await response.json()) as { id: string }).id;
  };
  const projectId = await project("Synced sessions");
  const otherProjectId = await project("Another project");
  const ownerToken = await h.createValue(personA, { name: "owner laptop" });
  const memberToken = await h.createValue(personB, { name: "member laptop" });
  const narrowedToken = await h.createValue(personB, { name: "narrowed", projectIds: [otherProjectId] });

  const agentsFile = join(h.directory, "agents.json");
  writeFileSync(agentsFile, JSON.stringify({
    agents: [
      { id: "scoped-agent", tokenDigest: digestOf(scopedAgentToken), projectIds: [projectId], readOnly: false },
      { id: "outside-agent", tokenDigest: digestOf(outsideAgentToken), projectIds: [otherProjectId], readOnly: false },
    ],
  }), { mode: 0o600 });
  chmodSync(agentsFile, 0o600);

  const operatorToken = h.config.operatorToken;
  const agentToken = h.config.agentToken;
  base = {
    h,
    projectId,
    principals: { owner: personA.principalId, member: personB.principalId },
    actors: {
      owner: { headers: bearer(ownerToken.value), installationId: FIRST_INSTALLATION },
      "second-installation": { headers: bearer(ownerToken.value), installationId: SECOND_INSTALLATION },
      member: { headers: bearer(memberToken.value), installationId: FIRST_INSTALLATION },
      "operator-token": { headers: bearer(operatorToken), installationId: FIRST_INSTALLATION },
      "reviewer-token": { headers: bearer(reviewerToken), installationId: FIRST_INSTALLATION },
      "bootstrap-agent": { headers: bearer(agentToken), installationId: FIRST_INSTALLATION },
      "scoped-agent": { headers: bearer(scopedAgentToken), installationId: FIRST_INSTALLATION },
      "non-member": { headers: bearer(narrowedToken.value), installationId: FIRST_INSTALLATION },
      "outside-agent": { headers: bearer(outsideAgentToken), installationId: FIRST_INSTALLATION },
    },
  };
});
afterAll(() => { base?.h.close(); });

const meta = (title: string): SyncedSessionMeta => ({
  title, provider: "fake", model: "fake-model", createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:05:00.000Z",
  messageCounts: { user: 1, assistant: 1 }, compactionCount: 0,
  git: { remote: "https://git.example/team/repo.git", branch: "main", head: "a".repeat(40), dirty: false },
});
const line = (text: string): SessionLine => ({ type: "message", role: "user", content: text, ts: 1_700_000_000_000 });

async function must(response: Response, status: number, what: string): Promise<Body> {
  const text = await response.text();
  if (response.status !== status) throw new Error(`${what}: expected ${status}, got ${response.status} ${text.slice(0, 200)}`);
  return JSON.parse(text) as Body;
}

const send = (path: string, method: string, actor: Actor, body?: unknown): Promise<Response> => base.h.call(path, method, actor.headers, body);

/** A fresh synced session, created and seeded by the owner (two archive lines, one context window). */
async function newWorld(state: StateName): Promise<World> {
  const { projectId, actors } = base;
  const owner = actors.owner;
  const title = `session-${randomUUID()}`;
  const visibility = state.endsWith("of project") || state === "project" ? "project" : "private";
  const create: CreateSyncedSessionRequest = {
    installationId: FIRST_INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: "owner laptop", projectPath: "/work/repo", meta: meta(title), visibility,
  };
  const created = await must(await send(syncedSessionsPath(projectId), "POST", owner, create), 201, "seed: create");
  const id = created.session!.id;
  const seeded = [line("first"), line("second")];
  const seed: AppendRequest = {
    operationId: randomUUID(), installationId: FIRST_INSTALLATION, expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_ARCHIVE_DIGEST,
    lines: seeded, resultPrefixDigest: seeded.reduce(extendPrefixDigest, EMPTY_ARCHIVE_DIGEST),
    context: { contextVersion: 1, lines: [line("window")] },
  };
  const receipt = (await must(await send(syncedSessionAppendPath(projectId, id), "POST", owner, seed), 200, "seed: append")).receipt!;
  const counters: SyncCounters = {
    generation: receipt.generation, nextSeq: receipt.nextSeq, prefixDigest: receipt.prefixDigest,
    contextVersion: receipt.contextVersion, contextDigest: receipt.contextDigest, uploadComplete: receipt.uploadComplete,
  };
  const snapshot = async (): Promise<Snapshot> => ({
    session: await must(await send(syncedSessionPath(projectId, id), "GET", owner), 200, "snapshot: session"),
    archive: await must(await send(syncedSessionArchivePath(projectId, id), "GET", owner), 200, "snapshot: archive"),
    context: await must(await send(syncedSessionContextPath(projectId, id), "GET", owner), 200, "snapshot: context"),
  });
  const world: World = { id, title, state, counters, snapshot };
  if (state.startsWith("tombstone")) await must(await send(syncedSessionPath(projectId, id), "DELETE", owner), 200, "seed: delete");
  return world;
}

/** One request of a route by an actor, with a body that is valid for every reason except authorization. */
function perform(route: RouteName, actorName: ActorName, world: World): Promise<Response> {
  const { projectId, actors } = base;
  const actor = actors[actorName];
  const { id, counters } = world;
  const installationId = actor.installationId;
  const next = line("more");
  const context = { contextVersion: counters.contextVersion + 1, lines: [line("window two")] };
  switch (route) {
    case "list": return send(syncedSessionsPath(projectId), "GET", actor);
    case "get": return send(syncedSessionPath(projectId, id), "GET", actor);
    case "archive": return send(syncedSessionArchivePath(projectId, id), "GET", actor);
    case "context": return send(syncedSessionContextPath(projectId, id), "GET", actor);
    case "append": {
      const body: AppendRequest = {
        operationId: randomUUID(), installationId, expectedGeneration: counters.generation, expectedNextSeq: counters.nextSeq, expectedPrefixDigest: counters.prefixDigest,
        lines: [next], resultPrefixDigest: extendPrefixDigest(counters.prefixDigest, next),
      };
      return send(syncedSessionAppendPath(projectId, id), "POST", actor, body);
    }
    case "replace": {
      const body: ReplaceRequest = {
        operationId: randomUUID(), installationId, expectedGeneration: counters.generation, lines: [next],
        resultPrefixDigest: extendPrefixDigest(EMPTY_ARCHIVE_DIGEST, next), context, meta: meta(world.title),
      };
      return send(syncedSessionReplacePath(projectId, id), "POST", actor, body);
    }
    case "contextUpload": {
      const body: ContextRequest = { operationId: randomUUID(), installationId, expectedGeneration: counters.generation, context };
      return send(syncedSessionContextPath(projectId, id), "POST", actor, body);
    }
    case "visibility": {
      const body: SetVisibilityRequest = { visibility: world.state.endsWith("of project") || world.state === "project" ? "private" : "project" };
      return send(syncedSessionVisibilityPath(projectId, id), "POST", actor, body);
    }
    case "delete": return send(syncedSessionPath(projectId, id), "DELETE", actor);
  }
}

const label = (expectation: Expect): string => `${expectation.status}${expectation.code ? ` ${expectation.code}` : ""}`;

// ---------------------------------------------------------------------------
// One test per matrix cell
// ---------------------------------------------------------------------------

for (const state of STATES) {
  for (const route of ROUTES) {
    for (const actorName of ACTORS) {
      const expected = MATRIX[state][actorName][route];
      test(`[${state}] ${route} by ${actorName} -> ${label(expected)}`, async () => {
        const world = await newWorld(state);
        const before = state.startsWith("tombstone") ? undefined : await world.snapshot();

        const response = await perform(route, actorName, world);
        const text = await response.text();
        let body: Body = {};
        try { body = JSON.parse(text) as Body; } catch { /* a non-JSON answer fails the status comparison below */ }
        expect(`${response.status}${body.error?.code ? ` ${body.error.code}` : ""}`).toBe(label(expected));

        if (route === "list" && expected.listed !== undefined) {
          expect(body.sessions!.some((session) => session.id === world.id)).toBe(expected.listed);
        }
        if (expected.code === "not-found") {
          // A session the caller may not see must not leak through the refusal.
          expect(text).not.toContain(world.title);
          expect(body.error!.tombstone).toBeUndefined();
        }
        if (expected.code === "session-deleted") {
          expect(body.error!.tombstone).toMatchObject({ id: world.id, projectId: base.projectId, ownerId: base.principals.owner, deleted: true, deletedBy: "owner" });
        }
        if (route === "delete" && expected.status === 200) {
          expect(body.tombstone).toMatchObject({ id: world.id, deleted: true, deletedBy: "owner" });
        }
        if (MUTATING.has(route) && response.status >= 400 && before !== undefined) {
          // A refused mutation changes neither the counters nor the archive nor the context.
          expect(await world.snapshot()).toEqual(before);
        }
      });
    }
  }
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

for (const cell of CREATE_CELLS) {
  test(`create by ${cell.actor} -> ${label(cell.expect)}`, async () => {
    const { projectId, actors, principals } = base;
    const owner = actors.owner;
    const localSessionId = `local-${randomUUID()}`;
    const listBefore = (await must(await send(syncedSessionsPath(projectId), "GET", owner), 200, "list before")).sessions!;
    const request: CreateSyncedSessionRequest = {
      installationId: actors[cell.actor].installationId, localSessionId, machineLabel: "laptop", projectPath: "/work/repo", meta: meta(`create-${randomUUID()}`),
    };

    const response = await send(syncedSessionsPath(projectId), "POST", actors[cell.actor], request);
    const body = (await response.json()) as Body & { created?: boolean };
    expect(`${response.status}${body.error?.code ? ` ${body.error.code}` : ""}`).toBe(label(cell.expect));

    if (cell.expect.status === 201) {
      expect(body.created).toBe(true);
      expect(body.session).toMatchObject({
        projectId, ownerId: cell.actor === "owner" ? principals.owner : principals.member, visibility: "private",
        generation: 0, nextSeq: 0, contextVersion: 0, prefixDigest: EMPTY_ARCHIVE_DIGEST,
      });
      expect(body.session!.origin).toMatchObject({ installationId: request.installationId, localSessionId });
    } else {
      const listAfter = (await must(await send(syncedSessionsPath(projectId), "GET", owner), 200, "list after")).sessions!;
      expect(listAfter.some((session) => session.origin.localSessionId === localSessionId)).toBe(false);
      expect(listAfter.length).toBe(listBefore.length);
    }
  });
}

// ---------------------------------------------------------------------------
// Sharing and un-sharing by the owner
// ---------------------------------------------------------------------------

for (const viewer of VIEWERS) {
  test(`sharing makes a private session visible to ${viewer} and un-sharing hides it again`, async () => {
    const { projectId, actors } = base;
    const owner = actors.owner;
    const world = await newWorld("private");
    const listed = async (): Promise<boolean> => (await must(await send(syncedSessionsPath(projectId), "GET", actors[viewer]), 200, "viewer list")).sessions!.some((session) => session.id === world.id);
    const read = async (route: RouteName): Promise<number> => (await perform(route, viewer, world)).status;

    expect(await listed()).toBe(false);
    expect([await read("get"), await read("archive"), await read("context")]).toEqual([404, 404, 404]);

    const shared = await must(await send(syncedSessionVisibilityPath(projectId, world.id), "POST", owner, { visibility: "project" } satisfies SetVisibilityRequest), 200, "share");
    expect(shared.session!.visibility).toBe("project");
    expect(await listed()).toBe(true);
    expect([await read("get"), await read("archive"), await read("context")]).toEqual([200, 200, 200]);
    const archive = (await must(await perform("archive", viewer, world), 200, "viewer archive")) as unknown as { lines: unknown[] };
    expect(archive.lines).toHaveLength(2);

    const hidden = await must(await send(syncedSessionVisibilityPath(projectId, world.id), "POST", owner, { visibility: "private" } satisfies SetVisibilityRequest), 200, "un-share");
    expect(hidden.session!.visibility).toBe("private");
    expect(await listed()).toBe(false);
    expect([await read("get"), await read("archive"), await read("context")]).toEqual([404, 404, 404]);
  });
}

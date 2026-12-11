/** Tripwire for the "who can read session data" statement of the Hub web application. The statement is prose in two
 * catalogs and cannot follow the code by itself, so some of the facts it relies on are pinned
 * here against the running Hub: the roles of people, the identity behind a shared token, and that an agent credential or a
 * bare token gets no session read. What is stored, what a machine credential reads and where a shared shell is held were
 * checked by reading the code and are not pinned. The synced session library adds pins for who reads a private or a
 * project-visible synced session and for the stored text of synced history (the last test of this file).
 * The sentence `keryx hub status` prints about synced history is the constant in src/hub/session-history-statement.ts; it rests on the same facts. */
import { describe, expect, test } from "bun:test";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Principal } from "./contracts";
import { createHubApplication } from "./server";
import {
  EMPTY_ARCHIVE_DIGEST, extendPrefixDigest, syncedSessionAppendPath, syncedSessionArchivePath, syncedSessionContextPath, syncedSessionPath, syncedSessionsPath,
  type AppendRequest, type CreateSyncedSessionRequest, type SessionLine,
} from "./session-sync/contract";
import { bearer, createSyncHarness } from "./session-sync/hub-harness.test-support";

const STATEMENT = "The data access statement of the web application relies on this fact. If the change is intended, correct `dataAccess.statements` in " +
  "apps/hub-web/src/i18n/common.en.ts and apps/hub-web/src/i18n/common.ru.ts first, then this test.";
const LIBRARY_STATEMENT = "The texts about the synced session library rely on this fact. If the change is intended, correct `dataAccess.statements` in " +
  "apps/hub-web/src/i18n/common.en.ts and common.ru.ts, `access` and `shareConfirm` in apps/hub-web/src/i18n/library.en.ts and library.ru.ts and `SYNCED_HISTORY_STATEMENT` in src/hub/session-history-statement.ts first, then this test.";
/** Runs the assertions and, when one fails, says which texts depend on the fact. */
async function pinned(fact: string, assertions: () => void | Promise<void>, statement: string = STATEMENT): Promise<void> {
  try { await assertions(); } catch (cause) {
    throw new Error(`${fact}\n${statement}\n${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

const ORIGIN = "https://hub.example";
// A compile-time pin of the same set: a new role does not type-check until it is sorted into people or agents here.
const ROLES: Record<Principal["role"], Principal["kind"]> = { operator: "human", reviewer: "human", agent: "agent" };

async function withHub(run: (hub: { fetch(request: Request): Response | Promise<Response>; tokens: { operator: string; reviewer: string; agent: string } }) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), "hub-data-access-"));
  const tokens = { operator: randomBytes(32).toString("hex"), reviewer: randomBytes(32).toString("hex"), agent: randomBytes(32).toString("hex") };
  const app = createHubApplication({ dataDir: dir, operatorToken: tokens.operator, reviewerToken: tokens.reviewer, agentToken: tokens.agent });
  try { await run({ fetch: (request) => app.fetch(request), tokens }); } finally { app.close(); rmSync(dir, { recursive: true, force: true }); }
}
const signIn = (token: string) => new Request(ORIGIN + "/hub/v1/session", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });

describe("facts behind the data access statement", () => {
  test("people have exactly the operator and reviewer roles", () =>
    pinned("The roles of a principal are operator, reviewer (people) and agent.", () => {
      expect(Object.entries(ROLES).filter(([, kind]) => kind === "human").map(([role]) => role).sort()).toEqual(["operator", "reviewer"]);
      // The union itself, read from its definition: the type above disappears at run time.
      const contracts = readFileSync(resolve(import.meta.dir, "contracts.ts"), "utf8");
      expect(contracts).toContain('kind: "human" | "agent"; role: "operator" | "reviewer" | "agent";');
    }));

  test("a shared operator or reviewer token is one fixed identity for everyone who signs in with it", () =>
    withHub((hub) => pinned("Each shared human token maps to one fixed identity, whoever holds it.", async () => {
      for (const [token, expected] of [[hub.tokens.operator, { id: "human:operator", kind: "human", role: "operator" }], [hub.tokens.reviewer, { id: "human:reviewer", kind: "human", role: "reviewer" }]] as const) {
        const cookies = new Set<string>();
        // Two sign-ins stand for two people holding the same token: two browser sessions, one principal.
        for (let person = 0; person < 2; person++) {
          const answer = await hub.fetch(signIn(token));
          expect(answer.status).toBe(200);
          expect(((await answer.json()) as { principal: Principal }).principal).toEqual(expected);
          cookies.add(answer.headers.get("set-cookie")!.split(";")[0]!);
        }
        expect(cookies.size).toBe(2);
      }
    })));

  test("a session list is read by a signed-in person, not by an agent credential and not by a bare token", () =>
    withHub((hub) => pinned("Reading sessions requires the browser session of a person; an agent credential cannot sign in.", async () => {
      const refused = await hub.fetch(signIn(hub.tokens.agent));
      expect(refused.status).toBe(403);
      expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("human-required");
      const person = await hub.fetch(signIn(hub.tokens.reviewer));
      const cookie = person.headers.get("set-cookie")!.split(";")[0]!;
      const created = await hub.fetch(new Request(ORIGIN + "/hub/v1/projects", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + hub.tokens.operator, "Idempotency-Key": "data-access-statement-project" }, body: JSON.stringify({ name: "Statement" }) }));
      expect(created.status).toBeLessThan(300);
      const project = (await created.json()) as { id?: string; project?: { id: string } };
      const sessions = ORIGIN + `/hub/v2/projects/${project.id ?? project.project!.id}/sessions`;
      // A reviewer, signed in as a person, reads the session list of a project.
      const read = await hub.fetch(new Request(sessions, { headers: { Cookie: cookie } }));
      expect(read.status).toBe(200);
      for (const token of [hub.tokens.agent, hub.tokens.operator, hub.tokens.reviewer]) {
        const bare = await hub.fetch(new Request(sessions, { headers: { Authorization: "Bearer " + token } }));
        expect(bare.status).toBe(403);
        expect(((await bare.json()) as { error: { code: string } }).error.code).toBe("human-session-required");
      }
    })));
});

// ---------------------------------------------------------------------------
// Synced session history: the sentences about the session library
// ---------------------------------------------------------------------------

const digestOf = (value: string): string => createHash("sha256").update(value).digest("hex");
const INSTALLATION = "installation-statement";
type Reader = "another person" | "shared operator token" | "shared reviewer token" | "bootstrap agent" | "named agent";
const READERS: readonly Reader[] = ["another person", "shared operator token", "shared reviewer token", "bootstrap agent", "named agent"];

/** A Hub with an owner, another person of the project and every kind of shared or agent credential, and two synced
 * sessions of the owner (one private, one visible to the project) whose lines carry a marker text. */
async function withSyncedHub(run: (hub: {
  readers: Record<Reader, Record<string, string>>;
  owner: Record<string, string>;
  read(route: "get" | "archive" | "context", id: string, headers: Record<string, string>): Promise<Response>;
  marker: string;
  sessions: { private: string; project: string };
  databaseBytes(): string;
}) => Promise<void>): Promise<void> {
  const reviewerToken = "reviewer-" + "r".repeat(64);
  const namedAgentToken = "named-" + "n".repeat(64);
  const h = createSyncHarness({
    prefix: "hub-data-access-sync-",
    roles: [{ email: "owner@example.com", role: "operator" }, { email: "member@example.com", role: "operator" }],
    config: (directory) => {
      const agentCredentialsFile = join(directory, "agents.json");
      writeFileSync(agentCredentialsFile, JSON.stringify({ agents: [] }), { mode: 0o600 });
      chmodSync(agentCredentialsFile, 0o600);
      return { reviewerToken, agentCredentialsFile };
    },
  });
  try {
    const owner = await h.signIn();
    const member = await h.signIn({ sub: "person-b", email: "member@example.com" });
    const created = await h.call("/hub/v1/projects", "POST", { ...owner.headers, "Idempotency-Key": randomUUID() }, { name: "Library statement" });
    expect(created.status).toBeLessThan(300);
    const projectId = ((await created.json()) as { id: string }).id;
    const ownerToken = await h.createValue(owner, { name: "owner laptop" });
    const memberToken = await h.createValue(member, { name: "member laptop" });
    const agentsFile = join(h.directory, "agents.json");
    writeFileSync(agentsFile, JSON.stringify({ agents: [{ id: "named-agent", tokenDigest: digestOf(namedAgentToken), projectIds: [projectId], readOnly: false }] }), { mode: 0o600 });
    chmodSync(agentsFile, 0o600);
    const marker = "marker-" + randomUUID();
    const ownerHeaders = bearer(ownerToken.value);
    const seed = async (visibility: "private" | "project"): Promise<string> => {
      const request: CreateSyncedSessionRequest = {
        installationId: INSTALLATION, localSessionId: `local-${randomUUID()}`, machineLabel: "owner laptop", projectPath: "/work/repo", visibility,
        meta: { title: `${visibility}-${marker}`, provider: "fake", model: "fake-model", createdAt: "2026-12-06T10:00:00.000Z", updatedAt: "2026-12-06T10:05:00.000Z", messageCounts: { user: 1, assistant: 0 }, compactionCount: 0, git: { remote: "https://git.example/team/repo.git", branch: "main", head: "a".repeat(40), dirty: false } },
      };
      const response = await h.call(syncedSessionsPath(projectId), "POST", ownerHeaders, request);
      expect(response.status).toBe(201);
      const id = ((await response.json()) as { session: { id: string } }).session.id;
      const lines: SessionLine[] = [{ type: "message", role: "user", content: `${visibility} ${marker}`, ts: 1_700_000_000_000 }];
      const append: AppendRequest = {
        operationId: randomUUID(), installationId: INSTALLATION, expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: EMPTY_ARCHIVE_DIGEST,
        lines, resultPrefixDigest: lines.reduce(extendPrefixDigest, EMPTY_ARCHIVE_DIGEST), context: { contextVersion: 1, lines },
      };
      expect((await h.call(syncedSessionAppendPath(projectId, id), "POST", ownerHeaders, append)).status).toBe(200);
      return id;
    };
    const sessions = { private: await seed("private"), project: await seed("project") };
    const paths = { get: syncedSessionPath, archive: syncedSessionArchivePath, context: syncedSessionContextPath };
    await run({
      owner: ownerHeaders,
      readers: {
        "another person": bearer(memberToken.value), "shared operator token": bearer(h.config.operatorToken), "shared reviewer token": bearer(reviewerToken),
        "bootstrap agent": bearer(h.config.agentToken), "named agent": bearer(namedAgentToken),
      },
      read: (route, id, headers) => h.call(paths[route](projectId, id), "GET", headers),
      marker, sessions, databaseBytes: () => h.databaseBytes(),
    });
  } finally { h.close(); }
}

describe("facts behind the sentences about the synced session library", () => {
  test("a private synced session is read by its owner only: another person, a shared token and an agent get 404", () =>
    withSyncedHub((hub) => pinned("A private synced session answers not-found to everyone but its owner, whatever the credential.", async () => {
      for (const reader of READERS)
        for (const route of ["get", "archive", "context"] as const) {
          const response = await hub.read(route, hub.sessions.private, hub.readers[reader]);
          const text = await response.text();
          expect([reader, route, response.status]).toEqual([reader, route, 404]);
          expect(text).not.toContain(hub.marker);
        }
      // The owner, with the personal token the sessions were synced with, reads all three and gets the text.
      for (const route of ["get", "archive", "context"] as const) {
        const response = await hub.read(route, hub.sessions.private, hub.owner);
        const text = await response.text();
        expect(["owner", route, response.status]).toEqual(["owner", route, 200]);
        if (route !== "get") expect(text).toContain(hub.marker);
      }
    }, LIBRARY_STATEMENT)));

  test("a project-visible synced session is read by everyone who can open the project, a shared token and an agent included", () =>
    withSyncedHub((hub) => pinned("A synced session visible to the project is readable by another person, shared tokens and agents of that project.", async () => {
      for (const reader of READERS)
        for (const route of ["get", "archive", "context"] as const) {
          const response = await hub.read(route, hub.sessions.project, hub.readers[reader]);
          const text = await response.text();
          expect([reader, route, response.status]).toEqual([reader, route, 200]);
          if (route !== "get") expect(text).toContain(hub.marker);
        }
    }, LIBRARY_STATEMENT)));

  test("synced history is stored as plain text in the Hub database, private sessions included", () =>
    withSyncedHub((hub) => pinned("Synced rows are stored without application-level encryption: the Hub database file holds them as readable text.", () => {
      const bytes = hub.databaseBytes();
      expect(bytes).toContain(`private ${hub.marker}`);
      expect(bytes).toContain(`project ${hub.marker}`);
    }, LIBRARY_STATEMENT)));
});

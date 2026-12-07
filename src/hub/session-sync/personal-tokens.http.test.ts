import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { PERSONAL_TOKEN_LIMIT, PERSONAL_TOKEN_NAME_MAX, PERSONAL_TOKEN_PREFIX, personalTokenPath, personalTokensPath, type PersonalToken } from "./contract";
import { agentToken, bearer, createSyncHarness, errorCode, issuer, operatorToken, origin, type Person, type SyncHarness } from "./hub-harness.test-support";

let h: SyncHarness;

const roles = (entries: unknown) => h.roles(entries);
const call = (path: string, method = "GET", headers: Record<string, string> = {}, body?: unknown) => h.call(path, method, headers, body);
const signIn = (claims: Record<string, unknown> = {}): Promise<Person> => h.signIn(claims);
const createToken = (person: Person, body: unknown = { name: "laptop" }) => h.createToken(person, body);
const createValue = (person: Person, body: unknown = { name: "laptop" }) => h.createValue(person, body);
const databaseBytes = () => h.databaseBytes();

beforeEach(() => { h = createSyncHarness({ prefix: "hub-personal-tokens-" }); });
afterEach(() => { h?.close(); });

test("a signed-in person creates, lists and revokes tokens and the value appears only in the create response", async () => {
  const person = await signIn();
  const { response, json } = await createToken(person, { name: "  work laptop  " });
  expect(response.status).toBe(201);
  expect(json.value).toStartWith(PERSONAL_TOKEN_PREFIX);
  expect(json.value!.length).toBeGreaterThanOrEqual(PERSONAL_TOKEN_PREFIX.length + 43);
  expect(json.token).toMatchObject({ name: "work laptop", ownerId: person.principalId, issuer, subject: "human-1", email: "owner@example.com" });
  expect(json.token!.revokedAt).toBeUndefined();
  expect(JSON.stringify(json.token)).not.toContain(json.value!);

  const listed = await call(personalTokensPath(), "GET", person.headers);
  expect(listed.status).toBe(200);
  const listedText = await listed.text();
  expect(listedText).not.toContain(json.value!);
  expect((JSON.parse(listedText) as { tokens: PersonalToken[] }).tokens.map((token) => token.id)).toEqual([json.token!.id]);

  const bytes = databaseBytes();
  expect(bytes).not.toContain(json.value!);
  expect(bytes).toContain(createHash("sha256").update(json.value!).digest("hex"));

  const revoked = await call(personalTokenPath(json.token!.id), "DELETE", person.headers);
  expect(revoked.status).toBe(200);
  const revokedToken = ((await revoked.json()) as { token: PersonalToken }).token;
  expect(revokedToken.revokedAt).toBeString();
  const again = await call(personalTokenPath(json.token!.id), "DELETE", person.headers);
  expect(again.status).toBe(200);
  expect(((await again.json()) as { token: PersonalToken }).token.revokedAt).toBe(revokedToken.revokedAt);
  const after = ((await (await call(personalTokensPath(), "GET", person.headers)).json()) as { tokens: PersonalToken[] }).tokens;
  expect(after).toHaveLength(1);
  expect(after[0]!.revokedAt).toBe(revokedToken.revokedAt);
});

test("list is newest first and tokens survive a Hub restart", async () => {
  const person = await signIn();
  const first = await createValue(person, { name: "first" });
  h.advance(1000);
  const second = await createValue(person, { name: "second" });
  h.reopen();
  const listed = ((await (await call(personalTokensPath(), "GET", person.headers)).json()) as { tokens: PersonalToken[] }).tokens;
  expect(listed.map((token) => token.id)).toEqual([second.id, first.id]);
  expect((await call("/hub/v1/session", "GET", bearer(first.value))).status).toBe(200);
});

test("a second person neither sees nor revokes the first person's tokens", async () => {
  const first = await signIn();
  const second = await signIn({ sub: "other", email: "other@example.com" });
  const mine = await createValue(first);
  expect(((await (await call(personalTokensPath(), "GET", second.headers)).json()) as { tokens: PersonalToken[] }).tokens).toEqual([]);
  const refused = await call(personalTokenPath(mine.id), "DELETE", second.headers);
  expect(refused.status).toBe(404);
  expect(await errorCode(refused)).toBe("not-found");
  expect((await call("/hub/v1/session", "GET", bearer(mine.value))).status).toBe(200);
  expect((await call(personalTokenPath("unknown"), "DELETE", second.headers)).status).toBe(404);
});

test("a revoked or unknown personal token is refused with 401", async () => {
  const person = await signIn();
  const { id, value } = await createValue(person);
  expect((await call("/hub/v1/session", "GET", bearer(value))).status).toBe(200);
  await call(personalTokenPath(id), "DELETE", person.headers);
  const refused = await call("/hub/v1/session", "GET", bearer(value));
  expect(refused.status).toBe(401);
  expect(await errorCode(refused)).toBe("unauthorized");
  expect((await call("/hub/v1/session", "GET", bearer(`${PERSONAL_TOKEN_PREFIX}${"x".repeat(43)}`))).status).toBe(401);
});

test("only a per-person browser session may manage tokens", async () => {
  const person = await signIn();
  const personal = await createValue(person);
  const shared = await call("/hub/v1/session", "POST", {}, { token: operatorToken });
  expect(shared.status).toBe(200);
  const sharedHeaders = { Cookie: shared.headers.get("set-cookie")!.split(";")[0]!, Origin: origin };
  const credentials: [string, Record<string, string>][] = [
    ["bootstrap browser session", sharedHeaders],
    ["bearer operator", bearer(operatorToken)],
    ["bearer personal token", bearer(personal.value)],
    ["agent token", bearer(agentToken)],
  ];
  for (const [label, headers] of credentials) {
    for (const [method, path, body] of [["POST", personalTokensPath(), { name: "nope" }], ["GET", personalTokensPath(), undefined], ["DELETE", personalTokenPath(personal.id), undefined]] as const) {
      const response = await call(path, method, headers, body);
      expect(`${label} ${method} ${response.status} ${await errorCode(response)}`).toBe(`${label} ${method} 403 individual-account-required`);
    }
  }
  const stillThere = ((await (await call(personalTokensPath(), "GET", person.headers)).json()) as { tokens: PersonalToken[] }).tokens;
  expect(stillThere.map((token) => token.revokedAt)).toEqual([undefined]);
});

test("cookie mutations pass the origin check", async () => {
  const person = await signIn();
  const response = await call(personalTokensPath(), "POST", { ...person.headers, Origin: "https://evil.example" }, { name: "x" });
  expect(response.status).toBe(403);
  expect(await errorCode(response)).toBe("origin-denied");
});

test("a personal token resolves to the browser principal id and the live role", async () => {
  const person = await signIn();
  const { value } = await createValue(person);
  const resolved = (await (await call("/hub/v1/session", "GET", bearer(value))).json()) as { principal: { id: string; role: string; email: string } };
  expect(resolved.principal).toMatchObject({ id: person.principalId, role: "operator", email: "owner@example.com" });
  roles([{ email: "owner@example.com", role: "reviewer" }]);
  expect(((await (await call("/hub/v1/session", "GET", bearer(value))).json()) as { principal: { role: string } }).principal.role).toBe("reviewer");
  roles([]);
  const removed = await call("/hub/v1/session", "GET", bearer(value));
  expect(removed.status).toBe(403);
  expect(await errorCode(removed)).toBe("access-denied");
  roles([{ email: "owner@example.com", role: "operator" }]);
  expect((await call("/hub/v1/session", "GET", bearer(value))).status).toBe(200);
});

test("a token narrowed to a project list is refused on other projects", async () => {
  const person = await signIn();
  const project = async (name: string) => ((await (await call("/hub/v1/projects", "POST", { ...person.headers, "Idempotency-Key": randomUUID() }, { name })).json()) as { id: string }).id;
  const allowed = await project("Allowed");
  const other = await project("Other");
  const narrowed = await createValue(person, { name: "ci", projectIds: [allowed, allowed] });
  const wide = await createValue(person, { name: "wide" });
  const listed = ((await (await call(personalTokensPath(), "GET", person.headers)).json()) as { tokens: PersonalToken[] }).tokens;
  expect(listed.find((token) => token.id === narrowed.id)!.projectIds).toEqual([allowed]);
  expect((await call(`/hub/v1/projects/${allowed}`, "GET", bearer(narrowed.value))).status).toBe(200);
  const denied = await call(`/hub/v1/projects/${other}`, "GET", bearer(narrowed.value));
  expect(denied.status).toBe(403);
  expect(await errorCode(denied)).toBe("project-scope-denied");
  expect((await call(`/hub/v1/projects/${other}`, "GET", bearer(wide.value))).status).toBe(200);
});

test("a token narrowed to a project list cannot create a project; a wide token can", async () => {
  const person = await signIn();
  const create = (headers: Record<string, string>, name: string) => call("/hub/v1/projects", "POST", { ...headers, "Idempotency-Key": randomUUID() }, { name });
  const allowed = ((await (await create(person.headers, "Allowed")).json()) as { id: string }).id;
  const narrowed = await createValue(person, { name: "ci", projectIds: [allowed] });
  const wide = await createValue(person, { name: "wide" });
  const denied = await create(bearer(narrowed.value), "Escaped");
  expect(denied.status).toBe(403);
  expect(await errorCode(denied)).toBe("project-scope-denied");
  const names = async (): Promise<string[]> => ((await (await call("/hub/v1/projects", "GET", bearer(wide.value))).json()) as { projects: { name: string }[] }).projects.map((project) => project.name);
  expect(await names()).toEqual(["Allowed"]);
  expect((await create(bearer(wide.value), "Wide project")).status).toBeLessThan(300);
  expect(await names()).toEqual(["Allowed", "Wide project"]);
  const listed = ((await (await call("/hub/v1/projects", "GET", bearer(narrowed.value))).json()) as { projects: { id: string }[] }).projects;
  expect(listed.map((project) => project.id)).toEqual([allowed]);
});

test("a personal token cannot open a browser session", async () => {
  const person = await signIn();
  const { value } = await createValue(person);
  expect((await call("/hub/v1/session", "POST", {}, { token: value })).status).toBe(401);
  expect((await call("/hub/v1/session", "POST", bearer(value), { token: operatorToken })).status).toBe(403);
  expect((await call("/hub/v1/session", "POST", bearer(value), { token: value })).status).toBe(401);
  expect((await call("/hub/v1/session/cloudflare", "POST", { ...bearer(value), Origin: origin, "Cf-Access-Jwt-Assertion": person.jwt })).status).toBe(403);
});

test("a personal token is refused when per-person sign-in is disabled", async () => {
  const person = await signIn();
  const { value } = await createValue(person);
  const { cloudflareAccess: _access, ...disabled } = h.config;
  h.reopen(disabled);
  expect((await call("/hub/v1/session", "GET", bearer(value))).status).toBe(401);
});

test("last use is refreshed at most once per ten minutes", async () => {
  const person = await signIn();
  const { id, value } = await createValue(person);
  const lastUsed = async () => ((await (await call(personalTokensPath(), "GET", person.headers)).json()) as { tokens: PersonalToken[] }).tokens.find((token) => token.id === id)!.lastUsedAt;
  expect(await lastUsed()).toBeUndefined();
  await call("/hub/v1/session", "GET", bearer(value));
  const first = await lastUsed();
  expect(first).toBe(new Date(h.now()).toISOString());
  h.advance(9 * 60_000);
  await call("/hub/v1/session", "GET", bearer(value));
  expect(await lastUsed()).toBe(first);
  h.advance(2 * 60_000);
  await call("/hub/v1/session", "GET", bearer(value));
  expect(await lastUsed()).toBe(new Date(h.now()).toISOString());
});

test("a person holds at most twenty unrevoked tokens", async () => {
  const person = await signIn();
  const created: string[] = [];
  for (let index = 0; index < PERSONAL_TOKEN_LIMIT; index += 1) created.push((await createValue(person, { name: `token ${index}` })).id);
  const over = await createToken(person, { name: "one too many" });
  expect(over.response.status).toBe(409);
  expect(over.json.error!.code).toBe("token-limit-reached");
  const other = await signIn({ sub: "other", email: "other@example.com" });
  expect((await createToken(other)).response.status).toBe(201);
  await call(personalTokenPath(created[0]!), "DELETE", person.headers);
  expect((await createToken(person, { name: "after revoke" })).response.status).toBe(201);
});

test("token names and project lists are validated", async () => {
  const person = await signIn();
  const invalid: unknown[] = [
    {}, { name: "" }, { name: "   " }, { name: 7 }, { name: "x".repeat(PERSONAL_TOKEN_NAME_MAX + 1) },
    { name: "ok", projectIds: "p" }, { name: "ok", projectIds: [] }, { name: "ok", projectIds: [""] }, { name: "ok", projectIds: [1] },
    [], "text",
  ];
  for (const body of invalid) {
    const { response, json } = await createToken(person, body);
    expect(`${JSON.stringify(body)} ${response.status}`).toBe(`${JSON.stringify(body)} 400`);
    expect(json.error!.code).toBe("invalid-request");
  }
  expect((await createToken(person, { name: "x".repeat(PERSONAL_TOKEN_NAME_MAX) })).response.status).toBe(201);
  expect((await createToken(person, { name: "ok", extra: true })).response.status).toBe(400);
  expect(((await (await call(personalTokensPath(), "GET", person.headers)).json()) as { tokens: unknown[] }).tokens).toHaveLength(1);
});

test("unsupported methods answer 405 for an individual sign-in", async () => {
  const person = await signIn();
  expect((await call(personalTokensPath(), "DELETE", person.headers)).status).toBe(405);
  expect((await call(personalTokenPath("x"), "GET", person.headers)).status).toBe(405);
});

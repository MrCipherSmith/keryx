import { afterEach, beforeEach, expect, test } from "bun:test";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HubApplication } from "../contracts";
import { createHubApplication, type HubServerConfig } from "../server";
import { PERSONAL_TOKEN_LIMIT, PERSONAL_TOKEN_NAME_MAX, PERSONAL_TOKEN_PREFIX, personalTokenPath, personalTokensPath, type PersonalToken } from "./contract";

const issuer = "https://team.cloudflareaccess.com";
const audience = "audience";
const origin = "https://hub.example";
const operatorToken = "operator-" + "o".repeat(64);
const agentToken = "agent-" + "a".repeat(64);
const signing = generateKeyPairSync("rsa", { modulusLength: 2048 });
let directory: string;
let rolesFile: string;
let app: HubApplication;
let config: HubServerConfig;
let clock: number;

const roles = (entries: unknown) => writeFileSync(rolesFile, JSON.stringify(entries));
const assertion = (claims: Record<string, unknown> = {}) => {
  const unsigned = [JSON.stringify({ alg: "RS256", kid: "key" }), JSON.stringify({ iss: issuer, aud: [audience], sub: "human-1", email: "Owner@Example.com", exp: Math.floor(clock / 1000) + 3600, ...claims })].map((s) => Buffer.from(s).toString("base64url")).join(".");
  return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), signing.privateKey).toString("base64url")}`;
};
const call = (path: string, method = "GET", headers: Record<string, string> = {}, body?: unknown) =>
  app.fetch(new Request(`${origin}${path}`, { method, headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));

type Person = { cookie: string; jwt: string; principalId: string; headers: Record<string, string> };
async function signIn(claims: Record<string, unknown> = {}): Promise<Person> {
  const jwt = assertion(claims);
  const response = await call("/hub/v1/session/cloudflare", "POST", { Origin: origin, "Cf-Access-Jwt-Assertion": jwt });
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
  const principalId = ((await response.json()) as { principal: { id: string } }).principal.id;
  return { cookie, jwt, principalId, headers: { Cookie: cookie, "Cf-Access-Jwt-Assertion": jwt, Origin: origin } };
}
const bearer = (value: string) => ({ Authorization: `Bearer ${value}` });
async function createToken(person: Person, body: unknown = { name: "laptop" }) {
  const response = await call(personalTokensPath(), "POST", person.headers, body);
  return { response, json: (await response.json()) as { token?: PersonalToken; value?: string; error?: { code: string } } };
}
async function createValue(person: Person, body: unknown = { name: "laptop" }): Promise<{ id: string; value: string }> {
  const { response, json } = await createToken(person, body);
  expect(response.status).toBe(201);
  return { id: json.token!.id, value: json.value! };
}
async function errorCode(response: Response): Promise<string | undefined> {
  return ((await response.json()) as { error?: { code: string } }).error?.code;
}
const databaseBytes = (): string => {
  const base = join(directory, "data", "hub.sqlite");
  return [base, `${base}-wal`].filter(existsSync).map((path) => readFileSync(path).toString("latin1")).join("\n");
};

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "hub-personal-tokens-"));
  rolesFile = join(directory, "roles.json");
  clock = Date.now();
  roles([{ email: "owner@example.com", role: "operator" }, { email: "other@example.com", role: "operator" }]);
  config = {
    dataDir: join(directory, "data"), operatorToken, agentToken, publicOrigin: origin,
    cloudflareAccess: { issuer, audience, rolesFile },
    accessDependencies: { now: () => clock, fetch: async () => Response.json({ keys: [{ ...signing.publicKey.export({ format: "jwk" }), kid: "key", alg: "RS256" }] }) },
  };
  app = createHubApplication(config);
});
afterEach(() => { app?.close(); rmSync(directory, { recursive: true, force: true }); });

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
  clock += 1000;
  const second = await createValue(person, { name: "second" });
  app.close(); app = createHubApplication(config);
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
  app.close();
  const { cloudflareAccess: _access, ...disabled } = config;
  app = createHubApplication(disabled);
  expect((await call("/hub/v1/session", "GET", bearer(value))).status).toBe(401);
});

test("last use is refreshed at most once per ten minutes", async () => {
  const person = await signIn();
  const { id, value } = await createValue(person);
  const lastUsed = async () => ((await (await call(personalTokensPath(), "GET", person.headers)).json()) as { tokens: PersonalToken[] }).tokens.find((token) => token.id === id)!.lastUsedAt;
  expect(await lastUsed()).toBeUndefined();
  await call("/hub/v1/session", "GET", bearer(value));
  const first = await lastUsed();
  expect(first).toBe(new Date(clock).toISOString());
  clock += 9 * 60_000;
  await call("/hub/v1/session", "GET", bearer(value));
  expect(await lastUsed()).toBe(first);
  clock += 2 * 60_000;
  await call("/hub/v1/session", "GET", bearer(value));
  expect(await lastUsed()).toBe(new Date(clock).toISOString());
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
    expect(["invalid-request", "invalid-body"]).toContain(json.error!.code);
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

import { expect } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HubApplication } from "../contracts";
import { createHubApplication, type HubServerConfig } from "../server";
import { personalTokensPath, type PersonalToken } from "./contract";

/**
 * Shared harness of the session-sync HTTP tests: a real Hub application with
 * per-person sign-in (signed assertion, roles file, injected clock and keys),
 * sign-in helpers and personal-token helpers.
 */

export const issuer = "https://team.cloudflareaccess.com";
export const audience = "audience";
export const origin = "https://hub.example";
export const operatorToken = "operator-" + "o".repeat(64);
export const agentToken = "agent-" + "a".repeat(64);

const signing = generateKeyPairSync("rsa", { modulusLength: 2048 });

export type Person = { cookie: string; jwt: string; principalId: string; headers: Record<string, string> };

export type SyncHarness = {
  readonly app: HubApplication;
  readonly config: HubServerConfig;
  readonly directory: string;
  readonly rolesFile: string;
  now(): number;
  advance(milliseconds: number): void;
  roles(entries: unknown): void;
  call(path: string, method?: string, headers?: Record<string, string>, body?: unknown): Promise<Response>;
  signIn(claims?: Record<string, unknown>): Promise<Person>;
  createToken(person: Person, body?: unknown): Promise<{ response: Response; json: { token?: PersonalToken; value?: string; error?: { code: string } } }>;
  createValue(person: Person, body?: unknown): Promise<{ id: string; value: string }>;
  databaseBytes(): string;
  /** Close the application and open a new one on the same data directory. */
  reopen(override?: HubServerConfig): void;
  close(): void;
};

export type HarnessOptions = {
  prefix: string;
  roles?: unknown;
  /** Extra configuration, built once the data directory is known. */
  config?: (directory: string) => Partial<HubServerConfig>;
};

export const bearer = (value: string): Record<string, string> => ({ Authorization: `Bearer ${value}` });

export async function errorCode(response: Response): Promise<string | undefined> {
  return ((await response.json()) as { error?: { code: string } }).error?.code;
}

export function createSyncHarness(options: HarnessOptions): SyncHarness {
  const directory = mkdtempSync(join(tmpdir(), options.prefix));
  const rolesFile = join(directory, "roles.json");
  let clock = Date.now();
  const writeRoles = (entries: unknown): void => writeFileSync(rolesFile, JSON.stringify(entries));
  writeRoles(options.roles ?? [{ email: "owner@example.com", role: "operator" }, { email: "other@example.com", role: "operator" }]);
  const config: HubServerConfig = {
    dataDir: join(directory, "data"), operatorToken, agentToken, publicOrigin: origin,
    cloudflareAccess: { issuer, audience, rolesFile },
    accessDependencies: { now: () => clock, fetch: async () => Response.json({ keys: [{ ...signing.publicKey.export({ format: "jwk" }), kid: "key", alg: "RS256" }] }) },
    ...options.config?.(directory),
  };
  let app = createHubApplication(config);

  const assertion = (claims: Record<string, unknown> = {}): string => {
    const unsigned = [JSON.stringify({ alg: "RS256", kid: "key" }), JSON.stringify({ iss: issuer, aud: [audience], sub: "human-1", email: "Owner@Example.com", exp: Math.floor(clock / 1000) + 3600, ...claims })].map((part) => Buffer.from(part).toString("base64url")).join(".");
    return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), signing.privateKey).toString("base64url")}`;
  };
  const call: SyncHarness["call"] = (path, method = "GET", headers = {}, body) =>
    app.fetch(new Request(`${origin}${path}`, { method, headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  const signIn: SyncHarness["signIn"] = async (claims = {}) => {
    const jwt = assertion(claims);
    const response = await call("/hub/v1/session/cloudflare", "POST", { Origin: origin, "Cf-Access-Jwt-Assertion": jwt });
    expect(response.status).toBe(200);
    const cookie = response.headers.get("set-cookie")!.split(";")[0]!;
    const principalId = ((await response.json()) as { principal: { id: string } }).principal.id;
    return { cookie, jwt, principalId, headers: { Cookie: cookie, "Cf-Access-Jwt-Assertion": jwt, Origin: origin } };
  };
  const createToken: SyncHarness["createToken"] = async (person, body = { name: "laptop" }) => {
    const response = await call(personalTokensPath(), "POST", person.headers, body);
    return { response, json: (await response.json()) as { token?: PersonalToken; value?: string; error?: { code: string } } };
  };

  return {
    get app() { return app; },
    config,
    directory,
    rolesFile,
    now: () => clock,
    advance: (milliseconds) => { clock += milliseconds; },
    roles: writeRoles,
    call,
    signIn,
    createToken,
    createValue: async (person, body = { name: "laptop" }) => {
      const { response, json } = await createToken(person, body);
      expect(response.status).toBe(201);
      return { id: json.token!.id, value: json.value! };
    },
    databaseBytes: () => {
      const base = join(directory, "data", "hub.sqlite");
      return [base, `${base}-wal`].filter(existsSync).map((path) => readFileSync(path).toString("latin1")).join("\n");
    },
    reopen: (override) => { app.close(); app = createHubApplication(override ?? config); },
    close: () => { app?.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}

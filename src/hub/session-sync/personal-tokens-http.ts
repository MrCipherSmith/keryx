import type { Principal } from "../contracts";
import { fail } from "../domain";
import { PERSONAL_TOKEN_NAME_MAX, type CreatePersonalTokenResponse, type ListPersonalTokensResponse, type RevokePersonalTokenResponse } from "./contract";
import type { PersonalTokenRepository } from "./personal-tokens";

type Identity = { actor: Principal; cookie: boolean };
type Dependencies = {
  tokens: PersonalTokenRepository;
  authenticate: (request: Request) => Promise<Identity>;
  serialized: <T>(action: () => Promise<T>) => Promise<T>;
  readJson: (request: Request, maxBytes: number) => Promise<unknown>;
  respond: (value: unknown, status?: number) => Response;
  now: () => number;
};

const CREATE_BODY_MAX_BYTES = 16 * 1024;
const PROJECT_LIST_MAX = 1000;
const PROJECT_ID_MAX = 200;

const invalid = (message: string): never => fail(400, "invalid-request", message);

/** A per-person principal reached through a browser cookie session. */
function individual(identity: Identity): Principal & { issuer: string; subject: string; email: string } {
  const actor = identity.actor;
  if (!identity.cookie || actor.kind !== "human" || !actor.issuer || !actor.subject)
    fail(403, "individual-account-required", "Personal tokens require an individual sign-in");
  return { ...actor, issuer: actor.issuer!, subject: actor.subject!, email: actor.email ?? "" };
}

function parseCreate(body: unknown): { name: string; projectIds?: string[] } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid("Expected a JSON object");
  const { name, projectIds, ...extra } = body as Record<string, unknown>;
  if (Object.keys(extra).length > 0) return invalid("Unsupported fields");
  if (typeof name !== "string") return invalid("A token name is required");
  const trimmed = name.trim();
  if ([...trimmed].length < 1 || [...trimmed].length > PERSONAL_TOKEN_NAME_MAX) return invalid(`Token name must be 1 to ${PERSONAL_TOKEN_NAME_MAX} characters`);
  if (projectIds === undefined) return { name: trimmed };
  if (!Array.isArray(projectIds) || projectIds.length < 1 || projectIds.length > PROJECT_LIST_MAX) return invalid("projectIds must be a non-empty list");
  const ids = projectIds.map((id) => (typeof id === "string" && id.length >= 1 && id.length <= PROJECT_ID_MAX ? id : invalid("projectIds must hold project identifiers")));
  return { name: trimmed, projectIds: [...new Set(ids)] };
}

/**
 * The `/hub/v1/personal-tokens` routes. `handle` returns `undefined` for any
 * other path so the caller keeps dispatching.
 */
export function createPersonalTokensHttp(dependencies: Dependencies) {
  const { tokens, authenticate, serialized, readJson, respond, now } = dependencies;
  const at = (): string => new Date(now()).toISOString();

  return {
    async handle(request: Request, path: string[], identity: Identity): Promise<Response | undefined> {
      if (path[0] !== "personal-tokens" || path.length > 2) return undefined;
      const person = individual(identity);
      if (path.length === 1) {
        if (request.method === "GET") return respond({ tokens: tokens.list(person.id) } satisfies ListPersonalTokensResponse);
        if (request.method !== "POST") return fail(405, "method-not-allowed", "Unsupported method");
        const input = parseCreate(await readJson(request, CREATE_BODY_MAX_BYTES));
        return serialized(async () => {
          const current = individual(await authenticate(request));
          if (current.id !== person.id) fail(403, "access-denied", "Session changed");
          const outcome = tokens.create({ ...input, ownerId: current.id, issuer: current.issuer, subject: current.subject, email: current.email }, at());
          if (outcome.kind === "limit-reached") fail(409, "token-limit-reached", "Revoke an existing personal token before creating another");
          return respond({ token: outcome.created.token, value: outcome.created.value } satisfies CreatePersonalTokenResponse, 201);
        });
      }
      if (request.method !== "DELETE") return fail(405, "method-not-allowed", "Unsupported method");
      return serialized(async () => {
        const current = individual(await authenticate(request));
        if (current.id !== person.id) fail(403, "access-denied", "Session changed");
        const token = tokens.revoke(current.id, path[1]!, at());
        if (!token) fail(404, "not-found", "Personal token not found");
        return respond({ token } satisfies RevokePersonalTokenResponse);
      });
    },
  };
}

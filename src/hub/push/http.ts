import type { Principal } from "../contracts";
import { fail } from "../domain";
import {
  PUSH_DEVICE_NAME_MAX, PUSH_LOCALES, PUSH_REQUEST_MAX_BYTES, PUSH_TARGET_KINDS,
  type CreatePushSubscriptionResponse, type ListPushSubscriptionsResponse, type PushConfigResponse, type PushErrorCode, type PushLocale, type PushPresenceRequest, type PushPresenceResponse,
  type RevokePushSubscriptionResponse,
} from "./contract";
import { canonicalEndpoint } from "./endpoint-policy";
import { receivesPushes } from "./notifier";
import { toPushDevice, type PushSubscriptionRepository } from "./subscriptions";
import { decodeBase64Url, isP256PublicKey } from "./web-push";

type Identity = { actor: Principal; cookie: boolean };
type Dependencies = {
  subscriptions: PushSubscriptionRepository;
  /** The Hub's part of the reply of `GET /push/config`; generates the key pair on first need. */
  config: () => Omit<PushConfigResponse, "receives">;
  available: () => boolean;
  endpointHosts: readonly string[];
  /** May the principal open the project: it exists and is inside the principal's project list, when there is one. */
  canOpenProject: (actor: Principal, projectId: string) => boolean;
  /** Records that the person's page shows this session right now; kept in memory only. */
  present: (ownerId: string, target: Pick<PushPresenceRequest, "kind" | "id">) => void;
  authenticate: (request: Request) => Promise<Identity>;
  serialized: <T>(action: () => Promise<T>) => Promise<T>;
  readJson: (request: Request, maxBytes: number) => Promise<unknown>;
  respond: (value: unknown, status?: number) => Response;
  now: () => number;
};

type ParsedSubscription = { endpoint: string; p256dh: string; auth: string; deviceName: string; locale: PushLocale };

/** Refuses with one of the listed codes: a code outside `PUSH_ERROR_CODES` does not compile. */
function refuse(status: number, code: PushErrorCode, message: string): never {
  return fail(status, code, message);
}
const invalid = (message: string): never => refuse(400, "invalid-request", message);

/** A per-person principal reached through a browser cookie session. */
function individual(identity: Identity): Principal & { issuer: string; subject: string; email: string } {
  const actor = identity.actor;
  if (!identity.cookie || actor.kind !== "human" || !actor.issuer || !actor.subject)
    return refuse(403, "individual-account-required", "Notifications require an individual sign-in");
  return { ...actor, issuer: actor.issuer, subject: actor.subject, email: actor.email ?? "" };
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function parseCreate(body: unknown, endpointHosts: readonly string[]): ParsedSubscription {
  const fields = record(body);
  if (!fields) return invalid("Expected a JSON object");
  const { endpoint, keys, deviceName, locale, ...extra } = fields;
  if (Object.keys(extra).length > 0) return invalid("Unsupported fields");
  const keyFields = record(keys);
  if (!keyFields) return invalid("Subscription keys are required");
  const { p256dh, auth, ...extraKeys } = keyFields;
  if (Object.keys(extraKeys).length > 0) return invalid("Unsupported key fields");
  if (typeof endpoint !== "string") return invalid("A push endpoint is required");
  if (typeof deviceName !== "string") return invalid("A device name is required");
  const name = deviceName.trim();
  const nameLength = [...name].length;
  if (nameLength < 1 || nameLength > PUSH_DEVICE_NAME_MAX) return invalid(`Device name must be 1 to ${PUSH_DEVICE_NAME_MAX} characters`);
  const language = PUSH_LOCALES.find((supported) => supported === locale);
  if (!language) return invalid("Unsupported locale");
  const point = decodeBase64Url(p256dh, 65);
  if (!point || !isP256PublicKey(point)) return invalid("p256dh must be an uncompressed P-256 public key");
  const secret = decodeBase64Url(auth, 16);
  if (!secret) return invalid("auth must be a 16 byte secret");
  const address = canonicalEndpoint(endpoint, endpointHosts);
  if (address === undefined) return refuse(400, "push-endpoint-refused", "This push service is not accepted by the Hub");
  return { endpoint: address, p256dh: point.toString("base64url"), auth: secret.toString("base64url"), deviceName: name, locale: language };
}

/** Characters of a project, live shell or session identifier in a presence report. */
const PRESENCE_ID_MAX = 200;
const identifier = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= PRESENCE_ID_MAX;

function parsePresence(body: unknown): PushPresenceRequest {
  const fields = record(body);
  if (!fields) return invalid("Expected a JSON object");
  const { projectId, kind, id, ...extra } = fields;
  if (Object.keys(extra).length > 0) return invalid("Unsupported fields");
  const target = PUSH_TARGET_KINDS.find((supported) => supported === kind);
  if (!target) return invalid("Unsupported session kind");
  if (!identifier(projectId)) return invalid("A project is required");
  if (!identifier(id)) return invalid("A session is required");
  return { projectId, kind: target, id };
}

/**
 * The `/hub/v1/push` routes for devices: `config`, `subscriptions`,
 * `subscriptions/<id>` and `presence`. Every path under `push` is for a per-person browser
 * session only. `handle` returns `undefined` for a path outside `push`.
 */
export function createPushHttp(dependencies: Dependencies) {
  const { subscriptions, config, available, endpointHosts, canOpenProject, present, authenticate, serialized, readJson, respond, now } = dependencies;
  const methodNotAllowed = (): never => refuse(405, "method-not-allowed", "Unsupported method");

  return {
    async handle(request: Request, path: string[], identity: Identity): Promise<Response | undefined> {
      if (path[0] !== "push") return undefined;
      const person = individual(identity);
      const current = async (): Promise<ReturnType<typeof individual>> => {
        const again = individual(await authenticate(request));
        if (again.id !== person.id) refuse(403, "access-denied", "Session changed");
        return again;
      };
      if (path.length === 2 && path[1] === "config") {
        if (request.method !== "GET") return methodNotAllowed();
        // The role is the one this request was authenticated with, read from the roles file just now.
        return respond({ ...config(), receives: receivesPushes(person) } satisfies PushConfigResponse);
      }
      if (path.length === 2 && path[1] === "subscriptions") {
        if (request.method === "GET") return respond({ subscriptions: subscriptions.list(person.id).map(toPushDevice) } satisfies ListPushSubscriptionsResponse);
        if (request.method !== "POST") return methodNotAllowed();
        if (!available()) refuse(409, "push-unavailable", "Notifications are not available on this Hub");
        const input = parseCreate(await readJson(request, PUSH_REQUEST_MAX_BYTES), endpointHosts);
        return serialized(async () => {
          const owner = await current();
          const outcome = subscriptions.save({ ...input, ownerId: owner.id, issuer: owner.issuer, subject: owner.subject, email: owner.email }, new Date(now()).toISOString());
          if (outcome.kind === "limit-reached") refuse(409, "subscription-limit-reached", "Remove a device before adding another");
          return respond({ subscription: toPushDevice(outcome.subscription) } satisfies CreatePushSubscriptionResponse, 201);
        });
      }
      if (path.length === 3 && path[1] === "subscriptions") {
        if (request.method !== "DELETE") return methodNotAllowed();
        return serialized(async () => {
          const owner = await current();
          const removed = subscriptions.revoke(owner.id, path[2]!); // Present: the path has three segments.
          if (!removed) refuse(404, "not-found", "Device not found");
          return respond({ subscription: toPushDevice(removed) } satisfies RevokePushSubscriptionResponse);
        });
      }
      if (path.length === 2 && path[1] === "presence") {
        if (request.method !== "POST") return methodNotAllowed();
        const target = parsePresence(await readJson(request, PUSH_REQUEST_MAX_BYTES));
        const viewer = await current();
        if (!canOpenProject(viewer, target.projectId)) refuse(404, "not-found", "Project not found");
        // Nothing is stored: the report lives in memory for one presence window, whatever idempotency key came with it.
        present(viewer.id, target);
        return respond({ ok: true } satisfies PushPresenceResponse);
      }
      return refuse(404, "not-found", "Route not found");
    },
  };
}

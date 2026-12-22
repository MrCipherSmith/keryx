import type { Principal } from "../contracts";
import { PUSH_PRESENCE_SECONDS_DEFAULT, PUSH_PRESENCE_SECONDS_MAX, PUSH_PRESENCE_SECONDS_MIN, type PushConfigResponse, type PushNotice } from "./contract";
import { isEndpointHostEntry } from "./endpoint-policy";
import { createPushHttp } from "./http";
import type { PushKeyRepository } from "./keys";
import { createPushNotifier } from "./notifier";
import { createPushSender, type PushCounters, type PushFetch } from "./sender";
import type { HubPushPort, PushAvailability, PushOwner } from "./port";
import type { PushSubscriptionRepository } from "./subscriptions";
import type { RandomBytes, ServerKeys } from "./web-push";

export type { PushCounters, PushFetch } from "./sender";
export type { HubPushPort, PushAvailability, PushOwner } from "./port";

/** `HubServerConfig.push`. */
export type PushConfig = {
  /** `KERYX_HUB_PUSH_ENABLED`. */
  enabled: boolean;
  /** `KERYX_HUB_PUSH_PRESENCE_SECONDS`: 0 turns presence suppression off. */
  presenceSeconds: number;
  /** `KERYX_HUB_PUSH_ENDPOINT_HOSTS`: host names or `*.suffix`, added to the built-in list. */
  endpointHosts: string[];
};

/** `HubServerConfig.pushDependencies`: the test seam. The clock is the server's own. */
export type PushDependencies = { fetch?: PushFetch; randomBytes?: RandomBytes };

/** The values `KERYX_HUB_PUSH_PRESENCE_SECONDS` takes, in words, for the messages that refuse another. */
export const PUSH_PRESENCE_SECONDS_RULE = `0 or an integer between ${PUSH_PRESENCE_SECONDS_MIN} and ${PUSH_PRESENCE_SECONDS_MAX}`;

/** A presence window the Hub accepts: 0 (no hold-back) or a whole number of seconds no shorter than the page's reports can keep alive. */
export function isPresenceSeconds(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && (value === 0 || (value >= PUSH_PRESENCE_SECONDS_MIN && value <= PUSH_PRESENCE_SECONDS_MAX));
}

/** Refuses a configuration object the environment parser would have refused. */
export function validatePushConfig(config: Partial<PushConfig> | undefined): void {
  if (config === undefined) return;
  if (config.enabled !== undefined && typeof config.enabled !== "boolean") throw new Error("KERYX_HUB_PUSH_ENABLED must be true or false");
  if (config.presenceSeconds !== undefined && !isPresenceSeconds(config.presenceSeconds))
    throw new Error(`KERYX_HUB_PUSH_PRESENCE_SECONDS must be ${PUSH_PRESENCE_SECONDS_RULE}`);
  if (config.endpointHosts !== undefined && (!Array.isArray(config.endpointHosts) || !config.endpointHosts.every(isEndpointHostEntry)))
    throw new Error("KERYX_HUB_PUSH_ENDPOINT_HOSTS must hold host names or *.suffix entries");
}

/** The configuration with its defaults filled in. */
export function resolvePushConfig(config: Partial<PushConfig> | undefined): PushConfig {
  validatePushConfig(config);
  return { enabled: config?.enabled ?? true, presenceSeconds: config?.presenceSeconds ?? PUSH_PRESENCE_SECONDS_DEFAULT, endpointHosts: [...(config?.endpointHosts ?? [])] };
}

type Identity = { actor: Principal; cookie: boolean };
type Dependencies = {
  keys: PushKeyRepository;
  subscriptions: PushSubscriptionRepository;
  config: PushConfig;
  /** The Hub's public origin, when it has one. */
  publicOrigin: string | undefined;
  dependencies: PushDependencies | undefined;
  /**
   * Reads the roles file once and returns the lookup of a person's principal from that reading; the lookup throws when
   * the person may no longer sign in. The notifier calls it once per trigger.
   */
  principals: () => (owner: PushOwner) => Principal;
  /** May the principal open the project: it exists and is inside the principal's project list, when there is one. */
  canOpenProject: (actor: Principal, projectId: string) => boolean;
  authenticate: (request: Request) => Promise<Identity>;
  serialized: <T>(action: () => Promise<T>) => Promise<T>;
  readJson: (request: Request, maxBytes: number) => Promise<unknown>;
  respond: (value: unknown, status?: number) => Response;
  now: () => number;
};

/**
 * The Hub side of Web Push: the device routes, the key pair, the sender and
 * the notifier. The caller reports what happened to a session (`trigger`) and
 * that a shell is in use at its terminal (`locallyActive`); who is told, by
 * role, project and presence, is decided here.
 */
export function createHubPush(input: Dependencies) {
  const { keys, subscriptions, config, publicOrigin, authenticate, serialized, readJson, respond, now } = input;
  const origin = publicOrigin?.startsWith("https://") ? publicOrigin : undefined;
  const availability = (): PushAvailability => {
    if (!config.enabled) return { available: false, reason: "disabled" };
    if (!origin) return { available: false, reason: "no-public-origin" };
    return { available: true };
  };
  let cached: ServerKeys | undefined;
  let stopped = false;
  const serverKeys = (): ServerKeys => (cached ??= keys.ensure(new Date(now()).toISOString()));
  const sender = createPushSender({
    subscriptions, keys: serverKeys, subject: origin ?? "", endpointHosts: config.endpointHosts,
    fetch: input.dependencies?.fetch ?? ((url, init) => fetch(url, init)),
    ...(input.dependencies?.randomBytes ? { randomBytes: input.dependencies.randomBytes } : {}),
    now,
  });
  const owners = (): PushOwner[] => subscriptions.owners();
  let throttled = 0;
  /** Queues the notice for every device of the named owners and returns at once. Sends nothing while push is unavailable. */
  const notify = (message: { ownerIds: readonly string[]; notice: PushNotice }): void => {
    if (stopped || !availability().available) return;
    const ids = [...new Set(message.ownerIds)].flatMap((ownerId) => subscriptions.list(ownerId).map((subscription) => subscription.id));
    sender.send(ids, message.notice);
  };
  const notifier = createPushNotifier({ owners, notify, principals: input.principals, presenceSeconds: config.presenceSeconds, now });
  const http = createPushHttp({
    subscriptions, endpointHosts: config.endpointHosts, authenticate, serialized, readJson, respond, now,
    canOpenProject: input.canOpenProject, present: notifier.present,
    available: () => availability().available,
    config: (): Omit<PushConfigResponse, "receives"> => { const state = availability(); return state.available ? { available: true, publicKey: serverKeys().publicKey } : state; },
  });

  return {
    handle: http.handle,
    availability,
    /** The presence window; 0 turns suppression off. */
    presenceSeconds: config.presenceSeconds,
    /** Every person who holds a device, once, with the identity to rebuild their principal from. */
    owners,
    notify,
    /** Something happened to a session: tells everyone who may control it, except who is looking at it, and says whether the terminal held it back. Returns at once and never throws. */
    trigger: notifier.trigger,
    /** Somebody is working at the terminal of this live shell: its pushes are held back for everyone for one presence window. */
    locallyActive: notifier.locallyActive,
    /** A live-shell event was not offered because its machine is over its allowance. */
    throttled(): void { throttled += 1; },
    /** Queues the notice for the named subscriptions and returns at once. */
    sendTo(subscriptionIds: readonly string[], notice: PushNotice): void {
      if (stopped || !availability().available) return;
      sender.send(subscriptionIds, notice);
    },
    settle: sender.settle,
    /** Drops what waits and aborts what is in flight; the store may be closed afterwards. */
    stop(): void {
      stopped = true;
      sender.stop();
    },
    counters(): PushCounters {
      return { ...sender.counters(), throttled };
    },
  };
}

export type HubPush = ReturnType<typeof createHubPush>;
// The application carries the port; the assembly must keep satisfying it.
null as unknown as HubPush satisfies HubPushPort;

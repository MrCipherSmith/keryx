import type { Principal } from "../contracts";
import { hasProjectAccess } from "../session-sync/authorization";
import type { PushNotice, PushTargetKind } from "./contract";
import type { PushOwner, PushTriggerOutcome } from "./port";

/** Entries a registry keeps at most; beyond that the one seen longest ago is dropped. */
const REGISTRY_MAX = 10_000;
/** Sessions one person can be marked present in at once; beyond that the person's own oldest mark is dropped. */
const PRESENCE_PER_PERSON_MAX = 20;

/**
 * Remembers when each key was last marked, for one window. Bounded: entries
 * older than the window are pruned on every mark. A window of 0 keeps nothing,
 * so nothing is ever recent. Marks made with a group are bounded per group as
 * well, so one group cannot push the marks of another out of the registry.
 */
export function createRecency(windowMs: number, now: () => number, max: number = REGISTRY_MAX, perGroup: number = max) {
  // Insertion order is time order: a key that is marked again moves to the end.
  const marked = new Map<string, { at: number; group: string | undefined }>();
  return {
    mark(key: string, group?: string): void {
      if (windowMs <= 0) return;
      const at = now();
      marked.delete(key);
      marked.set(key, { at, group });
      if (group !== undefined) {
        let held = 0;
        for (const entry of marked.values()) if (entry.group === group) held += 1;
        for (const [oldest, entry] of marked) {
          if (held <= perGroup) break;
          if (entry.group === group) { marked.delete(oldest); held -= 1; }
        }
      }
      for (const [oldest, entry] of marked) {
        if (at - entry.at < windowMs && marked.size <= max) break;
        marked.delete(oldest);
      }
    },
    recent(key: string): boolean {
      const entry = marked.get(key);
      return entry !== undefined && now() - entry.at < windowMs;
    },
    size(): number {
      return marked.size;
    },
  };
}

/** Is this a principal the Hub sends pushes to at all: a human operator. A reviewer reads and does not control, so receives none. */
export function receivesPushes(principal: Principal): boolean {
  return principal.kind === "human" && principal.role === "operator";
}

/**
 * May this principal control a session of the project? A human operator
 * inside the project; "inside" is the Hub's one project-scope rule,
 * `hasProjectAccess`, which the session routes and the server use as well.
 */
export function mayControl(principal: Principal, projectId: string): boolean {
  return receivesPushes(principal) && hasProjectAccess(principal, projectId);
}

export type { PushTriggerOutcome } from "./port";

export type PushTarget = { kind: PushTargetKind; id: string };

type Dependencies = {
  /** Every person who holds a device. */
  owners: () => PushOwner[];
  /** Queues the notice for the devices of the named owners and returns at once. */
  notify: (message: { ownerIds: readonly string[]; notice: PushNotice }) => void;
  /**
   * Called once per trigger: reads the roles as of now and returns the lookup used for every owner of that trigger, so the
   * cost of a trigger does not grow with roles file reads per person. The lookup throws when the person may no longer sign in.
   */
  principals: () => (owner: PushOwner) => Principal;
  /** The presence window; 0 turns suppression off. */
  presenceSeconds: number;
  now: () => number;
};

/**
 * Decides who is told about a change of a session: every person with a device
 * who may open its project as an operator now, or, for a notice that asks for
 * an action only one person may take, that person alone. Left out are a person
 * whose page shows that session and everyone while the shell is in use at its
 * terminal; both exceptions last one presence window and live in memory only.
 */
export function createPushNotifier(dependencies: Dependencies) {
  const { owners, notify, principals, now } = dependencies;
  const windowMs = dependencies.presenceSeconds * 1000;
  const presence = createRecency(windowMs, now, REGISTRY_MAX, PRESENCE_PER_PERSON_MAX);
  const terminals = createRecency(windowMs, now);
  const presenceKey = (ownerId: string, target: PushTarget): string => JSON.stringify([ownerId, target.kind, target.id]);

  function controls(principal: (owner: PushOwner) => Principal, owner: PushOwner, projectId: string, onlyFor: string | undefined): boolean {
    try {
      const person = principal(owner);
      return mayControl(person, projectId) && (onlyFor === undefined || person.id === onlyFor);
    } catch {
      // The person is no longer in the roles file, or the roles cannot be read right now: either way nobody is told on a guess.
      return false;
    }
  }

  return {
    /** The person's page shows this session right now. */
    present(ownerId: string, target: PushTarget): void {
      presence.mark(presenceKey(ownerId, target), ownerId);
    },
    /** Somebody is working at the terminal of this live shell right now. */
    locallyActive(shellId: string): void {
      terminals.mark(shellId);
    },
    /**
     * Sends the notice to everyone it is for (with `onlyFor`, the id of the one person it is for) and says whether the terminal
     * held it back. Synchronous and never throws: it runs on the path of the
     * machine request or frame that caused it, which must be answered whatever
     * happens here. A failure counts as offered, so it is not tried again.
     */
    trigger(notice: PushNotice, onlyFor?: string): PushTriggerOutcome {
      try {
        if (notice.kind === "shell" && terminals.recent(notice.id)) return "held-at-terminal";
        // The in-memory presence check first: a person whose page shows the session needs no role lookup.
        const absent = owners().filter((owner) => !presence.recent(presenceKey(owner.ownerId, notice)));
        if (absent.length === 0) return "offered";
        const principal = principals();
        const ownerIds = absent.filter((owner) => controls(principal, owner, notice.projectId, onlyFor)).map((owner) => owner.ownerId);
        if (ownerIds.length > 0) notify({ ownerIds, notice });
      } catch (error) {
        // A push is a hint and the application shows the state itself: a failure here is logged, not passed to the machine.
        console.error("Hub push trigger failed", error instanceof Error ? error.name : "UnknownError");
      }
      return "offered";
    },
  };
}

export type PushNotifier = ReturnType<typeof createPushNotifier>;

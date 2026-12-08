import type { Principal } from "../contracts";
import type { PushNotice, PushTargetKind } from "./contract";
import type { PushOwner } from "./subscriptions";

/** Entries a registry keeps at most; beyond that the one seen longest ago is dropped. */
const REGISTRY_MAX = 10_000;

/**
 * Remembers when each key was last marked, for one window. Bounded: entries
 * older than the window are pruned on every mark. A window of 0 keeps nothing,
 * so nothing is ever recent.
 */
export function createRecency(windowMs: number, now: () => number, max: number = REGISTRY_MAX) {
  // Insertion order is time order: a key that is marked again moves to the end.
  const marked = new Map<string, number>();
  return {
    mark(key: string): void {
      if (windowMs <= 0) return;
      const at = now();
      marked.delete(key);
      marked.set(key, at);
      for (const [oldest, seenAt] of marked) {
        if (at - seenAt < windowMs && marked.size <= max) break;
        marked.delete(oldest);
      }
    },
    recent(key: string): boolean {
      const at = marked.get(key);
      return at !== undefined && now() - at < windowMs;
    },
    size(): number {
      return marked.size;
    },
  };
}

/**
 * May this principal control a session of the project? The rule of the live
 * shell routes: a human operator whose project list, when it has one, holds
 * the project. A reviewer reads and does not control.
 */
export function mayControl(principal: Principal, projectId: string): boolean {
  return principal.kind === "human" && principal.role === "operator" && (principal.projectIds === undefined || principal.projectIds.includes(projectId));
}

export type PushTarget = { kind: PushTargetKind; id: string };

type Dependencies = {
  /** Every person who holds a device. */
  owners: () => PushOwner[];
  /** Queues the notice for the devices of the named owners and returns at once. */
  notify: (message: { ownerIds: readonly string[]; notice: PushNotice }) => void;
  /** The person's principal as of now, role re-read; throws when the person may no longer sign in. */
  principal: (owner: PushOwner) => Principal;
  /** The presence window; 0 turns suppression off. */
  presenceSeconds: number;
  now: () => number;
};

/**
 * Decides who is told about a change of a session: every person with a device
 * who may control it now, except a person whose page shows that session and
 * except everyone while the shell is in use at its terminal. Both exceptions
 * last one presence window and live in memory only.
 */
export function createPushNotifier(dependencies: Dependencies) {
  const { owners, notify, principal, now } = dependencies;
  const windowMs = dependencies.presenceSeconds * 1000;
  const presence = createRecency(windowMs, now);
  const terminals = createRecency(windowMs, now);
  const presenceKey = (ownerId: string, target: PushTarget): string => JSON.stringify([ownerId, target.kind, target.id]);

  function controls(owner: PushOwner, projectId: string): boolean {
    try { return mayControl(principal(owner), projectId); } catch {
      // The person is no longer in the roles file, or the roles cannot be read right now: either way nobody is told on a guess.
      return false;
    }
  }

  return {
    /** The person's page shows this session right now. */
    present(ownerId: string, target: PushTarget): void {
      presence.mark(presenceKey(ownerId, target));
    },
    /** Somebody is working at the terminal of this live shell right now. */
    locallyActive(shellId: string): void {
      terminals.mark(shellId);
    },
    /**
     * Sends the notice to everyone it is for. Synchronous and never throws:
     * it runs on the path of the machine request or frame that caused it,
     * which must be answered whatever happens here.
     */
    trigger(notice: PushNotice): void {
      try {
        if (notice.kind === "shell" && terminals.recent(notice.id)) return;
        const ownerIds = owners()
          .filter((owner) => controls(owner, notice.projectId) && !presence.recent(presenceKey(owner.ownerId, notice)))
          .map((owner) => owner.ownerId);
        if (ownerIds.length > 0) notify({ ownerIds, notice });
      } catch (error) {
        // A push is a hint and the application shows the state itself: a failure here is logged, not passed to the machine.
        console.error("Hub push trigger failed", error instanceof Error ? error.name : "UnknownError");
      }
    },
  };
}

export type PushNotifier = ReturnType<typeof createPushNotifier>;

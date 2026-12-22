// The errands' files (errands.ts) as their limits need them (errand-limit.ts): `ErrandBook` for the assistant process and
// the digest, and `errandStops` for the chat process, which refuses sends and ends turns.

import { chatListening, queueIncoming } from "./chat-mailbox";
import { type ErrandBook, errandStop, type ErrandSpendNow, stoppedByErrand, type WorkCall } from "./errand-limit";
import { endByOwner } from "./errand-publisher";
import { type Errand, type ErrandDeps, errandSpend, isEnded, limitErrand, pauseErrand, readErrand, readErrands, releaseLimitPauses } from "./errands";
import { limitsOn, usd } from "./limits";

/** The errands that have not ended. One seen ended stays so, and its file is not read again. */
function openErrands(deps: ErrandDeps): () => readonly Errand[] {
  const over = new Set<string>();
  return () =>
    readErrands(deps.dir, over).errands.filter((errand) => {
      if (isEnded(errand)) over.add(errand.id);
      return !isEnded(errand);
    });
}

/** What Raise puts into the chat: nothing else starts the errand's work again. */
export function raisedErrandText({ id, name, limitUsd }: Pick<Errand, "id" | "name" | "limitUsd">): string {
  return (
    `[Raise pressed for errand ${id} "${name.replace(/"/g, "'")}"] ${limitUsd === undefined ? "It has no limit now" : `Its limit is ${usd(limitUsd)} now`} and it goes on. ` +
    `Read it with errand_status { id: "${id}" }, go on with what is left, and tell me what you do next.`
  );
}

/** `chatTakesMessages`: whether the assistant chat is there to hear of a Raise. */
export function createErrandBook(deps: ErrandDeps, onEvent: (kind: string, detail: string) => void = () => undefined, chatTakesMessages: () => boolean = () => chatListening(deps.dir)): ErrandBook {
  const open = openErrands(deps);
  return {
    open: () => open().filter((errand) => errand.limitUsd !== undefined),
    spend(id): ErrandSpendNow {
      const read = readErrand(id, deps.dir);
      return read.ok ? errandSpend(read.value, deps) : { usd: null, unpricedCalls: 0, unpricedText: "", problem: read.error };
    },
    pause: (id, reason) => pauseErrand(id, reason, deps, "limit").ok,
    raise(id, limitUsd) {
      const raised = limitErrand(id, limitUsd, deps, { atLeast: true });
      if (!raised.ok) {
        onEvent("errand-raise-failed", raised.error);
        return "failed";
      }
      if (!chatTakesMessages()) return "chat-not-told";
      // After a crash between the two writes the answer is taken again, and the chat is told then. Told twice, it reads the
      // errand and goes on from there; never told, the errand would stand still.
      try {
        queueIncoming(deps.dir, raisedErrandText(raised.value), (deps.now?.() ?? new Date()).getTime());
      } catch {
        onEvent("errand-raise-not-told", id);
        return "chat-not-told";
      }
      return "chat-told";
    },
    release: () => releaseLimitPauses(deps),
    async end(id, how) {
      const read = readErrand(id, deps.dir);
      return read.ok && (await endByOwner(read.value, how, "on the card of its limit", deps)).ok;
    },
  };
}

/** Why an errand's limit stops the chat's work now. */
export interface ErrandStops {
  /** For the turn that is about errand `id`. */
  turn(id: string): string | undefined;
  call(call: WorkCall): string | undefined;
}

/** Undefined with limits off: an errand's limit is then not checked. */
export function errandStops(deps: ErrandDeps): ErrandStops | undefined {
  if (!limitsOn(deps.env)) return undefined;
  const open = openErrands(deps);
  const stop = (errand: Errand): string | undefined => errandStop(errand, () => errandSpend(errand, deps));
  return {
    turn(id) {
      const read = readErrand(id, deps.dir);
      return read.ok ? stop(read.value) : undefined;
    },
    call(call) {
      const errands = open();
      const byId = new Map(errands.map((errand) => [errand.id, errand]));
      return stoppedByErrand(call, errands, ({ id }) => {
        const errand = byId.get(id);
        return errand === undefined ? undefined : stop(errand);
      });
    },
  };
}

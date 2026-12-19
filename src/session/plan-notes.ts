// Append-only, request-only notes that carry the execution plan to the model.
//
// The plan used to ride in the system instruction, so every plan revision rewrote the first byte
// of the prompt and lost the provider's prefix cache. A plan note is added to the request at the
// tail instead, and it stays where it was first sent: taking it away later would be an edit of an
// earlier message, which breaks Anthropic's preserved-thinking prefix check and OpenAI's in-loop
// reasoning.
//
// `history` is never touched. The ledger below remembers, per history array, which message each
// note follows, and every request is projected from the two. The ledger lives in memory only: a
// note whose anchor message leaves the history (prune, compaction, a reload) goes with it, and the
// current plan is then noted again at the tail.

import type { NormalizedMessage } from "../harness/provider/types";

/** The plan as it should be noted now: `snapshot` is compared, `text` is sent. */
export interface PendingPlanNote {
  snapshot: string;
  text: string;
}

interface PlanNoteEntry extends PendingPlanNote {
  /** Cached so repeated builds return the same objects: the usage anchor checks message identity. */
  projected: readonly NormalizedMessage[];
}

type Ledger = WeakMap<NormalizedMessage, PlanNoteEntry>;

const ledgers = new WeakMap<readonly NormalizedMessage[], Ledger>();

/** A user anchor carries the note itself; anything else is followed by a note message. */
function entryFor(anchor: NormalizedMessage, note: PendingPlanNote): PlanNoteEntry {
  const projected: readonly NormalizedMessage[] =
    anchor.role === "user"
      ? [{ ...anchor, content: `${anchor.content}\n\n${note.text}` }]
      : [
          anchor,
          {
            role: "user",
            content: note.text,
            provenance: "harness",
            requestNote: true,
            ...(anchor.ts !== undefined ? { ts: anchor.ts } : {}),
          },
        ];
  return { ...note, projected };
}

/** The note that stands latest in `messages`, or `undefined` when none of them carries one. */
function newestNote(ledger: Ledger | undefined, messages: readonly NormalizedMessage[]): PlanNoteEntry | undefined {
  if (ledger === undefined) return undefined;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const entry = ledger.get(messages[i]!);
    if (entry !== undefined) return entry;
  }
  return undefined;
}

/**
 * `messages` (the history itself, or a candidate cut of it) with every note recorded for `history`
 * applied. A `pending` note whose plan differs from the newest one present is applied to the tail
 * too, without being recorded, so a size estimate counts it. Returns `messages` itself when there
 * is nothing to apply.
 */
export function projectPlanNotes(
  history: readonly NormalizedMessage[],
  messages: readonly NormalizedMessage[] = history,
  pending?: PendingPlanNote,
): readonly NormalizedMessage[] {
  const ledger = ledgers.get(history);
  const tail = messages[messages.length - 1];
  const unrecorded =
    pending !== undefined && tail !== undefined && newestNote(ledger, messages)?.snapshot !== pending.snapshot
      ? entryFor(tail, pending)
      : undefined;
  const out: NormalizedMessage[] = [];
  let noted = false;
  for (const [index, message] of messages.entries()) {
    const entry = unrecorded !== undefined && index === messages.length - 1 ? unrecorded : ledger?.get(message);
    if (entry === undefined) {
      out.push(message);
      continue;
    }
    noted = true;
    out.push(...entry.projected);
  }
  return noted ? out : messages;
}

/**
 * Records `pending` on the last message of `history`, unless the newest note still in the history
 * already shows that plan. Without a plan nothing is recorded and the notes already sent stay.
 */
export function recordPlanNote(history: readonly NormalizedMessage[], pending: PendingPlanNote | undefined): void {
  const tail = history[history.length - 1];
  if (pending === undefined || tail === undefined) return;
  let ledger = ledgers.get(history);
  if (newestNote(ledger, history)?.snapshot === pending.snapshot) return;
  if (ledger === undefined) {
    ledger = new WeakMap();
    ledgers.set(history, ledger);
  }
  ledger.set(tail, entryFor(tail, pending));
}

/** True when a note still stands in `history`, so the model has been shown a plan. */
export function hasPlanNote(history: readonly NormalizedMessage[]): boolean {
  return newestNote(ledgers.get(history), history) !== undefined;
}

/** `history` as a request carries it. The SAME array when no note applies. */
export function withPlanNotes(history: NormalizedMessage[]): NormalizedMessage[] {
  const projected = projectPlanNotes(history);
  return projected === history ? history : [...projected];
}

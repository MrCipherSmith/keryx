// Append-only plan notes: how the execution plan reaches the model.
//
// The plan used to ride in the system instruction, so every plan revision rewrote the first byte
// of the prompt and lost the provider's prefix cache. A plan note is added at the tail of the
// history instead, once per change, and stays there: taking it out of later requests would be an
// edit of an earlier message, which breaks Anthropic's preserved-thinking prefix check and
// OpenAI's in-loop reasoning. Being an ordinary message, it survives a copy of the history, a
// save and reload, a rewind and a compaction with nothing extra to keep in step.
//
// A note is a harness message: `provenance: "harness"`, `injected: true`, `planNote` set. It is not
// shown in a transcript and not uploaded to the Team Hub. Its `content` holds no control marker:
// the marker is added when a request is built, so it never reaches disk and a session switch that
// scrubs the marker leaves the note as it was.

import type { NormalizedMessage } from "../harness/provider/types";

function note(kind: "plan" | "reminder", content: string, ts: string): NormalizedMessage {
  return { role: "user", content, provenance: "harness", injected: true, planNote: kind, ts };
}

/** True when `history` holds a plan note, so the model has been shown a plan. */
export function hasPlanNote(history: readonly NormalizedMessage[]): boolean {
  return history.some((message) => message.planNote !== undefined);
}

/**
 * The messages `history` still lacks: the plan when the newest plan note does not show `snapshot`,
 * and `reminder` when the caller says it is due. Empty without a plan; earlier notes then stay.
 */
export function duePlanNotes(
  history: readonly NormalizedMessage[],
  snapshot: string | undefined,
  reminder: string | undefined,
  ts: string,
): NormalizedMessage[] {
  if (snapshot === undefined) return [];
  let standing: string | undefined;
  for (let i = history.length - 1; i >= 0 && standing === undefined; i -= 1) {
    const message = history[i]!;
    if (message.planNote === "plan") standing = message.content;
  }
  return [
    ...(standing === snapshot ? [] : [note("plan", snapshot, ts)]),
    ...(reminder === undefined ? [] : [note("reminder", reminder, ts)]),
  ];
}

/** Cached so repeated builds return the same objects: the usage anchor checks message identity. */
const sentForms = new WeakMap<NormalizedMessage, { base: NormalizedMessage | undefined; text: string; sent: NormalizedMessage }>();

/** A note as it is sent: merged into a preceding user message, else a user message of its own. */
function sentForm(message: NormalizedMessage, base: NormalizedMessage | undefined, text: string): NormalizedMessage {
  const cached = sentForms.get(message);
  if (cached !== undefined && cached.base === base && cached.text === text) return cached.sent;
  const sent: NormalizedMessage =
    base !== undefined
      ? { ...base, content: `${base.content}\n\n${text}` }
      : {
          role: "user",
          content: text,
          provenance: "harness",
          requestNote: true,
          ...(message.ts !== undefined ? { ts: message.ts } : {}),
        };
  sentForms.set(message, { base, text, sent });
  return sent;
}

/**
 * `messages` as a request carries them, each plan note wrapped by `wrap` (the control marker).
 * Returns `messages` itself when it holds no note.
 */
export function withPlanNotes<Messages extends readonly NormalizedMessage[]>(
  messages: Messages,
  wrap: (body: string) => string,
): Messages | NormalizedMessage[] {
  if (!hasPlanNote(messages)) return messages;
  const out: NormalizedMessage[] = [];
  for (const message of messages) {
    if (message.planNote === undefined) {
      out.push(message);
      continue;
    }
    const base = out[out.length - 1]?.role === "user" ? out.pop() : undefined;
    out.push(sentForm(message, base, wrap(message.content)));
  }
  return out;
}

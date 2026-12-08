// The tool rounds of a restored session as plain text, for a provider that refuses them
// structured (hub-session-sync specification 5.5, flow 534).
//
// A session restored from the Team Hub has no `reasoning` on any line, so no provider replay
// data. One kind of provider refuses a request that carries tools when an earlier assistant
// tool-call turn lacks that data (`ProviderDescription.requiresToolReplay`). For it, every
// restored assistant line with tool calls is replaced, together with the restored tool-result
// lines that answer those calls, by ONE assistant text line: the assistant's own text, a header,
// then one record per call.
//
// What stays as it is:
//   - every line without `restored: true`: the rounds made after the restore, the round in
//     progress included, keep their structured calls and their replay data;
//   - restored lines without tool traffic (the person's messages, text answers, a collapsed
//     record).
//
// Rules:
//   - a result answers a call when it is a restored tool line after the assistant line with that
//     call's id; an id is answered once, by the first such line;
//   - a call with no such line is recorded as "result missing";
//   - a restored tool line that answers no restored call in the window (compaction or pruning cut
//     its assistant line away, or the id was already answered) becomes a `user` text record. It is
//     a `user` line because that is what a provider adapter makes of an unlinked result, and
//     because it is not the model's own words;
//   - arguments are bounded by `argDigest` of `./prune`, the same digest a collapsed record uses;
//     a tool name is bounded to `NAME_MAX_CHARS`; a result text to `RESTORED_RESULT_MAX_CHARS`,
//     with `RESTORED_TRUNCATION_MARK` when it was cut;
//   - every line of a result is indented, so a result that quotes the header or a record line
//     cannot pose as one: a record line starts at column 0 with "- ".
//
// This runs on the request, never on the history: the input array and its lines are not changed,
// and the stored context and archive keep the structured lines.
//
// Pure: no I/O.

import type { NormalizedMessage, NormalizedToolCall } from "../harness/provider/types";
import { argDigest } from "./prune";

/** Most characters of one result text a record carries. */
export const RESTORED_RESULT_MAX_CHARS = 2_000;
/** Appended to a result text that was cut at {@link RESTORED_RESULT_MAX_CHARS}. */
export const RESTORED_TRUNCATION_MARK = "… [truncated]";
/** The line before the call records of a converted assistant line. */
export const RESTORED_ROUNDS_HEADER =
  "[Tool calls made earlier in this session, before it was restored on this machine — recorded as text, one per call, with its result]";
/** The first line of a restored result whose call is no longer in the context. */
export const RESTORED_ORPHAN_RESULT_HEADER =
  "[Result of a tool call made earlier in this session, before it was restored on this machine — the call itself is no longer in the context]";

/** Most characters of a tool name in a record line. */
const NAME_MAX_CHARS = 80;
const RESULT_INDENT = "    ";
const WITHHELD_NOTE = " (the full output stayed on the machine the session was written on)";

export interface SimplifyRestoredOptions {
  /** `ProviderDescription.requiresToolReplay` of the provider the request goes to. */
  requiresToolReplay?: boolean;
}

function boundedName(name: string): string {
  const oneLine = name.replace(/\s+/g, " ").trim();
  return oneLine.length <= NAME_MAX_CHARS ? oneLine : `${oneLine.slice(0, NAME_MAX_CHARS - 1)}…`;
}

/** The result text, cut at the bound and indented line by line; nothing for an empty text. */
function resultLines(content: string): string[] {
  if (content.length === 0) return [];
  const bounded =
    content.length <= RESTORED_RESULT_MAX_CHARS ? content : `${content.slice(0, RESTORED_RESULT_MAX_CHARS)}${RESTORED_TRUNCATION_MARK}`;
  return bounded.split("\n").map((line) => `${RESULT_INDENT}${line}`);
}

/** The outcome of a call and its result text; a call without a result says so. */
function outcomeLines(label: string, result: NormalizedMessage | undefined): string[] {
  if (result === undefined) return [`- ${label} → result missing`];
  const outcome = result.isError === true ? "error" : "ok";
  const withheld = result.outputWithheld === true ? WITHHELD_NOTE : "";
  return [`- ${label} → ${outcome}${withheld}`, ...resultLines(result.content)];
}

const callLabel = (call: NormalizedToolCall): string => `${boundedName(call.name)}(${argDigest(call.name, call.arguments)})`;

function isRestoredToolRound(message: NormalizedMessage): message is NormalizedMessage & { toolCalls: NormalizedToolCall[] } {
  return message.restored === true && message.role === "assistant" && Array.isArray(message.toolCalls) && message.toolCalls.length > 0;
}

/** The fields a text record keeps from the line it stands for. */
function carried(message: NormalizedMessage): Pick<NormalizedMessage, "provenance" | "ts"> {
  return {
    ...(message.provenance !== undefined ? { provenance: message.provenance } : {}),
    ...(message.ts !== undefined ? { ts: message.ts } : {}),
  };
}

/**
 * For each restored tool round, the index of the result line that answers each of its calls.
 * `answered` holds every result index that some call claimed.
 */
function pairRestoredResults(messages: readonly NormalizedMessage[]): { resultOf: Map<NormalizedToolCall, number>; answered: Set<number> } {
  const resultOf = new Map<NormalizedToolCall, number>();
  const answered = new Set<number>();
  for (const [index, message] of messages.entries()) {
    if (!isRestoredToolRound(message)) continue;
    for (const call of message.toolCalls) {
      const resultIndex = messages.findIndex(
        (candidate, at) =>
          at > index && !answered.has(at) && candidate.role === "tool" && candidate.restored === true && candidate.toolCallId === call.id,
      );
      if (resultIndex === -1) continue;
      resultOf.set(call, resultIndex);
      answered.add(resultIndex);
    }
  }
  return { resultOf, answered };
}

/**
 * The history as a provider is sent it. Without `requiresToolReplay` this is the SAME array
 * (no copy). With it, a new array in which each restored tool round is one assistant text line
 * and a restored result without its call is one user text line; every other line is the same
 * object as in `messages`. Neither `messages` nor any of its lines is changed.
 */
export function simplifyRestoredToolRounds(messages: NormalizedMessage[], options: SimplifyRestoredOptions): NormalizedMessage[] {
  if (options.requiresToolReplay !== true) return messages;
  const { resultOf, answered } = pairRestoredResults(messages);
  const out: NormalizedMessage[] = [];
  for (const [index, message] of messages.entries()) {
    if (answered.has(index)) continue; // folded into the record of the round it answers
    if (isRestoredToolRound(message)) {
      const records = message.toolCalls.flatMap((call) => {
        const resultIndex = resultOf.get(call);
        return outcomeLines(callLabel(call), resultIndex === undefined ? undefined : messages[resultIndex]);
      });
      const ownText = message.content.length > 0 ? [message.content, ""] : [];
      out.push({ role: "assistant", content: [...ownText, RESTORED_ROUNDS_HEADER, ...records].join("\n"), ...carried(message), restored: true });
      continue;
    }
    if (message.restored === true && message.role === "tool") {
      const content = [RESTORED_ORPHAN_RESULT_HEADER, ...outcomeLines("(call not in context)", message)].join("\n");
      out.push({ role: "user", content, ...carried(message), restored: true });
      continue;
    }
    out.push(message);
  }
  return out;
}

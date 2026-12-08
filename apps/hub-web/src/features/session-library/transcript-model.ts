import type { SessionLine } from "../../../../../src/hub/session-sync/contract";

export type TranscriptToolCall = { id: string; name: string; arguments: string };

/**
 * One stored line as the page shows it. A line the client's uploader wrote is a message or a tool
 * result; the Hub stores any JSON object, so everything else is kept whole as `unknown`.
 */
export type TranscriptEntry =
  | {
      kind: "message";
      id: string;
      seq: number;
      role: "system" | "user" | "assistant";
      text: string;
      ts?: string;
      compaction: boolean;
      outputWithheld: boolean;
      toolCalls: TranscriptToolCall[];
    }
  | {
      kind: "tool-result";
      id: string;
      seq: number;
      text: string;
      ts?: string;
      toolCallId?: string;
      isError: boolean;
      outputWithheld: boolean;
    }
  | { kind: "unknown"; id: string; seq: number; json: string };

const MESSAGE_ROLES: ReadonlySet<unknown> = new Set(["system", "user", "assistant"]);

/** The tool calls of a line; `null` when the field is present in a shape the page cannot show as calls. */
function toolCallsOf(value: unknown): TranscriptToolCall[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const calls: TranscriptToolCall[] = [];
  for (const item of value) {
    if (typeof item !== "object" || item === null) return null;
    const { id, name, arguments: text } = item as Record<string, unknown>;
    if (typeof name !== "string" || (text !== undefined && typeof text !== "string")) return null;
    calls.push({ id: typeof id === "string" ? id : "", name, arguments: text ?? "" });
  }
  return calls;
}

function toEntry(generation: number, seq: number, line: SessionLine): TranscriptEntry {
  const id = "g" + generation + ":" + seq;
  const { role, content } = line;
  const ts = typeof line.ts === "string" && line.ts ? { ts: line.ts } : {};
  const outputWithheld = line.outputWithheld === true;
  if (typeof content === "string" && role === "tool")
    return {
      kind: "tool-result",
      id,
      seq,
      text: content,
      ...ts,
      ...(typeof line.toolCallId === "string" ? { toolCallId: line.toolCallId } : {}),
      isError: line.isError === true,
      outputWithheld,
    };
  const toolCalls = toolCallsOf(line.toolCalls);
  if (typeof content === "string" && MESSAGE_ROLES.has(role) && toolCalls)
    return {
      kind: "message",
      id,
      seq,
      role: role as "system" | "user" | "assistant",
      text: content,
      ...ts,
      compaction: line.kind === "compaction",
      outputWithheld,
      toolCalls,
    };
  return { kind: "unknown", id, seq, json: JSON.stringify(line, null, 2) };
}

/** Maps one archive page to transcript entries: one entry per stored line, in the page's order, none dropped. */
export function toTranscriptEntries(
  generation: number,
  lines: readonly { seq: number; line: SessionLine }[],
): TranscriptEntry[] {
  return lines.map(({ seq, line }) => toEntry(generation, seq, line));
}

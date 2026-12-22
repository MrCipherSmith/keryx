// A line downloaded from the Team Hub, turned back into a history line
// (docs/requirements/hub-session-sync/specification.md, section 5.4).
//
// The mirror of `toUploadLine` in `upload-serializer.ts`: the same fields, one
// by one, and nothing else. Three things differ from a line this machine wrote:
//
// - every line is marked `restored`, which is what later tells it from a native
//   line (it was uploaded without reasoning, so it has no replay data);
// - `outputWithheld` is kept: the spilled output stayed on the origin machine,
//   and the line's text is all there is. The text itself is not changed, so the
//   restored session serializes to the digests the Hub holds;
// - `spillPath`, `reasoning` and `slateFrame` are never set. A line that carries
//   `reasoning` or `spillPath` is refused, as the Hub itself refuses it.
//
// `kind` is not carried: a history line has no such field, and the store writes
// `kind: "message"` on every line, which is what an uploaded line states.
//
// A line that is not a valid uploaded line refuses the restore. It is never
// skipped: a history with a hole in it would look complete. The reason names
// the fault and never repeats the line's text.
//
// Pure: no I/O.

import type { NormalizedMessage, NormalizedToolCall } from "../../harness/provider/types";

/** Why a downloaded line cannot be restored. `index` is the line's place in the list it came from. */
export interface RestoreLineError {
  index: number;
  reason: string;
}

export type RestoreLineResult = { ok: true; message: NormalizedMessage } | { ok: false; error: RestoreLineError };

export type RestoreLinesResult =
  | { ok: true; messages: NormalizedMessage[]; /** Lines whose spilled output stayed on the origin machine. */ withheldOutputs: number }
  | { ok: false; error: RestoreLineError };

/** Keys an uploaded line never carries; the Hub refuses them on upload, so one here means the line is not what was uploaded. */
const REFUSED_KEYS: readonly string[] = ["reasoning", "spillPath"];

type Role = NormalizedMessage["role"];
type Provenance = NonNullable<NormalizedMessage["provenance"]>;

const ROLES: ReadonlySet<unknown> = new Set<Role>(["system", "user", "assistant", "tool"]);
const PROVENANCES: ReadonlySet<unknown> = new Set<Provenance>(["trusted", "project", "model", "tool", "harness"]);

const isRole = (value: unknown): value is Role => ROLES.has(value);
const isProvenance = (value: unknown): value is Provenance => PROVENANCES.has(value);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The tool calls of a line, or the reason they are malformed. Absent tool calls are `undefined`, which is valid. */
function restoreToolCalls(value: unknown): { ok: true; calls: NormalizedToolCall[] | undefined } | { ok: false; reason: string } {
  if (value === undefined) return { ok: true, calls: undefined };
  if (!Array.isArray(value)) return { ok: false, reason: "its tool calls are not a list" };
  // The upload form leaves the field out when a line has no call.
  if (value.length === 0) return { ok: false, reason: "its tool calls are an empty list" };
  const calls: NormalizedToolCall[] = [];
  for (const [position, entry] of value.entries()) {
    if (!isRecord(entry)) return { ok: false, reason: `tool call ${position} is not a JSON object` };
    const { id, name, arguments: args } = entry;
    if (typeof id !== "string" || id.length === 0) return { ok: false, reason: `tool call ${position} has no identifier` };
    if (typeof name !== "string" || name.length === 0) return { ok: false, reason: `tool call ${position} has no name` };
    if (typeof args !== "string") return { ok: false, reason: `tool call ${position} has arguments that are not text` };
    calls.push({ id, name, arguments: args });
  }
  return { ok: true, calls };
}

/**
 * One downloaded line as a history line. The line is `unknown` JSON: every
 * field is read by name and checked, and nothing is spread from it. An optional
 * field with a value the upload form does not allow is left out, as the upload
 * serializer leaves it out.
 */
export function restoreUploadedLine(line: unknown, index: number): RestoreLineResult {
  const refuse = (reason: string): RestoreLineResult => ({ ok: false, error: { index, reason } });
  if (!isRecord(line)) return refuse("it is not a JSON object");
  const refusedKey = REFUSED_KEYS.find((key) => Object.hasOwn(line, key));
  if (refusedKey !== undefined) return refuse(`it carries the ${refusedKey} field, which is never uploaded`);
  const { role, content, trailStep } = line;
  if (!isRole(role)) return refuse("it has an unknown role");
  if (typeof content !== "string") return refuse("its content is not text");
  const toolCalls = restoreToolCalls(line.toolCalls);
  if (!toolCalls.ok) return refuse(toolCalls.reason);
  return {
    ok: true,
    message: {
      role,
      content,
      ...(typeof line.ts === "string" && line.ts.length > 0 ? { ts: line.ts } : {}),
      ...(line.source === "telegram" ? { source: "telegram" as const } : {}),
      ...(isProvenance(line.provenance) ? { provenance: line.provenance } : {}),
      ...(line.injected === true ? { injected: true as const } : {}),
      ...(toolCalls.calls !== undefined ? { toolCalls: toolCalls.calls } : {}),
      ...(typeof line.toolCallId === "string" && line.toolCallId.length > 0 ? { toolCallId: line.toolCallId } : {}),
      ...(line.isError === true ? { isError: true as const } : {}),
      ...(line.collapsed === true ? { collapsed: true as const } : {}),
      ...(typeof trailStep === "number" && Number.isInteger(trailStep) && trailStep > 0 ? { trailStep } : {}),
      ...(line.packed === true ? { packed: true as const } : {}),
      ...(line.terminalContinuation === true ? { terminalContinuation: true as const } : {}),
      ...(line.outputWithheld === true ? { outputWithheld: true as const } : {}),
      restored: true,
    },
  };
}

/** Every line of a downloaded list, in order. The first line that is not valid refuses the whole list. */
export function restoreUploadedLines(lines: readonly unknown[]): RestoreLinesResult {
  const messages: NormalizedMessage[] = [];
  let withheldOutputs = 0;
  for (const [index, line] of lines.entries()) {
    const result = restoreUploadedLine(line, index);
    if (!result.ok) return result;
    if (result.message.outputWithheld === true) withheldOutputs += 1;
    messages.push(result.message);
  }
  return { ok: true, messages, withheldOutputs };
}

// Codec for the `grok-build` external agent — xAI's Grok Build CLI, `grok`.
// Package: docs/requirements/keryx-external-child-channel (lane 1D, OQ-5);
// evidence: docs/requirements/keryx-external-child-channel/evidence/grok-build.md.
//
// Three pure functions — argv, parse, classify — same shape as
// `antigravity-cli.ts`, its closest model: print mode, one process per turn,
// resume by session id. Every shape below is taken from transcripts recorded
// on grok 1.0.104 (`fixtures/external/live/grok-build/2026-12-07/`), not from
// xAI's published documents, which disagree with each other on flag names.
// Where `grok --help` and a recorded run disagree, the run wins:
//
//   - `--json-schema` is documented as implying `--output-format json`; with
//     `--output-format stream-json` also given, the run stays stream-json and
//     the `result` line carries `structured_output`.
//   - `-s/--session-id` names a NEW session (the `init` line echoes it); it
//     does not resume. `-r/--resume <id>` resumes.
//   - A tool call that needs an approval the headless run cannot get ends the
//     run at once with NO `result` line and exit 0; the action is named on
//     stderr. The embedded docs say a stream without `result` "did not
//     finish" and a failing run exits non-zero; this case exits 0.
//
// No flag that skips or auto-approves permissions (`--always-approve`,
// `--permission-mode bypassPermissions`) is emitted, on any path.
import type { ExternalAgentCodec, ExternalEvent, ExternalRunInput, ProcessOutcome } from "../types";
import { isTerminalEvent } from "../types";

/**
 * The allow rules a `worktree-write` run adds. Recorded: `--allow Edit` lets
 * grok's `search_replace` create and change a file (`allow-rules.stream.jsonl`);
 * `Write` is the rule kind grok names when its `write` tool is refused
 * (`hook-gate.stderr.txt`). `worktree-write` is refused upstream for this agent
 * today (`dispatch.ts`'s `CODEC_WRITE_AGENT_IDS`), so this shape is not built in
 * this release; it is pinned so the day it is, the rules are the recorded ones.
 */
const WRITE_ALLOW_RULES: readonly string[] = ["--allow", "Edit", "--allow", "Write"];

/** The flags every run shares after the prompt. Pure. */
function commonTail(input: ExternalRunInput): string[] {
  const tail: string[] = [];
  if (input.model !== undefined) tail.push("-m", input.model);
  // Inline document, like claude's `--json-schema`: recorded with the report
  // schema passed as a JSON string, 3 of 3 turns ended with a valid
  // `structured_output`.
  if (input.resultSchema !== undefined) tail.push("--json-schema", input.resultSchema);
  if (input.sandbox === "worktree-write") tail.push(...WRITE_ALLOW_RULES);
  return tail;
}

/**
 * Build the launch argv for one `grok` print-mode turn. Pure.
 *
 * ```text
 * grok -p <prompt> --output-format stream-json [-s <session uuid>]
 *      [-m <model>] [--json-schema <inline schema>] [--allow Edit --allow Write]
 * ```
 *
 * `-s` is keryx's own session id when the caller assigns one: grok accepts a
 * caller-chosen UUID for a NEW session and echoes it on `init` (recorded,
 * `turn1-ok.stream.jsonl`). Without it grok assigns its own id, which the
 * parser reads off `init.session_id` the same way.
 *
 * `read-only` adds nothing: in grok's default permission mode a headless run
 * cannot get an edit approved, so an edit ends the turn unapplied (recorded,
 * `permission-needed.stream.jsonl`). Read-only shell commands still run — grok
 * approves those itself (`allow-rules.stream.jsonl`, `pwd && ls -la`).
 */
export function buildGrokBuildArgv(input: ExternalRunInput): readonly string[] {
  const argv: string[] = ["grok", "-p", input.prompt, "--output-format", "stream-json"];
  if (input.sessionId !== undefined) argv.push("-s", input.sessionId);
  argv.push(...commonTail(input));
  return argv;
}

/**
 * Build the argv that continues an existing session with `message`. Pure.
 *
 * ```text
 * grok -p <message> --output-format stream-json -r <sessionRef>
 *      [-m <model>] [--json-schema <inline schema>] [--allow Edit --allow Write]
 * ```
 *
 * `-r` with the id is the recorded resume (`turn2-resume.stream.jsonl`: the
 * second turn remembers the first). `-s` is never combined with it — grok
 * accepts that pair only with `--fork-session`, which makes a new session. A
 * resume started from another directory still runs in the session's original
 * directory (`resume-other-dir.stream.jsonl`), so the spawn cwd does not move
 * a session; keryx spawns it in the child's worktree anyway.
 */
export function buildGrokBuildResumeArgv(sessionRef: string, message: string, input: ExternalRunInput): readonly string[] {
  return ["grok", "-p", message, "--output-format", "stream-json", "-r", sessionRef, ...commonTail(input)];
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

type JsonObject = Record<string, unknown>;

/** Parse one JSONL line into a plain object, or undefined for anything else. Never throws. */
function readJsonObject(line: string): JsonObject | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0) return undefined;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    return asObject(parsed);
  } catch {
    return undefined;
  }
}

function asObject(value: unknown): JsonObject | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonObject) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** Trim a fragment so an operator-facing line stays one readable line. */
function truncate(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

const DETAIL_LIMIT = 160;

/** `result.subtype` values that end a run in failure (grok's embedded headless docs, stream-json table). */
const FAILURE_RESULT_SUBTYPES: ReadonlySet<string> = new Set([
  "error",
  "error_max_turns",
  "error_during_execution",
  "error_max_structured_output_retries",
]);

/**
 * Token totals from a stream-json `result.usage`.
 *
 * grok reports `inputTokens` UNCACHED (recorded: `inputTokens: 95` beside
 * `cacheReadTokens: 19328` on a resumed turn), so the cache buckets are added
 * to the input total, as the claude codec does for the same split.
 * `reasoningTokens` has no canonical field and is not invented into one. No
 * `costUnits`: no recorded stream-json `result` carries a price.
 */
function parseUsage(raw: unknown): ExternalEvent | undefined {
  const usage = asObject(raw);
  if (usage === undefined) return undefined;
  const input = asNumber(usage.inputTokens);
  const output = asNumber(usage.outputTokens);
  const cacheRead = asNumber(usage.cacheReadTokens);
  const cacheWrite = asNumber(usage.cacheWriteTokens);
  if (input === undefined && output === undefined && cacheRead === undefined && cacheWrite === undefined) return undefined;
  const inputTotal =
    input === undefined && cacheRead === undefined && cacheWrite === undefined
      ? undefined
      : (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0);
  return {
    kind: "usage",
    ...(inputTotal === undefined ? {} : { inputTokens: inputTotal }),
    ...(output === undefined ? {} : { outputTokens: output }),
    ...(cacheRead === undefined ? {} : { cacheReadTokens: cacheRead }),
    ...(cacheWrite === undefined ? {} : { cacheWriteTokens: cacheWrite }),
  };
}

/** The text of an `assistant` line: its `text` blocks, joined. */
function assistantText(record: JsonObject): string | undefined {
  const content = asObject(record.message)?.content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const raw of content) {
    const block = asObject(raw);
    if (block?.type === "text" && typeof block.text === "string") parts.push(block.text);
  }
  const text = parts.join("");
  return text.length > 0 ? text : undefined;
}

/**
 * The tool a `tool_call` body names, with its arguments.
 *
 * Recorded bodies: `{shellToolCall:{args:{command,description}}}`,
 * `{readToolCall:{args:{path,limit}}}` and `{function:{name,arguments}}` with
 * `arguments` a JSON STRING (`search_replace`, `write`). The first key names
 * the tool; the names used for the two typed keys are the ones grok's own
 * PreToolUse hook reports (`run_terminal_command`, `hook-gate.requests.jsonl`).
 */
function describeToolCall(raw: unknown): { name: string; args?: unknown; result?: JsonObject } {
  const call = asObject(raw);
  const shell = asObject(call?.shellToolCall);
  if (shell !== undefined) {
    const result = asObject(shell.result);
    return { name: "run_terminal_command", args: shell.args, ...(result === undefined ? {} : { result }) };
  }
  const read = asObject(call?.readToolCall);
  if (read !== undefined) {
    const result = asObject(read.result);
    return { name: "read_file", args: read.args, ...(result === undefined ? {} : { result }) };
  }
  const fn = asObject(call?.function);
  if (fn !== undefined) {
    const result = asObject(fn.result);
    return { name: asString(fn.name) ?? "tool", args: fn.arguments, ...(result === undefined ? {} : { result }) };
  }
  return { name: "tool" };
}

function argsPreview(args: unknown): string | undefined {
  if (args === undefined) return undefined;
  const text = typeof args === "string" ? args : JSON.stringify(args);
  return text === undefined || text.length === 0 ? undefined : truncate(text, DETAIL_LIMIT);
}

/** The first readable error text inside a tool result's `error` or `spawnError`. */
function toolErrorText(result: JsonObject): string | undefined {
  const spawn = asObject(result.spawnError);
  const spawnMessage = asString(spawn?.error);
  if (spawnMessage !== undefined) return spawnMessage;
  const read = asString(asObject(result.error)?.errorMessage);
  if (read !== undefined) return read;
  // `{"error":[{"type":"content","content":{"type":"text","text":"…"}}]}` — recorded for a cancelled `search_replace`.
  const list = result.error;
  if (Array.isArray(list)) {
    for (const item of list) {
      const text = asString(asObject(asObject(item)?.content)?.text);
      if (text !== undefined) return text;
    }
  }
  return undefined;
}

function parseToolCall(record: JsonObject): ExternalEvent[] {
  const subtype = asString(record.subtype);
  const { name, args, result } = describeToolCall(record.tool_call);
  if (subtype === "started") {
    const detail = argsPreview(args);
    return [detail === undefined ? { kind: "tool_call", name } : { kind: "tool_call", name, detail }];
  }
  if (subtype === "completed") {
    if (result === undefined) return [{ kind: "tool_result", detail: `${name} done` }];
    if (result.success !== undefined) return [{ kind: "tool_result", detail: `${name} done` }];
    if (result.failure !== undefined) {
      const exitCode = asNumber(asObject(result.failure)?.exitCode);
      return [{ kind: "tool_result", detail: `${name} failed${exitCode === undefined ? "" : ` (exit ${exitCode})`}` }];
    }
    const message = toolErrorText(result);
    return [{ kind: "tool_result", detail: `${name} failed${message === undefined ? "" : `: ${truncate(message, DETAIL_LIMIT)}`}` }];
  }
  return [];
}

/** The final answer a `result` line carries: the enforced `structured_output` when there is one, else `result`. */
function resultText(record: JsonObject): string | undefined {
  if (record.structured_output !== undefined && record.structured_output !== null) {
    return JSON.stringify(record.structured_output);
  }
  return asString(record.result);
}

function describeResultFailure(record: JsonObject): string {
  const subtype = asString(record.subtype) ?? "unknown";
  const parts = [`grok ended the turn with result.subtype "${subtype}"`];
  const errors = record.errors;
  if (Array.isArray(errors)) {
    const flat = errors.map((entry) => (typeof entry === "string" ? entry : JSON.stringify(entry))).filter((e) => e.length > 0);
    if (flat.length > 0) parts.push(truncate(flat.join("; "), 400));
  }
  return parts.join(": ");
}

/**
 * `{"type":"result",...}` — terminal. `usage` FIRST, as in every other codec,
 * so a pump that stops at the terminal event keeps the usage figure.
 *
 * `child_finished.text` is the enforced `structured_output` when present.
 * Otherwise it is `result.result`, which grok builds by joining EVERY assistant
 * message of the run with nothing between them — recorded: a prompt-only
 * report turn's `result` reads "I'll read `README.md`…{\"contract_version\"…"
 * and does not parse, while its last `assistant` line alone validates. A
 * caller that needs the final message alone reads the last `assistant_text`.
 */
function parseResult(record: JsonObject): ExternalEvent[] {
  const events: ExternalEvent[] = [];
  const usage = parseUsage(record.usage);
  if (usage !== undefined) events.push(usage);
  const subtype = asString(record.subtype);
  const succeeded = subtype === undefined ? record.is_error === false : subtype === "success";
  if (succeeded) {
    const text = resultText(record);
    events.push(text === undefined ? { kind: "child_finished" } : { kind: "child_finished", text });
    return events;
  }
  events.push({ kind: "child_failed", message: describeResultFailure(record) });
  return events;
}

/**
 * Fold one `grok --output-format stream-json` line onto zero or more canonical
 * events. Pure and total: anything unparseable or unmodelled yields `[]`.
 *
 *   system/init        → child_started { sessionRef: session_id }
 *   user               → nothing (the prompt echoed back)
 *   thinking/delta     → thinking
 *   thinking/completed → nothing
 *   assistant          → assistant_text (one whole message)
 *   tool_call/started  → tool_call
 *   tool_call/completed→ tool_result
 *   retry/starting     → retry
 *   result             → usage, then child_finished | child_failed
 */
export function parseGrokBuildEvents(line: string): readonly ExternalEvent[] {
  const record = readJsonObject(line);
  if (record === undefined) return [];
  switch (asString(record.type)) {
    case "system": {
      if (asString(record.subtype) !== "init") return [];
      const sessionId = asString(record.session_id);
      return [sessionId === undefined ? { kind: "child_started" } : { kind: "child_started", sessionRef: sessionId }];
    }
    case "assistant": {
      const text = assistantText(record);
      return text === undefined ? [] : [{ kind: "assistant_text", text }];
    }
    case "thinking": {
      const text = asString(record.text);
      return asString(record.subtype) === "delta" && text !== undefined ? [{ kind: "thinking", text }] : [];
    }
    case "tool_call":
      return parseToolCall(record);
    case "retry": {
      const attempt = asNumber(record.attempt);
      return [{ kind: "retry", message: `grok sent a model call again${attempt === undefined ? "" : ` (attempt ${attempt})`}` }];
    }
    case "result":
      return parseResult(record);
    default:
      return [];
  }
}

/** The codec-port form: the terminal event wins where a line yields several (only `result` does). */
export function parseGrokBuildLine(line: string): ExternalEvent | undefined {
  const events = parseGrokBuildEvents(line);
  return events.find(isTerminalEvent) ?? events[0];
}

/** `type`/`subtype` pairs this codec maps or deliberately skips. */
const KNOWN_SUBTYPES: Readonly<Record<string, ReadonlySet<string | undefined>>> = {
  system: new Set(["init"]),
  user: new Set([undefined]),
  assistant: new Set([undefined]),
  thinking: new Set(["delta", "completed"]),
  tool_call: new Set(["started", "completed"]),
  retry: new Set(["starting"]),
  result: new Set(["success", ...FAILURE_RESULT_SUBTYPES]),
};

/**
 * Whether this codec RECOGNISES a line. The prompt echo (`user`) and
 * `thinking/completed` are recognised but unmapped; a `type` or `subtype` not
 * in the table — the embedded docs name `max_turns_reached` and
 * `auto_compact_*` as possible — is not, so it counts as a parse-skip, the
 * version-drift signal.
 */
export function isRecognisedGrokBuildLine(line: string): boolean {
  const trimmed = line.trim();
  if (trimmed.length === 0) return true;
  const record = readJsonObject(trimmed);
  if (record === undefined) return false;
  const type = asString(record.type);
  if (type === undefined || !Object.hasOwn(KNOWN_SUBTYPES, type)) return false;
  return KNOWN_SUBTYPES[type]?.has(asString(record.subtype)) === true;
}

// ---------------------------------------------------------------------------
// Failure classification
// ---------------------------------------------------------------------------

/** clap's rejection of an argv this build does not accept — recorded (`argv-rejected.stderr.txt`). */
const ARGV_REJECTION = /^error: (?:unexpected argument|invalid value|unrecognized subcommand|the argument)[^\n]*/m;

/**
 * The stderr line of a headless run stopped by a permission it could not ask
 * for — recorded verbatim on 1.0.104 (`permission-needed.stderr.txt`):
 * "permission required: Edit `<path>` was not run, as a headless run cannot ask for approval".
 */
const PERMISSION_REQUIRED = /permission required: ([^\n]*?) was not run, as a headless run cannot ask for approval/;

/** `Error: …` on stderr — recorded for an unknown model (`unknown-model.stderr.txt`). */
const STDERR_ERROR = /^Error: ([^\n]+)/m;

/** No usable login. The wording is grok's own string ("No cached credentials found. Run `grok login` first."); no live fixture. */
const AUTH_PATTERNS = /\b(no cached credentials|grok login|not logged in|unauthori[sz]ed|401|authenticat(e|ion|ed) (failed|required))\b/i;

/** Quota or rate limit. No live fixture. */
const LIMIT_PATTERNS = /\b(usage limit|rate limit|quota|too many requests|429)\b/i;

function lastTerminalEvent(events: readonly ExternalEvent[]): ExternalEvent | undefined {
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const event = events[i];
    if (event !== undefined && isTerminalEvent(event)) return event;
  }
  return undefined;
}

/**
 * Classify a finished `grok` turn. Null means it succeeded. Pure.
 *
 *   - clap argv rejection on stderr → command-line mismatch (checked first: the
 *     run never reached the agent).
 *   - a `result` of subtype `success` → null.
 *   - a `result` of an error subtype → its subtype and errors, auth and limit
 *     wording recognised.
 *   - no `result`, and stderr names a permission the headless run could not ask
 *     for → `(blocked on approval)`, which `runtime.ts` classifies `Denied`.
 *     Recorded with exit 0: the exit code is NOT a success signal for grok.
 *   - the wall-clock ceiling → timed out.
 *   - no `result` and `Error: …` on stderr → that error, auth and limit wording
 *     recognised.
 *   - anything else without a `result` → the stream ended without one.
 */
export function classifyGrokBuildFailure(outcome: ProcessOutcome): string | null {
  const rejected = ARGV_REJECTION.exec(outcome.stderr);
  if (rejected !== null) {
    return (
      `grok rejected the command line: ${truncate(rejected[0], 200)} — the argv keryx sends was recorded ` +
      `against grok 1.0.104, so this is a CLI version mismatch; check "grok --version"`
    );
  }

  const terminal = lastTerminalEvent(outcome.events);
  if (terminal?.kind === "child_finished") return null;

  if (terminal?.kind === "child_failed") {
    const haystack = `${terminal.message}\n${outcome.stderr}`;
    if (AUTH_PATTERNS.test(haystack)) return `grok has no usable credentials: ${terminal.message} — run \`grok login\``;
    if (LIMIT_PATTERNS.test(haystack)) return `grok reported a usage or rate limit: ${terminal.message}`;
    return terminal.message;
  }

  const permission = PERMISSION_REQUIRED.exec(outcome.stderr);
  if (permission !== null) {
    return (
      `grok stopped at a tool call its headless run cannot ask you to approve (blocked on approval): ` +
      `${truncate(permission[1] ?? "", 200)}. Allow it with an \`--allow\` rule, or give it a task that needs none.`
    );
  }

  if (outcome.timedOut) return "grok produced no result before the wall-clock ceiling and was killed";

  const error = STDERR_ERROR.exec(outcome.stderr);
  if (error !== null) {
    const message = truncate(error[1] ?? "", 400);
    if (AUTH_PATTERNS.test(message)) return `grok could not authenticate: ${message} — run \`grok login\``;
    if (LIMIT_PATTERNS.test(message)) return `grok reported a usage or rate limit: ${message}`;
    return `grok failed (exit ${outcome.exitCode}): ${message}`;
  }

  if (AUTH_PATTERNS.test(outcome.stderr)) {
    return `grok could not authenticate and wrote no result (exit ${outcome.exitCode}) — run \`grok login\``;
  }
  return `transcript ended without a result line (exit ${outcome.exitCode})`;
}

/**
 * The shipped `grok-build` adapter. No `buildStreamingArgv`/`encodeStdinMessage`:
 * grok's print mode has no stdin input format (`grok --help` lists none), so
 * operator messages go through resume, as for codex.
 */
export const grokBuildCodec: ExternalAgentCodec = {
  id: "grok-build",
  buildArgv: buildGrokBuildArgv,
  parseLine: parseGrokBuildLine,
  parseEvents: parseGrokBuildEvents,
  classifyFailure: classifyGrokBuildFailure,
  buildResumeArgv: buildGrokBuildResumeArgv,
  isRecognisedLine: isRecognisedGrokBuildLine,
};

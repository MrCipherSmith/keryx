/**
 * Pure helpers that keep an agent turn going when the model stumbles instead of
 * finishing: broken tool arguments, a tool name that is almost right, a repeated
 * call whose result did change, and a reply that stops before the work does.
 *
 * Small models hit these often and strong ones now and then. Everything here is a
 * function of its input; the turn loop in `agent.ts` decides what to do with the answer.
 */

import { createHash } from "node:crypto";

// --- tool arguments ---------------------------------------------------------

export type ToolArguments =
  | { ok: true; value: Record<string, unknown>; repaired: boolean }
  | { ok: false; problem: string };

function parseObject(text: string): { value: Record<string, unknown> } | { problem: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { problem: cause instanceof Error ? cause.message : String(cause) };
  }
  // Some providers send `null` for a call without arguments.
  if (parsed === null) return { value: {} };
  if (typeof parsed === "object" && !Array.isArray(parsed)) return { value: parsed as Record<string, unknown> };
  return { problem: `expected a JSON object, got ${Array.isArray(parsed) ? "an array" : `a ${typeof parsed}`}` };
}

/**
 * Drop a comma that stands right before `}` or `]`, and escape raw line breaks and tabs inside
 * strings. Both are unambiguous slips: the repaired text can mean only one thing. Anything that
 * would need a guess (a missing quote, a missing brace) is left broken, because a cut-off call
 * completed by guesswork could run with half of its arguments.
 */
function repairJsonText(text: string): string {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (ch === "\\") {
        out += ch + (text[i + 1] ?? "");
        i += 1;
      } else if (ch === "\n") out += "\\n";
      else if (ch === "\r") out += "\\r";
      else if (ch === "\t") out += "\\t";
      else {
        if (ch === '"') inString = false;
        out += ch;
      }
      continue;
    }
    if (ch === '"') inString = true;
    if (ch === "," && /^\s*[}\]]/.test(text.slice(i + 1))) continue;
    out += ch;
  }
  return out;
}

/** Read a tool call's argument text. Empty text means no arguments. */
export function readToolArguments(raw: string): ToolArguments {
  const text = raw.trim();
  if (text.length === 0) return { ok: true, value: {}, repaired: false };
  const first = parseObject(text);
  if ("value" in first) return { ok: true, value: first.value, repaired: false };
  const second = parseObject(repairJsonText(text));
  if ("value" in second) return { ok: true, value: second.value, repaired: true };
  return { ok: false, problem: first.problem };
}

/**
 * Turn `"10"` into `10` and `"true"` into `true` where the tool's schema asks for a number or a
 * boolean at the top level and does not accept a string. Returns the same object when nothing changed.
 */
export function coerceToSchema(schema: unknown, value: Record<string, unknown>): Record<string, unknown> {
  const properties = (schema as { properties?: unknown } | undefined)?.properties;
  if (properties === null || typeof properties !== "object") return value;
  let out = value;
  for (const [key, current] of Object.entries(value)) {
    if (typeof current !== "string" || !Object.hasOwn(properties, key)) continue;
    const type = (properties as Record<string, { type?: unknown } | undefined>)[key]?.type;
    const text = current.trim();
    let next: unknown;
    if ((type === "integer" && /^-?\d+$/.test(text)) || (type === "number" && /^-?\d+(?:\.\d+)?$/.test(text))) {
      const n = Number(text);
      if (type === "number" ? Number.isFinite(n) : Number.isSafeInteger(n)) next = n;
    } else if (type === "boolean" && (text === "true" || text === "false")) {
      next = text === "true";
    }
    if (next === undefined) continue;
    if (out === value) out = { ...value };
    out[key] = next;
  }
  return out;
}

/**
 * The argument text the rest of the turn should use for this call: repaired and coerced when that
 * is safe, otherwise exactly what the model sent. Done once, before the repeat guard, the hooks and
 * the approval, so the call that is approved is the call that runs.
 */
export function normalizeToolArguments(name: string, raw: string, schema: unknown): string {
  const read = readToolArguments(raw);
  if (!read.ok) return raw;
  // `ask_user` decides from its flags whether a person has to answer, so its types are never guessed.
  const coerced = name === "ask_user" ? read.value : coerceToSchema(schema, read.value);
  return read.repaired || coerced !== read.value ? JSON.stringify(coerced) : raw;
}

/** What the model reads when its arguments cannot be parsed. Nothing ran. */
export function brokenArgumentsMessage(name: string, problem: string): string {
  return (
    `invalid input for ${name}: the arguments are not valid JSON (${problem}), so the call did not run. ` +
    "Send the whole call again with complete JSON: every quote and bracket closed, and line breaks inside strings written as \\n. " +
    "If the text is long, split the work into smaller calls."
  );
}

const BROKEN_ARGUMENTS_KEPT_CHARS = 2000;

/**
 * Arguments as they go into the history. Some servers (Ollama among them) reject a whole request
 * when an earlier tool call in it holds invalid JSON, so a broken call is kept as text in an object.
 */
export function historyToolArguments(raw: string): string {
  if (readToolArguments(raw).ok) return raw;
  return JSON.stringify({ invalid_json: raw.slice(0, BROKEN_ARGUMENTS_KEPT_CHARS) });
}

// --- tool names -------------------------------------------------------------

function editDistanceWithin(a: string, b: string, limit: number): boolean {
  if (Math.abs(a.length - b.length) > limit) return false;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length]! <= limit;
}

const MAX_TOOL_NAME_COMPARED = 64;

/** The tool the model most likely meant, or `undefined` when no name is close. */
export function nearestToolName(name: string, names: readonly string[]): string | undefined {
  const squash = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, "");
  const wanted = squash(name.slice(0, MAX_TOOL_NAME_COMPARED));
  if (wanted.length === 0) return undefined;
  const same = names.find((n) => squash(n) === wanted);
  if (same !== undefined) return same;
  // Two typos in a short name could be a different word altogether.
  const limit = wanted.length >= 8 ? 2 : 1;
  const close = names.filter((n) => editDistanceWithin(wanted, squash(n), limit));
  return close.length === 1 ? close[0] : undefined;
}

/** The error for a call to a tool that does not exist, with the way out when there is one. */
export function unknownToolMessage(name: string, names: readonly string[]): string {
  const base = `unknown tool: ${name}`;
  const nearest = nearestToolName(name, names);
  if (nearest !== undefined) return `${base}. Did you mean ${nearest}? Call it by that exact name.`;
  if (/^(?:keryx|git|bun|npm|npx|node|python3?|cargo|go|make)[\s_]/.test(name) && names.includes("shell_exec")) {
    return `${base}. That looks like a shell command: run it with shell_exec.`;
  }
  return base;
}

/**
 * The ctx-guard hook names `keryx ctx …` commands, and a model can take them for tool names. Say how
 * to run them, and name the tool that does the same when this session has one.
 */
export function ctxGuardHint(output: string, names: readonly string[]): string {
  if (!output.startsWith("shell_exec refused by hook keryx.ctx-guard:")) return output;
  const tool = /keryx ctx read\b/.test(output) ? "read_file" : /keryx ctx rg\b/.test(output) ? "search_code" : undefined;
  return (
    `${output}\nkeryx ctx is a shell command, not a tool: run it with shell_exec.` +
    (tool !== undefined && names.includes(tool) ? ` The ${tool} tool does the same.` : "")
  );
}

// --- repeated calls ---------------------------------------------------------

/**
 * A digest of a tool result without the parts that differ on every run of an unchanged command:
 * durations, clock times and job ids. Without this, `[0.35ms]` would make each run look new.
 */
export function resultFingerprint(output: string, isError: boolean): string {
  const stable = output
    .replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?/g, "<time>")
    .replace(/\b\d{1,2}:\d{2}:\d{2}(?:\.\d+)?\b/g, "<time>")
    .replace(/\b\d+(?:\.\d+)?\s?(?:ns|µs|μs|us|ms|s|sec|secs|seconds?|m|min|minutes?)\b/g, "<duration>")
    .replace(/\b(?:job|task)-[\w-]+/g, "<job>")
    .replace(/\s+/g, " ")
    .trim();
  return createHash("sha256").update(isError ? "error\0" : "ok\0").update(stable).digest("hex");
}

/**
 * Remembers what each call returned, so the repeat guard can tell a loop from work. The same call
 * counts as a repeat only while it keeps returning what it has already returned and nothing else
 * happened in between.
 */
export class RepeatLedger {
  private readonly seen = new Map<string, Set<string>>();
  private readonly changes = new Set<string>();

  /** True when this call returned something it has not returned before (its first result is not news). */
  recordResult(hash: string, fingerprint: string): boolean {
    const known = this.seen.get(hash);
    if (known === undefined) {
      this.seen.set(hash, new Set([fingerprint]));
      return false;
    }
    if (known.has(fingerprint)) return false;
    known.add(fingerprint);
    return true;
  }

  /**
   * True the first time a call that may change files runs. Only the first time: two edits undoing each
   * other, or two commands taking turns, would otherwise keep the guard open for the whole turn.
   */
  recordPossibleChange(hash: string): boolean {
    if (this.changes.has(hash)) return false;
    this.changes.add(hash);
    return true;
  }
}

// --- a reply that goes in circles --------------------------------------------

/** How much of the end of a reply is looked at, and how much new text arrives between two looks. */
const LOOP_TAIL_CHARS = 6_000;
const LOOP_CHECK_EVERY_CHARS = 400;
/** One passage has to fill this much text, this many times over. Real answers do not come near either. */
const LOOP_MIN_CHARS = 4_000;
const LOOP_MIN_REPEATS = 8;
const LOOP_MIN_SENTENCE_CHARS = 12;
const LOOP_MIN_SENTENCES = 24;

/** The length of the shortest passage whose repetition makes up the whole of `text`. */
function shortestPeriod(text: string): number {
  const border = new Int32Array(text.length);
  for (let i = 1, k = 0; i < text.length; i += 1) {
    while (k > 0 && text[i] !== text[k]) k = border[k - 1]!;
    if (text[i] === text[k]) k += 1;
    border[i] = k;
  }
  return text.length - (border[text.length - 1] ?? 0);
}

/** Whether the end of `text` says the same few things again and again: one passage back to back, or a few sentences in any order. */
export function endsInLoop(text: string): boolean {
  if (text.length < LOOP_MIN_CHARS) return false;
  if (shortestPeriod(text.slice(-LOOP_MIN_CHARS)) <= LOOP_MIN_CHARS / LOOP_MIN_REPEATS) return true;
  const sentences = text
    .slice(-LOOP_TAIL_CHARS)
    .split(/\n+|(?<=[.!?…])\s+/)
    .slice(1, -1)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter((s) => s.length >= LOOP_MIN_SENTENCE_CHARS);
  const length = sentences.reduce((sum, s) => sum + s.length, 0);
  return sentences.length >= LOOP_MIN_SENTENCES && length >= LOOP_MIN_CHARS * 0.75 && new Set(sentences).size * LOOP_MIN_REPEATS <= sentences.length;
}

/** Watches one stream of a reply as it arrives. */
export class LoopWatch {
  private tail = "";
  private unchecked = 0;

  /** True once the text goes in circles. */
  push(delta: string): boolean {
    this.tail = (this.tail + delta).slice(-LOOP_TAIL_CHARS);
    this.unchecked += delta.length;
    if (this.unchecked < LOOP_CHECK_EVERY_CHARS) return false;
    this.unchecked = 0;
    return endsInLoop(this.tail);
  }
}

/** A reply stopped for going in circles, without the circles: kept whole, it would teach the model to go on with them. */
export function withoutLoop(text: string): string {
  const kept = text.slice(0, Math.max(0, text.length - LOOP_TAIL_CHARS) + LOOP_CHECK_EVERY_CHARS).trimEnd();
  return `${kept}\n[the same text went on repeating and was removed]`;
}

/** The nudge after such a reply, without the control envelope. */
export const LOOP_NUDGE =
  "Your last reply was stopped because it repeated the same text over and over. Do not continue it. " +
  "Take one concrete next step with a tool call, or give a short final answer.";

// --- steps that bring nothing new ---------------------------------------------

/** Steps in a row without anything new before the model is told, again and again at this distance. */
export const STALE_STEPS_PER_NUDGE = 4;
/** Steps in a row without anything new before the turn ends. */
export const MAX_STALE_STEPS = 12;

const MIN_ECHOED_ARGUMENT_CHARS = 3;

/** `output` without the argument values it repeats, so "no matches for a" and "no matches for b" read the same. */
function withoutEchoedArguments(output: string, input: string): string {
  const read = readToolArguments(input);
  if (!read.ok) return output;
  return Object.values(read.value)
    .filter((v): v is string => typeof v === "string" && v.trim().length >= MIN_ECHOED_ARGUMENT_CHARS)
    .sort((a, b) => b.length - a.length)
    .reduce((text, value) => text.replaceAll(value, "<argument>"), output);
}

/**
 * Counts steps whose calls all returned what this session has already seen since its files last changed. The repeat
 * guard above looks at one exact call; a model can also go in circles with slightly different ones, or with two that
 * take turns.
 */
export class StaleSteps {
  private readonly seen = new Set<string>();
  private news = false;
  private looked = false;
  private count = 0;

  /** One finished call of the current step that can only tell the model something. */
  recordLook(name: string, input: string, output: string, isError: boolean): void {
    this.looked = true;
    const key = `${name}\0${resultFingerprint(withoutEchoedArguments(output, input), isError)}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.news = true;
  }

  /** Results left the model's view, so reading them again is not going in circles. */
  forgetResults(): void {
    this.seen.clear();
  }

  /** Something happened in this step that is not a look: a changed file, a subagent, an answer of the operator. */
  recordProgress(): void {
    this.seen.clear();
    this.news = true;
  }

  /** This step waited for something outside. The answer may be the same as before, and that is no circle. */
  recordWait(): void {
    this.news = true;
  }

  /** Ends the step and says how many in a row, this one included, brought nothing new. */
  endStep(): number {
    if (this.looked || this.news) this.count = this.news ? 0 : this.count + 1;
    this.looked = false;
    this.news = false;
    return this.count;
  }
}

// --- waiting for something slow -----------------------------------------------

const MIN_WAIT_SECONDS = 5;
/** How often one waiting command may run in a turn: an hour and a half of one-minute waits. */
export const MAX_WAITING_ATTEMPTS = 90;

/** A command that starts by sleeping, as in `sleep 30 && gh run view 1`: asking again is how one waits for a slow job. */
export function isWaitingCommand(toolName: string, input: string): boolean {
  if (toolName !== "shell_exec") return false;
  const read = readToolArguments(input);
  const command = read.ok ? read.value["command"] : undefined;
  const sleep = typeof command === "string" ? /^\s*sleep\s+(\d+(?:\.\d+)?)([smh]?)\s*(?:$|&&|;|\n)/.exec(command) : null;
  return sleep !== null && Number(sleep[1]) * { "": 1, s: 1, m: 60, h: 3600 }[sleep[2] as "" | "s" | "m" | "h"] >= MIN_WAIT_SECONDS;
}

/** The nudge after several such steps, without the control envelope. */
export function staleStepsNudge(steps: number): string {
  return (
    `Your last ${steps} steps returned only results you had already seen, and no file changed. Stop looking and use what you know: ` +
    "make the change, or try a clearly different approach. If something is missing or you are stuck, say what in a final answer."
  );
}

// --- replies that stop too early --------------------------------------------

/** How many times one turn asks the model to go on after a reply that stopped too early. */
export const MAX_UNFINISHED_REPLY_NUDGES = 2;

/** How many times one turn warns the model that a whole batch was refused before the turn ends. */
export const MAX_STALL_NUDGES = 3;

export type UnfinishedReply = "empty" | "call-as-text" | "announced";

const CALL_AS_TEXT = /^<(?:tool_call|function_call|function=)|<\/(?:tool_call|function_call|function)>$/;

// Deliberately narrow: a false match costs a request and a second final answer. Only the last
// sentence is read, only these verbs count, and a condition or a question is never a promise.
const ANNOUNCED_EN =
  /^(?:(?:ok(?:ay)?|good|great|now|next|then|so|first|finally)[,.!]?\s+)*(?:let me|i['’]ll|i will|i['’]m going to|i am going to|i need to)\s+(?:(?:now|then|first|also|just|quickly)\s+)*(?:re-?)?(?:run|check|fix|verify|test|read|look at|open|update|edit|apply|create|write|add|search|examine|inspect|view|try|continue)\b/i;
const ANNOUNCED_RU =
  /^(?:(?:теперь|сейчас|далее|затем|итак)[,]?\s+)+(?:я\s+)?(?:запущу|запускаю|проверю|проверяю|исправлю|исправляю|посмотрю|прочитаю|открою|обновлю|добавлю|создам|напишу|найду|изучу)(?=[\s.,:…]|$)/i;
const CONDITIONAL = /\?$|\b(?:if|once|when|whenever|unless|after you|as soon as)\b|(?:^|\s)(?:если|когда|как только)(?=\s)/i;

/** Why this toolless reply does not look like the end of the work, or `undefined` when it does. */
export function unfinishedReply(text: string): UnfinishedReply | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return "empty";
  if (CALL_AS_TEXT.test(trimmed)) return "call-as-text";
  if (trimmed.endsWith(":")) return "announced";
  const lastLine = trimmed.slice(trimmed.lastIndexOf("\n") + 1).trim();
  const last = lastLine.split(/(?<=[.!?…])\s+/).at(-1) ?? "";
  return (ANNOUNCED_EN.test(last) || ANNOUNCED_RU.test(last)) && !CONDITIONAL.test(last) ? "announced" : undefined;
}

const UNFINISHED_WHAT: Record<UnfinishedReply, string> = {
  empty: "Your last reply was empty: no text and no tool call.",
  "call-as-text": "Your last reply wrote a tool call as plain text, so nothing ran.",
  announced: "Your last reply announced a next step but made no tool call, so nothing ran.",
};

/** The nudge text, without the control envelope. */
export function unfinishedReplyNudge(kind: UnfinishedReply): string {
  return (
    `${UNFINISHED_WHAT[kind]} If work remains, take the next step now with one real tool call. ` +
    "If the task is finished, say so in one short final answer."
  );
}

/** What the operator reads when the turn ends on such a reply. */
export function unfinishedReplyNotice(kind: UnfinishedReply): string {
  const what: Record<UnfinishedReply, string> = {
    empty: "The model's last reply was empty",
    "call-as-text": "The model wrote a tool call as plain text, which cannot run",
    announced: "The model announced a next step but did not take it",
  };
  return `\n[stopped] ${what[kind]}. The task may not be finished; send "continue" to go on.\n`;
}

/** The nudge after a batch in which the repeat guard refused every call, without the control envelope. */
export const STALL_NUDGE =
  "Every call in your last reply was refused: you already ran it several times, the result was the same and nothing changed in between. " +
  "Use the results you have and do something different: change a file, use other arguments or another tool. " +
  "If the task is finished or you are stuck, say so in a final answer. Another reply with only refused calls ends the turn.";

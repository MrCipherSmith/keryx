// The keryx commands the operator assistant's `keryx_query` tool may run in a project, unasked (owner decision
// 2026-12-18, "чтение + карточки").
//
// Fail-closed: an argv runs only when its verb is listed below and every option and operand fits that verb's spec.
// Each listed verb was checked by reading its implementation: it writes no file in the project (no state, no cache,
// no `.metaproject/data` artifact), calls no network and no model, and spawns no agent. What it may still touch,
// and how the runner holds that off (`assistant-keryx.ts` sets the environment):
//
//   - `flow …` and `review …` go through `applyProjectGithubAccount` in the CLI entry: it opens the user-global review
//     account store (`~/.keryx/desktop-review/watchers.sqlite`, keryx's own file, never the project's) and, when the
//     project has a GitHub account selected, runs `gh auth token --user <login>` and sets `GH_TOKEN` in that child's
//     own environment. None of the listed verbs calls GitHub with it, and the token never reaches the assistant: the
//     run's output is the command's own stdout/stderr. It is not skipped under `KERYX_TOOL_CALL=1`, because an agent's
//     `shell_exec` sets that too and its `keryx review …` needs the project's account.
//   - graph reads run `git status` to judge freshness: `GIT_OPTIONAL_LOCKS=0` keeps git from refreshing the index.
//   - `memory search` notes the call in an active review's log: `KERYX_REVIEW_RECORDED=1` turns that off.
//
// Left out on purpose (each writes, spends or reaches the network): `update`; `governance report` (writes its
// artifacts even with --json); `gdgraph build`/`repomap`; `wiki index`/`refresh`/`freshness`; `health run`; `test
// analyze`/`run`/`suggest`; `flow plan` (model); `flow check-complete` and `review reviews` (GitHub); `version check`
// and `doctor` (npm registry); every `ctx` verb (gdctx writes raw logs into the project); `wiki ask --rerank`
// (embedding model); `memory search --save-report`; schedule changes (the assistant's card tools ask for those).
//
// Pure: the runner and the project lookup live in `../acp/assistant-keryx.ts`.

/**
 * An accepted command: `argv` to run, with the verb's operands first and each option after them as `--opt value`
 * (keryx's own parsers take the first word that is not an option as the operand, so `wiki ask --k 5 "q"` would ask
 * "5"); `paths` are the path operands, which the runner checks against the project's real folder.
 */
export type KeryxQueryVerdict =
  | { readonly ok: true; readonly argv: readonly string[]; readonly paths: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** An option's value: any text that passes the argument checks, or one that must match `pattern`. */
interface OptionSpec {
  /** Takes a value (`--opt value` or `--opt=value`); otherwise a bare flag. */
  readonly valued?: boolean;
  readonly pattern?: RegExp;
}

/** What an operand is: free text (a question, a search), a project-relative path, or one of a few words. */
type OperandKind = { readonly kind: "text" } | { readonly kind: "path" } | { readonly kind: "id" } | { readonly kind: "enum"; readonly values: readonly string[] };

interface VerbSpec {
  /** The command words, e.g. `["flow", "status"]`. */
  readonly words: readonly string[];
  /**
   * What running it is (capabilities.ts, ADR-0004): only `read` is admitted, so a verb that writes, spends or reaches
   * the network cannot be listed here without changing this type. The verbs left out are `KERYX_QUERY_LEFT_OUT`.
   */
  readonly capability: "read";
  /** Operands in order; `min` of them are required. */
  readonly operands: readonly OperandKind[];
  readonly min: number;
  readonly options: Readonly<Record<string, OptionSpec>>;
  /** Options that must be present (`gdgraph query` stays in process only with `--json`). */
  readonly required?: readonly string[];
}

const NUMBER = /^\d{1,4}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const TEXT: OperandKind = { kind: "text" };
const PATH: OperandKind = { kind: "path" };
const ID: OperandKind = { kind: "id" };
const JSON_FLAG: Record<string, OptionSpec> = { "--json": {} };

const SPECS: readonly VerbSpec[] = [
  { capability: "read", words: ["--version"], operands: [], min: 0, options: {} },
  { capability: "read", words: ["commands"], operands: [], min: 0, options: { "--json": {}, "--intents": {}, "--module": { valued: true, pattern: NAME }, "--intent": { valued: true } } },
  { capability: "read", words: ["flow", "list"], operands: [], min: 0, options: JSON_FLAG },
  { capability: "read", words: ["flow", "status"], operands: [ID], min: 0, options: {} },
  { capability: "read", words: ["flow", "next"], operands: [ID], min: 1, options: {} },
  { capability: "read", words: ["review", "status"], operands: [PATH], min: 1, options: {} },
  { capability: "read", words: ["gdgraph", "affected"], operands: [PATH], min: 1, options: { "--json": {}, "--ranked": {}, "--depth": { valued: true, pattern: NUMBER } } },
  { capability: "read", words: ["gdgraph", "context"], operands: [], min: 0, options: {} },
  { capability: "read", words: ["gdgraph", "find"], operands: [TEXT], min: 1, options: {} },
  { capability: "read", words: ["gdgraph", "symbol"], operands: [TEXT], min: 1, options: JSON_FLAG },
  { capability: "read", words: ["gdgraph", "path"], operands: [TEXT, TEXT], min: 2, options: {} },
  // Without --json the query is handed to the project's own copy of the graph CLI, which is project code.
  { capability: "read", words: ["gdgraph", "query"], operands: [{ kind: "enum", values: ["cycles", "orphans"] }], min: 1, options: JSON_FLAG, required: ["--json"] },
  { capability: "read", words: ["wiki", "ask"], operands: [TEXT], min: 1, options: { "--json": {}, "--k": { valued: true, pattern: NUMBER }, "--as-of": { valued: true, pattern: DATE } } },
  { capability: "read", words: ["wiki", "status"], operands: [], min: 0, options: {} },
  {
    capability: "read",
    words: ["memory", "search"],
    operands: [TEXT],
    min: 1,
    options: {
      "--json": {},
      "--module": { valued: true, pattern: NAME },
      "--entity": { valued: true },
      "--status": { valued: true, pattern: NAME },
      "--class": { valued: true, pattern: NAME },
      "--limit": { valued: true, pattern: NUMBER },
      "--as-of": { valued: true, pattern: DATE },
    },
  },
  { capability: "read", words: ["test", "related"], operands: [PATH], min: 1, options: JSON_FLAG },
  { capability: "read", words: ["health", "status"], operands: [], min: 0, options: {} },
  { capability: "read", words: ["health", "gate"], operands: [], min: 0, options: { "--strict-warn": {} } },
  { capability: "read", words: ["health", "sources"], operands: [], min: 0, options: {} },
  { capability: "read", words: ["health", "trend"], operands: [], min: 0, options: { "--scope": { valued: true, pattern: NAME }, "--limit": { valued: true, pattern: NUMBER } } },
  { capability: "read", words: ["governance", "show"], operands: [], min: 0, options: JSON_FLAG },
  { capability: "read", words: ["schedule", "list"], operands: [], min: 0, options: {} },
  { capability: "read", words: ["schedule", "show"], operands: [ID], min: 1, options: {} },
  { capability: "read", words: ["assistant", "pending"], operands: [], min: 0, options: { "--json": {}, "--session": { valued: true, pattern: NAME } } },
  // The spend ledger of this machine, whatever the project: reads its files and writes nothing (spend.ts).
  {
    capability: "read",
    words: ["assistant", "spend"],
    operands: [],
    min: 0,
    options: { "--json": {}, "--by": { valued: true, pattern: /^(project|session|day)$/ }, "--day": { valued: true, pattern: DATE }, "--days": { valued: true, pattern: NUMBER }, "--since": { valued: true, pattern: /^(\d{1,4}[mhdw]|\d{4}-\d{2}-\d{2})$/ } },
  },
  {
    capability: "read",
    words: ["openspec", "list"],
    operands: [],
    min: 0,
    options: { "--json": {}, "--kind": { valued: true, pattern: /^(spec|change|archive)$/ }, "--cursor": { valued: true, pattern: NAME } },
    required: ["--kind"],
  },
  {
    capability: "read",
    words: ["openspec", "show"],
    operands: [PATH],
    min: 1,
    options: { "--json": {}, "--artifact": { valued: true, pattern: /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/ }, "--section": { valued: true, pattern: NAME }, "--expected-digest": { valued: true, pattern: /^(sha256:)?[a-f0-9]{64}$/ } },
  },
  {
    capability: "read",
    words: ["openspec", "search"],
    operands: [TEXT],
    min: 1,
    options: { "--json": {}, "--scope": { valued: true, pattern: /^(all|spec|change|archive)$/ }, "--cursor": { valued: true, pattern: NAME } },
  },
];

/** Each verb `keryx_query` runs, with its usage line and its capability (all `read`). */
export const KERYX_QUERY_VERBS: readonly { readonly words: readonly string[]; readonly usage: string; readonly capability: "read" }[] = SPECS.map((spec) => ({
  words: spec.words,
  usage: usageOf(spec),
  capability: spec.capability,
}));

/**
 * The keryx verbs `keryx_query` leaves out on purpose (the file header: each writes, spends or reaches the network),
 * with what each is for the assistant (capabilities.ts, ADR-0004): `change-with-card` when the chat has an operator card
 * that runs it (`card`, the card tool's name), otherwise `never`. Listed so the inventory names them; `checkKeryxQuery`
 * refuses every verb not in `SPECS` whether listed here or not.
 */
export const KERYX_QUERY_LEFT_OUT: readonly {
  readonly words: readonly string[];
  readonly capability: "change-with-card" | "never";
  readonly why: string;
  readonly card?: string;
}[] = [
  { words: ["update"], capability: "never", why: "rewrites the project's Keryx files" },
  { words: ["governance", "report"], capability: "never", why: "writes its artifacts, even with --json" },
  { words: ["gdgraph", "build"], capability: "change-with-card", why: "writes the graph into the project", card: "project_gdgraph_build" },
  { words: ["gdgraph", "repomap"], capability: "never", why: "writes into the project" },
  { words: ["wiki", "index"], capability: "never", why: "writes the wiki index" },
  { words: ["wiki", "refresh"], capability: "never", why: "writes wiki pages" },
  { words: ["wiki", "freshness"], capability: "never", why: "writes the freshness queue" },
  { words: ["health", "run"], capability: "never", why: "runs the project's checks and writes the report" },
  { words: ["test", "analyze"], capability: "never", why: "writes the testing context" },
  { words: ["test", "run"], capability: "never", why: "runs the project's code" },
  { words: ["test", "suggest"], capability: "never", why: "writes into the project" },
  { words: ["flow", "init"], capability: "change-with-card", why: "creates a flow package in the project", card: "project_flow_start" },
  { words: ["flow", "block"], capability: "change-with-card", why: "changes a flow's state", card: "project_flow_block" },
  { words: ["flow", "plan"], capability: "never", why: "calls a model" },
  { words: ["flow", "check-complete"], capability: "never", why: "calls GitHub" },
  { words: ["review", "reviews"], capability: "never", why: "calls GitHub" },
  { words: ["version", "check"], capability: "never", why: "calls the npm registry" },
  { words: ["doctor"], capability: "never", why: "calls the npm registry" },
  { words: ["assistant", "preferences", "remove"], capability: "never", why: "removes the owner's preference" },
  { words: ["assistant", "errands", "start"], capability: "never", why: "starts an errand as the owner; the chat uses errand_start and its card" },
  { words: ["assistant", "errands", "limit"], capability: "never", why: "changes the spend limit the owner gave an errand" },
  { words: ["assistant", "errands", "cancel"], capability: "never", why: "cancels an errand as the owner; the chat uses errand_finish" },
  { words: ["assistant", "limits", "set"], capability: "never", why: "changes the owner's daily spend limit" },
  { words: ["assistant", "limits", "clear"], capability: "never", why: "removes the owner's daily spend limit" },
  { words: ["ctx"], capability: "never", why: "every ctx verb writes raw logs into the project" },
  { words: ["schedule", "add"], capability: "change-with-card", why: "changes the schedule", card: "schedule_create" },
  { words: ["schedule", "pause"], capability: "change-with-card", why: "changes the schedule", card: "schedule_pause" },
  { words: ["schedule", "resume"], capability: "change-with-card", why: "changes the schedule", card: "schedule_resume" },
  { words: ["schedule", "run"], capability: "change-with-card", why: "starts an agent turn", card: "schedule_run" },
  { words: ["schedule", "remove"], capability: "change-with-card", why: "changes the schedule", card: "schedule_remove" },
];

/** The allowed command lines, one usage line each: what a refusal and the tool's description list. */
export const KERYX_QUERY_USAGE: readonly string[] = SPECS.map((spec) => usageOf(spec));

function usageOf(spec: VerbSpec): string {
  const operands = spec.operands.map((operand, index) => {
    const name = operand.kind === "enum" ? operand.values.join("|") : `<${operand.kind}>`;
    return index < spec.min ? name : `[${name}]`;
  });
  const options = Object.entries(spec.options).map(([name, option]) => {
    const shown = option.valued ? `${name} <value>` : name;
    return spec.required?.includes(name) ? shown : `[${shown}]`;
  });
  return [...spec.words, ...operands, ...options].join(" ");
}

const MAX_ARGS = 24;
const MAX_ARG_LENGTH = 500;

/** Characters a shell would read as syntax. No shell runs the argv, but such an argument is never a read's operand. */
const SHELL_SYNTAX = /[;&|`$<>\\]/;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

function argumentProblem(arg: string): string | undefined {
  if (arg.length === 0) return "an empty argument";
  if (arg.length > MAX_ARG_LENGTH) return `an argument longer than ${MAX_ARG_LENGTH} characters`;
  if (CONTROL.test(arg)) return "a control character or line break";
  if (SHELL_SYNTAX.test(arg)) return `shell syntax (${arg.match(SHELL_SYNTAX)?.[0]})`;
  return undefined;
}

/** A path operand that leaves the project: absolute, a home directory, a drive letter, or a `..` step. */
function leavesProject(value: string): boolean {
  if (value.startsWith("/") || value.startsWith("~") || /^[A-Za-z]:/.test(value)) return true;
  return value.split(/[\\/]/).includes("..");
}

function operandProblem(value: string, kind: OperandKind): string | undefined {
  switch (kind.kind) {
    case "text":
      return undefined;
    case "id":
      return NAME.test(value) ? undefined : `"${value}" is not an id or name`;
    case "enum":
      return kind.values.includes(value) ? undefined : `"${value}" is not one of ${kind.values.join(", ")}`;
    case "path":
      return leavesProject(value) ? `"${value}" leaves the project (absolute, home or ..): only paths inside the project are read` : undefined;
  }
}

/** The spec whose words start `argv`, longest first. */
function specFor(argv: readonly string[]): VerbSpec | undefined {
  let best: VerbSpec | undefined;
  for (const spec of SPECS) {
    if (spec.words.every((word, index) => argv[index] === word) && (best === undefined || spec.words.length > best.words.length)) best = spec;
  }
  return best;
}

/**
 * Whether `argv` (the words after `keryx`) is a read the assistant may run unasked; the argv to run when it is.
 * Unknown verbs, unknown options, operands that are not of their kind, path operands outside the project and
 * arguments with control characters or shell syntax are refused with the reason.
 */
export function checkKeryxQuery(argv: unknown): KeryxQueryVerdict {
  if (!Array.isArray(argv) || argv.length === 0) return { ok: false, reason: "`argv` must be a non-empty array of strings: the words after keryx" };
  if (argv.length > MAX_ARGS) return { ok: false, reason: `\`argv\` has more than ${MAX_ARGS} words` };
  const words: string[] = [];
  for (const arg of argv) {
    if (typeof arg !== "string") return { ok: false, reason: "every word of `argv` must be a string" };
    const problem = argumentProblem(arg);
    if (problem !== undefined) return { ok: false, reason: `\`argv\` holds ${problem}` };
    words.push(arg);
  }
  if (words[0] === "keryx") return { ok: false, reason: "leave `keryx` itself out of `argv`: give the words after it" };
  const spec = specFor(words);
  if (spec === undefined) {
    return { ok: false, reason: `keryx ${words.slice(0, 2).join(" ")} is not a read keryx_query runs; it runs only: ${KERYX_QUERY_USAGE.join("; ")}` };
  }
  const operands: string[] = [];
  const paths: string[] = [];
  const options: string[] = [];
  const seen = new Set<string>();
  const rest = words.slice(spec.words.length);
  for (let index = 0; index < rest.length; index++) {
    const word = rest[index] as string;
    if (word === "--") return { ok: false, reason: "`--` is not accepted: an operand that starts with - is never a read's operand" };
    if (!word.startsWith("-")) {
      const kind = spec.operands[operands.length];
      if (kind === undefined) return { ok: false, reason: `keryx ${spec.words.join(" ")} takes at most ${spec.operands.length} operand(s); "${word}" is one too many` };
      const problem = operandProblem(word, kind);
      if (problem !== undefined) return { ok: false, reason: `keryx ${spec.words.join(" ")}: ${problem}` };
      operands.push(word);
      if (kind.kind === "path") paths.push(word);
      continue;
    }
    const equals = word.indexOf("=");
    const name = equals > 0 ? word.slice(0, equals) : word;
    const option = Object.hasOwn(spec.options, name) ? spec.options[name] : undefined;
    if (option === undefined) return { ok: false, reason: `keryx ${spec.words.join(" ")} does not take ${name} here (only: ${Object.keys(spec.options).join(", ") || "no options"})` };
    if (seen.has(name)) return { ok: false, reason: `${name} is given twice` };
    seen.add(name);
    if (!option.valued) {
      if (equals > 0) return { ok: false, reason: `${name} takes no value` };
      options.push(name);
      continue;
    }
    let value: string | undefined;
    if (equals > 0) value = word.slice(equals + 1);
    else {
      value = rest[index + 1];
      index++;
    }
    if (value === undefined || value.length === 0 || value.startsWith("-")) return { ok: false, reason: `${name} needs a value` };
    if (option.pattern !== undefined && !option.pattern.test(value)) return { ok: false, reason: `${name} does not take "${value}"` };
    options.push(name, value);
  }
  if (operands.length < spec.min) return { ok: false, reason: `keryx ${spec.words.join(" ")} needs ${spec.min} operand(s): ${KERYX_QUERY_USAGE[SPECS.indexOf(spec)]}` };
  const missing = (spec.required ?? []).filter((name) => !seen.has(name));
  if (missing.length > 0) return { ok: false, reason: `keryx ${spec.words.join(" ")} needs ${missing.join(", ")}` };
  return { ok: true, argv: [...spec.words, ...operands, ...options], paths };
}

// `keryx review session-context`: is the context of the Claude Code session that
// runs this small enough to start a review round, or the next step of a flow, in?
// Read-only. Nothing from the transcript is printed but a token count.

import { optionValue } from "../lib/args";
import { resolveProjectRoot } from "../lib/contained-path";
import { printError, printLines, printText } from "../lib/terminal-print";
import { readSessionContext, type UnknownContextReason } from "../metrics/skill-runs/claude-session-context";
import { claudeConfigDir } from "../metrics/skill-runs/claude-transcript";

/**
 * The largest context a round starts in without a question. When the check runs, a
 * new session holds between about 87k tokens (its first turn) and 175k (with both
 * skill files read), measured in one trial. The rest is room for a short exchange:
 * a restart costs a new start of its own, so it has to save more than that.
 */
export const DEFAULT_CONTEXT_LIMIT_TOKENS = 250_000;
/**
 * The same for a flow (`--flow`), which is checked before every task and review round, not once.
 * Simulated over 19 past sessions: 400,000 keeps about nine tenths of what 250,000 would save
 * and asks about half as often.
 */
export const FLOW_CONTEXT_LIMIT_TOKENS = 400_000;
/** Bump on a removed or renamed field. */
export const SESSION_CONTEXT_SCHEMA_VERSION = 1;

const FLAGS = ["--limit", "--target", "--flow", "--json"] as const;
const VALUE_FLAGS = ["--limit", "--target", "--flow"] as const;
const MAX_TARGET_LENGTH = 300;
// The target and the flow are copied into a prompt: no white space, control character, quote or shell operator may pass.
const PULL_REQUEST_URL = /^https:\/\/[A-Za-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~-]+)+\/?$/;
const REF = /^[A-Za-z0-9_][A-Za-z0-9._/@+#~^-]*$/;
const FLOW = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export const SESSION_CONTEXT_USAGE = `keryx review session-context

The context of the Claude Code session that runs this (CLAUDE_CODE_SESSION_ID), before a review round or the next step of a flow starts in it.
Writes nothing and prints nothing from the transcript but the token count.

Usage:
  keryx review session-context [--limit <tokens>] [--target <pull request URL or ref> | --flow <id>] [--json]

  --limit <tokens>   The largest context still called small (default ${DEFAULT_CONTEXT_LIMIT_TOKENS}, with --flow ${FLOW_CONTEXT_LIMIT_TOKENS}).
  --target <target>  What the round reviews; a large context then also prints a prompt for a new session
                     (without --target or --flow it only says how to get one).
  --flow <id>        The flow to go on with, instead of a target; the prompt then resumes that flow.
  --json             { schemaVersion, verdict, tokens, limit, reason, handoff }; null where it does not apply.

Verdicts: small (at or under the limit), large (over it), unknown (it cannot be measured; reason says why:
no-session-id, invalid-session-id, no-transcript, no-usage, unreadable).
Exit codes: 0 any verdict, unknown included (it never blocks a round or a flow); 1 the arguments are refused.`;

export type SessionContextVerdict = "small" | "large" | "unknown";

/** The `--json` shape, in its key order. */
export interface SessionContextReport {
  readonly schemaVersion: typeof SESSION_CONTEXT_SCHEMA_VERSION;
  readonly verdict: SessionContextVerdict;
  readonly tokens: number | null;
  readonly limit: number;
  readonly reason: UnknownContextReason | null;
  readonly handoff: string | null;
}

export interface SessionContextDeps {
  readonly cwd?: string;
  readonly configDir?: string;
  /** For tests: the home folder behind the default configuration folder. */
  readonly home?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

interface Arguments {
  readonly limit: number;
  readonly target: string | undefined;
  readonly flow: string | undefined;
  readonly json: boolean;
}

function refuse(what: string): never {
  throw new Error(`\`keryx review session-context\`: ${what}`);
}

/**
 * A refusal never repeats an argument: it may hold lines of someone else's text. That is why unknown flags are
 * refused here and not by `rejectUnknownFlags`, which prints them.
 */
function parseArguments(args: string[]): Arguments {
  const seen = new Set<string>();
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] as string;
    if (!arg.startsWith("--")) refuse("takes no positional argument. See: keryx review session-context --help");
    const name = arg.split("=", 1)[0] as string;
    if (!(FLAGS as readonly string[]).includes(name)) refuse(`unknown option. Accepted: ${FLAGS.join(", ")}.`);
    if (name === "--json" && arg !== name) refuse("--json takes no value.");
    if (seen.has(name)) refuse(`${name} is given twice.`);
    seen.add(name);
    if (arg === name && (VALUE_FLAGS as readonly string[]).includes(name)) {
      const next = args[at + 1];
      if (next === undefined || next.startsWith("--")) refuse(`${name} requires a value.`);
      at += 1;
    }
  }
  const limit = optionValue(args, "--limit");
  if (limit !== undefined && (!/^[1-9]\d*$/.test(limit) || !Number.isSafeInteger(Number(limit)))) {
    refuse("--limit takes a positive whole number of tokens.");
  }
  const target = optionValue(args, "--target");
  if (target !== undefined && (target.length > MAX_TARGET_LENGTH || !(PULL_REQUEST_URL.test(target) || REF.test(target)))) {
    refuse("--target takes a pull request URL or a git ref, without spaces or shell characters.");
  }
  const flow = optionValue(args, "--flow");
  if (flow !== undefined && target !== undefined) refuse("takes --target or --flow, not both.");
  if (flow !== undefined && (flow.length > MAX_TARGET_LENGTH || !FLOW.test(flow))) {
    refuse("--flow takes a flow id: letters, digits, dots, dashes and underscores.");
  }
  const fallback = flow === undefined ? DEFAULT_CONTEXT_LIMIT_TOKENS : FLOW_CONTEXT_LIMIT_TOKENS;
  return {
    limit: limit === undefined ? fallback : Number(limit),
    target,
    flow,
    json: args.includes("--json"),
  };
}

/** Made of the target or the flow and the checkout path alone; the path is quoted, so it stays one line. */
function handoffPrompt(options: { readonly target?: string | undefined; readonly flow?: string | undefined }, checkout: string): string | null {
  const { target, flow } = options;
  if (flow !== undefined) {
    return (
      `Resume flow ${flow} with the flow-orchestrator skill in the checkout ${JSON.stringify(checkout)}. ` +
      "Start from the flow package on disk: the end of its journal.md names the next step."
    );
  }
  if (target === undefined) return null;
  return (
    `Run a code review of ${target} with the review-orchestrator skill in the checkout ${JSON.stringify(checkout)}. ` +
    "Start from the review packages on disk: keryx review plan finds the earlier round itself."
  );
}

export async function sessionContextReport(
  options: { readonly limit: number; readonly target?: string | undefined; readonly flow?: string | undefined },
  deps: SessionContextDeps = {},
): Promise<SessionContextReport> {
  const env = deps.env ?? process.env;
  const reading = await readSessionContext({
    configDir: deps.configDir ?? claudeConfigDir(env, deps.home),
    sessionId: env.CLAUDE_CODE_SESSION_ID,
  });
  const { limit } = options;
  const schemaVersion = SESSION_CONTEXT_SCHEMA_VERSION;
  if (!reading.ok) return { schemaVersion, verdict: "unknown", tokens: null, limit, reason: reading.reason, handoff: null };
  const verdict = reading.tokens > limit ? "large" : "small";
  const handoff = verdict === "large" ? handoffPrompt(options, resolveProjectRoot(deps.cwd ?? process.cwd())) : null;
  return { schemaVersion, verdict, tokens: reading.tokens, limit, reason: null, handoff };
}

function textLines(report: SessionContextReport): string[] {
  const lines = [
    `verdict: ${report.verdict}${report.reason === null ? "" : ` (${report.reason})`}`,
    `context: ${report.tokens === null ? "not measured" : `${report.tokens} tokens`} (limit ${report.limit})`,
  ];
  if (report.handoff !== null) lines.push("prompt for a new session:", report.handoff);
  else if (report.verdict === "large") lines.push("for a prompt that starts the work in a new session, say what it is: --target <pull request URL or ref>, or --flow <id>");
  return lines;
}

export async function runReviewSessionContext(args: string[], deps: SessionContextDeps = {}): Promise<void> {
  if (args.includes("--help") || args.includes("-h")) {
    printText(SESSION_CONTEXT_USAGE);
    return;
  }
  let options: Arguments;
  try {
    options = parseArguments(args);
  } catch (error) {
    printError(error);
    process.exitCode = 1;
    return;
  }
  const report = await sessionContextReport(options, deps);
  if (options.json) console.log(JSON.stringify(report, null, 2));
  else printLines(textLines(report));
}

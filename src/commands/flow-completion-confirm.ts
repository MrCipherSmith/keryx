import { HIDDEN_IN_CARD, hiddenInCard } from "../lib/card-safe";
import { shellQuote } from "../lib/shell-quote";
import { isAutonomousEnv, readRunProfile } from "../review/run-profile";
import { completionExceptionQuestion, formatCompletionException, type CompletionExceptionSelection, type CompletionExceptionContext } from "../flow/service";
import type { OperatorConfirmation } from "../flow/types";
import { completionHostAnswer, flowHostAnswer, type FlowHostVerb } from "./review-operator";

export class CompletionConfirmationError extends Error {}

export function acceptedGateArgs(args: readonly string[]): string[] {
  const result: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg !== "--accept-gate" && !arg.startsWith("--accept-gate=")) continue;
    const value = arg === "--accept-gate" ? args[++i] : arg.slice(14);
    if (!value || value.startsWith("--") || value.split(",").some((s) => !s.trim())) {
      throw new CompletionConfirmationError("--accept-gate needs a gate or review:condition");
    }
    result.push(...value.split(",").map((s) => s.trim()));
  }
  return result;
}

async function ttyAnswer(prompt: string): Promise<string> {
  const { openSync, closeSync, readSync, writeSync } = await import("node:fs");
  const fd = openSync("/dev/tty", "r+");
  try {
    writeSync(fd, prompt);
    const buffer = Buffer.alloc(256);
    let line = "";
    while (!line.includes("\n") && line.length <= 4096) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (!n) break;
      line += buffer.subarray(0, n).toString("utf8");
    }
    return line.split(/\r?\n/)[0] ?? "";
  } finally { closeSync(fd); }
}

/** What a confirmation reads from the process it runs in. Every field defaults to the real one; tests replace them. */
export type OperatorAnswerSeams = {
  env?: Readonly<Record<string, string | undefined>>;
  isTerminal?: boolean;
  readAnswer?: (question: string) => Promise<string>;
};

const PLAIN_YES = /^(yes|y|да)$/iu;
const HOST_FLAGS = ["--answered-by", "--answer-text", "--question-text"] as const;

/** Whether `args` carries `flag`, as `--flag value` or `--flag=value`. */
function hasFlag(args: readonly string[], flag: string): boolean {
  return args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
}

/** True in an unattended or autonomous run: no operator is there, and a host answer is refused as well. */
function isUnattendedRun(cwd: string, env: Readonly<Record<string, string | undefined>>): boolean {
  return env["KERYX_UNATTENDED"] === "1" || isAutonomousEnv(env) || readRunProfile(cwd)?.mode === "unattended";
}

/** True when nobody can be asked at this terminal: a nested agent shell, an unattended or autonomous run, no TTY. */
function noOperatorTerminal(cwd: string, seams: OperatorAnswerSeams): boolean {
  const env = seams.env ?? process.env;
  return env["KERYX_TOOL_CALL"] === "1" || isUnattendedRun(cwd, env) ||
    !(seams.isTerminal ?? (process.stdin.isTTY === true && process.stdout.isTTY === true));
}

/**
 * The terminal half of every operator confirmation: refuse where no operator can answer, refuse text the terminal
 * would show differently from how it is stored, ask `prompt`, and return the operator's words for a plain yes.
 */
async function terminalOperatorAnswer(
  prompt: string,
  shown: readonly string[],
  cwd: string,
  seams: OperatorAnswerSeams,
  refusals: { noOperator: string; hidden: string },
  Refusal: new (message: string) => Error,
): Promise<{ operatorWords: string; confirmedVia: "terminal" } | undefined> {
  if (noOperatorTerminal(cwd, seams)) throw new Refusal(refusals.noOperator);
  if (shown.some(hiddenInCard)) throw new Refusal(refusals.hidden);
  const answer = await (seams.readAnswer ?? ttyAnswer)(`${prompt}\nType yes/да to accept: `);
  if (!PLAIN_YES.test(answer.trim())) return undefined;
  return { operatorWords: answer, confirmedVia: "terminal" as const };
}

export async function confirmCompletionExceptions(
  args: string[], selected: readonly CompletionExceptionSelection[], id: string, cwd: string,
  seams: OperatorAnswerSeams = {},
  context?: CompletionExceptionContext,
) {
  const env = seams.env ?? process.env;
  if (hasFlag(args, "--answered-by")) {
    return completionHostAnswer(args, selected, id, cwd, env, context);
  }
  return terminalOperatorAnswer(completionExceptionQuestion(id, selected, context), selected.map(formatCompletionException), cwd, seams, {
    noOperator: "Exception completion needs the operator's terminal, host question or flow_complete_exceptions card.",
    hidden: "Exception text contains hidden characters; nothing recorded.",
  }, CompletionConfirmationError);
}

/** Refused before the operator is asked: nobody can answer here, or the question holds what a terminal would hide. */
export class OperatorActionRefusal extends Error {}

/** What an agent needs to ask the operator itself: the details, the exact question, and the flags that carry the answer back. */
function askGuide(question: string, details: readonly string[]): string {
  return [
    ...details,
    "",
    "Outside keryx shell, ask the operator exactly this, word for word:",
    question,
    "",
    // Also printed for an outdated question, where the command already carries the three flags and the first of each wins.
    "Then run the command again with these in place of any earlier --answered-by, --answer-text and --question-text:",
    `  --answered-by <host>:<ref> --answer-text "<the operator's words>" --question-text ${shellQuote(question)}`,
  ].join("\n").trimStart();
}

/** The host verb each operator-confirmed flow action records its host question under. */
const HOST_VERB_OF: Readonly<Record<string, FlowHostVerb>> = { "flow close": "flow-close", "flow reopen": "flow-reopen" };

/**
 * Flow 565: the operator's yes to one `keryx flow` action (`flow close`, `flow reopen`), through the terminal or a
 * host question. Exception completion does not call it; the two share `terminalOperatorAnswer` and `flowHostAnswer`.
 * `question` is the exact text the operator answers; a host answer must carry it verbatim. `details` is what the operator reads beside it, one line each: above
 * the question at the terminal, and with the question in every refusal an agent can act on (an unattended run gets
 * neither: its host answer would be refused too). Returns `undefined` for any terminal answer but a plain yes, and
 * throws, asking nobody, wherever no operator can be asked (`KERYX_TOOL_CALL`, `KERYX_UNATTENDED`, an autonomous
 * or unattended run, no TTY) or the question holds hidden characters. `label` is the verb as typed; its card is the
 * same name with an underscore.
 */
export async function confirmOperatorAction(
  options: { question: string; details?: readonly string[]; args: readonly string[]; cwd: string; label: string },
  seams: OperatorAnswerSeams = {},
): Promise<OperatorConfirmation | undefined> {
  const { question, details = [], args, cwd, label } = options;
  const shown = [question, ...details];
  const hidden = `${label}: the question ${HIDDEN_IN_CARD}; nothing was written.`;
  const isHidden = shown.some(hiddenInCard);
  // Text that would be refused is not offered as something to ask.
  const guide = isHidden ? undefined : askGuide(question, details);
  const env = seams.env ?? process.env;
  // Any one host flag selects the host channel: a half-given host answer is refused, never asked at the terminal instead.
  if (HOST_FLAGS.some((flag) => hasFlag(args, flag))) {
    const answer = flowHostAnswer(args, question, HOST_VERB_OF[label] ?? "flow-close",
      { verb: label, action: label, question: `${label} question`, stale: guide === undefined ? hidden : `--question-text is not the current ${label} question verbatim; nothing was written.\n${guide}` }, cwd, env);
    if (isHidden) throw new OperatorActionRefusal(hidden);
    return answer;
  }
  return terminalOperatorAnswer(details.length === 0 ? question : `${details.join("\n")}\n\n${question}`, shown, cwd, seams, {
    noOperator: isUnattendedRun(cwd, env)
      ? `${label} is refused in an unattended run: nobody can answer here, and an answer passed on the command line is refused too. An operator must run it at a terminal; nothing was written.`
      : `${label} needs the operator's terminal, a host question or the ${label.replace(/\s+/g, "_")} card; nothing was written.${guide === undefined ? "" : `\n${guide}`}`,
    hidden,
  }, OperatorActionRefusal);
}

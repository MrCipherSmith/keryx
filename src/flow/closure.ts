// Flow 565: the pure parts of `flow close` and `flow reopen` — argument
// validation, the operator question, and the two outside readings a closure
// records (the PR state and the working tree's HEAD). The service owns the
// lock, the order of refusals and the write.
import { createHash } from "node:crypto";
import { HIDDEN_IN_CARD, hiddenInCard } from "../lib/card-safe";
import { isHostQuestion, type HostQuestion } from "../review/types";
import { describeIdentity } from "./identity";
import { isTerminalFlowStatus, taskResumeState } from "./machine";
import type { FlowClosure, FlowClosureKind, FlowCompletionCheck, FlowState, FlowStatus, FlowTask, GateOutcome, Identity, OperatorConfirmation, TrackerAdapter } from "./types";

export const FLOW_CLOSURE_KINDS: readonly FlowClosureKind[] = ["landed", "abandoned", "superseded"];

export type CloseArguments = {
  kind: FlowClosureKind;
  reason: string;
  pr?: string | undefined;
  supersededBy?: string | undefined;
  signedBy?: string | undefined;
};

function isClosureKind(value: string): value is FlowClosureKind {
  return (FLOW_CLOSURE_KINDS as readonly string[]).includes(value);
}

/** One line, non-empty, nothing a card or a terminal would hide or rewrite. Returns the trimmed value. */
function singleLine(verb: string, flag: string, value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`${verb}: ${flag} must not be empty.`);
  }
  if (/[\r\n]/.test(value)) {
    throw new Error(`${verb}: ${flag} must fit on one line (no line breaks) — it is written as a single \`journal.md\` bullet.`);
  }
  if (hiddenInCard(trimmed)) {
    throw new Error(`${verb}: ${flag} ${HIDDEN_IN_CARD}.`);
  }
  return trimmed;
}

/**
 * Refusal 1 of `flow close`: the arguments alone. Runs before the flow is read,
 * so a malformed request never reaches the operator's question.
 */
export function parseCloseArguments(input: {
  kind?: string | undefined;
  reason?: string | undefined;
  pr?: string | undefined;
  supersededBy?: string | undefined;
  signedBy?: string | undefined;
}): CloseArguments {
  const verb = "flow close";
  if (input.kind === undefined || !input.kind.trim()) {
    throw new Error(`${verb} requires --kind <${FLOW_CLOSURE_KINDS.join("|")}>.`);
  }
  const kind = input.kind.trim();
  if (!isClosureKind(kind)) {
    throw new Error(`${verb}: unknown --kind "${kind}"; expected one of ${FLOW_CLOSURE_KINDS.join(", ")}.`);
  }
  if (input.reason === undefined) {
    throw new Error(`${verb} requires --reason "<why>".`);
  }
  const reason = singleLine(verb, "--reason", input.reason);
  if (kind === "superseded" && input.supersededBy === undefined) {
    throw new Error(`${verb}: --kind superseded requires --superseded-by <flow-id|url>.`);
  }
  if (kind !== "superseded" && input.supersededBy !== undefined) {
    throw new Error(`${verb}: --superseded-by is only valid with --kind superseded.`);
  }
  const supersededBy = input.supersededBy === undefined ? undefined : singleLine(verb, "--superseded-by", input.supersededBy);
  const pr = input.pr === undefined ? undefined : singleLine(verb, "--pr", input.pr);
  // The tracker hands it to `gh`, which would read it as an option.
  if (pr?.startsWith("-")) {
    throw new Error(`${verb}: --pr must be a pull request URL, not "${pr}".`);
  }
  const signedBy = parseSignedBy(verb, input.signedBy);
  return {
    kind,
    reason,
    ...(pr !== undefined ? { pr } : {}),
    ...(supersededBy !== undefined ? { supersededBy } : {}),
    ...(signedBy !== undefined ? { signedBy } : {}),
  };
}

/** The signer a caller stated, checked like the reason: the operator reads the name in the question before it is recorded. */
export function parseSignedBy(verb: string, signedBy: string | undefined): string | undefined {
  return signedBy === undefined ? undefined : singleLine(verb, "--signed-by", signedBy);
}

/** Refusal 1 of `flow reopen`. Returns the trimmed reason. */
export function parseReopenReason(reason: string | undefined): string {
  if (reason === undefined) {
    throw new Error('flow reopen requires --reason "<why>".');
  }
  return singleLine("flow reopen", "--reason", reason);
}

/**
 * Refusals 2 and 3 of `flow close`, shared by the service and the `flow_close`
 * card; undefined when the flow may be closed. Without `check` only the status
 * is decided, so a caller can refuse a finished flow before it runs the gates.
 */
export function closeRefusal(
  flow: Pick<FlowState, "id" | "status">,
  check?: Pick<FlowCompletionCheck, "transition" | "gates" | "confirmationRequired">,
): string | undefined {
  if (isTerminalFlowStatus(flow.status)) {
    return `flow close: flow ${flow.id} is already "${flow.status}"; there is nothing to close.`;
  }
  // A flow that can complete normally is completed, not closed. A `blocked`
  // flow never trips this: its transition is not allowed.
  if (!check?.transition.allowed) return undefined;
  const failing = check.gates.filter((gate) => gate.status === "fail");
  if (failing.length === 0) return `flow ${flow.id} passes its gates; run keryx flow complete ${flow.id}`;
  // No token is ever given to a close, so this gate always fails here: every other gate decides.
  if (check.confirmationRequired && failing.every((gate) => gate.name === "confirmation")) {
    return (
      `flow ${flow.id} passes every gate but its confirmation; ` +
      `run keryx flow confirm ${flow.id}, then keryx flow complete ${flow.id} --confirm-token <token>`
    );
  }
  return undefined;
}

/** The refusal of `flow reopen` and the `flow_reopen` card, or undefined when the flow is closed and can reopen. */
export function reopenRefusal(flow: Pick<FlowState, "id" | "status" | "closure">): string | undefined {
  if (flow.status !== "closed") {
    return `flow reopen: flow ${flow.id} is "${flow.status}", not "closed"; only a closed flow reopens.`;
  }
  // `flow close` always writes both, so only a flow.json edited by hand gets here.
  return flow.closure
    ? undefined
    : `flow reopen: flow ${flow.id} is closed but has no closure record, so the status to return to is unknown; nothing was written.`;
}

/**
 * Why `command` (a task verb, `flow ac confirm`, `flow ac update`, `flow ac reseal`, `flow base set`) does not change a
 * closed flow, or undefined. A `done` flow still accepts them.
 */
export function closedFlowRefusal(command: string, flow: Pick<FlowState, "id" | "status">): string | undefined {
  return flow.status === "closed"
    ? `${command}: flow ${flow.id} is closed; nothing was written. Reopen it first: keryx flow reopen ${flow.id} --reason "<why>"`
    : undefined;
}

/**
 * The host question a `host-question` yes must carry, narrowed for storage.
 * Refuses a host-question yes without a complete record: the record is what
 * makes that channel auditable. Refuses one that already closed or reopened
 * this flow: after a close and a reopen the question reads the same again, so
 * only the reference tells an old yes from a new one. Other channels carry none.
 */
export function confirmedHostQuestion(
  verb: string,
  flow: Pick<FlowState, "id" | "closure" | "closureHistory">,
  answer: OperatorConfirmation,
): HostQuestion | undefined {
  if (answer.confirmedVia !== "host-question") return undefined;
  if (!isHostQuestion(answer.hostQuestion)) {
    throw new Error(`${verb}: a host-question confirmation must carry the complete host question record; nothing was written.`);
  }
  const { source, ref } = answer.hostQuestion;
  const used = [...(flow.closureHistory ?? []), ...(flow.closure ? [flow.closure] : [])]
    .flatMap((closure) => [closure.hostQuestion, closure.reopenHostQuestion])
    .some((question) => question?.source === source && question.ref === ref);
  if (used) {
    throw new Error(
      `${verb}: host question ${source}:${ref} was already used to close or reopen flow ${flow.id}; nothing was written. ` +
        "Ask the operator a fresh question.",
    );
  }
  return answer.hostQuestion;
}

/** `name: detail; …` over the failing gates, or `none`. */
export function failingGatesText(gates: readonly GateOutcome[]): string {
  const failing = gates.filter((gate) => gate.status === "fail").map((gate) => `${gate.name}: ${gate.detail}`);
  return failing.length > 0 ? failing.join("; ") : "none";
}

/**
 * The part of a gate's detail that says how to fix it, where the gate words it apart from what is wrong. A flow being
 * closed is not being fixed, so the operator is not shown it. A detail worded otherwise is shown whole.
 */
const FIX_TEXT: Partial<Record<GateOutcome["name"], RegExp>> = {
  owner: /; run `keryx flow owner set .*$/,
  "folder-committed": /(?:\. Commit it \(git add |\. Either set flow\.package_storage ).*$/,
  confirmation: /; mint one with .*$/,
  tasks: / \((?:nothing closes these on a timer|use: keryx flow task done|a blocked task did not get done)[^)]*\)/g,
};

/**
 * What the operator reads beside the close question: each failing gate on its own line, whether completion could start,
 * the PR with its state, and every attempt still open. The question names the gates only; its digest covers the full
 * text of the gates and the transition, not the PR's state or the attempts.
 */
export function closeDetails(
  check: { gates: readonly GateOutcome[]; transition: { detail: string } },
  beside: { pr?: FlowClosure["pr"]; tasks?: readonly FlowTask[] | undefined } = {},
): string[] {
  const failing = check.gates.filter((gate) => gate.status === "fail");
  return [
    ...(failing.length === 0 ? [NO_FAILING_GATE] : ["Failing gates:"]),
    ...failing.map((gate) => {
      const fix = FIX_TEXT[gate.name];
      return `- ${gate.name}: ${fix === undefined ? gate.detail : gate.detail.replace(fix, "")}`;
    }),
    `Transition: ${check.transition.detail}`,
    ...(beside.pr === undefined ? [] : [`PR: ${beside.pr.url} (${beside.pr.state})`]),
    ...openAttemptLines(beside.tasks ?? []),
  ];
}

/**
 * The attempts nobody ended. A close leaves tasks unchanged, so whoever holds one (an unattended run, say) can no
 * longer end it. The attempt's own detail is left out: it is free text, and hidden characters in it would block the close.
 */
function openAttemptLines(tasks: readonly FlowTask[]): string[] {
  const open = tasks.flatMap((task) => {
    const resume = taskResumeState(task);
    if (resume.kind !== "unresolved") return [];
    const started = resume.reason === "attempt-not-closed" && resume.openedAt ? `started ${resume.openedAt}, ` : "";
    return [`- ${task.id}: ${started}no end recorded`];
  });
  return open.length === 0 ? [] : ["Open attempts (closing leaves them open):", ...open];
}

const NO_FAILING_GATE = "No gate is failing.";
const DIGEST_LENGTH = 12;

/**
 * What a yes to `flow close` is bound to, as the question and the card both show it. `gates` is a digest over the
 * failing gates' names and details and the transition: the question does not spell those out, so the digest is what
 * makes an answer given before one of them changed stop matching.
 */
export function closeContext(input: {
  gates: readonly GateOutcome[];
  transition: { detail: string };
  head: string | null;
  pr: string | null;
}): string {
  const bound = [input.gates.filter((gate) => gate.status === "fail").map((gate) => [gate.name, gate.detail]), input.transition.detail];
  const gates = createHash("sha256").update(JSON.stringify(bound)).digest("hex").slice(0, DIGEST_LENGTH);
  return `Context: ${JSON.stringify({ head: input.head, pr: input.pr, gates })}`;
}

/**
 * The one question the operator answers on every channel (terminal, host
 * question, card), short enough to read. The host channel compares it verbatim,
 * so it is built from the same reading the closure records. {@link closeDetails}
 * stands beside it.
 */
export function closeQuestion(input: {
  id: string;
  kind: FlowClosureKind;
  reason: string;
  gates: readonly GateOutcome[];
  transition: { detail: string };
  head: string | null;
  pr: string | null;
  supersededBy?: string | undefined;
  signedBy?: string | undefined;
  earlier?: number | undefined;
}): string {
  const failing = input.gates.filter((gate) => gate.status === "fail").map((gate) => gate.name);
  return (
    `Close flow ${input.id} as ${input.kind} without completing it? ` +
    `${failing.length === 0 ? NO_FAILING_GATE : `Failing gates: ${failing.join(", ")}.`} ` +
    `Reason: ${input.reason}. ` +
    (input.supersededBy === undefined ? "" : `Superseded by: ${input.supersededBy}. `) +
    signerText(input.signedBy) +
    earlierText(input.earlier) +
    closeContext(input)
  );
}

/** The stated signer as both questions show it, so a yes covers the name that is recorded. */
function signerText(signedBy: string | undefined): string {
  return signedBy === undefined ? "" : `Signed by: ${signedBy}. `;
}

/**
 * A flow that was closed and reopened before says so, so a yes given to the earlier question does not read as the
 * current one: the operator's reopen undid that answer, and closing again is asked again.
 */
function earlierText(earlier: number | undefined): string {
  return earlier ? `This flow was closed and reopened ${earlier} time(s) before. ` : "";
}

/** The `flow reopen` question: what comes back, what is undone, and why. */
export function reopenQuestion(input: {
  id: string;
  closure: FlowClosure;
  reason: string;
  head: string | null;
  signedBy?: string | undefined;
  earlier?: number | undefined;
}): string {
  return (
    `Reopen flow ${input.id} as ${reopenStatus(input.closure)}? ` +
    `Closed as ${input.closure.kind}: ${input.closure.reason}. ` +
    `Reason: ${input.reason}. ` +
    signerText(input.signedBy) +
    earlierText(input.earlier) +
    `Context: ${JSON.stringify({ head: input.head })}`
  );
}

/**
 * What the history keeps of a reopen's confirmation: who reopened, the operator's words and, for a host question,
 * which one was answered. The host question is also stored on the closure it undid (`reopenHostQuestion`).
 */
export function reopenDetail(input: {
  restored: FlowStatus;
  reason: string;
  by: Identity;
  answer: OperatorConfirmation;
  hostQuestion: HostQuestion | undefined;
}): string {
  const { restored, reason, by, answer, hostQuestion } = input;
  const host = hostQuestion ? `; host question ${hostQuestion.source}:${hostQuestion.ref}: ${hostQuestion.questionText}` : "";
  return `as ${restored} via ${answer.confirmedVia}: ${reason} (by: ${describeIdentity(by).replace(/\s+/g, " ")}; operator: ${answer.operatorWords.trim()}${host})`;
}

/** The status `flow reopen` restores: the one the flow was closed from. */
export function reopenStatus(closure: FlowClosure): FlowStatus {
  return closure.fromStatus;
}

/**
 * The PR's state for the closure record. Never a refusal: a tracker that is
 * absent, cannot answer, or does not say leaves the PR `unverified`.
 */
export async function readClosurePr(
  tracker: TrackerAdapter | null,
  url: string,
): Promise<NonNullable<FlowClosure["pr"]>> {
  const unverified = { url, state: "unverified" as const };
  try {
    if (!tracker || !(await tracker.detect())) return unverified;
    const status = await tracker.prStatus(url);
    if (!status.exists) return unverified;
    switch (status.state?.toUpperCase()) {
      case "MERGED":
        return { url, state: "merged" };
      case "OPEN":
        return { url, state: "open" };
      case "CLOSED":
        return { url, state: "closed" };
      default:
        return unverified;
    }
  } catch {
    // Spec: an unreachable tracker records `unverified` and is not a refusal.
    return unverified;
  }
}

const HEAD_TIMEOUT_MS = 3000;

/** The working tree's HEAD commit, or null when there is none to read (not a git checkout, no commits, no git). */
export async function workingTreeHead(cwd: string): Promise<string | null> {
  try {
    const proc = Bun.spawn(["git", "rev-parse", "--verify", "HEAD^{commit}"], {
      cwd,
      stdout: "pipe",
      stderr: "ignore",
      timeout: HEAD_TIMEOUT_MS,
    });
    const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
    const sha = out.trim();
    return code === 0 && /^[0-9a-f]{7,64}$/i.test(sha) ? sha : null;
  } catch {
    // No git on PATH, or the directory vanished: the closure records an unknown head.
    return null;
  }
}

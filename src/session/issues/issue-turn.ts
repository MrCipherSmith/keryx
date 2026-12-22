import path from "node:path";
import { randomUUID } from "node:crypto";
import { createOwnerOnlyFileExclusive, writeOwnerOnlyFileAtomic } from "../../lib/config-dir";
import { ASK_USER_CANCEL, type AskUserAnswer, type AskUserRequest } from "../../lib/ask-user-contract";
import { shellQuote } from "../../lib/shell-quote";
import { sessionLeaseState } from "../lease";
import { issueDigest } from "../../integrations/issue-context/service";
import { artifactsPrepared } from "../../integrations/issues/service";
import { issueSourceUrl, readFlow } from "../../flow/service";
import { issueBindingOfDir, issueContextForSession, privateJson, type BoundIssue } from "./issue-session";

interface Receipt { launchId: string; turnId: string; prompt: string; settled?: boolean }
export interface IssueQuestion {
  id: string;
  request: AskUserRequest;
  /** The launch that asked. Absent on a question an earlier version stored. */
  launchId?: string;
  answer?: AskUserAnswer;
  awaitingDelivery?: true;
}

export function issuePreparationPrompt(bound: BoundIssue): string {
  if (bound.preparationPrompt) return bound.preparationPrompt;
  const { launch } = bound;
  if (!launch.flow) throw new Error("Bind a Flow before preparing it.");
  const issueReadArgs = `--login ${shellQuote(launch.viewer.login)} --request ${shellQuote(JSON.stringify({ ref: launch.issue }))} --json`;
  return [
    `Prepare existing Flow ${launch.flow.id} (${launch.flow.flowDir}) for ${launch.issue.url} in this session.`,
    "Use the project flow-orchestrator in prepare-only mode. Read the existing discussion, issue context, project instructions and skills.",
    "Use the verified source in context.md for every worker. For additional GitHub reads, use the following commands with the verified issue reference and account:",
    "```sh",
    `keryx issues detail ${issueReadArgs}`,
    `keryx issues comments ${issueReadArgs}`,
    "```",
    "Never use ambient gh identity for this source.",
    "Verify the source, collect relevant project context, write the concrete plan and verifiable acceptance criteria and register implementation tasks through the Flow CLI.",
    "When editing the plan with apply_patch, supply a unified diff with file headers and numbered hunks. If a write fails, correct it and read back the saved plan, criteria and tasks before reporting that preparation is complete.",
    "Act as the coordinator. Consolidate reviewer questions, reuse earlier answers, and ask the operator in this session only if essential.",
    "Stop after preparing the package for operator inspection. Leave Freeze, Start, implementation and publication to the operator.",
  ].join("\n");
}

/** Each launch has its own receipt, so a turn of a replaced launch can write its own at any time without reaching the current one. */
function receiptFile(dir: string, launchId: string): string {
  return path.join(dir, `issue-preparation-turn-${launchId}.json`);
}

/** Where earlier versions kept the only receipt of the session. */
function legacyReceiptFile(dir: string): string {
  return path.join(dir, "issue-preparation-turn.json");
}

function readReceipt(file: string): Receipt | undefined {
  try {
    const receipt = privateJson<Receipt>(file);
    if (receipt === undefined || receipt?.launchId && receipt.turnId && typeof receipt.prompt === "string") return receipt;
  } catch {
    // A torn exclusive write or inaccessible receipt leaves an unknown outcome.
  }
  return { launchId: "", turnId: "", prompt: "" };
}

export function issueTurnReceipt(dir: string, bound: BoundIssue): Receipt | undefined {
  return readReceipt(receiptFile(dir, bound.launch.launchId)) ?? (bound.relaunched ? undefined : readReceipt(legacyReceiptFile(dir)));
}

/**
 * Called by the receiver after taking the session lease. An ambiguous prior write is never retried.
 * `bound` may be older than a hand-over to another Flow, so the current binding is read again here.
 */
export function acceptIssueTurn(dir: string, bound: BoundIssue | undefined, launchId: string, prompt: string): boolean {
  if (!bound || !bound.launch.flow || bound.launch.launchId !== launchId || issuePreparationPrompt(bound) !== prompt ||
      issueBindingOfDir(dir)?.launch.launchId !== launchId)
    throw new Error("Issue preparation does not match this session and Flow. Refresh the issue.");
  const receipt: Receipt = { launchId, turnId: randomUUID(), prompt };
  if (issueTurnReceipt(dir, bound) === undefined && createOwnerOnlyFileExclusive(receiptFile(dir, launchId), JSON.stringify(receipt))) return true;
  const already = issueTurnReceipt(dir, bound);
  if (already?.launchId !== launchId || already.prompt !== prompt) throw new Error("launch_outcome_unknown: Inspect the existing turn in Sessions.");
  return false;
}

interface Activity { launchId: string; generation: string; leaseKey: string; running: boolean }

function activityFile(dir: string): string {
  return path.join(dir, "issue-activity.json");
}

/** A live lease alone proves only that a session is open. Bind each active coordinator turn to its lease generation. */
export function issueTurnWorking(dir: string, bound: BoundIssue, dataDir?: string): boolean {
  const activity = privateJson<Activity>(activityFile(dir));
  if (!activity?.running || activity.launchId !== bound.launch.launchId || !bound.launch.sessionId) return false;
  const lease = sessionLeaseState(bound.launch.project.cwd, bound.launch.sessionId, dataDir);
  return (lease.state === "mine" || lease.state === "live") && !!lease.holder && activity.leaseKey === issueDigest(lease.holder.token);
}

/** An accepted preparation can continue against an intact, unfinished package in its own checkout. */
export async function issuePreparationIncomplete(dir: string, bound: BoundIssue): Promise<boolean> {
  const { flow, project, launchId } = bound.launch;
  if (!flow || flow.cwd !== project.cwd || issueTurnReceipt(dir, bound)?.launchId !== launchId) return false;
  const saved = await readFlow(flow.cwd, flow.flowDir).catch(() => undefined);
  const source = issueSourceUrl(bound.flowSourceUrl ?? bound.launch.issue.url);
  return !!source && saved?.id === flow.id && saved.status === "initializing" && saved.source?.type === "github-issue" &&
    issueSourceUrl(saved.source.ref ?? "") === source && !await artifactsPrepared(flow);
}

export function startIssueSessionActivity(dir?: string, dataDir?: string): (() => void) | undefined {
  if (!dir) return;
  const bound = issueContextForSession(dir, dataDir);
  if (!bound?.launch.flow || !bound.launch.sessionId || issueTurnReceipt(dir, bound)?.launchId !== bound.launch.launchId) return;
  const lease = sessionLeaseState(bound.launch.project.cwd, bound.launch.sessionId, dataDir);
  if (lease.state !== "mine" || !lease.holder) return;
  const file = activityFile(dir);
  const activity: Activity = { launchId:bound.launch.launchId, generation:randomUUID(), leaseKey:issueDigest(lease.holder.token), running:true };
  writeOwnerOnlyFileAtomic(file, JSON.stringify(activity));
  return () => {
    if (privateJson<Activity>(file)?.generation === activity.generation && issueTurnWorking(dir, bound, dataDir)) {
      writeOwnerOnlyFileAtomic(file, JSON.stringify({ ...activity, running:false }));
    }
  };
}

/** Settles the receipt of the launch whose turn is running (`startIssueSessionActivity`), whichever launch the session is bound to by now. */
export function settleIssueTurn(dir: string): void {
  const activity = privateJson<Activity>(activityFile(dir));
  if (!activity?.running) return;
  for (const file of [receiptFile(dir, activity.launchId), legacyReceiptFile(dir)]) {
    const receipt = readReceipt(file);
    if (receipt?.launchId !== activity.launchId) continue;
    if (!receipt.settled) writeOwnerOnlyFileAtomic(file, JSON.stringify({ ...receipt, settled: true }));
    return;
  }
}

// The question queue is written only by the process that runs the session. `prepare-flow`, a process of its own, replaces
// the binding and leaves the queue alone; every reader then passes over the questions of a replaced launch.
function questionQueue(dir: string): IssueQuestion[] {
  const queue = privateJson<IssueQuestion[]>(path.join(dir, "issue-questions.json"));
  if (queue !== undefined) return queue;
  const legacy = privateJson<IssueQuestion>(path.join(dir, "issue-question.json"));
  return legacy ? [legacy] : [];
}

function saveQuestions(dir: string, questions: IssueQuestion[]): void {
  writeOwnerOnlyFileAtomic(path.join(dir, "issue-questions.json"), JSON.stringify(questions));
}

/** Whether `question` was asked for the launch the session is bound to, not for one whose Flow was closed and replaced. */
function ofLaunch(question: IssueQuestion, bound: BoundIssue | undefined): boolean {
  if (!bound) return true;
  return question.launchId === undefined ? !bound.relaunched : question.launchId === bound.launch.launchId;
}

export function issueQuestion(dir: string, bound: BoundIssue): IssueQuestion | undefined {
  return questionQueue(dir).find(q => q.answer === undefined && ofLaunch(q, bound));
}

export function issueQuestionsToRestore(dir: string): IssueQuestion[] {
  const bound = issueBindingOfDir(dir);
  return questionQueue(dir).filter(q => (q.answer === undefined || q.awaitingDelivery) && ofLaunch(q, bound));
}

/**
 * The launch a question asked now belongs to. A launch asks nothing before its own turn is accepted: until then the
 * question comes from the launch whose turn ran last, which a hand-over may have replaced while that turn was running.
 */
function askingLaunch(dir: string, bound: BoundIssue): string {
  const current = bound.launch.launchId;
  return issueTurnReceipt(dir, bound) ? current : privateJson<Activity>(activityFile(dir))?.launchId ?? current;
}

export function finishIssueQuestionRecovery(dir: string, delivered: ReadonlySet<string>): void {
  saveQuestions(dir, questionQueue(dir).filter(q => !(q.awaitingDelivery && delivered.has(q.id))));
}

export function rememberIssueQuestion(dir: string, bound: BoundIssue, request: AskUserRequest): IssueQuestion {
  const launchId = askingLaunch(dir, bound);
  const id = issueDigest(JSON.stringify([launchId, bound.updatedAt, request.question.trim(), request.options, request.action,
    request.irreversible, request.untrustedContent, request.allowFreeform]));
  const queue = questionQueue(dir);
  const reusable = !request.irreversible && !request.untrustedContent;
  const old = queue.find(q => q.id === id);
  if (old && (old.answer === undefined || reusable)) return old;
  const remembered = reusable ? privateJson<{ answer: AskUserAnswer }>(path.join(dir, `issue-answer-${id}.json`)) : undefined;
  if (remembered) return { id, request, launchId, ...remembered };
  const question: IssueQuestion = { id, request, launchId };
  saveQuestions(dir, [...queue.filter(q => q.id !== id && (q.answer === undefined || q.awaitingDelivery)), question]);
  return question;
}

/** `awaitingDelivery`: the answer is still to be sent to the conversation, which is refused once another Flow replaced the question's. */
export function answerIssueQuestion(dir: string, question: IssueQuestion, answer: AskUserAnswer, awaitingDelivery = false): void {
  if (answer === ASK_USER_CANCEL) return;
  const queue = questionQueue(dir);
  const index = queue.findIndex(q => q.id === question.id);
  const asked = queue[index];
  if (!asked) return;
  if (awaitingDelivery && !ofLaunch(asked, issueBindingOfDir(dir)))
    throw new Error("The Flow this question belonged to was replaced, so the answer was not sent. Continue with the new Flow.");
  if (!question.request.irreversible && !question.request.untrustedContent) {
    writeOwnerOnlyFileAtomic(path.join(dir, `issue-answer-${question.id}.json`), JSON.stringify({ answer }));
  }
  queue[index] = { id: question.id, request: question.request, ...(asked.launchId ? { launchId: asked.launchId } : {}), answer, ...(awaitingDelivery ? { awaitingDelivery: true } : {}) };
  saveQuestions(dir, queue);
}

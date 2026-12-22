import path from "node:path";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { createOwnerOnlyFileExclusive, writeOwnerOnlyFileAtomic } from "../../lib/config-dir";
import { ASK_USER_CANCEL, type AskUserAnswer, type AskUserRequest } from "../../lib/ask-user-contract";
import { shellQuote } from "../../lib/shell-quote";
import { sessionLeaseState } from "../lease";
import { issueDigest } from "../../integrations/issue-context/service";
import { artifactsPrepared } from "../../integrations/issues/service";
import { issueSourceUrl, readFlow } from "../../flow/service";
import { issueContextForSession, privateJson, type BoundIssue } from "./issue-session";

interface Receipt { launchId: string; turnId: string; prompt: string; settled?: boolean }
export interface IssueQuestion { id: string; request: AskUserRequest; answer?: AskUserAnswer; awaitingDelivery?: true }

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

export function issueTurnReceipt(dir: string): Receipt | undefined {
  try {
    const receipt = privateJson<Receipt>(path.join(dir, "issue-preparation-turn.json"));
    if (receipt === undefined || receipt?.launchId && receipt.turnId && typeof receipt.prompt === "string") return receipt;
  } catch {
    // A torn exclusive write or inaccessible receipt leaves an unknown outcome.
  }
  return { launchId: "", turnId: "", prompt: "" };
}

/** Called by the receiver after taking the session lease. An ambiguous prior write is never retried. */
export function acceptIssueTurn(dir: string, bound: BoundIssue | undefined, launchId: string, prompt: string): boolean {
  if (!bound || !bound.launch.flow || bound.launch.launchId !== launchId || issuePreparationPrompt(bound) !== prompt)
    throw new Error("Issue preparation does not match this session and Flow. Refresh the issue.");
  const file = path.join(dir, "issue-preparation-turn.json");
  const receipt: Receipt = { launchId, turnId: randomUUID(), prompt };
  if (createOwnerOnlyFileExclusive(file, JSON.stringify(receipt))) return true;
  const already = issueTurnReceipt(dir);
  if (already?.launchId !== launchId || already.prompt !== prompt) throw new Error("launch_outcome_unknown: Inspect the existing turn in Sessions.");
  return false;
}

interface Activity { launchId: string; generation: string; leaseKey: string; running: boolean }

/** A live lease alone proves only that a session is open. Bind each active coordinator turn to its lease generation. */
export function issueTurnWorking(dir: string, bound: BoundIssue, dataDir?: string): boolean {
  const activity = privateJson<Activity>(path.join(dir, "issue-activity.json"));
  if (!activity?.running || activity.launchId !== bound.launch.launchId || !bound.launch.sessionId) return false;
  const lease = sessionLeaseState(bound.launch.project.cwd, bound.launch.sessionId, dataDir);
  return (lease.state === "mine" || lease.state === "live") && !!lease.holder && activity.leaseKey === issueDigest(lease.holder.token);
}

/** An accepted preparation can continue against an intact, unfinished package in its own checkout. */
export async function issuePreparationIncomplete(dir: string, bound: BoundIssue): Promise<boolean> {
  const { flow, project, launchId } = bound.launch;
  if (!flow || flow.cwd !== project.cwd || issueTurnReceipt(dir)?.launchId !== launchId) return false;
  const saved = await readFlow(flow.cwd, flow.flowDir).catch(() => undefined);
  const source = issueSourceUrl(bound.flowSourceUrl ?? bound.launch.issue.url);
  return !!source && saved?.id === flow.id && saved.status === "initializing" && saved.source?.type === "github-issue" &&
    issueSourceUrl(saved.source.ref ?? "") === source && !await artifactsPrepared(flow);
}

export function startIssueSessionActivity(dir?: string, dataDir?: string): (() => void) | undefined {
  if (!dir) return;
  const bound = issueContextForSession(dir, dataDir);
  if (!bound?.launch.flow || !bound.launch.sessionId || issueTurnReceipt(dir)?.launchId !== bound.launch.launchId) return;
  const lease = sessionLeaseState(bound.launch.project.cwd, bound.launch.sessionId, dataDir);
  if (lease.state !== "mine" || !lease.holder) return;
  const file = path.join(dir, "issue-activity.json");
  const activity: Activity = { launchId:bound.launch.launchId, generation:randomUUID(), leaseKey:issueDigest(lease.holder.token), running:true };
  writeOwnerOnlyFileAtomic(file, JSON.stringify(activity));
  return () => {
    if (privateJson<Activity>(file)?.generation === activity.generation && issueTurnWorking(dir, bound, dataDir)) {
      writeOwnerOnlyFileAtomic(file, JSON.stringify({ ...activity, running:false }));
    }
  };
}

export function settleIssueTurn(dir: string): void {
  const receipt = issueTurnReceipt(dir);
  if (receipt?.launchId && !receipt.settled) writeOwnerOnlyFileAtomic(path.join(dir, "issue-preparation-turn.json"), JSON.stringify({ ...receipt, settled: true }));
}

/**
 * Clears what one Flow's preparation left in the session (its accepted turn and its unanswered questions), so the
 * same discussion can prepare another Flow (flow 565: the first one was closed). Answers already given stay.
 */
export function retireIssueTurn(dir: string): void {
  rmSync(path.join(dir, "issue-preparation-turn.json"), { force: true });
  const queue = questionQueue(dir);
  const answered = queue.filter(q => q.answer !== undefined);
  if (answered.length !== queue.length) saveQuestions(dir, answered);
}

function questionQueue(dir: string): IssueQuestion[] {
  const queue = privateJson<IssueQuestion[]>(path.join(dir, "issue-questions.json"));
  if (queue !== undefined) return queue;
  const legacy = privateJson<IssueQuestion>(path.join(dir, "issue-question.json"));
  return legacy ? [legacy] : [];
}

function saveQuestions(dir: string, questions: IssueQuestion[]): void {
  writeOwnerOnlyFileAtomic(path.join(dir, "issue-questions.json"), JSON.stringify(questions));
}

export function issueQuestion(dir: string): IssueQuestion | undefined {
  return questionQueue(dir).find(q => q.answer === undefined);
}

export function issueQuestionsToRestore(dir: string): IssueQuestion[] {
  return questionQueue(dir).filter(q => q.answer === undefined || q.awaitingDelivery);
}

export function finishIssueQuestionRecovery(dir: string, delivered: ReadonlySet<string>): void {
  saveQuestions(dir, questionQueue(dir).filter(q => !(q.awaitingDelivery && delivered.has(q.id))));
}

export function rememberIssueQuestion(dir: string, bound: BoundIssue, request: AskUserRequest): IssueQuestion {
  const id = issueDigest(JSON.stringify([bound.launch.launchId, bound.updatedAt, request.question.trim(), request.options, request.action,
    request.irreversible, request.untrustedContent, request.allowFreeform]));
  const queue = questionQueue(dir);
  const reusable = !request.irreversible && !request.untrustedContent;
  const old = queue.find(q => q.id === id);
  if (old && (old.answer === undefined || reusable)) return old;
  const remembered = reusable ? privateJson<{ answer: AskUserAnswer }>(path.join(dir, `issue-answer-${id}.json`)) : undefined;
  if (remembered) return { id, request, ...remembered };
  const question: IssueQuestion = { id, request };
  saveQuestions(dir, [...queue.filter(q => q.id !== id && (q.answer === undefined || q.awaitingDelivery)), question]);
  return question;
}

export function answerIssueQuestion(dir: string, question: IssueQuestion, answer: AskUserAnswer, awaitingDelivery = false): void {
  if (answer === ASK_USER_CANCEL) return;
  const queue = questionQueue(dir);
  const index = queue.findIndex(q => q.id === question.id);
  if (index === -1) return;
  if (!question.request.irreversible && !question.request.untrustedContent) {
    writeOwnerOnlyFileAtomic(path.join(dir, `issue-answer-${question.id}.json`), JSON.stringify({ answer }));
  }
  queue[index] = { id: question.id, request: question.request, answer, ...(awaitingDelivery ? { awaitingDelivery: true } : {}) };
  saveQuestions(dir, queue);
}

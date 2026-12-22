import { readDeskOptionsJson } from "../review/desk-run-options";
import { parseArgs } from "node:util";
import { requestDeskRun, runDeskWorker, type DeskAction } from "../review/desk-run-service";
import { DESK_REVIEW_ACTIONS, type DeskReviewAction, type DeskRunKey, type DeskRunSnapshot } from "../review/desk-run-types";
import { listReviewStates } from "../review/review-state";
import { recordMatches, withSessionRounds } from "../review/review-state-rows";
import { isAutonomousEnv } from "../review/run-profile";
import { findSession, resolveProjectRoot } from "../session";
import { interruptedReviewSession } from "./review-session-lease";

export const DESK_USAGE =
  "keryx review desk-run <start|status|cancel|answer|continue|readiness|decide> --json --repo owner/name --repository-id ID --viewer LOGIN --number N [--id UUID] [--guidance TEXT] [--decision complete|close|archive|restore|delete --reason TEXT [--waive item,item]]";
const sha = /^[0-9a-f]{40}$/;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
export async function runReviewDesk(args: string[]) {
  const [action, ...flags] = args;
  if (!action || action === "--help" || action === "-h") {
    console.log(DESK_USAGE);
    return;
  }
  if (action === "answer" && process.env.KERYX_UNATTENDED === "1") throw new Error("access: Review replies require the operator.");
  if ((action === "decide" || action === "continue") && (process.env.KERYX_TOOL_CALL === "1" || process.env.KERYX_UNATTENDED === "1" ||
      isAutonomousEnv(process.env) || !(process.env.KERYX_DESKTOP_REVIEW_ACTION === "1" || (process.stdin.isTTY && process.stdout.isTTY)))) {
    throw new Error("Review continuation and outcome changes require an operator in Desktop or at a terminal.");
  }
  const { values: v } = parseArgs({
    args: flags,
    strict: true,
    options: {
      json: { type: "boolean" },
      repo: { type: "string" },
      "repository-id": { type: "string" },
      viewer: { type: "string" },
      number: { type: "string" },
      options: { type: "string" },
      base: { type: "string" },
      head: { type: "string" },
      id: { type: "string" },
      "question-id": { type: "string" },
      answer: { type: "string" },
      guidance: { type: "string" },
      "session-id": { type: "string" },
      "activity-id": { type: "string" },
      "activity-before": { type: "string" },
      decision: { type: "string" },
      reason: { type: "string" },
      waive: { type: "string" },
    },
  });
  if (action === "worker" && Object.keys(v).length === 1 && v.id && uuid.test(v.id)) {
    const { resolveDeskReviewModel, resolveDeskReviewOptions } = await import("./review-desk-provider");
    await runDeskWorker(v.id, resolveDeskReviewModel, resolveDeskReviewOptions);
    return;
  }
  const number = Number(v.number);
  const repositoryId = v["repository-id"];
  if (
    !v.json ||
    !v.repo ||
    !repositoryId ||
    !v.viewer ||
    !v.number ||
    !/^[1-9]\d*$/.test(v.number) ||
    !Number.isSafeInteger(number)
  )
    throw new Error(DESK_USAGE);
  if (v.options !== undefined && action !== "start") throw new Error(DESK_USAGE);
  const sessionId = v["session-id"];
  if (sessionId !== undefined && (action !== "start" || !uuid.test(sessionId))) throw new Error(DESK_USAGE);
  const activityId = v["activity-id"];
  if (activityId !== undefined && (action !== "status" || v.id !== undefined || !uuid.test(activityId))) throw new Error(DESK_USAGE);
  const before = v["activity-before"];
  const activityBefore = before === undefined ? undefined : Number(before);
  if (before !== undefined && (!activityId || !/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(activityBefore))) throw new Error(DESK_USAGE);
  const questionId = v["question-id"];
  if (action !== "answer" && (questionId !== undefined || v.answer !== undefined)) throw new Error(DESK_USAGE);
  if (action !== "decide" && (v.decision !== undefined || v.reason !== undefined || v.waive !== undefined)) throw new Error(DESK_USAGE);
  if (v.guidance !== undefined && action !== "continue") throw new Error(DESK_USAGE);
  let input: DeskAction;
  if (action === "start" && v.base && sha.test(v.base) && v.head && sha.test(v.head) && !v.id) {
    const options = v.options === undefined ? undefined : readDeskOptionsJson(v.options);
    if (options?.autoPublish && (process.env.KERYX_TOOL_CALL === "1" || process.env.KERYX_UNATTENDED === "1" ||
        isAutonomousEnv(process.env) || !(process.env.KERYX_DESKTOP_REVIEW_ACTION === "1" || (process.stdin.isTTY && process.stdout.isTTY)))) {
      throw new Error("permission: Automatic GitHub publication must be enabled by the operator.");
    }
    input = { action, revision: { baseSha: v.base, headSha: v.head }, ...(sessionId && { sessionId }), ...(options && { options }) };
  } else if (action === "answer" && v.id && uuid.test(v.id) && questionId && uuid.test(questionId) &&
      v.answer?.trim() && v.answer.length <= 2000 && !v.base && !v.head) {
    input = { action, id: v.id, questionId, answer: v.answer };
  } else if (action === "continue" && v.id && uuid.test(v.id) && !v.base && !v.head &&
      (v.guidance === undefined || (v.guidance.length <= 2000 && !v.guidance.includes("\0")))) {
    input = { action, id: v.id, ...(v.guidance?.trim() && { guidance: v.guidance.trim() }) };
  } else if (action === "cancel" && v.id && uuid.test(v.id) && !v.base && !v.head) {
    input = { action, id: v.id };
  } else if (action === "readiness" && v.id && uuid.test(v.id) && !v.base && !v.head) {
    input = { action, id: v.id };
  } else if (action === "decide" && v.id && uuid.test(v.id) && !v.base && !v.head &&
      (DESK_REVIEW_ACTIONS as readonly string[]).includes(v.decision ?? "") && v.reason?.trim() && v.reason.length <= 2000 &&
      (v.waive === undefined || (v.decision === "complete" && /^[a-z-]+(?:,[a-z-]+){0,11}$/.test(v.waive)))) {
    input = { action, id: v.id, decision: v.decision as DeskReviewAction, reason: v.reason,
      ...(v.waive ? { waive: v.waive.split(",") } : {}) };
  } else if (action === "status" && !v.base && !v.head && (v.id === undefined || uuid.test(v.id))) {
    input = { action, ...(v.id ? { id: v.id } : {}), ...(activityId ? { activityId } : {}), ...(activityBefore !== undefined && { activityBefore }) };
  } else throw new Error(DESK_USAGE);
  const resolveManualOptions = input.action === "start" ? (await import("./review-desk-provider")).resolveDeskReviewOptions : undefined;
  const cwd = process.cwd();
  const snapshot = await requestDeskRun(
    cwd,
    { repo: v.repo, repositoryId, viewer: v.viewer, number },
    input,
    resolveManualOptions,
    (cwd, sessionId) => {
      const project = resolveProjectRoot(cwd);
      return findSession(project, sessionId)?.id === sessionId ? project : undefined;
    },
    sessionId => interruptedReviewSession(cwd, sessionId),
  );
  const shown = { ...snapshot, runs: await withReviewState(snapshot.runs, { repo: v.repo, repositoryId, viewer: v.viewer, number }) };
  await new Promise<void>((resolve, reject) =>
    process.stdout.write(JSON.stringify(shown) + "\n", (error) => (error ? reject(error) : resolve())),
  );
}

/**
 * The attempts with the verdict and tokens a session review recorded in review.json (`keryx review state round`). An
 * unreadable review.json store leaves the attempts as the run store holds them: the status is still shown.
 */
async function withReviewState(runs: DeskRunSnapshot["runs"], key: DeskRunKey): Promise<DeskRunSnapshot["runs"]> {
  if (!runs.some(run => run.source === "session")) return runs;
  try {
    const listing = await listReviewStates(resolveProjectRoot(process.cwd()));
    const records = listing.reviews.filter(record => record.pr.number === key.number && recordMatches(record, key.repo, key.repositoryId, key.viewer));
    return withSessionRounds(runs, records);
  } catch {
    return runs;
  }
}

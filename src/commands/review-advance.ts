// `keryx review advance`: the next round of a Review on the pull request's current head, only after the latest round was
// published (or skipped) and the author answered it (flow 566, R4). A new head before that is `keryx review catch-up`.
import { parseArgs } from "node:util";
import { projectGithubConnection } from "../review/board-github";
import { DeskRunStore } from "../review/desk-run-store";
import { requestDeskRun, resolveDeskSubject } from "../review/desk-run-service";
import { advanceReview, type AdvanceDeps } from "../review/review-advance";
import { catchUpReview } from "../review/review-catch-up";
import { pullRequestRecords } from "../review/review-state";
import { refusalJson, RoundRefusal } from "../review/round-continuation";
import { sessionProjectRoot } from "../review/session-attempt";
import type { AdvanceFollowedReview } from "../review/watcher-follow";
import { resolveWatcherCheckout } from "../review/watcher-project";
import { resolveProjectRoot } from "../lib/contained-path";

export const ADVANCE_USAGE =
  "keryx review advance --json --repo owner/name --number N [--id UUID] [--repository-id ID --viewer LOGIN] [--base SHA --head SHA] [--requested-at ISO]";
const sha = /^[0-9a-f]{40}$/;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

async function print(value: unknown): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    process.stdout.write(JSON.stringify(value) + "\n", (error) => (error ? reject(error) : resolve())),
  );
}

/**
 * Runs a `--json` round command: a {@link RoundRefusal} prints `{ version, ok: false, code, message, hint? }` and exits 1,
 * so a caller reads the machine code; any other failure is thrown as before.
 */
export async function printRoundResult(json: boolean, run: () => Promise<unknown>, text?: (value: unknown) => string): Promise<void> {
  try {
    const value = await run();
    if (json || text === undefined) await print(value);
    else console.log(text(value));
  } catch (error) {
    if (!(error instanceof RoundRefusal)) throw error;
    if (json) await print(refusalJson(error));
    else console.error(`error: ${error.message}`);
    process.exitCode = 1;
  }
}

export async function runReviewAdvance(args: string[], cwd = process.cwd()): Promise<void> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    console.log(ADVANCE_USAGE);
    return;
  }
  const { values: v } = parseArgs({
    args, strict: true, allowPositionals: false,
    options: {
      json: { type: "boolean" }, repo: { type: "string" }, number: { type: "string" }, id: { type: "string" },
      "repository-id": { type: "string" }, viewer: { type: "string" }, base: { type: "string" }, head: { type: "string" },
      "requested-at": { type: "string" },
    },
  });
  const number = Number(v.number);
  const requestedAt = v["requested-at"];
  if (!v.json || !v.repo || !/^[\w.-]+\/[\w.-]+$/.test(v.repo) || !v.number || !/^[1-9]\d*$/.test(v.number) || !Number.isSafeInteger(number) ||
      (v.id !== undefined && !uuid.test(v.id)) || (v.base === undefined) !== (v.head === undefined) ||
      (v.base !== undefined && (!sha.test(v.base) || !sha.test(v.head!))) ||
      (requestedAt !== undefined && (!Number.isFinite(Date.parse(requestedAt)) || new Date(requestedAt).toISOString() !== requestedAt))) {
    throw new Error(ADVANCE_USAGE);
  }
  await printRoundResult(true, () => advanceReview({
    repo: v.repo!, number, id: v.id, repositoryId: v["repository-id"], viewer: v.viewer,
    ...(v.base !== undefined && { revision: { baseSha: v.base, headSha: v.head! } }),
    ...(requestedAt !== undefined && { events: [{ kind: "review_requested" as const, at: requestedAt }] }),
  }, deskDispatchDeps(cwd)));
}

/** The Desktop dispatch path advance and catch-up share: GitHub subject, the run store, review.json and `requestDeskRun`. */
export function deskDispatchDeps(cwd: string, viewer?: string): AdvanceDeps {
  return {
    resolve: async (repo, pr) => resolveDeskSubject(cwd, repo, pr, await projectGithubConnection(cwd, process.env, viewer)),
    history: (key) => {
      const store = new DeskRunStore();
      try { return store.history(key).runs; } finally { store.close(); }
    },
    records: async (key) => {
      try {
        return await pullRequestRecords(await sessionProjectRoot(cwd) ?? resolveProjectRoot(cwd), key);
      } catch {
        return []; // review.json is optional context: an unreadable one never blocks a round.
      }
    },
    start: async (key, revision, options) => {
      const { resolveDeskReviewOptions } = await import("./review-desk-provider");
      return requestDeskRun(cwd, key, { action: "start", revision, ...(options && { options }) }, resolveDeskReviewOptions);
    },
  };
}

/**
 * The watcher's follow mode (flow 566, R4/R5), on the range the watcher saw and under the watcher's account: a pass of
 * the unpublished round (`catch-up`, a background attempt of the same round), or the next round after an author
 * response (`new-round`, with the push and review-request events the watcher saw). Each obeys its own gate like the
 * command: a {@link RoundRefusal} when the round is published, unpublished, or not answered by the author.
 */
export const advanceFollowedReview: AdvanceFollowedReview = async (project, key, revision, request) => {
  const checkout = await resolveWatcherCheckout(project, key.repo);
  const deps = deskDispatchDeps(checkout, key.viewer);
  const args = { repo: key.repo, number: key.number, repositoryId: key.repositoryId, viewer: key.viewer, revision };
  if (request.step === "catch-up") return catchUpReview(args, deps);
  return advanceReview({ ...args, events: request.events }, deps);
};

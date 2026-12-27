// `keryx review catch-up` (flow 566, R1/R7): a new pass of the latest unpublished round on the pull request's current head.
import { parseArgs } from "node:util";
import { printText } from "../lib/terminal-print";
import { catchUpReview, type CatchUpResult } from "../review/review-catch-up";
import { deskDispatchDeps, printRoundResult } from "./review-advance";

export const CATCH_UP_USAGE =
  "keryx review catch-up --repo owner/name --number N [--json] [--session] [--id UUID] [--repository-id ID --viewer LOGIN] [--base SHA --head SHA]";
const sha = /^[0-9a-f]{40}$/;
const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export const CATCH_UP_HELP = `${CATCH_UP_USAGE}

Catches the pull request's latest round up to its current head before the round is published: a new pass of the same
round (the round number, Review and finding ids stay). The pass is a delta from the previous pass's head, or a full
review with the round's findings in context when history was rewritten (fallback-first). It takes the round's launch
settings (the attempt's, else review.json's settings key), never automatic publication.

Refuses with a machine code (--json prints { version, ok: false, code, message, hint? }; exit 1):
  round-published  the round was published or skipped: a new round is \`keryx review advance\`
  head-current     the last pass already reviews the head (a base-only move is not a new revision)
  pass-exists      --id names a pass or round that is no longer the last one
  pr-closed        the pull request is closed or merged
  no-review        the pull request has no review
  no-session       --session on a round no agent session owns

--session: the pass is a turn in the round's own session, not a background attempt. Nothing starts; the output names
the session and the commands that turn runs (\`keryx review state round --pass\` and \`keryx review plan --pass\`).
Without it the pass runs through the Desktop dispatch path, as \`keryx review advance\` does.
--base/--head: the range the caller saw; refused when the pull request moved again since.`;

/** The text output, line by line. */
export function catchUpLines(value: unknown): string[] {
  const result = value as CatchUpResult;
  const line = `round ${result.round} pass ${result.pass}: ${result.from.headSha.slice(0, 12)} -> ${result.to.headSha.slice(0, 12)}`;
  return result.action === "session-turn"
    ? [line, `session ${result.sessionId}`, result.commands.state, result.commands.plan]
    : [line, `started${result.snapshot.startedRunId ? ` ${result.snapshot.startedRunId}` : ""}`];
}

export async function runReviewCatchUp(args: string[], cwd = process.cwd()): Promise<void> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    printText(CATCH_UP_HELP);
    return;
  }
  const { values: v } = parseArgs({
    args, strict: true, allowPositionals: false,
    options: {
      json: { type: "boolean" }, session: { type: "boolean" }, repo: { type: "string" }, number: { type: "string" }, id: { type: "string" },
      "repository-id": { type: "string" }, viewer: { type: "string" }, base: { type: "string" }, head: { type: "string" },
    },
  });
  const number = Number(v.number);
  if (!v.repo || !/^[\w.-]+\/[\w.-]+$/.test(v.repo) || !v.number || !/^[1-9]\d*$/.test(v.number) || !Number.isSafeInteger(number) ||
      (v.id !== undefined && !uuid.test(v.id)) || (v.base === undefined) !== (v.head === undefined) ||
      (v.base !== undefined && (!sha.test(v.base) || !sha.test(v.head!)))) {
    throw new Error(CATCH_UP_USAGE);
  }
  await printRoundResult(v.json === true, () => catchUpReview({
    repo: v.repo!, number, id: v.id, repositoryId: v["repository-id"], viewer: v.viewer, session: v.session === true,
    ...(v.base !== undefined && { revision: { baseSha: v.base, headSha: v.head! } }),
  }, deskDispatchDeps(cwd)), catchUpLines);
}

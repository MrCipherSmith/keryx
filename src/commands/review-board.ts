// Read-only data for the Desktop Review board. The two hosts invoke the same CLI.
import { printText } from "../lib/terminal-print";
import { readLinkedFlows } from "../review/pr-context";
import { decodeBoardCursor, splitBoardCard } from "../review/board-transport";
import { parseWatcherKey } from "../review/watcher-project";
import { readBoardBadges } from "../review/board-badge-read";
import { attachDeskRunBadges, readLocalActiveReviewNumbers, readLocalBadges } from "../review/desk-run-store";
import type { BadgeSnapshot } from "../review/board-badges";
import { attachScopedReviewBadges, sessionReviewRecords, sessionBadgeRuns } from "../review/session-review-records";
import { interruptedReviewSession } from "./review-session-lease";
import { parseArgs } from "node:util";
import { attachAddressedReplies } from "../review/board-addressed-replies";
import { listActiveReviewCards, listReviewCards } from "../review/board";
import { readReviewBoardDetail } from "../review/board-detail";
import { boardGh, boardGraphql, desktopGithubRepository, projectGithubConnection, reviewRepositories, selectRepository, writeBoundJson as writeJson, writeBoundJsonText as writeSerialized } from "../review/board-github";
import { namedGithubEnvironment } from "../review/github-cli";

export const BOARD_USAGE = "keryx review board --json [--repo owner/name] [--state open|closed|merged|all | --number N] [--updated-since ISO_TIMESTAMP]\n  keryx review board --json --repositories\n  keryx review board --json --state STATE --page [--cards-only] [--cursor CURSOR] [--repo owner/name]\n  keryx review board --json --repo owner/name --badge-revisions N:BASE:HEAD[,...] --repository-id ID --viewer LOGIN";

/** A polled card without localReview clears its cached badge. Omit only the cards whose record cannot be read. */
export async function attachPolledBadges(cwd: string, repo: string, snapshot: BadgeSnapshot): Promise<void> {
  await attachScopedReviewBadges(cwd, repo, snapshot, readLocalBadges, id => interruptedReviewSession(cwd, id));
}

export async function runReviewBoard(args: string[], cwd = process.cwd()): Promise<void> {
  if (args.length === 1 && (args[0] === "--help" || args[0] === "-h")) {
    printText(BOARD_USAGE);
    return;
  }
  const { values } = parseArgs({ args, strict: true, allowPositionals: false, options: {
    "cards-only": { type: "boolean" }, page: { type: "boolean" }, cursor: { type: "string" }, "badge-revisions": {type: "string"}, viewer: {type: "string"}, "repository-id": {type: "string"},
    json: { type: "boolean" }, repositories: { type: "boolean" }, repo: { type: "string" }, number: { type: "string" }, state: { type: "string" },
    "updated-since": { type: "string" }, "desktop-login": { type: "string" },
  } });
  const state = values.state ?? "open";
  if (!values.json || (state !== "open" && state !== "closed" && state !== "merged" && state !== "all")) throw new Error(BOARD_USAGE);
  const revisions = values["badge-revisions"];
  const desktopLogin = values["desktop-login"];
  const desktopRepo = desktopLogin !== undefined ? desktopGithubRepository(values.repo ?? "") : undefined;
  if (desktopRepo && (values.repositories || revisions !== undefined)) throw new Error(BOARD_USAGE);
  const since = values["updated-since"];
  const updatedSince = since === undefined ? undefined : Date.parse(since);
  if (since !== undefined && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(since) || !Number.isFinite(updatedSince) ||
      values.repositories || values.number !== undefined || revisions !== undefined)) throw new Error(BOARD_USAGE);
  if ((values["cards-only"] && !values.page) ||
      (values.cursor !== undefined && (!values.page || !values.cursor || values.cursor.length > 4096)) ||
      (values.page && (values.repositories || values.number !== undefined || revisions !== undefined))) throw new Error(BOARD_USAGE);
  if (revisions !== undefined) {
    const key = parseWatcherKey(values);
    if (!key || values.repositories || values.state || values.number) throw new Error(BOARD_USAGE);
    selectRepository(await reviewRepositories(cwd), key.repo);
    const auth = await projectGithubConnection(cwd, process.env, key.viewer);
    const result = await readBoardBadges(cwd, key, revisions.split(",").map(item => {
      const match = /^([1-9]\d*):([a-f0-9]{40}):([a-f0-9]{40})$/.exec(item);
      if (!match) throw new Error(BOARD_USAGE);
      return { number: Number(match[1]), baseSha: match[2]!, headSha: match[3]! };
    }), snapshot => attachPolledBadges(cwd, key.repo, snapshot), (text, params) => boardGraphql(cwd, text, params, auth));
    await writeJson(result, auth);
    return;
  }
  if (values.viewer !== undefined || values["repository-id"] !== undefined) throw new Error(BOARD_USAGE);
  if (values.repositories) {
    if (values.repo !== undefined || values.number !== undefined || values.state !== undefined) throw new Error(BOARD_USAGE);
    console.log(JSON.stringify(await reviewRepositories(cwd)));
    return;
  }
  if (values.number !== undefined && (values.state !== undefined || !/^[1-9]\d*$/.test(values.number) || !Number.isSafeInteger(Number(values.number)))) {
    throw new Error(BOARD_USAGE);
  }
  const repositories = desktopRepo ? [desktopRepo] : await reviewRepositories(cwd);
  const repo = selectRepository(repositories, values.repo);
  const auth = desktopLogin === undefined ? await projectGithubConnection(cwd)
    : { login: desktopLogin, env: await namedGithubEnvironment(cwd, desktopLogin, process.env) };
  const query = <T>(text: string, params: Record<string, string | number>) => boardGraphql<T>(cwd, text, params, auth);
  if (values.number !== undefined) {
    const result = await readReviewBoardDetail(repo, Number(values.number), cwd, query);
    if (!desktopRepo) result.projectContext = await readLinkedFlows(cwd, repo, result.number);
    await writeJson(result, auth);
    return;
  }
  const continuation = decodeBoardCursor(values.cursor);
  let size = continuation.part ? 1 : 100;
  for (;;) {
    const page = values.page ? { cursor: continuation.cursor, size } : undefined;
    let result;
    try { result = await listReviewCards(repo, repositories, state, query, false, page, updatedSince); }
    catch (error) {
      if (!page || size === 1 || !(error instanceof Error) || !error.message.startsWith("unavailable: GitHub page exceeds")) throw error;
      size = Math.ceil(size / 2);
      continue;
    }
    if (!desktopRepo) {
      const records = await sessionReviewRecords(cwd, repo, result.repositoryId, result.viewer, result.warnings);
      const sessionRuns = sessionBadgeRuns(records, id => interruptedReviewSession(cwd, id, result.warnings));
      attachDeskRunBadges(result, sessionRuns);
      if (!page?.cursor && !continuation.part) {
        try {
          const present = new Set(result.cards.map(card => card.number));
          const active = new Set(readLocalActiveReviewNumbers(result));
          for (const [number, attempts] of sessionRuns) {
            if (attempts.some(a => a.state === "running" && !a.interrupted)) active.add(number);
          }
          const outstanding = [...active].filter(number => !present.has(number));
          if (outstanding.length) {
            const cards = await listActiveReviewCards(result, outstanding, query);
            const active = attachDeskRunBadges({ ...result, cards }, sessionRuns).cards.filter(card => card.localReview?.active);
            if (active.length) result.activeReviewCards = active;
          }
        } catch (error) {
          if (error instanceof Error && /^(access|configuration):/.test(error.message)) throw error;
          result.warnings.push("Some active Keryx reviews could not be loaded. Refresh to retry.");
        }
      }
      // Check the notification feed once per refresh, including unread candidates beyond page one.
      if (!values["cards-only"] && !page?.cursor && !continuation.part && (state === "open" || state === "all"))
        await attachAddressedReplies(result, async (endpoint, timeoutMs) =>
          JSON.parse(await boardGh(cwd, ["api", "--hostname", "github.com", endpoint], auth, timeoutMs)), !!result.nextCursor);
    }
    const json = JSON.stringify(result);
    if (!continuation.part && (!page || Buffer.byteLength(json) <= 30 * 1024 * 1024)) {
      await writeSerialized(json, auth);
      return;
    }
    if (size === 1) {
      await writeJson(splitBoardCard(result, continuation), auth);
      return;
    }
    size = Math.ceil(size / 2);
  }
}

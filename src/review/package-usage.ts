// A review run in an agent session recorded no token usage on its Desktop Attempt: the review baseline of 2026-12-11
// found usage on 0 of 36 session runs, so their spend could not be compared with worker runs. The reviewer side is on
// disk already: the host appends a `KERYX_USAGE` line to every reply it saves under `<package>/raw/`. This reads those
// lines into the Attempt's usage. The orchestrating session's own tokens are not in the package, so such a usage is
// always partial and its coordinator part is empty, never a measured zero.

import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { splitUsage, type DispatchUsage } from "./dispatch-usage";
import { sumCounts, type ReviewerUsage, type ReviewRunUsage, type ReviewUsageCounts } from "./run-usage";

const PREV_COPY = /\.prev[^/]*\.txt$/;

function counts(usage: DispatchUsage): ReviewUsageCounts {
  return { inputTokens: usage.tokens_in, outputTokens: usage.tokens_out, totalTokens: usage.tokens_in + usage.tokens_out };
}

function modelOf(usage: DispatchUsage): { provider?: string; model?: string } {
  if (usage.model === undefined || usage.model === "") return {};
  const slash = usage.model.indexOf("/");
  return slash > 0 ? { provider: usage.model.slice(0, slash), model: usage.model.slice(slash + 1) } : { model: usage.model };
}

/**
 * The reviewer usage the replies saved in `<packageDir>/raw/` state, one entry per dispatch, or `undefined` when no reply
 * states any. A reply without a usage line, or one taken at a deadline, makes the whole usage partial.
 */
export async function packageReviewerUsage(packageDir: string): Promise<ReviewRunUsage | undefined> {
  const dir = path.join(packageDir, "raw");
  let names: string[];
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith(".txt") && !PREV_COPY.test(name)).sort();
  } catch {
    return undefined;
  }
  const reviewers: ReviewerUsage[] = [];
  for (const name of names) {
    const record = splitUsage(await readFile(path.join(dir, name), "utf8").catch(() => ""));
    const reviewer = name.slice(0, -".txt".length).replace(/-w[1-9]\d*$/, "");
    for (const usage of [record.usage, ...(record.others ?? [])]) {
      // A dispatch with no usage line is unknown: it is left out, and the usage stays partial (never counted as 0).
      if (usage === undefined) continue;
      reviewers.push({ reviewer, ...modelOf(usage), ...counts(usage), ...(usage.partial === true || record.incomplete === true ? { partial: true as const } : {}) });
    }
  }
  if (reviewers.length === 0) return undefined;
  let total: ReviewUsageCounts | undefined;
  for (const entry of reviewers) {
    const { reviewer: _r, provider: _p, model: _m, source: _s, partial: _x, ...own } = entry;
    total = sumCounts(total, own);
  }
  return { total: total ?? {}, coordinator: {}, reviewers, partial: true };
}

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { formatOtherUsageLine, formatUsageLine } from "./dispatch-usage";
import { packageReviewerUsage } from "./package-usage";

let pkg = "";
beforeEach(async () => {
  pkg = await mkdtemp(path.join(tmpdir(), "gd-package-usage-"));
  await mkdir(path.join(pkg, "raw"));
});
afterEach(async () => { await rm(pkg, { recursive: true, force: true }); });

const save = (name: string, text: string) => writeFile(path.join(pkg, "raw", name), text, "utf8");

test("the host's usage lines become one reviewer entry per dispatch and a partial run total", async () => {
  await save("review-logic-w1.txt", `STATUS: DONE\nreply\n${formatUsageLine({ tokens_in: 1000, tokens_out: 50, model: "openai-codex/gpt-x" })}\n`);
  await save("review-logic-w2.txt", `STATUS: DONE\nreply\n${formatOtherUsageLine({ tokens_in: 10, tokens_out: 1 })}\n${formatUsageLine({ tokens_in: 200, tokens_out: 20 })}\n`);
  await save("review-style.txt", "STATUS: DONE\nno usage line\n");
  await save("review-style.prev.txt", `old\n${formatUsageLine({ tokens_in: 9_999, tokens_out: 9 })}\n`);
  const usage = await packageReviewerUsage(pkg);
  expect(usage?.partial).toBe(true);
  expect(usage?.coordinator).toEqual({});
  expect(usage?.reviewers.map((entry) => [entry.reviewer, entry.totalTokens])).toEqual([
    ["review-logic", 1050], ["review-logic", 220], ["review-logic", 11],
  ]);
  expect(usage?.reviewers[0]).toMatchObject({ provider: "openai-codex", model: "gpt-x" });
  expect(usage?.total).toMatchObject({ inputTokens: 1210, outputTokens: 71, totalTokens: 1281 });
});

test("no reply with a usage line, or no raw directory, is no usage at all, never zero", async () => {
  await save("review-logic-w1.txt", "STATUS: DONE\n");
  expect(await packageReviewerUsage(pkg)).toBeUndefined();
  await rm(path.join(pkg, "raw"), { recursive: true });
  expect(await packageReviewerUsage(pkg)).toBeUndefined();
});

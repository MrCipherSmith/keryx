import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { NormalizedRequest, ProviderPort } from "../harness/provider/types";
import { createRequestBudget, guardReviewRequests, requestBudgetFile, REVIEW_REQUEST_BUDGET } from "./request-budget";

const request: NormalizedRequest = {
  providerId: "fake", modelId: "fake-fixture", systemInstruction: "", messages: [], stream: true,
  budget: { maxOutputTokens: 50, runReservation: 100 }, requestId: "test-request", parentRunId: "test-review",
};
let directory: string;
beforeEach(() => { directory = mkdtempSync(path.join(tmpdir(), "review-budget-test-")); });
afterEach(() => { rmSync(directory, { recursive: true, force: true }); });

function fake(receipts: readonly number[], start: () => void, waiting?: Promise<void>): ProviderPort {
  return {
    describe() { throw new Error("Fake provider only streams"); },
    async *stream(_request, { attemptId }) {
      start();
      await waiting;
      for (const [i, totalTokens] of receipts.entries()) {
        yield { kind: "usage_update", usage: { totalTokens }, attemptId, sequence: i + 1 };
      }
    },
  };
}

async function reported(port: ProviderPort) {
  const receipts: number[] = [];
  for await (const event of port.stream(request, { attemptId: "test-attempt" })) {
    if (event.kind === "usage_update" && event.usage?.totalTokens !== undefined) receipts.push(event.usage.totalTokens);
  }
  return receipts;
}

test("an overshooting provider receipt blocks its very next request", async () => {
  const budget = createRequestBudget(directory, 100)!;
  let starts = 0;
  const port = guardReviewRequests(fake([117], () => starts++), budget.file);
  expect(await reported(port)).toEqual([117]);
  await expect(reported(port)).rejects.toThrow("117 reported tokens used");
  expect(starts).toBe(1);
});

test("separate reviewer ports share cumulative receipts and let already-started requests finish", async () => {
  const budget = createRequestBudget(directory, 100)!;
  const file = requestBudgetFile({ [REVIEW_REQUEST_BUDGET]: budget.file });
  let starts = 0;
  let release!: () => void;
  const waiting = new Promise<void>(resolve => { release = resolve; });
  const first = guardReviewRequests(fake([35, 70], () => starts++, waiting), file);
  const second = guardReviewRequests(fake([36, 44], () => starts++, waiting), file);
  const active = [reported(first), reported(second)];
  expect(starts).toBe(2);
  release();
  expect(await Promise.all(active)).toEqual([[35, 70], [36, 44]]);
  await expect(reported(first)).rejects.toThrow("114 reported tokens used");
  await expect(reported(second)).rejects.toThrow("114 reported tokens used");
  expect(starts).toBe(2);
});

test("a crossed deadline refuses the first request even with no reported tokens", async () => {
  const budget = createRequestBudget(directory, undefined, Date.now() - 1)!;
  let starts = 0;
  const port = guardReviewRequests(fake([1], () => starts++), budget.file);
  await expect(reported(port)).rejects.toThrow("time limit has expired");
  expect(starts).toBe(0);
});

test("a receipt from a separate process gates later requests in the parent", async () => {
  const budget = createRequestBudget(directory, 100)!;
  const childScript = `
    import { guardReviewRequests, requestBudgetFile } from ${JSON.stringify(fileURLToPath(new URL("./request-budget.ts", import.meta.url)))};
    const provider = { async *stream() { yield { kind: "usage_update", usage: { totalTokens: 112 } }; } };
    for await (const _ of guardReviewRequests(provider, requestBudgetFile(process.env)).stream({}, {})) {}
  `;
  const child = Bun.spawn([process.execPath, "-e", childScript], {
    env: { [REVIEW_REQUEST_BUDGET]: budget.file }, stdout: "ignore", stderr: "pipe",
  });
  expect(await new Response(child.stderr).text()).toBe("");
  expect(await child.exited).toBe(0);
  let starts = 0;
  const parent = guardReviewRequests(fake([1], () => starts++), budget.file);
  await expect(reported(parent)).rejects.toThrow("112 reported tokens used");
  expect(starts).toBe(0);
});

import { expect, test } from "bun:test";
import { registerDom, unregisterDom } from "../test/dom";
import type { AutoReviewStatus } from "../../../../src/acp/session-reviews-contract";

test("Auto panel uses checkpoint facts, unknown usage and only authorized controls", async () => {
  registerDom();
  const { act, createElement } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const { AutoReviewPanel } = await import("./AutoReviewPanel");
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const run: AutoReviewStatus = { binding: { repo: "org/repo", repositoryId: "fixture", viewer: "owner", number: 13,
    reviewId: "review-id", round: 2, baseSha: "b".repeat(40), headSha: "a".repeat(40), sessionId: "session", generation: "g" },
    actions: ["pause", "stop"], state: "running", stage: "dispatching", requests: 16, startedAt: 0, deadline: 120_000,
    elapsedMs: 60_000, remainingMs: 60_000, coverage: { verified: 2, total: 7 } };
  const calls: unknown[][] = [];
  try {
    await act(async () => root.render(createElement(AutoReviewPanel, { sessionId: "session", viewer: "owner",
      busy: false, read: async () => ({ runs: [run, { ...run, binding: { ...run.binding, viewer: "other", number: 21 } }] }),
      actOnRun: async (...args) => { calls.push(args); } })));
    expect(node.textContent).toContain("16 model requests");
    expect(node.textContent).toContain("2/7 verified slices");
    expect(node.textContent).toContain("Token usage unavailable");
    expect(node.textContent).not.toContain("#21");
    expect(node.textContent).not.toContain("Continue");
    const pause = [...node.querySelectorAll("button")].find(button => button.textContent === "Pause");
    await act(async () => pause?.click());
    expect(calls).toEqual([["pause", run.binding]]);
  } finally {
    await act(async () => root.unmount());
    await unregisterDom();
  }
});

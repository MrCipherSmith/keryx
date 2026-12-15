import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { PublicationRequest, PublicationState } from "../../../../src/review/desk-publication-types";
import type { DeskRun, DeskRunSnapshot } from "../../../../src/review/desk-run-types";
import type { ReviewAttemptSummary } from "../../../../src/review/review-entity";
import type { ReviewRunAction, reviewRun as ReviewRun } from "../platform/reviewRuns";
import { registerDom, unregisterDom } from "../test/dom";
import type { SessionReviewLink } from "./sessionReview";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let SessionReviewActivity: typeof import("./SessionReviewActivity").SessionReviewActivity;
let reviewContinueTurn: typeof import("./reviewTurn").reviewContinueTurn;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  ({ SessionReviewActivity } = await import("./SessionReviewActivity"));
  ({ reviewContinueTurn } = await import("./reviewTurn"));
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const key = { repo: "org/project", repositoryId: "RID", viewer: "me", number: 12 };
const link: SessionReviewLink = { id: "run-1", sessionId: "session-1", key, revision: { baseSha: "b".repeat(40), headSha: "a".repeat(40) } };
// A v2 attempt from runs.sqlite that stopped part-way: the card offers Continue review.
const partial: DeskRun = {
  id: "run-1", source: "manual", state: "partial", phase: "Stopped", reason: "Budget reached", sessionId: "session-1",
  baseSha: link.revision.baseSha, headSha: link.revision.headSha, createdAt: "2026-11-20T00:00:00Z",
  startedAt: "2026-11-20T00:00:01Z", finishedAt: "2026-11-20T00:10:00Z", result: null,
};

function harness(accept: boolean, run: DeskRun = partial) {
  const actions: ReviewRunAction[] = [];
  const turns: Array<{ link: SessionReviewLink; note: string }> = [];
  const runCommand = (async (_cwd, _key, action) => {
    actions.push(action);
    return { version: 1, runs: [run] } satisfies DeskRunSnapshot;
  }) as typeof ReviewRun;
  const onContinueTurn = (target: SessionReviewLink, note: string) => {
    turns.push({ link: target, note });
    return accept;
  };
  return { actions, turns, runCommand, onContinueTurn };
}

async function flush() {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
}

async function render(rig: ReturnType<typeof harness>, onActiveChange?: (id: string, active: boolean) => void,
  memory?: import("./SessionReviewActivity").ReviewCardMemory, pinned = false) {
  await act(() => root.render(createElement(SessionReviewActivity, {
    cwd: "/dev/project", links: [link], visible: true, onContinueTurn: rig.onContinueTurn, runCommand: rig.runCommand, onActiveChange,
    memory, pinned, key: pinned ? "pinned" : "timeline",
  })));
  await flush();
}

async function expand() {
  const toggle = host.querySelector<HTMLButtonElement>('.session-review-toggle[aria-expanded="false"]');
  expect(toggle).not.toBeNull();
  await act(() => toggle!.click());
}

async function typeNote(text: string) {
  await expand();
  const field = host.querySelector<HTMLTextAreaElement>(".session-review-item textarea");
  expect(field).not.toBeNull();
  await act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field, text);
    field!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return field!;
}

function continueButton() {
  const button = [...host.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === "Continue review");
  expect(button).not.toBeUndefined();
  return button!;
}

test("a current durable round reports active while the previous partial round remains readable in session history", async () => {
  const initial: ReviewAttemptSummary = {
    ...link.revision, id: "review#1", round: 1, previousRunId: null, source: "session", state: "completed", reviewed: link.revision,
    coverage: "partial", findings: { blocker: 0, major: 0, minor: 0, info: 0 }, verdict: "comment", publication: "pending",
    decision: null, flowId: null, tokens: 1500, awaitingAnswer: false, archived: false, createdAt: "2026-11-20T00:00:00Z",
    finishedAt: "2026-11-20T00:10:00Z",
  };
  const next: ReviewAttemptSummary = { ...initial, id: "review#2", round: 2, headSha: "c".repeat(40),
    state: "running", coverage: null, verdict: null, reviewed: null, findings: null, createdAt: "2026-11-21T00:00:00Z", finishedAt: null };
  const links: SessionReviewLink[] = [initial, next].map(savedRound => ({ ...link, id: savedRound.id, round: savedRound.round,
    createdAt: savedRound.createdAt, revision: { baseSha: savedRound.baseSha, headSha: savedRound.headSha }, savedRound }));
  const active = new Map<string, boolean>();
  const rig = harness(false);
  await act(() => root.render(createElement(SessionReviewActivity, {
    cwd: "/dev/project", links, visible: true, onContinueTurn: rig.onContinueTurn, runCommand: rig.runCommand,
    onActiveChange: (id, value) => active.set(id, value),
  })));
  expect(active).toEqual(new Map([[initial.id, false], [next.id, true]]));
  const summaries = Array.from(host.querySelectorAll(".session-review-item > details > summary"));
  const earlier = summaries.find(item => item.textContent?.includes("Round 1")) as HTMLElement;
  expect(earlier.textContent).toContain("Partial · Earlier round");
  await act(() => earlier.click());
  expect(earlier.parentElement?.textContent).toContain("0 findings recorded");
  expect(summaries.find(item => item.textContent?.includes("Round 2"))?.textContent).not.toContain("Earlier round");
  expect(rig.actions).toEqual([]);
});

test("an attempt settled half way stays live and pinned while its review.json round still runs", async () => {
  // A report registered in the middle of the review settles the attempt as partial; the session is still reviewing.
  const settled: DeskRun = { ...partial, source: "session", round: 1, phase: "Session review", reason: "Reviewed in an agent session; its readiness checklist did not pass." };
  const round: ReviewAttemptSummary = {
    ...link.revision, id: "review#2", round: 2, savedRound: 2, previousRunId: "review#1", source: "session", state: "running", reviewed: null,
    coverage: null, findings: null, verdict: null, publication: null, decision: null, flowId: null, tokens: null, awaitingAnswer: false,
    archived: false, createdAt: "2026-11-20T00:00:00Z", finishedAt: null,
  };
  const show = async (target: SessionReviewLink) => {
    const active = new Map<string, boolean>();
    await act(() => root.render(null));
    await act(() => root.render(createElement(SessionReviewActivity, {
      cwd: "/dev/project", links: [target], visible: true, onContinueTurn: () => true, runCommand: harness(true, settled).runCommand,
      onActiveChange: (id, value) => active.set(id, value), key: JSON.stringify(target),
    })));
    await flush();
    return { active: active.get(target.id), heading: host.querySelector(".session-review-heading")?.textContent ?? "", text: host.textContent ?? "" };
  };
  const live = await show({ ...link, joinedRound: round });
  expect(live.active).toBe(true);
  expect(live.heading).toContain("In progress");
  expect(live.heading).toContain("Round 2");
  expect(live.heading).not.toContain("Partial");
  expect(live.text).not.toContain("Action required");
  // Once the round is finished, or its turn is gone, the attempt speaks for itself again.
  for (const target of [{ ...link, joinedRound: { ...round, state: "completed" as const } }, { ...link, joinedRound: round, joinedInterrupted: true as const }]) {
    const done = await show(target);
    expect(done.heading).toContain("Partial");
  }
  await act(() => root.render(null));
});

test("a session card's publish dialog offers Update review once the pull request moved, for the current round only", async () => {
  const currentHead = "c".repeat(40);
  const finished: DeskRun = { ...partial, source: "session", state: "completed", phase: "Session review", reason: "", publication: "pending",
    result: { reviewed: link.revision, verdict: "request-changes", coverage: "complete", findings: { blocker: 0, major: 1, minor: 0, info: 0 }, report: "Report" } };
  const publishCommand = (async () => ({ version: 1, settings: { inline: false, general: true, keryxTemplate: true, overlay: false,
    verdict: "comment", verdictOverride: "comment", answers: {} }, body: "Draft", inlineCount: 0, questions: [], overlayAvailable: false,
    canSubmit: true, digest: "d".repeat(64), headMoved: { reviewedHead: link.revision.headSha, currentHead } })) as unknown as
    NonNullable<Parameters<typeof SessionReviewActivity>[0]["publishCommand"]>;
  const updates: unknown[] = [];
  const press = async (label: string) => {
    const found = [...document.querySelectorAll<HTMLButtonElement>("button")].filter(node => node.textContent === label).at(-1);
    expect(found).not.toBeUndefined();
    await act(async () => { found!.click(); });
    await flush();
  };
  const show = async (allLinks: SessionReviewLink[]) => {
    await act(() => root.render(null));
    await act(() => root.render(createElement(SessionReviewActivity, {
      cwd: "/dev/project", links: [link], allLinks, visible: true, onContinueTurn: () => true, runCommand: harness(true, finished).runCommand,
      publishCommand, onUpdateReview: async (target, revision, id) => { updates.push([target.id, revision, id]); }, key: String(allLinks.length),
    })));
    await flush();
    await press("Review publication");
    await press("Review publication");
  };
  await show([link]);
  await press("Update review to ccccccc");
  expect(updates).toEqual([[link.id, { baseSha: link.revision.baseSha, headSha: currentHead }, finished.id]]);
  expect(document.querySelector(".dialog")).toBeNull();
  // A later round of the same pull request exists in the session: this card's round is not the one to follow.
  await show([{ ...link, id: "run-2", round: 2, createdAt: "2026-11-21T00:00:00Z", revision: { ...link.revision, headSha: currentHead } },
    { ...link, createdAt: "2026-11-20T00:00:00Z" }]);
  expect(document.querySelector(".review-publish-footer")?.textContent).toContain("Publish as is for");
  expect(document.querySelector(".review-publish-footer")?.textContent).not.toContain("Update review to");
  await act(() => root.render(null));
});

const publishableRun: DeskRun = {
  ...partial, state: "completed", phase: "Session review", reason: "", publication: "pending", round: 1,
  result: { reviewed: link.revision, verdict: "request-changes", coverage: "complete", findings: { blocker: 0, major: 1, minor: 0, info: 0 }, report: "Report" },
};
const draft: PublicationState = {
  version: 1, settings: { inline: false, general: true, keryxTemplate: true, overlay: false, verdict: "comment", verdictOverride: "comment", answers: {} },
  body: "Private draft finding.", inlineCount: 0, questions: [], overlayAvailable: false,
  canSubmit: true, digest: "d".repeat(64),
};
const publicationUrl = "https://github.com/org/project/pull/12#pullrequestreview-101";
const receipt = { ...draft, canSubmit: false, publishedUrl: publicationUrl } satisfies PublicationState;

function publicationReply() {
  let resolve: ((value: PublicationState) => void) | undefined;
  const promise = new Promise<PublicationState>(yes => { resolve = yes; });
  if (!resolve) throw new Error("Publication reply was not initialized");
  return { promise, resolve };
}

function publicationHarness(reply: (request: PublicationRequest) => PublicationState | Promise<PublicationState>) {
  const rig = harness(true, publishableRun);
  let memory: import("./SessionReviewActivity").ReviewCardMemory = new Map();
  let runs = [publishableRun];
  const requests: PublicationRequest[] = [];
  const publishCommand: NonNullable<Parameters<typeof SessionReviewActivity>[0]["publishCommand"]> = async (_cwd, _target, request) => {
    requests.push(request);
    return reply(request);
  };
  const runCommand: typeof ReviewRun = async (_cwd, _target, action) => {
    rig.actions.push(action);
    return { version: 1, runs };
  };
  const show = async (pinned: boolean, target = link) => {
    // Same memory above the two slots; switching keys recreates the card as App does.
    await act(async () => root.render(createElement(SessionReviewActivity, {
      cwd: "/dev/project", links: [target], visible: true, pinned, memory, onContinueTurn: rig.onContinueTurn,
      runCommand, publishCommand, key: pinned ? "pinned" : "timeline",
    })));
  };
  return {
    show, requests, submissions: () => requests.filter(request => request.kind === "submit"),
    setRuns(next: DeskRun[]) { runs = next; },
    async restart() { await act(() => root.render(null)); memory = new Map(); },
    async refreshRun() { await act(async () => { window.dispatchEvent(new Event("focus")); }); },
  };
}

function buttonNamed(scope: ParentNode | undefined, label: string) {
  return [...(scope?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find(button =>
    button.textContent?.trim() === label || button.getAttribute("aria-label") === label);
}

function publicationDialog() {
  return [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(dialog => dialog.querySelector("h2")?.textContent === "Publish to GitHub");
}

async function pressButton(scope: ParentNode | undefined, label: string) {
  const button = buttonNamed(scope, label);
  if (!button || button.disabled) throw new Error(`Expected an enabled ${label} button`);
  await act(async () => { button.click(); });
}

async function openPublication(label = "Review publication", detailsLabel = label) {
  await pressButton(host, label);
  await pressButton(document.querySelector<HTMLElement>(".review-session-overlay") ?? undefined, detailsLabel);
}

test("AC3 a submit remains in flight when the card moves from pinned to timeline", async () => {
  const reply = publicationReply();
  const rig = publicationHarness(request => request.kind === "submit" ? reply.promise : draft);
  await rig.show(true);
  await openPublication();
  await pressButton(publicationDialog(), "Submit review");
  expect(rig.submissions()).toEqual([expect.objectContaining({ id: link.id, digest: draft.digest })]);

  try {
    await rig.show(false);
    const dialog = publicationDialog();
    expect(dialog?.textContent ?? "").toMatch(/Submitting review|Confirm publication/);
    expect(buttonNamed(dialog, "Submit review")?.disabled ?? true).toBe(true);
    expect(rig.requests.map(request => request.kind)).toEqual(["preview", "submit"]);
  } finally {
    await act(async () => { reply.resolve(receipt); });
  }
  expect(publicationDialog()?.textContent).toContain("Review published on GitHub");
});

async function expectPublicationReceipt() {
  const dialog = publicationDialog();
  expect(dialog?.textContent ?? "").toMatch(/Review published on GitHub/i);
  // Do not count the "General comment preview" heading as a verdict.
  const summary = dialog?.textContent?.replace(/general comment preview/gi, "");
  expect(summary).toMatch(/\bcomment(?: only)?\b/i);
  expect(summary).not.toMatch(/request changes/i);
  expect(buttonNamed(dialog, "Submit review")?.disabled ?? true).toBe(true);
  const href = dialog?.querySelector('a[href*="#pullrequestreview-"]')?.getAttribute("href");
  if (href !== undefined) {
    expect(href).toBe(publicationUrl);
  } else {
    const open = spyOn(window, "open").mockReturnValue(null);
    try {
      await pressButton(dialog, "Open published review");
      expect(open.mock.calls.map(([url]) => url)).toEqual([publicationUrl]);
    } finally { open.mockRestore(); }
  }
}

test("AC3 a successful publication keeps its verdict, link and Done through unpinning and is readable again from history", async () => {
  let posted = false;
  const rig = publicationHarness(request => {
    if (request.kind === "submit") {
      posted = true;
      rig.setRuns([{ ...publishableRun, publication: "published", publishedVerdict: "comment" }]);
    }
    return posted ? receipt : draft;
  });
  await rig.show(true);
  await openPublication();
  await pressButton(publicationDialog(), "Submit review");
  expect(publicationDialog()?.textContent).toContain("Review published on GitHub");

  await rig.show(false);
  await expectPublicationReceipt();
  expect(buttonNamed(publicationDialog(), "Done")?.disabled).toBe(false);
  expect(document.activeElement).toBe(buttonNamed(publicationDialog(), "Done"));
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(publicationDialog()).not.toBeUndefined();
  await rig.refreshRun();
  await pressButton(publicationDialog(), "Done");
  expect(publicationDialog()).toBeUndefined();

  await rig.restart();
  await rig.show(false);
  await openPublication("View review result", "View publication");
  await expectPublicationReceipt();
  expect(rig.submissions()).toHaveLength(1);
});

test("AC11 access loss hides publication data and preserves the sign-in outcome after unpinning and refresh", async () => {
  const reason = "GitHub authorization expired";
  const rig = publicationHarness(request => {
    if (request.kind === "submit") throw new Error(`access: ${reason}`);
    return draft;
  });
  await rig.show(true);
  await openPublication();
  expect(publicationDialog()?.textContent).toContain("Private draft finding");
  await pressButton(publicationDialog(), "Submit review");
  await rig.show(false);
  await rig.refreshRun();

  const dialog = publicationDialog();
  expect(dialog?.querySelector('[role="alert"]')?.textContent ?? "").toContain(reason);
  expect(dialog?.textContent).toMatch(/sign in|reconnect/i);
  expect(dialog?.textContent).not.toMatch(/Private draft finding|org\/project|@me|Review verdict/i);
  expect(buttonNamed(dialog, "Open published review")).toBeUndefined();
  expect(buttonNamed(dialog, "Submit review")?.disabled ?? true).toBe(true);
  expect(rig.submissions()).toHaveLength(1);
});

test("a terminal setup refusal is not a sent publication and needs a fresh preview", async () => {
  let submits = 0;
  const rig = publicationHarness(request => {
    if (request.kind === "submit") {
      submits++;
      throw new Error("unavailable: Could not open a private terminal for Review publication.");
    }
    return draft;
  });
  await rig.show(true);
  await openPublication();
  await pressButton(publicationDialog(), "Submit review");
  expect(buttonNamed(publicationDialog(), "Submit review")?.disabled ?? true).toBe(true);
  expect(publicationDialog()?.textContent).not.toContain("Check publication status");
  await pressButton(publicationDialog(), "Refresh preview");
  expect(buttonNamed(publicationDialog(), "Submit review")?.disabled).toBe(false);
  expect(submits).toBe(1);
  await act(() => root.render(null));
});

test("publication access refusal scrubs the expanded session card", async () => {
  const rig = publicationHarness(request => {
    if (request.kind === "submit") throw new Error("access: authorization expired");
    return draft;
  });
  await rig.show(true);
  await expand();
  expect(host.textContent).toContain("Round 1");
  await openPublication();
  await pressButton(publicationDialog(), "Submit review");
  expect(host.textContent).not.toContain("Round 1");
  expect(host.textContent).toContain("authorization expired");
  expect(publicationDialog()?.textContent).not.toContain("Private draft finding");
  await act(() => root.render(null));
});

test("the explicit uncertain receipt flag blocks submission independently of diagnostic wording", async () => {
  const rig = publicationHarness(() => ({ ...draft, canSubmit: false, publicationUncertain: true, blockedReason: "Awaiting verification" }));
  await rig.show(true);
  await openPublication();
  expect(publicationDialog()?.textContent).toContain("Awaiting verification");
  expect(buttonNamed(publicationDialog(), "Submit review")).toBeUndefined();
  expect(buttonNamed(publicationDialog(), "Check publication status")).not.toBeUndefined();
  await act(() => root.render(null));
});

test("AC11 a stale submission requires a fresh preview and explicit resubmission after unpinning", async () => {
  const reason = "The review preview changed. Refresh it before submitting.";
  const refresh = publicationReply();
  const freshDraft = { ...draft, digest: "e".repeat(64), body: "Fresh preview" };
  let stale = false;
  const rig = publicationHarness(request => {
    if (request.kind === "preview") return stale ? refresh.promise : draft;
    if (request.kind === "submit" && request.digest === freshDraft.digest) return receipt;
    stale = true;
    throw new Error(`stale: ${reason}`);
  });
  await rig.show(true);
  await openPublication();
  await pressButton(publicationDialog(), "Submit review");
  await rig.show(false);
  await rig.refreshRun();

  expect(publicationDialog()?.querySelector('[role="alert"]')?.textContent ?? "").toContain(reason);
  expect(buttonNamed(publicationDialog(), "Submit review")?.disabled ?? true).toBe(true);
  await pressButton(publicationDialog(), "Refresh preview");
  expect(rig.requests.at(-1)).toMatchObject({ kind: "preview", id: link.id, refresh: true });
  expect(publicationDialog()?.querySelector('[role="alert"]')?.textContent ?? "").toContain(reason);
  expect(rig.submissions()).toHaveLength(1);
  await act(async () => { refresh.resolve(freshDraft); });
  expect(publicationDialog()?.textContent).toContain(freshDraft.body);
  expect(rig.submissions()).toHaveLength(1);
  await pressButton(publicationDialog(), "Submit review");
  expect(rig.submissions().at(-1)).toMatchObject({ id: link.id, digest: freshDraft.digest });
});

test("AC11 a confirmed refusal cannot reuse the previous authorization", async () => {
  const reason = "GitHub refused the review.";
  const freshDraft = { ...draft, digest: "a".repeat(64) };
  let refused = false;
  const rig = publicationHarness(request => {
    if (request.kind === "preview") return refused ? freshDraft : draft;
    if (request.kind === "submit" && request.digest === freshDraft.digest) return receipt;
    refused = true;
    throw new Error(`permission: ${reason}`);
  });
  await rig.show(true);
  await openPublication();
  await pressButton(publicationDialog(), "Submit review");
  await rig.show(false);
  expect(publicationDialog()?.querySelector('[role="alert"]')?.textContent ?? "").toContain(reason);
  expect(buttonNamed(publicationDialog(), "Submit review")?.disabled ?? true).toBe(true);

  await pressButton(publicationDialog(), "Refresh preview");
  expect(rig.submissions()).toHaveLength(1);
  await pressButton(publicationDialog(), "Submit review");
  expect(rig.submissions().map(request => request.digest)).toEqual([draft.digest, freshDraft.digest]);
});

test("AC9 an unknown submit stays read-only across card movement and restart until a receipt is verified", async () => {
  const reason = "A previous submission has an unknown result. Check the pull request before sending another review.";
  let submitted = false;
  let verified = false;
  let interrupted = true;
  const rig = publicationHarness(request => {
    if (request.kind === "submit") {
      submitted = true;
      throw new Error("Timed out while submitting the review");
    }
    if (!submitted) return { ...draft, headMoved: { reviewedHead: link.revision.headSha, currentHead: "c".repeat(40) } };
    if (verified) return { ...receipt, publishedVerdict: "comment" };
    if (interrupted) return draft; // An ordinary preview is not proof of the outcome.
    return { ...draft, blockedReason: reason, canSubmit: false };
  });
  await rig.show(true);
  await openPublication();
  await pressButton(publicationDialog(), "Publish as is for aaaaaaa");
  await rig.show(false);
  await rig.refreshRun();
  await pressButton(publicationDialog(), "Check publication status");
  expect(publicationDialog()?.querySelector('[role="alert"]')?.textContent).toContain("Timed out");
  expect(Array.from(publicationDialog()?.querySelectorAll("button") ?? [], button => button.textContent)).toEqual(["Check publication status", "Close"]);
  expect(rig.requests.at(-1)).toEqual({ kind: "preview", id: link.id, refresh: true });

  interrupted = false;
  await rig.restart();
  await rig.show(false);
  await openPublication();
  expect(publicationDialog()?.querySelector('[role="alert"]')?.textContent).toContain(reason);
  expect(buttonNamed(publicationDialog(), "Submit review")).toBeUndefined();
  verified = true;
  await pressButton(publicationDialog(), "Check publication status");
  await expectPublicationReceipt();
  expect(rig.requests.map(request => request.kind)).toEqual(["preview", "submit", "preview", "preview", "preview"]);
});

test("AC3 a late submit response for the pinned attempt cannot replace a different attempt's preview", async () => {
  const oldSubmit = publicationReply();
  const next = { ...link, id: "run-2", round: 2 };
  const nextDraft = { ...draft, body: "Draft for attempt two", digest: "f".repeat(64) };
  const rig = publicationHarness(request => request.id === next.id ? nextDraft : request.kind === "submit" ? oldSubmit.promise : draft);
  rig.setRuns([publishableRun, { ...publishableRun, id: next.id, round: next.round }]);
  await rig.show(true);
  await openPublication();
  await pressButton(publicationDialog(), "Submit review");
  expect(rig.submissions()).toEqual([expect.objectContaining({ id: link.id })]);
  await rig.show(false, next);
  await openPublication();
  expect(rig.requests.at(-1)).toMatchObject({ kind: "preview", id: next.id });
  await act(async () => { oldSubmit.resolve(receipt); });

  expect(publicationDialog()?.textContent).toContain(nextDraft.body);
  expect(publicationDialog()?.textContent).not.toContain("Review published on GitHub");
  expect(buttonNamed(publicationDialog(), "Submit review")?.disabled).toBe(false);
  expect(rig.submissions()).toHaveLength(1);
});

test("AC7 Continue review sends the continue turn into the shown session and no review_run continue", async () => {
  const rig = harness(true);
  await render(rig);
  const field = await typeNote("Look at the migration again.");
  await act(async () => {
    continueButton().click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await flush();
  expect(rig.turns).toEqual([{ link, note: "Look at the migration again." }]);
  expect(rig.actions.every(action => action.kind === "status")).toBe(true);
  expect(rig.actions.some(action => action.kind === "continue")).toBe(false);
  expect(field.value).toBe("");
  expect(host.querySelector('.session-review-item [role="alert"]')).toBeNull();
  // The App sends exactly this text: the review id and `keryx review state show`, then the note.
  const sent = rig.turns[0]!.link;
  const text = reviewContinueTurn({ key: sent.key, note: rig.turns[0]!.note, attemptId: sent.id, revision: sent.revision, sessionId: sent.sessionId });
  expect(text).toContain("(review org-project-12-me)");
  expect(text).toContain("keryx review state show --review org-project-12-me");
  expect(text).toContain("If `state show` reports no review, run `keryx review state open --pr https://github.com/org/project/pull/12");
  expect(text).toContain("continue the earlier Desktop attempt run-1");
  expect(text.endsWith("\nLook at the migration again.")).toBe(true);
});

test("AC8 a busy session refuses the continue turn: no turn, no detached continue, the reason shows and the note stays", async () => {
  await act(() => root.render(null));
  const rig = harness(false);
  await render(rig);
  const field = await typeNote("Check the API contract.");
  await act(async () => {
    continueButton().click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  await flush();
  expect(rig.turns).toHaveLength(1);
  expect(rig.actions.some(action => action.kind === "continue")).toBe(false);
  expect(host.querySelector('.session-review-item [role="alert"]')?.textContent).toContain("The session is running a turn. Send the review when it finishes.");
  expect(field.value).toBe("Check the API contract.");
  expect(continueButton().disabled).toBe(false);
});

test("a round's card is compact by default: round, verdict and findings, with details behind a toggle", async () => {
  await act(() => root.render(null));
  const reviewed: DeskRun = { ...partial, state: "completed", round: 2, result: { reviewed: link.revision, verdict: "request-changes",
    coverage: "complete", findingsKnown: true, findings: { blocker: 0, major: 2, minor: 1, info: 0 }, report: "# Report" } };
  const reports: Array<[string, boolean]> = [];
  await render(harness(true, reviewed), (id, active) => reports.push([id, active]));
  expect(host.querySelector(".session-review-summary")?.textContent).toContain("Round 2 · verdict request-changes · 2 major, 1 minor");
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Review #12 Completed");
  expect(host.querySelector(".session-review-state")?.getAttribute("data-tone")).toBe("ok");
  expect(host.querySelector(".review-plan-summary")).toBeNull();
  expect(host.querySelector(".review-session-outcome")).toBeNull();
  const toggle = host.querySelector<HTMLButtonElement>('.session-review-toggle[aria-expanded="false"]')!;
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  await act(() => toggle.click());
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(toggle.getAttribute("title")).toBe("Hide details");
  expect(host.querySelector(".review-plan-summary")).not.toBeNull();
  expect(host.querySelector(".review-session-outcome")).not.toBeNull();
  // A finished round reports itself inactive: its card belongs in the timeline.
  expect(reports).toEqual([["run-1", false]]);
});

test("the newest round stays pinned while it needs the user: a pending publication, a paused session review, a round to continue", async () => {
  const { reviewCardPinned, compactSummary } = await import("./SessionReviewActivity");
  const result = { reviewed: link.revision, verdict: "comment", coverage: "complete" as const, findingsKnown: true,
    findings: { blocker: 0, major: 0, minor: 2, info: 5 }, report: "# Report" };
  const finished: DeskRun = { ...partial, source: "session", state: "completed", result, publication: "pending" };
  expect(reviewCardPinned(finished, true, true)).toBe(true);
  // Published or skipped, the round is history; so is an earlier round that was never published.
  expect(reviewCardPinned({ ...finished, publication: "published" }, true, true)).toBe(false);
  expect(reviewCardPinned({ ...finished, publication: "skipped" }, true, true)).toBe(false);
  expect(reviewCardPinned(finished, false, true)).toBe(false);
  // A session review whose turn ended before ingest is settled as partial with no result: the session resumes it.
  const draft: DeskRun = { ...partial, source: "session", phase: "Session review paused", result: null };
  expect(reviewCardPinned(draft, true, false)).toBe(true);
  expect(reviewCardPinned(draft, false, false)).toBe(false);
  expect(reviewCardPinned({ ...draft, decision: { action: "close", reason: "Abandoned", at: "2026-11-20T00:20:00Z" } } as DeskRun, true, false)).toBe(false);
  // A stopped worker attempt pins only where Continue is offered.
  expect(reviewCardPinned(partial, true, true)).toBe(true);
  expect(reviewCardPinned(partial, true, false)).toBe(false);
  // The compact line carries the tokens the round reported.
  const withUsage: DeskRun = { ...finished, usage: { total: { totalTokens: 1204112 }, coordinator: {}, reviewers: [], partial: true } };
  expect(compactSummary(withUsage)).toBe("Round 1 · verdict comment · 2 minor, 5 info · 1,204,112 tokens");
});

test("a running round reports itself active, so the caller pins its card above the composer", async () => {
  await act(() => root.render(null));
  const reports: Array<[string, boolean]> = [];
  await render(harness(true, { ...partial, state: "running", finishedAt: null }), (id, active) => reports.push([id, active]));
  expect(reports).toEqual([["run-1", true]]);
  expect(host.querySelector(".session-review-state")?.getAttribute("data-tone")).toBe("active");
});

test("a card moving from the pinned slot to the timeline keeps its expansion and unsent note", async () => {
  await act(() => root.render(null));
  const memory: import("./SessionReviewActivity").ReviewCardMemory = new Map();
  const rig = harness(true);
  await render(rig, undefined, memory, true);
  await typeNote("Half-written note");
  // The round finished: the caller now renders the card in the timeline, a new tree.
  await render(rig, undefined, memory, false);
  const toggle = host.querySelector<HTMLButtonElement>('.session-review-toggle[aria-expanded="true"]');
  expect(toggle?.getAttribute("aria-expanded")).toBe("true");
  expect(host.querySelector<HTMLTextAreaElement>(".session-review-item textarea")?.value).toBe("Half-written note");
});

test("a pinned round whose attempt can no longer be found reports itself inactive, so it leaves the pinned slot", async () => {
  await act(() => root.render(null));
  const reports: Array<[string, boolean]> = [];
  const rig = harness(true);
  rig.runCommand = (async () => ({ version: 1, runs: [] })) as typeof ReviewRun;
  await render(rig, (id, active) => reports.push([id, active]));
  expect(reports).toEqual([["run-1", false]]);
});

test("a click on the card header toggles it like the Plan card; a click on a header button does not", async () => {
  await act(() => root.render(null));
  await render(harness(true));
  const header = host.querySelector<HTMLElement>(".session-review-item > header")!;
  const toggle = () => host.querySelector<HTMLButtonElement>(".session-review-toggle")!;
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  await act(() => header.querySelector("strong")!.click());
  expect(toggle().getAttribute("aria-expanded")).toBe("true");
  await act(() => header.querySelector("strong")!.click());
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  await act(() => header.querySelector<HTMLButtonElement>(".review-icon-action:not(.session-review-toggle)")!.click());
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
});

test("the expanded card names the review it follows and opens it on the Reviews tab", async () => {
  await act(() => root.render(null));
  const rig = harness(true);
  const opened: Array<typeof key> = [];
  await act(() => root.render(createElement(SessionReviewActivity, {
    cwd: "/dev/project", links: [link], visible: true, onContinueTurn: rig.onContinueTurn, runCommand: rig.runCommand,
    onOpenInReviews: (target: typeof key) => opened.push(target), key: "facts",
  })));
  await flush();
  await act(() => host.querySelector<HTMLButtonElement>('.session-review-toggle[aria-expanded="false"]')!.click());
  const facts = host.querySelector(".session-review-facts")!;
  expect(facts.textContent).toContain("org/project #12");
  expect(facts.textContent).toContain("run-1");
  expect(facts.textContent).toContain("bbbbbbb → aaaaaaa");
  expect(facts.textContent).toContain("Stopped");
  await act(() => facts.querySelector<HTMLButtonElement>('[aria-label="Open review of pull request #12 in Reviews"]')!.click());
  expect(opened).toEqual([key]);
});

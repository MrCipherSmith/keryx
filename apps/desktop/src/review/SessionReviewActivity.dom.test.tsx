import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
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

test("a session card's publish dialog offers Catch up round once the pull request moved, for the current round only", async () => {
  const currentHead = "c".repeat(40);
  const finished: DeskRun = { ...partial, source: "session", state: "completed", phase: "Session review", reason: "", publication: "pending",
    result: { reviewed: link.revision, verdict: "request-changes", coverage: "complete", findings: { blocker: 0, major: 1, minor: 0, info: 0 }, report: "Report" } };
  const publishCommand = (async () => ({ version: 1, settings: { inline: false, general: true, keryxTemplate: true, overlay: false,
    verdict: "comment", verdictOverride: "comment", answers: {} }, body: "Draft", inlineCount: 0, questions: [], overlayAvailable: false,
    canSubmit: true, digest: "d".repeat(64), headMoved: { reviewedHead: link.revision.headSha, currentHead }, catchUp: { headSha: currentHead } })) as unknown as
    NonNullable<Parameters<typeof SessionReviewActivity>[0]["publishCommand"]>;
  const catchUps: unknown[] = [];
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
      publishCommand, onCatchUp: async (target, revision, id) => { catchUps.push([target.id, revision, id]); }, key: String(allLinks.length),
    })));
    await flush();
    await press("Review publication");
    await press("Review publication");
  };
  await show([link]);
  await press("Catch up round to ccccccc");
  // The card has not read the pull request's range (this CLI gives none), so the runner reads it.
  expect(catchUps).toEqual([[link.id, undefined, finished.id]]);
  expect(document.querySelector(".dialog")).toBeNull();
  // A later round of the same pull request exists in the session: this card's round is not the one to follow.
  await show([{ ...link, id: "run-2", round: 2, createdAt: "2026-11-21T00:00:00Z", revision: { ...link.revision, headSha: currentHead } },
    { ...link, createdAt: "2026-11-20T00:00:00Z" }]);
  expect(document.querySelector(".review-publish-footer")?.textContent).toContain("Publish as is for");
  expect(document.querySelector(".review-publish-footer")?.textContent).not.toContain("Catch up round to");
  await act(() => root.render(null));
});

/** A session round's first pass on `link`'s head whose pull request is now at `prHead`; `next` joins the runs once caught up. */
function roundRig(prHead: string, extra: Partial<DeskRun> = {}, prBase = link.revision.baseSha) {
  const first: DeskRun = { ...partial, source: "session", state: "completed", phase: "Session review", reason: "", reviewId: "rev", round: 1,
    publication: "pending", result: { reviewed: link.revision, verdict: "comment", coverage: "complete", findings: { blocker: 0, major: 0, minor: 1, info: 0 }, report: "Report" }, ...extra };
  const next: DeskRun = { ...first, id: "run-2", headSha: prHead, pass: 2, state: "running", phase: "Session review", result: null,
    publication: undefined, createdAt: "2026-11-21T00:00:00Z" };
  let runs: DeskRun[] = [first];
  const actions: ReviewRunAction[] = [];
  const runCommand = (async (_cwd, _key, action) => {
    actions.push(action);
    const plain = action.kind === "status" && !action.activityId && !action.id;
    return { version: 1, runs, ...(plain && { review: { number: key.number, baseSha: prBase, headSha: prHead, open: true } }) } satisfies DeskRunSnapshot;
  }) as typeof ReviewRun;
  const sent: unknown[] = [];
  const onCatchUp = async (target: SessionReviewLink, revision: unknown, id: string) => {
    sent.push([target.sessionId, revision, id]);
    runs = [next, first];
  };
  const newRounds: unknown[] = [];
  const onNewRound = async (target: SessionReviewLink, revision: unknown, id: string) => { newRounds.push([target.sessionId, revision, id]); };
  return { first, next, actions, runCommand, onCatchUp, onNewRound, sent, newRounds };
}

async function showRound(rig: ReturnType<typeof roundRig>) {
  await act(() => root.render(null));
  await act(() => root.render(createElement(SessionReviewActivity, {
    cwd: "/dev/project", links: [link], visible: true, onContinueTurn: () => true, runCommand: rig.runCommand,
    onCatchUp: rig.onCatchUp, onNewRound: rig.onNewRound, key: JSON.stringify(rig.first),
  })));
  await flush();
}

const buttonNamed = (text: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === text);

test("AC8 Catch up to <sha> on a session round sends a continuation turn to the same session; no background attempt; the card shows the new pass", async () => {
  const head = "c".repeat(40);
  const rig = roundRig(head);
  await showRound(rig);
  expect(host.querySelector(".session-review-summary")?.textContent).toContain("Round 1");
  const catchUp = buttonNamed("Catch up to ccccccc");
  expect(catchUp).not.toBeUndefined();
  expect(buttonNamed("New round")).toBeUndefined();
  await act(async () => { catchUp!.click(); });
  await flush();
  // The card asks the app's runner for the pass on the range it read; the runner sends the session turn (App,
  // review/updateRound.ts catchUpPlan): the card itself starts nothing.
  expect(rig.sent).toEqual([[link.sessionId, { baseSha: link.revision.baseSha, headSha: head }, rig.first.id]]);
  expect(rig.actions.every(action => action.kind === "status")).toBe(true);
  // The card follows the round: its new pass, «Round 1 · pass 2 · <head>».
  expect(host.querySelector(".session-review-summary")?.textContent).toContain("Round 1 · pass 2 · ccccccc");
  expect(host.querySelector(".session-review-heading")?.textContent).toContain("In progress");
  expect(buttonNamed("Catch up to ccccccc")).toBeUndefined();
  await act(() => root.render(null));
});

test("a base-only move offers no catch-up; a published round answered by a new head offers New round instead", async () => {
  await showRound(roundRig(link.revision.headSha, {}, "e".repeat(40)));
  expect(buttonNamed("Catch up to aaaaaaa")).toBeUndefined();
  expect(host.textContent).not.toContain("Catch up to");
  const head = "c".repeat(40);
  const rig = roundRig(head, { publication: "published" });
  await showRound(rig);
  expect(host.textContent).not.toContain("Catch up to");
  await act(async () => { buttonNamed("New round")!.click(); });
  await flush();
  expect(rig.newRounds).toEqual([[link.sessionId, { baseSha: link.revision.baseSha, headSha: head }, rig.first.id]]);
  expect(rig.sent).toEqual([]);
  // Published on the current head: the round waits on the author and offers neither.
  await showRound(roundRig(link.revision.headSha, { publication: "published" }));
  expect(buttonNamed("New round")).toBeUndefined();
  expect(host.textContent).not.toContain("Catch up to");
  await act(() => root.render(null));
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

// Review control (stage 2): Stop, Continue and Restart for a review that runs as turns in a session.
const sessionRunning: DeskRun = { ...partial, source: "session", state: "running", phase: "Session review", reason: "", finishedAt: null };
const sessionPaused: DeskRun = { ...partial, source: "session", phase: "Session review paused", reason: "", result: null };

function buttonLabelled(label: string, scope: ParentNode = document) {
  return [...scope.querySelectorAll<HTMLButtonElement>("button")].find(item => item.textContent === label || item.getAttribute("aria-label") === label);
}

async function renderControls(run: DeskRun, controls: {
  stops?: string[]; restarts?: Array<[string, unknown]>; turns?: Array<{ link: SessionReviewLink; note: string }>; target?: SessionReviewLink;
}) {
  await act(() => root.render(null));
  const rig = harness(true, run);
  await act(() => root.render(createElement(SessionReviewActivity, {
    cwd: "/dev/project", links: [controls.target ?? link], visible: true, runCommand: rig.runCommand, key: JSON.stringify(run),
    onContinueTurn: (target, note) => { controls.turns?.push({ link: target, note }); return true; },
    onStopSession: async sessionId => { controls.stops?.push(sessionId); },
    onRestartReview: async (target, options) => { controls.restarts?.push([target.id, options]); },
  })));
  await flush();
  return rig;
}

test("Stop on a running session round cancels that session's turn, never desk-run cancel", async () => {
  const stops: string[] = [];
  const rig = await renderControls(sessionRunning, { stops });
  const stop = buttonLabelled("Stop review #12", host);
  expect(stop).not.toBeUndefined();
  await act(async () => { stop!.click(); });
  await flush();
  expect(stops).toEqual(["session-1"]);
  expect(rig.actions.some(action => action.kind === "cancel")).toBe(false);
  // Nothing to restart while it runs.
  expect(buttonLabelled("Restart review", host)).toBeUndefined();
});

test("a paused session round offers Continue on its card, marked Action required, and the turn goes to the session", async () => {
  const turns: Array<{ link: SessionReviewLink; note: string }> = [];
  const rig = await renderControls(sessionPaused, { turns });
  expect(host.textContent).toContain("Action required");
  expect(host.textContent).toContain("This round is paused.");
  expect(buttonLabelled("Stop review #12", host)).toBeUndefined();
  // Offered without expanding the card.
  const button = buttonLabelled("Continue review", host);
  expect(button).not.toBeUndefined();
  await act(async () => { button!.click(); });
  await flush();
  expect(turns).toEqual([{ link, note: "" }]);
  expect(rig.actions.some(action => action.kind === "continue")).toBe(false);
});

test("an abandoned or published session round offers neither Continue nor Restart", async () => {
  for (const run of [{ ...sessionPaused, state: "skipped" as const, phase: "Session review abandoned" },
    { ...sessionPaused, state: "completed" as const, publication: "published" as const,
      result: { reviewed: link.revision, verdict: "comment", coverage: "complete" as const, findings: { blocker: 0, major: 0, minor: 0, info: 0 }, report: "" } }]) {
    await renderControls(run, {});
    expect(buttonLabelled("Continue review", host)).toBeUndefined();
    expect(buttonLabelled("Restart review", host)).toBeUndefined();
  }
});

test("Restart asks first that the current round will be abandoned, then restarts with the round's settings", async () => {
  const restarts: Array<[string, unknown]> = [];
  const options: DeskRun["options"] = { mode: "auto", adaptive: true, modelPools: { strong: [], middle: [], light: [] } };
  await renderControls({ ...sessionPaused, options }, { restarts });
  await act(async () => { buttonLabelled("Restart review", host)!.click(); });
  const dialog = document.querySelector('[role="dialog"]');
  expect(dialog?.textContent).toContain("abandons the current round");
  expect(restarts).toEqual([]);
  // Cancel sends nothing.
  await act(async () => { buttonLabelled("Cancel", dialog!)!.click(); });
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(restarts).toEqual([]);
  await act(async () => { buttonLabelled("Restart review", host)!.click(); });
  await act(async () => { buttonLabelled("Abandon round and restart", document.querySelector('[role="dialog"]')!)!.click(); });
  await flush();
  expect(restarts).toEqual([["run-1", options]]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

test("a saved review.json round: Stop while it runs, Continue and Restart once paused, with the round's own target", async () => {
  const saved: ReviewAttemptSummary = {
    ...link.revision, id: "org-project-12-me#3", round: 3, savedRound: 3, previousRunId: null, source: "session", state: "running",
    sessionId: "session-1", reviewed: null, coverage: null, findings: null, verdict: null, publication: null, decision: null, flowId: null,
    tokens: null, awaitingAnswer: false, archived: false, createdAt: new Date().toISOString(), finishedAt: null, sessionBudget: {},
  };
  const target: SessionReviewLink = { ...link, id: saved.id, round: 3, savedRound: saved };
  const stops: string[] = [];
  await renderControls(partial, { stops, target });
  await act(async () => { buttonLabelled("Stop review #12", host)!.click(); });
  await flush();
  expect(stops).toEqual(["session-1"]);

  const turns: Array<{ link: SessionReviewLink; note: string }> = [];
  const restarts: Array<[string, unknown]> = [];
  const paused = { ...target, savedRound: { ...saved, state: "cancelled" as const } };
  await renderControls(partial, { turns, restarts, target: paused });
  expect(host.textContent).toContain("Paused");
  expect(host.textContent).toContain("Action required");
  expect(buttonLabelled("Stop review #12", host)).toBeUndefined();
  await act(async () => { buttonLabelled("Continue review", host)!.click(); });
  await flush();
  expect(turns).toEqual([{ link: paused, note: "" }]);
  await act(async () => { buttonLabelled("Restart review", host)!.click(); });
  await act(async () => { buttonLabelled("Abandon round and restart", document.querySelector('[role="dialog"]')!)!.click(); });
  await flush();
  expect(restarts).toEqual([[saved.id, undefined]]);
  await act(() => root.render(null));
});

test("Restart shows the round limit; once the PR round reached it, it allows one more round and passes it in the settings", async () => {
  const settings: DeskRun["options"] = { mode: "manual", adaptive: false, maxRounds: 3, modelPools: { strong: [], middle: [], light: [] } };
  const saved = {
    ...link.revision, id: "org-project-12-me#4", round: 4, savedRound: 4, previousRunId: null, source: "session", state: "cancelled",
    sessionId: "session-1", reviewed: null, coverage: null, findings: null, verdict: null, publication: null, decision: null, flowId: null,
    tokens: null, awaitingAnswer: false, archived: false, createdAt: new Date().toISOString(), finishedAt: null, sessionBudget: {},
    settings, prRound: 3,
  } as ReviewAttemptSummary;
  const target: SessionReviewLink = { ...link, id: saved.id, round: 4, savedRound: saved };
  const restarts: Array<[string, unknown]> = [];
  await renderControls(partial, { restarts, target });
  await act(async () => { buttonLabelled("Restart review", host)!.click(); });
  const dialog = document.querySelector('[role="dialog"]')!;
  const input = dialog.querySelector<HTMLInputElement>("input")!;
  expect(input.value).toBe("4");
  expect(dialog.textContent).toContain("Allow one more round: round 3 reached the limit of 3.");
  await act(async () => { buttonLabelled("Abandon round and restart", dialog)!.click(); });
  await flush();
  expect(restarts).toEqual([[saved.id, { ...settings, maxRounds: 4 }]]);

  // Without a PR round from the CLI, the saved limit is offered as it is.
  restarts.length = 0;
  const unknownRound = { ...target, savedRound: { ...saved, prRound: undefined } };
  await renderControls(partial, { restarts, target: unknownRound });
  await act(async () => { buttonLabelled("Restart review", host)!.click(); });
  const second = document.querySelector('[role="dialog"]')!;
  expect(second.querySelector<HTMLInputElement>("input")!.value).toBe("3");
  expect(second.textContent).not.toContain("Allow one more round");
  await act(async () => { buttonLabelled("Abandon round and restart", second)!.click(); });
  await flush();
  expect(restarts).toEqual([[saved.id, settings]]);
  await act(() => root.render(null));
});

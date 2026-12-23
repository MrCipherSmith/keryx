import assert from "node:assert/strict";
import type { ReviewSummary } from "../../../../src/review/review-entity";
import { registerDom, unregisterDom } from "./dom";

// "Fix findings" over the App wiring: pressed in a Review panel of the Reviews tab, it opens the PR's bound
// session (a new bound one when none exists) with the findings prompt in the composer, not sent, and the one
// flow package that then appears is offered on the PR's work row as "Link Flow #<id>" and linked only on Link —
// the Create Flow path. On a PR that already has a Flow (a bound session's flow flag, or the Flow's prUrl) it opens that
// Flow's session (the bound one, else a new one working on the Flow) with a fix-round prompt for that Flow, not sent,
// and expects no link. Runs in its own process like app-work-row.fixture.tsx: the production backend caches its
// first host connection.
registerDom();
const { mockIPC, mockWindows, clearMocks } = await import("@tauri-apps/api/mocks");
const { emit } = await import("@tauri-apps/api/event");
const cwd = "/dev/fix-findings";
const pr = (number: number) => `https://github.com/org/project/pull/${number}`;
const prSubjectOf = (number: number) => ({ kind: "pr", repo: "org/project", number, url: pr(number) });
let flowDirs = ["500-existing", "520-pr-sixteen", "525-dropped-sixteen", "526-dropped-fourteen"];
/**
 * Flow #520 names PR #16 by its prUrl. So does #525, closed and updated later: closing stamps `updatedAt`. PR #14 is named
 * by the closed #526 only. The others name no PR.
 */
const flowPr: Record<string, string> = { "520-pr-sixteen": pr(16), "525-dropped-sixteen": pr(16), "526-dropped-fourteen": pr(14) };
const closedDirs = new Set(["525-dropped-sixteen", "526-dropped-fourteen"]);
const flagWrites: Array<{ sessionId: string; flow?: string; subject?: number }> = [];
const calls: string[] = [];
const sentPrompts: Array<{ id: number; sessionId: string; prompt: { type: string; text: string }[]; _meta?: { keryx?: { managedReview?: unknown } } }> = [];
let created = 0;
type Stored = { sessionId: string; cwd: string; title: string; updatedAt: string; _meta: { keryx: Record<string, unknown> } };
const stored = new Map<string, Stored>([
  ["pr12-session", { sessionId: "pr12-session", cwd, title: "Work on #12", updatedAt: "2026-11-20T00:00:03Z", _meta: { keryx: { subject: prSubjectOf(12) } } }],
]);
const card = (number: number) => ({ number, title: "PR " + number, url: pr(number), state: "open" as const, draft: false, author: "Me",
  assignees: [], reviewers: [], decision: null, ci: "passed" as const, headSha: (number === 16 ? "c" : "a").repeat(40), baseSha: "b".repeat(40), updatedAt: "2026-11-19T00:00:00Z" });
const time = "2026-11-19T00:00:00Z";
/** The viewer's own PR, reviewed in round 1 with open findings. */
function review(number: number): ReviewSummary {
  const reviewed = { baseSha: "b".repeat(40), headSha: "a".repeat(40) };
  const findings = { blocker: 1, major: 1, minor: 0, info: 2 };
  return { id: "review-" + number, number, card: card(number), state: "ready", freshness: { kind: "current" }, onHeadMove: "ask", closedAt: null,
    rounds: [{ number: 1, baseSha: reviewed.baseSha, headSha: reviewed.headSha, previousRunId: null, attempts: [{ id: "run-" + number, round: 1,
      previousRunId: null, state: "completed", source: "manual", baseSha: reviewed.baseSha, headSha: reviewed.headSha, reviewed, coverage: "complete",
      findings, verdict: null, publication: null, decision: null, flowId: null, tokens: null, awaitingAnswer: false, archived: false,
      createdAt: time, finishedAt: time }] }],
    latestRound: 1, reviewed, archived: false, findings, publication: null, source: "manual", flowId: null, tokens: null };
}
const reviews = [review(12), review(14), review(16)];

mockWindows("fix-findings");
mockIPC(async (cmd, args) => {
  switch (cmd) {
    case "window_initial_cwd": return cwd;
    case "settings_get": return { recentProjects: [] };
    case "projects_state": return [];
    case "flows_list": return flowDirs.map(dir => ({ id: dir.slice(0, 3), idValid: true, dir, title: "Flow " + dir, prUrl: flowPr[dir] ?? null,
      ...(closedDirs.has(dir) ? { status: "closed", updatedAt: "2026-12-02T00:00:00Z" } : { status: "initializing", updatedAt: "2026-12-01T00:00:00Z" }) }));
    case "acp_start": return { keryxPath: "/fixture/keryx" };
    case "version_check": return { ok: true };
    case "github_accounts": {
      const request = args as { action: string };
      if (request.action === "list") return { accounts: [{ login: "me", active: true }] };
      return { eligible: true, configured: true, login: "me" };
    }
    case "acp_send": {
      const { method, id, params } = JSON.parse(String((args as { message: string }).message));
      calls.push(method);
      let result: unknown;
      if (method === "session/prompt") {
        sentPrompts.push({ id, ...params });
        // The owner is allowed to switch sessions before the fixture delivers the reply.
        return;
      } else if (method === "_keryx/session_flags") {
        const { sessionId, cwd: _cwd, ...change } = params as { sessionId: string; cwd: string; flow?: string; subject?: { number: number } };
        flagWrites.push({ sessionId, ...(change.flow ? { flow: change.flow } : {}), ...(change.subject ? { subject: change.subject.number } : {}) });
        const entry = stored.get(sessionId);
        // keryx stores a new session only after its first turn: until then it refuses the flags.
        if (!entry) throw new Error("no session " + sessionId);
        entry._meta.keryx = { ...entry._meta.keryx, ...change };
        result = entry._meta.keryx;
      } else {
        result = method === "initialize" ? { agentInfo: { version: "1.0.0" }, _meta: { keryx: { profile: "shell", liveSessions: true } } }
          : method === "session/new" ? { sessionId: "fresh-" + ++created }
          : method === "session/list" ? { sessions: [...stored.values()] } : { sessions: [] };
      }
      await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id, result }));
      return;
    }
    case "review_board":
      if ((args as { reviewsOnly?: boolean }).reviewsOnly) return { version: 1, repo: "org/project", repositories: ["org/project"], repositoryId: "RID",
        viewer: "me", fetchedAt: time, reviews, warnings: [] };
      return { version: 1, repo: "org/project", repositories: ["org/project"], repositoryId: "RID", viewer: "me", fetchedAt: time,
        warnings: [], cards: [card(12), card(14), card(16)] };
    case "review_run": return { version: 1, runs: [] };
    case "review_watcher": return { version: 1, state: "disabled", events: [] };
    // No text from the assistant chat waits for this project view (flow 541).
    case "assistant_take_delivery": return null;
    default: return null;
  }
}, { shouldMockEvents: true });

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { App } = await import("../App");
const { ToastProvider } = await import("../components/Toasts");
const { fixFindingsPrompt, fixFindingsTarget } = await import("../reviews/model");
const host = document.createElement("div");
document.body.append(host);
const root = createRoot(host);
const key = { repo: "org/project", repositoryId: "RID", viewer: "me" };
const promptFor = (item: ReviewSummary, flow?: { id: string; dir: string }) => {
  const target = fixFindingsTarget(item, key.viewer);
  assert.ok(target, `Review #${item.number} is eligible for Fix findings`);
  return fixFindingsPrompt(item, key, target, flow);
};
const shownComposer = () => [...host.querySelectorAll<HTMLTextAreaElement>('textarea[aria-label="Message keryx"]')].find(t => !t.closest("[hidden]"));
const queueEditor = () => host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Queued message 1"]');
function type(area: HTMLTextAreaElement, text: string) {
  return React.act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function waitFor(what: string, ok: () => boolean, ms = 2000) {
  const deadline = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for: ${what} (composer: ${JSON.stringify(shownComposer()?.value)}, last calls: ${calls.slice(-6).join(", ")})`);
    await React.act(async () => { await new Promise(resolve => setTimeout(resolve, 10)); });
  }
}
/** The board modal (Stage 4): the full Pull requests board over the window. */
const boardModal = () => host.querySelector<HTMLElement>(".overlay.github-board-modal");
async function closeBoard() {
  const close = boardModal()?.querySelector<HTMLButtonElement>(".github-board-modal-close");
  if (close) await React.act(() => close.click());
  assert.equal(boardModal(), null, "The board modal closes");
}
async function go(label: string) {
  // The board modal covers the menu: a scenario that moves on to a module leaves the board first.
  await closeBoard();
  const button = [...host.querySelectorAll<HTMLButtonElement>("main nav button")].find(b => b.textContent?.startsWith(label));
  assert.ok(button, "Missing project view " + label);
  await React.act(() => button.click());
  await waitFor(label + " is the current view", () => button.getAttribute("aria-current") === "page");
}
/** Opens the full Pull requests board (Stage 4: it left the menu): the GitHub rail button, Pull requests, then Expand. */
async function openBoard(title: "Pull requests") {
  if (boardModal()?.querySelector("h2")?.textContent === title) return;
  await closeBoard();
  const github = () => host.querySelector<HTMLButtonElement>('.side-group-rail button[aria-label^="GitHub"]');
  await waitFor("the GitHub rail button (GitHub connected)", () => !!github());
  if (github()!.getAttribute("aria-pressed") !== "true") await React.act(() => github()!.click());
  const tab = [...host.querySelectorAll<HTMLButtonElement>('.side-panel [role="tab"]')].find(b => b.textContent === title);
  assert.ok(tab, "The GitHub group offers " + title);
  if (tab.getAttribute("aria-selected") !== "true") await React.act(() => tab.click());
  const expand = [...host.querySelectorAll<HTMLButtonElement>(".side-panel button")].find(b => b.textContent?.trim() === "Open PR board");
  assert.ok(expand, "The GitHub group offers Expand");
  await React.act(() => expand.click());
  await waitFor(`the ${title} board modal`, () => boardModal()?.querySelector("h2")?.textContent === title);
}
function findButton(label: string) {
  return [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.getAttribute("aria-label") === label || b.textContent?.trim() === label);
}
function namedButton(label: string) {
  const button = findButton(label);
  assert.ok(button, "Missing button " + label);
  return button;
}
const slot = (number: number, name: string) => host.querySelector(`[aria-label="Keryx work for #${number}"] [data-slot="${name}"] > *`)?.textContent;
const offerName = (dir: string) => `Flow #${dir.slice(0, 3)} · Flow ${dir}`;
const offers = (number: number, dir: string) => slot(number, "flow") === `Link ${offerName(dir)} for #${number}`
  && !!findButton(`Link ${offerName(dir)} for #${number}`);
const newSessions = () => calls.filter(method => method === "session/new").length;
const flowWrites = () => flagWrites.filter(write => write.flow);
/** Opens the Reviews tab and the Review of PR `number`, then presses its Fix findings. */
async function fixFindings(number: number) {
  await go("Reviews");
  const tile = () => [...host.querySelectorAll<HTMLButtonElement>("button.review-card")].find(b => b.textContent?.includes(`#${number}`));
  await waitFor(`the Reviews tab lists #${number}`, () => !!tile());
  await React.act(() => tile()!.click());
  await waitFor(`the Review panel of #${number} offers Fix findings`, () => !!findButton(`Fix findings of pull request #${number}`));
  assert.equal(namedButton(`Fix findings of pull request #${number}`).textContent, "Fix findings", "The action has a visible text label");
  await React.act(() => namedButton(`Fix findings of pull request #${number}`).click());
}

try {
  await React.act(async () => root.render(<ToastProvider><App /></ToastProvider>));
  await waitFor("the ACP session composer is ready", () => host.querySelector("textarea")?.disabled === false, 2500);

  // A PR with a bound session: that session opens with the findings prompt in its composer, not sent.
  const newBefore = newSessions();
  await fixFindings(12);
  await waitFor("#12's session composer holds the findings prompt", () => shownComposer()?.value === promptFor(reviews[0]!));
  assert.equal(newSessions(), newBefore, "The bound session is reused");
  assert.ok(!calls.includes("session/prompt"), "The findings prompt is not sent");

  // The one package that then appears is offered on the PR's work row and linked only on Link.
  flowDirs = [...flowDirs, "511-fix-twelve"];
  await React.act(async () => { window.dispatchEvent(new Event("focus")); });
  await go("Flows");
  await waitFor("the Flows board lists the new package", () => host.textContent?.includes("Flow 511-fix-twelve") === true);
  await openBoard("Pull requests");
  await waitFor("#12 offers Flow #511", () => offers(12, "511-fix-twelve"));
  assert.deepEqual(flowWrites(), [], "Nothing is linked before Link");
  await React.act(() => namedButton(`Link ${offerName("511-fix-twelve")} for #12`).click());
  await waitFor("#12 shows the linked Flow", () => slot(12, "flow") === "Flow #511 · Initializing");
  assert.deepEqual(flowWrites(), [{ sessionId: "pr12-session", flow: "511-fix-twelve" }]);

  // A PR without a bound session: a new session is opened, bound to the PR, with the findings prompt. Its only Flow is
  // closed, so the press takes the Create Flow path and the new session is not linked to that Flow.
  const beforeNew = newSessions();
  await fixFindings(14);
  await waitFor("#14's new session holds the findings prompt", () => shownComposer()?.value === promptFor(reviews[1]!));
  await waitFor("#14's new session is bound", () => flagWrites.some(write => write.subject === 14));
  assert.equal(newSessions(), beforeNew + 1, "One new bound session");
  assert.ok(!calls.includes("session/prompt"), "The findings prompt is not sent");
  assert.ok(!flagWrites.some(write => write.flow === "526-dropped-fourteen"), "The new session is not linked to the closed Flow");

  // The work row names the closed Flow with its stage until the new package appears, then offers that one.
  await openBoard("Pull requests");
  await waitFor("#14 shows its closed Flow", () => slot(14, "flow") === "Flow #526 · Closed");
  assert.equal(slot(16, "flow"), "Flow #520 · Initializing", "#16 shows its open Flow, not the newer closed #525");
  flowDirs = [...flowDirs, "527-fix-fourteen"];
  await React.act(async () => { window.dispatchEvent(new Event("focus")); });
  await waitFor("#14 offers Flow #527", () => offers(14, "527-fix-fourteen"));
  await React.act(() => namedButton(`Dismiss ${offerName("527-fix-fourteen")} for #14`).click());
  await waitFor("#14 shows its closed Flow again", () => slot(14, "flow") === "Flow #526 · Closed");

  // A PR whose bound session already works on a Flow (#12, linked to #511 above): that session opens with a prompt
  // for a fix round of that Flow, not sent, and no pending link is registered.
  const beforeFlow = newSessions();
  const fixRound = promptFor(reviews[0]!, { id: "511", dir: "511-fix-twelve" });
  assert.ok(fixRound.includes("fix round of Keryx Flow #511 (511-fix-twelve)"), "The fixture expects the fix-round prompt");
  await fixFindings(12);
  await waitFor("#12's session composer holds the fix-round prompt for Flow #511", () => shownComposer()?.value === fixRound);
  assert.equal(newSessions(), beforeFlow, "The Flow's bound session is reused");
  assert.ok(!calls.includes("session/prompt"), "The fix-round prompt is not sent");

  // A PR whose Flow names it by prUrl and that has no bound session: a new session working on that Flow, bound to
  // the PR, gets the fix-round prompt. The PR's newer closed Flow #525 is passed over.
  await fixFindings(16);
  const fixRound16 = promptFor(reviews[2]!, { id: "520", dir: "520-pr-sixteen" });
  await waitFor("#16's new session holds the fix-round prompt for Flow #520", () => shownComposer()?.value === fixRound16);
  await waitFor("#16's new session is bound", () => flagWrites.some(write => write.subject === 16));
  assert.equal(newSessions(), beforeFlow + 1, "One new session for #16");
  const sixteen = flagWrites.find(write => write.subject === 16)!.sessionId;
  assert.ok(flagWrites.some(write => write.sessionId === sixteen && write.flow === "520-pr-sixteen"), "The new session works on Flow #520");
  assert.ok(!calls.includes("session/prompt"), "The fix-round prompt is not sent");

  // The PR is now at ccccccc. Send the historical findings to their original session as an ordinary turn.
  await React.act(() => namedButton("Send").click());
  await waitFor("#16 sends its correction", () => sentPrompts.length === 1);
  const sent = sentPrompts[0]!;
  assert.equal(sent.sessionId, sixteen);
  const request = sent.prompt.find(part => part.type === "text")?.text ?? "";
  assert.match(request, /round 1 reviewed bbbbbbb\.\.aaaaaaa/);
  assert.match(request, /--number 16 --id run-16/);
  assert.doesNotMatch(request, /ccccccc/);
  assert.equal(sent._meta?.keryx?.managedReview, undefined);
  await waitFor("the first message left the composer", () => shownComposer()?.value === "");
  await type(shownComposer()!, "Queued follow-up");
  await React.act(() => { shownComposer()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  await waitFor("the follow-up waits in the queue", () => !!findButton("Edit queued message 1"));
  await React.act(() => namedButton("Edit queued message 1").click());
  await type(queueEditor()!, "Editing the follow-up");
  await type(shownComposer()!, "Separate unsent note");

  // Complete only after opening another session. The reply must land in its owner's transcript.
  await openBoard("Pull requests");
  await React.act(() => namedButton("Session for #12").click());
  await waitFor("#12 shows its own draft", () => shownComposer()?.value === fixRound);
  assert.equal(queueEditor(), null);
  const summary = "The fixture correction is committed.";
  await React.act(async () => {
    await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: sent.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: summary } },
    } }));
    await emit("acp://message", JSON.stringify({ jsonrpc: "2.0", id: sent.id, result: { stopReason: "end_turn" } }));
  });
  assert.equal(shownComposer()?.value, fixRound);
  assert.ok(!host.textContent?.includes(summary));
  await openBoard("Pull requests");
  await React.act(() => namedButton("Session for #16").click());
  await waitFor("#16 shows its fix summary", () => host.textContent?.includes(summary) === true);
  assert.equal(shownComposer()?.value, "Separate unsent note");
  assert.equal(queueEditor()?.value, "Editing the follow-up");
  assert.equal(sentPrompts.length, 1, "an edit in progress keeps the queued message from sending");
} finally {
  await React.act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}

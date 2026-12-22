import { afterAll, beforeEach, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { FlowCard } from "../platform/commands";
import type { ReviewBoardSnapshot } from "./types";
import type { ReviewLaunchDialogProps } from "./ReviewLaunchDialog";
import { reviewLaunchTarget } from "./prWork";

let root: Root;
let render: (props: ReviewLaunchDialogProps, location?: { host?: string }) => Promise<void>;
let act: (work: () => void | Promise<void>) => Promise<void>;
beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  const { ReviewLaunchDialog, SessionReviewDeadlineSupport } = await import("./ReviewLaunchDialog");
  const { ProjectLocationProvider } = await import("../project/ProjectLocation");
  const host = document.body.appendChild(document.createElement("div"));
  root = (await import("react-dom/client")).createRoot(host);
  render = (props, location) => act(async () => {
    const dialog = React.createElement(ReviewLaunchDialog, props);
    root.render(location ? React.createElement(ProjectLocationProvider, {
      host: location.host, cwd: "/project", identity: "/project",
      children: React.createElement(SessionReviewDeadlineSupport.Provider, { value: false }, dialog),
    }) : dialog);
  });
});
beforeEach(async () => { await act(async () => root.render(null)); });
afterAll(async () => { await act(async () => root.unmount()); await unregisterDom(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { resolve, promise };
}

const board: ReviewBoardSnapshot = {
  version: 1, repo: "example/repo", repositoryId: "REPO_ID", viewer: "owner", repositories: ["example/repo"],
  fetchedAt: "2026-11-20", warnings: [],
  cards: [{ number: 14, state: "open", title: "Improve cache", url: "https://github.com/example/repo/pull/14",
    changeStats: { files: 3, additions: 12, deletions: 0 }, decision: null, reviewers: [], assignees: [], ci: "none", draft: false, author: "demo", updatedAt: "",
    baseSha: "aaa", headSha: "bbb" }],
};
const flow = (id: string, prUrl?: string): FlowCard => ({
  id, dir: id + "-sample", idValid: true, commandRef: null, title: "Work " + id, status: "active", previousStatus: null,
  blocked: false, owner: null, prUrl: prUrl ?? null, baseBranch: null, tasksDone: 0, tasksTotal: 0, acTotal: 0,
  acConfirmed: 0, updatedAt: null, completionExceptions: false, error: null,
});
const models = [{ provider: "first", model: "large", label: "Large" }, { provider: "second", model: "large", label: "Large" }];
const defaults: ReviewLaunchDialogProps = {
  flows: [flow("51", board.cards[0]!.url), flow("52")], models, loadTargets: async () => ({ snapshot: board, selectedNumber: 14 }),
  onApply: async () => {}, onClose() {},
};
const btn = (label: string) => [...document.querySelectorAll("button")].find(b => b.textContent === label)!;
const select = (name: string) => document.querySelector<HTMLSelectElement>(`select[aria-label="${name}"]`)!;
const click = (el: HTMLElement) => act(async () => el.click());
const choose = (el: HTMLSelectElement, value: string) => act(async () => {
  el.value = value; el.dispatchEvent(new Event("change", { bubbles: true }));
});
const changeText = (el: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
const limit = (text: string) => [...document.querySelectorAll("label")].find(l => l.textContent?.trimStart().startsWith(text))!.querySelector("input")!;
const addModel = (tier: string) => document.querySelector<HTMLButtonElement>(`[aria-label="Add model to ${tier} tier"]`)!;
async function pickModel(tier: string, provider: string) {
  await click(addModel(tier));
  await choose(select(tier + " provider"), provider);
  const search = document.querySelector<HTMLInputElement>(`[aria-label="Search ${tier} models"]`)!;
  await changeText(search, "absent");
  expect(document.querySelector('[role="option"]')).toBe(null);
  await changeText(search, "lar");
  const option = document.querySelector<HTMLElement>('[role="option"]')!;
  expect(option.textContent).toBe("Large");
  await click(option);
}
const flowSelector = () => [...document.querySelectorAll("label")].find(l => l.textContent?.startsWith("Associated Flow"))!.querySelector("select")!;

test("the selected PR shows changed files and both line counts", async () => {
  await render(defaults);
  const stats = document.querySelector(".review-launch-stats");
  expect(stats?.textContent).toBe("3 files changed+12−0");
});

test("effective defaults are shown and require Apply", async () => {
  const calls: unknown[][] = [];
  const submitted = deferred<void>();
  let closed = 0;
  await render({ ...defaults, defaultFlow: "52", onClose: () => { closed++; },
    onApply: async (...values) => { calls.push(values); await submitted.promise; } });
  expect(btn("Auto").getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector<HTMLInputElement>('[type="checkbox"]')?.checked).toBe(true);
  expect(flowSelector().value).toBe("52");
  expect(limit("Max waves").value).toBe("0");
  expect(limit("Parallel reviewers").value).toBe("10");
  expect(limit("Reported token threshold").value).toBe("0");
  expect(document.getElementById(limit("Reported token threshold").getAttribute("aria-describedby")!)?.textContent)
    .toContain("Only provider-reported tokens count.");
  const help = document.getElementById(limit("Parallel reviewers").getAttribute("aria-describedby")!);
  expect(help?.textContent).toContain("1–32");
  expect(calls).toHaveLength(0);
  const apply = btn("Start review");
  await act(async () => { apply.click(); apply.click(); });
  expect(calls).toEqual([[{ repo: board.repo, repositoryId: "REPO_ID", viewer: "owner", number: 14 }, { baseSha: "aaa", headSha: "bbb" },
    { mode: "auto", adaptive: true, maxParallel: 10, modelPools: { strong: [], middle: [], light: [] }, flowId: "52" }]]);
  expect(btn("Cancel").disabled).toBe(true);
  expect(closed).toBe(0);
  await act(async () => submitted.resolve());
  expect(closed).toBe(1);
});

test("a closed Flow is not preselected for the PR, and stays selectable with its status shown", async () => {
  const url = board.cards[0]!.url;
  const closed: FlowCard = { ...flow("010", url), status: "closed", updatedAt: "2026-12-02T00:00:00Z" };
  const open: FlowCard = { ...flow("020", url), status: "in-progress", updatedAt: "2026-12-01T00:00:00Z" };
  const sent: Array<string | undefined> = [];
  const launch = async (flows: FlowCard[], pick?: string) => {
    await act(async () => root.render(null));
    await render({ ...defaults, flows, onApply: async (_key, _revision, options) => { sent.push(options.flowId); } });
    if (pick !== undefined) await choose(flowSelector(), pick);
    const value = flowSelector().value;
    await click(btn("Start review"));
    return value;
  };
  expect(await launch([closed, open])).toBe("020");
  expect([...flowSelector().options].map(option => option.textContent))
    .toEqual(["Standalone review", "#010 · Work 010 · Closed", "#020 · Work 020"]);
  expect(await launch([closed])).toBe("");
  expect(await launch([closed], "010")).toBe("010");
  expect(sent).toEqual(["020", undefined, "010"]);
});

test("an unsupported session token cap is explained and prevents submitting the launch", async () => {
  let starts = 0;
  await render({ ...defaults, onApply: async () => { starts++; } }, { host: "geekom" });
  const tokens = limit("Token limit");
  expect(document.getElementById(tokens.getAttribute("aria-describedby")!)?.textContent)
    .toContain("Session reviews cannot enforce a hard token limit.");
  await changeText(tokens, "8000");
  expect(tokens.getAttribute("aria-invalid")).toBe("true");
  expect(btn("Start review").disabled).toBe(true);
  await click(btn("Start review"));
  expect(starts).toBe(0);
  await changeText(tokens, "0");
  expect(btn("Start review").disabled).toBe(false);
});

test("limits, editable linked flow and provider/model pairs are scoped to the selected tier", async () => {
  const calls: unknown[][] = [];
  await render({ ...defaults, onApply: async (...values) => { calls.push(values); } });
  expect(flowSelector().value).toBe("51");
  await choose(flowSelector(), "");
  expect(document.body.textContent).toContain("Automatically approves plan expansions");
  await click(btn("Manual"));
  expect(document.body.textContent).toContain("Asks for approval");
  await click(limit("Adaptive model selection"));
  await changeText(limit("Max waves"), "-1");
  expect(btn("Start review").disabled).toBe(true);
  await changeText(limit("Max waves"), "3");
  await changeText(limit("Parallel reviewers"), "33");
  expect(btn("Start review").disabled).toBe(true);
  await changeText(limit("Parallel reviewers"), "15");
  await changeText(limit("Time limit (minutes)"), "180");
  await changeText(limit("Reported token threshold"), "120000");
  for (const m of models) await pickModel("Strong", m.provider);
  expect(addModel("Strong").disabled).toBe(true);
  await pickModel("Light", "first");
  await click(document.querySelector('[aria-label="Remove first Large from Strong"]')!);
  expect(calls).toHaveLength(0);
  await click(btn("Start review"));
  expect(calls[0]?.[2]).toEqual({ mode: "manual", adaptive: false, maxWaves: 3, maxParallel: 15, maxMinutes: 180, maxTokens: 120000,
    modelPools: { strong: [{ provider: "second", model: "large" }], middle: [], light: [{ provider: "first", model: "large" }] } });
});

test("the round limit defaults to 5 and is sent only when changed; 0 lifts it, and a single reviewer has none", async () => {
  const calls: unknown[][] = [];
  await render({ ...defaults, onApply: async (...values) => { calls.push(values); } });
  const rounds = limit("Round limit");
  expect(rounds.value).toBe("5");
  expect(document.getElementById(rounds.getAttribute("aria-describedby")!)?.textContent).toBe("0 = no limit · default 5");
  await changeText(rounds, "-1");
  expect(btn("Start review").disabled).toBe(true);
  await changeText(rounds, "8");
  await click(btn("Start review"));
  expect(calls[0]?.[2]).toMatchObject({ maxRounds: 8 });

  calls.length = 0;
  await act(async () => root.render(null));
  await render({ ...defaults, onApply: async (...values) => { calls.push(values); } });
  await changeText(limit("Round limit"), "0");
  await click(btn("Start review"));
  expect(calls[0]?.[2]).toMatchObject({ maxRounds: 0 });

  calls.length = 0;
  await act(async () => root.render(null));
  await render({ ...defaults, onApply: async (...values) => { calls.push(values); } });
  await click(btn("Start review"));
  expect(calls).toHaveLength(1);
  expect("maxRounds" in (calls[0]![2] as object)).toBe(false);
  await act(async () => root.render(null));
  await render(defaults);
  await click(limit("Review orchestrator"));
  expect(document.body.textContent).not.toContain("Round limit");
});

test("the board launch defaults to orchestration and can apply a single-reviewer run", async () => {
  const calls: unknown[][] = [];
  await render({
    models, flows: [], fixedTarget: { repo: board.repo, repositoryId: board.repositoryId, viewer: board.viewer, card: board.cards[0]! },
    onApply: async (...values) => { calls.push(values); }, onClose() {},
  });
  expect(limit("Review orchestrator").checked).toBe(true);
  await changeText(limit("Max waves"), "-1");
  expect(btn("Start review").disabled).toBe(true);
  await click(limit("Review orchestrator"));
  expect(addModel("Strong")).toBeNull();
  expect(document.body.textContent).not.toContain("Parallel reviewers");
  await changeText(limit("Reported token threshold"), "1000");
  await click(btn("Start review"));
  expect(calls[0]?.[2]).toEqual({ mode: "auto", orchestrator: false, adaptive: false, maxTokens: 1000,
    modelPools: { strong: [], middle: [], light: [] } });
});

test("editing the target invalidates it immediately and an obsolete result cannot replace the newer PR", async () => {
  const old = deferred<{snapshot: ReviewBoardSnapshot; selectedNumber: number}>();
  const calls: unknown[][] = [];
  let oldSignal: AbortSignal | undefined;
  const newCard = { ...board.cards[0]!, number: 99, headSha: "new-head" };
  const loadTargets: ReviewLaunchDialogProps["loadTargets"] = async (hint, signal) => {
    if (hint === "#14") { oldSignal = signal; return old.promise; }
    return { snapshot: { ...board, cards: [newCard] }, selectedNumber: 99 };
  };
  await render({ ...defaults, initialTarget: "#14", loadTargets, onApply: async (...values) => { calls.push(values); } });
  const input = document.querySelector<HTMLInputElement>("[data-autofocus]")!;
  await changeText(input, "#99");
  expect(oldSignal?.aborted).toBe(true);
  expect(btn("Start review").disabled).toBe(true);
  await act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await act(async () => old.resolve({ snapshot: board, selectedNumber: 14 }));
  expect(select("Pull request").value).toBe("99");
  await click(btn("Start review"));
  expect(calls[0]?.slice(0, 2)).toEqual([{ repo: board.repo, repositoryId: "REPO_ID", viewer: "owner", number: 99 }, { baseSha: "aaa", headSha: "new-head" }]);
});

test("denied lookup exposes no previous PR, and a failed launch can be retried", async () => {
  let denied = false, attempts = 0, closed = 0;
  await render({ ...defaults, loadTargets: async () => {
    if (denied) throw Error("access: Repository unavailable");
    return { snapshot: board, selectedNumber: 14 };
  }, onApply: async () => { attempts++; throw Error("Provider offline"); }, onClose: () => { closed++; } });
  await click(btn("Start review"));
  expect(document.querySelector("[role=alert]")?.textContent).toBe("Provider offline");
  expect(btn("Start review").disabled).toBe(false);
  expect(closed).toBe(0);
  denied = true;
  await act(async () => { document.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  expect(document.body.textContent).toContain("Repository unavailable");
  expect(document.body.textContent).not.toContain("Improve cache");
  expect(btn("Start review").disabled).toBe(true);
  expect(attempts).toBe(1);
});

test("/review without a target in a PR-bound session opens with that PR preselected", async () => {
  const hints: Array<string | undefined> = [];
  const url = board.cards[0]!.url;
  const initialTarget = reviewLaunchTarget(undefined, { kind: "pr", repo: "example/repo", number: 14, url });
  await render({ ...defaults, initialTarget, loadTargets: async hint => {
    hints.push(hint);
    return { snapshot: { ...board, cards: [...board.cards, { ...board.cards[0]!, number: 15, url: url.replace("14", "15") }] }, ...(hint === url ? { selectedNumber: 14 } : {}) };
  } });
  expect(hints).toEqual([url]);
  expect(document.querySelector<HTMLInputElement>("input.text-input")?.value).toBe(url);
  expect(select("Pull request").value).toBe("14");
});


test("review launch escapes the board container and points legacy SSH sessions to their remote CLI", async () => {
  await render(defaults, { host: "geekom" });
  expect(document.querySelector(".review-launch-overlay")?.parentElement).toBe(document.body);
  expect(document.querySelector('[role="dialog"] [data-review-board-dialog]')).not.toBeNull();
  expect(document.body.textContent).toContain("Update the Keryx CLI on geekom and reopen this SSH project");
  expect(limit("Time limit (minutes)").disabled).toBe(true);
  await render(defaults, {});
  expect(document.body.textContent).toContain("Select a newer Keryx CLI in Desktop settings");
});

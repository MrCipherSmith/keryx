import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import type { Root } from "react-dom/client";
import type { IssueSummary } from "../../../../src/integrations/issues-contract";
import type { SessionInfo } from "../acp/types";
import type { IssuesAction, requestIssues } from "../platform/issues";
import { registerDom, unregisterDom } from "../test/dom";

let createElement: typeof import("react").createElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let Board: typeof import("./IssuesBoard").IssuesBoard;
let root: Root;
let host: HTMLElement;
const viewer = { login: "fixture", nodeId: "U_a", host: "github.com" };
const issue: IssueSummary = {
  ref: { host: "github.com", nodeId: "I_a", repositoryId: "R_a", owner: "org", repo: "sample", number: 3, url: "https://github.com/org/sample/issues/3" },
  title: "Report the failing upload", state: "open", author: "sam", assignees: ["lee"], labels: ["sync"],
  createdAt: "2026-11-01", updatedAt: "2026-11-02", work: {stage: "done"},
};

beforeAll(async () => {
  registerDom();
  const react = await import("react");
  act = react.act as typeof act;
  createElement = react.createElement;
  Board = (await import("./IssuesBoard")).IssuesBoard;
  host = document.createElement("div"); document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
beforeEach(async () => { await act(() => root.render(null)); localStorage.clear(); });
afterAll(async () => { await act(() => root.unmount()); await unregisterDom(); });

type Read = (login: string, action: IssuesAction, args: object) => Promise<unknown>;
function render(read: Read, login = viewer.login, onWork: (action: string) => void = () => {}, sessions?: SessionInfo[], cwd = "/fixture") {
  const request: typeof requestIssues = async <T,>(_cwd: string, account: string, action: IssuesAction, args: object) => (action === "viewer" ? { viewer: { ...viewer, login: account, nodeId: account === viewer.login ? viewer.nodeId : "U_b" } } : await read(account, action, args)) as T;
  return act(async () => { root.render(createElement(Board, { cwd, login, request,
    onSettings: () => {}, onWork: async action => onWork(action), ...(sessions ? { sessions } : {}) })); });
}
const account = "keryx.issues." + JSON.stringify([viewer.host, viewer.nodeId]);
/** The source stored for a project and account; `account + ".source"` alone is the older, per-account key. */
const sourceKey = (cwd = "/fixture") => account + ".source." + JSON.stringify(cwd);
const lanes = () => [...host.querySelectorAll(".issue-lanes .lane")].map(lane => lane.getAttribute("aria-label"));
function button(label: string) {
  const result = [...host.querySelectorAll("button")].find(b => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
  if (!result) throw new Error("Missing button: " + label);
  return result;
}
const click = (el: HTMLElement) => act(async () => { el.click(); });
const page = (items: unknown[], nextCursor: string | null = null) => ({viewer, items, nextCursor, incomplete: false});

test("board and list open one detail panel; comments load on demand and Flow state stays independent", async () => {
  const calls: IssuesAction[] = [];
  const work: string[] = [];
  await render(async (_login, action) => {
    calls.push(action);
    if (action === "list") return page([issue]);
    if (action === "detail") return {viewer, issue: {...issue, body: "See #42 and [README](docs/README.md)."}};
    if (action === "comments") return page([{id:"comment",author:"demo",body:"More context",createdAt:issue.createdAt,url:issue.ref.url}]);
    throw new Error("Unexpected " + action);
  }, viewer.login, a => work.push(a));
  expect(calls).toEqual(["list"]);
  expect(host.querySelector('[aria-label="Open"] .flow-card')?.textContent).toContain("open");
  await click(button("List"));
  expect(calls).toEqual(["list"]);
  const trigger = host.querySelector<HTMLButtonElement>("tbody button.review-list-link")!;
  await click(trigger);
  const detail = host.querySelector("aside")!;
  expect(calls).toEqual(["list", "detail", "comments"]);
  const content = detail.textContent ?? "";
  expect(content.includes("See") && content.indexOf("See") < content.indexOf("More context")).toBe(true);
  expect(detail.querySelector('a[href="https://github.com/org/sample/issues/42"]')).not.toBeNull();
  expect(detail.querySelector('a[href="https://github.com/org/sample/blob/HEAD/docs/README.md"]')).not.toBeNull();
  await click(button("Flow · Done for org/sample#3"));
  expect(work).toEqual(["open-flow"]);
  await click(button("Close issue"));
  expect(host.querySelector("aside")).toBeNull();
});

test("late pages of a former account cannot repopulate its private rows; access loss clears detail", async () => {
  let release: (data: unknown) => void = () => {};
  await render(async () => new Promise(resolve => { release = resolve; }));
  const newViewer = { ...viewer, login: "other", nodeId: "U_b" };
  let revoked = false;
  await render(async (_login, action) => {
    if (revoked) throw new Error("access: Source unavailable");
    if (action === "detail") return {viewer:newViewer, issue:{...issue,body:"Sensitive discussion"}};
    return { ...page(action === "list" ? [issue] : []), viewer: newViewer };
  }, newViewer.login);
  await act(async () => { release(page([{...issue, title:"Previous private issue"}])); });
  expect(host.textContent).not.toContain("Previous private issue");
  await click(host.querySelector<HTMLButtonElement>(".flow-card-main")!);
  expect(host.textContent).toContain("Sensitive discussion");
  revoked = true;
  await click(button("Refresh"));
  expect(host.textContent).not.toContain(issue.title);
  expect(host.textContent).not.toContain("Sensitive discussion");
  expect(host.textContent).toContain("Source unavailable");
});

test("partial pages with zero issues need an explicit continuation; double pagination deduplicates records", async () => {
  let calls = 0;
  await render(async () => {
    calls++;
    return calls === 1 ? page([], "again") : page([issue, issue]);
  });
  expect(calls).toBe(1);
  expect(host.textContent).toContain("No matching issues on the loaded pages");
  await click(button("Load more issues"));
  expect(host.querySelectorAll(".flow-card")).toHaveLength(1);
});

test("searching a closed issue by number requests it without loading more pages", async () => {
  localStorage.setItem(account + ".filters." + JSON.stringify(["repository", null]), JSON.stringify({ filters: { state: "closed" } }));
  const closed = { ...issue, title: "An older closed issue", state: "closed" };
  const requests: object[] = [];
  let notifyLookup = () => {};
  const lookup = new Promise<void>(resolve => { notifyLookup = resolve; });
  await render(async (_login, action, args) => {
    expect(action).toBe("list");
    requests.push(args);
    if (!("number" in args)) return page([], "more");
    notifyLookup();
    return page([closed]);
  });
  const search = host.querySelector<HTMLInputElement>('input[aria-label="Search issues"]')!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    setter!.call(search, "#3");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { await lookup; });
  expect(requests).toEqual([
    { source: "repository", state: "closed", sort: "desc", cursor: null },
    { source: "repository", state: "closed", sort: "desc", cursor: null, number: 3 },
  ]);
  expect(host.querySelector('[aria-label="Closed"] .flow-card')?.textContent).toContain(closed.title);
  expect(host.querySelector(".issue-more")).toBeNull();
});

test("AC6 remote Markdown links use the verified HTTPS repository and cannot create local commands", async () => {
  await render(async (_login, action) => {
    if (action === "list") return page([issue]);
    if (action === "detail") return { viewer, issue: { ...issue, body:
      'Read [the doc](guides/start.md) or [unsafe](file:///tmp/private.png). <button class="code-run">Run</button> <script>window.hacked=1</script>' } };
    return page([]);
  });
  await click(host.querySelector<HTMLButtonElement>(".flow-card-main")!);
  const markup = host.querySelector("aside .discussion-markdown")!;
  expect([...markup.querySelectorAll("a")].map(a => a.href)).toEqual(["https://github.com/org/sample/blob/HEAD/guides/start.md"]);
  expect(markup.querySelector("button, script, iframe, img")).toBeNull();
});

test("AC2 refreshing page one leaves a selected later-page issue open and revalidates its detail", async () => {
  const later = { ...issue, title: "Later page", ref: { ...issue.ref, nodeId: "I_b", number: 4, url: issue.ref.url.replace("/3","/4") } };
  let details = 0;
  await render(async (_login, action, args) => {
    if (action === "list") return "cursor" in args && args.cursor ? page([later]) : page([issue], "more");
    if (action === "detail") { details++; return { viewer, issue: {...later, body: "Still accessible"} }; }
    return page([]);
  });
  await click(button("Load more issues"));
  const laterCard = [...host.querySelectorAll<HTMLButtonElement>(".flow-card-main")].find(b => b.textContent?.includes("Later page"))!;
  await click(laterCard);
  await click(button("Refresh"));
  expect(host.querySelector("aside h2")?.textContent).toBe("Later page");
  expect(details).toBeGreaterThan(1);
});

test("AC14 keyboard Project Status control uses observed value and surfaces a conflicting move", async () => {
  localStorage.setItem(account + ".source", "project");
  localStorage.setItem(account + ".project", JSON.stringify({owner: "demo", number: 18}));
  let moves = 0;
  await render(async (_login, action, args) => {
    if (action === "project") return { ...page([{ issue, itemId: "item", optionId: "todo" }]),
      project: {id:"p",number:18,owner:"demo",title:"Issues test project",fieldId:"status",canWrite:true,
        options: [{id:"todo",name:"Todo"},{id:"done",name:"Done"},{id:"review",name:"Review"}]} };
    if (action === "move") {
      moves++;
      expect(args).toMatchObject({projectId:"p",itemId:"item",issueNodeId:issue.ref.nodeId,expectedOptionId:"todo",optionId:"done"});
      return {viewer,itemId:"item",optionId:"review",outcome:"conflict"};
    }
    throw new Error("Unexpected " + action);
  });
  const select = host.querySelector<HTMLSelectElement>(".issue-move")!;
  await act(async () => { select.value = "done"; select.dispatchEvent(new Event("change", { bubbles:true })); });
  expect(moves).toBe(1);
  expect(host.querySelector('[aria-label="Review"] .flow-card')?.textContent).toContain(issue.title);
  expect(host.textContent).toContain("Another update changed this item to Review");
});

test("moving an issue offers Undo, which moves it back through the same request", async () => {
  localStorage.setItem(account + ".source", "project");
  localStorage.setItem(account + ".project", JSON.stringify({owner: "demo", number: 18}));
  const { ToastProvider } = await import("../components/Toasts");
  const moves: unknown[] = [];
  const request = (async (_cwd: string, _account: string, action: IssuesAction, args: object) => {
    if (action === "viewer") return { viewer };
    if (action === "project") return { ...page([{ issue, itemId: "item", optionId: "todo" }]),
      project: {id:"p",number:18,owner:"demo",title:"Issues test project",fieldId:"status",canWrite:true,
        options: [{id:"todo",name:"Todo"},{id:"done",name:"Done"}]} };
    if (action === "move") { moves.push(args); return {viewer,itemId:"item",optionId:(args as {optionId:string}).optionId,outcome:"updated"}; }
    throw new Error("Unexpected " + action);
  }) as unknown as typeof requestIssues;
  await act(async () => { root.render(createElement(ToastProvider, null, createElement(Board, { cwd: "/fixture", login: viewer.login, request,
    onSettings: () => {}, onWork: async () => {} }))); });
  const select = host.querySelector<HTMLSelectElement>(".issue-move")!;
  await act(async () => { select.value = "done"; select.dispatchEvent(new Event("change", { bubbles:true })); });
  expect(moves).toHaveLength(1);
  await click(button("Undo"));
  expect(moves).toHaveLength(2);
  expect(moves[1]).toMatchObject({ itemId: "item", expectedOptionId: "done", optionId: "todo" });
  expect(host.querySelector('[aria-label="Todo"] .flow-card')?.textContent).toContain(issue.title);
});

const projectOptions = [{id:"todo",name:"Todo"},{id:"done",name:"Done"}];
const twoRows = [{ issue, itemId: "item", optionId: "todo" },
  { issue: { ...issue, title: "Second issue", ref: { ...issue.ref, nodeId: "I_b", number: 4, url: issue.ref.url.replace("/3", "/4") } }, itemId: "item-b", optionId: "todo" }];
async function renderWithToasts(request: typeof requestIssues) {
  localStorage.setItem(account + ".source", "project");
  localStorage.setItem(account + ".project", JSON.stringify({owner: "demo", number: 18}));
  const { ToastProvider } = await import("../components/Toasts");
  await act(async () => { root.render(createElement(ToastProvider, null, createElement(Board, { cwd: "/fixture", login: viewer.login, request,
    onSettings: () => {}, onWork: async () => {} }))); });
}
const changeStatus = (select: HTMLSelectElement, value: string) => act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });

test("a conflicting move offers no Undo toast", async () => {
  const request = (async (_cwd: string, _account: string, action: IssuesAction) => {
    if (action === "viewer") return { viewer };
    if (action === "project") return { ...page([{ issue, itemId: "item", optionId: "todo" }]),
      project: {id:"p",number:18,owner:"demo",title:"Issues test project",fieldId:"status",canWrite:true, options: projectOptions} };
    if (action === "move") return {viewer,itemId:"item",optionId:"todo",outcome:"conflict"};
    throw new Error("Unexpected " + action);
  }) as unknown as typeof requestIssues;
  await renderWithToasts(request);
  await changeStatus(host.querySelector<HTMLSelectElement>(".issue-move")!, "done");
  expect(host.textContent).toContain("Another update changed this item");
  expect(host.querySelector("button.toast-action")).toBeNull();
  expect(host.querySelector(".toast")).toBeNull();
});

test("an Undo pressed while another move is in flight is queued and runs when that move ends", async () => {
  const moves: { itemId: string; optionId: string | null; expectedOptionId: string | null }[] = [];
  let releaseSecond: () => void = () => {};
  const request = (async (_cwd: string, _account: string, action: IssuesAction, args: object) => {
    if (action === "viewer") return { viewer };
    if (action === "project") return { ...page(twoRows),
      project: {id:"p",number:18,owner:"demo",title:"Issues test project",fieldId:"status",canWrite:true, options: projectOptions} };
    if (action === "move") {
      const a = args as (typeof moves)[number];
      moves.push(a);
      if (a.itemId === "item-b") await new Promise<void>(resolve => { releaseSecond = resolve; });
      return {viewer,itemId:a.itemId,optionId:a.optionId,outcome:"updated"};
    }
    throw new Error("Unexpected " + action);
  }) as unknown as typeof requestIssues;
  await renderWithToasts(request);
  const selectOf = (title: string) => [...host.querySelectorAll<HTMLElement>(".flow-card")].find(c => c.textContent?.includes(title))!.querySelector<HTMLSelectElement>(".issue-move")!;
  await changeStatus(selectOf("Report the failing upload"), "done");
  // The second request stays open: dispatched outside act so the test can press Undo meanwhile.
  const second = selectOf("Second issue");
  second.value = "done"; second.dispatchEvent(new Event("change", { bubbles: true }));
  await act(async () => { await Promise.resolve(); });
  expect(moves).toHaveLength(2);
  await click(button("Undo"));
  // Nothing was lost and the toast is not shown as if the undo had run.
  expect(host.textContent).toContain("Undo is queued");
  await act(async () => { releaseSecond(); await new Promise(resolve => setTimeout(resolve, 0)); });
  await act(async () => { await Promise.resolve(); });
  expect(moves.map(m => [m.itemId, m.optionId])).toEqual([["item", "done"], ["item-b", "done"], ["item", "todo"]]);
  expect(moves[2]).toMatchObject({ expectedOptionId: "done" });
});

test("AC11 busy session leaves its Flow openable and its unsent preparation retryable from board, list, and detail", async () => {
  let bound = false;
  let accepted = false;
  let requests = 0;
  const read = async (_login: string, action: IssuesAction) => {
    const row = { ...issue, work: { stage: bound ? "preparing" : "none", canResumePreparation: bound && !accepted } };
    if (action === "list") return page([row]);
    if (action === "detail") return { viewer, issue: { ...row, body: "The linked issue." } };
    return page([]);
  };
  await render(read, viewer.login, action => {
    expect(action).toBe("prepare-flow");
    requests++;
    if (!bound) { bound = true; throw new Error("The conversation is busy."); }
    accepted = true;
  });
  await click(button("Create Flow for org/sample#3"));
  expect(host.textContent).toContain("The conversation is busy.");
  const retrySelector = 'button[aria-label="Resume preparation for org/sample#3"]';
  expect(host.querySelector(".flow-card " + retrySelector)).not.toBeNull();
  expect(button("Flow · Preparing for org/sample#3")).not.toBeUndefined();
  await click(button("List"));
  expect(host.querySelector("tbody " + retrySelector)).not.toBeNull();
  await click(host.querySelector<HTMLButtonElement>("tbody .review-list-link")!);
  await click(host.querySelector<HTMLButtonElement>("aside " + retrySelector)!);
  expect(requests).toBe(2);
  expect(host.querySelector(retrySelector)).toBeNull();
});

test("AC11 source issue can resume the same package and removes the action after admission", async () => {
  const { IssueOriginDetail } = await import("./IssueOriginDetail");
  const origin = { flowDir: "007-existing-issue" };
  let accepted = false;
  const request: typeof requestIssues = async <T,>(_cwd: string, _account: string, action: IssuesAction) =>
    (action === "origin" ? { viewer, issue: { ...issue, body: "Linked issue",
      work: { stage:"preparing", canResumePreparation: !accepted } } } : page([])) as T;
  const operations: unknown[][] = [];
  await act(async () => { root.render(createElement(IssueOriginDetail, {
    cwd: "/fixture", login: viewer.login, origin, request, close: () => {},
    onWork: async (...args) => { operations.push(args); accepted = true; },
  })); });
  await click(button("Resume preparation"));
  expect(operations).toEqual([["prepare-flow", issue.ref, origin]]);
  expect(host.textContent).not.toContain("Resume preparation");
  expect(button("Open Flow")).not.toBeUndefined();
});

test("a source Issue returns to the exact session and Flow of the current checkout", async () => {
  const { IssueOriginDetail } = await import("./IssueOriginDetail");
  const { useIssueWork } = await import("./IssueWork");
  const checkout = { cwd: "/private/checkout" };
  const other = { cwd: "/other/checkout" };
  const originSession = { sessionId: "original" };
  const originFlow = { flowDir: "issue-flow" };
  const calls: { action: IssuesAction; args: object }[] = [];
  const opened: string[] = [];
  let problem: {code: string; message: string} | undefined;
  const request: typeof requestIssues = async <T,>(_cwd: string, _login: string, action: IssuesAction, args: object) => {
    calls.push({action, args});
    if (action === "origin") return {viewer, issue: {...issue, body: "Linked issue"}} as T;
    if (action === "comments") return page([]) as T;
    if (action !== "workspace") throw new Error("A return must not allocate an issue session");
    const flows = [
      {flowDir: "other-flow", cwd: checkout.cwd, status: "ready"},
      {...originFlow, cwd: checkout.cwd, status: "ready"},
    ];
    return {
      viewer, issue: issue.ref, projects: [other, checkout],
      ...(problem ? {flows: [], problem} :
        {checkout, flows, session: {...originSession, project: checkout}, launch: {flow: flows[1]}}),
    } as T;
  };
  function Origin({origin}: {origin: {sessionId: string} | {flowDir: string}}) {
    const work = useIssueWork({
      cwd: "/checkout", ready: false, canPrepare: true, notifyError: () => {},
      showFlow: dir => opened.push(dir), showSession: async id => {opened.push(id);},
    }, request);
    return createElement("div", null, work.chooser, createElement(IssueOriginDetail, {
      cwd: "/checkout", login: viewer.login, origin, request, close: () => {},
      onWork: (action, ref, source) => work.run({action, ref, login: viewer.login, origin: source}),
    }));
  }
  const renderOrigin = (origin: {sessionId: string} | {flowDir: string}) =>
    act(async () => {root.render(createElement(Origin, {origin, key: JSON.stringify(origin)}));});
  await renderOrigin(originSession);
  const open = button("Open session");
  await act(async () => {open.click(); open.click();});
  expect(opened).toEqual(["original"]);
  expect(calls.filter(({action}) => action === "workspace")).toEqual([
    {action:"workspace", args:{ref:issue.ref, flowDir:undefined, selectedCwd:"/checkout"}},
  ]);
  expect(host.textContent).not.toContain("Choose the issue checkout");
  await click(button("Open Flow"));
  expect(opened).toEqual(["original", "issue-flow"]);
  await renderOrigin(originFlow);
  await click(button("Open Flow"));
  expect(opened).toEqual(["original", "issue-flow", "issue-flow"]);
  problem = {code: "account_mismatch", message: "Select the account connected to this checkout."};
  await click(button("Open Flow"));
  expect(host.textContent).toContain("Select the account connected to this checkout.");
  problem = {code: "project_ambiguous", message: "Open a matching checkout to work on this issue."};
  await click(button("Open Flow"));
  expect(host.textContent).toContain("Open a matching checkout to work on this issue.");
  expect(host.textContent).not.toContain("Choose the issue checkout");
  expect(opened).toHaveLength(3);
});

test("AC3 switching viewer while opening a private issue invalidates the workspace and the admitted navigation", async () => {
  const { useLayoutEffect } = await import("react");
  const { useIssueWork } = await import("./IssueWork");
  const calls: IssuesAction[] = [];
  const opened: string[] = [];
  let delay: IssuesAction = "workspace";
  let release!: (value: unknown) => void;
  const workspace = { projects: [{ cwd: "/fixture" }], flows: [] };
  const request: typeof requestIssues = async <T,>(_cwd: string, _login: string, action: IssuesAction) => {
    calls.push(action);
    return (action === delay ? await new Promise<unknown>(resolve => { release = resolve; }) : workspace) as T;
  };
  function Host({login}: {login: string}) {
    const work = useIssueWork({
      cwd: "/fixture", ready: false, canPrepare: true, notifyError: () => {},
      showFlow: dir => opened.push(dir), showSession: async id => { opened.push(id); },
    }, request);
    useLayoutEffect(() => { work.setViewer(login); }, [work.setViewer, login]);
    return createElement("div", null, work.chooser, createElement("button", {
      onClick: () => { void work.run({ action: "prepare-flow", login, ref: issue.ref }); },
    }, "Prepare fixture"));
  }
  const selectViewer = (login: string) => act(() => root.render(createElement(Host, { login })));
  await selectViewer("alice");
  await click(button("Prepare fixture"));
  await selectViewer("bob");
  await selectViewer("alice");
  await act(async () => { release({projects:[{cwd:"/private/alice"},{cwd:"/private/checkout"}], flows:[]}); });
  expect(host.textContent).not.toContain("/private/alice");
  expect(calls).toEqual(["workspace"]);

  delay = "prepare-flow";
  await click(button("Prepare fixture"));
  expect(calls).toEqual(["workspace","workspace","prepare-flow"]);
  await selectViewer("bob");
  await act(async () => { release({ ...workspace, session:{sessionId:"private-session", project:{cwd:"/fixture"}} }); });
  expect(opened).toEqual([]);
});

test("an Issues board action opens work in its matching checkout even with another checkout available", async () => {
  const { useIssueWork } = await import("./IssueWork");
  const cwd = "/checkout";
  const project = { cwd };
  const projects = [{cwd: "/other/checkout"}, project];
  const flow = { flowDir: "525-measure-cpu", cwd, status: "ready" };
  const session = { sessionId: "existing-issue-session", project };
  const opened: string[] = [];
  let matchesCheckout = true;
  const request: typeof requestIssues = async <T,>(_cwd: string, _login: string, action: IssuesAction, args: object) => {
    expect(_cwd).toBe(cwd);
    expect(args).toMatchObject({ selectedCwd: cwd });
    if (!matchesCheckout) return { viewer, projects: [{cwd: "/other/checkout"}, {cwd: "/third/checkout"}], flows: [],
      problem: { code: "project_ambiguous", message: "Choose a matching checkout." } } as T;
    return { viewer, projects, flows: [flow], session, ...(action === "workspace" ? { launch: { flow } } : {}) } as T;
  };
  function Work() {
    const work = useIssueWork({
      cwd, ready: false, canPrepare: true, notifyError: () => {},
      showSession: async id => { opened.push(id); }, showFlow: dir => { opened.push(dir); },
    }, request);
    return createElement("div", null, work.chooser,
      createElement("button", { onClick: () => void work.run({ action: "open-session", login: viewer.login, ref: issue.ref }) }, "Open session"),
      createElement("button", { onClick: () => void work.run({ action: "open-flow", login: viewer.login, ref: issue.ref }) }, "Open Flow"));
  }
  await act(async () => { root.render(createElement(Work)); });
  await click(button("Open session"));
  await click(button("Open Flow"));
  expect(opened).toEqual([session.sessionId, flow.flowDir]);
  expect(host.textContent).not.toContain("Choose the issue checkout");
  matchesCheckout = false;
  await click(button("Open session"));
  expect(host.textContent).toContain("Choose the issue checkout");
  expect(button("/other/checkout").disabled).toBe(false);
  expect(opened).toHaveLength(2);
});

test("AC4 discussion pages retain chronological order through an overlapping page and a retry", async () => {
  const cursors: (string | null)[] = [];
  const comment = (id: number, body = "Comment " + id) => ({
    id: String(id), author: "fixture-user", body, url: issue.ref.url + "#issuecomment-" + id,
    createdAt: new Date(Date.UTC(2026, 10, 1, 0, id)).toISOString(),
  });
  const firstPage = Array.from({length: 40}, (_, index) => comment(index + 1));
  await render(async (_login, action, args) => {
    if (action === "list") return page([issue]);
    if (action === "detail") return {viewer, issue: {...issue, body: "The description comes first."}};
    if (action !== "comments") throw new Error("Unexpected " + action);
    const { cursor } = args as { cursor: string | null };
    cursors.push(cursor);
    if (cursor === null) return page(firstPage, "comments-page-two");
    if (cursors.length === 2) throw new Error("offline: connection interrupted");
    return page([comment(40, "Updated comment 40"), comment(41), comment(42)]);
  });
  await click(host.querySelector<HTMLButtonElement>(".flow-card-main")!);
  const bodies = () => Array.from(host.querySelectorAll("aside article .discussion-markdown"), el => el.textContent?.trim());
  expect(bodies()).toEqual(firstPage.map(c => c.body));
  expect(cursors).toEqual([null]);
  await click(button("Load more comments"));
  expect(host.textContent).toContain("connection interrupted");
  expect(bodies()).toEqual(firstPage.map(c => c.body));
  await click(button("Retry comments"));
  expect(cursors).toEqual([null, "comments-page-two", "comments-page-two"]);
  expect(bodies()).toEqual([...firstPage.slice(0, 39).map(c => c.body), "Updated comment 40", "Comment 41", "Comment 42"]);
  expect(host.textContent).not.toContain("Load more comments");
});

test("AC4 Escape from a narrow Board and List detail returns focus to the exact issue trigger", async () => {
  const proto = HTMLDivElement.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, "clientWidth");
  Object.defineProperty(proto, "clientWidth", {configurable: true, get: () => 440});
  try {
    const other = {...issue, ref: {...issue.ref, nodeId:"I_b", number:4, url:issue.ref.url.replace(/3$/, "4")}, title:"Second ticket"};
    await render(async (_login, action, args) => {
      if (action === "list") return page([issue, other]);
      if (action === "comments") return page([]);
      const request = args as {ref: typeof issue.ref};
      return {viewer, issue:{...(request.ref.nodeId === other.ref.nodeId ? other : issue), body:"Fixture"}};
    });
    for (const layout of ["Board", "List"]) {
      await click(button(layout));
      const selector = layout === "Board" ? ".flow-card-main" : "tbody .review-list-link";
      const trigger = Array.from(host.querySelectorAll<HTMLButtonElement>(selector)).find(el => el.textContent?.includes(other.title))!;
      trigger.focus();
      await click(trigger);
      const dialog = host.querySelector<HTMLElement>('aside[role="dialog"][aria-modal="true"]')!;
      expect(dialog?.textContent).toContain(other.title);
      expect(host.querySelector<HTMLElement>(".issues-main")?.hidden).toBe(true);
      expect(dialog.contains(document.activeElement)).toBe(true);
      await act(async () => {
        document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape", bubbles:true, cancelable:true}));
      });
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
      expect(host.querySelector("aside")).toBeNull();
      expect(host.querySelector<HTMLElement>(".issues-main")?.hidden).toBe(false);
      expect(document.activeElement === trigger).toBe(true);
    }
  } finally {
    if (original) Object.defineProperty(proto, "clientWidth", original);
    else Reflect.deleteProperty(proto, "clientWidth");
  }
});

test("every action on an Issue card and list row has visible text", async () => {
  await render(async (_login, action) => {
    if (action === "list") return page([issue, {...issue, ref: {...issue.ref, nodeId: "I_b", number: 4, url: "https://github.com/org/sample/issues/4"},
      work: {stage: "none", canResumePreparation: true}}]);
    throw new Error("Unexpected " + action);
  });
  for (const mode of ["Board", "List"]) {
    await click(button(mode));
    const containers = [...host.querySelectorAll(mode === "Board" ? ".issue-lanes .flow-card" : ".issue-table tbody tr")];
    expect(containers.length).toBe(2);
    for (const container of containers) {
      const controls = [...container.querySelectorAll(".issue-work-row button, .card-actions button, .card-actions a")];
      expect(controls.length).toBeGreaterThan(1);
      for (const control of controls) expect(control.textContent?.trim()).not.toBe("");
    }
  }
  expect(button("Open in session for org/sample#3").textContent).toBe("Open in session");
  expect(button("Flow · Done for org/sample#3").textContent).toBe("Flow · Done");
  expect(button("Create Flow for org/sample#4").textContent).toBe("Create Flow");
  expect(button("Resume preparation for org/sample#4").textContent).toBe("Resume preparation");
});

const other = (number: number, patch: Partial<IssueSummary> = {}): IssueSummary => ({ ...issue, ...patch,
  ref: { ...issue.ref, nodeId: "I_" + number, number, url: "https://github.com/org/sample/issues/" + number } });

test("AC13 the project repository is the default source; the other sources stay selectable", async () => {
  const sources: unknown[] = [];
  await render(async (_login, action, args) => {
    if (action === "list") { sources.push((args as { source: string }).source); return page([issue]); }
    throw new Error("Unexpected " + action);
  });
  expect(sources).toEqual(["repository"]);
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Issue source"]')!;
  expect(select.value).toBe("repository");
  expect([...select.options].map(o => o.textContent)).toEqual(["Project repository", "Assigned to me", "Created by me", "Mentioned", "Subscribed", "GitHub Project"]);
  await act(async () => { select.value = "assigned"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(sources).toEqual(["repository", "assigned"]);
  expect(localStorage.getItem(sourceKey())).toBe("assigned");
});

test("AC13 a stored source preference wins over the project repository default", async () => {
  localStorage.setItem(account + ".source", "assigned");
  const sources: unknown[] = [];
  await render(async (_login, action, args) => {
    if (action === "list") { sources.push((args as { source: string }).source); return page([issue]); }
    throw new Error("Unexpected " + action);
  });
  expect(sources).toEqual(["assigned"]);
  expect(host.querySelector<HTMLSelectElement>('select[aria-label="Issue source"]')!.value).toBe("assigned");
});

test("AC11 issues without a Flow spread over Open and Closed; Closed appears only when the state filter includes it", async () => {
  const rows = [other(5, { work: { stage: "none" } }), other(6, { state: "closed", work: { stage: "none" } }), other(7, { work: { stage: "active" } })];
  const read: Read = async (_login, action, args) => {
    if (action !== "list") throw new Error("Unexpected " + action);
    const { state } = args as { state: string };
    return page(rows.filter(r => state === "all" || r.state === state));
  };
  await render(read);
  expect(lanes()).toEqual(["Open"]);
  expect(host.querySelectorAll('[aria-label="Open"] .flow-card')).toHaveLength(2);
  // The Flow stage is a link on the card, never a column.
  expect(host.querySelector('[aria-label="Open"] [data-slot="flow"] button')?.textContent).toBe("Create Flow");
  expect(button("Flow · In progress for org/sample#7").closest('[aria-label="Open"]')).not.toBeNull();

  await act(() => root.render(null));
  localStorage.setItem(account + ".filters." + JSON.stringify(["repository", null]), JSON.stringify({ filters: { state: "all" }, list: false }));
  await render(read);
  expect(lanes()).toEqual(["Open", "Closed"]);
  expect(host.querySelector('[aria-label="Closed"] .flow-card')?.textContent).toContain("org/sample#6");
  expect(host.querySelectorAll('[aria-label="Open"] .flow-card')).toHaveLength(2);
});

test("AC11 the Flow stage filter is gone and a stored stage preference is ignored", async () => {
  localStorage.setItem(account + ".filters." + JSON.stringify(["repository", null]), JSON.stringify({ filters: { stage: "done", label: "sync" }, list: false }));
  await render(async (_login, action) => {
    if (action === "list") return page([other(5, { work: { stage: "none" } })]);
    throw new Error("Unexpected " + action);
  });
  expect(host.textContent).toContain("org/sample#5");
  expect(host.querySelector('button[aria-label="Remove stage filter"]')).toBeNull();
  expect(host.querySelector('button[aria-label="Remove label filter"]')).not.toBeNull();
  await click(button("Filters (1)"));
  expect(host.textContent).not.toContain("Keryx stage");
  expect(host.textContent).not.toContain("All stages");
});

test("issue ids, titles, people and dates in the detail panel and the list are on the selectable allowlist", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const allow = css.slice(css.indexOf("/* Content people read or copy stays selectable. */"), css.indexOf("user-select: text"));
  for (const selector of ["dd", "td", ".sheet-head h2", ".sheet-head .flow-id", ".review-detail-message", ".review-context strong"])
    expect(allow).toContain(selector);
});

test("My issues shows the issues assigned to the viewer, and a second press shows all again", async () => {
  await render(async (_login, action) => {
    if (action === "list") return page([other(5, { assignees: ["Fixture"] }), other(6, { assignees: ["lee"] }), other(7, { assignees: [] })]);
    throw new Error("Unexpected " + action);
  });
  const mine = button("My issues");
  expect(mine.getAttribute("aria-pressed")).toBe("false");
  expect(host.querySelectorAll(".flow-card")).toHaveLength(3);
  await click(mine);
  expect(button("My issues").getAttribute("aria-pressed")).toBe("true");
  expect([...host.querySelectorAll(".flow-card .flow-id")].map(el => el.textContent)).toEqual(["org/sample#5"]);
  expect(host.querySelector('button[aria-label="Remove assignee filter"]')).not.toBeNull();
  await click(button("My issues"));
  expect(host.querySelectorAll(".flow-card")).toHaveLength(3);
});

test("Author and Assignee are chosen from the people on the loaded issues", async () => {
  await render(async (_login, action) => {
    if (action === "list") return page([other(5, { author: "sam", assignees: ["lee"] }), other(6, { author: "ada", assignees: [] })]);
    throw new Error("Unexpected " + action);
  });
  await click(button("Filters"));
  const groups = [...host.querySelectorAll(".issue-filter-people fieldset")];
  const names = (group: Element) => [...group.querySelectorAll("label span")].map(el => el.textContent);
  expect(groups.map(group => group.querySelector("legend")?.textContent)).toEqual(["Author", "Assignee"]);
  expect(names(groups[0]!)).toEqual(["ada", "fixture", "sam"]);
  expect(names(groups[1]!)).toEqual(["Unassigned", "fixture", "lee"]);
  expect(host.querySelector('input[placeholder="GitHub login"]')).toBeNull();
  const box = (group: Element, name: string) => [...group.querySelectorAll("label")].find(label => label.textContent === name)!.querySelector("input")!;
  await click(box(groups[0]!, "ada"));
  await click(box(groups[1]!, "Unassigned"));
  await click(button("Apply filters"));
  expect([...host.querySelectorAll(".flow-card .flow-id")].map(el => el.textContent)).toEqual(["org/sample#6"]);
  expect(button("Filters (2)")).not.toBeNull();
});

test("AC12 the work row has a Flow slot and a session slot counted from sessions bound through subject", async () => {
  const subject = (number: number, kind = "issue", repo = "Org/Sample") => ({ kind, repo, number, url: "https://github.com/org/sample/issues/" + number });
  const session = (id: string, keryx: Record<string, unknown>): SessionInfo =>
    ({ sessionId: id, cwd: "/fixture", updatedAt: "2026-11-0" + id, _meta: { keryx } }) as SessionInfo;
  const sessions = [
    session("1", { subject: subject(5) }), session("2", { subject: subject(5) }),
    session("3", { subject: subject(5), archivedAt: "2026-11-04" }), session("4", { subject: subject(5, "pr") }),
    session("5", { subject: subject(6) }), session("6", { flow: "001-unrelated" }),
  ];
  const work: string[] = [];
  await render(async (_login, action) => {
    if (action === "list") return page([other(5, { work: { stage: "needs_answer" } }), other(6, { work: { stage: "none" } }), other(7)]);
    throw new Error("Unexpected " + action);
  }, viewer.login, a => work.push(a), sessions);
  const row = (n: number) => [...host.querySelectorAll<HTMLElement>(".issue-work-row")].find(r => r.getAttribute("aria-label") === "Keryx work for org/sample#" + n)!;
  const slots = (n: number) => [...row(n).querySelectorAll("[data-slot] button")].map(b => [b.closest("[data-slot]")!.getAttribute("data-slot"), b.textContent]);
  expect(slots(5)).toEqual([["flow", "Flow · Needs an answer"], ["session", "2 sessions"]]);
  expect(slots(6)).toEqual([["flow", "Create Flow"], ["session", "Session"]]);
  expect(slots(7)).toEqual([["flow", "Flow · Done"], ["session", "Open in session"]]);
  await click(button("2 sessions for org/sample#5"));
  await click(button("Create Flow for org/sample#6"));
  await click(button("Flow · Done for org/sample#7"));
  await click(button("Open in session for org/sample#7"));
  expect(work).toEqual(["open-session", "prepare-flow", "open-flow", "open-session"]);
  await click(button("List"));
  expect(host.querySelectorAll(".issue-table tbody .issue-work-row")).toHaveLength(3);
});

test("the Issue work row's two columns beat the PR row's three whatever order the stylesheets load in", () => {
  const css = readFileSync(new URL("./IssuesBoard.css", import.meta.url), "utf8");
  // Same specificity as `.pr-work-row` (styles/review.css, loaded later) would lose; both classes win.
  expect(css).toMatch(/(^|\n)\.pr-work-row\.issue-work-row \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/);
  expect(css).not.toMatch(/(^|\n)\.issue-work-row \{/);
});

const hasButton = (label: string) => [...host.querySelectorAll("button")].some(b => b.textContent?.trim() === label);

test("AC13 an older keryx that refuses the default repository source offers Assigned to me and an update hint", async () => {
  const sources: string[] = [];
  await render(async (_login, action, args) => {
    if (action !== "list") throw new Error("Unexpected " + action);
    const { source } = args as { source: string };
    sources.push(source);
    if (source === "repository") throw new Error("configuration: Invalid Issues request.");
    return page([issue]);
  });
  const alert = host.querySelector('[role="alert"]')!;
  // Named as Settings names it.
  expect(alert.textContent).toContain("update keryx or choose Bundled keryx in Settings → Desktop");
  expect(alert.textContent).not.toContain("configuration:");
  // Retry would send the same refused request again.
  expect(hasButton("Retry")).toBe(false);
  const fallback = button("Show issues assigned to me");
  fallback.focus();
  await click(fallback);
  expect(sources).toEqual(["repository", "assigned"]);
  expect(localStorage.getItem(sourceKey())).toBe("assigned");
  const select = host.querySelector<HTMLSelectElement>('select[aria-label="Issue source"]')!;
  expect(select.value).toBe("assigned");
  // FE-R3-002: the button is gone with the notice; focus lands on the source select, not the page body.
  expect(fallback.isConnected).toBe(false);
  expect(document.activeElement).toBe(select);
  expect(host.querySelector(".flow-card")?.textContent).toContain(issue.title);
});

test("AC13 a project with no GitHub.com remote, or a repository with Issues turned off, offers Assigned to me instead of Retry", async () => {
  for (const reason of [
    // RG-R4-001: a project folder that is not a Git checkout (src/review/board-github.ts reviewRepositories).
    "configuration: Open a Git project with a GitHub.com remote.",
    "configuration: This project has no GitHub.com fetch remote.",
    "configuration: GitHub has Issues turned off for fork-owner/sample. Choose another source, such as Assigned to me.",
    "configuration: This project's GitHub.com remote names no usable repository.",
  ]) {
    await act(() => root.render(null)); localStorage.clear();
    await render(async (_login, action, args) => {
      if (action !== "list") throw new Error("Unexpected " + action);
      if ((args as { source: string }).source === "repository") throw new Error(reason);
      return page([issue]);
    });
    const alert = host.querySelector('[role="alert"]')!;
    // UX-013: the reason without its machine prefix.
    expect(alert.textContent).toContain(reason.replace("configuration: ", ""));
    expect(alert.textContent).not.toContain("configuration:");
    expect(alert.textContent).toContain("This project's repository issues are not available here.");
    expect(alert.textContent).not.toContain("Bundled keryx");
    expect(hasButton("Retry")).toBe(false);
    await click(button("Show issues assigned to me"));
    expect(host.querySelector(".flow-card")?.textContent).toContain(issue.title);
  }
});

test("TP-R4-003: the board leaves focus where it is on mount and on a source change it did not ask to focus", async () => {
  const outside = document.createElement("button");
  document.body.append(outside);
  try {
    outside.focus();
    await render(async () => page([issue]));
    expect(document.activeElement).toBe(outside);
    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Issue source"]')!;
    select.value = "created";
    await act(async () => { select.dispatchEvent(new Event("change", { bubbles: true })); });
    expect(select.value).toBe("created");
    expect(document.activeElement).toBe(outside);
  } finally { outside.remove(); }
});

test("UX-017: a repository source the person chose gets the same fallback as the default one", async () => {
  localStorage.setItem(sourceKey(), "repository");
  await render(async () => { throw new Error("configuration: This project has no GitHub.com fetch remote."); });
  expect(hasButton("Show issues assigned to me")).toBe(true);
  expect(hasButton("Retry")).toBe(false);
});

test("AR-007/TP-R3-003/RG-R4-001: any other error of the repository source keeps Retry and offers no source switch", async () => {
  // Reasons the CLI really gives for a failure that a retry can fix (src/integrations/issues-github.ts, issues-board.ts).
  for (const reason of [
    "rate-limit: GitHub request limit reached.",
    "unavailable: connection lost",
    "configuration: Refresh before loading the next page.",
  ]) {
    await act(() => root.render(null)); localStorage.clear();
    await render(async () => { throw new Error(reason); });
    expect({ reason, retry: hasButton("Retry"), fallback: hasButton("Show issues assigned to me") }).toEqual({ reason, retry: true, fallback: false });
  }
});

test("AR-007: an Invalid Issues request on a later page is not an older keryx: Retry and the snapshot stay", async () => {
  await render(async (_login, action, args) => {
    if (action !== "list") throw new Error("Unexpected " + action);
    if ("cursor" in args && args.cursor) throw new Error("configuration: Invalid Issues request.");
    return page([issue], "more");
  });
  await click(button("Load more issues"));
  const alert = host.querySelector('[role="alert"]')!;
  expect(alert.textContent).toContain("Showing the last available snapshot.");
  expect(hasButton("Retry")).toBe(true);
  expect(hasButton("Show issues assigned to me")).toBe(false);
});

test("UX-011: the source is stored per project; the fallback in one project leaves another's source alone", async () => {
  const sources: string[] = [];
  const read = (failing: boolean): Read => async (_login, action, args) => {
    if (action !== "list") throw new Error("Unexpected " + action);
    const { source } = args as { source: string };
    sources.push(source);
    if (failing && source === "repository") throw new Error("configuration: This project has no GitHub.com fetch remote.");
    return page([issue]);
  };
  await render(read(true), viewer.login, () => {}, undefined, "/no-remote");
  await click(button("Show issues assigned to me"));
  expect(localStorage.getItem(sourceKey("/no-remote"))).toBe("assigned");
  expect(localStorage.getItem(account + ".source")).toBeNull();
  sources.length = 0;
  await render(read(false), viewer.login, () => {}, undefined, "/with-remote");
  expect(sources).toEqual(["repository"]);
  expect(host.querySelector<HTMLSelectElement>('select[aria-label="Issue source"]')!.value).toBe("repository");
});

test("UX-011: a source stored per account by an earlier Desktop is read until the project has its own", async () => {
  localStorage.setItem(account + ".source", "created");
  localStorage.setItem(sourceKey("/chosen"), "mentioned");
  const sources: string[] = [];
  const read: Read = async (_login, action, args) => {
    if (action !== "list") throw new Error("Unexpected " + action);
    sources.push((args as { source: string }).source);
    return page([issue]);
  };
  await render(read, viewer.login, () => {}, undefined, "/legacy");
  await render(read, viewer.login, () => {}, undefined, "/chosen");
  expect(sources).toEqual(["created", "mentioned"]);
});

test("AC12 the work rows read the bound sessions from one index, not once per row", async () => {
  const reads = new Map<string, number>();
  const sessions = Array.from({ length: 5 }, (_, n) => {
    const id = String(n + 1);
    const meta = { keryx: { subject: { kind: "issue", repo: "org/sample", number: 5, url: "https://github.com/org/sample/issues/5" } } };
    return Object.defineProperty({ sessionId: id, cwd: "/fixture", updatedAt: "2026-11-0" + id }, "_meta", {
      get: () => { reads.set(id, (reads.get(id) ?? 0) + 1); return meta; },
    }) as SessionInfo;
  });
  const rows = Array.from({ length: 12 }, (_, n) => other(n + 5));
  await render(async (_login, action) => {
    if (action === "list") return page(rows);
    throw new Error("Unexpected " + action);
  }, viewer.login, () => {}, sessions);
  expect(button("5 sessions for org/sample#5")).not.toBeUndefined();
  // Read for the index, a few times at most across renders; never once per row (12 rows).
  expect(reads.size).toBe(5);
  for (const count of reads.values()) expect(rows.length).toBeGreaterThan(count);
});

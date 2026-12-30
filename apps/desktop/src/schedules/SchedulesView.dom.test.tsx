import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { DesktopScheduleProject, ScheduleDesktopRequest } from "../platform/schedules";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let SchedulesView: typeof import("./SchedulesView").SchedulesView;
let ToastProvider: typeof import("../components/Toasts").ToastProvider;
let ScheduleRefusal: typeof import("../platform/schedules").ScheduleRefusal;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  SchedulesView = (await import("./SchedulesView")).SchedulesView;
  ToastProvider = (await import("../components/Toasts")).ToastProvider;
  ScheduleRefusal = (await import("../platform/schedules")).ScheduleRefusal;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
afterAll(async () => {
  await React.act(() => root.unmount());
  await unregisterDom();
});
beforeEach(() => localStorage.clear());

const ORCHARD = "/work/orchard";
const run = (at: string, outcome: string, more: object = {}) => ({ id: at, at, outcome, summary: `${outcome} at ${at}`, ...more });
function data(): DesktopScheduleProject[] {
  const request = { name: "overview", cadence: "0 9 * * 1-5", prompt: "Look.", provider: "deepseek", model: "chat", maxSeconds: 600 };
  return [
    { path: ORCHARD, repos: ["octocat/orchard"], schedules: [{
      name: "overview", kind: "task", cron: "0 9 * * 1-5", enabled: true, installed: true, running: false, request,
      runs: [run("2026-01-03T09:00:00Z", "skipped-no-work"), run("2026-01-02T09:00:00Z", "ok", { usd: 0.04, reportPath: "reports/r2.md", summary: "Two need you" })],
    }] },
    { path: "/work/greenhouse", repos: [], schedules: [
      { name: "deps", kind: "task", cron: "0 10 * * 1", enabled: true, installed: true, running: false, request: { ...request, name: "deps" }, runs: [run("2026-01-01T09:00:00Z", "failed")] },
      { name: "digest", kind: "digest", cron: "0 8 * * *", enabled: false, installed: false, running: false, request: { ...request, name: "digest" }, runs: [] },
    ] },
    { path: "/work/broken", repos: [], schedules: [], error: "the schedule store is damaged" },
  ];
}

let asked: ScheduleDesktopRequest[] = [];
let projects: DesktopScheduleProject[] = [];
let answers: Partial<Record<ScheduleDesktopRequest["action"], (request: never) => unknown>> = {};
let continued: [string, string][] = [];

async function open(props: Partial<React.ComponentProps<typeof SchedulesView>> = {}) {
  asked = [];
  continued = [];
  const request = (async (r: ScheduleDesktopRequest) => {
    asked.push(r);
    const own = answers[r.action];
    if (own) return own(r as never);
    switch (r.action) {
      case "list": return { projects };
      case "models": return { current: { provider: "deepseek", model: "chat" }, models: [{ provider: "deepseek", model: "chat", providerLabel: "DeepSeek", free: false, efforts: ["low", "high"] }, { provider: "deepseek", model: "spare", providerLabel: "DeepSeek", free: false, efforts: [] }] };
      case "draft": return { card: [`Schedule "${r.request.name}"`, `prompt: ${r.request.prompt}`], digest: "d1" };
      case "confirm": return { name: r.request.name, paused: r.trial === true, started: r.trial === true };
      case "run-detail": return { run: {}, report: { text: "- outcome: ok\n\n## Report\n\nAll **green**.", truncated: false }, log: { text: "", truncated: false, missing: "no log" } };
      default: return { name: "name" in r ? r.name : "" };
    }
  }) as never;
  await React.act(async () => root.render(null));
  await React.act(async () => root.render(
    <ToastProvider>
      <SchedulesView visible projects={[ORCHARD, "/work/greenhouse", "/work/broken"]} projectNames={new Map([["/work/greenhouse", "Glasshouse"]])} current={ORCHARD}
        onContinue={(project, text) => continued.push([project, text])} request={request} {...props} />
    </ToastProvider>,
  ));
}
beforeEach(() => { projects = data(); answers = {}; });

const buttons = (name: string) => [...host.querySelectorAll<HTMLButtonElement>("button")].filter((b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === name);
async function press(name: string, index = 0) {
  const button = buttons(name)[index];
  if (!button) throw new Error(`no button "${name}"`);
  if (button.disabled) throw new Error(`"${name}" is disabled`);
  await React.act(async () => button.click());
}
const field = (label: string) => {
  const found = [...host.querySelectorAll("label.field")].find((l) => l.querySelector(".field-label")?.textContent === label)?.querySelector<HTMLInputElement>("input, textarea, select");
  if (!found) throw new Error(`no field "${label}"`);
  return found;
};
async function type(label: string, value: string) {
  const el = field(label);
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
}
const row = (name: string) => host.querySelector(`[data-task="${name}"]`)?.textContent ?? "";
const dialog = () => host.querySelector('[role="dialog"]')?.textContent ?? "";
const actions = () => asked.map((r) => r.action).filter((a) => a !== "list" && a !== "models");

test("lists the tasks of every project; one that cannot be read does not hide the others", async () => {
  await open();
  expect(asked[0]).toEqual({ action: "list", projects: [ORCHARD, "/work/greenhouse", "/work/broken"] });
  expect(row("overview")).toContain("Weekdays at 09:00");
  expect(row("overview")).toContain("new report");
  expect(row("overview")).toContain("Two need you");
  expect(row("overview")).toContain("1 check since found nothing new");
  expect(row("deps")).toContain("Glasshouse");
  expect(row("deps")).toContain("failed");
  expect(row("deps")).toContain("Fix");
  expect(row("digest")).toContain("paused");
  expect(row("digest")).not.toContain("timer missing");
  expect(host.textContent).toContain("broken: the schedule store is damaged");
});

test("an opened report is no longer new, and can be continued in a chat of its project", async () => {
  await open();
  await press("Two need you");
  expect(dialog()).toContain("All green.");
  await press("Continue in chat");
  expect(continued[0]?.[0]).toBe(ORCHARD);
  expect(continued[0]?.[1]).toContain("reports/r2.md");
  expect(row("overview")).not.toContain("new report");
  expect(row("overview")).toContain("done");
});

test("a task is drafted, shown and stored only after a yes", async () => {
  await open();
  await press("New task");
  await press("Save");
  expect(actions()).toEqual([]);
  expect(host.textContent).toContain("Say what to do.");

  await type("Name", "my watch");
  await type("What to do", "Line one\n\n\"two\"");
  await press("Save");
  expect(dialog()).toContain('Schedule "my-watch"');
  await press("Cancel");
  expect(actions()).toEqual(["draft"]);

  await press("Save");
  await press("Save", 1);
  const confirm = asked.find((r) => r.action === "confirm");
  expect(confirm).toMatchObject({ project: ORCHARD, digest: "d1", trial: false, request: { name: "my-watch", prompt: "Line one\n\n\"two\"", provider: "deepseek", model: "chat" } });
  expect(host.querySelector("[data-schedules]")?.getAttribute("data-schedules")).toBe("list");
});

test("a test run saves the task paused and stays on it, ready to be turned on", async () => {
  await open();
  await press("New task");
  await press("Commit summary");
  await press("Test run");
  expect(dialog()).toContain("The timer stays off");
  const saved = { ...projects[0]!.schedules[0]!, name: "commit-summary", enabled: false, installed: false, runs: [run("2026-01-04T09:00:00Z", "ok", { reportPath: "r" })] };
  projects = [{ ...projects[0]!, schedules: [saved] }];
  await press("Save and run once");
  expect(asked.find((r) => r.action === "confirm")).toMatchObject({ trial: true });
  expect(host.querySelector("h1")?.textContent).toBe("commit-summary");
  expect(host.textContent).toContain("The test run is done");
  await press("Turn on");
  expect(asked).toContainEqual({ action: "resume", project: ORCHARD, name: "commit-summary" });
});

test("the effort is chosen with the model and kept with the task", async () => {
  await open();
  await press("New task");
  await type("Name", "deep");
  await type("What to do", "Think.");
  const picker = host.querySelector<HTMLButtonElement>(".schedules-model")!;
  await React.act(async () => picker.click());
  const high = [...document.querySelectorAll<HTMLButtonElement>('[data-picker-list="effort"] button')].find((b) => b.textContent === "high");
  await React.act(async () => high!.click());
  expect(picker.textContent).toContain("effort high");
  await press("Save");
  expect(asked.find((r) => r.action === "draft")).toMatchObject({ request: { effort: "high" } });
});

test("editing names the task it replaces; a refusal is shown and keeps the text", async () => {
  await open();
  await press("Open");
  expect(field("What to do").value).toBe("Look.");
  expect(buttons("Save")[0]?.disabled).toBe(true);
  await type("What to do", "Look again.");
  answers.draft = () => { throw new ScheduleRefusal(["the model has no key", "the repository is not yours"]); };
  await press("Save");
  expect(asked.find((r) => r.action === "draft")).toMatchObject({ replaces: "overview", request: { prompt: "Look again." } });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("the repository is not yours");
  expect(field("What to do").value).toBe("Look again.");
  await press("Back to schedules");
  expect(dialog()).toContain("Leave without saving?");
  await press("Discard changes");
  expect(row("overview")).not.toBe("");
});

test("a run whose check script did not work says so", async () => {
  const task = projects[0]!.schedules[0]!;
  projects = [{ ...projects[0]!, schedules: [{ ...task, enabled: false, runs: [run("2026-01-04T09:00:00Z", "ok", { reportPath: "r", checkFailed: "exit 128" })] }] }];
  await open();
  expect(row("overview")).toContain("The check script does not work");
  await press("Open");
  expect(host.textContent).toContain("The test run is done, but the check script does not work: exit 128");
});

test("a run the second model did says so, in the list and in its report", async () => {
  const task = projects[0]!.schedules[0]!;
  const fallback = { model: "spare/s", reason: "the model did not answer" };
  projects = [{ ...projects[0]!, schedules: [{ ...task, runs: [run("2026-01-04T09:00:00Z", "ok", { reportPath: "r", summary: "All is well.", fallback })] }] }];
  await open();
  expect(row("overview")).toContain("Done by the second model, spare/s");
  await press("All is well.");
  expect(dialog()).toContain("Done by the second model, spare/s. The task's own model did not do the run: the model did not answer");
});

test("a finished one-time task has no timer to pause, and asks for a new time", async () => {
  const task = projects[0]!.schedules[0]!;
  projects = [{ ...projects[0]!, schedules: [{ ...task, once: "done", installed: false, request: { ...task.request, cadence: "2026-01-02T09:00" } }] }];
  await open();
  expect(row("overview")).toContain("finished");
  expect(row("overview")).not.toContain("timer missing");
  await press("Open");
  expect(buttons("Pause").length + buttons("Turn on").length).toBe(0);
  expect(host.textContent).toContain("This time has passed.");
  await type("What to do", "Again.");
  await press("Save");
  expect(actions()).toEqual([]);
});

test("a new task runs in a project session; what it may send is ticked one by one, and the sandbox shows its own access", async () => {
  await open();
  await press("New task");
  await type("Name", "stats");
  await type("What to do", "Update the folio.");
  const box = (label: string) => [...host.querySelectorAll<HTMLLabelElement>("label.field-check")].find((entry) => entry.textContent?.includes(label))?.querySelector("input");
  expect(box("Push to branches")?.checked).toBe(false);
  expect(box("Post comments")?.checked).toBe(false);
  expect(host.textContent).not.toContain("Network for commands");
  await React.act(async () => box("Post comments")!.click());
  await press("Save");
  const drafts = () => asked.filter((r) => r.action === "draft").map((r) => (r as { request: object }).request);
  expect(drafts()[0]).toMatchObject({ session: { allow: ["post-comments"] }, maxSeconds: 1800 });
  expect(drafts()[0]).not.toHaveProperty("permissionMode");
  await press("Cancel");
  const place = [...host.querySelectorAll("select")].find((entry) => [...entry.options].some((option) => option.value === "sandbox"))!;
  await React.act(async () => {
    place.value = "sandbox";
    place.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.textContent).toContain("Network for commands");
  await press("Save");
  expect(drafts()[1]).toMatchObject({ permissionMode: "ask", network: "off", maxSeconds: 600 });
  expect(drafts()[1]).not.toHaveProperty("session");
});

test("a second model is chosen and taken away", async () => {
  await open();
  await press("New task");
  await type("Name", "two");
  await type("What to do", "Look.");
  const picker = host.querySelectorAll<HTMLButtonElement>(".schedules-model")[1]!;
  await React.act(async () => picker.click());
  expect(document.querySelector(".model-picker-effort")).toBeNull();
  const row = [...document.querySelectorAll<HTMLButtonElement>('[data-picker-list="models"] button')].find((b) => b.textContent?.includes("spare"))!;
  await React.act(async () => row.click());
  await press("Save");
  expect(asked.find((r) => r.action === "draft")).toMatchObject({ request: { model: "chat", fallback: { provider: "deepseek", model: "spare" } } });
  await press("Cancel");
  await press("Use no second model");
  await press("Save");
  expect((asked.filter((r) => r.action === "draft")[1] as { request: object }).request).not.toMatchObject({ fallback: {} });
});

test("removing asks first; an unchanged task runs without being saved again", async () => {
  await open();
  await press("Open");
  await press("Run now");
  await press("Remove");
  expect(actions()).toEqual(["run"]);
  await press("Remove", 1);
  expect(actions()).toEqual(["run", "remove"]);
});

test("a digest has no form here, only its runs and controls", async () => {
  await open();
  await press("digest");
  expect(host.querySelector("textarea")).toBeNull();
  expect(host.textContent).toContain("This is a GitHub digest");
  expect(buttons("Save").length).toBe(0);
  expect(buttons("Turn on").length).toBe(1);
});

test("an older keryx is named instead of an empty list", async () => {
  answers.list = () => { throw new Error("The selected Keryx CLI does not support the Schedules screen."); };
  await open();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("does not support");
  expect(host.textContent).not.toContain("No tasks yet");
  expect(buttons("New task")[0]?.disabled).toBe(true);
});

test("nothing is asked while the screen is hidden or the projects are not known", async () => {
  await open({ visible: false });
  expect(asked).toEqual([]);
  await open({ projects: "failed" });
  expect(asked).toEqual([]);
  expect(host.textContent).toContain("could not read its list of projects");
});

const chatTask = (nonce: string, more: object = {}, replaces?: string) => ({
  nonce, onReturn: () => { returned += 1; },
  draft: { project: ORCHARD, ...(replaces ? { replaces } : {}), request: { name: "watch", cadence: "*/30 9-20 * * *", prompt: "Look at CI.", provider: "deepseek", model: "chat", effort: "high" as const, ceilingUsd: 2, tools: ["gh.run.list"], repos: ["octocat/orchard"], ...more } },
});
let returned = 0;

test("a task agreed in a chat opens filled in, leads back to the chat, and is stored only after a yes", async () => {
  returned = 0;
  await open({ chatTask: chatTask("n1") });
  expect(host.querySelector("h1")?.textContent).toBe("New task");
  expect(field("What to do").value).toBe("Look at CI.");
  expect(field("Name").value).toBe("watch");
  expect(host.textContent).toContain("Nothing is saved until you press Save");
  expect(actions()).toEqual([]);
  await press("Back to the discussion");
  expect(returned).toBe(1);
  await type("What to do", "Look at CI twice.");
  await press("Save");
  // What the form does not show travels with it.
  expect(asked.find((r) => r.action === "draft")).toMatchObject({ project: ORCHARD, request: { cadence: "*/30 9-20 * * *", prompt: "Look at CI twice.", effort: "high", ceilingUsd: 2, tools: ["gh.run.list"] } });
  expect(actions()).toEqual(["draft"]);
});

test("a change to a stored task opens that task, and the next version from the chat does not discard edits unasked", async () => {
  await open();
  const view = (task: ReturnType<typeof chatTask>) => React.act(async () => root.render(
    <ToastProvider>
      <SchedulesView visible projects={[ORCHARD]} projectNames={new Map()} current={ORCHARD} onContinue={() => {}} chatTask={task}
        request={(async (r: ScheduleDesktopRequest) => { asked.push(r); return r.action === "list" ? { projects } : r.action === "models" ? { current: null, models: [] } : { card: ["card"], digest: "d" }; }) as never} />
    </ToastProvider>,
  ));
  const change = (nonce: string, prompt: string) => chatTask(nonce, { name: "overview", prompt }, "overview");
  await view(change("n1", "First."));
  expect(host.querySelector("h1")?.textContent).toBe("overview");
  // Not touched by hand: replaced at once.
  await view(change("n2", "Second."));
  expect(field("What to do").value).toBe("Second.");
  await type("What to do", "Mine.");
  await view(change("n3", "Third."));
  expect(dialog()).toContain("Replace your changes?");
  await press("Keep mine");
  expect(field("What to do").value).toBe("Mine.");
  await view(change("n4", "Fourth."));
  await press("Open the new version");
  expect(field("What to do").value).toBe("Fourth.");
  await press("Save");
  expect(asked.find((r) => r.action === "draft")).toMatchObject({ replaces: "overview", request: { prompt: "Fourth." } });
});

test("a project Desktop does not know yet is read for the chat's task", async () => {
  const task = chatTask("n1");
  projects = [];
  await open({ chatTask: { ...task, draft: { ...task.draft, project: "/work/new" } } });
  expect(host.querySelector('[data-schedules="opening"]')).not.toBeNull();
  expect(asked.filter((r) => r.action === "list").at(-1)).toMatchObject({ projects: ["/work/new", ORCHARD, "/work/greenhouse", "/work/broken"] });
});

async function check(label: string) {
  const box = [...host.querySelectorAll("label.field-check")].find((l) => l.textContent?.trim() === label)?.querySelector("input");
  if (!box) throw new Error(`no checkbox "${label}"`);
  if (box.disabled) throw new Error(`"${label}" is disabled`);
  await React.act(async () => box.click());
}

test("a task that works on code asks for what it may send, and starts with nothing allowed", async () => {
  await open();
  await press("New task");
  await press("Work on code");
  expect(host.textContent).not.toContain("Network for commands");
  expect(host.querySelectorAll(".schedules-allow input:disabled").length).toBe(2);
  await check("Repair my open pull requests: conflicts, failed CI, review comments");
  await check("Review pull requests that ask for my review");
  await check("Publish reviews as comments in my name");
  await type("Name", "my-prs");
  await press("Save");
  const draft = asked.find((r) => r.action === "draft");
  expect(draft).toMatchObject({ request: { name: "my-prs", prompt: "", permissionMode: "trust", network: "off", work: { sources: ["prs", "reviews"], maxItems: 3, allow: ["publish-reviews"] } } });
});

const waiting = { id: "r1", schedule: "my-prs", kind: "pr-fix" as const, number: 12, title: "Prune early", url: "https://github.com/octocat/orchard/pull/12", reason: "CI failed", summary: "Fixed the lint error", at: "2026-01-03T10:00:00Z" };

test("a waiting result is shown whole and sent only by its button, with the digest that was shown", async () => {
  // Also for a project that has no tasks any more.
  projects = [{ ...data()[0]!, schedules: [], results: [waiting] }];
  answers = { "result-card": () => ({ title: "Push the fix to #12", card: ["branch: early", "+ the whole diff"], digest: "c1" }), "result-publish": () => { projects = [{ ...projects[0]!, results: [] }]; return {}; } };
  await open();
  expect(host.textContent).toContain("#12 Prune early");
  await press("Review");
  expect(dialog()).toContain("+ the whole diff");
  expect(actions()).toEqual(["result-card"]);
  await press("Push the fix");
  expect(asked.find((r) => r.action === "result-publish")).toEqual({ action: "result-publish", project: ORCHARD, id: "r1", digest: "c1" });
  expect(dialog()).toBe("");
  expect(host.textContent).not.toContain("#12 Prune early");
});

test("a result that can no longer be sent says why and can only be dropped, after a yes", async () => {
  projects = [{ ...data()[0]!, results: [waiting] }];
  answers = { "result-card": () => { throw new ScheduleRefusal(["The pull request has new commits."]); } };
  await open();
  await press("Review");
  expect(dialog()).toContain("The pull request has new commits.");
  expect(buttons("Push the fix")[0]!.disabled).toBe(true);
  await press("Drop");
  expect(actions()).toEqual(["result-card"]);
  await press("Drop it");
  expect(actions()).toEqual(["result-card", "result-discard"]);
});

test("a refused send takes the card away: it has to be read again", async () => {
  projects = [{ ...data()[0]!, results: [waiting] }];
  answers = { "result-card": () => ({ title: "Push", card: ["diff"], digest: "c1" }), "result-publish": () => { throw new ScheduleRefusal(["It changed since it was shown."]); } };
  await open();
  await press("Review");
  await press("Push the fix");
  expect(dialog()).toContain("It changed since it was shown.");
  expect(buttons("Push the fix")[0]!.disabled).toBe(true);
});

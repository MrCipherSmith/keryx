import { expect, test } from "bun:test";
import type { DesktopSchedule, DesktopScheduleProject, DesktopTaskRequest } from "../platform/schedules";
import { TEMPLATES, formErrors, formOf, modelNote, newForm, overlapNote, requestOf, withSession, withSource, withTemplate, withWork, type TaskForm } from "./taskForm";

const project: DesktopScheduleProject = { path: "/work/orchard", repos: ["octocat/orchard", "fork/orchard"], schedules: [] };
const filled: TaskForm = { ...newForm(project, { provider: "deepseek", model: "chat" }), name: "daily", prompt: "Look.\n\n- \"quoted\"\tand don't trim\n" };
const sandboxed: TaskForm = { ...filled, ...withSession(filled, false) };
const stored = (request: DesktopTaskRequest): DesktopSchedule => ({ name: request.name, kind: "task", cron: request.cadence, enabled: true, installed: true, running: false, request, runs: [] });

test("a new task runs in a project session that sends nothing, and its prompt is sent as typed", () => {
  expect(formErrors(filled)).toEqual({});
  const own = { name: "daily", cadence: "0 9 * * 1-5", prompt: filled.prompt, provider: "deepseek", model: "chat" };
  expect(requestOf(filled)).toEqual({ ...own, maxSeconds: 1800, session: { allow: [] } });
  // The sandbox starts with nothing beyond reading the project.
  expect(requestOf({ ...filled, ...withSession(filled, false) })).toEqual({ ...own, maxSeconds: 600, permissionMode: "ask", network: "off" });
});

test("a session keeps what it may send through opening and saving, and loses it with the move to the sandbox", () => {
  const request: DesktopTaskRequest = { ...requestOf(filled), session: { allow: ["post-comments"] }, gate: { script: { text: "echo", interpreter: "sh" }, onlyNew: true } };
  const form = formOf(project, stored(request));
  expect(requestOf(form, request)).toEqual(request);
  const moved = { ...form, ...withSession(form, false) };
  expect(requestOf(moved, request).session).toBeUndefined();
  expect(requestOf({ ...moved, ...withSession(moved, true) }, request).session).toEqual({ allow: [] });
  // Access chosen for the sandbox is not asked for in a session.
  expect(requestOf({ ...form, tools: ["gh.pr.list"], network: "full" }, request)).toEqual(request);
});

test("opening a stored task and saving it unchanged asks for the same task", () => {
  const request: DesktopTaskRequest = {
    name: "watch", cadence: "*/10 9-20 * * 1-5", prompt: "Watch.", provider: "p", model: "m", effort: "high", rates: { inputUsdPerMTok: 1, outputUsdPerMTok: 2 }, ceilingUsd: 0.5, maxSeconds: 90,
    permissionMode: "trust", network: "allowlist", domains: ["api.example.com"], ports: [8443], tools: ["gh.pr.list"], repos: ["octocat/orchard"],
    gate: { script: { text: "echo\n", interpreter: "bash" }, onlyNew: false, timeoutSeconds: 30, failOn: ["^ERROR"] },
  };
  expect(requestOf(formOf(project, stored(request)), request)).toEqual(request);
  const program: DesktopTaskRequest = { ...request, gate: { command: ["/usr/local/bin/check", "--all"], onlyNew: true } };
  expect(requestOf(formOf(project, stored(program)), program)).toEqual(program);
});

test("another model drops the old model's price, and access that was turned off is not carried over", () => {
  const request: DesktopTaskRequest = { ...requestOf(sandboxed), rates: { inputUsdPerMTok: 1, outputUsdPerMTok: 2 }, tools: ["gh.pr.list"], repos: ["octocat/orchard"], gate: { script: { text: "echo" } } };
  const next = requestOf({ ...formOf(project, stored(request)), model: "other", tools: [], check: false }, request);
  expect(Object.keys(next).filter((field) => ["rates", "tools", "repos", "gate"].includes(field))).toEqual([]);
});

test("one run and a second model survive opening and saving", () => {
  const request: DesktopTaskRequest = { ...requestOf(filled), cadence: "2099-01-05T10:00", fallback: { provider: "spare", model: "m" } };
  const form = formOf(project, stored(request));
  expect(requestOf(form, request)).toEqual(request);
  expect(requestOf({ ...form, fallback: undefined }, request)).not.toEqual(request);
  expect(formErrors({ ...form, fallback: { provider: form.provider, model: form.model } }).fallback).toContain("another model");
  expect(formErrors(formOf(project, stored({ ...request, cadence: "2020-01-05T10:00" }))).when).toContain("passed");
});

test("every field that needs work is named", () => {
  const errors = formErrors({ ...newForm(undefined, null), session: false, name: "two words", maxMinutes: "0", network: "allowlist", tools: ["gh.pr.list"], repos: "orchard", check: true });
  expect(Object.keys(errors).sort()).toEqual(["check", "domains", "maxMinutes", "model", "name", "project", "prompt", "repos"]);
  expect(formErrors(filled, ["daily"]).name).toContain("already");
  expect(formErrors({ ...filled, prompt: "x".repeat(20_001) }).prompt).toContain("20,000");
});

test("a task that works on code survives opening and saving, and needs no notes", () => {
  const base: DesktopTaskRequest = {
    ...requestOf(sandboxed), prompt: "", permissionMode: "trust", tools: ["gh.pr.view"], repos: ["octocat/orchard"],
    work: { sources: ["prs", "issues"], issueLabel: "agent", maxItems: 4, allow: ["push-fixes"] },
  };
  const form = formOf(project, stored(base));
  expect(formErrors(form)).toEqual({});
  expect(requestOf(form, base)).toEqual(base);
  expect(Object.keys(formErrors({ ...form, workSources: [], workMax: "11" })).sort()).toEqual(["work", "workMax"]);
  // The label belongs to issues, and a second model to reports.
  expect(requestOf({ ...form, ...withSource(form, "issues", false), fallback: { provider: "p", model: "m" } }, base)).toEqual({ ...base, work: { sources: ["prs"], maxItems: 4, allow: ["push-fixes"] } });
});

test("work on code starts with nothing allowed, and giving up a kind of work gives up its permission", () => {
  const form = withWork({ ...sandboxed, network: "full", tools: ["gh.pr.list"], check: true }, true, project);
  expect(form).toMatchObject({ workAllow: [], commands: "trust", maxMinutes: "30" });
  const both = { ...form, ...withSource(form, "reviews", true) };
  const request = requestOf(both);
  expect(request).toMatchObject({ network: "off", work: { sources: ["reviews"], maxItems: 3, allow: [] } });
  expect(Object.keys(request).filter((field) => ["tools", "gate", "domains"].includes(field))).toEqual([]);
  expect(withSource({ ...both, workAllow: ["publish-reviews"] }, "reviews", false)).toEqual({ workSources: [], workAllow: [] });
  const report = withWork(both, false, project);
  expect(report).toMatchObject({ commands: "ask", maxMinutes: "10" });
  expect(requestOf(report, request).work).toBeUndefined();
});

test("a template fills the prompt, the time and the access, and keeps a name that was typed", () => {
  const pulls = TEMPLATES.find((template) => template.id === "pulls")!;
  const form = withTemplate(filled, pulls);
  expect(form).toMatchObject({ name: "daily", prompt: pulls.prompt, repos: "octocat/orchard" });
  expect(form.tools).toContain("gh.pr.review-requested");
  for (const template of TEMPLATES) expect(formErrors(withTemplate({ ...filled, name: "" }, template))).toEqual({});
});

test("says when a run can last into the next one", () => {
  const often: TaskForm = { ...filled, timing: { ...filled.timing, repeat: true, every: 10 } };
  expect(overlapNote(often)).toContain("10 min");
  expect(overlapNote({ ...often, maxMinutes: "9" })).toBeUndefined();
  // A second model starts again, so the two together take twice as long.
  expect(overlapNote({ ...often, maxMinutes: "9", fallback: { provider: "p", model: "m" } })).toContain("18 min");
  // Work on code has that time for each of its items.
  expect(overlapNote({ ...often, maxMinutes: "9", work: true, workMax: "3" })).toContain("27 min");
});

test("the price is the model's, and a model that is not connected is said to be so", () => {
  const models = [{ provider: "deepseek", model: "chat", providerLabel: "DeepSeek", free: false, efforts: [], rates: { inputUsdPerMTok: 3, outputUsdPerMTok: 15 } }];
  expect(modelNote(models, filled)).toEqual({ found: true, text: "Connected · $3 in / $15 out per 1M tokens" });
  expect(modelNote(models, { ...filled, model: "gone" })?.found).toBe(false);
  expect(modelNote(undefined, filled)).toBeUndefined();
});

test("a request without a time limit opens with the limit of its kind of task", () => {
  const minutes = (extra: Partial<DesktopTaskRequest>) =>
    formOf(project, stored({ name: "daily", cadence: "0 9 * * *", prompt: "Look.", provider: "p", model: "m", ...extra })).maxMinutes;
  expect(minutes({ session: { allow: [] } })).toBe("30");
  expect(minutes({ work: { sources: ["issues"], issueLabel: "agent" } })).toBe("30");
  expect(minutes({})).toBe("10");
  expect(minutes({ session: { allow: [] }, maxSeconds: 720 })).toBe("12");
});

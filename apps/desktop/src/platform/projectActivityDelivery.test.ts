import { expect, test } from "bun:test";
import { ProjectActivityDelivery } from "./projectActivityDelivery";
import type { ActiveProjectSession, ProjectExitWork } from "./projects";

function gate() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const done = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
  return { done, resolve, reject };
}

function transport() {
  const calls: { command: string; payload: Record<string, unknown>; reply: ReturnType<typeof gate> }[] = [];
  let arrived = gate();
  const delivery = new ProjectActivityDelivery((command, payload) => {
    const reply = gate();
    calls.push({ command, payload, reply });
    arrived.resolve();
    arrived = gate();
    return reply.done;
  });
  let next = 0;
  async function take(command: string) {
    if (!calls[next]) await arrived.done;
    const call = calls[next++]!;
    expect(call.command).toBe(command);
    return call;
  }
  async function register(cwd: string) {
    const done = delivery.register(cwd);
    const call = await take("project_register");
    call.reply.resolve();
    await done;
    return call.payload.registration;
  }
  return { delivery, calls, take, register };
}

const idle: ProjectExitWork = { activeTurns: 0, backgroundTasks: 0, waitingSessions: 0, queuedMessages: 0, drafts: 0 };
const drafting = { ...idle, drafts: 1 };
const rows = (title: string): ActiveProjectSession[] => [{ id: "s", title, status: "working" }];

test("registers a project before sending only its latest work and menu", async () => {
  const { delivery, calls, take } = transport();
  const a = delivery.register("/a");
  const first = await take("project_register");
  const obsolete = delivery.sessions("/a", rows("old"));
  const b = delivery.register("/b");
  const superseded = delivery.work("/b", "idle", idle);
  const work = delivery.work("/b", "busy", drafting);
  const menu = delivery.sessions("/b", rows("current"));
  await Promise.all([obsolete, superseded, delivery.work("/a", "idle", idle)]);
  expect(calls.length).toBe(1);
  first.reply.resolve();
  await a;
  const second = await take("project_register");
  expect(second.payload.cwd).toBe("/b");
  expect(second.payload.registration).not.toBe(first.payload.registration);
  expect(calls.length).toBe(2);
  second.reply.resolve();
  await b;
  const reported = await take("project_exit_work");
  expect(reported.payload).toEqual({ registration: second.payload.registration, revision: 1, activity: "busy", work: drafting });
  const list = await take("project_activity");
  expect(list.payload).toEqual({ registration: second.payload.registration, revision: 1, sessions: rows("current") });
  reported.reply.resolve();
  list.reply.resolve();
  await Promise.all([work, menu]);
});

test("delivers work immediately during slow IPC and coalesces pending menu snapshots", async () => {
  const { delivery, calls, take, register } = transport();
  await register("/a");
  const first = delivery.sessions("/a", rows("first"));
  const blocked = await take("project_activity");
  const obsolete = Array.from({ length: 100 }, (_, i) => delivery.sessions("/a", rows(String(i))));
  const last = delivery.sessions("/a", rows("last"));
  await Promise.all(obsolete);
  expect(calls.length).toBe(2);

  const oldWork = delivery.work("/a", "idle", idle);
  const oldCall = await take("project_exit_work");
  const newWork = delivery.work("/a", "idle", drafting);
  const newCall = await take("project_exit_work");
  expect(newCall.payload.revision).toBe(2);
  newCall.reply.resolve();
  await newWork;
  const rejected = oldWork.catch(error => error);
  oldCall.reply.reject(new Error("late"));
  expect(await rejected).toEqual(new Error("late"));
  await delivery.work("/a", "idle", drafting);
  expect(calls.length).toBe(4);
  blocked.reply.resolve();
  const latest = await take("project_activity");
  expect(latest.payload.sessions).toEqual(rows("last"));
  expect(latest.payload.revision).toBe(2);
  latest.reply.resolve();
  await Promise.all([first, last]);
  await delivery.sessions("/a", rows("last"));
  expect(calls.length).toBe(5);
});

test("propagates failures and resends an identical snapshot on a subsequent call", async () => {
  const { delivery, calls, take, register } = transport();
  await register("/a");
  const work = delivery.work("/a", "busy", drafting);
  const list = delivery.sessions("/a", rows("first"));
  const workCall = await take("project_exit_work");
  const menuCall = await take("project_activity");
  const failedWork = work.catch(error => error);
  const failedMenu = list.catch(error => error);
  workCall.reply.reject(new Error("offline"));
  menuCall.reply.reject(new Error("offline"));
  expect(await Promise.all([failedWork, failedMenu])).toEqual([new Error("offline"), new Error("offline")]);
  expect(calls.length).toBe(3);
  const retryWork = delivery.work("/a", "busy", drafting);
  const retryMenu = delivery.sessions("/a", rows("first"));
  (await take("project_exit_work")).reply.resolve();
  (await take("project_activity")).reply.resolve();
  await Promise.all([retryWork, retryMenu]);
});

test("re-registering the same project replays its latest reports after failed delivery", async () => {
  const { delivery, take, register } = transport();
  const oldToken = await register("/a");
  const failedWork = delivery.work("/a", "busy", drafting).catch(error => error);
  const failedMenu = delivery.sessions("/a", rows("keep")).catch(error => error);
  const offline = new Error("offline");
  (await take("project_exit_work")).reply.reject(offline);
  (await take("project_activity")).reply.reject(offline);
  expect(await Promise.all([failedWork, failedMenu])).toEqual([offline, offline]);

  const registration = await register("/a");
  expect(registration).not.toBe(oldToken);
  const work = await take("project_exit_work");
  const menu = await take("project_activity");
  expect(work.payload).toEqual({ registration, revision: 1, activity: "busy", work: drafting });
  expect(menu.payload).toEqual({ registration, revision: 1, sessions: rows("keep") });
  work.reply.resolve();
  menu.reply.resolve();
});

test("restores latest reports after an explicit retry of a failed registration", async () => {
  const { delivery, calls, take, register } = transport();
  const failedRegistration = delivery.register("/a").catch(error => error);
  const first = await take("project_register");
  const failedReport = delivery.work("/a", "idle", idle).catch(error => error);
  first.reply.reject(new Error("offline"));
  expect(await Promise.all([failedRegistration, failedReport])).toEqual([new Error("offline"), new Error("offline")]);
  expect(await delivery.work("/a", "busy", drafting).catch(error => error)).toEqual(new Error("offline"));
  expect(await delivery.sessions("/a", rows("new")).catch(error => error)).toEqual(new Error("offline"));
  expect(calls.length).toBe(1);
  const token = await register("/a");
  const work = await take("project_exit_work");
  const menu = await take("project_activity");
  expect(work.payload).toEqual({ registration: token, revision: 1, activity: "busy", work: drafting });
  expect(menu.payload.sessions).toEqual(rows("new"));
  work.reply.resolve();
  menu.reply.resolve();
});

test("a replacement project sends reports before its predecessor's acknowledgements", async () => {
  const { delivery, calls, take, register } = transport();
  const oldToken = await register("/a");
  const oldWork = delivery.work("/a", "idle", idle);
  const oldMenu = delivery.sessions("/a", rows("old"));
  const oldWorkCall = await take("project_exit_work");
  const oldMenuCall = await take("project_activity");
  const queued = delivery.sessions("/a", rows("stale"));
  const newToken = await register("/b");
  expect(newToken).not.toBe(oldToken);
  await queued;
  const newMenu = delivery.sessions("/b", rows("new"));
  const newWork = delivery.work("/b", "busy", drafting);
  (await take("project_activity")).reply.resolve();
  (await take("project_exit_work")).reply.resolve();
  await Promise.all([newWork, newMenu]);
  oldMenuCall.reply.resolve();
  oldWorkCall.reply.resolve();
  await Promise.all([oldWork, oldMenu, delivery.sessions("/a", rows("stale"))]);
  expect(calls.length).toBe(6);
});

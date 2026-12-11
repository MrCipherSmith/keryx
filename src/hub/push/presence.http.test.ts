import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { LiveShellContext } from "../../remote-control/live-shell";
import { success } from "../remote-v2/fixture.test-support";
import { agentToken, bearer, errorCode, operatorToken, origin, type Person } from "../session-sync/hub-harness.test-support";
import { PUSH_PRESENCE_SECONDS_DEFAULT, PUSH_REQUEST_MAX_BYTES, pushPresencePath, type PushPresenceRequest } from "./contract";
import { busyTurn, createMachineHub, device, elapse, plantedApproval, received, shareShell, type Device, type MachineHub, type SharedShell } from "./machine-hub.test-support";
import { recordingFetch } from "./push-receiver.test-support";

let hub: MachineHub;
let service: ReturnType<typeof recordingFetch>;

const WINDOW_MS = PUSH_PRESENCE_SECONDS_DEFAULT * 1000;
const open = async (presenceSeconds?: number): Promise<void> => {
  hub = await createMachineHub({ prefix: "hub-push-presence-", fetch: service.fetch, ...(presenceSeconds === undefined ? {} : { push: { presenceSeconds } }) });
};
const other = (): Promise<Person> => hub.signIn({ sub: "other", email: "other@example.com" });
const report = (person: Person, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  hub.h.call(pushPresencePath(), "POST", { ...person.headers, "Idempotency-Key": randomUUID(), ...headers }, body);
const present = async (person: Person, shell: SharedShell): Promise<void> => {
  const response = await report(person, { projectId: hub.project.id, kind: "shell", id: shell.shellId } satisfies PushPresenceRequest);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
};
const types = async (shell: SharedShell, target: Device): Promise<string[]> => {
  await hub.settle();
  return received(service.requests, target, { kind: "shell", projectId: hub.project.id, id: shell.shellId });
};
/** A shell in a running turn whose every `ask()` is one new question-waiting trigger; nothing in it looks like activity at the terminal. */
async function askingShell(): Promise<SharedShell & { ask(): Promise<void> }> {
  const shell = await shareShell(hub);
  const turn = busyTurn();
  const phase = (value: NonNullable<LiveShellContext["phase"]>) => shell.update({ ...turn, context: { phase: value } });
  await phase("working");
  return { ...shell, ask: async () => { await phase("waiting-input"); await phase("working"); } };
}

/**
 * What an operator who is not the author of the shell receives out of `types`: a push that asks for an action
 * (an approval or a question waiting) goes to the author alone, the rest goes to every operator of the project.
 */
const informed = (types: string[]): string[] => types.filter((type) => type !== "approval-waiting" && type !== "question-waiting");

beforeEach(() => { service = recordingFetch(); });
afterEach(async () => { await hub?.close(); });

test("a person who reported presence in a session inside the window gets no push for it, and after the window the person gets it again", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const theirs = await device(hub, await other());
  const shell = await askingShell();

  await present(hub.owner, shell);
  await shell.ask();
  expect(await types(shell, mine)).toEqual([]);
  expect(await types(shell, theirs)).toEqual(informed(["question-waiting"]));

  await elapse(hub, WINDOW_MS - 1, [shell]);
  await shell.ask();
  expect(await types(shell, mine)).toEqual([]);
  expect(await types(shell, theirs)).toEqual(informed(["question-waiting", "question-waiting"]));

  await elapse(hub, 1, [shell]);
  await shell.ask();
  expect(await types(shell, mine)).toEqual(["question-waiting"]);
  expect(await types(shell, theirs)).toEqual(informed(["question-waiting", "question-waiting", "question-waiting"]));
});

test("a repeated presence report moves the window forward", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const theirs = await device(hub, await other());
  const shell = await askingShell();
  await present(hub.owner, shell);
  await elapse(hub, WINDOW_MS - 1, [shell]);
  await present(hub.owner, shell);
  await elapse(hub, WINDOW_MS - 1, [shell]);
  await shell.ask();
  expect(await types(shell, mine)).toEqual([]);
  // A question asks its author alone, so the other operator holds nothing either way.
  expect(await types(shell, theirs)).toEqual(informed(["question-waiting"]));
  // The question was held back and not lost: asked again once the window has passed, it arrives.
  await elapse(hub, WINDOW_MS, [shell]);
  await shell.ask();
  expect(await types(shell, mine)).toEqual(["question-waiting"]);
});

test("presence in one session does not suppress a push for another, nor for a session of the other kind with the same id", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const watched = await askingShell();
  const unwatched = await askingShell();
  await present(hub.owner, watched);
  expect((await report(hub.owner, { projectId: hub.project.id, kind: "session", id: unwatched.shellId })).status).toBe(200);

  await watched.ask();
  await unwatched.ask();
  expect(await types(watched, mine)).toEqual([]);
  expect(await types(unwatched, mine)).toEqual(["question-waiting"]);
});

test("a turn started at the terminal suppresses pushes for that shell for everyone inside the window", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const theirs = await device(hub, await other());
  const shell = await shareShell(hub);
  const elsewhere = await askingShell();
  await shell.update();
  // Nobody sent a message through the Hub: the person at the terminal started this turn.
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "working" } });
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  await elapse(hub, WINDOW_MS - 1, [shell, elsewhere]);
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual([]);
  expect(await types(shell, theirs)).toEqual(informed([]));
  // Another shell is not silenced by it.
  await elsewhere.ask();
  expect(await types(elsewhere, mine)).toEqual(["question-waiting"]);
  expect(await types(elsewhere, theirs)).toEqual(informed(["question-waiting"]));

  // The next turn is started at the terminal too; once the window has passed since then, its end is announced.
  await elapse(hub, 1, [shell]);
  await shell.update(busyTurn());
  await elapse(hub, WINDOW_MS, [shell]);
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual(["turn-finished"]);
  expect(await types(shell, theirs)).toEqual(informed(["turn-finished"]));
});

test("a turn started by a message sent through the Hub does not count as activity at the terminal", async () => {
  await open();
  const theirs = await device(hub, await other());
  const shell = await shareShell(hub);
  await shell.update();
  const clientId = randomUUID();
  const write = (action: string, body: unknown): Promise<Response> => hub.call(`${shell.detailPath}/${action}`, { method: "POST", cookie: hub.cookie, body });
  await success(await write("claim", { clientId }));
  const sent = await success<{ operationId: string }>(await write("message", { clientId, text: "From the phone" }));
  expect((await shell.update()).command).toMatchObject({ id: sent.operationId, kind: "message" });

  await shell.update({ ...busyTurn(), ack: { id: sent.operationId, status: "applied" } });
  await shell.update({ busy: false });
  expect(await types(shell, theirs)).toEqual(informed(["turn-finished"]));
});

test("an approval answered at the terminal suppresses pushes for that shell for everyone inside the window", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const theirs = await device(hub, await other());
  const shell = await shareShell(hub);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  expect(await types(shell, mine)).toEqual(["approval-waiting"]);
  expect(await types(shell, theirs)).toEqual(informed(["approval-waiting"]));

  // The approval is gone and no answer went through the Hub: it was answered at the terminal.
  await shell.update({ ...turn, context: { phase: "working" } });
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  await elapse(hub, WINDOW_MS - 1, [shell]);
  await shell.update({ ...turn, context: { phase: "working" } });
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  expect(await types(shell, mine)).toEqual(["approval-waiting"]);
  expect(await types(shell, theirs)).toEqual(informed(["approval-waiting"]));

  // The held question is answered before the window ends: one still waiting then would be announced (live-shell-inference.http.test.ts).
  await shell.update({ ...turn, context: { phase: "working" } });
  await elapse(hub, 1, [shell]);
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  expect(await types(shell, mine)).toEqual(["approval-waiting", "question-waiting"]);
  expect(await types(shell, theirs)).toEqual(informed(["approval-waiting", "question-waiting"]));
});

test("an approval answered through the Hub does not count as activity at the terminal", async () => {
  await open();
  const theirs = await device(hub, await other());
  const shell = await shareShell(hub);
  const turn = busyTurn();
  const approval = plantedApproval();
  await shell.update({ ...turn, context: { phase: "waiting-input", approval } });
  const clientId = randomUUID();
  const write = (action: string, body: unknown): Promise<Response> => hub.call(`${shell.detailPath}/${action}`, { method: "POST", cookie: hub.cookie, body });
  await success(await write("claim", { clientId }));
  const answer = await success<{ operationId: string }>(await write("answer-approval", { clientId, approvalId: approval.id, decision: "allow" }));
  expect((await shell.update({ ...turn, context: { phase: "waiting-input", approval } })).command).toMatchObject({ id: answer.operationId, kind: "answer-approval" });

  await shell.update({ ...turn, context: { phase: "working" }, ack: { id: answer.operationId, status: "applied" } });
  await shell.update({ busy: false });
  expect(await types(shell, theirs)).toEqual(informed(["approval-waiting", "turn-finished"]));
});

test("a stop sent through the Hub during a pending approval does not count as activity at the terminal", async () => {
  await open();
  const theirs = await device(hub, await other());
  const shell = await shareShell(hub);
  const turn = busyTurn();
  const approval = plantedApproval();
  await shell.update({ ...turn, context: { phase: "waiting-input", approval } });
  const clientId = randomUUID();
  const write = (action: string, body: unknown): Promise<Response> => hub.call(`${shell.detailPath}/${action}`, { method: "POST", cookie: hub.cookie, body });
  await success(await write("claim", { clientId }));
  const stop = await success<{ operationId: string }>(await write("stop", { clientId, turnId: turn.turnId }));
  expect((await shell.update({ ...turn, context: { phase: "waiting-input", approval } })).command).toMatchObject({ id: stop.operationId, kind: "stop" });

  // The approval disappears with the turn stopped from the Hub, not answered at the terminal.
  await shell.update({ ...turn, context: { phase: "working" }, ack: { id: stop.operationId, status: "applied" } });
  await shell.update({ busy: false });
  expect(await types(shell, theirs)).toEqual(informed(["approval-waiting", "turn-finished"]));
});

test("a stop at the terminal during a pending approval suppresses pushes for that shell", async () => {
  await open();
  const theirs = await device(hub, await other());
  const shell = await shareShell(hub);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  // Nothing went through the Hub: the approval is gone and the turn ended in front of somebody.
  await shell.update({ busy: false });
  expect(await types(shell, theirs)).toEqual(informed(["approval-waiting"]));
});

test("a window of 0 turns suppression off: neither presence nor activity at the terminal holds a push back", async () => {
  await open(0);
  const mine = await device(hub, hub.owner);
  const shell = await shareShell(hub);
  await shell.update();
  await present(hub.owner, shell);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "working" } });
  await present(hub.owner, shell);
  await shell.update({ ...turn, context: { phase: "waiting-input" } });
  await shell.update({ busy: false });
  expect(await types(shell, mine)).toEqual(["question-waiting", "turn-finished"]);
});

test("presence is for a per-person browser session only", async () => {
  await open();
  const body = { projectId: hub.project.id, kind: "shell", id: randomUUID() };
  const shared = await hub.h.call("/hub/v1/session", "POST", {}, { token: operatorToken });
  expect(shared.status).toBe(200);
  const credentials: Record<string, string>[] = [
    { Cookie: shared.headers.get("set-cookie")!.split(";")[0]!, Origin: origin },
    bearer(operatorToken),
    bearer((await hub.h.createValue(hub.owner)).value),
    bearer(agentToken),
  ];
  for (const headers of credentials) {
    const response = await hub.h.call(pushPresencePath(), "POST", { ...headers, "Idempotency-Key": randomUUID() }, body);
    expect(response.status).toBe(403);
    expect(await errorCode(response)).toBe("individual-account-required");
  }
  const foreign = await hub.h.call(pushPresencePath(), "POST", { ...hub.owner.headers, Origin: "https://elsewhere.example" }, body);
  expect(foreign.status).toBe(403);
  expect(await errorCode(foreign)).toBe("origin-denied");
  // A reviewer may open the project, so the report is taken. That a reviewer gets no push is pinned in notifier.test.ts.
  const reviewer = await hub.signIn({ sub: "reviewer", email: "reviewer@example.com" });
  expect((await report(reviewer, body)).status).toBe(200);
});

test("presence refuses a project the caller cannot open, a malformed body, an unknown field and an oversized body", async () => {
  await open();
  const id = randomUUID();
  const valid = { projectId: hub.project.id, kind: "shell", id };
  const unknownProject = await report(hub.owner, { ...valid, projectId: "no-such-project" });
  expect(unknownProject.status).toBe(404);
  expect(await errorCode(unknownProject)).toBe("not-found");

  const malformed: unknown[] = [
    [], "text", null,
    { ...valid, extra: true },
    { projectId: hub.project.id, kind: "shell" },
    { projectId: hub.project.id, id },
    { kind: "shell", id },
    { ...valid, kind: "machine" },
    { ...valid, id: "" },
    { ...valid, id: 7 },
    { ...valid, id: "x".repeat(201) },
    { ...valid, projectId: 7 },
  ];
  for (const body of malformed) {
    const response = await report(hub.owner, body);
    expect(response.status).toBe(400);
    expect(await errorCode(response)).toBe("invalid-request");
  }
  const oversized = await report(hub.owner, { ...valid, id: "x".repeat(PUSH_REQUEST_MAX_BYTES) });
  expect(oversized.status).toBe(413);
  expect(await errorCode(oversized)).toBe("quota-exceeded");

  const get = await hub.h.call(pushPresencePath(), "GET", hub.owner.headers);
  expect(get.status).toBe(405);
  expect(await errorCode(get)).toBe("method-not-allowed");
  const deeper = await report(hub.owner, valid);
  expect(deeper.status).toBe(200);
  expect((await hub.h.call(`${pushPresencePath()}/extra`, "POST", hub.owner.headers, valid)).status).toBe(404);
});

/** Rows of every table of the Hub database, by table. */
function rowCounts(dataDir: string): Record<string, number> {
  const db = new Database(join(dataDir, "hub.sqlite"), { readonly: true });
  try {
    const tables = db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all();
    return Object.fromEntries(tables.map(({ name }) => [name, db.query<{ count: number }, []>(`SELECT count(*) AS count FROM "${name}"`).get()!.count])); // Present: count(*) always returns one row.
  } finally { db.close(); }
}

test("fifty presence reports with distinct idempotency keys store nothing", async () => {
  await open();
  const mine = await device(hub, hub.owner);
  const theirs = await device(hub, await other());
  const shell = await askingShell();
  const before = rowCounts(hub.dataDir);
  const bytesBefore = hub.h.databaseBytes().length;
  for (let index = 0; index < 50; index += 1) await present(hub.owner, shell);
  expect(rowCounts(hub.dataDir)).toEqual(before);
  expect(hub.h.databaseBytes().length).toBe(bytesBefore);
  // The reports were taken all the same: the question does not reach the person who is present, and does once the window has passed.
  await shell.ask();
  expect(await types(shell, mine)).toEqual([]);
  expect(await types(shell, theirs)).toEqual(informed(["question-waiting"]));
  await elapse(hub, WINDOW_MS, [shell]);
  await shell.ask();
  expect(await types(shell, mine)).toEqual(["question-waiting"]);
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { LiveShellDetail, LiveShellSummary } from "../../remote-control/live-shell";
import { success } from "../remote-v2/fixture.test-support";
import { syncedSessionPath, syncedSessionVisibilityPath } from "../session-sync/contract";
import type { Person } from "../session-sync/hub-harness.test-support";
import { cookieCall, seedSession } from "../session-sync/library-harness.test-support";
import { busyTurn, createMachineHub, device, plantedApproval, received, shareShell, type Device, type MachineHub, type SharedShell } from "./machine-hub.test-support";
import { recordingFetch } from "./push-receiver.test-support";

/**
 * Who controls a session shared live: its author alone. The author is the
 * person who paired the machine the shell runs on. A stored session the
 * machine names can only confirm that person (it is theirs) or leave the shell
 * with no author (it is somebody else's, or this Hub does not hold it). Every
 * other operator of the project reads the shell and can neither take its lease
 * nor answer for it, is told so up front by the `control` field of a read, and
 * receives no push that asks for an action.
 */

let hub: MachineHub;
let service: ReturnType<typeof recordingFetch>;
let author: Person;
let colleague: Person;

beforeEach(async () => {
  service = recordingFetch();
  hub = await createMachineHub({ prefix: "hub-live-shell-author-", fetch: service.fetch });
  author = hub.owner;
  colleague = await hub.signIn({ sub: "other", email: "other@example.com" });
});
afterEach(async () => { await hub?.close(); });

/** The author's stored session, synced with a personal token the way a shell does it. */
async function storedSession(owner: Person = author): Promise<string> {
  const token = (await hub.h.createValue(owner, { name: "laptop" })).value;
  return (await seedSession(hub.h, hub.project.id, token)).id;
}
const write = (shell: SharedShell, person: Person, action: string, body: Record<string, unknown>): Promise<Response> =>
  hub.call(`${shell.detailPath}/${action}`, { method: "POST", cookie: person.cookie, body });
const refusal = async (response: Response): Promise<string> => `${response.status} ${((await response.json()) as { error?: { code?: string } }).error?.code}`;
const detail = async (shell: SharedShell, person: Person): Promise<LiveShellDetail> => success<LiveShellDetail>(await hub.call(shell.detailPath, { cookie: person.cookie }));
const AUTHOR_REQUIRED = "403 session-author-required";
const AUTHOR_MISMATCH = "403 session-author-mismatch";

test("another operator of the project cannot claim the lease of a live-shared session, and reads it all the same", async () => {
  const shell = await shareShell(hub);
  await shell.update({ syncedSessionId: await storedSession(), messages: [{ role: "user", text: "typed by the author" }] });

  expect(await refusal(await write(shell, colleague, "claim", { clientId: randomUUID() }))).toBe(AUTHOR_REQUIRED);
  expect(await refusal(await write(shell, colleague, "renew", { clientId: randomUUID() }))).toBe(AUTHOR_REQUIRED);

  // Read only: the list and the transcript are the colleague's to see, and no lease was taken.
  const list = await success<{ shells: LiveShellSummary[] }>(await hub.call(`/hub/v2/projects/${hub.project.id}/live-shells`, { cookie: colleague.cookie }));
  expect(list.shells.map((entry) => entry.id)).toEqual([shell.shellId]);
  const seen = await detail(shell, colleague);
  expect(seen.messages).toEqual([{ role: "user", text: "typed by the author" }]);
  expect(seen.controllerHeld).toBe(false);
});

test("another operator cannot send a message, stop the turn or answer an approval of a live-shared session", async () => {
  const shell = await shareShell(hub);
  const approval = plantedApproval();
  const turn = busyTurn();
  await shell.update({ ...turn, syncedSessionId: await storedSession(), context: { phase: "waiting-input", approval } });
  const clientId = randomUUID();

  expect(await refusal(await write(shell, colleague, "message", { clientId, text: "from a colleague" }))).toBe(AUTHOR_REQUIRED);
  expect(await refusal(await write(shell, colleague, "stop", { clientId, turnId: turn.turnId }))).toBe(AUTHOR_REQUIRED);
  expect(await refusal(await write(shell, colleague, "answer-approval", { clientId, approvalId: approval.id, decision: "allow" }))).toBe(AUTHOR_REQUIRED);

  // Nothing reached the terminal.
  expect((await shell.update({ ...turn, context: { phase: "waiting-input", approval } })).command).toBeNull();
});

test("the author claims the lease and answers an approval of their own live-shared session", async () => {
  const shell = await shareShell(hub);
  const approval = plantedApproval();
  const turn = busyTurn();
  const state = { ...turn, syncedSessionId: await storedSession(), context: { phase: "waiting-input" as const, approval } };
  await shell.update(state);
  const clientId = randomUUID();

  await success(await write(shell, author, "claim", { clientId }));
  await success(await write(shell, author, "renew", { clientId }));
  const sent = await success<{ operationId: string }>(await write(shell, author, "answer-approval", { clientId, approvalId: approval.id, decision: "allow" }));
  expect((await shell.update(state)).command).toEqual({ id: sent.operationId, kind: "answer-approval", approvalId: approval.id, decision: "allow" });
  expect((await detail(shell, author)).controllerHeld).toBe(true);
  // While the author holds it the colleague is refused as a non-author, not told to wait for the lease.
  expect(await refusal(await write(shell, colleague, "claim", { clientId: randomUUID() }))).toBe(AUTHOR_REQUIRED);
});

test("the author's message reaches the terminal of their live-shared session", async () => {
  const shell = await shareShell(hub);
  const state = { syncedSessionId: await storedSession() };
  await shell.update(state);
  const clientId = randomUUID();
  await success(await write(shell, author, "claim", { clientId }));
  const sent = await success<{ operationId: string }>(await write(shell, author, "message", { clientId, text: "from the author's phone" }));
  expect((await shell.update(state)).command).toEqual({ id: sent.operationId, kind: "message", text: "from the author's phone" });
});

test("making the stored session visible to the project lets a colleague read it, not control its live share", async () => {
  const shell = await shareShell(hub);
  const id = await storedSession();
  const authorWeb = cookieCall(hub.h, author);
  expect((await authorWeb(syncedSessionVisibilityPath(hub.project.id, id), "POST", { visibility: "project" })).status).toBe(200);
  await shell.update({ syncedSessionId: id });

  expect((await detail(shell, colleague)).shell.syncedSessionId).toBe(id);
  expect(await refusal(await write(shell, colleague, "claim", { clientId: randomUUID() }))).toBe(AUTHOR_REQUIRED);
});

test("a shell that gains a stored session of another person in the middle of its life is controlled by nobody: the machine cannot hand it over", async () => {
  const shell = await shareShell(hub);
  await shell.update();
  const clientId = randomUUID();
  // No stored session named yet: the author is the person who paired the machine.
  await success(await write(shell, author, "claim", { clientId }));
  const sent = await success<{ operationId: string }>(await write(shell, author, "message", { clientId, text: "queued by the author" }));

  // The id is the machine's word. Naming a colleague's session does not make the colleague the author, and the
  // pairing person does not drive a session stored as somebody else's: the lease ends and nobody gets one.
  const named = await shell.update({ syncedSessionId: await storedSession(colleague) });
  expect(named.command).toBeNull();
  expect((await detail(shell, author)).controllerHeld).toBe(false);
  const queued = await success<LiveShellDetail>(await hub.call(`${shell.detailPath}?operationId=${sent.operationId}`, { cookie: author.cookie }));
  expect(queued.delivery?.status).toBe("rejected");
  expect(await refusal(await write(shell, author, "renew", { clientId }))).toBe(AUTHOR_MISMATCH);
  for (const person of [author, colleague]) {
    expect(await refusal(await write(shell, person, "claim", { clientId: randomUUID() }))).toBe(AUTHOR_MISMATCH);
    expect((await detail(shell, person)).controllerHeld).toBe(false);
  }

  // Its own session named: the pairing person is confirmed as the author and takes the lease again.
  await shell.update({ syncedSessionId: await storedSession() });
  await success(await write(shell, author, "claim", { clientId: randomUUID() }));
  expect(await refusal(await write(shell, colleague, "claim", { clientId: randomUUID() }))).toBe(AUTHOR_REQUIRED);
});

const AUTHOR_UNKNOWN = "403 session-author-unknown";

test("a shell that names a stored session the Hub does not hold is read-only for everyone, and says so with its own code", async () => {
  const shell = await shareShell(hub);
  await shell.update({ syncedSessionId: randomUUID(), messages: [{ role: "user", text: "typed at the terminal" }] });
  for (const person of [author, colleague]) {
    expect(await refusal(await write(shell, person, "claim", { clientId: randomUUID() }))).toBe(AUTHOR_UNKNOWN);
    expect((await detail(shell, person)).messages.map((message) => message.text)).toEqual(["typed at the terminal"]);
  }
});

test("the author's own lease ends when the machine names a stored session the Hub does not hold, and comes back with the real one", async () => {
  const shell = await shareShell(hub);
  const mine = await storedSession();
  await shell.update({ syncedSessionId: mine });
  const clientId = randomUUID();
  await success(await write(shell, author, "claim", { clientId }));
  const sent = await success<{ operationId: string }>(await write(shell, author, "message", { clientId, text: "queued by the author" }));

  // The machine's word is all the Hub has: a name it cannot check ends control for the author as for anybody.
  const renamed = await shell.update({ syncedSessionId: randomUUID() });
  expect(renamed.command).toBeNull();
  expect((await detail(shell, author)).controllerHeld).toBe(false);
  expect(await refusal(await write(shell, author, "renew", { clientId }))).toBe(AUTHOR_UNKNOWN);
  const queued = await success<LiveShellDetail>(await hub.call(`${shell.detailPath}?operationId=${sent.operationId}`, { cookie: author.cookie }));
  expect(queued.delivery?.status).toBe("rejected");

  await shell.update({ syncedSessionId: mine });
  await success(await write(shell, author, "claim", { clientId: randomUUID() }));
  expect(await refusal(await write(shell, colleague, "claim", { clientId: randomUUID() }))).toBe(AUTHOR_REQUIRED);
});

test("after the author deletes the stored copy the live share is still theirs alone", async () => {
  const shell = await shareShell(hub);
  const id = await storedSession();
  await shell.update({ syncedSessionId: id });
  const authorWeb = cookieCall(hub.h, author);
  expect((await authorWeb(syncedSessionPath(hub.project.id, id), "DELETE")).status).toBeLessThan(300);

  expect(await refusal(await write(shell, colleague, "claim", { clientId: randomUUID() }))).toBe(AUTHOR_REQUIRED);
  await success(await write(shell, author, "claim", { clientId: randomUUID() }));
});

test("a shell that names no stored session belongs to the person who paired its machine: they control it, a colleague reads", async () => {
  const shell = await shareShell(hub);
  await shell.update({ messages: [{ role: "user", text: "typed at the terminal" }] });
  const clientId = randomUUID();

  expect(await refusal(await write(shell, colleague, "claim", { clientId: randomUUID() }))).toBe(AUTHOR_REQUIRED);
  expect((await detail(shell, colleague)).messages.map((message) => message.text)).toEqual(["typed at the terminal"]);

  await success(await write(shell, author, "claim", { clientId }));
  const approval = plantedApproval();
  await shell.update({ ...busyTurn(), context: { approval } });
  expect(await refusal(await write(shell, colleague, "answer-approval", { clientId: randomUUID(), approvalId: approval.id, decision: "allow" }))).toBe(AUTHOR_REQUIRED);
  await success(await write(shell, author, "answer-approval", { clientId, approvalId: approval.id, decision: "allow" }));
  expect((await shell.update({ ...busyTurn(), context: { approval } })).command).toMatchObject({ kind: "answer-approval", approvalId: approval.id, decision: "allow" });
});

/** Makes the shared machine look as one enrolled before the Hub recorded who paired it: the stored row loses the person. */
function forgetWhoPaired(): void {
  const db = new Database(join(hub.dataDir, "hub.sqlite"));
  try { expect(db.query("UPDATE remote_machine SET body=json_remove(body,'$.pairedBy')").run().changes).toBeGreaterThan(0); }
  finally { db.close(); }
}

test("a machine with no recorded pairing person is controlled by nobody, is told to pair again, and is read as before", async () => {
  const shell = await shareShell(hub);
  await shell.update({ messages: [{ role: "user", text: "typed at the terminal" }] });
  forgetWhoPaired();

  for (const person of [author, colleague]) {
    const response = await write(shell, person, "claim", { clientId: randomUUID() });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { error: { code: string; message: string } }).error).toEqual({
      code: "machine-pairing-required",
      message: "This machine was paired before the Hub recorded who paired it. Pair the machine again to control its sessions from the Hub",
    });
    expect((await detail(shell, person)).messages.map((message) => message.text)).toEqual(["typed at the terminal"]);
  }
  // A stored session of the very person at the terminal changes nothing: there is nobody to confirm as the author.
  await shell.update({ syncedSessionId: await storedSession() });
  expect(await refusal(await write(shell, author, "claim", { clientId: randomUUID() }))).toBe("403 machine-pairing-required");
});

test("a lease held when the machine loses its pairing person ends on the machine's next update", async () => {
  const shell = await shareShell(hub);
  await shell.update();
  const clientId = randomUUID();
  await success(await write(shell, author, "claim", { clientId }));
  forgetWhoPaired();
  await shell.update();
  expect((await detail(shell, author)).controllerHeld).toBe(false);
  expect(await refusal(await write(shell, author, "renew", { clientId }))).toBe("403 machine-pairing-required");
});

test("a machine paired through the Hub records the person who paired it", async () => {
  await shareShell(hub);
  const db = new Database(join(hub.dataDir, "hub.sqlite"), { readonly: true });
  try {
    const rows = db.query<{ body: string }, []>("SELECT body FROM remote_machine").all().map((row) => JSON.parse(row.body) as { pairedBy?: string });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((row) => row.pairedBy)).toEqual(rows.map(() => author.principalId));
  } finally { db.close(); }
});

/** The pushes about the shell that reached the device, by type. */
async function pushed(shell: SharedShell, target: Device): Promise<string[]> {
  await hub.settle();
  return received(service.requests, target, { kind: "shell", projectId: hub.project.id, id: shell.shellId });
}

test("a waiting approval is pushed to the author alone", async () => {
  const mine = await device(hub, author);
  const theirs = await device(hub, colleague);
  const shell = await shareShell(hub);
  const turn = busyTurn();
  await shell.update({ ...turn, context: { phase: "waiting-input", approval: plantedApproval() } });
  expect(await pushed(shell, mine)).toEqual(["approval-waiting"]);
  expect(await pushed(shell, theirs)).toEqual([]);
});

test("a waiting question is pushed to the author alone", async () => {
  const mine = await device(hub, author);
  const theirs = await device(hub, colleague);
  const shell = await shareShell(hub);
  await shell.update({ context: { phase: "waiting-input" } });
  expect(await pushed(shell, mine)).toEqual(["question-waiting"]);
  expect(await pushed(shell, theirs)).toEqual([]);
});

test("a turn that ends is pushed to every operator of the project, the author or not", async () => {
  const mine = await device(hub, author);
  const theirs = await device(hub, colleague);
  const shell = await shareShell(hub);
  const clientId = randomUUID();
  await shell.update();
  // Started through the Hub, so its end is not held back as activity at the terminal.
  await success(await write(shell, author, "claim", { clientId }));
  const sent = await success<{ operationId: string }>(await write(shell, author, "message", { clientId, text: "go" }));
  await shell.update();
  await shell.update({ ...busyTurn(), ack: { id: sent.operationId, status: "applied" } });
  await shell.update({ busy: false });
  expect(await pushed(shell, mine)).toEqual(["turn-finished"]);
  expect(await pushed(shell, theirs)).toEqual(["turn-finished"]);
});

test("a machine with no recorded pairing person pushes no waiting approval to anybody, and does once its shell has an author", async () => {
  const mine = await device(hub, author);
  const theirs = await device(hub, colleague);
  const shell = await shareShell(hub);
  forgetWhoPaired();
  const turn = busyTurn();
  const context = { phase: "waiting-input" as const, approval: plantedApproval() };
  await shell.update({ ...turn, context });
  await shell.update({ ...turn, context });
  expect(await pushed(shell, mine)).toEqual([]);
  expect(await pushed(shell, theirs)).toEqual([]);
  expect(service.requests).toHaveLength(0);
});

test("a shell whose named session belongs to another person pushes no waiting approval to anybody", async () => {
  const mine = await device(hub, author);
  const theirs = await device(hub, colleague);
  const shell = await shareShell(hub);
  await shell.update({ ...busyTurn(), syncedSessionId: await storedSession(colleague), context: { phase: "waiting-input", approval: plantedApproval() } });
  expect(await pushed(shell, mine)).toEqual([]);
  expect(await pushed(shell, theirs)).toEqual([]);
});

test("a read says up front whether the reader may control the shell, and with which code not", async () => {
  const shell = await shareShell(hub);
  await shell.update();
  expect((await detail(shell, author)).control).toEqual({ allowed: true });
  expect((await detail(shell, colleague)).control).toEqual({ allowed: false, reason: "session-author-required" });

  await shell.update({ syncedSessionId: randomUUID() });
  expect((await detail(shell, author)).control).toEqual({ allowed: false, reason: "session-author-unknown" });
  await shell.update({ syncedSessionId: await storedSession(colleague) });
  for (const reader of [author, colleague]) expect((await detail(shell, reader)).control).toEqual({ allowed: false, reason: "session-author-mismatch" });
  await shell.update({ syncedSessionId: await storedSession() });
  expect((await detail(shell, author)).control).toEqual({ allowed: true });

  forgetWhoPaired();
  for (const reader of [author, colleague]) expect((await detail(shell, reader)).control).toEqual({ allowed: false, reason: "machine-pairing-required" });
  // The field and a write agree.
  expect(await refusal(await write(shell, author, "claim", { clientId: randomUUID() }))).toBe("403 machine-pairing-required");
});

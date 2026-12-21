// What `GET .../sessions/<id>/slot` answers: the operation that holds the session's one pending slot, or null. The panel holds a
// control back exactly on this answer, so each case also sends a real change and checks that the Hub refuses it session-busy when the
// slot reads held, and does not when it reads free. A raw machine peer stands in for the bridge, as in refusal-settlement.network.test.ts.
import { afterEach, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import { fixture, admittedSession, appliedController, operatorToken, reviewerToken, subscribeBrowser, success, type Fixture } from "./fixture.test-support";
import { editStoredPrincipal } from "./session-authority.test-support";
import { openHubStore } from "../store";
import { expirePendingCommands } from "./delivery";
import type { Control, FrameOf } from "../../remote-control/protocol";
import type { StoredCommand } from "./model";

let f: Fixture;
afterEach(async () => { if (f) await f.close(); });
type SessionCommand = FrameOf<"session-command">["payload"];
type Slot = { slot: { operationId: string; kind: string } | null };

/** An idle session this operator controls, with the reads and the one change every case uses. */
async function controlled() {
  f = await fixture(); const s = await admittedSession(f), c = await appliedController(f, s);
  const controller = { controllerLeaseId: c.lease.controllerLeaseId, expectedControllerVersion: c.lease.version };
  const change = () => f.call(`${s.path}/config`, { method: "PUT", cookie: f.cookie, body: { expectedSessionVersion: 2, controller, expectedConfigVersion: 1, baselineCandidateId: "local", reasoningEffort: "none", routing: s.session.config.routing, busyPolicy: "reject" } });
  const read = async (cookie = f.cookie) => await success<Slot>(await f.call(`${s.path}/slot`, { cookie }));
  return { s, controller, change, read,
    command: async () => (await s.peer.next("session-command")).payload as SessionCommand,
    receipt: (to: SessionCommand, status: string, errorCode: string | null) => s.peer.send("session-command-receipt", { commandId: to.commandId, hubSequence: to.hubSequence, sessionId: s.session.sessionId, observedSessionVersion: 2, status, receiptId: randomUUID(), errorCode }),
    /** What the Hub answers the next change of the session; one it accepts takes the slot. */
    async refused() { const answer = await change(); return answer.ok ? null : ((await answer.json()) as { error: { code: string } }).error.code; },
    /** Runs the Hub's own expiry just past the command's deadline; `undelivered`: as for a machine that was offline all the time. */
    expire(sent: SessionCommand, undelivered: boolean) { const store = openHubStore(f.dataDir); try { store.writeTransaction((_state, repo) => {
      if (undelivered) { const command = repo.get<StoredCommand>("remote_command", sent.commandId)!; delete command.deliveredAt; command.status = "pending"; repo.put("remote_command", sent.commandId, command); }
      expirePendingCommands(repo, Date.parse(sent.expiresAt) + 1);
    }); } finally { store.close(); } } };
}
async function until(what: string, ready: () => Promise<boolean>) { for (const end = Date.now() + 5000; !(await ready());) { if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`); await Bun.sleep(5); } }

test("the slot reads free on an idle session and names the change that takes it, by operation and kind only", async () => {
  const q = await controlled(); expect(await q.read()).toEqual({ slot: null });
  const accepted = await success<Control["ConfigReceipt"]>(await q.change());
  expect(await q.read()).toEqual({ slot: { operationId: accepted.operationId, kind: "change-config" } });
  expect(await q.refused()).toBe("session-busy");
});

test("the machine's answer frees the slot, and the browser hears of it on the session's own event", async () => {
  const q = await controlled(); const browser = await subscribeBrowser(f);
  await success(await q.change()); const sent = await q.command();
  await until("the event of the taken slot", async () => browser.frames.some(frame => frame.resourceId === q.s.session.sessionId));
  expect((await q.read()).slot).not.toBeNull();
  const heard = browser.frames.length;
  q.receipt(sent, "not-applied", "stale-version");
  await until("the event of the freed slot", async () => browser.frames.slice(heard).some(frame => frame.resource === "session" && frame.resourceId === q.s.session.sessionId));
  expect(await q.read()).toEqual({ slot: null }); expect(await q.refused()).toBeNull();
  browser.socket.close();
});

test("the delivery deadline frees the slot of a change that was never delivered, and keeps the slot of a delivered one no machine answered", async () => {
  const q = await controlled(); await success(await q.change()); q.expire(await q.command(), true);
  expect(await q.read()).toEqual({ slot: null });
  const second = await success<Control["ConfigReceipt"]>(await q.change()); q.expire(await q.command(), false);
  // The operation itself reads recovery-required by now, and the Hub still refuses the session's next change.
  expect(await q.read()).toEqual({ slot: { operationId: second.operationId, kind: "change-config" } }); expect(await q.refused()).toBe("session-busy");
});

test("a lease renewal is named as what it is, so a panel can tell its own from a change", async () => {
  const q = await controlled(); const held = q.s.session.controller!;
  const renewed = await f.call(`${q.s.path}/controller/renew`, { method: "POST", cookie: f.cookie, body: { expectedSessionVersion: 2, expectedControllerVersion: held.version, requestedLeaseSeconds: 60, mode: "renew", controllerLeaseId: held.controllerLeaseId } });
  await success(renewed); expect((await q.read()).slot?.kind).toBe("claim-controller");
});

test("a closing session's slot reads free: its next change is refused session-closed, not session-busy", async () => {
  const q = await controlled();
  await success(await f.call(`${q.s.path}/close`, { method: "POST", cookie: f.cookie, body: { expectedSessionVersion: 2, controller: q.controller, mode: "when-idle" } }));
  expect(await q.read()).toEqual({ slot: null }); expect(await q.refused()).toBe("session-closed");
});

test("a reader without access to the project gets no answer about the slot, nor does a request that is not signed in", async () => {
  const q = await controlled(); await success(await q.change());
  const reader = await f.login(reviewerToken); expect((await q.read(reader)).slot?.kind).toBe("change-config");
  const other = await success<{ id: string }>(await f.call("/hub/v1/projects", { method: "POST", cookie: f.cookie, body: { name: "Another project" } }));
  editStoredPrincipal(f.dataDir, createHash("sha256").update(reader.slice(reader.indexOf("=") + 1)).digest("hex"), principal => { principal.projectIds = [other.id]; });
  const answer = await f.call(`${q.s.path}/slot`, { cookie: reader }); expect(answer.status).toBe(404); expect(await answer.text()).not.toContain("change-config");
  expect((await f.call(`${q.s.path}/slot`)).status).toBe(401);
  // The session is not found under a project it does not belong to either.
  expect((await f.call(`/hub/v2/projects/${other.id}/sessions/${q.s.session.sessionId}/slot`, { cookie: await f.login(operatorToken) })).status).toBe(404);
});

import { afterEach, expect, test } from "bun:test";
import { fixture, admittedSession, appliedController, success, D, type Fixture } from "./fixture.test-support";
import type { Control, FrameOf } from "../../remote-control/protocol";
let f: Fixture;
afterEach(async () => { if (f) await f.close(); });
test("session admission and selection events cannot name an unowned run or fabricate configuration/provider provenance", async () => {
  f = await fixture(); const s = await admittedSession(f); const c = await appliedController(f, s);
  const turn = await success<Control["TurnReceipt"]>(await f.call(`${s.path}/messages`, { method: "POST", cookie: f.cookie, body: { expectedSessionVersion: s.session.version, expectedConfigVersion: 1, controller: { controllerLeaseId: c.lease.controllerLeaseId, expectedControllerVersion: c.lease.version }, text: "exact snapshot", interpretation: "literal-message", association: { mode: "ad-hoc", profileConsentVersion: 1 }, busyPolicy: "reject" } })); const command = (await s.peer.next("command")).payload as Extract<FrameOf<"command">["payload"], { kind: "start-turn" }>;
  const common = { sessionId: s.session.sessionId, projectId: f.project.id, checkoutId: "checkout", sessionEventSeq: 4, observedAt: new Date().toISOString() };
  s.peer.send("session-event", { ...common, kind: "turn-admitted", runId: "foreign", turnId: turn.turnId, turnOrdinal: 1, snapshot: command.body.snapshot, association: { mode: "ad-hoc", profileConsentVersion: 1 } }); expect((await s.peer.next("error")).payload).toMatchObject({ code: "stale-reference" });
  // Hub refuses the content, not the place: the event is acknowledged, applies nothing, and the next one follows it.
  expect((await s.peer.next("session-event-ack")).payload).toMatchObject({ sessionEventSeq: 4 });
  s.peer.send("session-event", { ...common, sessionEventSeq: 5, kind: "selection-receipt", receipt: { selectionReceiptId: "invented-provider", sessionId: s.session.sessionId, runId: turn.runId, turnId: turn.turnId, configVersion: 1, candidateId: "unknown-egress", reason: "provider-fallback", policyDigest: D, confirmedOperationDigest: null, observedAt: new Date().toISOString() } }); expect((await s.peer.next("error")).payload).toMatchObject({ code: "stale-reference" });
  expect((await s.peer.next("session-event-ack")).payload).toMatchObject({ sessionEventSeq: 5 });
  const run = await success<{ state: string; snapshot: unknown }>(await f.call(`/hub/v2/projects/${f.project.id}/runs/${turn.runId}`, { cookie: f.cookie })); expect(run).toMatchObject({ state: "dispatching", snapshot: command.body.snapshot });
  expect((await success<Control["SessionRecord"]>(await f.call(s.path, { cookie: f.cookie }))).state).toBe("recovery-required");
});

// Flow 550, review round 5 (root A). What the Hub does with a configuration card around the refusals the panel treats as
// transient, and after an accepted Allow once. The panel (apps/hub-web/src/features/remote/settings.tsx) relies on both:
// a 409 session-busy or stale-version leaves the card answerable, and an accepted answer leaves the original operation
// carded, with the same card, until the machine's config receipt.
import { afterEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { fixture, admittedSession, appliedController, success, D, type Fixture } from "./fixture.test-support";
import { canonicalDigest, type Control } from "../../remote-control/protocol";
let f: Fixture;
afterEach(async () => { if (f) await f.close(); });

test("session-busy and stale-version refusals of a card answer leave it answerable; an accepted Allow once leaves the operation carded with the same card", async () => {
  f = await fixture(); const s = await admittedSession(f); const c = await appliedController(f, s);
  const controller = { controllerLeaseId: c.lease.controllerLeaseId, expectedControllerVersion: c.lease.version };
  const request: Control["ConfigChange"] = { expectedSessionVersion: c.sessionVersion, controller, expectedConfigVersion: 1, baselineCandidateId: "metered", reasoningEffort: "high", routing: { enabled: false, profileId: "default", candidateIds: ["metered"], fallbackCandidateId: "metered" }, busyPolicy: "reject" };
  const pending = await success<Control["ConfigReceipt"]>(await f.call(`${s.path}/config`, { method: "PUT", cookie: f.cookie, body: request }));
  expect(((await s.peer.next("session-command")).payload as { kind: string }).kind).toBe("change-config");
  const card: Control["CommandConfirmationRequest"] = { confirmationId: "exact-native-card", sessionId: s.session.sessionId, operationId: pending.operationId, operationDigest: canonicalDigest(request), policyDigest: D, expectedConfigVersion: 1, proposedConfigDigest: canonicalDigest({ baselineCandidateId: "metered" }), controller, actorId: c.lease.actorId, expiresAt: new Date(Date.now() + 300000).toISOString(), summary: "Metered provider change", costEffect: "c", privacyEffect: "p" };
  const emit = async (seq: number, event: object) => { s.peer.send("session-event", { sessionId: s.session.sessionId, projectId: f.project.id, checkoutId: "checkout", sessionEventSeq: seq, observedAt: new Date().toISOString(), ...event }); await s.peer.next("session-event-ack"); };
  await emit(4, { kind: "config-receipt", receipt: { ...pending, status: "confirmation-required", reason: "confirmation-required", confirmation: card } });
  await emit(5, { kind: "session-state", session: { ...s.session, sessionEventCursor: 5 } });
  const operation = async () => success<Control["ConfigReceipt"]>(await f.call(`${s.path}/operations/${pending.operationId}`, { cookie: f.cookie }));
  const confirm = (expectedSessionVersion: number) => f.call(`${s.path}/config/confirm`, { method: "POST", cookie: f.cookie, body: { expectedSessionVersion, controller, confirmationId: card.confirmationId, operationDigest: card.operationDigest, policyDigest: D, decision: "allow-once" } });
  const refusalCode = async (response: Response) => { expect(response.status).toBe(409); return ((await response.json()) as { error: { code: string } }).error.code; };
  const consumed = () => { const db = new Database(join(f.dataDir, "hub.sqlite")); try { return (JSON.parse(db.query<{ body: string }, [string]>("SELECT body FROM remote_confirmation WHERE id=?").get(card.confirmationId)!.body) as { consumed: boolean }).consumed; } finally { db.close(); } };
  expect((await operation()).status).toBe("confirmation-required");

  // The panel's own lease renewal moves the session version at once and holds the session's pending slot.
  const renewed = await success<Control["ControllerReceipt"]>(await f.call(`${s.path}/controller/renew`, { method: "POST", cookie: f.cookie, body: { expectedSessionVersion: c.sessionVersion, expectedControllerVersion: c.lease.version, requestedLeaseSeconds: 60, mode: "renew", controllerLeaseId: c.lease.controllerLeaseId } }));
  expect(renewed.sessionVersion).toBe(c.sessionVersion + 1);
  const renewal = (await s.peer.next("session-command")).payload as { commandId: string; hubSequence: number };

  // While the renewal waits for the machine, an answer on the new version is refused session-busy and consumes nothing.
  expect(await refusalCode(await confirm(renewed.sessionVersion))).toBe("session-busy");
  expect(consumed()).toBe(false);

  // The machine applies the renewal; an answer still on the old version is refused stale-version and consumes nothing.
  s.peer.send("session-command-receipt", { commandId: renewal.commandId, hubSequence: renewal.hubSequence, sessionId: s.session.sessionId, observedSessionVersion: renewed.sessionVersion, status: "applied", receiptId: renewed.receiptId, errorCode: null });
  await emit(6, { kind: "controller-changed", receipt: renewed });
  await emit(7, { kind: "session-state", session: { ...s.session, version: renewed.sessionVersion, controller: renewed.lease, sessionEventCursor: 7 } });
  expect(await refusalCode(await confirm(c.sessionVersion))).toBe("stale-version");
  expect(consumed()).toBe(false);
  expect((await operation()).status).toBe("confirmation-required");

  // A second answer on the current version is accepted: the card was answerable after both refusals.
  expect((await success<Control["ConfigReceipt"]>(await confirm(renewed.sessionVersion))).status).toBe("queued");
  expect(((await s.peer.next("session-command")).payload as { kind: string }).kind).toBe("confirm-command");
  expect(consumed()).toBe(true);

  // After the accepted answer the original operation still reads confirmation-required with the same card, until the machine's receipt.
  const after = await operation();
  expect(after.status).toBe("confirmation-required");
  expect(after.confirmation?.confirmationId).toBe(card.confirmationId);
  expect(after.confirmation?.expiresAt).toBe(card.expiresAt);

  // A second answer while the accepted one is still with the machine is refused session-busy, which the panel keeps waiting on.
  expect(await refusalCode(await confirm(renewed.sessionVersion))).toBe("session-busy");
  expect((await operation()).status).toBe("confirmation-required");
});

test("the Hub admits a ConfigChange by the shared level rule: every named candidate ready and publishing the level, with no fallback membership", async () => {
  // Review r5 (architecture F-001): config.ts `candidates()` decides through src/remote-control/level-admission.ts and
  // keeps what it accepted before. The fixture publishes local (none, high) and metered (high).
  f = await fixture(); const s = await admittedSession(f); const c = await appliedController(f, s);
  const controller = { controllerLeaseId: c.lease.controllerLeaseId, expectedControllerVersion: c.lease.version };
  const change = (over: Partial<Control["ConfigChange"]>, routing: Partial<Control["ConfigChange"]["routing"]> = {}): Control["ConfigChange"] => ({ expectedSessionVersion: c.sessionVersion, controller, expectedConfigVersion: 1,
    baselineCandidateId: "local", reasoningEffort: "high", busyPolicy: "reject", ...over, routing: { enabled: false, profileId: "default", candidateIds: ["local"], fallbackCandidateId: "local", ...routing } });
  const put = (body: Control["ConfigChange"]) => f.call(`${s.path}/config`, { method: "PUT", cookie: f.cookie, body });
  const refused = async (body: Control["ConfigChange"]) => { const response = await put(body); expect(response.status).toBe(409); return ((await response.json()) as { error: { code: string } }).error.code; };
  expect(await refused(change({ baselineCandidateId: "metered", reasoningEffort: "none" }, { candidateIds: ["metered"], fallbackCandidateId: "metered" }))).toBe("candidate-unavailable");
  expect(await refused(change({ reasoningEffort: "none" }, { candidateIds: ["local", "metered"] }))).toBe("candidate-unavailable");
  expect(await refused(change({ reasoningEffort: "none" }, { fallbackCandidateId: "metered" }))).toBe("candidate-unavailable");
  expect(await refused(change({ baselineCandidateId: "gone" }))).toBe("candidate-unavailable");
  expect(await refused(change({}, { fallbackCandidateId: "gone" }))).toBe("candidate-unavailable");
  expect(await refused(change({}, { profileId: "fast" }))).toBe("candidate-unavailable");
  // A fallback outside the routing set is admitted here, as before; the host's routing.validate refuses it.
  const accepted = await success<Control["ConfigReceipt"]>(await put(change({}, { candidateIds: ["metered"], fallbackCandidateId: "local" })));
  expect(accepted.status).toBe("queued");
});

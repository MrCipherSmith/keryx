// A review that runs every wave inside one turn was refused once its first waves had spent the turn's shared runtime
// pool (48 refusals in 10 review sessions). With `maxScopeRuntimeMs` each named scope (a review wave) reserves from
// its own pool, while unscoped children keep the shared one.
import { expect, test } from "bun:test";
import { RemainingBudgetLedger } from "./ledger";

const limits = { maxScopeChildren: 32, maxScopes: 4, maxScopeRuntimeMs: 10_000 };

test("each scope has its own runtime pool, so a spent wave does not refuse the next wave", () => {
  const ledger = new RemainingBudgetLedger({ maxRuntimeMs: 10_000 }, limits);
  expect(ledger.admit({ reservationId: "a1", maxRuntimeMs: 6_000 }, "wave-1").ok).toBe(true);
  expect(ledger.admit({ reservationId: "a2", maxRuntimeMs: 6_000 }, "wave-1").ok).toBe(false);
  expect(ledger.admit({ reservationId: "b1", maxRuntimeMs: 10_000 }, "wave-2").ok).toBe(true);
  expect(ledger.remainingFor("wave-1").maxRuntimeMs).toBe(4_000);
  expect(ledger.remainingFor("wave-2").maxRuntimeMs).toBe(0);
  expect(ledger.remainingFor("wave-3").maxRuntimeMs).toBe(10_000);
});

test("scoped children never spend the shared pool, and unscoped children never spend a scope's", () => {
  const ledger = new RemainingBudgetLedger({ maxRuntimeMs: 5_000 }, limits);
  expect(ledger.admit({ reservationId: "w", maxRuntimeMs: 9_000 }, "wave-1").ok).toBe(true);
  expect(ledger.remaining.maxRuntimeMs).toBe(5_000);
  expect(ledger.admit({ reservationId: "u", maxRuntimeMs: 5_000 }).ok).toBe(true);
  expect(ledger.remaining.maxRuntimeMs).toBe(0);
  expect(ledger.remainingFor("wave-1").maxRuntimeMs).toBe(1_000);
});

test("a finished scoped child gives its unused time back to its own scope only", () => {
  const ledger = new RemainingBudgetLedger({ maxRuntimeMs: 5_000 }, limits);
  ledger.admit({ reservationId: "w", maxRuntimeMs: 8_000 }, "wave-1");
  ledger.release("w", { maxRuntimeMs: 3_000 });
  expect(ledger.remainingFor("wave-1").maxRuntimeMs).toBe(7_000);
  expect(ledger.remaining.maxRuntimeMs).toBe(5_000);
  ledger.release("w", { maxRuntimeMs: 0 });
  expect(ledger.remainingFor("wave-1").maxRuntimeMs).toBe(7_000);
});

test("without maxScopeRuntimeMs every scope still shares the one pool", () => {
  const ledger = new RemainingBudgetLedger({ maxRuntimeMs: 10_000 }, { maxScopeChildren: 32, maxScopes: 4 });
  expect(ledger.admit({ reservationId: "a", maxRuntimeMs: 6_000 }, "wave-1").ok).toBe(true);
  expect(ledger.admit({ reservationId: "b", maxRuntimeMs: 6_000 }, "wave-2").ok).toBe(false);
  expect(ledger.remainingFor("wave-2").maxRuntimeMs).toBe(4_000);
});

test("the scope count cap still bounds the pools a turn can open", () => {
  const ledger = new RemainingBudgetLedger({ maxRuntimeMs: 1_000 }, { ...limits, maxScopes: 1 });
  expect(ledger.admit({ reservationId: "a", maxRuntimeMs: 1_000 }, "wave-1").ok).toBe(true);
  const denied = ledger.admit({ reservationId: "b", maxRuntimeMs: 1_000 }, "wave-2");
  expect(denied.ok).toBe(false);
  expect(denied.ok ? "" : denied.reason).toContain("scope count cap");
});

// A refusal from the turn's shared subagent runtime pool says what to do next. Without it a model retried with
// ever smaller timeouts while harness nudges drove more refused dispatches (session d386fd03).
import { expect, test } from "bun:test";
import { RemainingBudgetLedger } from "../../child/ledger";
import { SUBAGENT_POOL_SPENT_MARKER } from "../../../lib/subagent-pool";
import { runtimePoolHint, SUBAGENT_MIN_USEFUL_RUNTIME_MS } from "./spawn-subagent-tool";

const refusal = (asked: number, left: number): string =>
  `budget inheritance denied: child maxRuntimeMs ${asked} exceeds parent remaining ${left}`;

test("a spent pool with no running child says it refills only on the operator's next message", () => {
  const hint = runtimePoolHint(refusal(120_000, 6727), 0);
  expect(hint).toContain(SUBAGENT_POOL_SPENT_MARKER);
  expect(hint).toContain("6727 ms remain");
  expect(hint).toContain("only when the operator sends the next message");
  expect(hint).toContain("end the turn");
});

test("children still running may give time back: retry after they finish, the pool is not called spent", () => {
  const hint = runtimePoolHint(refusal(600_000, 0), 8);
  expect(hint).not.toContain(SUBAGENT_POOL_SPENT_MARKER);
  expect(hint).toContain("8 child(ren) still run");
});

test("enough time left for a useful child names the largest timeout that fits", () => {
  const left = SUBAGENT_MIN_USEFUL_RUNTIME_MS + 1;
  const hint = runtimePoolHint(refusal(600_000, left), 0);
  expect(hint).not.toContain(SUBAGENT_POOL_SPENT_MARKER);
  expect(hint).toContain(`timeout_ms of at most ${left}`);
});

test("a spent wave pool points at the next wave and never says the turn is spent", () => {
  const hint = runtimePoolHint(refusal(300_000, 1_000), 0, "pkg/slices-001");
  expect(hint).not.toContain(SUBAGENT_POOL_SPENT_MARKER);
  expect(hint).toContain("wave pkg/slices-001");
  expect(hint).toContain("keryx review next");
  expect(hint).not.toContain("operator sends the next message");
});

test("a wave pool with useful time left names the largest timeout that fits", () => {
  const left = SUBAGENT_MIN_USEFUL_RUNTIME_MS + 5;
  expect(runtimePoolHint(refusal(600_000, left), 2, "pkg/round")).toContain(`timeout_ms of at most ${left}`);
});

test("a refusal that is not about the runtime pool gets no pool hint", () => {
  expect(runtimePoolHint("subagent child count cap 32 reached", 0)).toBe("");
  expect(runtimePoolHint("child maxToolCalls 5 exceeds parent remaining 2", 0)).toBe("");
});

test("the ledger counts a reservation as running until it is released", () => {
  const ledger = new RemainingBudgetLedger({ maxRuntimeMs: 10_000 });
  expect(ledger.admit({ reservationId: "a", maxRuntimeMs: 4_000 }).ok).toBe(true);
  expect(ledger.admit({ reservationId: "b", maxRuntimeMs: 4_000 }).ok).toBe(true);
  expect(ledger.outstandingCount).toBe(2);
  ledger.release("a", { maxRuntimeMs: 1_000 });
  expect(ledger.outstandingCount).toBe(1);
  ledger.release("a", { maxRuntimeMs: 1_000 });
  expect(ledger.outstandingCount).toBe(1);
});

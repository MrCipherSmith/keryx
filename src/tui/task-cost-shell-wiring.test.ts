// Flow 341 (AC3) — proves `launchTuiAgentShell` (`tui-shell.ts`) actually
// wires `recordTurnTaskCostBestEffort` into the real interactive turn
// dispatch: THIS turn's own tokens (not the session's cumulative counter),
// fired `void` after the turn has settled, never delaying the next prompt.
// Same source-text-audit idiom `turn-guard-shell-wiring.test.ts` uses for
// logic wired deep inside this un-launchable-headlessly function
// (`launchTuiAgentShell` declines at its first line without a controlling
// TTY). The record's real *contents* are proven by
// `tui-shell.test.ts`'s "flow 341" behavioral test; this file proves the
// shell calls it at all, with the right inputs, at the right time.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

const SOURCE = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");
const FN_START = SOURCE.indexOf("export async function launchTuiAgentShell(opts: {");

test("launchTuiAgentShell exists and this audit is anchored inside it", () => {
  expect(FN_START).toBeGreaterThan(-1);
});

test("THIS turn's own tokens are summed by one per-turn handler, installed before runAgentTurn, and io.onUsage is not re-wrapped per turn", () => {
  const createAt = SOURCE.indexOf("const turnUsage = createTurnUsage({", FN_START);
  expect(createAt).toBeGreaterThan(FN_START);
  const dispatchAt = SOURCE.indexOf("void (turnSignal.aborted ? Promise.resolve() : runAgentTurn(foregroundIo, deps, history, modelLine, {", FN_START);
  expect(dispatchAt).toBeGreaterThan(createAt);
  const between = SOURCE.slice(createAt, dispatchAt);
  expect(between).toContain("turnUsageSlot.set(turnUsageSink);");
  // Flow 483: wrapping `io.onUsage` inside `runLine` stacked one wrapper per turn and counted each
  // turn's usage once per earlier turn. The hook is installed once, at shell setup.
  expect(between).not.toContain("io.onUsage =");
  expect(SOURCE).not.toContain("prevOnUsageForCost");
  expect(SOURCE.match(/installTurnUsageSink\(io\)/g)).toHaveLength(1);
  // The sink is released when the turn settles, before anything else in the callback.
  const finallyAt = SOURCE.indexOf("})).finally(() => {", dispatchAt);
  expect(SOURCE.slice(finallyAt, finallyAt + 160)).toContain("turnUsageSlot.clear(turnUsageSink);");
});

test("recordTurnTaskCostBestEffort is called inside the turn's .finally(), fired with `void` (never awaited by the settle callback)", () => {
  const dispatchAt = SOURCE.indexOf("void (turnSignal.aborted ? Promise.resolve() : runAgentTurn(foregroundIo, deps, history, modelLine, {", FN_START);
  expect(dispatchAt).toBeGreaterThan(FN_START);
  const finallyAt = SOURCE.indexOf("})).finally(() => {", dispatchAt);
  expect(finallyAt).toBeGreaterThan(dispatchAt);
  const callAt = SOURCE.indexOf("void recordTurnTaskCostBestEffort({", finallyAt);
  expect(callAt).toBeGreaterThan(finallyAt);
  const callEnd = SOURCE.indexOf("});", callAt);
  const call = SOURCE.slice(callAt, callEnd + "});".length);
  expect(call).toContain("providerId: deps.providerId,");
  expect(call).toContain("modelId: deps.modelId,");
  expect(call).toContain("inputTokens: turnUsage.totals.input,");
  expect(call).toContain("outputTokens: turnUsage.totals.output,");
  expect(call).toContain("success: !turnFailed,");
  expect(call).toContain('...(turnCategory !== undefined ? { category: turnCategory } : {}),');
});

// PR #737's routing classifier wiring: `turnCategory` is captured ONCE, from
// `routingOutcome?.category`, UNCONDITIONALLY for the turn — after the
// routed-only branch closes (so a `session-default` resolution, not only an
// actual reroute, still sets it), and before the turn even dispatches.
test("turnCategory is captured unconditionally from routingOutcome?.category, outside the routed-only branch, before the turn dispatches", () => {
  const routingOutcomeDeclAt = SOURCE.indexOf("let routingOutcome: RoutingClassifierTurnResult | undefined;", FN_START);
  expect(routingOutcomeDeclAt).toBeGreaterThan(FN_START);

  const routedBranchAt = SOURCE.indexOf("if (!turnSignal.aborted && routingOutcome?.routed !== undefined) {", routingOutcomeDeclAt);
  expect(routedBranchAt).toBeGreaterThan(routingOutcomeDeclAt);
  const meteringAt = SOURCE.indexOf("createMeteredRoutingProvider({", routingOutcomeDeclAt);
  expect(meteringAt).toBeGreaterThan(routingOutcomeDeclAt);
  expect(meteringAt).toBeLessThan(routedBranchAt);

  const turnCategoryAt = SOURCE.indexOf(
    "const turnCategory: RoutingCategory | undefined = routingOutcome?.category;",
    FN_START,
  );
  const sourceFile = ts.createSourceFile("shell-source.ts", SOURCE, ts.ScriptTarget.Latest, true);
  function findTurnBlock(node: ts.Node): ts.Block | undefined {
    if (ts.isBlock(node) && node.statements.some((statement) => statement.getStart(sourceFile) === routingOutcomeDeclAt)) {
      return node;
    }
    return ts.forEachChild(node, findTurnBlock);
  }
  const statements = findTurnBlock(sourceFile)?.statements ?? [];
  const routingBranch = statements.find((statement) =>
    ts.isIfStatement(statement) && statement.getStart(sourceFile) < routedBranchAt && routedBranchAt < statement.end);
  const turnCategory = statements.find((statement) => statement.getStart(sourceFile) === turnCategoryAt);
  expect(routingBranch).toBeDefined();
  expect(turnCategory).toBeDefined();
  expect(turnCategoryAt).toBeGreaterThanOrEqual(routingBranch?.end ?? SOURCE.length);

  const dispatchAt = SOURCE.indexOf("void (turnSignal.aborted ? Promise.resolve() : runAgentTurn(foregroundIo, deps, history, modelLine, {", FN_START);
  expect(dispatchAt).toBeGreaterThan(turnCategoryAt);
});

test("the record call runs AFTER setMainAgent has already read turnFailed for this turn (ordering: outcome computed, THEN recorded)", () => {
  const setMainAgentAt = SOURCE.indexOf('setMainAgent(turnFailed ? "failed" : "done"', FN_START);
  expect(setMainAgentAt).toBeGreaterThan(FN_START);
  const callAt = SOURCE.indexOf("void recordTurnTaskCostBestEffort({", FN_START);
  expect(callAt).toBeGreaterThan(setMainAgentAt);
});

// The spend ledger (ADR-0006 S1). What the hooks do is tested where they live (`model-call-meter.test.ts`,
// `run-external-factory.test.ts`, `games/model-turn.spend.test.ts`); here, that the shell hands them out.
test("the shell records the main turn, the side worker, the next-step suggestion, the games and /delegate in the spend ledger", () => {
  const part = (from: string, to: string): string => {
    const start = SOURCE.indexOf(from);
    expect(start, from).toBeGreaterThan(-1);
    return SOURCE.slice(start, SOURCE.indexOf(to, start));
  };
  expect(part("const recordCallSpend: ModelCallListener", "\n")).toContain('recordSpend({ ...call, sessionId: liveSession.summary.id, projectRoot: sessionCwd, surface: "shell" })');
  expect(SOURCE).toContain("io.onModelCall = recordCallSpend;");
  expect(part("const sideIo: AgentIO = {", "await runAgentTurn(sideIo")).toContain("onModelCall: recordCallSpend,");
  expect(part("const suggestNextStep = async", "sanitizeNextStepSuggestion(")).toContain("onModelCall: recordCallSpend,");
  expect(part("openGamesModal(otui, chrome, {", "});")).toContain("onModelCall: recordCallSpend,");
  expect(part("attachExternalOperator({", "ask: async")).toMatch(/onRunSpend: \(run\) => recordSpend\(.*surface: "child", parentSurface: "shell" \}\)/);
});

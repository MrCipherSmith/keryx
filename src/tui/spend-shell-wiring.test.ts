// The interactive shells' side of the spend ledger (ADR-0006 S1). `launchTuiAgentShell` cannot be started without a
// terminal, so what it hands to whom is read from the source, as `task-cost-shell-wiring.test.ts` does; what the hooks do
// with it is tested where they live (`model-call-meter.test.ts`, `run-external-factory.test.ts`, `spend.test.ts`).

import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runGameModelTurn } from "./games/model-turn";
import type { GameDefinition, GameState } from "./games/types";
import type { ModelCall } from "../harness/provider/model-call-meter";
import type { ProviderPort } from "../harness/provider/types";

const read = (file: string): string => readFileSync(path.join(import.meta.dir, file), "utf8");
const TUI = read("tui-shell.ts");
const SHELL = read("../commands/shell.ts");
/** The text of `source` from `from` to the next `to`. */
function part(source: string, from: string, to: string): string {
  const start = source.indexOf(from);
  expect(start, from).toBeGreaterThan(-1);
  return source.slice(start, source.indexOf(to, start));
}

test("the TUI records the main turn, the side worker, the next-step suggestion and the games as calls of its session", () => {
  const recorder = part(TUI, "const recordCallSpend: ModelCallListener", "\n");
  expect(recorder).toContain('recordSpend({ ...call, sessionId: liveSession.summary.id, projectRoot: sessionCwd, surface: "shell" })');
  expect(TUI).toContain("io.onModelCall = recordCallSpend;");
  expect(part(TUI, "const sideIo: AgentIO = {", "await runAgentTurn(sideIo")).toContain("onModelCall: recordCallSpend,");
  expect(part(TUI, "const suggestNextStep = async", "sanitizeNextStepSuggestion(")).toContain("onModelCall: recordCallSpend,");
  expect(part(TUI, "openGamesModal(otui, chrome, {", "});")).toContain("onModelCall: recordCallSpend,");
});

test("both shells record their subagents, and the external agents they start, as children of a shell session", () => {
  const child = 'surface: "child", parentSurface: "shell" })';
  const native = SHELL.split("onChildCall: (call) => recordSpend({ ...call,").slice(1).map((rest) => rest.slice(0, rest.indexOf("\n")));
  expect(native).toHaveLength(2);
  for (const line of native) expect(line).toContain(child);
  expect(part(part(SHELL, "runExternal: createLazyRunExternal({", "}),\n          }),"), "onRunSpend: (run) =>", "\n")).toContain(child);
  expect(part(part(TUI, "attachExternalOperator({", "ask: async"), "onRunSpend: (run) =>", "\n")).toContain(child);
});

test("a game's model move is reported as a call, with or without usage", async () => {
  const calls: ModelCall[] = [];
  const provider = {
    describe: () => ({}),
    stream: async function* () {
      yield { kind: "text_delta", text: "1", sequence: 0, attemptId: "a" };
      yield { kind: "model_end", sequence: 1, attemptId: "a" };
    },
  } as unknown as ProviderPort;
  const game = { systemPrompt: () => "s", stateForModel: () => "u", parseMove: () => undefined } as unknown as GameDefinition;
  await runGameModelTurn(game, {} as GameState, { provider: "p", model: "m", providerFactory: () => provider, onModelCall: (call) => calls.push(call) });
  expect(calls).toEqual([{ provider: "p", model: "m", usage: undefined }]);
});

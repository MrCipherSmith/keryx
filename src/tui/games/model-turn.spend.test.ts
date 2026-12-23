import { expect, test } from "bun:test";
import type { ModelCall } from "../../harness/provider/model-call-meter";
import type { ProviderPort } from "../../harness/provider/types";
import { runGameModelTurn } from "./model-turn";
import type { GameDefinition, GameState } from "./types";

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

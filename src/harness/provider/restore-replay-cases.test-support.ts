// Which case of hub-session-sync specification 5.5 applies to each provider adapter when it is
// sent the history of a session restored from the Team Hub (flow 534, AC-9).
//
// A restored line was uploaded without its `reasoning`, so no line of a restored session carries
// provider replay data. An adapter then falls into one of three cases:
//
//   - `no-replay-needed`: the adapter never sends replay data, so nothing is missing;
//   - `tolerates-missing-replay`: the adapter sends replay data when a line has it and sends the
//     tool round without it when the line has none;
//   - `requires-replay`: the remote API refuses a tool-bearing request whose earlier assistant
//     tool-call turns lack replay data. Such an adapter states `requiresToolReplay` in its
//     description and is sent the restored tool rounds as plain text
//     (`simplifyRestoredToolRounds` in `src/session/restored-history.ts`).
//
// The table states what each adapter sends. `restore-replay-cases.test.ts` builds every adapter
// through the registry and fixes the case against a deterministic endpoint; no real provider
// endpoint is called, so whether a real endpoint accepts a restored history is not verified.
//
// Test data, not the source of the decision: at run time a host reads `describe().requiresToolReplay`
// of the provider it holds. The table is what the test holds each adapter to, and nothing else reads it.
//
// Data only: no imports, no I/O.

export type RestoreReplayCase = "no-replay-needed" | "tolerates-missing-replay" | "requires-replay";

/**
 * The adapters `makeProvider` builds. The compatible engine is listed once per replay setting of
 * its grant (`reasoning.replay`), because the setting, not the provider name, decides the case.
 */
export type RestoreReplayAdapter =
  | "anthropic"
  | "openai"
  | "openai-codex"
  | "gemini"
  | "ollama"
  | "compat"
  | "compat:minimax"
  | "compat:deepseek";

export interface RestoreReplayCaseEntry {
  case: RestoreReplayCase;
  /** One sentence: what in the adapter makes this the case. */
  basis: string;
}

export const RESTORE_REPLAY_CASES: Readonly<Record<RestoreReplayAdapter, RestoreReplayCaseEntry>> = {
  anthropic: {
    case: "tolerates-missing-replay",
    basis: "It replays only the thinking blocks a line owns and otherwise sends the turn as text and tool_use blocks alone.",
  },
  openai: {
    case: "tolerates-missing-replay",
    basis: "It puts a line's own reasoning items ahead of its function_call items and sends the function calls alone when the line has none.",
  },
  "openai-codex": {
    case: "tolerates-missing-replay",
    basis: "It uses the same request serializer as the openai adapter, under its own provider identifier.",
  },
  gemini: {
    case: "tolerates-missing-replay",
    basis: "It attaches a thoughtSignature to a functionCall part only when the line carries one and sends the part without it otherwise.",
  },
  ollama: {
    case: "no-replay-needed",
    basis: "It is the compatible engine with no replay setting, which never adds a replay field to a message.",
  },
  compat: {
    case: "no-replay-needed",
    basis: "Without a replay setting the engine sends content and tool_calls only, whatever replay data a line carries.",
  },
  "compat:minimax": {
    case: "tolerates-missing-replay",
    basis: "It adds reasoning_details or the raw content only when the line owns such an item and sends the message unchanged otherwise.",
  },
  "compat:deepseek": {
    case: "requires-replay",
    basis: "The remote API answers HTTP 400 to a tool-bearing request whose earlier assistant tool-call turns lack reasoning_content, which a restored line cannot supply.",
  },
};

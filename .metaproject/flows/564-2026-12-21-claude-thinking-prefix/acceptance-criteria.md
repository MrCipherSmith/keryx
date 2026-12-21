# Acceptance Criteria

Rules:

- Criteria lines use the exact format `- ACn: <criterion>`.
- After `flow freeze` this file is checksum-protected: any edit outside
  `keryx flow ac update` fails every gate and status transition.

## Criteria

- AC1: For a model with the check, on the Anthropic adapter and behind OpenRouter, no request carries a thinking block after a change of the system instruction, the tools or an earlier message, and a request after such a change is accepted by an endpoint that runs the documented check. [verify: exec `bun test src/harness/provider/bound-thinking.test.ts`]
- AC2: Thinking blocks written after the change, and all blocks of an unchanged history, are still sent. [verify: exec `bun test src/harness/provider/bound-thinking.test.ts`]
- AC3: The profile says which Claude models have the check; the documented seven and an unknown id do, the 5.0 models and older do not, and their requests and saved items are unchanged. [verify: exec `bun test src/harness/routing/model-capability-curated.test.ts src/harness/provider/anthropic src/harness/provider/bound-thinking.test.ts`]
- AC4: The binding survives a save and a reload of the session, and a malformed one is dropped. [verify: exec `bun test src/session/store.test.ts`]
- AC5: On the Anthropic adapter a refusal for a changed conversation is answered once without earlier thinking; any other 400 is reported and not repeated. [verify: exec `bun test src/harness/provider/bound-thinking.test.ts`]

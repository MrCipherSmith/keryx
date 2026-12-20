# Implementation Plan

Status: planned

## Approach

One pure module, `src/assistant/capabilities.ts`, holds the vocabulary and the inventory:

- `Capability = "read" | "change-with-card" | "never"`, each with its meaning for the assistant.
- The chat's operator tools by name, each with its capability and why (`read` tools are `risk: "read"`;
  `change-with-card` tools are `risk: "write"`).
- `keryx_query`'s verbs: every `VerbSpec` in `keryx-allowlist.ts` declares `capability: "read"` (the type admits only
  `read`, so a verb that writes cannot be added without changing the type); the verbs left out are listed as `never`
  with the reason the file header gives.
- Project-session requests: a capability per request class, plus `requestCapability(request)` (a shell command is
  never `read`: nothing reads its text any more).
- `capabilityApprovalEnabled(env)`: `KERYX_ASSISTANT_CAPABILITIES=1`.

`assistantMayAnswer` (request-answer.ts) takes the capability branch when the flag is on: after the existing floor
checks, `never` refuses, `change-with-card` refuses with "the operator confirms it on a card" (the chat's
`project_request_answer` then routes it through the operator's card, as today for any request it may not answer),
`read` continues to the path, unknown-question, rights and cut checks. `shellAnswerable` is not called.

`keryx assistant capabilities [--json]` prints the inventory.

## Steps

1. `capabilities.ts` + `capability` on every keryx `VerbSpec`; tests that every chat tool and verb is declared and
   matches its risk.
2. The flag branch in `assistantMayAnswer`; tests with the flag on and off.
3. The CLI command, help, registry, CLI reference.
4. ADR-0004, CHANGELOG (Unreleased → Added).

## Risks

- Both sides read `assistantMayAnswer` (the chat and the session leg, `answer-provider.ts`); each reads the flag from
  its own environment. A mismatch is fail-closed: the stricter side refuses, and the request goes to the operator.
- With the flag on, the assistant stops answering project shell commands and edits itself (owner decision 2026-12-18
  let it run tests and builds); recorded as an open question in the ADR.

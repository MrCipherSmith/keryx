# Implementation Plan

Status: draft

## Approach

Build phases A0 and A1 of `docs/requirements/keryx-operator-assistant/implementation-plan.md`. Suggest-only first: no request is answered without a button press. Reuse the existing Telegram transport and interception points (`askApproval`, `askChoice`, the ACP prompts); add the `AnswerProvider` seam, the classifier, the rights file and the assistant topic.

## Steps

1. A0.1 spike: service topics and one-bot-per-machine against a fake Bot API; record the result in the package.
2. A0.2 durable store and restart contract.
3. A0.3 process skeleton, A0.4 tier resolution, A0.5 session feed.
4. A1.1 `AnswerProvider` and interception, A1.2 classifier, A1.3 rights file and floor.
5. A1.4 model proposal with minimised input, A1.5 Telegram escalation and callbacks, A1.6 journal and revoke, A1.7 stale-state re-check.
6. A1.8: Shell command and read-only Desktop panel (the A3 slice AC14 needs).
7. Tests named in the criteria; static check; update the package and roadmap to what shipped.

## Risks

- Prompt injection through request text: floor and deterministic decide step; no automatic answers in this flow.
- The interception seam may not fit the remote client and the ACP prompts the same way; the A0.1 spike and A1.1 will show it.
- Several machines in one group is a later flow; this flow assumes one.

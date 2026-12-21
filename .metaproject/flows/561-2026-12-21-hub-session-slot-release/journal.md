# Flow Journal

- 2026-12-21T10:13:50.720Z - flow created
- 2026-12-21T10:14:33.874Z - task-added: T5: Lost answer settles the slot
- 2026-12-21T10:14:34.207Z - task-added: T6: Unknown run ends on an exact refusal
- 2026-12-21T10:14:34.540Z - task-added: T7: release-expired-idle refuses when the Hub would not accept it
- 2026-12-21T10:14:34.877Z - task-added: T8: Recovery documentation
- 2026-12-21T10:14:35.207Z - frozen: 9 criteria; checksum recorded
- 2026-12-21T10:14:35.532Z - started
- 2026-12-21 - decision: implemented inline in the main session, not through task workers. The fixes meet in the same functions of `bridge.ts` and `events.ts`, so parallel workers would have edited the same files.
- 2026-12-21 - decision: an expired command keeps its identity. Hub may send the same envelope again only to ask for the answer; it never authorizes it. This extends the written contract in `protocol.md` and waits for the owner's confirmation.
- 2026-12-21 - decision: no timer frees a slot. Every release needs an answer of the machine or the operator's settlement.

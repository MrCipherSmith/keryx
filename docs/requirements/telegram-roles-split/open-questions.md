# Open Questions: Telegram Roles Split

Version: 0.1.0

Decisions for the owner. Each names the phase it blocks and a proposed default. **Q1, Q2, Q3 and Q5 are decided**
(owner, 2026-12-24): the proposed default in each case.

| # | Question | Blocks | Proposed default |
|---|---|---|---|
| Q1 (decided) | When a session is remote-controlled, does the assistant still post the card with buttons in its general topic (with a link to the hub topic), or only a link? | P2 | Card with buttons and the link: the operator can answer from either place, and P3 keeps them consistent. |
| Q2 (decided) | Rename suffix for migrated assistant session topics: ` (moved)`, or delete them? | P2 | Rename and close, never delete: the history stays. |
| Q3 (decided) | Migrate the legacy project topics (`assistant/project-topics.json`) the same way now, or leave them to the existing "(gone)" cleanup? | P2 | Migrate them in the same pass with the same message. |
| Q4 | Should the assistant offer to start `/remote-control` (or Desktop share) for a session from its card ("Open a topic for this session")? | P2 follow-up | Not in this program; record as a follow-up once the Desktop share leaves preview. |
| Q5 (decided) | Should the hub archive a session's topic when the session is archived or deleted in Desktop, or only when it closes and is orphaned? | P2 | Archive on Desktop archive/delete too (§6.3). |
| Q6 | Where does the "Answered via …" text say the answering person's name when several users are on the allowlist? | P3 | Surface and time only; names stay out of messages. |
| Q7 | Legacy installs without `bot-identity.json`: warn and proceed (proposed), or refuse configuration until the other side has started once? | P1 | Warn and proceed; the start-time check closes the gap. |
| Q8 | Which throwaway bot and group are used for P0, and who keeps the evidence file? | P0 | The owner creates both; the evidence file lives in this package, scrubbed of ids. |
| Q9 | Does Desktop settings show the two bots on one page, or keep them in their screens with cross-links? | P4 | Keep them where they are (Assistant → Telegram; project Telegram settings) with a role line and a link to the other. |

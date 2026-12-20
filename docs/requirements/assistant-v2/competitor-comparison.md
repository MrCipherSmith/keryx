# Competitor comparison: supervising coding agents from a phone or chat

Date: 2026-12-20. Answers [open question Q3](open-questions.md). A short desk review of public pages, not a hands-on
test. The Keryx column is what [prd.md](prd.md) **plans**; "v1" marks what ships today.

**How to read it.** Numbers are sources (list below). "n/f" means not found in the pages read — it is not proof the
product lacks the feature. Pages were read through a fetch tool that returns extracted text, so open the link before
relying on a single cell. Columns: Claude Code (Remote Control and channels), OpenClaw, OpenAI Codex, Cursor cloud
agents (its docs now redirect to a "Grok Build" domain), GitHub Copilot cloud agent.

| Feature | Keryx | Claude Code | OpenClaw | Codex | Cursor | Copilot |
|---|---|---|---|---|---|---|
| Works with no desktop UI open | P3 (v1: no) | partial: your process must run; cloud sessions do not need it [1][2] | yes, self-hosted gateway [6] | partial: remote use needs the host awake with the app running [10] | cloud agents [14] | yes, cloud sandbox [18] |
| Chat-app surface | Telegram (v1) | Telegram, Discord, iMessage; research preview [3] | Telegram, Slack and more [6] | n/f | n/f (agents can use Slack as a tool [15]) | Slack, Teams [19] |
| Phone surface | Telegram | mobile app [2] | iOS/Android apps [7] | ChatGPT app, preview [9] | iOS app, beta [14] | GitHub Mobile [18] |
| Approve from phone | v1; P2 | yes [1][3] | yes, buttons or command; 30 min expiry [7] | yes [9] | n/f for tool approvals | partial: CLI sessions steered from mobile [19][20] |
| Answered once, closed everywhere | P2 | n/f | partial: apps show the winning decision [7] | n/f (state syncs [9]) | n/f | n/f |
| Permission model, audit | P4: typed capabilities, shell audit | modes; audit n/f [2] | modes, allowlists, 30-day metadata audit [7][8] | sandbox modes + approval policy [12] | n/f | asks before tool calls that need it [19] |
| Diff or summary on phone | P5 | diff pane [1] | action summaries, command text; diffs n/f [7] | diffs, test results, screenshots [9] | full diffs [14] | diff before PR [21] |
| "Done / needs you" notice | P5 | push [2] | run output to chat [16] | yes [10] | push, Live Activities [14] | live notifications [22][23] |
| Schedules, daily digest | P5: digest 09:00 | scheduled tasks; digest n/f [4] | cron to chat; digest n/f [16] | scheduled tasks; digest n/f [11] | automations, web-managed; digest n/f [15] | automations; digest n/f [24] |
| Voice | voice notes, local (v1); P5 | CLI dictation only [5] | voice notes transcribed [17] | voice on iOS via paired desktop [13] | voice input [14] | dictation [18] |
| Memory of preferences | P6: listed, removable | editable memory files [25] | Markdown files [26] | local, off by default [27] | n/f | Copilot Memory, deletable [28] |
| Spend: tracking, limits | P6: tracking; owner-set limits, none by default | usage estimate, account limits [29] | usage views; own limit n/f [30] | plan windows; cap n/f [31] | n/f (billing web-only [15]) | budgets with hard stop [32] |
| Long errand that reports back | P6 | parallel threads report finish [2] | isolated runs deliver results [16] | task notifies [10] | agent notifies [14] | session notifies [23] |

**Also seen, lower confidence** (search summaries only, pages not read): phone approval apps for sessions running on
your own machine, such as [Omnara](https://github.com/omnara-ai/omnara) and, per a competing vendor's
[comparison page](https://pushary.com/best-ai-agent-control-tools), Happy; and Devin, with
[Slack DMs per run](https://docs.devin.ai/integrations/slack.md),
[scheduled automations](https://docs.devin.ai/product-guides/automations) and
[usage budgets](https://docs.devin.ai/release-notes/overview).

## What this means for the P5/P6 order

**Recommendation (the owner decides): keep P5 before P6, and move spend tracking (AV-6.2) into P5.**

- Phone diffs, approvals and "done" notices are already common (Codex, Cursor, Copilot, Claude Code). P5 is catch-up
  on the basics, so it should not wait. Suggested order inside P5: AV-5.2 and AV-5.4 (notice and buttons), AV-5.1
  (diff summary), AV-5.3 (digest).
- AV-5.3 puts spend in the digest, but tracking is AV-6.2 in P6. Moving AV-6.2 forward removes that dependency. Limits
  (AV-6.3) can stay in P6: the Q5 decision sets no default limit, and the limits found elsewhere are account-level.
- Memory (AV-6.1) and errands (AV-6.4) can stay in P6: several products keep preference memory and report finished
  runs, so they are not a gap that blocks daily phone use.
- Where Keryx can stand out: one request state closed on every surface (P2) and a built-in daily digest (P5). Neither
  was found complete elsewhere in the pages read.

## Sources

All accessed 2026-12-20.

1. Claude Code, Remote Control — <https://code.claude.com/docs/en/remote-control>
2. Claude Code, mobile — <https://code.claude.com/docs/en/mobile>
3. Claude Code, channels — <https://code.claude.com/docs/en/channels>
4. Claude Code, scheduled tasks — <https://code.claude.com/docs/en/scheduled-tasks>
5. Claude Code, voice dictation — <https://code.claude.com/docs/en/voice-dictation>
6. OpenClaw, docs index and Telegram — <https://docs.openclaw.ai/llms.txt>, <https://docs.openclaw.ai/channels/telegram>
7. OpenClaw, exec approvals — <https://docs.openclaw.ai/tools/exec-approvals>
8. OpenClaw, audit — <https://docs.openclaw.ai/cli/audit>
9. OpenAI, Codex from anywhere (2026-05-14) — <https://openai.com/index/work-with-codex-from-anywhere/>
10. Codex, remote connections — <https://learn.chatgpt.com/docs/remote-connections>
11. Codex, automations — <https://learn.chatgpt.com/docs/automations?surface=app>
12. Codex, sandboxing — <https://learn.chatgpt.com/codex/sandboxing>
13. Codex, voice — <https://learn.chatgpt.com/codex/features/voice>
14. Cursor, iOS app (2026-06-29) — <https://cursor.com/blog/ios-mobile-app>
15. Cursor, cloud agents on mobile — <https://docs.grok.com/build/agents-window/cloud-agent/mobile>
16. OpenClaw, scheduled jobs — <https://docs.openclaw.ai/automation/cron-jobs>
17. OpenClaw, audio and voice notes — <https://docs.openclaw.ai/nodes/audio>
18. GitHub, cloud agent on mobile — <https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-on-mobile>
19. GitHub changelog, connected cloud experience (2026-10-28) — <https://github.blog/changelog/2026-10-28-work-from-anywhere-with-a-new-connected-copilot-cloud-experience/>
20. GitHub changelog, CLI remote control (2026-05-18; title only) — <https://github.blog/changelog/2026-05-18-remote-control-for-copilot-cli-sessions-now-generally-available-on-mobile-web-and-vs-code/>
21. GitHub changelog, mobile research and code (2026-04-08) — <https://github.blog/changelog/2026-04-08-github-mobile-research-and-code-with-copilot-cloud-agent-anywhere>
22. GitHub changelog, agent live notifications (2026-02-26; search summary) — <https://github.blog/changelog/2026-02-26-github-mobile-track-coding-agent-progress-in-real-time-with-live-notifications>
23. GitHub changelog, CLI session notifications (2026-07-08; search summary) — <https://github.blog/changelog/2026-07-08-github-mobile-live-notifications-for-copilot-cli-sessions>
24. GitHub, automations (search summary) — <https://docs.github.com/en/copilot/concepts/agents/cloud-agent/about-automations>
25. Claude Code, memory — <https://code.claude.com/docs/en/memory>
26. OpenClaw, memory — <https://docs.openclaw.ai/concepts/memory>
27. Codex, memories — <https://learn.chatgpt.com/docs/customization/memories?surface=app>
28. GitHub, Copilot Memory (search summary) — <https://docs.github.com/en/copilot/how-tos/use-copilot-agents/copilot-memory/manage-for-yourself>
29. Claude Code, costs — <https://code.claude.com/docs/en/costs>
30. OpenClaw, usage tracking — <https://docs.openclaw.ai/concepts/usage-tracking>
31. Codex, pricing — <https://learn.chatgpt.com/codex/pricing>
32. GitHub, budgets — <https://docs.github.com/en/copilot/concepts/billing-and-usage/organizations-and-enterprises/budgets>


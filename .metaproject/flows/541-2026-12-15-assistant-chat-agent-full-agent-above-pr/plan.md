# Implementation Plan

Status: planned (flow-orchestrator Phase 1)

## Approach

1. **Core agent session.** A new ACP profile `assistant` that behaves as the `shell` profile: the server's `shellProfile` stays one boolean, and the profile resolves to "shell behaviour + assistant roster + pinned root" rather than a third branch at the 51 `shellProfile` sites. The session root is pinned to the assistant workspace (`~/.keryx/assistant`, the W4 user store, created on demand) even when a parent directory is a git repository. It is separate from the decider's data directory (`keryxConfigDir()/assistant`, which holds `bot-token` and `rights.json`). The roster is the shell roster plus three assistant tools:
   - `projects_list`: the project registry (`lib/project-registry.ts`).
   - `sessions_list`: the machine-wide live session feed (`assistant/session-feed.ts listLiveSessions`).
   - `project_session_send {project, text, newSession?}`: a mutating tool that asks for approval under the session's permission mode, then sends the agent→client request `_keryx/assistant/send_to_project`. Desktop opens or focuses that project's window and submits the text to its session. A client that did not advertise the capability gets a tool error naming Desktop, and nothing is sent.
2. **Approval relay.** The chat agent's approvals race as today (the chat card), plus a relay leg into the assistant inbox with `asker: "assistant-chat"`. The assistant process forwards such a request to its Telegram topic verbatim and skips the model proposal step. The R8 floor already classes "asked by the assistant itself" as never-auto, so no rights file can answer it. If the process is stopped or Telegram is not configured, the leg resolves `unavailable` at once and only the chat card remains (R6). An answer in either place resolves the request once (the existing O_EXCL resolution file), and the Telegram message then shows the answered state.
3. **Desktop.**
   - The assistant chat runs in its own ACP process, kept apart from project sessions: a dedicated `assistant` bridge channel or webview. The implementer picks the smaller of the two and records the choice. It must not register the assistant as a project or show it in the projects rail. It is a singleton for the app.
   - The view reuses `Transcript`, `Composer` and the Approvals components, not the project-bound `SessionView`. The former AssistantView content becomes a side section (process, sessions, pending).
   - Sidebar: the bottom Assistant item uses `BrandMark` (keryx-mark) instead of the bell, and the palette entry follows. The welcome screen gets an entry point.
   - The assistant always launches with the bundled keryx. A usage error on `--profile assistant` shows "update keryx" in the assistant view, never the project noShell fatal.
   - Settings → Assistant tab (both call sites of `SettingsView`): process start/stop/status, Telegram, tiers and deadline, rights editor. Writes go through new keryx CLI verbs called by new Rust commands, mirrored in `dev/bridge.ts` and the fixtures. The bot token travels on stdin only.
4. **CLI.**
   - `keryx assistant config set`: validated by the existing loader, unknown keys refused.
   - `keryx assistant telegram set-users|set-topic`.
   - `keryx assistant rights show|set`: `set` reads JSON on stdin, validates with the loader's floor rules, writes the file as the operator with no write bit and bumps its version.
   - `docs/docs/cli-reference.md` and `group-subcommands.ts` updated.
5. **Docs.** Requirements package to v0.3.0: R20-R26 below, R17/R18 rewritten, A3 reshaped, decisions recorded.

New requirements (to land in the PRD by the docs task):

- R20: assistant chat session (profile, pinned workspace, bundled keryx gate)
- R21: assistant tools (`projects_list`, `sessions_list`, `project_session_send` through Desktop)
- R22: chat-agent approval relay through the assistant bot, verbatim, never auto-answered
- R23: Desktop assistant chat surface (sidebar mark, singleton, welcome entry, side status)
- R24: Settings → Assistant tab (process, Telegram, config) without a project connection
- R25: rights editor (operator-side writer, floor refusal, no write bit, version bump)
- R26: CLI write verbs for config, Telegram and rights

## Rejected alternatives

- A third ACP profile branch through the server: 51 `shellProfile` checks to touch. Rejected in favour of the alias form.
- Messaging other sessions over the agent bus: the bus is per project and absent from ACP, and leases block a second driver. Rejected in favour of the Desktop-forwarded request.
- Background project sessions through `keryx trigger run`: headless and invisible in the project window. The operator chose the Desktop path.
- Reusing `SessionView`: it is bound to project location, checkout, GitHub and flows.
- The `keryx serve` bot for chat approvals: the operator chose one bot per machine (the assistant's).

## State × event matrix

Assistant chat panel:

| state \ event | open from sidebar | switch project | process start/stop | retry / reconnect |
|---|---|---|---|---|
| connecting | spinner in the chat; composer disabled with a reason | the same session keeps connecting; no second process | side status updates; chat unaffected | — |
| connected, idle | transcript and composer; side status | transcript and session id unchanged (AC9) | side status updates; chat unaffected | — |
| turn running | live transcript | the turn keeps running; returning shows it | — | — |
| approval pending | chat card visible | card still pending on return | process stopped → the Telegram copy is gone, the card stays (AC6) | — |
| keryx too old (`--profile assistant` usage error) | "update keryx" message, no noShell fatal (AC16) | — | — | re-check after update |
| agent process exited | error inline with a restart action | — | — | restart starts one new session, no duplicate process (AC16) |

Settings → Assistant tab:

| state \ event | open tab | save | error from CLI |
|---|---|---|---|
| loading | skeleton | disabled | — |
| loaded | values shown; token shown only as "set"/"not set" | writes, then re-reads and shows the saved values | inline error naming the field; previous values kept (AC11) |
| process stopped | Start button | config saves without starting | start failure inline (AC11) |
| Telegram not configured | token and chat fields empty, status "Not configured" | token via stdin; status re-read | `token-invalid`, `proxy-blocked`, `tls-untrusted`, `network-down` named (R19, AC11) |
| rights invalid (floor set to answer) | — | refused, nothing written | the refusing class named (AC8, AC11) |
| opened from the welcome screen (no project) | same tab, no project rpc needed (AC10) | same | same |

## Verification tasks

Each is a flow task of kind `verify`: a live Desktop run (AC15), the version-gate check against an older keryx (AC16 runs in tests, the live check is part of AC15), and `check:static` plus the Desktop build (AC14).

## Risks

- Forwarding `send_to_project` across webviews in Rust is new plumbing; a project window that is not open must be opened first.
- Pinning the root against a dotfiles repo at `~` needs both the TS `resolveProjectRoot` path and the Rust `fs::project_root` to respect the pin.
- Two token files (the serve bot and the assistant bot) confuse operators; the Settings tab labels the assistant bot explicitly.
- Prompt injection from project content into the chat agent: mitigated because every send to a project and every mutating tool is approval-gated, and the decider never sees the chat. Not eliminated.

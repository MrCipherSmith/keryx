// Shared slash-command registry for BOTH shell modes (flow 062; mode-aware in
// flow 112 S4).
//
// One source of truth for the interactive commands, consumed by three surfaces:
// the OpenTUI composer's live `/` dropdown + submit handler (`tui/tui-shell.ts`),
// the readline chat REPL (`runShell`) and the readline agent REPL
// (`runAgentRepl`). Pure + deterministic — nothing here touches IO.
//
// A command is not simply "available" or "absent": `/model` and `/connect` exist
// in both modes but MEAN different things (chat's `/model` takes a `<name>`
// argument and never opens a picker; the TUI's opens one). A single flattened
// `{name, description}` would make the menu lie in one of the two modes, so the
// registry keeps the definition mode-aware and only ever flattens THROUGH a mode
// (see {@link describeCommand} / {@link commandsForMode}).

import { EXTERNAL_AGENTS, canonicalExternalAgentId, getExternalAgent } from "../harness/external/registry";
import { describeRoundLimitSplit } from "./round-limit";

/** The two shell modes. `agent` has tools; `chat` is a plain conversation. */
export type ShellMode = "chat" | "agent";

/** Every mode, in a stable order (menu/help rendering, exhaustiveness tests). */
export const SHELL_MODES: readonly ShellMode[] = ["chat", "agent"];

/**
 * A command as presented in ONE mode: exactly the `{name, description}` shape
 * OpenTUI's `SelectRenderable` options want. Obtainable only by resolving a
 * registry entry against a mode, so a menu cannot render another mode's text.
 */
export interface SlashCommandOption {
  name: string;
  description: string;
}

/** A registry entry: one command, plus what it means in each mode it exists in. */
export interface AgentSlashCommand {
  /** The slash token, e.g. `/help`. */
  name: string;
  /** Description for every listed mode that has no `modeDescriptions` override. */
  description: string;
  /** The modes this command is available in. Never empty. */
  modes: readonly ShellMode[];
  /**
   * Per-mode description overrides, for commands whose SEMANTICS differ between
   * the surfaces (flow 112 risk R4) — not for cosmetic rewording. Present only
   * on `/model`, `/connect` and `/exit`.
   */
  modeDescriptions?: Readonly<Partial<Record<ShellMode, string>>>;
}

const CHAT_ONLY: readonly ShellMode[] = ["chat"];
const AGENT_ONLY: readonly ShellMode[] = ["agent"];
const BOTH: readonly ShellMode[] = ["chat", "agent"];
export const HISTORY_COMMAND = "/history";

/**
 * The commands, in menu order. Filtering this list to `agent` reproduces the
 * pre-flow-112 agent menu's SET and ORDER exactly — but not verbatim: four
 * descriptions were sharpened when the registry became mode-aware (`/model`,
 * `/connect` and `/exit`, which now spell out the agent-mode behaviour their
 * `modeDescriptions` carry, plus `/compact`, which names its `[focus]` argument).
 */
export const AGENT_SLASH_COMMANDS: readonly AgentSlashCommand[] = [
  { name: "/help", description: "Show available commands", modes: BOTH },
  {
    name: "/model",
    description: "Switch the model",
    modes: BOTH,
    modeDescriptions: {
      // Two genuinely different commands behind one token (R4).
      agent: "Switch the model (interactive picker)",
      chat: "Switch the active model for later turns — /model <name>",
    },
  },
  {
    name: "/models",
    description: "Pick a model for the current provider (numbered menu)",
    // The TUI's `/model` picker subsumes this, so it stays a chat-mode entry.
    modes: CHAT_ONLY,
  },
  {
    name: "/connect",
    description: "Providers — switch, test or disconnect a connected one, or add a new one",
    modes: BOTH,
    modeDescriptions: {
      agent: "Providers dialog: Connected (switch, Test, Disconnect) and Add provider (key or login)",
      chat: "Providers picker: switch to a connected provider or add one (picker when available)",
    },
  },
  {
    name: "/search-provider",
    description: "Configure and test a web search provider",
    modes: AGENT_ONLY,
  },
  {
    name: "/search-connect",
    description: "Select a connected web search provider",
    modes: AGENT_ONLY,
  },
  {
    name: "/think",
    description: "Expand the last reasoning block — /think [auto|expand|hide|collapse]",
    // flow 268 T17 (AC16): bare `/think` and `/think collapse` keep their
    // pre-existing meaning (expand/collapse the LAST retained block); the
    // three new args set the PERSISTED display mode for every future round
    // (`ShellConfig.thinkDisplay`) — see `tui-shell.ts`'s `/think` handler.
    modes: AGENT_ONLY,
  },
  { name: "/expand", description: "Expand the last tool output block", modes: AGENT_ONLY },
  {
    name: "/copy",
    description: "Copy the newest transcript block to the clipboard",
    modes: AGENT_ONLY,
  },
  { name: "/new", description: "Start a new session (old kept on disk)", modes: BOTH },
  {
    name: "/goal",
    description: "Deterministically start a goal — /goal <text> [--workspace <id>] [--auto [N]]",
    // SLATE-15 (flow 161): deterministic slate-open entry, a TUI/readline
    // agent-mode concept (mirrors /expand, /think, /copy) — chat mode has no
    // slate/tools at all, so /goal has no chat-mode meaning.
    modes: AGENT_ONLY,
  },
  { name: "/resume", description: "Resume a prior session in this project", modes: AGENT_ONLY },
  { name: "/sessions", description: "Open the session list and switch to one", modes: AGENT_ONLY },
  {
    name: "/status",
    description: "Show session identity, context window, limits, workspaces, and flows",
    modes: BOTH,
  },
  { name: "/flows", description: "Browse project flows and inspect one", modes: BOTH },
  {
    // Flow 492 T11: the quick start. Needs the TUI (a modal) and a Hub connection.
    name: "/task",
    description: "Start work from a short form: pick a mode, describe it, answer a few questions; or in one line: /task <mode> <description> [|| criterion; criterion]",
    modes: AGENT_ONLY,
  },
  {
    // Flow 353 (P0 W5, AC2): the same aggregate report `keryx doctor` prints
    // (version, Bun floor, ripgrep, sandbox, providers, MCP, integrations,
    // standard, worktrees, graph/wiki freshness), inside the session.
    name: "/doctor",
    description: "One-page health check: version, sandbox, providers, MCP, integrations, freshness",
    modes: BOTH,
  },
  {
    name: "/setup",
    description: "Metaproject preparation guide — /setup [init|refresh|repair] (copy the agent prompt, or let keryx run the steps as background jobs after you confirm)",
    modes: BOTH,
  },
  {
    name: "/ac",
    description: "Check the active flow's acceptance criteria (advisory, cached) — press `c` in /flows to re-check, or /ac recheck <flow id>",
    modes: AGENT_ONLY,
  },
  {
    name: "/workspace",
    description: "Show this session's SAC workspace and its slates",
    // TUI-only: the sidebar entry, mouse click, and 3-tab modal all need the
    // OpenTUI surface. Typed in the readline agent REPL it falls through to
    // that surface's normal "not available here" fallback.
    modes: AGENT_ONLY,
  },
  {
    name: "/review",
    description: "Show project-wide items needing review (proposals, blocked sessions); /review accept|accept-ack|decline <workspace id> <proposal id> decides one; /review doctor [<pr url>|<number>] [--repair] diagnoses review state",
    // TUI-only, same reasoning as /workspace: the sidebar badge, mouse
    // click, and list+detail modal (with its [a]/[y] accept) all need the
    // OpenTUI surface.
    modes: AGENT_ONLY,
  },
  {
    // The managed pull request reviews and what the review bot's findings came to. The modal and
    // the sidebar row need the OpenTUI surface; the readline agent REPL prints the same numbers as text.
    name: "/reviews",
    description: "Managed pull request reviews: findings by outcome, precision, resolved before merge",
    modes: AGENT_ONLY,
  },
  {
    // Flow 376: the Telegram topic for this session. Turning it on is TUI-only (the modal, the
    // sidebar row); the readline agent REPL prints the status as text.
    name: "/remote-control",
    description: "Drive this session from a Telegram topic: /remote-control [name|off|status]. Off by default. Shows the review cards (review_confirm_plan, review_decide_premise, review_waive_readiness, review_waive_coverage, review_complete) waiting for a press",
    modes: AGENT_ONLY,
  },
  {
    name: HISTORY_COMMAND,
    description: "View the session conversation · Ctrl+Shift+H in the full-screen shell",
    modes: BOTH,
  },
  {
    // Flow 377: the machine's Telegram connection. Connect needs the hidden token entry of the
    // full-screen shell; the readline agent REPL prints the state and says where to connect.
    name: "/channels",
    description: "Connect, test or disconnect Telegram for this machine: /channels [status]",
    modes: AGENT_ONLY,
  },
  {
    // Flow 403: the GitHub work intake. The full-screen shell opens a modal; the readline REPL prints
    // the same status as text.
    name: "/intake",
    description: "GitHub work intake: cards waiting for a decision, pause, poll by hand: /intake [status|list|pause|resume|poll]",
    modes: AGENT_ONLY,
  },
  {
    // Flow 395: how replies are written for Telegram (tables, lists, the fallback chain). Also a
    // row of /settings and a line of /channels; works in the readline REPL as text.
    name: "/rendering",
    description: "How Telegram replies are written: /rendering [auto|rich|html|plain]",
    modes: AGENT_ONLY,
  },
  {
    // Flow 396: the saved defaults for a turn that came from Telegram (mode, run limit, approval wait).
    // It never changes the shell's own mode; the full-screen shell also updates its running copy.
    name: "/remote-policy",
    description: "Telegram defaults: /remote-policy [mode ask|trust] [limit none|<minutes>] [wait <minutes>]. Never changes the shell's /mode",
    modes: AGENT_ONLY,
  },
  {
    // Flow 393: the operator's view of the working memory. Both are plain text, so they run in the
    // readline REPL and the full-screen shell alike.
    name: "/trail",
    description: "The tool calls this session recorded: /trail [count] [tool=NAME] [file=TEXT] [from=STEP] [to=STEP]",
    modes: AGENT_ONLY,
  },
  {
    name: "/notes",
    description: "The notes the model keeps for itself: /notes [key]",
    modes: AGENT_ONLY,
  },
  {
    // Flow 487: dump the tool-call diagnostics (in-flight calls, stage ages, dock queue) to a file.
    name: "/diag",
    description: "Dump the tool-call diagnostics (in-flight calls, stage ages, dock queue) to a file: /diag",
    modes: AGENT_ONLY,
  },
  {
    // Flow 540: the operator assistant's status and the requests waiting for the operator, as text.
    name: "/assistant",
    description: "The operator assistant: whether it runs, the sessions it sees, the requests waiting for you: /assistant [pending]",
    modes: AGENT_ONLY,
  },
  {
    // Flow 362: TUI-only, same reasoning as /governance — the list modal needs
    // the OpenTUI surface. Reads the index; never rebuilds it.
    name: "/product",
    description: "Intents closed in code that nobody looked back at, with their outcome criteria",
    modes: AGENT_ONLY,
  },
  {
    // Flow 300: TUI-only, same reasoning as /review — the sidebar section, the
    // background run and the report modal all need the OpenTUI surface.
    name: "/governance",
    description: "Flows with summary and effect — check and complete them; the governance report: /governance run | check <flow id> | close <flow id>",
    modes: AGENT_ONLY,
  },
  {
    // Flow 300: TUI-only — the sidebar section and the list+detail modal with
    // run-now (`keryx trigger run <name>` in a child process).
    name: "/triggers",
    description: "Declared triggers: last outcome, spend, reservations — run one now: /triggers run <name>",
    modes: AGENT_ONLY,
  },
  {
    // Flow 305: the routing table (category -> model). TUI-only, same
    // reasoning as /governance/ /triggers — the list+detail modal and its
    // flat searchable model picker need the OpenTUI surface.
    name: "/routing",
    description: "Route task categories to models — a flat, searchable list across every connected provider; /routing set <category> <provider/model | baseline> | /routing trust",
    modes: AGENT_ONLY,
  },
  {
    // Flow 295 (AC6): create a scheduled background task. TUI-only: the
    // confirmation card and its yes/no dialog need the OpenTUI surface.
    name: "/schedule",
    description: "Schedule a background agent task — shows a confirmation card first (keryx schedule add)",
    modes: AGENT_ONLY,
  },
  {
    // Flow 295 (AC12): the Schedules list and detail modals — keyboard access to
    // everything the sidebar section offers (pause/resume, run now, delete, report).
    name: "/schedules",
    description: "Scheduled tasks: next run, last outcome, report — /schedules pause|resume|run|delete <name>",
    modes: AGENT_ONLY,
  },
  {
    // Flow 424 (AC10): the unattended pull request review. Starts `keryx review run --autonomous` as
    // a separate process; the sidebar shows its phase, rounds, tokens and last automatic answer.
    name: "/autoreview",
    description: "Autonomous PR review: /autoreview start <URL> [--budget-minutes N] [--budget-tokens N], list, stop, arbiter",
    modes: AGENT_ONLY,
  },
  {
    // Flow 369 (R4d): calls a remote `keryx serve` turn is waiting on. Allow or deny
    // is one call, once; the local answer path of the serve approval broker.
    name: "/approvals",
    description: "Pending remote approvals: summary, scope, consequence, expiry — allow or deny one call, once",
    modes: AGENT_ONLY,
  },
  {
    // Flow 396: the saved shell rules an Always answer leaves behind (also from Telegram). Listed and
    // removed here; never from a chat.
    name: "/permissions",
    description: "The saved shell rules (what Always remembered): honoured or not, session grants; remove one",
    modes: AGENT_ONLY,
  },
  {
    // Flow 392: the recommendation journal's report, the same lines `keryx decisions report` prints.
    name: "/decisions",
    description: "Recommendation journal: how often you follow the agent's recommendation, by mode and stage, and the deviations; /decisions arms: how often it was followed in each arm; /decisions reason <why> and /decisions change <option> follow up on the last answer; also lists the Telegram review cards waiting or answered (review_confirm_plan, review_decide_premise, review_waive_readiness, review_waive_coverage, review_complete)",
    modes: AGENT_ONLY,
  },
  {
    // The installer view under the name that says what it does: it wires this
    // project into an editor, the TUI half of `keryx integrate`. R700-09:
    // renamed from `/integrations` — that name sat one letter from the CLI
    // `integrations` verb (installs hooks/instructions for agent runtimes),
    // a different command this view does not touch.
    name: "/integrate",
    description: "Wire this project into an editor over MCP (keryx integrate; see also keryx integrations)",
    modes: AGENT_ONLY,
  },
  {
    // Flow 306 (AC12): the list+detail modal over `keryx review ci-triage`'s
    // advisory flaky/infra/real-regression pipeline. TUI-only, same reasoning
    // as `/review`: it renders into the transcript of an OpenTUI session.
    name: "/ci",
    description: "Failed CI runs/jobs of the current branch's PR, each with an advisory triage: /ci triage <run id> [job name]",
    modes: AGENT_ONLY,
  },
  {
    // Flow 308 (AC12): reference-document conformance mode — pick a doc and a
    // target, then walk its clauses. TUI-only, same reasoning as `/ci`.
    name: "/conform",
    description: "Check a PR, a review report, or a diff against a reference document's clauses, with Jev: /conform run <target id> <reference document>",
    modes: AGENT_ONLY,
  },
  {
    // Flow 332 (AC6): the risk-map one-shot over `keryx review jev-risk`'s
    // working-diff run. TUI-only, same reasoning as `/conform`.
    name: "/risk",
    description: "Risk map of the working diff's hunks — deterministic facts plus Jev per risk dimension, ranked",
    modes: AGENT_ONLY,
  },
  {
    // Flow 332 (AC6): the functional-review one-shot over `keryx review
    // jev-scenarios`'s working-diff run. TUI-only, same reasoning as `/conform`.
    name: "/scenarios",
    description: "Which user scenarios the working diff likely changes — deterministic scenario/code links plus Jev",
    modes: AGENT_ONLY,
  },
  {
    // Flow 330 (AC7): a one-shot check of the working diff's hunks against
    // every applicable project rule clause, with Jev, printed grouped by
    // rule. TUI-only, same reasoning as `/ci`/`/conform`.
    name: "/jevrules",
    description: "Check the working diff's hunks against every applicable project rule clause, with Jev, grouped by rule",
    modes: AGENT_ONLY,
  },
  {
    // Flow 333 (AC6): stale-doc detection — links doc sections to changed
    // code deterministically, then asks Jev whether each linked section is
    // now inaccurate. TUI-only, same reasoning as `/conform`.
    name: "/staledocs",
    description: "List doc sections that likely went stale because of the working diff, with Jev",
    modes: AGENT_ONLY,
  },
  {
    // Flow 390 (AC8): shows where a flow came from and sets it with a reason.
    // TUI-only, a one-shot text surface like `/staledocs`; never a gate.
    name: "/flow",
    description: "Show a flow's origin, or set it — /flow origin [<id>] | /flow origin <id> <kind> --reason \"...\"",
    modes: AGENT_ONLY,
  },
  {
    // Flow 333 (AC6): open PR review comment triage — reads the existing
    // comment ledger and asks Jev a resolved-by-fix/still-open/not-
    // actionable/needs-escalation choice per open comment. TUI-only.
    name: "/opencomments",
    description: "List open PR review comments with a Jev resolved/still-open/escalation label — /opencomments <owner/repo> <pr>",
    modes: AGENT_ONLY,
  },
  {
    // Flow 335: a one-shot check of the working diff's PR-description
    // claims (none, for a working diff — no PR body to read) plus a linked
    // flow's frozen acceptance criteria, with Jev. TUI-only, same reasoning
    // as `/risk`/`/scenarios`.
    name: "/contract",
    description: "Check PR-description claims and a linked flow's frozen acceptance criteria against the diff, with Jev",
    modes: AGENT_ONLY,
  },
  {
    // Flow 340: an advisory, annotate-only pass over the latest review
    // package's consolidated findings — severity calibration, duplicate-
    // merge candidates, verifier queue order — with Jev. TUI-only, same
    // reasoning as `/contract`.
    name: "/triage",
    description: "Advisory annotations (severity calibration, duplicate candidates, verifier order) over the latest review package, with Jev",
    modes: AGENT_ONLY,
  },
  {
    // Flow 329 (AC4/AC5): the opt-in turn guard — after a turn ends, checks
    // whether the request was done and catches a final message that
    // contradicts what the tools really did. TUI-only, same reasoning as
    // `/ci`/`/conform`: the notice + list/detail modal need the OpenTUI
    // surface. Bare `/guard` opens the modal; `/guard on|off` toggles and
    // persists the per-user setting (default off).
    name: "/guard",
    description: "Opt-in turn guard: checks whether the request was done, catches contradictions — /guard [on|off]",
    modes: AGENT_ONLY,
  },
  {
    // Flow 338 (AC7): the routing classifier — sorts each request into a
    // category (Jev when connected, else the main model) and routes it to
    // that category's model (`keryx routing set`). Opt-in, default off.
    // TUI-only: the per-turn tag and `sb-route` sidebar row are OpenTUI
    // surfaces, same reasoning as `/guard`.
    name: "/route",
    description: "Opt-in routing classifier: sorts the request into a category and routes it to that model — /route [on|off]",
    modes: AGENT_ONLY,
  },
  {
    // Flow 343 (Jev EDIT GUARD): a `PostToolUse` hook check, not a
    // per-turn one — this modal shows the opt-in state, threshold, and
    // recent flags of the Claude Code hook installed by `keryx review
    // jev-edit-guard install`, and toggles it. TUI-only, same reasoning as
    // `/guard`/`/route`.
    name: "/editguard",
    description: "Jev EDIT GUARD status/threshold/recent flags, with a toggle — install via keryx review jev-edit-guard install",
    modes: AGENT_ONLY,
  },
  {
    // Flow 461: project rules and implementation context — the last resolve, the cap,
    // and whether a missing `project_context_applied` only warns or blocks. TUI-only.
    name: "/projectctx",
    description: "Project rules for implementation: last resolve, context cap, warn/block enforcement, conditional references — /projectctx [warn|block|refs]",
    modes: AGENT_ONLY,
  },
  {
    // Linked projects: the other folders (sibling repositories) this project
    // organises. Stored in `.metaproject/linked-projects.json`, named in the
    // system prompt, and the roots `spawn_subagent { project }` can start in.
    name: "/ref",
    description: "Linked projects this project organises — /ref [list|add <folder> [--name n] [--note text]|remove <name>]",
    modes: AGENT_ONLY,
  },
  {
    name: "/ref-list",
    description: "List the linked projects, with a summary of each (same as /ref list)",
    modes: AGENT_ONLY,
  },
  {
    name: "/add-ref",
    description: "Link a folder to this project — /add-ref <folder> [--name n] [--note text]",
    modes: AGENT_ONLY,
  },
  {
    name: "/ref-remove",
    description: "Unlink a linked project; the folder is not touched — /ref-remove <name|folder>",
    modes: AGENT_ONLY,
  },
  {
    // Flow 346: the EXTERNAL switch — blocks/allows sending private work
    // (code, diffs, CI logs, prompts) to Jev/TypeSafe and other listed
    // providers/models. Bare `/external` prints state/source/effective-list
    // (what `keryx external status`/`list` show); `/external on|off` toggles
    // + persists per-user (project override stays CLI/tasks.config.json-only
    // — same reasoning `/route`'s bare-print/toggle split already uses).
    name: "/external",
    description: "Block/allow sending private work to Jev/TypeSafe and other listed providers/models — /external [on|off]",
    modes: AGENT_ONLY,
  },
  {
    // Flow 373: the one-step opt-in for the external agent RUNTIME (bare = status,
    // `on`/`off` = the same enable/disable as `keryx agents external enable|disable`).
    // Not `/external` — that is the privacy switch for sending work to listed
    // providers; this one decides whether a vendor coding CLI may be spawned at all.
    name: "/external-agents",
    description: "Turn the external agent runtime (claude/codex/agy CLIs) on or off — /external-agents [on|off]; not /external (the privacy switch)",
    modes: AGENT_ONLY,
  },
  {
    // Flow 370 (AC6): claude and codex write runs whose patch waits for a human decision. Apply needs
    // the patch hash typed back; the readline fallback only lists and points at the CLI.
    name: "/external-diff",
    description: "External agent write runs awaiting review: patch, flagged paths — apply (typed hash prefix) or discard",
    modes: AGENT_ONLY,
  },
  {
    // Flow 344: every `review.jev.*` key next to its measured verdict
    // (CI triage proven; risk/contract measured weaker than a strong model;
    // rules not useful on top of one; scenarios/docs/comments experimental;
    // select/edit_guard unmeasured but recommended and fail-open/recall-
    // first). A modal, not a bare on/off command like `/guard`/`/route`
    // above, because there are nine keys here, not one — see
    // `jev-profile-inspector.ts`'s header.
    name: "/jevprofile",
    description: "Show every Jev review setting next to its measured verdict; /jevprofile set <key> on|off toggles one, /jevprofile apply applies the recommended profile",
    modes: AGENT_ONLY,
  },
  {
    // P2 flipped this, as the entry it replaces said it would: `/mcp` was
    // "Deprecated alias of /integrations", kept pointing at the installer
    // only because the consumer view did not exist and a slash command
    // aimed at nothing is worse than one aimed at the old thing.
    //
    // It is the consumer view now — the servers keryx CONNECTS TO, which
    // is what D-04 says the word means. `/integrate` above is the
    // installer and keeps its own name.
    //
    // `/mcps` is deliberately absent and cannot be added: it would differ
    // from `/mcp` by one trailing character while meaning the opposite,
    // and a slash command carries no flags to say which you invoked.
    // Guarded by agent-commands.confusable.test.ts.
    name: "/mcp",
    description: "MCP servers keryx is connected to — status, connect/disconnect; /mcp trust list, /mcp trust revoke <server__tool> or all",
    // TUI-only, same reasoning as /review: it renders into the transcript
    // of an OpenTUI session.
    modes: AGENT_ONLY,
  },
  {
    name: "/compact",
    description: "Compact model context — /compact [focus] (archive kept)",
    modes: BOTH,
  },
  {
    // Per-turn file snapshots (a shadow git repository beside the session) and
    // conversation rollback. Agent-only: chat mode has no tools, so nothing
    // changes files there.
    name: "/rewind",
    description: "Roll back files and/or conversation to the start of an earlier turn — /rewind [N [files|history|both]]",
    modes: AGENT_ONLY,
  },
  { name: "/theme", description: "Open the theme picker — /theme [name] applies immediately", modes: BOTH },
  {
    name: "/settings",
    description: "Every setting in one place, each with its On/Off or value buttons",
    // Agent-only: the settings it gathers (permission mode, guards, routing,
    // reasoning, external) all act on the agent loop, which chat mode lacks.
    modes: AGENT_ONLY,
  },
  {
    name: "/game",
    description: "Games against the model — /game [seconds] raises the model-turn deadline; add games via src/tui/games/",
    // Agent-only, same reasoning as /workspace and /review: the game needs the
    // OpenTUI modal host; chat mode has no modal surface.
    modes: AGENT_ONLY,
  },
  {
    name: "/mode",
    description: `Show or switch the permission mode — /mode [ask|trust|auto]. Round limit: ${describeRoundLimitSplit()}`,
    // Chat mode has no tools, so there is nothing for a permission mode to gate.
    modes: AGENT_ONLY,
  },
  {
    name: "/reasoning",
    description:
      "Show or set reasoning effort — /reasoning [off|minimal|low|medium|high|xhigh|max]",
    // Flow 268 T16 (AC11): reasoning effort feeds `request.options.reasoning`
    // on the main agent turn (`commands/agent.ts`) — chat mode never builds
    // that request shape (its own `runShell` core is untouched), so this
    // command has nothing to configure there, same reasoning as `/mode`.
    modes: AGENT_ONLY,
  },
  {
    name: "/plan",
    description: "Toggle read-only mode — /plan [on|off]",
    // Chat mode has no tools, so there is nothing for read-only mode to gate.
    modes: AGENT_ONLY,
  },
  { name: "/clear", description: "New session (alias of /new)", modes: BOTH },
  { name: "/interrupt", description: "Interrupt the running main agent turn", modes: AGENT_ONLY },
  {
    name: "/queue",
    description: "Manage the main queue — /queue <remove|edit|force> [N] (N = qN position, default 1)",
    modes: AGENT_ONLY,
  },
  {
    name: "/delegate",
    description: "Hand a task to an external agent CLI — /delegate <agent> <task>",
    // Agent-mode only, same reasoning as /workspace and /review: chat mode has
    // no tools, no subagent sidebar and no inspector, so a run started there
    // would produce output with nowhere to appear. The capability is also off by
    // default (flow 176) — a session without it gets a named refusal at run time,
    // never a missing command.
    modes: AGENT_ONLY,
  },
  {
    name: "/tasks",
    description: "Shell tasks — /tasks, /tasks output <task_id> [cursor], /tasks kill <task_id>",
    modes: AGENT_ONLY,
  },
  {
    name: "/demote",
    description: "Move a running foreground task to the background — /demote <task_id>",
    // Agent-only because chat mode has no tools and therefore no tasks — but
    // agent mode is BOTH shells, which is the point: a --no-tui session can
    // demote too, and flow 266 AC8 asks for exactly that.
    modes: AGENT_ONLY,
  },
  {
    // Flow 273 (agent bus P2; specification §7.2, §7.3): messaging and
    // viewing peers on the project's agent bus. BOTH modes because it is a
    // presence/messaging command, not a tool — chat mode has no tools but
    // still joins the bus (specification §5.1 lists "TUI chat"/"readline
    // chat" as interactive surfaces alongside the two agent-mode ones).
    name: "/bus",
    description: "Message or view peers on the project agent bus — /bus, /bus @<name> <text>, /bus send|ask|reply|name",
    modes: BOTH,
  },
  {
    name: "/exit",
    description: "Leave the shell (/quit works too)",
    modes: BOTH,
    modeDescriptions: { agent: "Leave agent mode (/quit works too)" },
  },
];

/** Usage line for `/delegate`, shown on every parse refusal so the fix is one read away. */
export const DELEGATE_USAGE =
  "/delegate <agent> <task>  (e.g. `/delegate claude <task>`; agents: claude, codex, agy, see `keryx agents external list`; not enabled yet? `/external-agents on`)";

/** A parsed `/delegate` invocation, or the named reason it could not be parsed. */
export type ParsedDelegateCommand =
  | { readonly ok: true; readonly agentId: string; readonly task: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Parse the argument tail of `/delegate <agent> <task>` — the `/delegate` token
 * itself is already consumed by the caller, exactly as `parseQueueCommand`
 * expects.
 *
 * Every refusal NAMES its cause and points at `keryx agents external list`,
 * because the three ways this goes wrong are indistinguishable from the
 * composer: a typo'd agent, an agent keryx does not ship a codec for, and an
 * agent that is installed but not enabled. Only the first two are visible here;
 * the third is a runtime refusal from the capability gate, and it carries its own
 * sentence. A bare "unknown command" for any of them would send the operator
 * looking in the wrong place.
 *
 * Pure — it validates against the registry TABLE and starts nothing.
 */
export function parseDelegateCommand(args: string): ParsedDelegateCommand {
  const trimmed = args.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: `usage: ${DELEGATE_USAGE}` };
  }
  const match = /^(\S+)\s+([\s\S]+)$/.exec(trimmed);
  if (match === null) {
    // One token only: an agent with no task, or a task with no agent. Both are
    // the same fix, and guessing which one the operator meant would silently
    // dispatch a one-word task to a CLI that costs real money to run.
    return { ok: false, reason: `\`/delegate\` needs both an agent and a task — usage: ${DELEGATE_USAGE}` };
  }
  // Short names (`claude`, `codex`, `agy`) resolve here, ONCE, so everything
  // downstream — the per-agent config, consent and vendor gates — sees the
  // canonical id and an alias can never step round a per-agent setting.
  const typedAgent = match[1] ?? "";
  const agentId = canonicalExternalAgentId(typedAgent);
  const task = (match[2] ?? "").trim();
  if (task.length === 0) {
    return { ok: false, reason: `\`/delegate\` needs a task — usage: ${DELEGATE_USAGE}` };
  }
  if (getExternalAgent(agentId) === undefined) {
    return {
      ok: false,
      reason:
        `unknown external agent "${typedAgent}"; keryx drives ${EXTERNAL_AGENTS.map((e) => e.id).join(", ")}. ` +
        "Run `keryx agents external list` to see which of them are installed and enabled here.",
    };
  }
  return { ok: true, agentId, task };
}

/** Usage line for `/demote`, shown on every parse refusal so the fix is one read away. */
export const DEMOTE_USAGE = "/demote <task_id>  (the task_id shell_exec returned)";

/** A parsed `/demote` invocation, or the named reason it could not be parsed. */
export type ParsedDemoteCommand =
  | { readonly ok: true; readonly taskId: string }
  | { readonly ok: false; readonly reason: string };

/**
 * Parse the argument tail of `/demote <task_id>` — the `/demote` token itself is
 * already consumed by the caller, exactly as {@link parseDelegateCommand}
 * expects.
 *
 * Pure: it validates the SHAPE of the request and touches no registry. Whether
 * the id exists, and whether that task is still in the foreground, are questions
 * only the session's own registry can answer, and they are answered where the
 * effect happens rather than guessed at here.
 *
 * A second token is refused rather than ignored. Demote takes one task, so extra
 * words mean the operator typed something they expect to have taken effect —
 * silently dropping them would demote the first task and say nothing about the
 * rest.
 */
export function parseDemoteCommand(args: string): ParsedDemoteCommand {
  const trimmed = args.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: `usage: ${DEMOTE_USAGE}` };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length > 1) {
    return { ok: false, reason: `\`/demote\` takes ONE task_id — usage: ${DEMOTE_USAGE}` };
  }
  return { ok: true, taskId: parts[0] ?? "" };
}

/** True when `command` is offered in `mode`. Pure. */
export function isCommandInMode(command: AgentSlashCommand, mode: ShellMode): boolean {
  return command.modes.includes(mode);
}

/**
 * The description `command` carries IN `mode`: the per-mode override when the
 * semantics differ there, else the shared default. Pure.
 */
export function describeCommand(command: AgentSlashCommand, mode: ShellMode): string {
  return command.modeDescriptions?.[mode] ?? command.description;
}

/**
 * The commands available in `mode`, in menu order, already flattened to the
 * `{name, description}` option shape with that mode's wording. Pure.
 */
export function commandsForMode(mode: ShellMode): SlashCommandOption[] {
  return AGENT_SLASH_COMMANDS.filter((c) => isCommandInMode(c, mode)).map((c) => ({
    name: c.name,
    description: describeCommand(c, mode),
  }));
}

/**
 * Filter `mode`'s commands by a composer `query`. Returns `[]` when `query` is
 * not a slash query; `/` alone returns ALL of the mode's commands; otherwise a
 * case-insensitive prefix match on the name (without the leading `/`). Not
 * trimmed: a query ending in a real trailing space (the user has finished
 * typing the command token and moved on to arguments) never matches — a
 * trimmed query would still equal the bare command name and keep the dropdown
 * open. Pure.
 */
export function filterCommands(query: string, mode: ShellMode): SlashCommandOption[] {
  const q = query.toLowerCase();
  if (!q.startsWith("/")) {
    return [];
  }
  const needle = q.slice(1);
  return commandsForMode(mode).filter((c) => c.name.slice(1).toLowerCase().startsWith(needle));
}

/** The first whitespace-delimited token of `line`, with `/quit` mapped to `/exit`. */
function commandToken(line: string): string {
  const token = line.trim().split(/\s+/)[0] ?? "";
  if (token === "/interrapt") {
    return "/interrupt";
  }
  return token === "/quit" ? "/exit" : token;
}

export function isHistoryCommand(line: string): boolean {
  return commandToken(line) === HISTORY_COMMAND;
}

/** Look a token up across ALL modes, ignoring availability. Pure. */
function findAnyMode(line: string): AgentSlashCommand | undefined {
  const token = commandToken(line);
  return AGENT_SLASH_COMMANDS.find((c) => c.name === token);
}

/**
 * Resolve a submitted line's FIRST token to a command available in `mode`.
 * `/quit` aliases `/exit`; a token that is unknown — or known but belonging to
 * another mode — returns `undefined`. Use {@link describeUnavailableCommand} to
 * tell those two cases apart. Pure.
 */
export function findAgentCommand(line: string, mode: ShellMode): AgentSlashCommand | undefined {
  const command = findAnyMode(line);
  // /clear is a first-class command (alias behavior handled by the shell).
  return command !== undefined && isCommandInMode(command, mode) ? command : undefined;
}

/**
 * An explanatory message when `line`'s token is a REAL command that this mode
 * does not offer (e.g. `/expand` typed in chat), else `undefined` — so a wrong-
 * mode command fails with a reason instead of a bare "unknown command". Pure.
 */
export function describeUnavailableCommand(line: string, mode: ShellMode): string | undefined {
  const command = findAnyMode(line);
  if (command === undefined || isCommandInMode(command, mode)) {
    return undefined;
  }
  const where = command.modes.map((m) => `${m} mode`).join(" or ");
  return (
    `${command.name} is only available in ${where} — this is ${mode} mode. ` +
    `Type /help for the commands available here.\n`
  );
}

/**
 * A command that was folded into another, and what to run instead. `/provider`
 * (flow 471) is now the "Add provider" tab of `/connect`.
 */
const REMOVED_COMMAND_HINTS: Readonly<Record<string, string>> = {
  "/provider": "/provider was merged into /connect — run /connect (Connected and Add provider tabs).",
};

/** The hint for a removed command's line, or `undefined` for any other token. Pure. */
export function removedCommandHint(line: string): string | undefined {
  return REMOVED_COMMAND_HINTS[commandToken(line)];
}

/**
 * Render `mode`'s commands as an aligned `Commands:` block. `only` restricts the
 * list to the given names (a surface that implements a subset of the mode —
 * the readline agent REPL — must not advertise what it cannot run), keeping the
 * registry's wording either way. Multi-line descriptions render with hanging
 * indentation aligning with the description column (AC9); given `maxColumns`,
 * each description line also word-wraps into that column. Pure.
 */
export function renderCommandHelp(
  mode: ShellMode,
  only?: readonly string[],
  maxColumns?: number,
): string {
  const allow = only === undefined ? undefined : new Set(only);
  const options = commandsForMode(mode).filter((c) => allow === undefined || allow.has(c.name));
  const width = options.reduce((w, c) => Math.max(w, c.name.length), 0);
  const descColumn = width + 4;
  // Too narrow a budget would stack one word per line; print the lines as-is then.
  const wrapBudget =
    maxColumns !== undefined && maxColumns - descColumn >= MIN_HELP_WRAP_COLUMNS ? maxColumns - descColumn : undefined;
  const rows = options.flatMap((c) => {
    const lines = c.description.split("\n").flatMap((line) => (wrapBudget === undefined ? [line] : wrapWords(line, wrapBudget)));
    return lines.map((line, i) =>
      (i === 0 ? `  ${c.name.padEnd(width)}  ${line}` : `${" ".repeat(descColumn)}${line}`).trimEnd(),
    );
  });
  return ["Commands:", ...rows].join("\n") + "\n";
}

/** Narrowest description column `renderCommandHelp` still word-wraps into. */
const MIN_HELP_WRAP_COLUMNS = 10;

/** Greedy word wrap; a word longer than `budget` keeps its own line. An empty line stays one empty line. */
function wrapWords(line: string, budget: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const word of line.split(/\s+/).filter(Boolean)) {
    if (cur.length > 0 && cur.length + 1 + word.length > budget) {
      out.push(cur);
      cur = word;
    } else {
      cur = cur.length > 0 ? `${cur} ${word}` : word;
    }
  }
  out.push(cur);
  return out;
}

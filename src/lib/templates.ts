import { renderAgentConductMarkdown } from "./agent-conduct";
import { renderProjectMetaprojectReferenceBlock } from "./agent-entrypoint-blocks";
import { ORCHESTRATORS_INLINE_NOTE } from "./orchestrators-inline";
import { renderMetaprojectGitignoreBlock as renderGeneratedGitignoreBlock } from "./metaproject-gitignore";
import { CONTRACTS } from "../gdskills/contracts";
import { MAX_BYTES as QUEUE_MAX_BYTES, QUEUE_FILE, ROTATED_FILE as QUEUE_ROTATED_FILE } from "../wiki/freshness/queue";

export type RoutingModuleFlags = {
  enableGdgraph: boolean;
  enableGdctx: boolean;
  enableGdwiki: boolean;
  enableGdskills: boolean;
  enableHealth: boolean;
  enableTesting: boolean;
  enableMemory: boolean;
  enableTasks: boolean;
  enableSecurity?: boolean;
  enableMcp?: boolean;
};

export type RoutingEntrypointOptions = RoutingModuleFlags & {
  ruleSources: string[];
  hasDistilledEntrypoints?: boolean;
};

export type RoutingEntrypointPair = {
  index: string;
  routing: string;
};

export function renderIndexMarkdown({
  enableGdgraph,
  enableGdctx,
  enableGdwiki,
  enableGdskills,
  enableHealth,
  enableTesting,
  enableMemory,
  enableTasks,
  enableSecurity = false,
  enableMcp = false,
  ruleSources,
  hasDistilledEntrypoints = false,
}: RoutingEntrypointOptions): string {
  const moduleRows = [
    enableGdgraph
      ? "| gdgraph | Code graph, dependencies, symbols, affected context | modules/gdgraph.md |"
      : "",
    enableGdctx
      ? "| gdctx | Token-aware command output and context compression | modules/gdctx.md |"
      : "",
    enableGdwiki
      ? "| gdwiki | Project knowledge base: architecture, domain, rules, decisions | modules/gdwiki.md |"
      : "",
    enableGdskills
      ? "| gdskills | Native bundled working skills, orchestration, review, and project-skill lifecycle | modules/gdskills.md |"
      : "",
    enableHealth
      ? "| health | Code quality aggregation, scoring, and quality gate | modules/health.md |"
      : "",
    enableTesting
      ? "| testing | Test context, related tests, execution reports, and test intelligence | modules/testing.md |"
      : "",
    enableMemory
      ? "| memory | Markdown-canonical memory: pure recall, explicit reports, lifecycle, and accepted/current bounded influence | modules/memory.md |"
      : "",
    enableTasks
      ? "| tasks | Agent-first flow lifecycle: frozen acceptance criteria, status gates, PR completion | modules/tasks.md |"
      : "",
    enableSecurity
      ? "| security | Policy-based scanning, redaction, guardrails, and audit reports for agent inputs/outputs and artifacts | modules/security.md |"
      : "",
    enableMcp
      ? "| mcp | Model Context Protocol server (`keryx serve-mcp`) and client config for agent runtimes | modules/mcp.md |"
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const dataRefItems = [
    ...(enableGdgraph
      ? [
          "- `data/gdgraph/artifacts/summary.md`",
          "- `data/gdgraph/artifacts/module-map.json`",
        ]
      : []),
    ...(enableGdctx ? ["- `data/gdctx/artifacts/latest.md`"] : []),
    ...(enableGdwiki ? ["- `wiki/index.md`"] : []),
    ...(enableGdskills
      ? [
          "- `skills/catalog.md`",
          "- `skills/gdskills/`",
          "- `project-skills/`",
          // Derived, not restated: a hand-written list drifted from the registry
          // and left contracts invisible in the file every agent is hard-gated to
          // read first — including the one that gates a dispatch before it merges
          // third-party content. `installContracts` was derived from `CONTRACTS`
          // for exactly this reason; this is the same fix one file over. No count
          // is quoted here on purpose: the drift was found twice, at different
          // sizes, and a number in a comment is one more thing to go stale.
          `- \`core/gdskills/contracts/\` (skill/worker communication schemas: ${CONTRACTS.map(
            (contract) => contract.name,
          ).join(", ")})`,
          "- `rules/core/` (shared engineering rules library)",
          "- `data/gdskills/artifacts/latest.md`",
        ]
      : []),
    ...(enableHealth ? ["- `data/health/artifacts/latest.md`"] : []),
    ...(enableTesting
      ? [
          "- `data/testing/context.md`",
          "- `data/testing/recommendations.md`",
          "- `data/testing/artifacts/latest.md`",
        ]
      : []),
    ...(enableMemory
      ? [
          "- `memory/index.md`",
          "- `data/memory/index/index.json`",
          "- `data/memory/embeddings/` (disposable cache, when enabled)",
          "- `runtime/memory/search/<run-id>/` (explicit reports only)",
        ]
      : []),
    ...(enableTasks ? ["- `flows/` (flow packages)"] : []),
    ...(enableSecurity ? ["- `data/security/artifacts/latest.md`"] : []),
  ];
  const dataRefs = dataRefItems.length > 0
    ? dataRefItems.join("\n")
    : "- No module data generated yet.";

  const skillsRefs = [
    enableGdgraph
      ? "| gdgraph | Default navigation layer for finding relevant project files before broad raw search | skills/gdgraph/SKILL.md |"
      : "",
    enableGdctx
      ? "| gdctx | Use compact command/search/read outputs before loading large raw output | skills/gdctx/SKILL.md |"
      : "",
    enableGdwiki
      ? "| gdwiki | Read wiki/index.md first for architecture, domain, business rules, and decisions | skills/gdwiki/SKILL.md |"
      : "",
    enableGdskills
      ? "| gdskills | Use project-local bundled working skills and project-skill routing before external/global skills | skills/catalog.md |"
      : "",
    enableHealth
      ? "| health | Read data/health/artifacts/latest.md before claiming quality status or gate results | skills/health/SKILL.md |"
      : "",
    enableTesting
      ? "| testing | Read testing context before creating/changing tests and normalized reports before raw test logs | skills/testing/SKILL.md |"
      : "",
    enableMemory
      ? "| memory | Search accepted/current project memory; default recall is pure and bounded | skills/memory/SKILL.md |"
      : "",
    enableTasks
      ? "| flow | Start/track/finish managed work items (создай фло, create a flow from an issue) | skills/flow/SKILL.md |"
      : "",
    enableTasks && enableGdskills
      ? "| flow-orchestrator | Task Manager implementation orchestrator: flow state + gdskills workers + completion choice/health gates | skills/gdskills/orchestration/flow-orchestrator/SKILL.md |"
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  const operatingModelItems = [
    "The user does not need to know keryx command names. Treat natural-language requests as intents and route them through this index.",
    "First choose the capability: graph/navigation, compact context, wiki/domain knowledge, memory, testing, health, security, skills/orchestration, or flow lifecycle.",
    "If the same capability is available through MCP tools/resources, prefer MCP because it preserves structured inputs and outputs. If MCP is unavailable, use the module skill and `keryx` CLI fallback.",
    "Load the narrowest relevant skill/rule before reading broad source files. Do not ask the user which internal command to run unless multiple user-level outcomes are genuinely possible.",
    "When reporting results, name the Metaproject sources used at a high level (for example: graph, wiki, memory, health), not every internal command.",
    "Once per session, run `keryx version check --json`. Notify the user only when the result is `update-available`; this is an advisory and never installs anything. A timeout, offline registry, `unavailable`, or `unknown-command` result is non-blocking: never block project work on the check.",
  ].map((item) => `- ${item}`).join("\n");

  const intentRows = [
    "| Browse OpenSpec requirements, changes, archive | `openspec` | `skills/gdskills/quality/openspec-read/SKILL.md`; `keryx openspec list/show/search` | Read the selected checkout without modifying it. |",
    enableGdskills
      ? "| Any repository task / unclear request | `metaproject-router` | `skills/gdskills/core/metaproject-router/SKILL.md` | Classify the intent first, then route to the narrowest capability. |"
      : "",
    enableGdgraph
      ? "| Find related files, dependencies, blast radius, cycles, or orphans | `gdgraph` | `skills/gdgraph/SKILL.md`; MCP `gdgraph.*` if available | Start with graph/affected context before broad search. |"
      : "",
    enableGdgraph
      ? "| Files were added, renamed, deleted or moved; graph answers look stale | `gdgraph` | `modules/gdgraph.md` (Freshness & Refresh) | Run `keryx gdgraph build`, then answer from the rebuilt graph. |"
      : "",
    enableGdwiki
      ? "| Understand architecture, domain behavior, business rules, scenarios, integrations, or decisions | `gdwiki` | `skills/gdwiki/SKILL.md`; `wiki/index.md`; MCP `wiki.*` if available | Use knowledge pages first, then jump from wiki concepts to code. |"
      : "",
    enableMemory
      ? "| Recall past decisions, lessons, constraints, repeated mistakes, or project history | `memory` | `skills/memory/SKILL.md`; MCP `memory.search` if available | Search accepted memory before broad docs or assumptions. |"
      : "",
    enableTesting
      ? "| Create/change/debug tests or decide what tests to run | `testing` | `skills/testing/SKILL.md`; `data/testing/context.md` | Use test context and related-test intelligence before raw logs. |"
      : "",
    enableHealth
      ? "| Check quality, gate, regressions, complexity, lint/type/test status | `health` | `skills/health/SKILL.md`; MCP `health.*` if available | Read normalized health artifacts before claiming quality. |"
      : "",
    enableSecurity
      ? "| Check secrets, PII, prompt injection, egress, unsafe external/tool output | `security` | `modules/security.md`; MCP `security.*` if available | Scan or check content before writing it into project artifacts. |"
      : "",
    enableGdskills
      ? "| Implement, review, refactor, document, plan, analyze, or verify | `gdskills` | `skills/catalog.md`; `project-skills/`; `skills/gdskills/` | Route to local orchestrators/reviewers/quality skills before global skills. |"
      : "",
    enableTasks
      ? "| Start, resume, track, or finish managed work | `flow` / `flow-orchestrator` | `skills/flow/SKILL.md`; `skills/gdskills/orchestration/flow-orchestrator/SKILL.md` | Use Task Manager state and never edit flow files by hand. |"
      : "",
    enableTasks
      ? "| Report spend, confirmations, signatures, or gate outcomes across flows | `governance` | `keryx governance report` | Read-only: never re-runs a gate or calls a model. |"
      : "",
    enableTasks
      ? "| Put a recurring or one-off task on a schedule, or drive it unattended | `schedule` | `keryx schedule --help`; `/schedule` (shell); `skills/gdskills/platform/scheduled-tasks/SKILL.md` | Always confirmed at a terminal by the operator; never created from an agent's own shell. `network: allowlist` (Linux only) restricts only the agent's own shell to named domains. |"
      : "",
    "| Configure, run, or inspect a dispatching `flow-next` trigger, or drive one external ACP/CLI agent directly | `trigger` / `agents external` | `keryx trigger --help`; `keryx agents external --help`; docs/docs/guides/acp-client.md | Unattended: `ask` is read-only, `trust` needs the Linux sandbox, everything that would ask is denied and recorded — the unattended floor, not the boundary. |",
  ].filter(Boolean).join("\n");

  const workflowItems = [
    "Read this file first.",
    "Treat the user's request as a natural-language intent; do not require the user to remember internal module, skill, MCP tool, or CLI names.",
    "Check enabled modules.",
    "Load relevant rules from `rules/`.",
    enableGdskills
      ? "For any non-trivial repository task, start with `skills/gdskills/core/metaproject-router/SKILL.md`."
      : "Use this index as the routing table before choosing module commands.",
    "Prefer MCP tools/resources for enabled Metaproject capabilities when the connected agent exposes them; otherwise use the matching skill and `keryx` CLI command.",
    "Route by question type: structural questions go to gdgraph first; conceptual questions go to gdwiki first; gdctx runs in parallel to keep output compact.",
    "Any text, symbol, or pattern search over project code goes through `keryx ctx rg`, never a bare `rg`/`grep` — even a single targeted search, and even when gdgraph/gdwiki are skipped. Raw `rg`/`grep` is a last resort only, with a stated reason.",
    "`keryx ctx rg` and the agent's `search_code` tool require ripgrep (`rg`) on PATH — install it with `brew install ripgrep` (macOS) or `apt install ripgrep` (Debian/Ubuntu). Without it, code search is unavailable; fall back to reading files directly.",
    enableGdgraph
      ? "For structural questions (where is X, what files are related, what breaks if I change Y, usages, cycles, orphans) use `skills/gdgraph/SKILL.md` first, before any raw file search. The user does not need to request graph usage explicitly."
      : "Use relevant skills from `skills/` before raw file search.",
    ...(enableGdgraph
      ? [
          "The graph answers from the last `keryx gdgraph build`, not from the working tree. Rebuild before relying on a graph answer when you added, renamed, deleted or moved files in this session, or when `keryx gdgraph context` reports uncommitted code files — not once per question. If you cannot rebuild, say the graph predates those changes instead of quoting it as current. Contract: `modules/gdgraph.md` (Freshness & Refresh).",
        ]
      : []),
    ...(enableGdwiki
      ? [
          "For conceptual questions (how does X work, why, architecture, domain models, business rules, user scenarios, auth and other flows, integrations, known decisions) read `wiki/index.md` first via `skills/gdwiki/SKILL.md`, then use gdgraph to jump from the wiki page to code.",
        ]
      : []),
    ...(enableGdctx
      ? [
          "In parallel, use `skills/gdctx/SKILL.md` for commands, search, diff, test logs, lint/build output, and large file reads that can produce long output. The user does not need to request compact context usage explicitly.",
        ]
      : []),
    ...(enableGdskills
      ? [
          "For implementation, review, refactoring, planning, documentation, or quality tasks, check `skills/catalog.md` and project-local gdskills before any external/global skill set.",
          "For Metaproject requirements packages under `docs/requirements` (README, PRD, specification, policies, schemas), use `skills/gdskills/planning/docpack-orchestrator/SKILL.md`; for current-codebase reverse-engineering documentation, use `autodoc-orchestrator` from `skills/catalog.md`.",
          "For known modules/components/stores/services/domain entities, check generated project skills under `project-skills/<module>/<entity>/` before generic guidance.",
          ORCHESTRATORS_INLINE_NOTE,
          "When orchestrating multi-agent work, dispatch gdskills workers through the schema contracts in `core/gdskills/contracts/` (subagent-dispatch -> subagent-result) and read `rules/process/subagent-status-protocol.md`; validate a concrete message with `keryx skills contracts validate <file> --schema <name>`.",
        ]
      : []),
    ...(enableHealth
      ? [
          "For code quality status (lint, type, test, coverage, complexity, gate, regressions), read `data/health/artifacts/latest.md` or run `keryx health run`; do not claim quality status from raw logs.",
        ]
      : []),
    ...(enableTesting
      ? [
          "For creating, changing, debugging, reviewing, or running tests, read `data/testing/context.md` and use `skills/testing/SKILL.md`; read `data/testing/artifacts/latest.md` before raw test logs.",
        ]
      : []),
    ...(enableMemory
      ? [
          "For lessons learned, known decisions, constraints, repeated mistakes, historical context, or skill verification signals, use `skills/memory/SKILL.md` and `keryx memory search` before broad documentation reads.",
        ]
      : []),
    ...(enableTasks
      ? [
          enableGdskills
            ? "When the user asks to start, create, track, or finish a managed piece of work, use `skills/flow/SKILL.md` for state/status commands and use `skills/gdskills/orchestration/flow-orchestrator/SKILL.md` for non-trivial implementation through Task Manager. Never edit flow.json or frozen acceptance criteria by hand."
            : "When the user asks to start, create, track, or finish a piece of work (создай фло, create a flow from this issue, flow status, finish the story), use `skills/flow/SKILL.md` and the `keryx flow` CLI; never edit flow.json or frozen acceptance criteria by hand.",
        ]
      : []),
    ...(enableSecurity
      ? [
          "Before writing external/tool content into memory, wiki, reports, or task context, or when scanning artifacts for secrets/PII/prompt-injection/egress, use `modules/security.md` and `keryx security check-output`/`security scan`; read `data/security/artifacts/latest.md` before claiming security status.",
        ]
      : []),
    "Use relevant skills from `skills/`.",
    "Discover tools: each `modules/*.md` manifest lists that module's `keryx` commands; the full command reference is `docs/docs/cli-reference.md` (neither `keryx --help` nor `keryx commands` lists every command).",
    "Use module manifests before reading raw generated data.",
    "Prefer curated artifacts in `data/*/artifacts`.",
    "Run module CLI commands when generated data is stale.",
  ]
    .map((item, index) => `${index + 1}. ${item}`)
    .join("\n");

  const rulesRows =
    ruleSources.length > 0
      ? ruleSources
          .map((source) => {
            const ruleFile = `${source.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}.md`;
            return `| ${source} | high | Imported root agent-entrypoint rules; apply before module-specific guidance | rules/${ruleFile} |`;
          })
          .join("\n")
      : "| _none_ | - | No project rules imported yet | - |";
  const allRulesRows = [
    rulesRows,
    enableGdskills
      ? "| rules/core | reference | Shared engineering rules library (error-handling, tdd-workflow, subagent-status-protocol, subagent-context-construction, security-baseline, api-contracts, clean-architecture, solid-principles, …) | rules/core/ |"
      : "",
    hasDistilledEntrypoints
      ? "| distilled-entrypoints | high | Decomposed project rules extracted from root entrypoints | rules/entrypoints/index.md |"
      : "",
  ].filter(Boolean).join("\n");

  return `# Metaproject Index

## Purpose

This \`.metaproject\` folder contains agent-readable context, tools (module CLIs), rules (\`rules/\`), skill/worker schemas (\`core/gdskills/contracts/\`), generated data, and module manifests for this codebase.

Human dashboard: [keryx-dashboard.html](keryx-dashboard.html)

## Enabled Modules

| Module | Purpose | Entry |
|--------|---------|-------|
${moduleRows || "| _none_ | No modules enabled yet | - |"}
## Rules

| Source | Priority | Purpose | Entry |
|--------|----------|---------|-------|
${allRulesRows}

## Skills

| Skill | Purpose | Entry |
|-------|---------|-------|
| project-rules | Use imported repository rules before planning or editing | skills/project-rules/ |
${hasDistilledEntrypoints ? "| entrypoint-distilled-skills | Project-specific skills extracted from root entrypoints | project-skills/entrypoints/ |" : ""}
${skillsRefs}

## Agent Operating Model

${operatingModelItems}

## Intent Router

| User intent | Capability | Primary entry | Agent action |
|-------------|------------|---------------|--------------|
${intentRows || "| Any repository task | project rules | rules/ | Read imported rules, then use targeted files. |"}

## Agent Workflow

${workflowItems}

## Data

${dataRefs}

## Refresh

\`\`\`bash
# Use only supported refresh commands:
${enableGdgraph ? "keryx gdgraph build" : ""}
${enableGdwiki ? "keryx wiki index" : ""}
${enableTesting ? "keryx test analyze" : ""}
${enableMemory ? "keryx memory index" : ""}
\`\`\`
`;
}

/** The file the full router moved to when `index.md` became a gate. */
export const ROUTING_FILENAME = "routing.md";

/**
 * The compact gate that `index.md` became.
 *
 * Measured 2026-09-05: the full router is ~3,226 tokens, and an agent re-sends
 * its entire transcript on every turn — so reading it once costs ~3,226 ×
 * turns, roughly 80,000 tokens on a 25-turn task and about half the context
 * gap the retrieval benchmark measured against keryx. Its size is multiplied by
 * the length of every task, which is why it is worth cutting even though it is
 * read only once.
 *
 * So this carries pointers and the two rules that actually bind behaviour, and
 * nothing else. Everything removed still exists, one line away, in
 * `routing.md` — an agent that needs the full router fetches it.
 *
 * Deliberately NOT here: the intent-router table, module descriptions, the data
 * inventory, and the numbered workflow. Those are prose an agent re-reads on
 * every turn of every task, including the many where none of it applies.
 *
 * See docs/requirements/keryx-context-measurement/context-loading.md.
 */
export function renderIndexGateMarkdown({
  enableGdgraph,
  enableGdctx,
  enableGdwiki,
  enableGdskills,
  enableHealth,
  enableTesting,
  enableMemory,
  enableTasks,
  enableSecurity = false,
}: RoutingModuleFlags): string {
  const rows = [
    enableGdgraph
      ? "| where is X, what depends on it, what breaks | `keryx gdgraph affected <file>` |"
      : "",
    enableGdctx ? "| search code | `keryx ctx rg \"<pattern>\" [path]` |" : "",
    enableGdctx ? "| run a command with long output | `keryx ctx run -- <cmd>` |" : "",
    "| OpenSpec | `keryx openspec list/show/search` |",
    enableGdwiki ? "| architecture, domain, decisions, why | `wiki/index.md`, `keryx wiki ask` |" : "",
    enableMemory ? "| past decisions, lessons, constraints | `keryx memory search \"<query>\"` |" : "",
    enableTesting ? "| what tests to run, test context | `keryx test related <file>` |" : "",
    enableHealth ? "| lint/type/test/quality status | `keryx health run` |" : "",
    enableTasks ? "| current work state | `keryx flow list` (all flows), `keryx flow status <id>` (one flow) |" : "",
    enableTasks
      ? "| spend, confirmations, signatures, gate outcomes across flows | `keryx governance report` |"
      : "",
    enableTasks
      ? "| put a recurring or one-off unattended agent turn on a schedule | `keryx schedule add/edit/list/show/pause/resume/run/remove` |"
      : "",
    enableSecurity ? "| secrets, PII, prompt injection | `keryx security check-output` |" : "",
    enableGdskills ? "| implement, review, refactor, plan | `skills/catalog.md` |" : "",
    "| dispatch unattended work from a flow, or drive one external agent directly | `keryx trigger run/list/status`, `keryx agents external run` |",
  ]
    .filter(Boolean)
    .join("\n");

  const binding = [
    enableGdctx
      ? "- Code search goes through `keryx ctx rg`, never bare `rg`/`grep`."
      : "",
    enableGdgraph
      ? "- The graph answers from the last `keryx gdgraph build`, not the working tree. Rebuild after adding, renaming or moving files, or say the answer predates them."
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  return `# Metaproject Index

Routing pointers. See [\`${ROUTING_FILENAME}\`](${ROUTING_FILENAME}) for other intents.

| need | use |
|---|---|
${rows || "| any repository task | `rules/` |"}

${binding}

Treat requests as intents; the user does not need to know these command names.

${renderAgentConductMarkdown()}
`;
}

/** Render the compact gate and full router from one immutable input. */
export function renderRoutingEntrypointPair(
  options: RoutingEntrypointOptions,
): RoutingEntrypointPair {
  return {
    index: renderIndexGateMarkdown(options),
    routing: renderIndexMarkdown(options),
  };
}

export type MetaprojectDashboardData = {
  generatedAt?: string;
  health?: {
    status: string;
    score: number | string;
    trend?: string;
    findings: number;
    p0: number;
    p1: number;
    p2: number;
    risk: number;
    loc: number;
    complexityMax: number | string;
    complexityAbove: number;
    riskByPriority: Array<{ priority: string; findings: number; weight: number; risk: number }>;
    findingsBySource: Array<{ source: string; findings: number }>;
    dataQualityWarnings: Array<{ tone: string; message: string }>;
    findingsWithoutFile: number;
    sources: Array<{ source: string; status: string; findings: number; required: boolean }>;
    scopes: Array<{ name: string; kind: string; score: number | string; findings: number; risk: number; complexity?: number | string }>;
    files: Array<{ name: string; score: number | string; findings: number; risk: number; complexity?: number | string }>;
    reportHref?: string;
  };
  graph?: {
    nodes: number;
    files: number;
    assets: number;
    edges: number;
    imports: number;
    assetsEdges: number;
    unresolved: number;
    topModules: Array<{ name: string; files: number; edges: number }>;
    storageHref?: string;
  };
  testing?: {
    status: string;
    runner?: string;
    tests?: number;
    failures?: number;
    contextHref?: string;
    reportHref?: string;
  };
  wiki?: {
    pages: Array<{ title: string; href: string; group: string; content?: string }>;
  };
  memory?: {
    entries: Array<{ title: string; href: string; group: string; content?: string }>;
  };
  // Markdown content keyed by dashboard href, embedded so links render in the
  // in-page modal instead of opening the raw file (fetch is blocked on file://).
  docs?: Record<string, string>;
  tasks?: {
    flows: Array<{
      id: string;
      title: string;
      status: string;
      tasksDone: number;
      tasksTotal: number;
      acConfirmed: number;
      acTotal: number;
      pr: string | null;
    }>;
  };
};

/* eslint-disable no-useless-escape -- This raw HTML/JavaScript template preserves regex escapes for the generated script. */
export function renderMetaprojectDashboardHtml({
  enableGdgraph,
  enableGdctx,
  enableGdwiki,
  enableGdskills,
  enableHealth,
  enableTesting,
  enableMemory,
  enableTasks,
  enableSecurity = false,
  data,
}: {
  enableGdgraph: boolean;
  enableGdctx: boolean;
  enableGdwiki: boolean;
  enableGdskills: boolean;
  enableHealth: boolean;
  enableTesting: boolean;
  enableMemory: boolean;
  enableTasks: boolean;
  enableSecurity?: boolean;
  data?: MetaprojectDashboardData;
}): string {
  const modules = [
    {
      enabled: enableGdgraph,
      name: "gdgraph",
      role: "Project structure",
      summary: "File dependency graph, affected context, cycles, orphans, and module map.",
      accent: "#2563eb",
      links: [
        ["Manifest", "modules/gdgraph.md"],
        ["Core README", "core/gdgraph/README.md"],
        ["Runner", "core/gdgraph/cli.ts"],
        ["Skill", "skills/gdgraph/SKILL.md"],
      ],
      commands: ["keryx gdgraph build", "keryx gdgraph affected <file>", "keryx gdgraph query cycles"],
    },
    {
      enabled: enableGdctx,
      name: "gdctx",
      role: "Compact context",
      summary: "Token-aware wrappers for search, reads, diffs, and command output.",
      accent: "#0891b2",
      links: [
        ["Manifest", "modules/gdctx.md"],
        ["Core README", "core/gdctx/README.md"],
        ["Config", "gdctx.config.json"],
        ["Skill", "skills/gdctx/SKILL.md"],
      ],
      commands: ["keryx ctx diff", "keryx ctx rg \"pattern\"", "keryx ctx read <file>"],
    },
    {
      enabled: enableGdwiki,
      name: "gdwiki",
      role: "Knowledge base",
      summary: "Markdown wiki for architecture, business rules, scenarios, integrations, and decisions.",
      accent: "#7c3aed",
      links: [
        ["Manifest", "modules/gdwiki.md"],
        ["Wiki folder", "wiki/"],
        ["Template", "wiki/templates/page.md"],
        ["Skill", "skills/gdwiki/SKILL.md"],
      ],
      commands: ["keryx wiki collect", "keryx wiki new decision <slug>", "keryx wiki index"],
    },
    {
      enabled: enableGdskills,
      name: "gdskills",
      role: "Agent skills",
      summary: "Bundled working skills plus project-skill creation, routing, verification, learning, export, and sync.",
      accent: "#db2777",
      links: [
        ["Manifest", "modules/gdskills.md"],
        ["Catalog", "skills/catalog.md"],
        ["Bundled skills", "skills/gdskills/"],
        ["Project skills", "project-skills/"],
      ],
      commands: ["keryx skills status", "keryx skills route <target>", "keryx skills verify --all"],
    },
    {
      enabled: enableHealth,
      name: "health",
      role: "Quality signal",
      summary: "Aggregated code health from TypeScript, tests, audit, coverage, complexity, and optional external tools.",
      accent: "#16a34a",
      links: [
        ["Manifest", "modules/health.md"],
        ["Core README", "core/health/README.md"],
        ["Config", "health.config.json"],
        ["Skill", "skills/health/SKILL.md"],
      ],
      commands: ["keryx health run --changed", "keryx health status", "keryx health explain <file>"],
    },
    {
      enabled: enableTesting,
      name: "testing",
      role: "Test intelligence",
      summary: "Detected test stack, conventions, related-test selection, normalized reports, and strict gates.",
      accent: "#ea580c",
      links: [
        ["Manifest", "modules/testing.md"],
        ["Core README", "core/testing/README.md"],
        ["Config", "testing.config.json"],
        ["Skill", "skills/testing/SKILL.md"],
      ],
      commands: ["keryx test analyze", "keryx test run --changed", "keryx test related <file>"],
    },
    {
      enabled: enableMemory,
      name: "memory",
      role: "Long-term memory",
      summary: "Lessons learned, decisions, constraints, known mistakes, historical context, and reusable patterns.",
      accent: "#475569",
      links: [
        ["Manifest", "modules/memory.md"],
        ["Core README", "core/memory/README.md"],
        ["Config", "memory.config.json"],
        ["Skill", "skills/memory/SKILL.md"],
      ],
      commands: ["keryx memory search \"topic\"", "keryx memory new decision", "keryx memory check"],
    },
    {
      enabled: enableTasks,
      name: "tasks",
      role: "Flow lifecycle",
      summary: "Agent-first flow packages with frozen acceptance criteria, status gates, and PR completion checks.",
      accent: "#0f766e",
      links: [
        ["Manifest", "modules/tasks.md"],
        ["Skill", "skills/flow/SKILL.md"],
        ["Flow README", "flows/README.md"],
        ["Init skill", "skills/flow/init.md"],
      ],
      commands: ["keryx flow list", "keryx flow init --title \"...\"", "keryx flow complete <id>"],
    },
    {
      enabled: enableSecurity,
      name: "security",
      role: "Guardrails & audit",
      summary: "Policy-based scanning, redaction, guardrails, and audit reports for agent inputs/outputs and artifacts.",
      accent: "#b91c1c",
      links: [
        ["Manifest", "modules/security.md"],
        ["Core README", "core/security/README.md"],
        ["Config", "security.config.json"],
      ],
      commands: ["keryx security status", "keryx security scan <path>", "keryx security report"],
    },
  ];

  const enabledModules = modules.filter((module) => module.enabled);
  const moduleIcons: Record<string, string> = {
    gdgraph: "🕸️",
    gdctx: "📦",
    gdwiki: "📚",
    gdskills: "🛠️",
    health: "💚",
    testing: "🧪",
    memory: "🧠",
    tasks: "🔀",
  };
  const cards = enabledModules.map((module) => `
        <article class="card" style="--c: ${module.accent}" tabindex="0">
          <div class="card-head">
            <span class="card-ic">${moduleIcons[module.name] ?? "▪"}</span>
            <span class="card-name">${module.name}</span>
            <span class="card-role">${module.role}</span>
          </div>
          <p>${module.summary}</p>
          <div class="card-links">
            ${module.links.map(([label, href]) => `<a href="${href}">${label}</a>`).join("")}
          </div>
          <div class="card-cmds">
            ${module.commands.map((command) => `<code>${escapeHtml(command)}</code>`).join("")}
          </div>
        </article>`).join("\n");
  const disabled = modules
    .filter((module) => !module.enabled)
    .map((module) => `<span>${module.name}</span>`)
    .join("");
  const primaryLinks = [
    ["Agent index", "index.md"],
    ["README", "README.md"],
    ["Manifest", "metaproject.json"],
    enableGdskills ? ["Skills catalog", "skills/catalog.md"] : ["Project rules", "skills/project-rules/README.md"],
  ];
  const health = data?.health;
  const graph = data?.graph;
  const testing = data?.testing;
  const wikiPages = data?.wiki?.pages ?? [];
  const memoryEntries = data?.memory?.entries ?? [];
  const flows = data?.tasks?.flows ?? [];
  const flowRows = flows.map((flow) => {
    const tone = flow.status === "done"
      ? "good"
      : flow.status === "blocked"
        ? "bad"
        : (flow.status === "in-progress" || flow.status === "implemented" || flow.status === "completing")
          ? "warn"
          : "";
    return `
            <tr>
              <td><b>${escapeHtml(flow.id)}</b> ${escapeHtml(flow.title)}</td>
              <td><span class="pill ${tone}">${escapeHtml(flow.status)}</span></td>
              <td>${flow.tasksDone}/${flow.tasksTotal}</td>
              <td>${flow.acConfirmed}/${flow.acTotal}</td>
              <td>${flow.pr ? `<a href="${escapeHtml(flow.pr)}">PR</a>` : "-"}</td>
            </tr>`;
  }).join("");
  // Embed page markdown so links open in an in-page modal instead of navigating
  // to a raw .md file (fetch is blocked when the dashboard is opened via file://).
  const docMap: Record<string, string> = { ...(data?.docs ?? {}) };
  for (const page of [...wikiPages, ...memoryEntries]) {
    if (page.content && docMap[page.href] === undefined) {
      docMap[page.href] = page.content;
    }
  }
  const docsJson = JSON.stringify(docMap).replace(/</g, "\\u003c");
  const qualityStatus = health?.status ?? (enableHealth ? "missing" : "disabled");
  const graphStatus = graph ? `${graph.files} files` : (enableGdgraph ? "missing" : "disabled");
  const healthClass = health ? healthTone(health) : "";
  const healthScoreTone = health ? healthTone(health) : "";
  // A count is not coverage, and this slot in particular said it was.
  //
  // The alternative value here is "needs content", so any non-zero count read
  // as "does not need content" — while five of the wiki's page types hold no
  // pages at all. The number and the judgement were the same field, so the
  // number was doing the judging. They are separated now: the count says what
  // it counts, and the phrase that means "nothing more is needed" is not one
  // this slot is able to imply.
  const wikiStatus =
    wikiPages.length > 0 ? `${wikiPages.length} pages on file` : enableGdwiki ? "no pages yet" : "disabled";
  const memoryStatus =
    memoryEntries.length > 0
      ? `${memoryEntries.length} entries on file`
      : enableMemory
        ? "no entries yet"
        : "disabled";
  const healthSources = health?.sources.map((source) => `
            <tr class="health-row" data-search="${escapeHtml(`${source.source} ${source.status} ${source.findings}`)}">
              <td>${escapeHtml(source.source)}</td>
              <td><span class="pill ${sourceTone(source.status, source.required)}">${escapeHtml(source.status)}</span></td>
              <td>${metricBadge(source.findings, source.findings === 0 ? "good" : "warn")}</td>
              <td>${source.required ? "yes" : "no"}</td>
            </tr>`).join("") ?? "";
  const healthRiskRows = health?.riskByPriority.map((item) => `
            <tr class="health-row" data-search="${escapeHtml(`${item.priority} ${item.findings} ${item.weight} ${item.risk}`)}">
              <td>${escapeHtml(item.priority)}</td>
              <td>${metricBadge(item.findings, item.findings === 0 ? "good" : "warn")}</td>
              <td>${item.weight}</td>
              <td>${metricBadge(item.risk, riskTone(item.risk))}</td>
            </tr>`).join("") ?? "";
  const healthSourceRows = health?.findingsBySource.map((item) => `
            <tr class="health-row" data-search="${escapeHtml(`${item.source} ${item.findings}`)}">
              <td>${escapeHtml(item.source)}</td>
              <td>${metricBadge(item.findings, item.findings === 0 ? "good" : "warn")}</td>
            </tr>`).join("") ?? "";
  const healthWarnings = health?.dataQualityWarnings.map((warning) => `
            <div class="diag ${escapeHtml(warning.tone)}">${escapeHtml(warning.message)}</div>`).join("") ?? "";
  const healthPriorityRows = [
    ["P0", "Blocker", "Failing tests, TypeScript errors, critical/high dependency issues. Gate fails by default.", "Fix before merge/release."],
    ["P1", "High", "Serious lint/security/coverage signals. Usually not gate-blocking by default, but should be handled quickly.", "Fix in the current workstream."],
    ["P2", "Medium", "Maintainability and warning-level debt such as complexity over threshold.", "Prioritize by affected scope and churn."],
    ["P3", "Info", "Advisory signals and low-risk observations.", "Track or batch later."],
  ].map(([priority, meaning, examples, action]) => `
            <tr>
              <td>${priority}</td>
              <td>${meaning}</td>
              <td>${examples}</td>
              <td>${action}</td>
            </tr>`).join("");
  const healthActionItems = health ? healthRecommendedActions(health).map((item) => `
            <div class="fix ${escapeHtml(item.tone)}">
              <b>${escapeHtml(item.title)}</b>
              <p>${escapeHtml(item.detail)}</p>
              <code>${escapeHtml(item.command)}</code>
            </div>`).join("") : "";
  const healthScopes = health?.scopes.map((scope) => `
            <tr class="health-row" data-search="${escapeHtml(`${scope.name} ${scope.kind} ${scope.score} ${scope.findings} ${scope.risk} ${scope.complexity ?? ""}`)}">
              <td>${escapeHtml(scope.name)}</td>
              <td>${escapeHtml(scope.kind)}</td>
              <td>${metricBadge(scope.score, scoreTone(scope.score))}</td>
              <td>${metricBadge(scope.findings, scope.findings === 0 ? "good" : "warn")}</td>
              <td>${metricBadge(scope.risk, riskTone(scope.risk))}</td>
              <td>${metricBadge(scope.complexity ?? "-", complexityTone(scope.complexity))}</td>
            </tr>`).join("") ?? "";
  const healthFiles = health?.files.map((file) => `
            <tr class="health-row" data-search="${escapeHtml(`${file.name} ${file.score} ${file.findings} ${file.risk} ${file.complexity ?? ""}`)}">
              <td>${escapeHtml(file.name)}</td>
              <td>${metricBadge(file.score, scoreTone(file.score))}</td>
              <td>${metricBadge(file.findings, file.findings === 0 ? "good" : "warn")}</td>
              <td>${metricBadge(file.risk, riskTone(file.risk))}</td>
              <td>${metricBadge(file.complexity ?? "-", complexityTone(file.complexity))}</td>
            </tr>`).join("") ?? "";
  const graphRows = graph?.topModules.map((module) => `
            <tr>
              <td>${escapeHtml(module.name)}</td>
              <td>${module.files}</td>
              <td>${module.edges}</td>
            </tr>`).join("") ?? "";
  const wikiRows = wikiPages.map((page) => `
            <tr>
              <td><a href="${page.href}">${escapeHtml(page.title)}</a></td>
              <td>${escapeHtml(page.group)}</td>
              <td>${escapeHtml(page.href)}</td>
            </tr>`).join("");
  const memoryRows = memoryEntries.map((entry) => `
            <tr>
              <td><a href="${entry.href}">${escapeHtml(entry.title)}</a></td>
              <td>${escapeHtml(entry.group)}</td>
              <td>${escapeHtml(entry.href)}</td>
            </tr>`).join("");
  const healthSummary = health ? healthQualitySummary(health) : "No normalized health report has been collected yet.";
  const wikiEmpty = `<div class="empty-state">
            <b>Wiki has no curated pages yet</b>
            <p>Create architecture, domain, scenario, integration, or decision pages so agents can read product knowledge before scanning code.</p>
            <div class="action-grid">
              <code>keryx wiki collect</code>
              <code>keryx wiki new decision &lt;slug&gt;</code>
              <code>keryx wiki index</code>
            </div>
          </div>`;
  const memoryEmpty = `<div class="empty-state">
            <b>Memory has no learned entries yet</b>
            <p>Ingest lessons from reviews, health reports, and task outcomes to keep recurring mistakes and constraints available as short context.</p>
            <div class="action-grid">
              <code>keryx memory new lesson &lt;slug&gt;</code>
              <code>keryx memory ingest --from-health .metaproject/data/health/artifacts/latest.json</code>
              <code>keryx memory index</code>
            </div>
          </div>`;
  const attentionItems = buildDashboardAttention({
    enableGdgraph,
    enableGdskills,
    enableGdwiki,
    enableHealth,
    enableMemory,
    enableTesting,
    graph,
    health,
    memoryEntries,
    testing,
    wikiPages,
  });
  const attentionCards = attentionItems.map((item) => `
          <article class="attention-card ${item.tone}">
            <div>
              <b>${escapeHtml(item.title)}</b>
              <p>${escapeHtml(item.detail)}</p>
            </div>
            <code>${escapeHtml(item.command)}</code>
          </article>`).join("");

  const scoreValue = typeof health?.score === "number" ? health.score : null;
  const ringCirc = 289;
  const ringOffset = scoreValue === null ? String(ringCirc) : (ringCirc * (1 - scoreValue / 100)).toFixed(1);
  const ringTone = health ? (healthScoreTone || "info") : "muted";
  const navItems: Array<[string, string]> = [["Overview", "#top"]];
  navItems.push(["Attention", "#attention"]);
  if (enabledModules.length > 0) navItems.push(["Modules", "#modules"]);
  if (enableHealth) navItems.push(["Code Health", "#health"]);
  if (enableGdgraph) navItems.push(["Graph", "#graph"]);
  if (enableTesting) navItems.push(["Testing", "#testing"]);
  if (enableGdwiki) navItems.push(["Knowledge", "#wiki"]);
  if (enableMemory) navItems.push(["Memory", "#memory"]);
  if (enableTasks) navItems.push(["Tasks", "#tasks"]);

  return `<!doctype html>
<html lang="en" data-theme="dark">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Metaproject Dashboard</title>
  <style>
    :root {
      --bg:#0e131b; --panel:#161d29; --panel2:#1b2330; --line:#26303f;
      --ink:#e7edf5; --muted:#8b98ab; --faint:#5d6b7e;
      --accent:#6366f1; --good:#34d399; --warn:#fbbf24; --bad:#f87171;
      --good-bg:rgba(52,211,153,.12); --warn-bg:rgba(251,191,36,.12); --bad-bg:rgba(248,113,113,.12); --info-bg:rgba(99,102,241,.12);
      --radius:14px; --shadow:0 1px 0 rgba(255,255,255,.03), 0 10px 28px -14px rgba(0,0,0,.55);
    }
    html[data-theme="light"] {
      --bg:#f5f7fb; --panel:#ffffff; --panel2:#f0f3f9; --line:#e2e8f2;
      --ink:#1a2333; --muted:#5c6b82; --faint:#94a3b8;
      --good:#0f9d63; --warn:#b45309; --bad:#dc2626;
      --good-bg:#ecfdf5; --warn-bg:#fffbeb; --bad-bg:#fef2f2; --info-bg:#eef2ff;
      --shadow:0 1px 2px rgba(16,24,40,.04), 0 10px 28px -18px rgba(16,24,40,.28);
    }
    * { box-sizing: border-box; }
    body {
      margin:0; background:var(--bg); color:var(--ink);
      font:14px/1.5 ui-sans-serif,system-ui,-apple-system,"Segoe UI",Inter,sans-serif;
      -webkit-font-smoothing:antialiased;
    }
    a { color:inherit; }
    .sr-only { position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0); }
    .layout { display:grid; grid-template-columns:224px 1fr; min-height:100vh; }

    /* Sidebar */
    .side { position:sticky; top:0; align-self:start; height:100vh; overflow:auto;
      background:var(--panel); border-right:1px solid var(--line); padding:20px 14px; display:flex; flex-direction:column; gap:6px; }
    .brand { display:flex; align-items:center; gap:10px; padding:2px 6px 16px; }
    .brand .logo { width:28px; height:28px; border-radius:8px; background:linear-gradient(135deg,var(--accent),#8b5cf6); display:grid; place-items:center; color:#fff; font-weight:800; font-size:13px; }
    .brand b { font-size:14px; letter-spacing:.2px; }
    .brand span { display:block; font-size:11px; color:var(--faint); font-weight:500; }
    .nav { display:flex; flex-direction:column; gap:2px; }
    .nav a { display:flex; align-items:center; gap:10px; padding:8px 10px; border-radius:9px; color:var(--muted); text-decoration:none; font-weight:500; font-size:13px; }
    .nav a .dot { width:7px; height:7px; border-radius:50%; background:var(--faint); flex:none; }
    .nav a:hover { color:var(--ink); background:var(--panel2); }
    .nav a:hover .dot { background:var(--accent); }
    .side-foot { margin-top:auto; padding-top:14px; border-top:1px solid var(--line); font-size:11px; color:var(--faint); }
    .side-foot code { display:block; color:var(--muted); background:var(--panel2); border:1px solid var(--line); padding:5px 8px; border-radius:7px; margin-top:6px; font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace; }

    /* Main */
    .main { padding:24px 30px 44px; min-width:0; max-width:1240px; }
    .topbar { display:flex; justify-content:space-between; align-items:flex-start; gap:16px; margin-bottom:20px; }
    .topbar h1 { margin:0; font-size:22px; letter-spacing:-.2px; }
    .topbar .sub { margin:4px 0 0; color:var(--muted); font-size:13px; }
    .toolbar { display:flex; gap:8px; align-items:center; flex-wrap:wrap; justify-content:flex-end; }
    .linkbtn { text-decoration:none; color:var(--muted); border:1px solid var(--line); background:var(--panel); padding:7px 11px; border-radius:9px; font-size:12px; font-weight:600; }
    .linkbtn:hover { color:var(--ink); border-color:var(--faint); }
    .toggle { cursor:pointer; }

    /* Hero */
    .hero { display:grid; grid-template-columns:auto 1fr; gap:20px; background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:20px 22px; box-shadow:var(--shadow); margin-bottom:6px; }
    .ring { position:relative; width:112px; height:112px; flex:none; }
    .ring svg { transform:rotate(-90deg); }
    .ring .rc { stroke:var(--rc); }
    .ring.ring-good { --rc:var(--good); } .ring.ring-warn { --rc:var(--warn); } .ring.ring-bad { --rc:var(--bad); } .ring.ring-info { --rc:var(--accent); } .ring.ring-muted { --rc:var(--line); }
    .ring .val { position:absolute; inset:0; display:grid; place-items:center; text-align:center; }
    .ring .val b { font-size:28px; line-height:1; font-weight:800; }
    .ring .val span { font-size:10px; color:var(--muted); letter-spacing:.6px; }
    .heroinfo { display:flex; flex-direction:column; justify-content:center; gap:12px; min-width:0; }
    .gate { display:inline-flex; align-items:center; gap:8px; align-self:flex-start; padding:6px 12px; border-radius:999px; font-size:12px; font-weight:700; border:1px solid var(--line); color:var(--muted); background:var(--panel2); }
    .gate .g { width:7px; height:7px; border-radius:50%; background:var(--faint); }
    .gate.good { color:var(--good); background:var(--good-bg); border-color:transparent; } .gate.good .g { background:var(--good); }
    .gate.warn { color:var(--warn); background:var(--warn-bg); border-color:transparent; } .gate.warn .g { background:var(--warn); }
    .gate.bad { color:var(--bad); background:var(--bad-bg); border-color:transparent; } .gate.bad .g { background:var(--bad); }
    .kpis { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:10px; }
    .kpi { background:var(--panel2); border:1px solid var(--line); border-radius:11px; padding:11px 13px; min-width:0; }
    .kpi b { display:block; font-size:19px; line-height:1; margin-bottom:4px; font-variant-numeric:tabular-nums; }
    .kpi span { font-size:11px; color:var(--muted); }
    .kpi.good b { color:var(--good); } .kpi.warn b { color:var(--warn); } .kpi.bad b { color:var(--bad); }

    /* Attention */
    .attention-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:12px; }
    .attention-card { display:grid; grid-template-columns:minmax(0,1fr); gap:10px; background:var(--panel); border:1px solid var(--line); border-left:3px solid var(--faint); border-radius:var(--radius); padding:14px; box-shadow:var(--shadow); }
    .attention-card.good { border-left-color:var(--good); } .attention-card.warn { border-left-color:var(--warn); } .attention-card.bad { border-left-color:var(--bad); }
    .attention-card b { display:block; margin-bottom:4px; font-size:13px; }
    .attention-card p { margin:0; color:var(--muted); font-size:12px; }
    .attention-card code { display:block; width:100%; overflow:auto; font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace; color:var(--muted); background:var(--panel2); border:1px solid var(--line); border-radius:7px; padding:6px 8px; }

    /* Sections */
    .sec { scroll-margin-top:20px; margin-top:26px; }
    .sec-h { display:flex; align-items:center; gap:10px; margin:0 2px 14px; }
    .sec-h h2 { margin:0; font-size:15px; font-weight:700; }
    .sec-h .count { font-size:11px; color:var(--muted); background:var(--panel2); border:1px solid var(--line); padding:1px 8px; border-radius:999px; }
    .sec-h .rule { flex:1; height:1px; background:var(--line); }

    /* Cards */
    .cards { display:grid; grid-template-columns:repeat(auto-fill,minmax(250px,1fr)); gap:12px; }
    .card { background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:16px; position:relative; overflow:hidden; transition:transform .12s ease,border-color .12s ease; outline:none; }
    .card::before { content:""; position:absolute; left:0; top:0; bottom:0; width:3px; background:var(--c); }
    .card:hover, .card:focus-visible { transform:translateY(-2px); border-color:var(--c); }
    .card-head { display:flex; align-items:center; gap:9px; margin-bottom:9px; }
    .card-ic { width:27px; height:27px; border-radius:8px; display:grid; place-items:center; font-size:15px; background:color-mix(in srgb, var(--c) 18%, transparent); }
    .card-name { font-size:14px; font-weight:700; }
    .card-role { margin-left:auto; font-size:10px; color:var(--muted); border:1px solid var(--line); padding:2px 8px; border-radius:999px; }
    .card p { margin:0 0 12px; color:var(--muted); font-size:12px; line-height:1.5; }
    .card-links { display:flex; flex-wrap:wrap; gap:6px; margin-bottom:10px; }
    .card-links a { font-size:11px; color:var(--ink); text-decoration:none; background:var(--panel2); border:1px solid var(--line); padding:4px 8px; border-radius:7px; }
    .card-links a:hover { border-color:var(--c); }
    .card-cmds { display:grid; gap:5px; }
    .card-cmds code { font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace; color:var(--muted); background:var(--panel2); border:1px solid var(--line); border-radius:7px; padding:5px 8px; overflow-x:auto; }

    /* Panels + tables */
    .grid2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(340px,1fr)); gap:14px; align-items:start; }
    .panel { background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:16px; box-shadow:var(--shadow); min-width:0; }
    .panel h3 { margin:16px 0 8px; font-size:12px; font-weight:700; color:var(--muted); text-transform:uppercase; letter-spacing:.5px; }
    .panel h3:first-of-type { margin-top:4px; }
    .table-tools { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin:10px 0 12px; }
    .table-tools input { width:min(360px,100%); color:var(--ink); background:var(--panel2); border:1px solid var(--line); border-radius:9px; padding:8px 10px; font:13px/1.4 inherit; outline:none; }
    .table-tools input:focus { border-color:var(--accent); }
    .table-tools span { color:var(--muted); font-size:12px; }
    .table-wrap { overflow:auto; border:1px solid var(--line); border-radius:10px; }
    table { width:100%; border-collapse:collapse; min-width:420px; font-size:13px; }
    th { text-align:left; padding:9px 12px; color:var(--muted); font-weight:600; font-size:11px; letter-spacing:.4px; text-transform:uppercase; background:var(--panel2); border-bottom:1px solid var(--line); white-space:nowrap; }
    th button { all:unset; cursor:pointer; color:inherit; display:inline-flex; align-items:center; gap:5px; }
    th button::after { content:"↕"; color:var(--faint); font-size:10px; }
    td { padding:9px 12px; border-bottom:1px solid var(--line); vertical-align:middle; }
    tbody tr:last-child td { border-bottom:0; }
    tbody tr:hover { background:var(--panel2); }
    td a { color:var(--ink); text-decoration:none; border-bottom:1px solid var(--line); }
    td a:hover { border-color:var(--accent); }
    .pill { display:inline-flex; align-items:center; gap:6px; padding:3px 9px; border-radius:999px; font-size:11px; font-weight:600; color:var(--muted); background:var(--panel2); white-space:nowrap; }
    .pill.good { color:var(--good); background:var(--good-bg); } .pill.warn { color:var(--warn); background:var(--warn-bg); } .pill.bad { color:var(--bad); background:var(--bad-bg); }
    .metric { display:inline-flex; align-items:center; justify-content:center; min-width:34px; padding:2px 8px; border-radius:8px; font-weight:700; font-variant-numeric:tabular-nums; color:var(--ink); background:var(--panel2); border:1px solid var(--line); }
    .metric.good { color:var(--good); background:var(--good-bg); border-color:transparent; } .metric.warn { color:var(--warn); background:var(--warn-bg); border-color:transparent; } .metric.bad { color:var(--bad); background:var(--bad-bg); border-color:transparent; }
    .note { display:grid; gap:5px; margin:0 0 14px; padding:12px 14px; border:1px solid var(--line); border-radius:10px; background:var(--panel2); }
    .note b { font-size:12px; } .note p { margin:0; color:var(--muted); font-size:12px; }
    .health-explain { display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); gap:12px; margin:0 0 14px; }
    .health-explain > div { border:1px solid var(--line); border-radius:10px; background:var(--panel2); padding:12px; min-width:0; }
    .health-explain h3 { margin:0 0 6px; }
    .health-explain p { margin:0 0 10px; color:var(--muted); font-size:12px; }
    .table-wrap.compact { margin-top:8px; }
    .table-wrap.compact table { min-width:320px; font-size:12px; }
    .diag { border:1px solid var(--line); border-radius:9px; padding:9px 10px; margin:0 0 8px; color:var(--muted); background:var(--panel); font-size:12px; }
    .diag.good { color:var(--good); background:var(--good-bg); border-color:transparent; }
    .diag.warn { color:var(--warn); background:var(--warn-bg); border-color:transparent; }
    .diag.bad { color:var(--bad); background:var(--bad-bg); border-color:transparent; }
    .fix { display:grid; gap:5px; border:1px solid var(--line); border-left:3px solid var(--faint); border-radius:9px; padding:10px 11px; margin:0 0 8px; background:var(--panel); }
    .fix.good { border-left-color:var(--good); } .fix.warn { border-left-color:var(--warn); } .fix.bad { border-left-color:var(--bad); }
    .fix b { font-size:12px; }
    .fix p { margin:0; color:var(--muted); font-size:12px; }
    .fix code { display:block; width:100%; overflow:auto; font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace; color:var(--muted); background:var(--panel2); border:1px solid var(--line); border-radius:7px; padding:5px 8px; }
    .empty { color:var(--muted); border:1px dashed var(--line); border-radius:10px; padding:16px; background:var(--panel2); font-size:13px; }
    .empty code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; color:var(--ink); }
    .empty-state { display:grid; gap:10px; color:var(--muted); border:1px dashed var(--line); border-radius:10px; padding:16px; background:var(--panel2); }
    .empty-state b { color:var(--ink); } .empty-state p { margin:0; font-size:12px; }
    .action-grid { display:grid; gap:6px; }
    .action-grid code, .empty-state code { font:11px/1.4 ui-monospace,SFMono-Regular,Menlo,monospace; color:var(--muted); background:var(--panel); border:1px solid var(--line); border-radius:7px; padding:5px 8px; overflow-x:auto; }

    /* Workflow */
    .workflow { display:grid; grid-template-columns:repeat(auto-fit,minmax(180px,1fr)); gap:12px; }
    .step { background:var(--panel); border:1px solid var(--line); border-radius:var(--radius); padding:14px; }
    .step .n { display:inline-grid; place-items:center; width:22px; height:22px; border-radius:7px; background:var(--info-bg); color:var(--accent); font-weight:800; font-size:12px; margin-bottom:8px; }
    .step b { display:block; margin-bottom:5px; font-size:13px; }
    .step p { margin:0; color:var(--muted); font-size:12px; line-height:1.5; }

    .disabled { display:flex; gap:8px; flex-wrap:wrap; }
    .disabled span { color:var(--faint); border:1px dashed var(--line); border-radius:999px; padding:5px 11px; font-size:12px; }

    @media (max-width: 820px) {
      .layout { grid-template-columns:1fr; }
      .side { position:static; height:auto; flex-direction:row; flex-wrap:wrap; align-items:center; }
      .brand { padding-bottom:0; }
      .nav { flex-direction:row; flex-wrap:wrap; }
      .side-foot { display:none; }
      .main { padding:20px 18px 40px; }
      .hero { grid-template-columns:1fr; justify-items:start; }
      .kpis { grid-template-columns:repeat(2,1fr); }
    }
  </style>
</head>
<body>
  <div class="layout">
    <aside class="side">
      <div class="brand">
        <div class="logo">gd</div>
        <div><b>Metaproject</b><span>${enabledModules.length} modules</span></div>
      </div>
      <nav class="nav" aria-label="Sections">
        ${navItems.map(([label, href]) => `<a href="${href}"><span class="dot"></span>${label}</a>`).join("")}
      </nav>
      <div class="side-foot">
        Stale data? Refresh:
        <code>keryx update</code>
        <code>keryx health run</code>
      </div>
    </aside>

    <main class="main" id="top">
      <div class="topbar">
        <div>
          <h1>Metaproject Dashboard</h1>
          <p class="sub">Read-only control surface for agent context, health, graph, testing, and knowledge.</p>
        </div>
        <div class="toolbar" aria-label="Primary links">
          ${primaryLinks.map(([label, href]) => `<a class="linkbtn" href="${href}">${label}</a>`).join("")}
          <button class="linkbtn toggle" type="button" onclick="__gdmToggle()" aria-label="Toggle theme">◐ Theme</button>
        </div>
      </div>

      <section class="hero" aria-label="Overview">
        <div class="ring ring-${ringTone}">
          <svg width="112" height="112" viewBox="0 0 112 112" role="img" aria-label="Health score ${scoreValue ?? "unavailable"}">
            <circle cx="56" cy="56" r="46" fill="none" stroke="var(--line)" stroke-width="9"></circle>
            <circle class="rc" cx="56" cy="56" r="46" fill="none" stroke-width="9" stroke-linecap="round" stroke-dasharray="${ringCirc}" stroke-dashoffset="${ringOffset}"></circle>
          </svg>
          <div class="val"><div><b>${health?.score ?? "—"}</b><span>HEALTH</span></div></div>
        </div>
        <div class="heroinfo">
          <span class="gate ${healthClass}"><span class="g"></span>${health ? escapeHtml(health.status) : (enableHealth ? "no report yet" : "health disabled")}${health ? ` gate · ${health.findings} finding(s)` : ""}</span>
          <div class="kpis">
            <div class="kpi ${health ? (health.findings === 0 ? "good" : "warn") : ""}"><b>${health?.findings ?? "—"}</b><span>findings</span></div>
            <div class="kpi"><b>${graph ? graph.files : "—"}</b><span>graph files</span></div>
            <div class="kpi" title="A count of files, not a coverage measure — several wiki page types can hold none">
              <b>${wikiPages.length || "—"}</b><span>wiki pages</span>
            </div>
            <div class="kpi" title="A count of files, not a coverage measure">
              <b>${memoryEntries.length || "—"}</b><span>memory entries</span>
            </div>
          </div>
        </div>
      </section>

      <section class="sec" id="attention">
        <div class="sec-h"><h2>What needs attention</h2><span class="count">${attentionItems.length} signal${attentionItems.length === 1 ? "" : "s"}</span><span class="rule"></span></div>
        <div class="attention-grid">
${attentionCards}
        </div>
      </section>

      <section class="sec" id="modules">
        <div class="sec-h"><h2>Modules</h2><span class="count">${enabledModules.length} enabled</span><span class="rule"></span></div>
        <div class="cards">
${cards || "          <p class=\"empty\">No modules enabled.</p>"}
        </div>
      </section>

      ${enableTasks ? `<section class="sec" id="tasks">
        <div class="sec-h"><h2>Tasks</h2><span class="count">${flows.length} flow(s)</span><span class="rule"></span></div>
        ${flows.length > 0 ? `<div class="panel"><div class="table-wrap"><table>
          <thead><tr><th>Flow</th><th>Status</th><th>Tasks</th><th>AC</th><th>PR</th></tr></thead>
          <tbody>${flowRows}</tbody>
        </table></div></div>` : `<div class="empty">No flows yet. Start one: <code>keryx flow init --title "..."</code>.</div>`}
      </section>` : ""}

      <section class="sec" id="health">
        <div class="sec-h"><h2>Code Health</h2><span class="count">${qualityStatus}</span><span class="rule"></span></div>
        <div class="panel">
          ${health ? `
          <div class="note"><b>Score is contextual</b><p>${healthSummary}</p></div>
          <div class="kpis" style="margin-bottom:14px">
            <div class="kpi ${healthScoreTone}"><b>${health.score}</b><span>score</span></div>
            <div class="kpi"><b><span class="pill ${healthClass}">${escapeHtml(health.status)}</span></b><span>gate</span></div>
            <div class="kpi ${health.findings === 0 ? "good" : "warn"}"><b>${health.findings}</b><span>findings</span></div>
            <div class="kpi ${health.p0 > 0 ? "bad" : (health.p1 > 0 || health.p2 > 0 ? "warn" : "good")}"><b>${health.p0}/${health.p1}/${health.p2}</b><span>P0 / P1 / P2</span></div>
            <div class="kpi ${riskTone(health.risk)}"><b>${health.risk}</b><span>risk</span></div>
            <div class="kpi ${complexityTone(health.complexityMax)}"><b>${health.complexityMax}</b><span>max complexity</span></div>
            <div class="kpi"><b>${health.loc}</b><span>LOC</span></div>
            <div class="kpi ${health.findingsWithoutFile > 0 ? "warn" : "good"}"><b>${health.findingsWithoutFile}</b><span>unmapped findings</span></div>
          </div>
          <div class="health-explain">
            <div>
              <h3>Why this score?</h3>
              <p>Formula: risk = P0*100 + P1*20 + P2*5 + P3*1. Score = clamp(100 - ((risk + coverage penalty + complexity penalty) * 1000 / max(LOC, 1000)), 0, 100). Gate is stricter than score and can fail on blockers even when module scores look high.</p>
              <div class="table-wrap compact"><table data-gdm-table="health-risk">
                <thead><tr><th><button type="button" data-sort-col="0">Priority</button></th><th><button type="button" data-sort-col="1">Findings</button></th><th><button type="button" data-sort-col="2">Weight</button></th><th><button type="button" data-sort-col="3">Risk</button></th></tr></thead>
                <tbody>${healthRiskRows || `<tr><td colspan="4">No risk rows.</td></tr>`}</tbody>
              </table></div>
            </div>
            <div>
              <h3>What to fix first</h3>
              ${healthActionItems || `<div class="fix good"><b>No immediate action</b><p>No blocking or warning-level action was inferred from the latest report.</p><code>keryx health status</code></div>`}
            </div>
          </div>
          <div class="health-explain">
            <div>
              <h3>Priority legend</h3>
              <div class="table-wrap compact"><table>
                <thead><tr><th>Priority</th><th>Meaning</th><th>Typical signals</th><th>Default action</th></tr></thead>
                <tbody>${healthPriorityRows}</tbody>
              </table></div>
            </div>
            <div>
              <h3>Report diagnostics</h3>
              ${healthWarnings || `<div class="diag good">No report-quality warnings detected.</div>`}
              <div class="table-wrap compact"><table data-gdm-table="health-source-breakdown">
                <thead><tr><th><button type="button" data-sort-col="0">Finding source</button></th><th><button type="button" data-sort-col="1">Findings</button></th></tr></thead>
                <tbody>${healthSourceRows || `<tr><td colspan="2">No finding source rows.</td></tr>`}</tbody>
              </table></div>
            </div>
          </div>
          <div class="table-tools">
            <input id="gdmHealthFilter" type="search" placeholder="Filter health tables by file, scope, source, score..." aria-label="Filter health tables">
            <span>Click table headings to sort visible rows.</span>
          </div>
          <h3>Top scopes</h3>
          <div class="table-wrap"><table data-gdm-table="health-scopes">
            <thead><tr><th><button type="button" data-sort-col="0">Scope</button></th><th><button type="button" data-sort-col="1">Kind</button></th><th><button type="button" data-sort-col="2">Score</button></th><th><button type="button" data-sort-col="3">Findings</button></th><th><button type="button" data-sort-col="4">Risk</button></th><th><button type="button" data-sort-col="5">Complexity</button></th></tr></thead>
            <tbody>${healthScopes || `<tr><td colspan="6">No scope metrics.</td></tr>`}</tbody>
          </table></div>
          <h3>Top files</h3>
          <div class="table-wrap"><table data-gdm-table="health-files">
            <thead><tr><th><button type="button" data-sort-col="0">File</button></th><th><button type="button" data-sort-col="1">Score</button></th><th><button type="button" data-sort-col="2">Findings</button></th><th><button type="button" data-sort-col="3">Risk</button></th><th><button type="button" data-sort-col="4">Complexity</button></th></tr></thead>
            <tbody>${healthFiles || `<tr><td colspan="5">No file-level metrics in latest report.</td></tr>`}</tbody>
          </table></div>
          <h3>Sources</h3>
          <div class="table-wrap"><table data-gdm-table="health-sources">
            <thead><tr><th><button type="button" data-sort-col="0">Source</button></th><th><button type="button" data-sort-col="1">Status</button></th><th><button type="button" data-sort-col="2">Findings</button></th><th><button type="button" data-sort-col="3">Required</button></th></tr></thead>
            <tbody>${healthSources}</tbody>
          </table></div>` : `<div class="empty">No health report found. Run <code>keryx health run</code>.</div>`}
        </div>
      </section>

      <section class="sec" id="graph">
        <div class="sec-h"><h2>Graph</h2><span class="count">${graphStatus}</span><span class="rule"></span></div>
        <div class="panel">
          ${graph ? `
          <div class="kpis" style="margin-bottom:14px">
            <div class="kpi"><b>${graph.files}</b><span>files</span></div>
            <div class="kpi"><b>${graph.assets}</b><span>assets</span></div>
            <div class="kpi"><b>${graph.edges}</b><span>edges</span></div>
            <div class="kpi ${graph.unresolved > 0 ? "warn" : "good"}"><b>${graph.unresolved}</b><span>unresolved</span></div>
          </div>
          <div class="table-wrap"><table>
            <thead><tr><th>Module</th><th>Files</th><th>Outgoing edges</th></tr></thead>
            <tbody>${graphRows || `<tr><td colspan="3">No module graph rows.</td></tr>`}</tbody>
          </table></div>` : `<div class="empty">No graph storage found. Run <code>keryx gdgraph build</code>.</div>`}
        </div>
      </section>

      <section class="sec">
        <div class="sec-h"><h2>Testing &amp; Knowledge</h2><span class="rule"></span></div>
        <div class="grid2">
          <div class="panel" id="testing">
            <h3 style="margin-top:0">Testing</h3>
            ${testing ? `
            <div class="kpis">
              <div class="kpi"><b style="font-size:14px">${escapeHtml(testing.status)}</b><span>status</span></div>
              <div class="kpi"><b style="font-size:14px">${testing.runner ? escapeHtml(testing.runner) : "—"}</b><span>runner</span></div>
              <div class="kpi"><b>${testing.tests ?? "—"}</b><span>tests</span></div>
              <div class="kpi ${testing.failures ? "bad" : "good"}"><b>${testing.failures ?? "—"}</b><span>failures</span></div>
            </div>
            <div class="card-links" style="margin-top:12px">
              ${testing.contextHref ? `<a href="${testing.contextHref}">Testing context</a>` : ""}
              ${testing.reportHref ? `<a href="${testing.reportHref}">Latest report</a>` : ""}
            </div>` : `<div class="empty">No testing context/report found. Run <code>keryx test analyze</code>.</div>`}
          </div>
          <div class="panel" id="wiki">
            <h3 style="margin-top:0">Wiki <span style="color:var(--faint);font-weight:500;text-transform:none;letter-spacing:0">· ${wikiStatus}</span></h3>
            ${wikiRows ? `<div class="table-wrap"><table><thead><tr><th>Page</th><th>Group</th><th>Path</th></tr></thead><tbody>${wikiRows}</tbody></table></div>` : wikiEmpty}
          </div>
          <div class="panel" id="memory">
            <h3 style="margin-top:0">Memory <span style="color:var(--faint);font-weight:500;text-transform:none;letter-spacing:0">· ${memoryStatus}</span></h3>
            ${memoryRows ? `<div class="table-wrap"><table><thead><tr><th>Entry</th><th>Group</th><th>Path</th></tr></thead><tbody>${memoryRows}</tbody></table></div>` : memoryEmpty}
          </div>
        </div>
      </section>

      <section class="sec">
        <div class="sec-h"><h2>Agent Workflow</h2><span class="rule"></span></div>
        <div class="workflow">
          <div class="step"><span class="n">1</span><b>Route</b><p>Start from index.md and select the module or skill that owns the question.</p></div>
          <div class="step"><span class="n">2</span><b>Navigate</b><p>Use gdgraph for related files, affected context, cycles, and boundaries.</p></div>
          <div class="step"><span class="n">3</span><b>Compress</b><p>Use gdctx before loading large search output, diffs, logs, or long files.</p></div>
          <div class="step"><span class="n">4</span><b>Verify</b><p>Read testing and health reports before claiming quality or gate status.</p></div>
          <div class="step"><span class="n">5</span><b>Learn</b><p>Write decisions and lessons to wiki, memory, and project skills.</p></div>
        </div>
      </section>

      <section class="sec">
        <div class="sec-h"><h2>Disabled modules</h2><span class="rule"></span></div>
        <div class="disabled">${disabled || "<span>none</span>"}</div>
      </section>
    </main>
  </div>

  <div class="modal" id="gdmModal" hidden>
    <div class="modal-backdrop" onclick="__gdmCloseDoc()"></div>
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="Document viewer">
      <div class="modal-head">
        <span class="modal-title" id="gdmModalTitle"></span>
        <div class="modal-actions">
          <a class="modal-raw" id="gdmModalRaw" href="#" title="Open the raw file">raw ↗</a>
          <button class="modal-x" type="button" onclick="__gdmCloseDoc()" aria-label="Close">✕</button>
        </div>
      </div>
      <div class="modal-body markdown" id="gdmModalBody"></div>
    </div>
  </div>
  <style>
    .modal[hidden] { display:none; }
    .modal { position:fixed; inset:0; z-index:50; display:grid; place-items:center; padding:24px; }
    .modal-backdrop { position:absolute; inset:0; background:rgba(4,8,14,.62); }
    .modal-card { position:relative; width:min(820px,100%); max-height:86vh; display:flex; flex-direction:column; background:var(--panel); border:1px solid var(--line); border-radius:16px; box-shadow:0 24px 60px -20px rgba(0,0,0,.6); overflow:hidden; }
    .modal-head { display:flex; align-items:center; gap:12px; padding:13px 18px; border-bottom:1px solid var(--line); background:var(--panel2); }
    .modal-title { font-weight:700; font-size:13px; flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-family:ui-monospace,Menlo,monospace; color:var(--muted); }
    .modal-actions { display:flex; align-items:center; gap:9px; }
    .modal-raw { font-size:12px; color:var(--muted); text-decoration:none; border:1px solid var(--line); padding:4px 9px; border-radius:8px; }
    .modal-raw:hover { color:var(--ink); }
    .modal-x { cursor:pointer; background:none; border:1px solid var(--line); color:var(--muted); width:28px; height:28px; border-radius:8px; font-size:12px; }
    .modal-x:hover { color:var(--ink); }
    .modal-body { padding:22px 26px; overflow:auto; }
    .markdown { font-size:14px; line-height:1.65; color:var(--ink); }
    .markdown > *:first-child { margin-top:0; }
    .markdown h1 { font-size:20px; margin:.3em 0 .5em; }
    .markdown h2 { font-size:16px; margin:1.3em 0 .5em; padding-bottom:.3em; border-bottom:1px solid var(--line); }
    .markdown h3 { font-size:13px; margin:1.1em 0 .4em; color:var(--muted); text-transform:uppercase; letter-spacing:.4px; }
    .markdown p { margin:.6em 0; color:var(--muted); }
    .markdown ul, .markdown ol { margin:.5em 0; padding-left:1.4em; color:var(--muted); }
    .markdown li { margin:.25em 0; }
    .markdown a { color:var(--accent); text-decoration:none; }
    .markdown a:hover { text-decoration:underline; }
    .markdown code { font-family:ui-monospace,Menlo,monospace; font-size:.88em; background:var(--panel2); border:1px solid var(--line); border-radius:5px; padding:.1em .35em; color:var(--ink); }
    .markdown pre { background:var(--panel2); border:1px solid var(--line); border-radius:10px; padding:12px 14px; overflow:auto; margin:.8em 0; }
    .markdown pre code { background:none; border:0; padding:0; font-size:12px; }
    .markdown strong { color:var(--ink); }
    .markdown blockquote { margin:.6em 0; padding:.3em 0 .3em 12px; border-left:3px solid var(--line); color:var(--faint); }
  </style>
  <script id="gdm-docs" type="application/json">${docsJson}</script>
  <script>
    (function () {
      var root = document.documentElement;
      var KEY = "gdm-theme";
      try {
        var saved = localStorage.getItem(KEY);
        if (saved) { root.setAttribute("data-theme", saved); }
      } catch (e) {}
      window.__gdmToggle = function () {
        var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
        root.setAttribute("data-theme", next);
        try { localStorage.setItem(KEY, next); } catch (e) {}
      };
    })();
    (function () {
      var healthFilter = document.getElementById("gdmHealthFilter");
      function filterHealthRows() {
        var q = (healthFilter && healthFilter.value ? healthFilter.value : "").toLowerCase().trim();
        document.querySelectorAll("#health tr.health-row").forEach(function (row) {
          var haystack = (row.getAttribute("data-search") || row.textContent || "").toLowerCase();
          row.hidden = q.length > 0 && haystack.indexOf(q) === -1;
        });
      }
      if (healthFilter) {
        healthFilter.addEventListener("input", filterHealthRows);
      }
      function cellValue(row, col) {
        var cell = row.children[col];
        var text = cell ? (cell.textContent || "").trim() : "";
        var num = Number(text.replace(/[^0-9.-]/g, ""));
        return Number.isFinite(num) && /[0-9]/.test(text) ? num : text.toLowerCase();
      }
      document.addEventListener("click", function (e) {
        var target = e.target;
        var btn = target && target.closest ? target.closest("[data-sort-col]") : null;
        if (!btn) return;
        var table = btn.closest("table");
        var tbody = table && table.querySelector("tbody");
        if (!tbody) return;
        var col = Number(btn.getAttribute("data-sort-col") || "0");
        var dir = btn.getAttribute("data-sort-dir") === "asc" ? "desc" : "asc";
        table.querySelectorAll("[data-sort-dir]").forEach(function (item) {
          item.removeAttribute("data-sort-dir");
        });
        btn.setAttribute("data-sort-dir", dir);
        var rows = Array.prototype.slice.call(tbody.querySelectorAll("tr"));
        rows.sort(function (a, b) {
          var av = cellValue(a, col);
          var bv = cellValue(b, col);
          var cmp = typeof av === "number" && typeof bv === "number"
            ? av - bv
            : String(av).localeCompare(String(bv));
          return dir === "asc" ? cmp : -cmp;
        });
        rows.forEach(function (row) {
          tbody.appendChild(row);
        });
        filterHealthRows();
      });
    })();
    (function () {
      var docs = {};
      try { docs = JSON.parse(document.getElementById("gdm-docs").textContent || "{}"); } catch (e) {}
      var BT = String.fromCharCode(96);
      var fence = BT + BT + BT;
      var codeRe = new RegExp(BT + "([^" + BT + "]+)" + BT, "g");
      function esc(s) { return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
      function inline(s) {
        return s
          .replace(codeRe, function (_, c) { return "<code>" + esc(c) + "</code>"; })
          .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
          .replace(/\[([^\]]+)\]\(([^)]+)\)/g, function (_, t, u) { return "<a href='" + u + "'>" + t + "</a>"; });
      }
      function render(md) {
        var lines = String(md).replace(/\r\n/g, "\n").split("\n");
        var out = [], inCode = false, list = null;
        function closeList() { if (list) { out.push("</" + list + ">"); list = null; } }
        for (var i = 0; i < lines.length; i++) {
          var ln = lines[i];
          if (ln.slice(0, 3) === fence) {
            if (inCode) { out.push("</code></pre>"); inCode = false; }
            else { closeList(); out.push("<pre><code>"); inCode = true; }
            continue;
          }
          if (inCode) { out.push(esc(ln) + "\n"); continue; }
          var h = ln.match(/^(#{1,3})\s+(.*)$/);
          if (h) { closeList(); var n = h[1].length; out.push("<h" + n + ">" + inline(esc(h[2])) + "</h" + n + ">"); continue; }
          var ul = ln.match(/^\s*[-*]\s+(.*)$/);
          if (ul) { if (list !== "ul") { closeList(); out.push("<ul>"); list = "ul"; } out.push("<li>" + inline(esc(ul[1])) + "</li>"); continue; }
          var ol = ln.match(/^\s*\d+\.\s+(.*)$/);
          if (ol) { if (list !== "ol") { closeList(); out.push("<ol>"); list = "ol"; } out.push("<li>" + inline(esc(ol[1])) + "</li>"); continue; }
          var bq = ln.match(/^>\s?(.*)$/);
          if (bq) { closeList(); out.push("<blockquote>" + inline(esc(bq[1])) + "</blockquote>"); continue; }
          if (ln.trim() === "") { closeList(); continue; }
          closeList(); out.push("<p>" + inline(esc(ln)) + "</p>");
        }
        if (inCode) out.push("</code></pre>");
        closeList();
        return out.join("");
      }
      var modal = document.getElementById("gdmModal");
      var body = document.getElementById("gdmModalBody");
      var titleEl = document.getElementById("gdmModalTitle");
      var rawEl = document.getElementById("gdmModalRaw");
      window.__gdmCloseDoc = function () { modal.hidden = true; };
      function openDoc(href) {
        body.innerHTML = render(docs[href] || "");
        titleEl.textContent = href;
        rawEl.setAttribute("href", href);
        modal.hidden = false;
        body.scrollTop = 0;
      }
      document.addEventListener("click", function (e) {
        var a = e.target.closest ? e.target.closest("a") : null;
        if (!a) return;
        var href = a.getAttribute("href");
        if (href && Object.prototype.hasOwnProperty.call(docs, href)) { e.preventDefault(); openDoc(href); }
      });
      document.addEventListener("keydown", function (e) { if (e.key === "Escape") { modal.hidden = true; } });
    })();
  </script>
</body>
</html>
`;
}
/* eslint-enable no-useless-escape */

type DashboardAttentionItem = {
  tone: "good" | "warn" | "bad";
  title: string;
  detail: string;
  command: string;
};

function buildDashboardAttention({
  enableGdgraph,
  enableGdskills,
  enableGdwiki,
  enableHealth,
  enableMemory,
  enableTesting,
  graph,
  health,
  memoryEntries,
  testing,
  wikiPages,
}: {
  enableGdgraph: boolean;
  enableGdskills: boolean;
  enableGdwiki: boolean;
  enableHealth: boolean;
  enableMemory: boolean;
  enableTesting: boolean;
  graph: MetaprojectDashboardData["graph"] | undefined;
  health: MetaprojectDashboardData["health"] | undefined;
  memoryEntries: Array<{ title: string; href: string; group: string; content?: string }>;
  testing: MetaprojectDashboardData["testing"] | undefined;
  wikiPages: Array<{ title: string; href: string; group: string; content?: string }>;
}): DashboardAttentionItem[] {
  const items: DashboardAttentionItem[] = [];

  if (enableHealth && !health) {
    items.push({
      tone: "warn",
      title: "Code Health report is missing",
      detail: "Quality gates and file scores are unavailable until a health report is generated.",
      command: "keryx health run",
    });
  } else if (health && (health.status === "fail" || health.p0 > 0)) {
    items.push({
      tone: "bad",
      title: "Code Health gate is failing",
      detail: `${health.p0} P0 finding(s), ${health.findings} finding(s) total. Resolve blockers before trusting the project score.`,
      command: "keryx health explain <file>",
    });
  } else if (health && (health.status === "warn" || health.findings > 0)) {
    items.push({
      tone: "warn",
      title: "Code Health has active findings",
      detail: `Score ${health.score} still has ${health.findings} finding(s). Review top files and sources.`,
      command: "keryx health status",
    });
  }

  const missingRequired = health?.sources.filter((source) => source.required && source.status === "missing") ?? [];
  if (missingRequired.length > 0) {
    items.push({
      tone: "bad",
      title: "Required health source is missing",
      detail: `Missing: ${missingRequired.map((source) => source.source).join(", ")}.`,
      command: "keryx health sources",
    });
  }

  if (enableGdgraph && !graph) {
    items.push({
      tone: "warn",
      title: "Graph storage is missing",
      detail: "Project navigation and affected-context queries need a built graph.",
      command: "keryx gdgraph build",
    });
  } else if (graph && graph.unresolved > 0) {
    items.push({
      tone: "warn",
      title: "Graph has unresolved imports",
      detail: `${graph.unresolved} unresolved edge(s) can reduce affected-context precision.`,
      command: "keryx gdgraph query orphans",
    });
  }

  if (enableTesting && !testing) {
    items.push({
      tone: "warn",
      title: "Testing context is missing",
      detail: "Agents need the testing context before creating or changing tests.",
      command: "keryx test analyze",
    });
  } else if (testing && (testing.failures ?? 0) > 0) {
    items.push({
      tone: "bad",
      title: "Latest test report has failures",
      detail: `${testing.failures} failing test(s) in the normalized testing report.`,
      command: "keryx test report",
    });
  }

  if (enableGdwiki && wikiPages.length === 0) {
    items.push({
      tone: "warn",
      title: "Wiki has no curated pages",
      detail: "Generate draft knowledge pages so agents can use architecture and domain context before broad code reads.",
      command: "keryx wiki collect",
    });
  }

  if (enableMemory && memoryEntries.length === 0) {
    items.push({
      tone: "warn",
      title: "Memory has no accepted lessons",
      detail: "Long-lived project lessons and decisions are not yet available to agents.",
      command: "keryx memory ingest --from-health .metaproject/data/health/artifacts/latest.json",
    });
  }

  if (!enableGdskills) {
    items.push({
      tone: "warn",
      title: "gdskills is disabled",
      detail: "Project-local working skills and orchestrators are not installed for agents.",
      command: "keryx modules enable gdskills",
    });
  }

  if (items.length === 0) {
    items.push({
      tone: "good",
      title: "Visible signals look current",
      detail: "Enabled modules have dashboard data and no blocking attention signals were detected.",
      command: "keryx status",
    });
  }

  return items.slice(0, 8);
}

function healthRecommendedActions(
  health: NonNullable<MetaprojectDashboardData["health"]>,
): Array<{ tone: string; title: string; detail: string; command: string }> {
  const actions: Array<{ tone: string; title: string; detail: string; command: string }> = [];
  const topScope = health.scopes[0];
  const topFile = health.files[0];
  const tests = health.sources.find((source) => source.source === "tests");
  const coverage = health.sources.find((source) => source.source === "coverage");

  if (health.p0 > 0) {
    actions.push({
      tone: "bad",
      title: "Fix P0 blockers first",
      detail: `${health.p0} blocker finding(s) are present. Gate is expected to fail until these are resolved.`,
      command: topFile ? `keryx health explain ${topFile.name}` : "keryx health run",
    });
  } else if (health.p1 > 0) {
    actions.push({
      tone: "warn",
      title: "Clear high-priority P1 findings",
      detail: `${health.p1} high-priority finding(s) remain. They may not fail the gate by default, but should be handled before expanding scope.`,
      command: topFile ? `keryx health explain ${topFile.name}` : "keryx health status",
    });
  }

  if (health.p2 > 0 && topScope) {
    actions.push({
      tone: "warn",
      title: `Reduce complexity in ${topScope.name}`,
      detail: `${topScope.findings} finding(s), risk ${topScope.risk}. Start with the top files table and split branch-heavy functions into smaller helpers.`,
      command: `keryx health explain ${topScope.name}`,
    });
  }

  if (topFile) {
    actions.push({
      tone: topFile.risk >= 50 ? "bad" : "warn",
      title: "Inspect the highest-risk file",
      detail: `${topFile.name} has ${topFile.findings} finding(s), risk ${topFile.risk}, max complexity ${topFile.complexity ?? "-"}.`,
      command: `keryx health explain ${topFile.name}`,
    });
  }

  if (tests && tests.status === "missing") {
    actions.push({
      tone: "warn",
      title: "Connect testing evidence",
      detail: "The health report did not import or run a compatible testing report, so the score does not prove tests are green.",
      command: "keryx test run && keryx health run",
    });
  }

  if (coverage && coverage.status === "missing") {
    actions.push({
      tone: "warn",
      title: "Connect coverage evidence",
      detail: "Coverage is missing, so the score does not reflect test coverage risk.",
      command: "keryx health sources",
    });
  }

  return actions.slice(0, 5);
}

function metricBadge(value: number | string, tone: string): string {
  return `<span class="metric ${tone}">${escapeHtml(String(value))}</span>`;
}

function healthTone(health: NonNullable<MetaprojectDashboardData["health"]>): string {
  if (health.status === "fail" || health.p0 > 0) {
    return "bad";
  }
  if (health.status === "warn" || health.p1 > 0 || health.findings > 0) {
    return "warn";
  }
  return scoreTone(health.score);
}

function scoreTone(score: number | string | undefined): string {
  if (typeof score !== "number") {
    return "";
  }
  if (score < 60) {
    return "bad";
  }
  if (score < 90) {
    return "warn";
  }
  return "good";
}

function riskTone(risk: number | string | undefined): string {
  if (typeof risk !== "number") {
    return "";
  }
  if (risk >= 50) {
    return "bad";
  }
  if (risk > 0) {
    return "warn";
  }
  return "good";
}

function complexityTone(complexity: number | string | undefined): string {
  if (typeof complexity !== "number") {
    return "";
  }
  if (complexity > 20) {
    return "bad";
  }
  if (complexity > 10) {
    return "warn";
  }
  return "good";
}

function sourceTone(status: string, required: boolean): string {
  if (status === "available" || status === "skipped") {
    return status === "available" ? "good" : "";
  }
  if (status === "missing" && required) {
    return "bad";
  }
  if (status === "missing") {
    return "warn";
  }
  return "";
}

function healthQualitySummary(health: NonNullable<MetaprojectDashboardData["health"]>): string {
  if (health.status === "fail" || health.p0 > 0) {
    return `Gate is failing: ${health.p0} P0 finding(s), ${health.findings} finding(s) total. Treat the score as blocked until P0 items are resolved.`;
  }
  if (health.findings > 0) {
    return `Score ${health.score} still has ${health.findings} finding(s). The dashboard colors this as warning so high scores do not hide active quality debt.`;
  }
  if (health.status === "warn") {
    return `Gate is warning. Check missing optional sources, regressions, and source rows before trusting the score.`;
  }
  return `No active findings in the latest normalized report. Keep coverage and complexity sources connected to avoid a falsely optimistic score.`;
}

/**
 * The body of a team entrypoint (`AGENTS.md`, `CLAUDE.md`) keryx creates when
 * it is missing. Only a runtime whose `agentEntrypoints.root` entry is
 * `scope: "shared"` gets one (`ensureDefaultAgentEntrypoints`); under the
 * default local scope keryx never creates a tracked entrypoint, and the block
 * goes to `CLAUDE.local.md` / `AGENTS.override.md` instead
 * (`src/rules/entrypoint-writers.ts`).
 */
export function renderAgentEntrypoint({ source }: { source: string }): string {
  return `# ${source.replace(/\.md$/i, "")} Instructions

${renderProjectMetaprojectReferenceBlock({ enableTasks: true })}
`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderMetaprojectGitignoreBlock(): string {
  return renderGeneratedGitignoreBlock();
}

export function renderProjectRulesReadme(): string {
  return `# Project Rules

This directory holds imported entrypoint rules and the rule layers keryx installs. Do not treat
them the same way.

## Imported entrypoint rules (this directory)

The \`.md\` files here (e.g. \`agents-md.md\`, \`claude-md.md\`) are repository-level instructions
imported from root agent entrypoints such as \`AGENTS.md\` or \`CLAUDE.md\`.

- treat files here as high-priority agent-readable mirrors of root instructions;
- update the root entrypoint first when changing project-wide instructions;
- rerun \`keryx rules sync\`, \`keryx init\`, or \`keryx update\` to resync imported rule files.

## Rule layers keryx installs

| Folder | Holds |
|---|---|
| \`process/\` | Agent conduct (mandatory for every agent) and engineering procedures |
| \`core/\` | Language-neutral coding principles |
| \`stacks/<pack>/\` | Language and framework rules from the stack packs this project uses |
| \`activity/\` | How to apply the layers above when implementing, testing or reviewing |
| \`project/\` | This project's own rules; \`project/<layer>/<name>.mdc\` is read in place of keryx's \`<layer>/<name>.mdc\` |

\`process/agent-conduct.mdc\` is installed for every project. The other layers come with the
skills module. A layer the installed keryx version does not ship yet has no folder.

## Core rule library (\`core/*.mdc\`)

\`core/*.mdc\` (and every procedure under \`process/\`) is an on-demand rule library, not something loaded automatically. A rule file is
read only when a skill or \`routing.md\` cites it by path.

- \`alwaysApply\` and \`globs\` in each rule's frontmatter are Cursor-format metadata for Cursor's
  own auto-attach behavior; keryx itself does not read or act on either field;
- a stack-specific rule lives in its stack pack, under \`stacks/<pack>/\` (e.g.
  \`stacks/nestjs/nestjs-dto.mdc\`, \`stacks/mobx/mobx-store-template.mdc\`); \`keryx init\` and
  \`keryx update\` install a pack's rules when stack detection finds the pack's stack, together
  with the packs it extends (\`mobx\` brings \`react\`, which brings \`ts-js-node\`).

## Updates

- the bundled tree (\`src/gdskills/bundled/rules/<layer>/\`) is the source of truth — \`core/\`,
  \`process/\` and \`activity/\` here are installed mirrors, and \`keryx init\`/\`keryx update\`
  overwrite them wholesale on install; put your own changes in \`project/\`;
- a rule retired from the bundled tree is removed from here too when it is an unmodified shipped
  copy; otherwise it is kept (with a warning that says why — edited, not a regular file, oversized,
  or unreadable/unremovable), since discarding it silently could lose your changes or hide a
  filesystem problem;
- a rule that moved from \`core/\` to another layer is installed at its new path, and its old
  \`core/\` copy is removed the same way once the new path is in place: an unmodified shipped copy
  goes, an edited one stays and the warning names the new path to carry your edits to; a rule
  that moved to a stack pack this project's stack does not select no longer applies here, so its
  unmodified \`core/\` copy goes without a new path.
- a project override of a moved rule follows it: \`project/core/<name>.mdc\` is moved to
  \`project/<layer>/<name>.mdc\`, the slot read now; when both exist, the old one is kept and reported.
`;
}

export function renderImportedAgentRules({
  source,
  content,
}: {
  source: string;
  content: string;
}): string {
  const body = extractAgentRuleBody(content);
  const normalizedBody =
    body.length > 0 && !isHeadingOnlyBody(body)
      ? body
      : `This root entrypoint delegates agent routing to \`.metaproject/index.md\`.

Read \`.metaproject/index.md\` first, then follow the high-priority rules, skills, and module references listed there.`;

  return `---
type: agent-entrypoint-rule
priority: high
source: ${JSON.stringify(source)}
version: "1.0.0"
generated_by: keryx
---

# Imported Rules: ${source}

Source: \`${source}\`
Priority: \`high\`
Version: \`1.0.0\`

This file is generated from the repository root agent entrypoint. Edit \`${source}\`, then rerun \`keryx rules sync\`.

---

${normalizedBody}
`;
}

// After the managed `<!-- keryx:index -->` block is stripped, a root
// entrypoint created by `renderAgentEntrypoint` (or otherwise trimmed down to
// just its heading) leaves behind nothing but a leading H1 like
// `# AGENTS.md Instructions`. That text is non-empty, so a plain
// `body.length > 0` check treats it as real content and skips the fallback —
// the mirror in `.metaproject/rules/` then ships as a bare heading instead of
// pointing readers at `.metaproject/index.md`. This checks whether anything
// survives once that leading heading line is also removed.
function isHeadingOnlyBody(body: string): boolean {
  return body.replace(/^#[^\n]*\n?/, "").trim().length === 0;
}

// The imported rule mirrors a TEAM file. Under local scope that file carries
// no managed block (keryx writes it to `CLAUDE.local.md` / `AGENTS.override.md`
// and never imports those), so there is nothing to strip; the strip matters for
// a `scope: "shared"` team file, which keeps the block, and for a team file
// whose block `keryx update` has not moved out yet.
function extractAgentRuleBody(content: string): string {
  return stripClaudeOnlySection(extractManagedBody(content));
}

// The mirror in `.metaproject/rules/` is loaded by every agent, but a section
// titled "Claude-only rules" is by contract meant for Claude sessions alone
// (Claude reads its own entrypoint directly), so it is not mirrored.
function stripClaudeOnlySection(body: string): string {
  const lines = body.split("\n");
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    if (/^##\s+Claude-only rules\s*$/i.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping && /^#{1,2}\s/.test(line)) {
      skipping = false;
    }
    if (!skipping) out.push(line);
  }
  return out.join("\n").trim();
}

function extractManagedBody(content: string): string {
  const marker = "<!-- keryx:index -->";
  const endMarker = "<!-- /keryx:index -->";
  const markerIndex = content.indexOf(marker);
  if (markerIndex < 0) {
    return content.trim();
  }
  const endMarkerIndex = content.indexOf(endMarker, markerIndex + marker.length);
  if (endMarkerIndex >= 0) {
    const before = content.slice(0, markerIndex);
    const after = content.slice(endMarkerIndex + endMarker.length);
    return `${before}\n${after}`.trim();
  }
  const body = content.slice(0, markerIndex);
  return body.trim();
}

export function renderProjectRulesSkillReadme({
  sources,
}: {
  sources: string[];
}): string {
  const sourceList =
    sources.length > 0
      ? sources.map((source) => `- \`${source}\``).join("\n")
      : "- No root agent entrypoint was found during init.";

  return `# project-rules Skill

Use this skill before planning, implementing, or reviewing work in this repository.

## Sources

${sourceList}

## Workflow

1. Start from \`.metaproject/index.md\`.
2. Treat imported files in \`.metaproject/rules/\` as high-priority rules.
3. Apply those rules before module-specific guidance.
4. If root instructions changed, rerun \`keryx rules sync\` to refresh this mirror.
`;
}

export function renderMetaprojectReadme({
  enableGdgraph,
  enableGdctx,
  enableGdwiki,
  enableGdskills,
  enableHealth,
  enableTesting,
  enableMemory,
  enableTasks,
  enableSecurity = false,
}: {
  enableGdgraph: boolean;
  enableGdctx: boolean;
  enableGdwiki: boolean;
  enableGdskills: boolean;
  enableHealth: boolean;
  enableTesting: boolean;
  enableMemory: boolean;
  enableTasks: boolean;
  enableSecurity?: boolean;
}): string {
  const moduleItems = [
    enableGdgraph ? "- `gdgraph`: code graph and affected context." : "",
    enableGdctx
      ? "- `gdctx`: compact command/search/read output and raw output archive."
      : "",
    enableGdwiki
      ? "- `gdwiki`: local project knowledge base from business logic to implementation."
      : "",
    enableGdskills
      ? "- `gdskills`: project-local bundled working skills, orchestration, review, and project-skill lifecycle."
      : "",
    enableHealth
      ? "- `health`: code quality aggregation, scoring, and quality gate."
      : "",
    enableTesting
      ? "- `testing`: test context, related tests, and normalized test reports."
      : "",
    enableMemory
      ? "- `memory`: long-lived lessons, decisions, constraints, and known mistakes."
      : "",
    enableTasks
      ? "- `tasks`: agent-first flow lifecycle with frozen acceptance criteria and PR gates."
      : "",
    enableSecurity
      ? "- `security`: policy-based scanning, redaction, guardrails, and audit reports for agent inputs/outputs and artifacts."
      : "",
  ].filter(Boolean);
  const modules = moduleItems.length > 0
    ? moduleItems.join("\n")
    : "- No modules enabled yet.";

  const commands = [
    "keryx status",
    ...(enableGdgraph
      ? ["keryx gdgraph build", 'keryx gdgraph find "module pipelines"']
      : []),
    ...(enableGdctx ? ["keryx ctx status", "keryx ctx diff"] : []),
    ...(enableGdwiki ? ["keryx wiki status", "keryx wiki collect", "keryx wiki index"] : []),
    ...(enableGdskills
      ? [
          "keryx skills status",
          "keryx skills catalog --profile recommended",
          "keryx skills install --profile recommended",
        ]
      : []),
    ...(enableHealth ? ["keryx health run", "keryx health gate"] : []),
    ...(enableTesting ? ["keryx test analyze", "keryx test run --changed"] : []),
    ...(enableMemory ? ["keryx memory index", 'keryx memory search "project decisions"'] : []),
    ...(enableTasks ? ["keryx flow list", 'keryx flow init --title "..."'] : []),
    ...(enableSecurity ? ["keryx security status", "keryx security scan <path>"] : []),
  ];

  return `# Project Metaproject

This folder contains local Metaproject configuration, tools, generated data, and agent instructions.

## Installed Modules

${modules}

## Common Commands

\`\`\`bash
${commands.join("\n")}
\`\`\`

## Editing Policy

- Edit module manifests and skills manually when needed.
- Do not manually edit generated files under \`data/*/storage\`.
- Regenerate artifacts with CLI commands.
`;
}

export function renderMetaprojectCoreReadme(): string {
  return `# Metaproject Core

This folder is reserved for local service scripts, module adapters, and generated tool scaffolds installed by \`keryx init\`.

Runtime rule:

- \`core/\` contains executable/service logic.
- \`data/\` contains generated output for agents.
- user-authored module guidance belongs in \`modules/\` and \`skills/\`.
`;
}

export function renderHooksReadme(): string {
  return `# Metaproject Hooks

Hooks are local project scripts executed by selected \`keryx\` lifecycle commands.

Git hooks are installed as marked managed blocks:

\`\`\`sh
# keryx:<hook-id>:begin
...
# keryx:<hook-id>:end
\`\`\`

\`keryx update --hooks\` replaces only those managed blocks. Existing user
content, Husky wrappers, Lefthook dispatchers, lint-staged calls, and other
project-owned hook lines are preserved.

## git post-commit gdgraph hook

When enabled during \`keryx init\`, the Git \`post-commit\` hook detects commits that touched files relevant to the graph and rebuilds the graph by running \`keryx gdgraph build\`.

Purpose:

- keep the graph in step with the committed file set, so the next agent question is not answered from the previous one;
- avoid broad raw file search caused by a graph that silently predates the commit.

Behaviour:

- runs only inside a work tree, and only when the commit touched a graph-relevant path;
- resolves \`keryx\` from PATH, then \`$HOME/.local/bin/keryx\`; if neither exists it prints the manual command and returns;
- builds in the background, one build at a time per checkout: the commit does not wait, and until the build finishes the graph answers from the previous one;
- never blocks or fails the commit: a failed background build is reported by the next graph-relevant commit, and its output is in \`keryx-gdgraph-build.log\` in the git directory;
- \`KERYX_GDGRAPH_HOOK_REBUILD=wait\` builds before the commit returns, \`KERYX_GDGRAPH_HOOK_REBUILD=0\` only prints a reminder.

This hook mutates \`.metaproject\` after the commit is written. In a project that versions
\`data/gdgraph/artifacts/\`, expect \`summary.md\` and \`module-map.json\` to be modified in the
working tree after a graph-relevant commit — commit them separately, or opt out.

## git post-commit gdskills hook

When enabled during \`keryx init\`, the Git \`post-commit\` hook runs lightweight project-skill verification after relevant project or Metaproject context changes.

Purpose:

- keep generated project-skills from silently drifting after code/wiki/rule changes;
- run non-mutating dry-run verification and report failures without changing files;
- write verification reports only during explicit \`keryx skills verify\` runs or orchestrator-controlled checks;
- keep the hook local, optional and non-blocking.

## git post-commit health hook

When enabled during \`keryx init\`, the Git \`post-commit\` hook detects relevant source/config changes and prints the explicit Code Health refresh command.

Purpose:

- keep Code Health refresh visible close to the commit that may affect it;
- avoid writing health reports after commit, which leaves the worktree dirty;
- avoid heavy sources in hooks: tests, audit, coverage and external providers stay manual or orchestrator-controlled.

## git post-commit testing hook

When enabled during \`keryx init\`, the Git \`post-commit\` hook detects relevant source, test, config or documentation changes and prints the explicit testing refresh command.

Purpose:

- keep test-context staleness visible without mutating versioned files after commit;
- stay non-blocking and avoid running analyzers or heavy suites on every commit;
- give agents fresh context before test generation or debugging.

## git post-commit dashboard hook

When any Metaproject post-commit hook is enabled, a lightweight dashboard hook reminds the user to rebuild the dashboard after Metaproject-facing changes.

Purpose:

- keep \`.metaproject/index.md\` and \`.metaproject/keryx-dashboard.html\` aligned through explicit \`keryx update\` or \`keryx dashboard build\`;
- recover missing \`.metaproject/metaproject.json\` for older initialized projects;
- avoid mutating service files after commit, especially from stale global CLI installations.

## git pre-push testing hook

When enabled during \`keryx init\`, the Git \`pre-push\` hook runs changed-scope tests and blocks the push on failure.

Purpose:

- catch focused test failures before remote publication;
- use Testing Module related-test selection instead of always running the whole suite;
- keep blocking behavior explicit and opt-in.

## post-update.d

Executable files in \`post-update.d/\` run only when \`keryx update --hooks\` is requested.

Rules:

- keep hooks idempotent;
- keep hooks project-local;
- do not require network access unless the hook clearly documents it;
- use generated data under \`.metaproject/data\` for outputs.
`;
}

export function renderGdgraphPostCommitHook(): string {
  return `keryx_gdgraph_post_commit() {
  # Rebuild the code graph after a graph-relevant commit, so the next agent
  # question is answered from the committed file set instead of the previous one.
  # Mutating by design: it rewrites graph storage and artifacts, which in a
  # project that versions data/gdgraph/artifacts leaves them modified after the
  # commit. The build runs in the background, so the commit does not wait for it.
  # KERYX_GDGRAPH_HOOK_REBUILD=wait builds before the commit returns, and
  # KERYX_GDGRAPH_HOOK_REBUILD=0 only prints a reminder.
  # Never blocks: every path returns 0, including a failed build.

  if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    return 0
  fi

  changed_files="$(git diff-tree --no-commit-id --name-only -r --root HEAD 2>/dev/null || true)"
  if [ -z "$changed_files" ]; then
    return 0
  fi

  # Two questions, because the graph is fed by two different things.
  #
  # The second one is here because the first one alone was wrong. It lists
  # directory prefixes — src/, lib/, app/ and so on — while the builder indexes
  # any source file anywhere except the directories it never walks. Everything
  # in between was indexed AND undetected: a commit to \`vscode-extension/src/\`,
  # to a source file at the repository root, or to any directory not on the
  # list left the graph stale and printed NOTHING. Every other path in this
  # function says something when the graph may be stale; that one returned 0 in
  # silence, which is the failure this hook exists to end.
  #
  # The prefix list is kept rather than replaced, so nothing that rebuilt
  # before stops rebuilding: it covers paths that change how the graph resolves
  # without being indexed themselves, such as docs/ and the metaproject rules.
  # The extension test only widens.
  #
  # The exclusion mirrors IGNORE_DIRS in src/gdgraph/build.ts. It has to: a
  # rebuild triggered by a file the builder never reads is a rebuild that
  # cannot change the answer, and every dependency bump would pay for it.
  if printf '%s\\n' "$changed_files" | grep -E '(^src/|^lib/|^app/|^packages/|^services/|^scripts/|^docs/|^\\.metaproject/(modules|skills|rules)/|package\\.json$|tsconfig.*\\.json$|bun\\.lockb?$|pnpm-lock\\.yaml$|yarn\\.lock$|package-lock\\.json$)' >/dev/null 2>&1; then
    :
  elif printf '%s\\n' "$changed_files" \\
    | grep -E '\\.(ts|tsx|js|jsx|java|py)$' \\
    | grep -Ev '(^|/)(\\.git|\\.claude|\\.metaproject|node_modules|\\.cache|\\.docusaurus|\\.next|\\.turbo|dist|build|coverage|generated|out|public|storybook-static)/' \\
      >/dev/null 2>&1; then
    :
  else
    return 0
  fi

  if [ "\${KERYX_GDGRAPH_HOOK_REBUILD:-1}" = "0" ]; then
    echo "keryx post-commit: gdgraph rebuild disabled (KERYX_GDGRAPH_HOOK_REBUILD=0); graph may be stale, run 'keryx gdgraph build'"
    return 0
  fi

  gdm=""
  if command -v keryx >/dev/null 2>&1; then
    gdm="keryx"
  elif [ -x "$HOME/.local/bin/keryx" ]; then
    gdm="$HOME/.local/bin/keryx"
  else
    echo "keryx post-commit: keryx command not found; graph may be stale, run 'keryx gdgraph build'" >&2
    return 0
  fi

  if [ "\${KERYX_GDGRAPH_HOOK_REBUILD:-1}" != "wait" ]; then
    # In the git directory: per checkout, never committed, and gone with it.
    gdg_state="$(git rev-parse --absolute-git-dir 2>/dev/null)/keryx-gdgraph-build"
    if [ -e "$gdg_state.failed" ]; then
      echo "keryx post-commit: the previous background gdgraph rebuild failed (see $gdg_state.log)" >&2
      rm -f "$gdg_state.failed"
    fi
    # One worker per checkout. A commit made while it builds leaves the pending
    # mark, which the worker reads again after each build AND after it lets the
    # lock go, so the last commit is always built and a rebase of twenty commits
    # does not start twenty builds. A lock whose process is gone is taken over.
    # GIT_INDEX_FILE may name an index that exists only while git commits.
    : > "$gdg_state.pending" 2>/dev/null || true
    nohup sh -c '
      unset GIT_INDEX_FILE
      while [ -e "$2.pending" ]; do
        if ! mkdir "$2.lock" 2>/dev/null; then
          holder="$(cat "$2.lock/pid" 2>/dev/null)"
          if [ -n "$holder" ]; then
            kill -0 "$holder" 2>/dev/null && exit 0
          elif [ -z "$(find "$2.lock" -prune -mmin +1 2>/dev/null)" ]; then
            exit 0
          fi
          rm -rf "$2.lock"
          mkdir "$2.lock" 2>/dev/null || exit 0
        fi
        echo "$$" > "$2.lock/pid"
        while [ -e "$2.pending" ]; do
          rm -f "$2.pending" "$2.failed"
          "$1" gdgraph build > "$2.log" 2>&1 || : > "$2.failed"
        done
        rm -rf "$2.lock"
      done
    ' keryx-gdgraph-build "$gdm" "$gdg_state" >/dev/null 2>&1 </dev/null &
    echo "keryx post-commit: rebuilding gdgraph in the background; until it finishes the graph answers from the previous build"
    return 0
  fi

  echo "keryx post-commit: rebuilding gdgraph after a graph-relevant commit"
  # Exit 75 is not a failed build: another keryx run (a trigger, or a manual
  # sync/build) held the project's maintenance lock for the whole bounded wait,
  # so this rebuild did not start. Reported as what it is.
  gdm_rc=0
  "$gdm" gdgraph build >/dev/null 2>&1 || gdm_rc=$?
  if [ "$gdm_rc" -eq 0 ]; then
    echo "keryx post-commit: gdgraph rebuilt; versioned graph artifacts may now differ from the commit"
  elif [ "$gdm_rc" -eq 75 ]; then
    echo "keryx post-commit: gdgraph rebuild skipped — another keryx run holds the maintenance lock; run 'keryx gdgraph build' once it finishes" >&2
  else
    echo "keryx post-commit: gdgraph build failed; graph may be stale, run 'keryx gdgraph build'" >&2
  fi

  return 0
}

keryx_gdgraph_post_commit
`;
}

export function renderSecurityPrePushHook(): string {
  return `keryx_security_pre_push() {
  # Run the Metaproject Security guard over the changed/committable content before
  # a push. Blocking is delegated to the CLI, which honors security.config.json
  # mode: 'advisory' (default) always exits 0 (warn, never block);
  # 'enforced'/'ci'/'gateway' exit non-zero on a failing or needs-approval gate
  # (not only a secret or critical finding). This hook never duplicates the
  # mode->action mapping; it only propagates the CLI exit code.

  if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    return 0
  fi

  gdm=""
  if command -v keryx >/dev/null 2>&1; then
    gdm="keryx"
  elif [ -x "$HOME/.local/bin/keryx" ]; then
    gdm="$HOME/.local/bin/keryx"
  else
    echo "keryx pre-push: keryx command not found, skipped security gate" >&2
    return 0
  fi

  # Degrade gracefully on version skew: a keryx on PATH that predates the
  # 'security' command would return "Unknown command" (non-zero) for every file
  # and block every push. Probe once; if security is unsupported, skip the gate
  # with a warning instead of blocking.
  if ! gdm_status="$("$gdm" security status 2>/dev/null)"; then
    echo "keryx pre-push: installed keryx does not support 'security' (update it); skipped security gate" >&2
    return 0
  fi

  # Determine the changed files being pushed. git passes one line per pushed ref
  # on stdin: "<local ref> <local sha> <remote ref> <remote sha>". Scanning that
  # range covers EVERY new commit in the push, so a secret introduced in an
  # earlier commit of a multi-commit first push cannot slip through (the old
  # HEAD-only heuristic under-scanned a first push). Fall back to the tracked
  # push/upstream range only when stdin yields nothing usable.
  changed_files=""
  saw_ref=0
  destination_remote="$1"
  remote_tips="$(git for-each-ref --format='%(objectname)' "refs/remotes/$destination_remote/" 2>/dev/null)"
  while read -r local_ref local_sha remote_ref remote_sha; do
    [ -z "$local_ref" ] && continue
    saw_ref=1
    # Skip deleted refs (local sha all-zero): there is nothing to scan.
    case "$local_sha" in
      *[!0]*) : ;;
      *) continue ;;
    esac
    case "$remote_sha" in
      *[!0]*)
        # Updating an existing remote ref: scan remote..local.
        range_files="$(git diff --name-only --diff-filter=ACMR "$remote_sha".."$local_sha" 2>/dev/null || true)"
        ;;
      *)
        # New ref: scan all commits unique to this push. Use the merge-base with
        # any existing remote as the base, falling back to the empty tree when
        # the branch shares no history with a remote (truly first push).
        remotes=""
        if [ -n "$destination_remote" ]; then
          remotes="$(printf '%s\\n' "$remote_tips" | tr '\\n' ' ')"
        fi
        base=""
        if [ -n "$remotes" ]; then
          base="$(git merge-base "$local_sha" $remotes 2>/dev/null || true)"
        fi
        if [ -z "$base" ]; then
          base="$(git hash-object -t tree /dev/null 2>/dev/null)"
        fi
        range_files="$(git diff --name-only --diff-filter=ACMR "$base".."$local_sha" 2>/dev/null || true)"
        ;;
    esac
    # Avoid rescanning content identical to a known tip on the destination.
    # Keep locally modified inherited files and never trust unrelated remotes.
    # Failed comparisons retain the candidates (conservative fallback).
    # One "git cat-file" reads every candidate at the pushed commit and at each
    # distinct tip. A loop of two diffs and one grep per candidate for every tip
    # took minutes against a remote with hundreds of branches, and its early-exit
    # grep broke the pipe of the printf feeding it.
    if [ -n "$destination_remote" ] && [ -n "$range_files" ] && [ -n "$remote_tips" ]; then
      range_files="$(printf '%s\\n' "$range_files" | LC_ALL=C sort -u)"
      tips="$(printf '%s\\n' "$remote_tips" | LC_ALL=C sort -u)"
      # Asks "<commit>:<path> <n> <L|T>": L for the pushed commit, T for a tip.
      # A path with a blank is not asked about (the query splits there) and a
      # push too large to ask about is not filtered: both stay candidates.
      identical="$(printf '%s\\n%s\\n\\001\\n%s\\n' "$local_sha" "$tips" "$range_files" |
        awk 'sep { file[++n] = $0; next } $0 == "\\001" { sep = 1; next } { tip[++m] = $0 }
          END {
            if (m * n > 2000000) exit
            for (i = 1; i <= m; i++) for (j = 1; j <= n; j++)
              if (file[j] !~ /[ \\t]/) print tip[i] ":" file[j] " " j " " (i == 1 ? "L" : "T")
          }' |
        git cat-file --batch-check='%(objectname) %(rest)' 2>/dev/null |
        awk 'NF != 3 { next }
          $3 == "L" { pushed[$2] = $1; next }
          $3 == "T" && ($2 in pushed) && pushed[$2] == $1 { same[$2] = 1 }
          END { list = ""; for (j in same) list = list " " j; if (list != "") print list " " }')"
      if [ -n "$identical" ]; then
        worktree_changes="$(git diff --name-only --no-renames "$local_sha" -- 2>/dev/null)" || identical=""
      fi
      if [ -n "$identical" ]; then
        range_files="$(printf '%s\\n\\001\\n%s\\n' "$worktree_changes" "$range_files" |
          awk -v drop="$identical" 'sep { n++; if (index(drop, " " n " ") == 0 || ($0 in edited)) print; next }
            $0 == "\\001" { sep = 1; next } { edited[$0] = 1 }')"
      fi
    fi
    if [ -n "$range_files" ]; then
      changed_files="$changed_files
$range_files"
    fi
  done

  # Fall back to the tracked push/upstream range (then HEAD) when stdin was empty
  # (e.g. the hook was invoked manually without ref lines).
  if [ "$saw_ref" -eq 0 ]; then
    range="HEAD"
    push_ref="$(git rev-parse --abbrev-ref --symbolic-full-name '@{push}' 2>/dev/null || true)"
    if [ -n "$push_ref" ]; then
      range="\${push_ref}..HEAD"
    else
      up_ref="$(git rev-parse --abbrev-ref --symbolic-full-name '@{upstream}' 2>/dev/null || true)"
      if [ -n "$up_ref" ]; then
        range="\${up_ref}..HEAD"
      fi
    fi
    changed_files="$(git diff --name-only --diff-filter=ACMR "$range" 2>/dev/null || true)"
    if [ -z "$changed_files" ]; then
      changed_files="$(git diff-tree --no-commit-id --name-only -r --root HEAD 2>/dev/null || true)"
    fi
  fi

  # Deduplicate the changed-file list before scanning.
  changed_files="$(printf '%s\\n' "$changed_files" | sed '/^[[:space:]]*$/d' | sort -u)"
  if [ -z "$changed_files" ]; then
    return 0
  fi

  # One process for the whole list. Starting the CLI once per file cost most of
  # a second each, so a push of a hundred files waited more than a minute.
  # 'security status' names the option when the installed keryx has it; an older
  # one keeps the loop below.
  case "$gdm_status" in
    *"scan --files-from"*)
      scan_list="$(printf '%s\\n' "$changed_files" | while IFS= read -r file; do
        if [ -f "$file" ]; then printf '%s\\n' "$file"; fi
      done)"
      [ -n "$scan_list" ] || return 0
      if ! scan_out="$(printf '%s\\n' "$scan_list" | "$gdm" security scan --files-from - --source trusted-project 2>&1)"; then
        printf '%s\\n' "$scan_out" >&2
        echo "keryx pre-push: security gate failed; push blocked. Resolve the findings, or set security mode to 'advisory' to override." >&2
        return 1
      fi
      if printf '%s\\n' "$scan_out" | grep -Eq 'findings: [1-9]'; then
        echo "keryx pre-push (advisory): security findings; push allowed" >&2
        printf '%s\\n' "$scan_out" >&2
      fi
      return 0
      ;;
  esac

  blocked=0
  old_ifs="$IFS"
  IFS='
'
  for file in $changed_files; do
    IFS="$old_ifs"
    if [ -f "$file" ]; then
      scan_out="$("$gdm" security scan "$file" --source trusted-project 2>&1)"
      scan_code=$?
      if [ "$scan_code" -ne 0 ]; then
        # enforced/ci/gateway mode blocked on this file.
        echo "keryx pre-push: security gate blocked on $file" >&2
        printf '%s\\n' "$scan_out" >&2
        blocked=1
      elif printf '%s\\n' "$scan_out" | grep -Eq 'findings: [1-9]'; then
        # advisory mode: surface findings but allow the push.
        echo "keryx pre-push (advisory): security findings in $file; push allowed" >&2
        printf '%s\\n' "$scan_out" >&2
      fi
    fi
    IFS='
'
  done
  IFS="$old_ifs"

  if [ "$blocked" -ne 0 ]; then
    echo "keryx pre-push: security gate failed; push blocked. Resolve the findings, or set security mode to 'advisory' to override." >&2
    return 1
  fi

  return 0
}

keryx_security_pre_push "$@" || exit $?
`;
}

/* eslint-disable no-useless-escape -- This shell template preserves escapes that must be emitted literally. */
export function renderGdwikiPostCommitHook(): string {
  return `keryx_gdwiki_post_commit() {
  # LWG-9 (flow 226): append ONE line to the freshness queue, then stop.
  #
  # Everything expensive belongs to \`keryx wiki freshness\`. This hook may not
  # build the graph, call a model, or read the queue back.
  #
  # SUBPROCESS COUNT IS THE COST. Measured on Apple-silicon macOS: the hook
  # mechanism costs ~16 ms before the script runs, and each subprocess adds
  # roughly 24 ms. So one \`git log\` carries revision, parent, timestamp and
  # changed paths together, and parsing plus filtering are done with shell
  # built-ins rather than sed/cut/grep. An earlier four-git-call version
  # measured ~121 ms of added commit time.
  #
  # Always returns 0. A failure here must cost one queue entry, never a commit:
  # a missed revision is recoverable with \`--since\`, a refused commit is not.

  entry="$(git log -1 --format='%H%n%P%n%cI' --name-only --root HEAD 2>/dev/null || true)"
  [ -n "$entry" ] || return 0

  rev=""; prev=""; now=""; changed_files=""; quoted=false; n=0
  while IFS= read -r line; do
    n=$((n + 1))
    case "$n" in
      1) rev="$line" ;;
      2) prev="\${line%% *}" ;;
      3) now="$line" ;;
      4) ;;
      *)
        [ -n "$line" ] || continue
        # git renders a path containing a quote, a backslash or a control byte
        # in C-style quoting, and core.quotePath=false does NOT turn that off.
        # Such a line cannot be prefix-matched or embedded verbatim, so the
        # entry is marked truncated and the drain re-reads the revision from
        # git. Found by probe: without this, a commit touching one such path
        # was dropped in silence.
        case "$line" in
          '"'*) quoted=true ;;
        esac
        changed_files="$changed_files$line
"
        ;;
    esac
  done <<KERYX_ENTRY
$entry
KERYX_ENTRY

  [ -n "$rev" ] || return 0
  [ -n "$changed_files" ] || return 0

  # Prefix filter with built-ins only; no grep process.
  relevant=false
  count=0
  for _p in $changed_files; do
    count=$((count + 1))
    case "$_p" in
      src/*|lib/*|app/*|packages/*|services/*|.metaproject/wiki/*) relevant=true ;;
    esac
  done
  if [ "$quoted" = true ]; then
    relevant=true
  fi
  [ "$relevant" = true ] || return 0

  queue_dir=".metaproject/data/wiki"
  queue_file="$queue_dir/${QUEUE_FILE}"
  [ -d "$queue_dir" ] || mkdir -p "$queue_dir" 2>/dev/null || return 0

  # Cap the path list rather than write an unbounded line. A capped or
  # unparseable entry is marked truncated so the drain re-reads that revision
  # from git instead of trusting a partial list.
  truncated=false
  paths_json=""
  if [ "$quoted" = true ] || [ "$count" -gt 200 ]; then
    truncated=true
  else
    # \`printf '%s'\` without a trailing newline: \$changed_files already ends
    # with one, and the extra produced a phantom empty path in every entry.
    # sed also joins the lines, so no second process is needed for that.
    paths_json="$(printf '%s' "$changed_files" | sed -e '/^$/d' -e 's/\\\\/\\\\\\\\/g' -e 's/"/\\\\"/g' -e 's/^/"/' -e 's/$/"/' -e 'H;$!d;x;s/\\n//;s/\\n/,/g' 2>/dev/null || echo '')"
  fi

  # A queue nobody drains must not grow for ever. Over the limit it becomes the
  # one older generation, which the drain reads first; the generation before it
  # is dropped. \`find -size\` counts 512-byte blocks.
  if [ -n "$(find "$queue_file" -size +${QUEUE_MAX_BYTES / 512} 2>/dev/null)" ]; then
    mv -f "$queue_file" "$queue_dir/${QUEUE_ROTATED_FILE}" 2>/dev/null || true
  fi

  {
    printf '{"schemaVersion":1,"event":"post-commit","rev":"%s","recordedAt":"%s"' "$rev" "$now"
    [ -n "$prev" ] && printf ',"previousRev":"%s"' "$prev"
    printf ',"truncated":%s,"paths":[%s]}\\n' "$truncated" "$paths_json"
  } >> "$queue_file" 2>/dev/null || true

  return 0
}

keryx_gdwiki_post_commit
`;
}
/* eslint-enable no-useless-escape */

export function renderMetaprojectDashboardPostCommitHook(): string {
  return `keryx_dashboard_post_commit() {
  # Non-mutating: do not rewrite service files after commit.

  if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    return 0
  fi

  echo "keryx post-commit: dashboard/service files may be stale; run 'keryx update --skip-runtime' or 'keryx dashboard build' explicitly"
  return 0
}

keryx_dashboard_post_commit
`;
}

export function renderGdskillsPostCommitHook(): string {
  return `keryx_gdskills_post_commit() {
  # Verify registered project-skills only when a commit touched relevant files.

  if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    return 0
  fi

  changed_files="$(git diff-tree --no-commit-id --name-only -r --root HEAD 2>/dev/null || true)"
  if [ -z "$changed_files" ]; then
    return 0
  fi

  if ! printf '%s\\n' "$changed_files" | grep -E '(^src/|^lib/|^app/|^packages/|^services/|^docs/|^\\.metaproject/(project-skills|wiki|modules|rules|skills)/|AGENTS\\.md$|CLAUDE\\.md$)' >/dev/null 2>&1; then
    return 0
  fi

  if command -v keryx >/dev/null 2>&1; then
    keryx skills verify --all --dry-run >/dev/null 2>&1 || {
      echo "keryx post-commit: gdskills verification failed" >&2
      return 0
    }
    echo "keryx post-commit: gdskills verified"
    return 0
  fi

  if [ -x "$HOME/.local/bin/keryx" ]; then
    "$HOME/.local/bin/keryx" skills verify --all --dry-run >/dev/null 2>&1 || {
      echo "keryx post-commit: gdskills verification failed" >&2
      return 0
    }
    echo "keryx post-commit: gdskills verified"
    return 0
  fi

  echo "keryx post-commit: keryx command not found, skipped gdskills verification" >&2
  return 0
}

keryx_gdskills_post_commit
`;
}

export function renderHealthPostCommitHook(): string {
  return `keryx_health_post_commit() {
  # Non-mutating: report health staleness after relevant commits.

  if ! git rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    return 0
  fi

  changed_files="$(git diff-tree --no-commit-id --name-only -r --root HEAD 2>/dev/null || true)"
  if [ -z "$changed_files" ]; then
    return 0
  fi

  if ! printf '%s\\n' "$changed_files" | grep -E '(^src/|^lib/|^app/|^packages/|^services/|^scripts/|package\\.json$|tsconfig.*\\.json$|bun\\.lockb?$|pnpm-lock\\.yaml$|yarn\\.lock$|package-lock\\.json$|^\\.metaproject/health\\.config\\.json$)' >/dev/null 2>&1; then
    return 0
  fi

  echo "keryx post-commit: health report may be stale; run 'keryx health run --changed --since HEAD~1 --source typescript,complexity' explicitly"
  return 0
}

keryx_health_post_commit
`;
}

// Flow 281 (gdgraph-template-provenance): this template deliberately does NOT
// grow a `recordProvenance` call, even though its "build" branch is exactly
// the code path that used to leave `.provenance.json` unwritten whenever
// `src/commands/gdgraph.ts`'s `delegateToLocalRunner` handed `build` off to a
// project's copy of this file. Two reasons, together decisive:
//
//   1. Duplication with no shared source of truth. The copied runner only
//      ever gets `GDGRAPH_CORE_SOURCES` (`build.ts`, `query.ts`, `target.ts`,
//      `types.ts`) plus this templated `cli.ts` — never `src/sync/
//      provenance.ts`, which owns HEAD resolution (`gitHead`/`resolveGitHead`,
//      with their unborn-repo / detached-HEAD / git-failure handling) and the
//      provenance file format. Recording provenance here would mean either
//      re-implementing that logic a second time inside a template string (a
//      second copy the AC4 edge cases would need re-proving against), or
//      adding `provenance.ts` to `GDGRAPH_CORE_SOURCES` so the template could
//      import it — which pulls a package-internal module into the
//      intentionally minimal, standalone-invocable copied runner.
//   2. It would not fix a single existing project. This function is a
//      *template* — it only changes what the NEXT `keryx init`/`keryx update`
//      writes to `.metaproject/core/gdgraph/cli.ts`. Every project already
//      scaffolded (which is every project that has ever run `keryx init`,
//      since this file's "build" branch has never called `recordProvenance`)
//      would keep silently skipping provenance until it happened to run
//      `keryx update` — which nothing prompts it to do for this specific gap.
//
// The chosen fix instead lives in `src/commands/gdgraph.ts`'s
// `gdgraphCommand`: it records provenance itself, in the PACKAGE process,
// right after `delegateToLocalRunner` reports the delegated child exited
// successfully. That code ships with the installed keryx binary/package, so
// it takes effect for every scaffolded project — old or new — the next time
// that project's keryx is upgraded, with no `keryx update` (which only
// touches files inside the project's own `.metaproject/`) required at all.
// See the comment on `gdgraphCommand`'s delegation branch for the full
// decision and the third candidate (dropping the delegation for `build`
// entirely) that was also considered and rejected.
export function renderGdgraphCoreCli(): string {
  return `#!/usr/bin/env bun

import { buildGraph } from "./build";
import { getAffected, getCycles, getOrphans, loadGraph } from "./query";

const args = process.argv.slice(2);
const command = args[0];

if (!command || command === "--help" || command === "-h") {
  printHelp();
  process.exit(0);
}

if (command === "build") {
  const result = await buildGraph(process.cwd());
  console.log(\`gdgraph build complete: \${result.nodes} nodes, \${result.edges} edges\`);
  console.log(\`summary: \${result.summaryPath}\`);
  process.exit(0);
}

if (command === "query") {
  const asJson = args.includes("--json");
  const query = args
    .slice(1)
    .filter((arg) => !arg.startsWith("--"))
    .join(" ")
    .trim();
  const graph = await loadGraph(process.cwd());

  if (query === "cycles") {
    const cycles = getCycles(graph);
    if (asJson) {
      console.log(JSON.stringify({ query: "cycles", cycles }, null, 2));
      process.exit(0);
    }
    if (cycles.length === 0) {
      console.log("No cycles found.");
      process.exit(0);
    }
    for (const cycle of cycles) {
      console.log(cycle.join(" -> "));
    }
    process.exit(0);
  }

  if (query === "orphans") {
    const orphans = getOrphans(graph);
    if (asJson) {
      console.log(JSON.stringify({ query: "orphans", orphans }, null, 2));
      process.exit(0);
    }
    if (orphans.length === 0) {
      console.log("No orphan modules found.");
      process.exit(0);
    }
    for (const orphan of orphans) {
      console.log(orphan);
    }
    process.exit(0);
  }

  console.error(\`Unsupported gdgraph query: \${query || "<empty>"}\`);
  console.error("Supported queries: cycles, orphans");
  process.exit(1);
}

if (command === "affected") {
  const asJson = args.includes("--json");
  const target = args.slice(1).find((arg) => !arg.startsWith("--"));
  if (!target) {
    console.error("Usage: keryx gdgraph affected <file> [--json]");
    process.exit(1);
  }

  const graph = await loadGraph(process.cwd());
  const affected = getAffected(graph, target);

  // T19 finding 5 (flow 234 review): a target the graph never indexed (never
  // built, or the path/symbol does not exist) resolves to itself unchanged
  // with an empty blast radius — the same shape as a real, indexed target
  // that legitimately has zero edges. Replicating the membership check
  // locally against the already-loaded graph (same fix as
  // \`src/commands/gdgraph.ts\`'s \`runAffected\` and \`src/mcp/tools.ts\`'s
  // \`gdgraph.affected\`) is the minimal, faithful fix here too.
  const isKnownNode = graph.nodes.some((node) => node.path === affected.target);
  if (!isKnownNode) {
    console.error(
      \`gdgraph: "\${target}" is not a node in the built graph (never indexed, or the \` +
        \`path/symbol does not exist) — this is not the same as an indexed target with \` +
        \`zero edges. Run \\\`keryx gdgraph build\\\` if the file is new, or double-check the path.\`,
    );
    process.exit(1);
  }

  if (asJson) {
    console.log(JSON.stringify(affected, null, 2));
    process.exit(0);
  }

  console.log(\`# Affected context for \${affected.target}\`);
  console.log("");
  console.log("## Dependencies");
  printList(affected.dependencies);
  console.log("");
  console.log("## Dependents");
  printList(affected.dependents);
  process.exit(0);
}

console.error(\`Unknown gdgraph command: \${command}\`);
printHelp();
process.exit(1);

function printHelp(): void {
  console.log(\`keryx gdgraph

Usage:
  keryx gdgraph build
  keryx gdgraph query cycles
  keryx gdgraph query orphans
  keryx gdgraph affected <file>
\`);
}

function printList(items: string[]): void {
  if (items.length === 0) {
    console.log("- none");
    return;
  }

  for (const item of items) {
    console.log(\`- \${item}\`);
  }
}
`;
}

export function renderGdgraphManifest(): string {
  return `# gdgraph

## Purpose

Builds code graph, symbol graph, dependency map, and affected context.

Current MVP builds a file dependency graph plus imported asset nodes. Generated
frontend/static outputs are skipped by default.

## Commands

- \`keryx gdgraph build\`
- \`keryx gdgraph find "<terms>"\` — find files/symbols by concept (seed search)
- \`keryx gdgraph symbol "<name>" [--impact [--depth N]]\` — definition + callers + callees; \`--impact\` = transitive-caller blast radius (symbol layer)
- \`keryx gdgraph path "<A>" "<B>"\` — shortest connection between two files/symbols
- \`keryx gdgraph affected <file-or-symbol>\` — blast radius
- \`keryx gdgraph query cycles | orphans\`
- \`keryx gdgraph symbols <enable|disable|status>\` — opt-in tree-sitter symbol layer

## Freshness & Refresh

The graph is a snapshot of the last \`keryx gdgraph build\`, not a live view of the working tree. A
graph answer computed after the file set moved is wrong, and nothing in the answer says so.

What invalidates it:

- a source file added, deleted, renamed or moved — the node set is stale, and \`find\`/\`orphans\`/
  \`affected\` silently answer from the old one;
- an import added or removed — the edge set is stale, so blast radius under-reports;
- an edit inside a file with unchanged imports — file-level graph unaffected; the opt-in symbol
  layer (\`symbol\`, \`path\` def/call data) IS stale, because signatures and call sites moved.

How staleness is observed:

\`\`\`bash
keryx gdgraph context   # the \`freshness:\` line reads "freshness: working tree clean"
                        # or "freshness: N uncommitted code file(s) may not be reflected"
\`\`\`

That line counts uncommitted code files against \`HEAD\`; it is a heuristic, not a build ledger. It
cannot see committed-but-not-rebuilt changes, so the post-commit hook covers that half.

How it is repaired:

\`\`\`bash
keryx gdgraph build
\`\`\`

Agent rule: do not rebuild per question — the graph is meant to be read many times per build. Do
rebuild before relying on a graph answer when you added, renamed, deleted or moved files in this
session, when the freshness line reports uncommitted code files, or when graph storage is missing.
When you cannot rebuild, say the graph predates your changes instead of quoting it as current.

Automatic refresh: the optional Git \`post-commit\` hook rebuilds the graph after a commit that
touched graph-relevant paths (see \`hooks/README.md\`). It builds in the background, so right after a
commit the graph can still be the previous one: run \`keryx gdgraph build\` when the next answer must
include that commit. \`KERYX_GDGRAPH_HOOK_REBUILD=wait\` makes the commit wait for the build, and
\`KERYX_GDGRAPH_HOOK_REBUILD=0\` turns it back into a printed reminder. In a project that versions
\`data/gdgraph/artifacts/\`, a rebuild leaves those files modified after the commit.

## Data

- \`data/gdgraph/artifacts/summary.md\`
- \`data/gdgraph/artifacts/module-map.json\`
- \`data/gdgraph/storage/nodes.jsonl\`
- \`data/gdgraph/storage/edges.jsonl\`

## Skills

- \`skills/gdgraph/\`

## Frontend Defaults

- skips \`storybook-static\`, \`public\`, \`.docusaurus\`, \`.next\`, \`out\`, \`dist\`, \`build\`, \`coverage\`, and \`generated\`;
- resolves imported CSS, JSON, SVG, handlebars/raw templates, images and fonts as asset nodes;
- reports source files, asset nodes, import resolution, skipped directories, top modules, and unresolved imports by type.
`;
}

export function renderGdgraphCoreReadme(): string {
  return `# gdgraph Core

Local gdgraph service layer installed by \`keryx init\`.

Files:

- \`cli.ts\` - local runner used by \`keryx gdgraph ...\`
- \`build.ts\` - builds file dependency graph
- \`query.ts\` - reads graph storage and answers built-in queries
- \`types.ts\` - local graph schema

Responsibilities:

- build file dependency graph;
- resolve local imported assets as graph asset nodes;
- skip generated/static frontend output by default;
- write graph storage to \`.metaproject/data/gdgraph/storage\`;
- write curated artifacts to \`.metaproject/data/gdgraph/artifacts\`;
- expose service functions for future CLI and MCP commands.
`;
}

export function renderGdgraphSkillReadme(): string {
  return `---
name: gdgraph
description: Use by default for project navigation and file discovery before broad raw search, especially when the user asks where something is, what files are related, what might be affected, or needs implementation, review, refactoring, debugging, architecture, dependency, module relationship, import cycle, or orphan-file context.
---

# gdgraph Skill

Use this skill by default for project navigation and file discovery. The user does not need to explicitly ask for graph usage.

When command output, search results, diff, logs, or large file reads may be long, pair this with \`skills/gdctx/SKILL.md\` so graph narrows the file set and gdctx compresses the output.

Run gdgraph before raw file search when the task involves finding relevant files, understanding project structure, implementation, review, refactoring, debugging, code understanding, impact analysis, architecture, dependencies, or navigation. A "targeted" \`rg\` does not exempt you: any text, symbol, or pattern search over project code is a search step and goes through the routing layer, not a bare \`rg\`/\`grep\`.

Skip gdgraph only when the request is clearly unrelated to project files, asks for a single known file's literal contents, or when gdgraph is unavailable. Skipping gdgraph is NOT permission to run raw \`rg\`: when the graph cannot seed the first hop (unknown symbol, no known file), do the text search with \`keryx ctx rg "<pattern>"\`, then feed the seed file back into \`keryx gdgraph affected <file>\`. Raw \`rg\`/\`grep\` is a last resort only, and only with a stated reason.

## Trigger Examples

- "Добавь обработку ошибки в init."
- "Проверь этот модуль."
- "Почему этот импорт ломается?"
- "Где лучше изменить эту логику?"
- "Где лежит логика инициализации?"
- "Какие файлы связаны с модулем gdgraph?"
- "Найди, где описаны rules/skills."
- "Что затронет изменение этого файла?"
- "Где используется этот модуль?"
- "Как связаны эти части кода?"
- "Есть ли циклы импортов?"
- "С чего начать читать этот модуль?"
- "Проанализируй архитектуру этой области."

## Workflow

1. Check whether \`.metaproject/modules/gdgraph.md\` exists.
2. If the task requires finding relevant project files or understanding relationships, use graph context before any \`rg\` or reading many files. When you do need a text/symbol search, run it as \`keryx ctx rg\`, not raw \`rg\`.
3. Do not rebuild the graph on every user question. Prefer existing graph storage and curated artifacts.
4. Run build when graph storage is missing, when the file set changed since the last build (you added, renamed, deleted or moved files; \`keryx gdgraph context\` reports uncommitted code files), or when the user asks to refresh it. The freshness contract is \`modules/gdgraph.md\` (Freshness & Refresh):

\`\`\`bash
keryx gdgraph build
\`\`\`

5. Choose the graph command:

- Find files/symbols by concept (unknown location — use this instead of a raw \`rg\` for a seed):

\`\`\`bash
keryx gdgraph find "<terms>"
\`\`\`

- Known file path or changed file (blast radius). Accepts a symbol name too:

\`\`\`bash
keryx gdgraph affected <file-or-symbol>
\`\`\`

- Where is a symbol defined / who calls it (needs the symbol layer). Add
  \`--impact [--depth N]\` for the transitive-caller blast radius of a symbol:

\`\`\`bash
keryx gdgraph symbol "<name>"
keryx gdgraph symbol "<name>" --impact
\`\`\`

- How are two files/symbols connected:

\`\`\`bash
keryx gdgraph path "<A>" "<B>"
\`\`\`

- Dependency cycle / orphan questions:

\`\`\`bash
keryx gdgraph query cycles
keryx gdgraph query orphans
\`\`\`

Note: \`gdgraph query\` does NOT do natural-language search — use \`find\`. The
symbol layer (\`symbol\`/\`path\` def+call data) is opt-in: \`keryx gdgraph symbols
enable\` then \`keryx gdgraph build\` (needs the \`web-tree-sitter\` dep + grammars;
degrades to file-level otherwise).

6. Use graph output to select the smallest relevant file set.
7. Read those files directly and verify any conclusion against source code.
8. If gdgraph is unavailable or cannot answer the question, state that graph context is unavailable and continue with targeted search.

## Refresh Policy

The graph answers from the last \`keryx gdgraph build\`, never from the working
tree, and a stale answer looks exactly like a fresh one. Refresh happens through
one of these paths:

- you or the user run \`keryx gdgraph build\` — required before you rely on a graph
  answer after adding, renaming, deleting or moving files in this session, or when
  \`keryx gdgraph context\` ends with \`freshness: N uncommitted code file(s) may not
  be reflected\`;
- the optional Git \`post-commit\` hook rebuilds the graph after a commit that
  touched graph-relevant paths. It resolves \`keryx\` from PATH then
  \`$HOME/.local/bin/keryx\`, never blocks the commit and builds in the background: right after it
  the graph can still be the previous one. \`KERYX_GDGRAPH_HOOK_REBUILD=wait\` makes
  the commit wait, \`KERYX_GDGRAPH_HOOK_REBUILD=0\` turns it into a printed reminder.
  In a project that versions \`data/gdgraph/artifacts/\`, the rebuild leaves those
  files modified after the commit;
- graph storage is missing and the task needs graph context.

If you cannot rebuild, say the graph predates your changes rather than quoting it
as current. The full contract is \`modules/gdgraph.md\` (Freshness & Refresh).

## Always-on orientation (optional)

Graph usage is advisory by default. Unlike a raw \`rg\` (which the gdctx guard can
deterministically re-route), a broad search or deep read is not reliably a
violation — so the enforcement analogue here is AVAILABILITY, not blocking:

\`\`\`bash
keryx orient install-hook [--runtime <id|all>]   # inject graph map + wiki index at turn start
keryx gdgraph context                            # the graph half of that orientation
\`\`\`

The injector adds a compact, freshness-aware code-graph map + wiki index to the
agent's context each turn, so the graph is always in front of you before you
reach for broad search. Supported where the harness has a context-injection hook
(claude, codex, cursor); Windsurf/Zed have none — use their rules/memories.

## Reporting

When answering a non-trivial navigation, debugging, review, or investigation task, include a routing audit. It is not optional; an omitted layer must be justified, not silently skipped:

- \`graph_used\`: commands run, or \`unavailable\`/\`not-relevant\` with the reason;
- \`ctx_used\`: \`keryx ctx\` commands run (search/read/diff), or the reason none were;
- \`raw_rg_used\`: \`yes\`/\`no\` — if \`yes\`, why the routing layer could not cover it.

Graph output is navigation context, not proof. Verify behavior in actual code before making claims.
`;
}

export function renderGdctxManifest(): string {
  return `# gdctx

## Purpose

Runs common project context commands with token-aware filtering and stores raw output separately.

## Commands

- \`keryx ctx status\`
- \`keryx ctx diff\`
- \`keryx ctx rg "<pattern>"\`
- \`keryx ctx read <file>\`
- \`keryx ctx run -- <command...>\`
- \`keryx ctx show latest\`
- \`keryx ctx install-hook\` / \`keryx ctx uninstall-hook\` (opt-in routing guard)

## Data

- \`data/gdctx/artifacts/latest.md\`
- \`data/gdctx/raw/\`

## Config

- \`gdctx.config.json\`

## Skills

- \`skills/gdctx/\`
`;
}

export function renderGdctxConfig(): string {
  return `${JSON.stringify(
    {
      maxOutputLines: 120,
      maxImportantLines: 60,
      maxGroupItems: 12,
      compactHeadLines: 120,
      compactTailLines: 80,
      outlineMaxEntries: 160,
    },
    null,
    2,
  )}\n`;
}

export function renderGdctxCoreReadme(): string {
  return `# gdctx Core

Local gdctx service layer installed by \`keryx init\`.

Responsibilities:

- run project context commands through \`keryx ctx ...\`;
- preserve raw stdout/stderr under \`.metaproject/data/gdctx/raw\`;
- write compact curated summaries under \`.metaproject/data/gdctx/artifacts\`;
- use gdgraph artifacts for narrowing when graph context is available;
- expose a service layer for future CLI and MCP commands.

MVP note: executable gdctx scripts are added after the requirements/spec phase. This directory is reserved now so project-local overrides have a stable location.
`;
}

export function renderGdctxSkillReadme(): string {
  return `---
name: gdctx
description: Use for commands, search, diff, test logs, lint/build output, and large file reads that can produce long output; prefer compact keryx ctx output before loading raw command output into agent context.
---

# gdctx Skill

Use this skill by default when a task needs command output, search results, git diff/status, test logs, lint/build output, or large file reads that may produce more context than the agent should load directly. The user does not need to explicitly ask for gdctx usage.

**Search rule (hard):** any text, symbol, or pattern search over project code goes through \`keryx ctx rg "<pattern>"\`, never a bare \`rg\`/\`grep\`. This holds even for a single "targeted" search and even when you skip gdgraph/gdwiki — \`ctx rg\` compresses the output while raw \`rg\` dumps it into context. Raw \`rg\`/\`grep\` is allowed only as a last resort when \`keryx ctx rg\` is unavailable or demonstrably cannot express the query, and the reason must be stated in the routing audit.

## Workflow

1. Check whether \`.metaproject/modules/gdctx.md\` exists.
2. For potentially long output, prefer \`keryx ctx ...\` over raw shell output by default.
3. For project navigation or file relationship questions, use gdgraph first when available, then use gdctx for compact command/file output.
4. Treat gdctx summaries as navigation context. Verify important claims against source files before editing or reporting.
5. Use raw output only when the compact summary is insufficient.

## Commands

\`\`\`bash
keryx ctx status
keryx ctx diff
keryx ctx rg "<pattern>"
keryx ctx read <file> --mode outline
keryx ctx read <file> --mode compact
keryx ctx run -- <command...>
keryx ctx show latest
\`\`\`

## Enforcement (optional)

The search rule above is advisory by default. To make it a hard gate, install the
routing guard — a pre-shell-execution hook for your agent harness:

\`\`\`bash
keryx ctx install-hook                       # default: claude
keryx ctx install-hook --runtime all         # every supported harness
keryx ctx install-hook --runtime cursor,codex
keryx ctx uninstall-hook [--runtime <id|all>]
\`\`\`

Supported harnesses: \`claude\`, \`codex\`, \`cursor\`, \`windsurf\` (verified),
\`antigravity\`, \`opencode\` (experimental — verify on a live install). Zed has no
scriptable pre-exec hook yet (use its static tool_permissions).

The guard blocks raw \`rg\`/\`grep\`/\`cat\`/\`head\`/\`tail\`/\`git diff|log|show\` (deny +
feedback) and points the agent to the \`keryx ctx\` equivalent. It is routing-only:
any other command passes through, so a generic output-compressing proxy can
coexist. When a raw command is genuinely required, append an escape marker with a
reason: \`rg "<pcre>" # keryx:raw <why>\`. The guard fails open on unparseable input.

## Skip When

- The command output is already tiny and exact raw output is more useful (a single-line status, a one-line command whose result you already know is short).
- The user explicitly asks for literal full file contents.
- \`keryx ctx\` is unavailable.

Note: "the output is already tiny" is a judgement about a specific known command, not a blanket exemption. A code search whose result size is unknown up front is not tiny by default — route it through \`keryx ctx rg\`.

## Reporting

When gdctx is used, mention the commands run and whether raw output was saved. For non-trivial tasks, report \`ctx_used\` and \`raw_rg_used: yes/no\` as part of the routing audit (see the gdgraph skill's Reporting section), justifying any raw \`rg\`/\`grep\`.
`;
}

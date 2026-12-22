// Who could do a step: `code` (a program, no model), `batch` (several in one
// turn) or `ai` (needs the model). Checked-in tables, no model call: keryx
// subcommands by name, everything else by the first rule that matches; a step
// neither covers is `ai`.

export type Verdict = "code" | "batch" | "ai";

export const TEXT_ONLY_STEP = "text only";

interface Rule {
  readonly verdict: Verdict;
  readonly match: RegExp;
}

type Decisions = Readonly<Record<string, Verdict>>;

const decide = (verdict: Verdict, subcommands: readonly string[]): Decisions =>
  Object.fromEntries(subcommands.map((sub) => [sub, verdict]));

/**
 * keryx subcommands, by group. Every `review` and `flow` subcommand has a
 * decision here (a test compares the two lists with the CLI's own table), so a
 * new one cannot fall to a default unnoticed. Other groups list only what is not `ai`.
 */
export const KERYX_VERDICTS: Readonly<Record<string, Decisions>> = {
  review: {
    // A program, no model: state, ledgers, planning, report intake and publishing come from files and the forge.
    ...decide("code", [
      "accounts", "advance", "attach", "blast-radius", "board", "budget", "checkouts", "chunks", "comments",
      "compare-reference", "complete", "confirm-plan", "consolidate", "context-collect", "coverage", "decide-premise",
      "desk-publish", "dispatch-check", "doctor", "estimate", "floor", "import", "ingest", "jev-profile", "layers",
      "learn", "ledger", "lightweight", "loop", "metrics", "mutate", "next", "override-reviewers", "plan", "plan-eval",
      "pr-context", "publish", "readiness", "release", "report-parity", "required", "retry-plan", "reviewers", "reviews",
      "rules", "scope", "severity-audit", "slice", "stack", "start", "state", "status", "tier", "verdict", "verify-run",
      "waive-mutation",
    ]),
    // These call a model or start an agent, some of them only when the Jev integration is configured.
    ...decide("ai", [
      "agents", "bot", "ci-triage", "conform", "desk-run", "jev-comments", "jev-contract", "jev-docs",
      "jev-edit-guard", "jev-risk", "jev-rules", "jev-scenarios", "jev-select", "jev-triage", "run", "watch",
    ]),
  },
  flow: {
    // Records or reports flow state.
    ...decide("code", [
      "ac", "base", "block", "check", "check-complete", "complete", "confirm", "freeze", "implemented", "init", "list",
      "next", "origin", "outcome", "owner", "recover", "renumber", "repair-reviews", "schema", "start", "status", "task",
      "unblock",
    ]),
    // `plan` asks a model to write the plan; `check-ac` can ask Jev.
    ...decide("ai", ["check-ac", "plan"]),
  },
  // Searching the project's indexes: several questions can go in one turn.
  ctx: decide("batch", ["diff", "read", "rg", "show"]),
  gdgraph: decide("batch", ["affected", "context", "find", "path", "query", "repomap", "symbol", "symbols"]),
  wiki: decide("batch", ["ask"]),
  memory: decide("batch", ["search"]),
};

export const VERDICT_RULES: readonly Rule[] = [
  // Version control and the forge: fixed commands with fixed output.
  // Not `gh + script`: what the script does is unknown, so it stays with the model until a person looks.
  { verdict: "code", match: /^(git|gh)( (?!\+)|$)/ },
  // Reads and searches, by tool or by shell program.
  { verdict: "batch", match: /^(Read|Grep|Glob|WebFetch|WebSearch)$/ },
  { verdict: "batch", match: /^sh: (cat|find|grep|head|ls|rg|sed|tail|wc)$/ },
  // Task-list calls: the updates of one moment fit in one turn.
  { verdict: "batch", match: /^(TaskCreate|TaskGet|TaskList|TaskUpdate|TodoWrite|task list update)$/ },
  // Loading tool definitions: all of them can be asked for at once.
  { verdict: "batch", match: /^ToolSearch$/ },
];

export function verdictFor(step: string): Verdict {
  const [, group = "", sub = ""] = /^keryx (\S+) (\S+)$/.exec(step) ?? [];
  if (Object.hasOwn(KERYX_VERDICTS, group)) return KERYX_VERDICTS[group]?.[sub] ?? "ai";
  return VERDICT_RULES.find((rule) => rule.match.test(step))?.verdict ?? "ai";
}

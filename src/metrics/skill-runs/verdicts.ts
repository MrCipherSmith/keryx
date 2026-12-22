// Who could do a step: `code` (a program, no model), `batch` (several in one
// turn) or `ai` (needs the model). One checked-in table, no model call. The
// first rule that matches wins; a step no rule covers is `ai`.

export type Verdict = "code" | "batch" | "ai";

export const TEXT_ONLY_STEP = "text only";

interface Rule {
  readonly verdict: Verdict;
  readonly match: RegExp;
}

export const VERDICT_RULES: readonly Rule[] = [
  // Review bookkeeping: state, ledgers, planning and report intake are computed from files.
  // Subcommands that call a model (run, agents, jev-*, loop, mutate, learn) are not listed.
  {
    verdict: "code",
    match:
      /^keryx review (accounts|advance|attach|blast-radius|board|budget|checkouts|chunks|ci-triage|complete|confirm-plan|consolidate|decide-premise|context-collect|coverage|dispatch-check|doctor|estimate|floor|import|ingest|layers|ledger|next|override-reviewers|plan|pr-context|publish|readiness|release|report-parity|required|retry-plan|reviewers|reviews|rules|scope|slice|stack|start|state|status|tier|verdict|verify-run|waive-mutation)$/,
  },
  // Flow bookkeeping: every subcommand records or reports flow state.
  {
    verdict: "code",
    match:
      /^keryx flow (ac|base|block|check|check-ac|check-complete|complete|confirm|freeze|implemented|init|list|next|origin|outcome|owner|plan|recover|renumber|repair-reviews|schema|start|status|task|unblock)$/,
  },
  // Version control and the forge: fixed commands with fixed output.
  // Not `gh + script`: what the script does is unknown, so it stays with the model until a person looks.
  { verdict: "code", match: /^(git|gh)( (?!\+)|$)/ },
  // Searching the project's indexes: several questions can go in one turn.
  { verdict: "batch", match: /^keryx ctx (diff|read|rg|show)$/ },
  { verdict: "batch", match: /^keryx gdgraph (affected|context|find|path|query|repomap|symbol|symbols)$/ },
  { verdict: "batch", match: /^keryx wiki (ask|search)$/ },
  { verdict: "batch", match: /^keryx memory search$/ },
  // Reads and searches, by tool or by shell program.
  { verdict: "batch", match: /^(Read|Grep|Glob|WebFetch|WebSearch)$/ },
  { verdict: "batch", match: /^sh: (cat|find|grep|head|ls|rg|sed|tail|wc)$/ },
  // Task-list calls: the updates of one moment fit in one turn.
  { verdict: "batch", match: /^(TaskCreate|TaskGet|TaskList|TaskUpdate|TodoWrite|task list update)$/ },
  // Loading tool definitions: all of them can be asked for at once.
  { verdict: "batch", match: /^ToolSearch$/ },
];

export function verdictFor(step: string): Verdict {
  return VERDICT_RULES.find((rule) => rule.match.test(step))?.verdict ?? "ai";
}

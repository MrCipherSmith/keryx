import type { ActionResult, FlowCard, FlowJournalEntry } from "../platform/commands";

export interface GateView {
  name?: string;
  status?: string;
  detail?: string;
}

interface CompletionReadiness {
  passed: boolean;
  updatedAt: string;
  checkedAt: string;
  transition: { allowed: boolean; detail: string };
  merge: { detail: string };
  gates: GateView[];
}

export function readCompletionReadiness(result: ActionResult): CompletionReadiness {
  let check: Partial<CompletionReadiness> & { error?: { message?: string } };
  try {
    check = JSON.parse(result.stdout) ?? {};
  } catch {
    throw new Error(result.stderr.trim() || "The Keryx CLI did not return a readiness report.");
  }
  if (check.error?.message) throw new Error(check.error.message);
  if (
    (result.exitCode !== 0 && result.exitCode !== 1) ||
    typeof check.passed !== "boolean" ||
    typeof check.updatedAt !== "string" ||
    typeof check.checkedAt !== "string" ||
    typeof check.transition?.allowed !== "boolean" ||
    typeof check.transition.detail !== "string" ||
    typeof check.merge?.detail !== "string" ||
    !Array.isArray(check.gates)
  ) {
    throw new Error("The Keryx CLI returned an incomplete readiness report.");
  }
  const { passed, updatedAt, checkedAt, transition, merge, gates } = check;
  return { passed, updatedAt, checkedAt, transition, merge, gates };
}

export const LANES = [
  { id: "initializing", label: "Initializing" },
  { id: "ready", label: "Ready" },
  { id: "in-progress", label: "In progress" },
  { id: "implemented", label: "Implemented" },
  { id: "completing", label: "Completing" },
  { id: "done", label: "Done" },
  { id: "closed", label: "Closed" },
] as const;

export type LaneId = (typeof LANES)[number]["id"] | "other";

export const STATUS_LABEL: Record<string, string> = {
  initializing: "Initializing",
  ready: "Ready",
  "in-progress": "In progress",
  implemented: "Implemented",
  completing: "Completing",
  done: "Done",
  closed: "Closed",
  blocked: "Blocked",
};

const LANE_IDS = new Set<string>(LANES.map((l) => l.id));

/** Done and closed: the flow is over, so its tasks and gates take no action and it is not counted as active. */
export function isTerminal(card: Pick<FlowCard, "status">): boolean {
  return card.status === "done" || card.status === "closed";
}

/** False for a closed flow: the core refuses its task verbs, so it is never picked for a session or a review on its own. */
export function takesWork(flow: Pick<FlowCard, "status">): boolean {
  return flow.status !== "closed";
}

/** The core could not read the flow's status (no readable flow.json, or no status in it), so it refuses every action. */
export function isUnreadable(card: Pick<FlowCard, "status"> & Partial<Pick<FlowCard, "error">>): boolean {
  return !!card.error || card.status === "unknown";
}

/** Blocked flows sit in the lane they were blocked from. */
export function laneOf(card: FlowCard): LaneId {
  const status = card.blocked || card.status === "blocked" ? (card.previousStatus ?? "in-progress") : card.status;
  return LANE_IDS.has(status) ? (status as LaneId) : "other";
}

export function byUpdatedDesc(a: FlowCard, b: FlowCard): number {
  return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "") || Number(b.id) - Number(a.id);
}

export function matches(card: FlowCard, q: string): boolean {
  if (!q) return true;
  const needle = q.trim().toLowerCase().replace(/^#/, "");
  return card.id.includes(needle) || card.title.toLowerCase().includes(needle);
}

export type StateActionId = "freeze" | "start" | "block" | "unblock" | "next";

export interface StateAction {
  id: StateActionId;
  label: string;
  enabled: boolean;
  /** Why it is off, or what it does when on: the button's tooltip. */
  hint: string;
  /** The one step the flow waits on (the same one `nextStepHint` names); at most one action is primary. */
  primary: boolean;
}

/**
 * The flow's state buttons, in lifecycle order, with keryx's own transition rules
 * (`src/flow/machine.ts`): freeze moves initializing → ready (it needs at least one
 * real criterion), start moves ready → in-progress, a blocked flow takes only
 * unblock, and a done, closed or unreadable flow takes nothing. Every button is listed; the ones keryx
 * would refuse are off and say why, so the next step is visible.
 */
export function stateActions(card: Pick<FlowCard, "status" | "blocked"> & Partial<Pick<FlowCard, "error">>, criteriaCount: number): StateAction[] {
  // Flow 565: a closed flow takes no action. Reopening needs the operator's confirmation in a terminal or an agent session.
  // A flow whose status cannot be read may be closed, so the core refuses it too.
  if (card.status === "closed" || isUnreadable(card)) {
    const hint = card.status === "closed" ? "The flow is closed. Reopen it in a terminal or an agent session first."
      : "The flow's status could not be read. Repair its flow.json first.";
    return [
      { id: "freeze", label: "Freeze criteria…", enabled: false, hint, primary: false },
      { id: "start", label: "Start", enabled: false, hint, primary: false },
      { id: "block", label: "Block…", enabled: false, hint, primary: false },
      { id: "next", label: "Next task", enabled: false, hint, primary: false },
    ];
  }
  const blocked = card.blocked || card.status === "blocked";
  const done = card.status === "done";
  const initializing = card.status === "initializing";

  // The one step the flow waits on: the same `nextStep` that words `nextStepHint`.
  const primaryId = nextStep(card, criteriaCount)?.id ?? null;

  const freeze: Omit<StateAction, "primary"> = blocked
    ? { id: "freeze", label: "Freeze criteria…", enabled: false, hint: "Unblock the flow first." }
    : !initializing
      ? { id: "freeze", label: "Criteria frozen", enabled: false, hint: "The acceptance criteria are already frozen." }
      : criteriaCount === 0
        ? { id: "freeze", label: "Freeze criteria…", enabled: false, hint: "Add at least one real criterion (ACn) to acceptance-criteria.md first." }
        : { id: "freeze", label: "Freeze criteria…", enabled: true, hint: "Seal the acceptance criteria; the flow moves to Ready." };

  const start: Omit<StateAction, "primary"> = blocked
    ? { id: "start", label: "Start", enabled: false, hint: "Unblock the flow first." }
    : initializing
      ? { id: "start", label: "Start", enabled: false, hint: "Freeze the criteria first; then the flow can start." }
      : card.status === "ready"
        ? { id: "start", label: "Start", enabled: true, hint: "Move the flow to In progress." }
        : { id: "start", label: "Start", enabled: false, hint: done ? "The flow is done." : "The flow has already started." };

  const blocking: Omit<StateAction, "primary"> = blocked
    ? { id: "unblock", label: "Unblock", enabled: true, hint: "Return the flow to the state it was blocked from." }
    : done
      ? { id: "block", label: "Block…", enabled: false, hint: "A done flow cannot be blocked." }
      : { id: "block", label: "Block…", enabled: true, hint: "Mark the flow blocked, with a reason." };

  const next: Omit<StateAction, "primary"> = done
    ? { id: "next", label: "Next task", enabled: false, hint: "The flow is done." }
    : { id: "next", label: "Next task", enabled: true, hint: "Show which task keryx would take next (read-only)." };

  return [freeze, start, blocking, next].map((a) => ({ ...a, primary: a.id === primaryId && a.enabled }));
}

/** Why the flow was blocked: the newest journal entry that records a block (`blocked: <reason>`), or null when none does. `entries` are newest first. */
export function blockReason(entries: readonly FlowJournalEntry[]): string | null {
  for (const e of entries) {
    if (e.event === "blocked") return e.detail?.trim() || null;
    const m = /^blocked: (.+)$/s.exec(e.detail ?? "");
    if (m) return m[1]!.trim();
  }
  return null;
}

/**
 * The single place that decides what a flow waits on the user for: the action that moves it on (`id`, the primary
 * state action) and the line that names it (`hint`). blocked → unblock; initializing with criteria → freeze;
 * ready → start; initializing without criteria waits on the criteria being written (no action of ours); else nothing.
 */
export function nextStep(card: Pick<FlowCard, "status" | "blocked">, criteriaCount: number): { id: StateActionId | null; hint: string } | null {
  if (card.blocked || card.status === "blocked") return { id: "unblock", hint: "Blocked: unblock the flow to continue." };
  if (card.status === "initializing") {
    return criteriaCount === 0
      ? { id: null, hint: "Next: write the acceptance criteria, then freeze them." }
      : { id: "freeze", hint: "Next: freeze the criteria, then start the flow." };
  }
  if (card.status === "ready") return { id: "start", hint: "Next: start the flow." };
  return null;
}

/** The one-line next step the action bar shows under the buttons, or null when nothing is pending. */
export function nextStepHint(card: Pick<FlowCard, "status" | "blocked">, criteriaCount: number): string | null {
  return nextStep(card, criteriaCount)?.hint ?? null;
}

/**
 * The criteria count every "what is the next step" rule is fed with: the card's own `acTotal` (the board, the Needs-you
 * list, the top line and the detail panel all read the same card), never a second count taken from elsewhere.
 */
export function criteriaCountOf(card: Pick<FlowCard, "acTotal">): number {
  return card.acTotal;
}

/** Flow 565: how a closed card reads: the kind and the reason, or null for any other card. */
export function closureLine(card: Pick<FlowCard, "status" | "closureKind" | "closureReason">): string | null {
  if (card.status !== "closed") return null;
  const kind = card.closureKind ?? "unknown";
  return card.closureReason ? `Closed (${kind}): ${card.closureReason}` : `Closed (${kind})`;
}

/** Free-text CLI argument rules (the Rust core refuses the same). */
export function validateArg(label: string, v: string): string | null {
  if (v.trim() === "") return `${label} is required.`;
  if (v.startsWith("-")) return `${label} must not start with "-".`;
  if (v.length > 4000) return `${label} is longer than 4000 characters.`;
  return null;
}

/** The composer text for "Work on this flow": names the package when it has a safe reference. */
export function workPrompt(card: FlowCard): string {
  const ref = flowRef(card);
  return `Continue flow #${card.id} "${card.title}"${ref ? ` (package ${ref})` : ""}: take the next task.`;
}

/**
 * The only thing a terminal command may name: the package directory, as the core vouches for it
 * (`commandRef`: set only when the name is safe to paste into a shell). The rule lives in the core, not
 * here. Ids are shared across packages, so a bare id is never offered. `null`: no command is offered.
 */
export function flowRef(card: FlowCard): string | null {
  return card.commandRef;
}

/**
 * Commands the board does not run; offered as copyable terminal commands. What only the user can
 * supply is an unquoted `<placeholder>`: the shell refuses the command until it is replaced.
 */
export function terminalCommands(card: FlowCard): Array<{ label: string; command: string }> {
  const ref = flowRef(card);
  if (ref === null) return [];
  // Flow 565: the one thing a closed flow takes is a reopen, which the operator confirms in a terminal.
  if (card.status === "closed") return [{ label: "Reopen", command: `keryx flow reopen ${ref} --reason <why>` }];
  return [
    { label: "Mark implemented", command: `keryx flow implemented ${ref} --pr <draft-PR-url>` },
    { label: "Confirm a criterion", command: `keryx flow ac confirm ${ref} <ACn> --note <evidence>` },
    { label: "Confirm completion", command: `keryx flow confirm ${ref}` },
    { label: "Complete", command: `keryx flow complete ${ref}` },
    { label: "Recover", command: `keryx flow recover ${ref} --reason <why>` },
    { label: "Update criteria", command: `keryx flow ac update ${ref} --reason <why>` },
    { label: "Reseal criteria", command: `keryx flow ac reseal ${ref} --reason <why>` },
  ];
}

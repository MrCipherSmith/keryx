// The operator loop for external children (flow 176, T18).
// Package: docs/requirements/keryx-external-agent-runtime §8.2; prd R17, R25.
//
// This is a plain class with no OpenTUI dependency, so the whole loop is
// exercisable headless. `tui-shell.ts` constructs it, reads its store in the
// external inspector, and routes `/delegate` and Stop to it.
//
// What it owns, and why each piece cannot live anywhere else:
//
//   - THE LIVE HANDLES. `ExternalRunHandle` is handed out ONCE, mid-run, through
//     `onSpawned`; it is not on the outcome and cannot be recovered afterwards.
//     Nothing else in the shell holds a reference, so if this map is not kept,
//     Stop becomes impossible for the rest of the run's life.
//   - THE OPERATOR-INITIATED RUN SET. `spawnDecision: "ask"` guards
//     MODEL-initiated spawns (the config field's own documentation says so, and
//     R25 says the model's default is `ask`). An operator who typed
//     `/delegate codex-cli …` has already decided; re-prompting them for the
//     command they just typed trains them to dismiss the prompt, which is how a
//     real approval gate stops working. So this module records the ids it minted
//     and auto-approves exactly those — never a run it did not start.

import { canonicalExternalAgentId, getExternalAgent } from "../harness/external/registry";
import type { ExternalRunHandle } from "../harness/external/supervise";
import type { ExternalSandbox } from "../harness/external/types";
import { createLazyRunExternal } from "../harness/run-external-factory";
import type {
  ExternalRunObserver, ExternalRunSpend,
  ExternalSpawnApproval,
  ExternalSpawnApprovalRequest,
  RunExternalFn,
} from "../harness/run-external-factory";
import type { StructuredSubagentResult } from "../harness/tool/builtin/spawn-subagent-tool";
import {
  approveExternalSpawn,
  externalRunBridgeObserver,
  setExternalRunListener,
  setExternalSpawnApprover,
  type ExternalRunSignal,
} from "./external-bridge";
import { ExternalRunStore } from "./external-session";
import { emitSubagentFleet } from "./subagent-bridge";

/** The sandbox every run in this release uses. `worktree-write` is refused upstream (D-04). */
export const OPERATOR_SANDBOX: ExternalSandbox = "read-only";

/** Everything the controller needs. All of it injectable, so tests need no shell. */
export interface ExternalOperatorOptions {
  /**
   * The `runExternal` hook used by `/delegate`.
   *
   * Deliberately the SAME hook shape `spawn_subagent` uses, so an
   * operator-initiated run passes the identical capability gate, per-agent
   * enable check, depth ceiling, worktree containment and prompt assembly. A
   * second spawn path would be a second place for those gates to be forgotten.
   * Omitted means `/delegate` refuses with a named reason instead of pretending.
   */
  readonly runExternal?: RunExternalFn;
  /** Id generator, injectable so a test's run ids are deterministic. */
  readonly idSeq?: () => string;
  /** Clock, forwarded to the store. */
  readonly now?: () => number;
}

/** What `/delegate` produced. */
export type DelegateOutcome =
  | { readonly ok: true; readonly runId: string; readonly label: string; readonly result: StructuredSubagentResult }
  | { readonly ok: false; readonly reason: string };

/**
 * The line the shell prints when `/delegate` ends, and whether the command counts as failed. A
 * refusal and a run that ended in error both fail; the topic's reaction follows `failed`
 * (review of flow 387, L-2).
 */
export function delegateReport(agentId: string, outcome: DelegateOutcome): { text: string; failed: boolean } {
  if (!outcome.ok) {
    return { text: `◇ /delegate refused: ${outcome.reason}\n`, failed: true };
  }
  return { text: `◇ ${agentId} ${outcome.result.status}: ${outcome.result.output}\n`, failed: outcome.result.isError === true };
}

/**
 * The live operator loop: signals in, store out.
 *
 * Construct one per TUI session. `attach()` returns the detach function; nothing
 * here registers itself with the module-level bridge on its own, so two shells
 * in one process (tests) cannot silently steal each other's runs.
 */
export class ExternalOperator {
  /** The store the inspector, the Meta view and the Command view all read. */
  readonly store: ExternalRunStore;

  /** Handles of the runs with a live process; an ended run has no entry. */
  private readonly handles = new Map<string, ExternalRunHandle>();
  private readonly operatorInitiated = new Set<string>();
  private readonly idSeq: () => string;
  private readonly options: ExternalOperatorOptions;

  constructor(options: ExternalOperatorOptions = {}) {
    this.options = options;
    this.store = new ExternalRunStore(options.now ?? (() => Date.now()));
    this.idSeq = options.idSeq ?? (() => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
  }

  /** Fold one bridge signal into the store and the live-handle map. */
  apply(signal: ExternalRunSignal): void {
    switch (signal.kind) {
      case "start": {
        const agentId = signal.run.agentId ?? "(unnamed)";
        const entry = getExternalAgent(agentId);
        this.store.start(signal.id, {
          agentId,
          ...(entry === undefined ? {} : { agentLabel: entry.label, reportsCost: entry.reportsCost }),
          ...(signal.run.model === undefined ? {} : { model: signal.run.model }),
          ...(signal.run.sandbox === undefined ? {} : { sandbox: signal.run.sandbox as ExternalSandbox }),
          ...(signal.run.argv === undefined ? {} : { argv: signal.run.argv }),
        });
        return;
      }
      case "spawned":
        this.handles.set(signal.id, signal.handle);
        return;
      case "event":
        this.store.event(signal.id, signal.event);
        return;
      case "warning":
        this.store.warn(signal.id, signal.warning);
        return;
      case "outcome": {
        const outcome = signal.outcome;
        this.store.finish(signal.id, {
          status: outcome.status,
          ...(outcome.argv === undefined ? {} : { argv: outcome.argv }),
          ...(outcome.sessionRef === undefined ? {} : { sessionRef: outcome.sessionRef }),
          ...(outcome.costUnits === undefined ? {} : { costUnits: outcome.costUnits }),
          ...(outcome.skippedLines === undefined ? {} : { skippedLines: outcome.skippedLines }),
        });
        this.handles.delete(signal.id);
        return;
      }
      case "result": {
        // Only meaningful for a run that never reached the runtime — a refusal by
        // the gate, a disabled agent, a declined approval. A run that produced an
        // outcome has already been finished above, and `ExternalRunStore.finish`
        // would otherwise overwrite its real status with the folded one.
        if (this.store.isRunning(signal.id)) {
          this.store.finish(signal.id, { status: signal.result.status });
          this.handles.delete(signal.id);
          if (signal.result.isError) this.store.warn(signal.id, signal.result.output);
        }
        return;
      }
      default:
        return;
    }
  }

  /** Whether this id is an external run this controller knows about. */
  has(id: string): boolean {
    return this.store.get(id) !== undefined;
  }

  /**
   * Kill one run outright (the inspector's Stop).
   *
   * A run with no live handle is a named refusal rather than a silent success:
   * "already finished" and "killed" must stay distinguishable.
   */
  kill(runId: string): { ok: true } | { ok: false; reason: string } {
    const handle = this.handles.get(runId);
    if (handle === undefined) {
      return { ok: false, reason: `external run "${runId}" has no live process to kill` };
    }
    handle.kill();
    return { ok: true };
  }

  /**
   * Start an OPERATOR-initiated external run (`/delegate`, §8.2, R25).
   *
   * The run id is minted here and recorded as operator-initiated so
   * {@link approver} does not re-ask for the decision the operator just made by
   * typing the command. Everything else goes through the same `runExternal` hook
   * the model uses, so the capability gate and the containment rules are
   * identical on both paths.
   */
  async delegate(input: { agentId: string; task: string; label?: string }): Promise<DelegateOutcome> {
    const hook = this.options.runExternal;
    if (hook === undefined) {
      return {
        ok: false,
        reason:
          "this keryx session has no external agent runtime wired; run `/external-agents on` (or " +
          "`keryx agents external enable`) to opt in, or `keryx agents external list` to see the state here",
      };
    }
    // A short name (`claude`) is resolved once, here, before anything keyed on the id.
    const entry = getExternalAgent(canonicalExternalAgentId(input.agentId));
    if (entry === undefined) {
      return {
        ok: false,
        reason: `unknown external agent "${input.agentId}"; run \`keryx agents external list\` for the agents keryx can drive`,
      };
    }
    const runId = `ext:${this.idSeq()}`;
    const label = shortLabel(input.label ?? entry.label);
    this.operatorInitiated.add(runId);
    // Operator-initiated runs are announced to the subagent sidebar HERE because
    // nothing else does it: `spawn_subagent` emits the fleet upserts for the
    // model's own dispatches, and `/delegate` never goes through that tool. Same
    // id as the external store's record, so one sidebar row opens the external
    // inspector (specification §8.2).
    emitSubagentFleet({
      kind: "upsert",
      id: runId,
      label,
      status: "running",
      detail: "delegated",
      task: input.task,
      runtime: "external",
      agentId: entry.id,
    });
    try {
      const result = await hook({
        runtime: { kind: "external", agent: entry.id, sandbox: OPERATOR_SANDBOX },
        task: input.task,
        // `read_only` is not a choice this release offers: `worktree-write` is
        // refused upstream (D-04), so offering a mode that cannot run would be a
        // menu item that always fails.
        mode: "read_only",
        workerId: runId,
        label,
      });
      emitSubagentFleet({
        kind: "upsert",
        id: runId,
        label,
        status: result.isError ? "failed" : "done",
        detail: result.status,
        task: input.task,
        runtime: "external",
        agentId: entry.id,
      });
      return { ok: true, runId, label, result };
    } catch (cause) {
      // The hook is written not to throw; a throw is a keryx bug and must not
      // surface as the vendor refusing.
      const message = cause instanceof Error ? cause.message : String(cause);
      emitSubagentFleet({
        kind: "upsert",
        id: runId,
        label,
        status: "failed",
        detail: "error",
        task: input.task,
        runtime: "external",
        agentId: entry.id,
      });
      return { ok: false, reason: `the external runtime failed before the agent could report: ${message}` };
    } finally {
      this.operatorInitiated.delete(runId);
    }
  }

  /**
   * Wrap an interactive approver so operator-initiated runs are not re-asked.
   *
   * `ask` is whatever prompt the host already uses for `risk: "delegate"` tools;
   * omitting it produces an approver that always refuses through `ask`'s absence,
   * which is the correct answer for a host that cannot prompt.
   */
  approver(
    ask: (request: ExternalSpawnApprovalRequest) => Promise<ExternalSpawnApproval>,
  ): (request: ExternalSpawnApprovalRequest) => Promise<ExternalSpawnApproval> {
    return async (request) => {
      if (this.operatorInitiated.has(request.workerId)) {
        // The operator typed `/delegate`; that IS the decision. Re-prompting for
        // it trains them to dismiss the prompt, which is how a real gate stops
        // working. Only ids this controller itself minted qualify.
        return { ok: true };
      }
      return ask(request);
    };
  }

  /** Drop every tracked run (`/clear`, `/new`, a fresh parent turn). */
  clear(): void {
    this.handles.clear();
    this.operatorInitiated.clear();
    this.store.clear();
  }
}

/** Clip a sidebar label to the same 18-character budget `spawn_subagent` uses. */
function shortLabel(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "external";
  return trimmed.length > 18 ? `${trimmed.slice(0, 15)}…` : trimmed;
}

/** Convenience for a host that just wants a sink to hand `setExternalRunListener`. */
export function externalOperatorListener(operator: ExternalOperator): (signal: ExternalRunSignal) => void {
  return (signal) => operator.apply(signal);
}

/** What {@link attachExternalOperator} needs from its host. */
export interface AttachExternalOperatorOptions {
  /** Project root the operator-initiated runs are cut from. */
  readonly cwd: string;
  /**
   * The host's interactive approval prompt — the SAME one it already uses for
   * `risk: "delegate"` tools. Omitted means the host cannot ask, and every
   * model-initiated spawn keeps being refused with the bridge's named reason.
   */
  readonly ask?: (request: ExternalSpawnApprovalRequest) => Promise<ExternalSpawnApproval>;
  /** Factory seam, injected by tests so attaching starts no capability resolution. */
  readonly makeRunExternal?: (options: { cwd: string; observer: ExternalRunObserver; onRunSpend?: (run: ExternalRunSpend) => void }) => RunExternalFn;
  /** What a run the operator started cost (the spend ledger). */
  readonly onRunSpend?: (run: ExternalRunSpend) => void;
  readonly idSeq?: () => string;
  readonly now?: () => number;
}

/**
 * Build an {@link ExternalOperator}, register it on the module-level bridge, and
 * hand back the detach.
 *
 * Exists so `tui-shell.ts` — 2300 lines and the most change-averse file in the
 * repo — spends three lines on this instead of twenty. Registration is explicit
 * rather than automatic on construction so two shells in one process (which the
 * test suite creates routinely) cannot silently steal each other's runs.
 */
export function attachExternalOperator(options: AttachExternalOperatorOptions): {
  operator: ExternalOperator;
  detach: () => void;
} {
  const make =
    options.makeRunExternal ??
    ((input) => createLazyRunExternal({ ...input, approve: approveExternalSpawn }));
  const operator = new ExternalOperator({
    runExternal: make({ cwd: options.cwd, observer: externalRunBridgeObserver, ...(options.onRunSpend === undefined ? {} : { onRunSpend: options.onRunSpend }) }),
    ...(options.idSeq === undefined ? {} : { idSeq: options.idSeq }),
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  setExternalRunListener(externalOperatorListener(operator));
  const ask = options.ask;
  if (ask !== undefined) setExternalSpawnApprover(operator.approver(ask));
  return {
    operator,
    detach: () => {
      setExternalRunListener(undefined);
      setExternalSpawnApprover(undefined);
    },
  };
}

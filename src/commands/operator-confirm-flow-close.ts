// Flow 565 (AC4): `flow close` and `flow reopen` as operator cards, built like `flow_complete_exceptions`
// (`./operator-confirm-flow-exceptions.ts`). `buildCard` repeats the verb's own refusals and shows what the
// closure will record; `apply` closes or reopens with the operator's yes and the card's channel.
//
// Each yes is bound to what its card showed. The service hands `confirm` what it read under the flow lock, and
// `apply` compares: `flow_close` refuses with "Gates changed; ask again." when HEAD, the failing gates (name and
// detail) or the transition changed since, `flow_reopen` with "Closure changed; ask again." when the flow was closed
// again. Both come back as an error result, not a throw: the tool wrapper tells the agent never to retry after a
// throw, and here a new card is exactly what works.
// HEAD is read twice over: the completion check's own `exceptionContext.head` (the commit its gates were
// evaluated at, which is what the card's gates speak for) and the working tree's HEAD (what the closure records).
// The PR's state and the open attempts are shown, not compared: they inform the yes and the closure records its own reading.
import {
  closeContext,
  closeDetails,
  closeQuestion,
  supersededByRefusal,
  closeRefusal,
  parseCloseArguments,
  parseReopenReason,
  readClosurePr,
  reopenRefusal,
  workingTreeHead,
  type CloseArguments,
  type FlowService,
} from "../flow/service";
import type { FlowClosure, FlowCompletionCheck, OperatorConfirmation as FlowOperatorConfirmation } from "../flow/types";
import { HIDDEN_IN_CARD, hiddenInCard } from "../lib/card-safe";
import type { OperatorApplyResult, OperatorConfirmation, OperatorConfirmSpec } from "./operator-confirm-tools";

/** What a `flow_close` card showed, compared again in `apply`. */
type ShownGates = {
  head: string | null;
  treeHead: string | null;
  failing: Array<{ name: string; detail: string }>;
  transition: { allowed: boolean; detail: string };
};

type ClosePrepared = { id: string; args: CloseArguments; shown: ShownGates };
type ReopenPrepared = { id: string; reason: string; closure: FlowClosure };

/** What the card showed is no longer true: nothing is written, and a fresh card is the way on. */
class StaleCardError extends Error {}

/** Runs the effect; a stale card becomes an error result that tells the agent to ask again. */
async function applyUnlessStale(effect: () => Promise<OperatorApplyResult>, retry: string): Promise<OperatorApplyResult> {
  try {
    return await effect();
  } catch (error) {
    if (error instanceof StaleCardError) return { output: `${error.message} ${retry}`, isError: true };
    throw error;
  }
}

async function defaultService(): Promise<FlowService> {
  const [{ flowServiceDeps }, { createFlowService }] = await Promise.all([import("./flow"), import("../flow/service")]);
  return createFlowService(flowServiceDeps());
}

type ReadPr = (url: string) => Promise<NonNullable<FlowClosure["pr"]>>;

/** The PR's state from the tracker the service itself asks. */
async function defaultReadPr(url: string): ReturnType<ReadPr> {
  const { flowServiceDeps } = await import("./flow");
  return readClosurePr(flowServiceDeps().tracker, url);
}

/** The flow id a card input names, or undefined. */
function flowIdOf(input: Record<string, unknown>): string | undefined {
  const id = input["flow_id"];
  return typeof id === "string" && id.trim() !== "" && !hiddenInCard(id) ? id.trim() : undefined;
}

/** A string input, or undefined when absent; a present non-string is passed on as-is for the verb to refuse. */
function optionalText(input: Record<string, unknown>, key: string): string | undefined {
  const value = input[key];
  return typeof value === "string" ? value : undefined;
}

function refusalText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function shownGates(check: FlowCompletionCheck, treeHead: string | null): ShownGates {
  return {
    head: check.exceptionContext.head,
    treeHead,
    failing: check.gates.filter((gate) => gate.status === "fail").map((gate) => ({ name: gate.name, detail: gate.detail })),
    transition: { allowed: check.transition.allowed, detail: check.transition.detail },
  };
}

/** The card's channel as the closure records it: the Desktop app's dialog, or a shell card (local or its remote mirror). */
function cardAnswer(confirmation: OperatorConfirmation): FlowOperatorConfirmation {
  return { operatorWords: confirmation.answer, confirmedVia: confirmation.confirmedVia === "desktop-card" ? "desktop-card" : "shell-card" };
}

export function flowCloseSpec(
  service: () => Promise<FlowService> = defaultService,
  readPr: ReadPr = defaultReadPr,
): OperatorConfirmSpec<ClosePrepared> {
  return {
    name: "flow_close",
    description:
      "Close a flow without completing it (kind landed, abandoned or superseded), recording the operator's reason, the failing gates and the transition. " +
      "Refused for a flow that could complete normally or lacks only its confirmation token (complete it instead), and for a done or closed flow. Gates that change after the card was shown require a new card.",
    inputSchema: {
      type: "object",
      properties: {
        flow_id: { type: "string" },
        kind: { type: "string", enum: ["landed", "abandoned", "superseded"] },
        reason: { type: "string" },
        pr: { type: "string" },
        superseded_by: { type: "string" },
      },
      required: ["flow_id", "kind", "reason"],
      additionalProperties: false,
    },
    async buildCard(input, ctx) {
      const id = flowIdOf(input);
      if (id === undefined) return { refusal: "flow_id is required" };
      let args: CloseArguments;
      try {
        args = parseCloseArguments({
          kind: optionalText(input, "kind"),
          reason: optionalText(input, "reason"),
          pr: optionalText(input, "pr"),
          supersededBy: optionalText(input, "superseded_by"),
        });
      } catch (error) {
        return { refusal: refusalText(error) };
      }
      const flows = await service();
      const flow = await flows.get({ cwd: ctx.projectRoot, id });
      const over = closeRefusal(flow);
      if (over !== undefined) return { refusal: over };
      const unknown = await supersededByRefusal(ctx.projectRoot, flow.id, args.supersededBy);
      if (unknown !== undefined) return { refusal: unknown };
      const check = await flows.checkComplete({ cwd: ctx.projectRoot, id });
      const completable = closeRefusal(flow, check);
      if (completable !== undefined) return { refusal: completable };
      const [treeHead, pr] = await Promise.all([
        workingTreeHead(ctx.projectRoot),
        args.pr === undefined ? Promise.resolve(undefined) : readPr(args.pr),
      ]);
      const bound = { gates: check.gates, transition: check.transition, head: treeHead, pr: args.pr ?? null };
      const question = closeQuestion({ id: flow.id, kind: args.kind, reason: args.reason, supersededBy: args.supersededBy, earlier: flow.closureHistory?.length, ...bound });
      const lines = [
        ...closeDetails(check, { pr, tasks: flow.tasks }),
        `Reason: ${args.reason}`,
        ...(args.supersededBy !== undefined ? [`Superseded by: ${args.supersededBy}`] : []),
        closeContext(bound),
      ];
      if ([question, ...lines].some(hiddenInCard)) return { refusal: `flow close: the card ${HIDDEN_IN_CARD}` };
      return {
        title: `Close flow ${flow.id} as ${args.kind} without completing it?`,
        subject: `flow ${flow.id}`,
        lines,
        prepared: { id: flow.id, args, shown: shownGates(check, treeHead) },
      };
    },
    async apply(_input, ctx, confirmation, prepared) {
      if (!prepared) return { output: "No flow close prepared", isError: true };
      const { signerIdentityArgs } = await import("./flow");
      return applyUnlessStale(async () => {
        const closed = await (await service()).close({
          cwd: ctx.projectRoot,
          id: prepared.id,
          kind: prepared.args.kind,
          reason: prepared.args.reason,
          pr: prepared.args.pr,
          supersededBy: prepared.args.supersededBy,
          // The same identity `keryx flow close` records without `--signed-by`.
          ...(await signerIdentityArgs(ctx.projectRoot, undefined)),
          // Called under the flow lock, after the service's own refusals: the last moment to compare what was shown.
          confirm: async (_question, { check, head }) => {
            if (JSON.stringify(shownGates(check, head)) !== JSON.stringify(prepared.shown)) {
              throw new StaleCardError("Gates changed; ask again.");
            }
            return cardAnswer(confirmation);
          },
        });
        return { output: `flow ${prepared.id}: ${closed.status === "closed" ? `closed as ${prepared.args.kind}` : `not closed (${closed.status})`}`, isError: closed.status !== "closed" };
      }, "Nothing was closed; call flow_close again to show the operator a fresh card.");
    },
  };
}

export function flowReopenSpec(service: () => Promise<FlowService> = defaultService): OperatorConfirmSpec<ReopenPrepared> {
  return {
    name: "flow_reopen",
    description:
      "Reopen a closed flow: its closure moves to the closure history and the status it was closed from comes back. Only a closed flow reopens.",
    inputSchema: {
      type: "object",
      properties: { flow_id: { type: "string" }, reason: { type: "string" } },
      required: ["flow_id", "reason"],
      additionalProperties: false,
    },
    async buildCard(input, ctx) {
      const id = flowIdOf(input);
      if (id === undefined) return { refusal: "flow_id is required" };
      let reason: string;
      try {
        reason = parseReopenReason(optionalText(input, "reason"));
      } catch (error) {
        return { refusal: refusalText(error) };
      }
      const flow = await (await service()).get({ cwd: ctx.projectRoot, id });
      const refusal = reopenRefusal(flow);
      if (refusal !== undefined) return { refusal };
      const closure = flow.closure as FlowClosure; // present: `reopenRefusal` refuses a closed flow without one
      const lines = [
        `Closed as ${closure.kind}: ${closure.reason}`,
        `Comes back as: ${closure.fromStatus}`,
        `Reason: ${reason}`,
      ];
      if (lines.some(hiddenInCard)) return { refusal: `flow reopen: the card ${HIDDEN_IN_CARD}` };
      return { title: `Reopen flow ${flow.id}?`, subject: `flow ${flow.id}`, lines, prepared: { id: flow.id, reason, closure } };
    },
    async apply(_input, ctx, confirmation, prepared) {
      if (!prepared) return { output: "No flow reopen prepared", isError: true };
      const { signerIdentityArgs } = await import("./flow");
      return applyUnlessStale(async () => {
        const reopened = await (await service()).reopen({
          cwd: ctx.projectRoot,
          id: prepared.id,
          reason: prepared.reason,
          // The same identity `keryx flow reopen` records without `--signed-by`.
          ...(await signerIdentityArgs(ctx.projectRoot, undefined)),
          confirm: async (_question, closure) => {
            if (JSON.stringify(closure) !== JSON.stringify(prepared.closure)) throw new StaleCardError("Closure changed; ask again.");
            return cardAnswer(confirmation);
          },
        });
        return { output: `flow ${prepared.id}: reopened as ${reopened.status}`, isError: reopened.status === "closed" };
      }, "Nothing was reopened; call flow_reopen again to show the operator a fresh card.");
    },
  };
}

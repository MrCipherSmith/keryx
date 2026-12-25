// The chat process's side of the daily spend limit (assistant v2, AV-6.3; ADR-0006 §3).
//
//   - Inside a turn the limit is checked before a model call, never while a tool runs (`turnLimit`). The turn that passed
//     the service's queue makes its first call; a turn the queue never saw (a project's reply, or a chat with no service)
//     is checked before the first one too. The one turn the owner allowed is not checked.
//   - The tools that start model work are refused (`withSpendLimit`): those that reach a project session always, the
//     subagents except in the turn the owner allowed.
//   - The card is a registry request of the assistant process (`assistant/limit-card.ts`). This process shows it in Keryx
//     Desktop and settles it with the answer; what the answer does is the assistant process's.

import { answerLimitCard, describeLimitChoice, isLimitChoice, isLimitRecord } from "../assistant/limit-card";
import { errandTurnStoppedText, type LimitDeps, limitStop, toolRefusedText, turnStoppedText } from "../assistant/limits";
import { placePhrase } from "../assistant/registry-closure";
import type { RequestRecord, RequestRegistry } from "../assistant/request-registry";
import type { AskUserRequest } from "../harness/tool/builtin/ask-user-tool";
import type { InteractiveTool, InteractiveToolResult } from "../harness/tool/builtin/interactive-tools";
import { askUserAnswerFromResult, askUserParams } from "./ask-user";
import type { AcpClientRequestOutcome, LateAnswerListener } from "./client-requests";
import { type AcpRequestRegistryState, type AcpSessionUpdate, KERYX_REQUEST_UPDATE } from "./protocol";
import { registryState } from "./request-registry";

/** What the service said of the turn it sends: its queue checked the limit, or the owner allowed this one turn over it. */
export type TurnLimitMark = "checked" | "allowed";

export const turnLimitMark = (value: unknown): TurnLimitMark | undefined => (value === "checked" || value === "allowed" ? value : undefined);

/**
 * `AgentIO.haltBeforeModelCall` for one turn of the chat (`text`, and the reason alone); undefined for the turn the owner allowed. `errand`: why the errand
 * this turn is about may start no more work; it holds in the allowed turn too, which is about the day's limit only.
 */
export function turnLimit(mark: TurnLimitMark | undefined, deps: LimitDeps, errand?: () => string | undefined): ((first: boolean) => { why: string; text: string } | undefined) | undefined {
  if (mark === "allowed" && errand === undefined) return undefined;
  return (first) => {
    const day = mark === "allowed" || (first && mark === "checked") ? undefined : limitStop(deps);
    if (day === undefined) {
      const stopped = errand?.();
      if (stopped !== undefined) return { why: stopped, text: errandTurnStoppedText(stopped) };
    }
    const why = day;
    return why === undefined ? undefined : { why, text: turnStoppedText(why) };
  };
}

/** What Telegram is told when a limit stops the turn about a session's end. The owner asked for no turn there, so it speaks of the reply. */
export const followUpStoppedNote = (why: string): string =>
  `⏸ The assistant did not go on with what the session replied: ${why}. The reply is kept in the assistant chat for its next turn.`;

/** Tools that put work into a project session: its turns are the assistant's spend, and "Allow one turn" is not about them. */
const REACHES_A_SESSION: ReadonlySet<string> = new Set(["project_session_send", "project_session_ask", "project_session_stop"]);

/** Tools that start an agent of this chat's own turn, or wake one. */
const STARTS_AN_AGENT: ReadonlySet<string> = new Set(["spawn_subagent", "review_dispatch", "child_send"]);

export interface ToolLimit {
  readonly deps: LimitDeps;
  /** This turn is the one the owner allowed. */
  readonly allowed: () => boolean;
  /** Why the limit of an errand stops this call (`stoppedByErrand`); absent with errands off. */
  readonly errand?: ((tool: string, input: Record<string, unknown>) => string | undefined) | undefined;
  /** A send was refused here, so it will not reach the session it was meant for. */
  readonly sendRefused?: () => void;
}

/** `tool`, refused while the limit holds: before anyone is asked to approve it, and again when it runs. */
export function withSpendLimit(tool: InteractiveTool, limit: ToolLimit): InteractiveTool {
  const { name } = tool.definition;
  const reaches = REACHES_A_SESSION.has(name);
  if (!reaches && !STARTS_AN_AGENT.has(name)) return tool;
  const refusal = (input: Record<string, unknown>): InteractiveToolResult | undefined => {
    // A stop that sends nothing after it starts no work, and stopping is what the limit is for.
    if (name === "project_session_stop" && input["thenSend"] === undefined) return undefined;
    // The day first: while it holds, raising an errand's limit would start nothing.
    const why = (!reaches && limit.allowed() ? undefined : limitStop(limit.deps)) ?? limit.errand?.(name, input);
    if (why === undefined) return undefined;
    if (name === "project_session_send") limit.sendRefused?.();
    return { output: toolRefusedText(name, why), isError: true };
  };
  return {
    ...tool,
    refuseBeforeApproval: (input, ctx) => refusal(input) ?? tool.refuseBeforeApproval?.(input, ctx),
    invoke: async (input, context) => refusal(input) ?? (await tool.invoke(input, context)),
  };
}

export interface LimitCardsOptions {
  readonly registry: RequestRegistry;
  /** Whether `sessionId` is held by this connection and its client answers `_keryx/ask_user`. */
  readonly canAsk: (sessionId: string) => boolean;
  /** Sends `_keryx/ask_user`; `onId` hears the request id before the message goes out. */
  readonly ask: (params: unknown, onId: (id: string) => void) => Promise<AcpClientRequestOutcome>;
  readonly withdraw: (requestId: string, reason: string, late: LateAnswerListener) => boolean;
  readonly sendUpdate: (sessionId: string, update: AcpSessionUpdate) => void;
  /** Tells the chat why an answer was not taken. */
  readonly refused: (sessionId: string, message: string) => void;
  readonly logError: (message: string) => void;
}

export interface LimitCards {
  /** The chat was opened or loaded: an open card is shown in it. */
  reopened(sessionId: string): void;
  /** `_keryx/requests` for the cards shown in `sessionId`. */
  states(sessionId: string, requestIds: readonly string[]): { readonly requestId: string; readonly request: AcpRequestRegistryState }[];
  dispose(): void;
}

function questionOf(record: RequestRecord): AskUserRequest | undefined {
  if (record.question === undefined) return undefined;
  return { question: record.question.text, options: record.question.options.map(({ id, label }) => ({ id, label, description: describeLimitChoice(id, record.id) })) };
}

/**
 * The limit's card in Keryx Desktop. A view that was closed and an answer declined come back as the same word, so neither
 * settles anything: the card stays open, and is shown again when the chat is opened.
 */
export function createLimitCards(options: LimitCardsOptions): LimitCards {
  const { registry } = options;
  /** The card belongs to no session, so it is shown in the chat opened last. */
  let chat: string | undefined;
  /** Every question this process raised for a card, by client request id. */
  const raised = new Map<string, { readonly recordId: string; readonly sessionId: string; readonly request: AskUserRequest }>();
  /** Record id → the client request that is on screen for it now. */
  const pending = new Map<string, string>();
  const reopening = new Set<ReturnType<typeof setTimeout>>();

  const take = (recordId: string, sessionId: string, outcome: AcpClientRequestOutcome, request: AskUserRequest): void => {
    const choice = outcome.kind === "result" ? askUserAnswerFromResult(outcome.result, request) : undefined;
    if (!isLimitChoice(choice)) return;
    const answered = answerLimitCard({ registry, id: recordId, choice, where: "desktop" });
    if (!answered.ok) options.refused(sessionId, answered.message);
  };

  const raise = (record: RequestRecord): void => {
    const request = questionOf(record);
    if (record.state !== "open" || chat === undefined || request === undefined || pending.has(record.id) || !options.canAsk(chat)) return;
    const sessionId = chat;
    const params = askUserParams(sessionId, request);
    const keryx = params._meta?.["keryx"] as Record<string, unknown> | undefined;
    let requestId: string | undefined;
    void options
      // `standing`: no turn waits on it, so the end of a turn does not take it away.
      .ask({ ...params, _meta: { ...params._meta, keryx: { ...keryx, standing: true } } }, (id) => {
        requestId = id;
        raised.set(id, { recordId: record.id, sessionId, request });
        pending.set(record.id, id);
      })
      .then((outcome) => {
        if (pending.get(record.id) === requestId) pending.delete(record.id);
        take(record.id, sessionId, outcome, request);
      })
      .catch((error: unknown) => options.logError(`limit card ${record.id}: ${error instanceof Error ? error.message : String(error)}`));
  };

  const settled = (record: RequestRecord): void => {
    const [requestId, entry] = [...raised].filter(([, shown]) => shown.recordId === record.id).at(-1) ?? [];
    if (requestId === undefined || entry === undefined) return;
    if (pending.delete(record.id)) {
      const where = record.history.at(-1)?.where;
      options.withdraw(requestId, `the card was closed ${where === undefined ? "elsewhere" : placePhrase(where)}`, (outcome) => take(record.id, entry.sessionId, outcome, entry.request));
    }
    options.sendUpdate(entry.sessionId, { sessionUpdate: KERYX_REQUEST_UPDATE, requestId, request: registryState(record) });
  };

  const unsubscribe = registry.subscribe(({ type, record }) => {
    if (!isLimitRecord(record)) return;
    if (type === "opened") raise(record);
    else settled(record);
  });

  return {
    reopened(sessionId) {
      chat = sessionId;
      // After the open's own answer is written.
      const soon = setTimeout(() => {
        reopening.delete(soon);
        for (const record of registry.list({ state: "open" })) if (isLimitRecord(record)) raise(record);
      }, 0);
      soon.unref?.();
      reopening.add(soon);
    },
    states(sessionId, requestIds) {
      return requestIds.flatMap((requestId) => {
        const entry = raised.get(requestId);
        const record = entry?.sessionId === sessionId ? registry.get(entry.recordId) : undefined;
        return record === undefined ? [] : [{ requestId, request: registryState(record) }];
      });
    },
    dispose() {
      unsubscribe();
      for (const timer of reopening) clearTimeout(timer);
      reopening.clear();
    },
  };
}

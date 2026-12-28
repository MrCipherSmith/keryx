// The chat process's side of the done card (assistant v2 P5; src/assistant/done-card.ts has the card itself).
//
//   - A driven turn ended: with the switch on and Telegram set up, the card is written for the assistant process to post,
//     and the follow-up turn that tells the chat about it is not mirrored (`carried`): the card is the one Telegram
//     message of that event (owner decision, p5-plan Q1).
//   - The card is a registry request the ASSISTANT process opens. Its record reaches this process through the journal,
//     and the client is asked it as `_keryx/ask_user`, marked `standing` (no turn waits on it, so the end of a turn does
//     not take it away). An answer settles the record from here; a record settled elsewhere withdraws the question.
//     Only a turn that did not finish (failed, stopped, closed) is asked about here; one that answered is not.
//
// A card the view dropped or the owner declined comes back as `cancelled`, the same word for both, so it settles
// nothing: the card stays open in Telegram, and the view is asked again when the session is loaded.

import { answerDoneCard, clearNotContinued, doneCardHold, type DoneChoice, holdDoneCard, isDoneRecord, noteNotContinued, type NotContinued, queueDoneCard, readDoneCard, releaseDoneCard } from "../assistant/done-card";
import { chatListening } from "../assistant/chat-mailbox";
import { loadAssistantConfig } from "../assistant/config";
import { placePhrase } from "../assistant/registry-closure";
import type { RequestRecord, RequestRegistry } from "../assistant/request-registry";
import { assistantSwitchOn } from "../assistant/switches";
import { telegramFromConfig } from "../assistant/telegram-config";
import type { AskUserRequest } from "../harness/tool/builtin/ask-user-tool";
import { askUserAnswerFromResult, askUserParams } from "./ask-user";
import { assistantOptedOut, type AcpAssistantOptions } from "./assistant-leg";
import { isPlainId } from "./assistant-outside-text";
import type { ProjectFollowUp } from "./assistant-project-replies";
import type { AcpClientRequestOutcome, LateAnswerListener } from "./client-requests";
import { KERYX_REQUEST_UPDATE, type AcpRequestRegistryState, type AcpSessionUpdate } from "./protocol";
import { registryState } from "./request-registry";

/**
 * How long the card of an errand's session is held at a time. The hold is renewed while the chat's turn about it waits or
 * runs, so it runs out only when the chat is gone, and the card is posted then.
 */
export const ERRAND_CARD_HOLD_MS = 15 * 60_000;

export interface DoneCardsOptions {
  readonly assistant?: AcpAssistantOptions;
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
  /** Test seam: `ERRAND_CARD_HOLD_MS`. */
  readonly holdMs?: number;
}

export interface DoneCards {
  /**
   * The turn a send started in a project session ended. The card that tells Telegram of it, when there is one: `told`
   * when a process before this one wrote it.
   */
  ended(followUp: ProjectFollowUp, told?: string): string | undefined;
  /**
   * The turn that told the chat of `followUp` is over. The card of a session that works for an errand waited for it: it
   * is posted now, or dropped when that turn finished the errand, whose report is then the one message. Also for a
   * follow-up that will have no turn. A second call does nothing.
   */
  followUpEnded(followUp: ProjectFollowUp, errandFinished: boolean): void;
  /** Whether a card tells Telegram about `followUp`, so its turn must not. */
  carried(followUp: ProjectFollowUp): boolean;
  /** The session was opened or loaded: its open cards are shown again. */
  reopened(sessionId: string): void;
  /** `_keryx/requests` for the cards shown in `sessionId`. */
  states(sessionId: string, requestIds: readonly string[]): { readonly requestId: string; readonly request: AcpRequestRegistryState }[];
  /** What became of a Continue's send in `sessionId`: refused (the owner is told, once, here and on the card), or taken. */
  continueSent(sessionId: string, cardId: string, refusal: NotContinued | undefined): void;
  dispose(): void;
}

/** The question a card's record asks, as `ask_user` carries it. */
function questionOf(record: RequestRecord): AskUserRequest | undefined {
  if (record.question === undefined) return undefined;
  return {
    question: record.question.text,
    options: record.question.options.map(({ id, label }) => ({ id, label, description: id === "continue" ? "Asks the assistant to tell the session to go on." : "Closes this card." })),
  };
}

export function createDoneCards(options: DoneCardsOptions): DoneCards {
  const { registry } = options;
  const dir = options.assistant?.dir;
  const env = options.assistant?.env ?? process.env;
  /** The ends a card tells of. */
  const carriedByCard = new WeakSet<ProjectFollowUp>();
  /** Every question this process raised for a card, by client request id. */
  const raised = new Map<string, { readonly recordId: string; readonly sessionId: string; readonly request: AskUserRequest }>();
  /** Record id → the client request that is on screen for it now. */
  const pending = new Map<string, string>();
  const toldNotContinued = new Set<string>();
  const holdMs = options.holdMs ?? ERRAND_CARD_HOLD_MS;
  /** The cards held for a turn that waits or runs, by their follow-up. */
  const held = new Map<ProjectFollowUp, string>();
  let renewing: ReturnType<typeof setInterval> | undefined;

  const renew = (): void => {
    for (const cardId of held.values()) {
      try {
        holdDoneCard(dir, cardId, Date.now() + holdMs);
      } catch (error) {
        options.logError(`done card ${cardId} not held: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  };
  const hold = (followUp: ProjectFollowUp, cardId: string): void => {
    held.set(followUp, cardId);
    renewing ??= setInterval(renew, holdMs / 3);
    renewing.unref?.();
  };
  const letGo = (followUp: ProjectFollowUp): string | undefined => {
    const cardId = held.get(followUp);
    held.delete(followUp);
    if (held.size === 0) {
      clearInterval(renewing);
      renewing = undefined;
    }
    return cardId;
  };
  const reopening = new Set<ReturnType<typeof setTimeout>>();

  const cardsOn = (): boolean => {
    if (assistantOptedOut(env) || !assistantSwitchOn("doneCard", env, dir)) return false;
    const config = loadAssistantConfig(dir);
    return config.ok && telegramFromConfig(config.config) !== undefined;
  };

  /** The option the client picked; undefined when it answered none (a decline, a dropped view, an error). */
  const choiceOf = (outcome: AcpClientRequestOutcome, request: AskUserRequest): DoneChoice | undefined => {
    const answer = outcome.kind === "result" ? askUserAnswerFromResult(outcome.result, request) : undefined;
    return answer === "continue" || answer === "dismiss" ? answer : undefined;
  };

  const answer = (recordId: string, sessionId: string, choice: DoneChoice): void => {
    const result = answerDoneCard({ ...(dir === undefined ? {} : { dir }), registry, id: recordId, choice, where: "desktop", chatTakesMessages: () => chatListening(dir) });
    if (result.ok) return;
    options.refused(sessionId, result.message);
    // Not taken and still open (no chat to hand Continue to): the question goes back on screen.
    const record = registry.get(recordId);
    if (record?.state === "open") raise(record);
  };

  const raise = (record: RequestRecord): void => {
    if (!isDoneRecord(record) || record.state !== "open" || pending.has(record.id) || assistantOptedOut(env)) return;
    const card = readDoneCard(dir, record.id);
    // A session that answered waits on nobody, and the chat shows its reply: asking there would come back after every reply,
    // the one to a Continue included. The Telegram message, which is the result there, keeps its buttons.
    if (card?.status === "answered") return;
    const sessionId = card?.chatSession;
    const request = questionOf(record);
    if (sessionId === undefined || request === undefined || !options.canAsk(sessionId)) return;
    const params = askUserParams(sessionId, request);
    const keryx = params._meta?.["keryx"] as Record<string, unknown> | undefined;
    let requestId: string | undefined;
    void options
      .ask({ ...params, _meta: { ...params._meta, keryx: { ...keryx, standing: true } } }, (id) => {
        requestId = id;
        raised.set(id, { recordId: record.id, sessionId, request });
        pending.set(record.id, id);
      })
      .then((outcome) => {
        if (pending.get(record.id) === requestId) pending.delete(record.id);
        const choice = choiceOf(outcome, request);
        if (choice !== undefined) answer(record.id, sessionId, choice);
      })
      .catch((error: unknown) => options.logError(`done card ${record.id}: ${error instanceof Error ? error.message : String(error)}`));
  };

  const settled = (record: RequestRecord): void => {
    const requestId = [...raised].filter(([, entry]) => entry.recordId === record.id).at(-1)?.[0];
    const entry = requestId === undefined ? undefined : raised.get(requestId);
    if (requestId === undefined || entry === undefined) return;
    if (pending.delete(record.id)) {
      const where = record.history.at(-1)?.where;
      options.withdraw(requestId, `the card was closed ${where === undefined ? "elsewhere" : placePhrase(where)}`, (outcome) => {
        // An answer that crossed the withdrawal: refused with the record's words, never dropped in silence.
        const choice = choiceOf(outcome, entry.request);
        if (choice !== undefined) answer(record.id, entry.sessionId, choice);
      });
    }
    options.sendUpdate(entry.sessionId, { sessionUpdate: KERYX_REQUEST_UPDATE, requestId, request: registryState(record) });
  };

  const unsubscribe = registry.subscribe((event) => {
    if (!isDoneRecord(event.record)) return;
    if (event.type === "opened") raise(event.record);
    else settled(event.record);
  });

  return {
    ended(followUp, told) {
      const { wait, reply } = followUp;
      if (reply === undefined) return undefined;
      try {
        if (told !== undefined) {
          carriedByCard.add(followUp);
          if (typeof doneCardHold(dir, told) === "number") hold(followUp, told);
          return told;
        }
        if (!cardsOn()) return undefined;
        const sessionId = reply.projectSessionId;
        const card = queueDoneCard(dir, {
          status: reply.status,
          project: wait.project,
          chatSession: wait.sessionId,
          text: reply.text,
          ...(followUp.task === undefined ? {} : { task: followUp.task }),
          // An id of any other shape is free text from the client: it goes nowhere, and the card offers no Continue.
          ...(sessionId !== undefined && isPlainId(sessionId) ? { sessionId } : {}),
          ...(reply.reason === undefined ? {} : { reason: reply.reason }),
          ...(followUp.errand === undefined ? {} : { holdUntil: Date.now() + holdMs }),
        });
        carriedByCard.add(followUp);
        if (followUp.errand !== undefined) hold(followUp, card.id);
        return card.id;
      } catch (error) {
        // No card: the follow-up turn is mirrored as before, so Telegram still hears of the end.
        options.logError(`done card not written: ${error instanceof Error ? error.message : String(error)}`);
        return undefined;
      }
    },
    followUpEnded(followUp, errandFinished) {
      const cardId = letGo(followUp);
      if (cardId === undefined) return;
      try {
        releaseDoneCard(dir, cardId, errandFinished);
      } catch (error) {
        options.logError(`done card ${cardId} not released: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    carried: (followUp) => carriedByCard.has(followUp),
    reopened(sessionId) {
      // After the open's own answer is written, as a held follow-up is.
      const soon = setTimeout(() => {
        reopening.delete(soon);
        for (const record of registry.list({ state: "open" })) {
          if (isDoneRecord(record) && readDoneCard(dir, record.id)?.chatSession === sessionId) raise(record);
        }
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
    continueSent(sessionId, cardId, refusal) {
      try {
        if (refusal === undefined) {
          clearNotContinued(dir, cardId);
          return;
        }
        const text = noteNotContinued(dir, cardId, refusal);
        if (text === undefined || toldNotContinued.has(cardId)) return;
        toldNotContinued.add(cardId);
        options.refused(sessionId, text);
      } catch (error) {
        options.logError(`done card ${cardId} not corrected: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    dispose() {
      unsubscribe();
      clearInterval(renewing);
      held.clear();
      for (const timer of reopening) clearTimeout(timer);
      reopening.clear();
    },
  };
}

import { useState } from 'react';
import type { Control } from '../../api/remote';
import { ApiError } from '../../api/client';

type Card = Control['CommandConfirmationRequest'];
export type Decision = Control['CommandConfirmation']['decision'];
/**
 * What this panel knows of its answer to a card. `given`: on its way, or recorded by the Hub. `unknown`: the request ended
 * without saying whether the Hub recorded it, so the answer may be sent again while the card is open.
 */
export type AnswerState = 'given' | 'unknown';
/** `decision` is null for a card the Hub says was answered before: by whom, and how, it does not say. */
type Answer = { cardId: string; operationId: string; decision: Decision | null; state: AnswerState };

/**
 * A conflict over an answer the Hub already holds. Only /config/confirm gives it (src/hub/remote-v2/config.ts), and only once
 * the session's slot is free again while the change is still carded, for example after the first answer expired undelivered:
 * until then a second answer is refused session-busy (guards.ts `idleFence`), and /commands/confirm refuses a card answered
 * before as stale-reference.
 */
const answeredBefore = (error: unknown) => error instanceof ApiError && error.code === 'payload-conflict';
/**
 * Whether the answer is known not to be recorded: the Hub refused it (its own error body, below 500), or this client never
 * sent it. A lost connection, a timeout, a 5xx (also one the Hub sends, which can follow the stored answer) and a reply that
 * is not the Hub's error body do not say.
 */
const notRecorded = (error: unknown) => error instanceof ApiError && (error.code === 'pending-operation-limit'
  || (error.status >= 400 && error.status < 500 && typeof error.detail?.code === 'string'));

/**
 * The answers this panel gave to its confirmation cards, one entry for each, recorded before the request leaves. The Hub keeps
 * an answered operation carded until the machine's receipt, so the panel cannot read from it that the card was answered.
 */
export function useCardAnswers() {
  const [answers, setAnswers] = useState<readonly Answer[]>([]);
  return {
    given: (card: Card, decision: Decision) => setAnswers(current => [...current, { cardId: card.confirmationId, operationId: card.operationId, decision, state: 'given' }]),
    /** Ends the card's answer on its way as `error` says. An earlier answer whose outcome is unknown stays as it was. */
    failed: (card: Card, error: unknown) => setAnswers(current => current.flatMap((answer): Answer[] => {
      if (answer.cardId !== card.confirmationId || answer.state !== 'given') return [answer];
      if (answeredBefore(error)) return [{ ...answer, decision: null }];
      return notRecorded(error) ? [] : [{ ...answer, state: 'unknown' }];
    })),
    of: (card: Card | null | undefined): AnswerState | undefined => {
      const own = answers.filter(answer => answer.cardId === card?.confirmationId);
      return own.some(answer => answer.state === 'given') ? 'given' : own[0]?.state;
    },
    /** Whether this panel's last answer to the operation's card was Deny. The outcome of a denied operation carries no card. */
    denied: (operationId: string | undefined) => answers.filter(answer => answer.operationId === operationId && answer.decision !== null).at(-1)?.decision === 'deny',
  };
}

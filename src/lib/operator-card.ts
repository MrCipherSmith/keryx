// What an operator card carries besides its text, shared by the agent loop, the ACP server and the assistant's broker.

/** A card's second yes: its id, and the words on its button (keryx's own, never the model's). */
export interface CardChoice {
  readonly id: string;
  readonly label: string;
}

/** The longest label a choice's button carries. */
export const CARD_CHOICE_LABEL_MAX = 60;

export function isCardChoice(value: unknown): value is CardChoice {
  if (typeof value !== "object" || value === null) return false;
  const { id, label } = value as Record<string, unknown>;
  return typeof id === "string" && /^[a-z][a-z-]{0,39}$/.test(id) && typeof label === "string" && label.length > 0 && label.length <= CARD_CHOICE_LABEL_MAX;
}

/** The card the operator answered, as the host recorded it: its request id and the surface it was answered on. */
export interface ConfirmedCard {
  readonly requestId: string;
  readonly where?: string;
}

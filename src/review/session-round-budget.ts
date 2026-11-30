import { readDeskOptionsJson, type DeskReviewOptions } from "./desk-run-options";

export type SessionBudget = Pick<DeskReviewOptions, "maxTokens" | "maxMinutes">;

/** Older custom keys were plain labels. A malformed structured key has an unknown budget. */
export function sessionBudget(settingsKey: string | null): SessionBudget | undefined {
  if (!settingsKey?.trimStart().startsWith("{")) return {};
  try {
    const { maxMinutes, maxTokens } = readDeskOptionsJson(settingsKey);
    return { ...(maxMinutes !== undefined && { maxMinutes }), ...(maxTokens !== undefined && { maxTokens }) };
  } catch { return undefined; }
}

export function sessionRoundDeadline(openedAt: string, budget: SessionBudget | undefined, absolute?: string): number | undefined {
  if (budget?.maxMinutes === undefined && absolute === undefined) return;
  const duration = budget?.maxMinutes === undefined ? Infinity : Date.parse(openedAt) + budget.maxMinutes * 60_000;
  return Math.min(duration, absolute === undefined ? Infinity : Date.parse(absolute));
}

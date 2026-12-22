/**
 * How often the page reports presence while a live view is open. A third of the Hub's default
 * presence window (60 s), so one lost report does not end the presence there. With the smallest
 * window an administrator may set (30 s) a lost report leaves a gap of about 10 s.
 */
export const PRESENCE_INTERVAL_MS = 20_000;

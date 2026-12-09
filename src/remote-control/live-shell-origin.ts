// What started a turn of a shared live shell (review LOGIC-W35-001), the terminal's half. Kept apart from
// `live-shell.ts`, which the Hub's web application bundles: these shapes are the terminal's alone.

import type { LiveShellUpdate } from "./live-shell";

/** A Hub that sends this header on a poll reply accepts `turnOrigin` on later updates. The Hub declares the same name. */
export const liveShellTurnOriginHeader = "Keryx-Live-Shell-Turn-Origin";
/**
 * What started a turn, as the terminal says it: a person at the terminal (`operator`), or something else with
 * nobody there (`automatic`) — a message sent through the Hub, a finished background task, a messenger line.
 */
export type LiveShellTurnOrigin = "operator" | "automatic";
/**
 * An update that may name what started its turn: `turnOrigin` goes only with a `turnId`, and only to a Hub that
 * announced support. Kept apart from `LiveShellUpdate`, which older Hubs and their tests take as the closed shape.
 */
export type LiveShellOriginUpdate = LiveShellUpdate & { turnOrigin?: LiveShellTurnOrigin };

// The opt-in live share of one session to the Team Hub, as the window sees it: keryx's state updates and
// the turns the Hub starts. Mirrors `KERYX_HUB_SHARE_UPDATE` / `KERYX_HUB_SHARE_TURN_UPDATE` in
// src/acp/protocol.ts (the wire is the contract, so these are copies, not imports).

import { COMMAND_METHOD } from "../acp/commands";
import type { SessionUpdate } from "../acp/types";

/** The state update, and the extension keryx lists in `initialize._meta.keryx.extensions` when it can share. */
export const HUB_SHARE = "_keryx/hub_share";
export const HUB_SHARE_TURN = "_keryx/hub_share/turn";

const STATES = ["off", "connecting", "shared", "lost"] as const;
export type HubShareState = (typeof STATES)[number];

/** What the window shows for one session's share. */
export interface HubShareView {
  /** As keryx last said it; never the window's guess. */
  state: HubShareState;
  /** A `hub on` / `hub off` command has no answer yet. */
  pending: boolean;
  /** The last command's answer when it did not do what was asked (the folder is not enrolled, a refusal, a failure). */
  note: string | null;
}

export const HUB_SHARE_IDLE: HubShareView = { state: "off", pending: false, note: null };

export const HUB_SHARE_LABEL: Readonly<Record<HubShareState, string>> = {
  off: "Off",
  connecting: "Connecting…",
  shared: "Shared",
  lost: "Connection lost",
};

/** The switch goes through `_keryx/command`, so this keryx must serve both. */
export function supportsHubShare(extensions: readonly string[]): boolean {
  return extensions.includes(HUB_SHARE) && extensions.includes(COMMAND_METHOD);
}

/** The state a `_keryx/hub_share` update carries; null for any other update or an unknown state. */
export function readHubShareState(update: SessionUpdate): HubShareState | null {
  if (update.sessionUpdate !== HUB_SHARE) return null;
  const share = (update as { hubShare?: unknown }).hubShare;
  if (!share || typeof share !== "object") return null;
  const value = (share as { state?: unknown }).state;
  return STATES.find((state) => state === value) ?? null;
}

/** The arguments of `/remote-control` that turn the share on or off. */
export function hubShareArgs(on: boolean): string {
  return on ? "hub on" : "hub off";
}

/** keryx's one-line answer without its leading mark, for a notice. */
export function hubShareAnswer(text: unknown): string {
  return typeof text === "string" ? text.replace(/^\s*◇\s*/, "").trim() : "";
}

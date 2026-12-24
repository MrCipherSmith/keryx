// What the assistant chat's system context says about the permission mode of the turn.
//
// Without it the model cannot know the mode: it asked the owner to switch to Trust in a chat that was in Trust already.
// The block only informs. Every call is still judged by the gate (`permission-mode.ts`), whatever the model makes of it.

import type { PermissionMode } from "../commands/permission-mode";

const MEANING: Readonly<Record<PermissionMode, string>> = {
  ask: "Keryx shows the owner a card before each action that changes something.",
  trust: "Routine actions run without a card; Keryx shows the owner a card for the risky ones.",
  auto: "Actions run without a card, apart from the few Keryx always asks about.",
};

const LABEL: Readonly<Record<PermissionMode, string>> = { ask: "Ask", trust: "Trust", auto: "Auto" };

/** `mode`: the mode this turn runs in. `chosen`: the mode the owner chose for the chat. */
export function modeBlock(mode: PermissionMode, chosen: PermissionMode): string {
  return [
    "## Permission mode",
    "",
    `This turn runs in ${LABEL[mode]} mode. ${MEANING[mode]}`,
    ...(mode === chosen ? [] : [`The chat itself is in ${LABEL[chosen]} mode; this turn is held to ${LABEL[mode]} because of where its message came from. Switching the chat's mode does not change that.`]),
    "When an action needs the owner's yes, make the call: Keryx shows the card. Do not ask for that yes in text first, and do not ask the owner to switch to a mode the chat is already in.",
  ].join("\n");
}

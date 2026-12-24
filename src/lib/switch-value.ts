// What turns a keryx switch in the environment on: `1`, `true` or `on`, in any case. One reader for the switches themselves and
// for the floor that asks before a command turns one off (command-risk.ts), so the two cannot disagree.
//
// The assistant's config switches (src/assistant/switches.ts) are not read with it: `1` and `0` override the setting there and
// any other value leaves it alone, which is released, and Keryx Desktop reads KERYX_ASSISTANT_SERVICE the same way by itself.

export function switchIsOn(value: string | undefined): boolean {
  return ["1", "true", "on"].includes(value?.trim().toLowerCase() ?? "");
}

/** The same for a switch that is on by default: only a variable that is set, to anything else, turns it off. */
export function switchIsOnByDefault(value: string | undefined): boolean {
  return value === undefined || switchIsOn(value);
}

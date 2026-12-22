// Every assistant switch with every value, read by its own reader and by the floor that asks before a command changes it
// (command-risk.ts): a value the floor takes for on and the reader for off would drop a limit without a question.

import { expect, test } from "bun:test";
import { assistantOptedIn } from "../acp/assistant-leg";
import { touchesOperatorDecision } from "../lib/command-risk";
import { ERRANDS_ENV, errandsEnabled } from "./errands";
import { LIMITS_ENV, limitsOn } from "./limits";
import { PREFERENCES_ENV, preferencesEnabled } from "./preferences";
import { SPEND_LEDGER_ENV, spendLedgerOn } from "./spend-ledger";
import { SWITCH_ENV, switchFromEnv } from "./switches";
import { ASSISTANT_SWITCHES } from "./types";

const ON = ["1", "true", "on", "TRUE", "On"];
const NOT_ON = ["", "0", "false", "off", "OFF", "yes", "2", "01", "1x", "true,"];
const FORMS = (name: string, value: string): string[] => [`${name}='${value}' keryx assistant start`, `env ${name}='${value}' keryx assistant start`, `export ${name}='${value}'; keryx assistant start`];

const GUARDS: [string, (env: Record<string, string>) => boolean][] = [
  [LIMITS_ENV, limitsOn],
  [SPEND_LEDGER_ENV, spendLedgerOn],
  [ERRANDS_ENV, errandsEnabled],
  [PREFERENCES_ENV, preferencesEnabled],
];
for (const [name, reader] of GUARDS) {
  test(`${name}: the reader and the floor agree on what is on`, () => {
    for (const [values, on] of [[ON, true], [NOT_ON, false]] as const) {
      for (const value of values) {
        expect({ value, on: reader({ [name]: value }) }).toEqual({ value, on });
        for (const command of FORMS(name, value)) expect({ command, asks: touchesOperatorDecision(command) }).toEqual({ command, asks: !on });
      }
    }
    expect(reader({})).toBe(false);
    // A value with spaces is on for the reader. The floor also reads such a word as a command line, and asks: the safe side.
    expect([reader({ [name]: " 1 " }), touchesOperatorDecision(`${name}=' 1 ' keryx assistant start`)]).toEqual([true, true]);
    // What the shell has yet to expand is not known to be on.
    expect(touchesOperatorDecision(`${name}="$V" keryx assistant start`)).toBe(true);
  });
}

test("the config switches: `1` and `0` override the setting, any other value leaves it, and the floor asks for every one", () => {
  for (const name of ASSISTANT_SWITCHES) {
    for (const value of [...ON, " 1 ", ...NOT_ON]) {
      const read = value.trim() === "1" ? true : value === "0" ? false : undefined;
      expect({ name, value, read: switchFromEnv(name, { [SWITCH_ENV[name]]: value }) }).toEqual({ name, value, read });
      for (const command of FORMS(SWITCH_ENV[name], value)) expect({ command, asks: touchesOperatorDecision(command) }).toEqual({ command, asks: true });
    }
  }
});

test("KERYX_ASSISTANT turns only the relay on or off: read like the others, and not on the floor", () => {
  for (const value of ON) expect(assistantOptedIn({ KERYX_ASSISTANT: value })).toBe(true);
  for (const value of NOT_ON) expect(assistantOptedIn({ KERYX_ASSISTANT: value })).toBe(false);
  for (const value of [...ON, ...NOT_ON]) for (const command of FORMS("KERYX_ASSISTANT", value)) expect(touchesOperatorDecision(command)).toBe(false);
});

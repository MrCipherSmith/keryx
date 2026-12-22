// The assistant's switches: parts of it the operator turns on and off (`switches` in config.json, Settings → Assistant,
// `keryx assistant config set switches.<name> on|off`).
//
// The environment variable of a switch, set to `1` or `0`, wins over the setting; any other value is ignored. The setting
// is read once per process, so a change applies when the assistant and Keryx Desktop start again: a running chat never
// changes its rules or its tools half way.

import { defaultAssistantConfig, loadAssistantConfig } from "./config";
import { assistantConfigPath } from "./paths";
import { ASSISTANT_SWITCHES, type AssistantSwitch, type AssistantSwitches } from "./types";

type Env = Readonly<Record<string, string | undefined>>;

export const SWITCH_ENV: Readonly<Record<AssistantSwitch, string>> = {
  addressBook: "KERYX_ASSISTANT_ADDRESS_BOOK",
  service: "KERYX_ASSISTANT_SERVICE",
  capabilities: "KERYX_ASSISTANT_CAPABILITIES",
  doneCard: "KERYX_ASSISTANT_DONE_CARD",
  approvalCard: "KERYX_ASSISTANT_APPROVAL_CARD",
};

const readOnce = new Map<string, AssistantSwitches>();

/** The saved switches as this process first read them. A config.json that cannot be used gives the defaults. */
function savedSwitches(dir: string | undefined): AssistantSwitches {
  const file = assistantConfigPath(dir);
  let saved = readOnce.get(file);
  if (saved === undefined) {
    const loaded = loadAssistantConfig(dir);
    saved = (loaded.ok ? loaded.config : defaultAssistantConfig()).switches;
    readOnce.set(file, saved);
  }
  return saved;
}

/** What the environment says about a switch, or undefined when it leaves it to the setting. */
export function switchFromEnv(name: AssistantSwitch, env: Env = process.env): boolean | undefined {
  const value = env[SWITCH_ENV[name]]?.trim();
  return value === "1" ? true : value === "0" ? false : undefined;
}

export function assistantSwitchOn(name: AssistantSwitch, env: Env = process.env, dir?: string): boolean {
  return switchFromEnv(name, env) ?? savedSwitches(dir)[name];
}

/** The switches the environment decides, whatever the settings say. */
export function switchesFromEnv(env: Env = process.env): Partial<AssistantSwitches> {
  const out: Partial<AssistantSwitches> = {};
  for (const name of ASSISTANT_SWITCHES) {
    const value = switchFromEnv(name, env);
    if (value !== undefined) out[name] = value;
  }
  return out;
}

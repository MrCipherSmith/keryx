import type { ConfigOption, ConfigSelectGroup, ConfigSelectOption } from "../acp/types";

function isGroup(o: ConfigSelectOption | ConfigSelectGroup): o is ConfigSelectGroup {
  return "group" in o && Array.isArray((o as ConfigSelectGroup).options);
}

/**
 * The provider id a model option belongs to: keryx writes `<provider>/<model>` and describes it with the
 * provider id — or, for a provider account, with the account's name, when the value's prefix decides.
 */
export function providerOf(o: ConfigSelectOption): string {
  if (o.description && o.value.startsWith(`${o.description}/`)) return o.description;
  const i = o.value.indexOf("/");
  return i > 0 ? o.value.slice(0, i) : "";
}

/**
 * The name a model option's provider is shown under. keryx describes an account's models (flow 542)
 * with the account's name while the value keeps the account id (`deepseek-2/<model>` described as
 * "Work"); every other option is described with its provider id, which is then the name.
 */
export function providerLabelOf(o: ConfigSelectOption): string {
  return o.description ? o.description : providerOf(o);
}

export function modelChoices(option: ConfigOption | undefined): ConfigSelectOption[] {
  return (option?.options ?? []).flatMap((o) => (isGroup(o) ? o.options : [o]));
}

/** OpenRouter's `:free` suffix covers a keryx that does not send the flag yet. */
export function isFreeChoice(o: ConfigSelectOption): boolean {
  return o._meta?.keryx?.free === true || o.value.endsWith(":free");
}

export function currentModelChoice(option: ConfigOption | undefined): ConfigSelectOption | undefined {
  return modelChoices(option).find((o) => o.value === option?.currentValue);
}

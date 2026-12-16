// What Settings → Assistant calls (flow 541, T12). Every call is a bundled `keryx assistant` verb through the
// host (platform/assistant.ts), so the tab needs no project connection. Tests pass their own implementation.
import {
  assistantConfigSet,
  assistantConfigShow,
  assistantRightsSet,
  assistantRightsShow,
  assistantStart,
  assistantStatus,
  assistantStop,
  assistantTelegramSetChat,
  assistantTelegramSetToken,
  assistantTelegramSetTopic,
  assistantTelegramSetUsers,
  type AssistantCliOutput,
  type AssistantConfigView,
  type AssistantRightsView,
  type AssistantStatusView,
} from "../../platform/assistant";

/** The `config set` keys the tab edits (the CLI's SETTABLE_CONFIG_KEYS, src/assistant/config-write.ts). */
export type TimingConfigKey = "tiers.triage" | "tiers.judgement" | "deadlineSeconds";
/** The assistant chat's own provider and model (review r1 F-064). An empty value on the CLI means not chosen. */
export type ChatConfigKey = "chat.provider" | "chat.model";
export type AssistantConfigKey = TimingConfigKey | ChatConfigKey;

/**
 * `status --json` with `tokenSet` (flow 541, T12): whether the bot token file holds a usable token, never the
 * token. Absent from a keryx older than this flow.
 */
export type AssistantSettingsStatus = AssistantStatusView & { tokenSet?: boolean };

/** The settings of a config.json the loader accepted. */
export type AssistantConfigValues = Extract<AssistantConfigView, { outcome: "ok" }>["config"];

/** Each write rejects with an `AssistantCliError` carrying the CLI's own message when the CLI refuses it. */
export interface AssistantSettingsApi {
  status(): Promise<AssistantSettingsStatus>;
  /** `config show --json`: the saved settings, read back after every save. */
  configShow(): Promise<AssistantConfigView>;
  start(): Promise<AssistantCliOutput>;
  stop(): Promise<AssistantCliOutput>;
  configSet(key: AssistantConfigKey, value: string): Promise<AssistantCliOutput>;
  /** The token reaches the CLI on stdin only. */
  setToken(token: string): Promise<AssistantCliOutput>;
  setChat(chatId: number, userIds: number[]): Promise<AssistantCliOutput>;
  setUsers(userIds: number[]): Promise<AssistantCliOutput>;
  setTopic(name: string): Promise<AssistantCliOutput>;
  rightsShow(): Promise<AssistantRightsView>;
  rightsSet(document: string): Promise<AssistantCliOutput>;
}

export const platformAssistantSettingsApi: AssistantSettingsApi = {
  status: assistantStatus,
  start: assistantStart,
  stop: assistantStop,
  configSet: assistantConfigSet,
  configShow: assistantConfigShow,
  setToken: assistantTelegramSetToken,
  setChat: assistantTelegramSetChat,
  setUsers: assistantTelegramSetUsers,
  setTopic: assistantTelegramSetTopic,
  rightsShow: assistantRightsShow,
  rightsSet: assistantRightsSet,
};

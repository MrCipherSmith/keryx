// What Settings → Assistant calls (flow 541, T12). Every call is a bundled `keryx assistant` verb through the
// host (platform/assistant.ts), so the tab needs no project connection. Tests pass their own implementation.
import {
  assistantConfigSet,
  assistantConfigSetChatModel,
  assistantConfigShow,
  assistantLoginStatus,
  assistantSetLogin,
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
  type AssistantLoginView,
  type AssistantRightsView,
  type AssistantStatusView,
  type TelegramChatExpected,
} from "../../platform/assistant";
import { settingsGet, settingsSetAssistantAutostart } from "../../platform/commands";

/** The `config set` keys the tab edits (the CLI's SETTABLE_CONFIG_KEYS, src/assistant/config-write.ts). */
export const TIMING_CONFIG_KEYS = ["tiers.triage", "tiers.judgement", "deadlineSeconds"] as const;
export type TimingConfigKey = (typeof TIMING_CONFIG_KEYS)[number];
/** The assistant's switches (keryx src/assistant/switches.ts). */
export type SwitchName = "addressBook" | "service" | "capabilities" | "doneCard" | "approvalCard";
export type SwitchConfigKey = `switches.${SwitchName}`;
/** The assistant chat's own provider and model (review r1 F-064). An empty value on the CLI means not chosen. */
export type ChatConfigKey = "chat.provider" | "chat.model";
export type AssistantConfigKey = TimingConfigKey | ChatConfigKey;

/** The chat's provider and model as one choice; "" is not chosen. */
export interface ChatModelPair {
  provider: string;
  model: string;
}

/**
 * `status --json` with `tokenSet` (flow 541, T12): whether the bot token file holds a usable token, never the
 * token. Absent from a keryx older than this flow.
 */
export type AssistantSettingsStatus = AssistantStatusView & { tokenSet?: boolean };

/** The settings of a config.json the loader accepted. */
export type AssistantConfigValues = Extract<AssistantConfigView, { outcome: "ok" }>["config"];

/**
 * Each write rejects with an `AssistantCliError` carrying the CLI's own message when the CLI refuses it. A conditional
 * write whose expected state moved is refused with "(stale)" (`isStaleRefusal`) and writes nothing.
 */
export interface AssistantSettingsApi {
  status(): Promise<AssistantSettingsStatus>;
  /** `config show --json`: the saved settings, read back after every save. */
  configShow(): Promise<AssistantConfigView>;
  start(): Promise<AssistantCliOutput>;
  stop(): Promise<AssistantCliOutput>;
  /** `config set --expected` (review r1 F-011): only over the value `expected` this tab read for `key`. */
  configSet(key: TimingConfigKey | "relayDesktopSessions" | SwitchConfigKey, value: string, expected: string): Promise<AssistantCliOutput>;
  /** `config set-chat-model` (review r2 F-018): both keys in one locked edit, only over the pair `expected` read. */
  setChatModel(pair: ChatModelPair, expected: ChatModelPair): Promise<AssistantCliOutput>;
  /** The token reaches the CLI on stdin only. */
  setToken(token: string): Promise<AssistantCliOutput>;
  /** The Telegram writes (review r1 F-011) go only over what this tab read: null, [] and "" are "not set". */
  setChat(chatId: number, userIds: number[], expected: TelegramChatExpected): Promise<AssistantCliOutput>;
  setUsers(userIds: number[], expected: number[]): Promise<AssistantCliOutput>;
  setTopic(name: string, expected: string): Promise<AssistantCliOutput>;
  rightsShow(): Promise<AssistantRightsView>;
  /** `rights set`; with `expectedRevision` (review r1 F-011) a file at another revision is refused and nothing is written. */
  rightsSet(document: string, expectedRevision?: number): Promise<AssistantCliOutput>;
  /** Desktop's own setting (not keryx's): start the assistant when the app opens. Off by default. */
  autostart(): Promise<boolean>;
  setAutostart(on: boolean): Promise<boolean>;
  /** keryx's own login unit (`assistant autostart`): the system starts the assistant at login. Read from the system, not stored. */
  loginStatus(): Promise<AssistantLoginView>;
  /** Only the change; read the result back with `loginStatus`, so a failed read never reports a change that worked as failed. */
  setLogin(on: boolean): Promise<AssistantCliOutput>;
}

export const platformAssistantSettingsApi: AssistantSettingsApi = {
  status: assistantStatus,
  start: assistantStart,
  stop: assistantStop,
  configSet: assistantConfigSet,
  setChatModel: assistantConfigSetChatModel,
  configShow: assistantConfigShow,
  setToken: assistantTelegramSetToken,
  setChat: assistantTelegramSetChat,
  setUsers: assistantTelegramSetUsers,
  setTopic: assistantTelegramSetTopic,
  rightsShow: assistantRightsShow,
  rightsSet: assistantRightsSet,
  autostart: async () => (await settingsGet()).assistantAutostart === true,
  setAutostart: async (on) => (await settingsSetAssistantAutostart(on)).assistantAutostart === true,
  loginStatus: assistantLoginStatus,
  setLogin: assistantSetLogin,
};

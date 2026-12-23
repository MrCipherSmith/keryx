// Writing the assistant's `config.json` (flow 541, task T9, R26, AC7).
//
// Every write is one read-modify-write under a lock beside the file: the document is read as it is (the
// other keys keep their place), the edit is applied to a copy, the result goes through the SAME closed
// schema as a load (`parseAssistantConfig`), and only a document that validates is written, atomically
// and owner-only. A refused edit names the key and leaves the file byte for byte as it was.
//
// Only operator commands write here (`keryx assistant config set|set-chat-model`, `telegram set-chat|
// set-users|set-topic`) and the assistant chat's own model switch (src/commands/acp.ts, the one caller that is not an
// operator verb); the assistant process, and everything in its daemon graph (telegram-config.ts included), reads the
// file and never imports this module. config-write.test.ts pins the importers (review r1 F-055).

import { isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { withFileLock } from "../lib/file-lock";
import { parseAssistantConfig } from "./config";
import { assistantConfigPath, ensureAssistantDir } from "./paths";
import type { AssistantConfig } from "./types";

/** An interactive command must not wait the default 15 s for a contended lock. */
const CONFIG_LOCK_TIMEOUT_MS = 5_000;
/**
 * A crashed writer's lock is broken at once, by its pid, so a write does not wait 5 s and fail while the lock ages past
 * the default stale window (review r1 F-065; flow 542 review, highload F-002). A live writer's lock is never broken
 * early, and a lock that names no pid keeps the default age rule. This also bounds the assistant chat's model switch, which takes this lock
 * with a blocking wait on the ACP server's thread (src/commands/acp.ts `rememberAssistantChatModel`).
 */
const CONFIG_LOCK_OPTIONS = { timeoutMs: CONFIG_LOCK_TIMEOUT_MS, breakDeadHolder: true } as const;

/** `stale`: the edit's precondition found the file changed since the caller read it, so nothing was written. */
export type SaveConfigResult = { ok: true; config: AssistantConfig } | { ok: false; reason: string; stale?: true };

/**
 * Checked on the document as it is on disk, inside the write lock, before the edit: a reason refuses the write as
 * `stale` (the file changed since the caller read it) and nothing is written.
 */
export type ConfigPrecondition = (doc: Readonly<Record<string, unknown>>) => string | undefined;

/**
 * The keys `keryx assistant config set` accepts. The Telegram chat and users have verbs of their own, and so does the
 * assistant chat's own model: `chat.provider` and `chat.model` (review r1 F-064) are one pair, written only together by
 * `config set-chat-model`, because a lone one leaves the chat on a pair nobody chose (review r2 F-014, F-032).
 */
export const SETTABLE_CONFIG_KEYS = ["deadlineSeconds", "tiers.triage", "tiers.judgement", "telegram.topicName", "relayDesktopSessions", "switches.addressBook", "switches.service", "switches.capabilities", "switches.doneCard", "switches.approvalCard", "digest.enabled", "digest.time"] as const;
export type SettableConfigKey = (typeof SETTABLE_CONFIG_KEYS)[number];

/** The two keys of the chat model pair, which `config set` refuses to write one at a time. */
const CHAT_PAIR_KEYS: readonly string[] = ["chat.provider", "chat.model"];

export function isSettableConfigKey(value: string): value is SettableConfigKey {
  return (SETTABLE_CONFIG_KEYS as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function editLocked(
  file: string,
  edit: (doc: Readonly<Record<string, unknown>>) => Record<string, unknown>,
  dir: string | undefined,
  precondition: ConfigPrecondition | undefined,
): SaveConfigResult {
  let doc: Record<string, unknown> = {};
  const read = readConfigFile(file);
  if (read.ok) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(read.text);
    } catch {
      return { ok: false, reason: "config.json is not valid JSON" };
    }
    if (!isRecord(parsed)) return { ok: false, reason: "config.json must be a JSON object" };
    doc = parsed;
  } else if (!isDefiniteAbsence(read.reason)) {
    return { ok: false, reason: `config.json cannot be read (${read.reason})` };
  }
  const changed = precondition?.(doc);
  if (changed !== undefined) return { ok: false, reason: changed, stale: true };
  const next = edit(doc);
  const checked = parseAssistantConfig(next);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  try {
    ensureAssistantDir(dir);
    writeOwnerOnlyFileAtomic(file, `${JSON.stringify(next, null, 2)}\n`);
  } catch {
    return { ok: false, reason: `${file} could not be written` };
  }
  return { ok: true, config: checked.config };
}

/**
 * Apply `edit` to `config.json` and write the result only when it validates. `edit` receives the current
 * document and returns a new one; it must not mutate its argument. `precondition`, when given, runs on the same
 * document under the same lock first, so a check of what the caller read and the write are one step.
 */
export function editAssistantConfigFile(
  edit: (doc: Readonly<Record<string, unknown>>) => Record<string, unknown>,
  dir?: string,
  precondition?: ConfigPrecondition,
): SaveConfigResult {
  const file = assistantConfigPath(dir);
  try {
    ensureAssistantDir(dir);
  } catch {
    return { ok: false, reason: `the directory of ${file} could not be created` };
  }
  const result = withFileLock(`${file}.lock`, () => editLocked(file, edit, dir, precondition), CONFIG_LOCK_OPTIONS);
  return result ?? { ok: false, reason: `another write of ${file} holds its lock; try again` };
}

/** `{...doc, [section]: {...doc[section], [key]: value}}`, keeping every other key of the section. */
function withNested(doc: Readonly<Record<string, unknown>>, section: string, key: string, value: unknown): Record<string, unknown> {
  const previous = isRecord(doc[section]) ? doc[section] : {};
  return { ...doc, [section]: { ...previous, [key]: value } };
}

/** A command-line word as the value the schema checks: whole-number words become numbers for numeric keys. */
function typedValue(key: SettableConfigKey, value: string): unknown {
  // Anything that is not plainly a whole number stays a string, so the schema refuses it by name
  // instead of `Number()` quietly reading "0x10" as 16 or "" as 0.
  if (key === "deadlineSeconds") return /^-?\d+$/.test(value.trim()) ? Number(value.trim()) : value;
  if (key === "relayDesktopSessions" || key === "digest.enabled" || key.startsWith("switches.")) {
    const word = value.trim().toLowerCase();
    return word === "true" || word === "on" ? true : word === "false" || word === "off" ? false : value;
  }
  return value;
}

/**
 * A setting a conditional write can expect (review r1 F-011): the `config set` keys and the Telegram chat and users.
 * Each is compared in the words `config show` prints it in, as {@link settingText} gives them.
 */
export type ExpectableSetting = SettableConfigKey | "telegram.chatId" | "telegram.allowedUserIds" | "chat.provider" | "chat.model";

/** The values a caller read, by setting, in the words {@link settingText} gives ("" for not set). */
export type ExpectedSettings = Readonly<Partial<Record<ExpectableSetting, string>>>;

/**
 * `setting` of a loaded config as text, the way a reader of `config show` sees it: "" for not set, the user ids
 * joined by "," in stored order, a number in decimal.
 */
export function settingText(config: AssistantConfig, setting: ExpectableSetting): string {
  switch (setting) {
    case "relayDesktopSessions":
      return String(config.relayDesktopSessions);
    case "switches.addressBook":
      return String(config.switches.addressBook);
    case "switches.service":
      return String(config.switches.service);
    case "switches.capabilities":
      return String(config.switches.capabilities);
    case "switches.doneCard":
      return String(config.switches.doneCard);
    case "switches.approvalCard":
      return String(config.switches.approvalCard);
    case "digest.enabled":
      return String(config.digest.enabled);
    case "digest.time":
      return config.digest.time;
    case "deadlineSeconds":
      return String(config.deadlineSeconds);
    case "tiers.triage":
      return config.tiers.triage;
    case "tiers.judgement":
      return config.tiers.judgement;
    case "telegram.topicName":
      return config.telegram.topicName ?? "";
    case "telegram.chatId":
      return config.telegram.chatId === undefined ? "" : String(config.telegram.chatId);
    case "telegram.allowedUserIds":
      return (config.telegram.allowedUserIds ?? []).join(",");
    case "chat.provider":
      return config.chat.provider ?? "";
    case "chat.model":
      return config.chat.model ?? "";
  }
}

/** A value as a message shows it: "" is "not set". */
function shownValue(text: string): string {
  return text === "" ? "not set" : text;
}

/**
 * A precondition that holds when every expected setting is still what the caller read. The stored document is compared
 * as the assistant loads it, defaults included, because that is what `config show` gave the caller: a deadline read as
 * 120 from a file with no `deadlineSeconds` still matches. A document that no longer loads changed since it was read.
 */
export function expectSettings(expected: ExpectedSettings): ConfigPrecondition {
  return (doc) => {
    const loaded = parseAssistantConfig(doc);
    if (!loaded.ok) return `config.json no longer loads (${loaded.reason}), so it changed since it was read`;
    const moved = (Object.entries(expected) as Array<[ExpectableSetting, string]>)
      .map(([setting, value]) => ({ setting, value, now: settingText(loaded.config, setting) }))
      .filter(({ value, now }) => value !== now);
    if (moved.length === 0) return undefined;
    const parts = moved.map(({ setting, value, now }) => `${setting} is now ${shownValue(now)}, not ${shownValue(value)} as expected`);
    return `${parts.join("; ")}: it changed since it was read`;
  };
}

/**
 * `keryx assistant config set <key> <value> [--expected <value>]`. An unknown key and a value the schema refuses are
 * both a reason naming the key; the file is then not touched. With `expected` (the value the caller read), a stored
 * value that differs is refused as `stale` inside the lock.
 */
export function setAssistantConfigValue(key: string, value: string, dir?: string, expected?: string): SaveConfigResult {
  if (CHAT_PAIR_KEYS.includes(key)) {
    return { ok: false, reason: `${key} is not written on its own: the chat's provider and model are one choice; use \`keryx assistant config set-chat-model <provider> <model>\`` };
  }
  if (!isSettableConfigKey(key)) {
    return { ok: false, reason: `unknown config key "${key}"; settable keys: ${SETTABLE_CONFIG_KEYS.join(", ")}` };
  }
  const typed = typedValue(key, value);
  const dot = key.indexOf(".");
  return editAssistantConfigFile(
    (doc) => (dot < 0 ? { ...doc, [key]: typed } : withNested(doc, key.slice(0, dot), key.slice(dot + 1), typed)),
    dir,
    expected === undefined ? undefined : expectSettings({ [key]: expected }),
  );
}

/** The assistant chat's provider and model as one choice; an empty name is "not chosen". */
export interface ChatModelPair {
  readonly provider: string;
  readonly model: string;
}

/** The pair as written in `doc` (a missing or null name is ""), before any validation. */
function chatPairOf(doc: Readonly<Record<string, unknown>>): ChatModelPair {
  const chat = isRecord(doc["chat"]) ? doc["chat"] : {};
  const name = (value: unknown): string => (typeof value === "string" ? value : "");
  return { provider: name(chat["provider"]), model: name(chat["model"]) };
}

/** `provider/model` for a message, each blank one as "not chosen". */
export function chatPairText(pair: ChatModelPair): string {
  return `${pair.provider || "not chosen"}/${pair.model || "not chosen"}`;
}

/**
 * `keryx assistant config set-chat-model <provider> <model>` (review r2 F-018): `chat.provider` and `chat.model` in one
 * locked, validated edit, so no reader ever sees one key of the new pair beside one of the old. A model needs its
 * provider. With `expected` (the pair the caller read), a file whose pair differs is refused as `stale` inside the lock.
 */
export function setAssistantChatModel(pair: ChatModelPair, dir?: string, expected?: ChatModelPair): SaveConfigResult {
  if (pair.model !== "" && pair.provider === "") {
    return { ok: false, reason: "chat.model needs chat.provider: a model is saved only together with its provider" };
  }
  const precondition: ConfigPrecondition | undefined =
    expected === undefined
      ? undefined
      : (doc) => {
          const stored = chatPairOf(doc);
          return stored.provider === expected.provider && stored.model === expected.model
            ? undefined
            : `the chat model is now ${chatPairText(stored)}, not ${chatPairText(expected)} as expected: it changed since it was read`;
        };
  return editAssistantConfigFile(
    (doc) => ({ ...doc, chat: { ...(isRecord(doc["chat"]) ? doc["chat"] : {}), provider: pair.provider, model: pair.model } }),
    dir,
    precondition,
  );
}

/**
 * `keryx assistant telegram set-users <id,...> [--expected-users <list>]`: replace `telegram.allowedUserIds`, keep the
 * chat. Each word that is not plainly a positive whole number is passed on as written, so the schema refuses it. With
 * `expectedUsers` (the list the caller read, as {@link settingText} words it), a moved list is refused as `stale`.
 */
export function setAssistantTelegramUsers(words: readonly string[], dir?: string, expectedUsers?: string): SaveConfigResult {
  const ids = words.map((word) => (/^\d+$/.test(word.trim()) ? Number(word.trim()) : word));
  return editAssistantConfigFile(
    (doc) => withNested(doc, "telegram", "allowedUserIds", ids),
    dir,
    expectedUsers === undefined ? undefined : expectSettings({ "telegram.allowedUserIds": expectedUsers }),
  );
}

/** The Telegram chat, its allowlist and its topic name, as `telegram set-chat` and Settings give them. */
export interface AssistantTelegramInput {
  chatId: number;
  allowedUserIds: number[];
  /** Null or absent keeps the default `<hostname> assistant`. */
  topicName?: string | null;
}

/**
 * Write the `telegram` block of `config.json`. The file is edited as it is: the other keys keep their
 * place, and the result goes through the same closed schema as a load, so a bad value is refused and
 * the file is not touched (under the same lock as every other config write). `precondition`, when
 * given, is checked under that lock first: a reason refuses the write as `stale` (review r1 F-011).
 */
export function saveAssistantTelegramConfig(
  input: AssistantTelegramInput,
  dir?: string,
  precondition?: ConfigPrecondition,
): { ok: true } | { ok: false; reason: string; stale?: true } {
  const saved = editAssistantConfigFile((doc) => {
    const previous = isRecord(doc["telegram"]) ? doc["telegram"] : {};
    const telegram: Record<string, unknown> = { ...previous, chatId: input.chatId, allowedUserIds: input.allowedUserIds };
    if (input.topicName !== undefined) telegram["topicName"] = input.topicName;
    return { ...doc, telegram };
  }, dir, precondition);
  return saved.ok ? { ok: true } : saved;
}

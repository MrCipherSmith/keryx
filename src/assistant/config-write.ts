// Writing the assistant's `config.json` (flow 541, task T9, R26, AC7).
//
// Every write is one read-modify-write under a lock beside the file: the document is read as it is (the
// other keys keep their place), the edit is applied to a copy, the result goes through the SAME closed
// schema as a load (`parseAssistantConfig`), and only a document that validates is written, atomically
// and owner-only. A refused edit names the key and leaves the file byte for byte as it was.
//
// Only operator commands write here (`keryx assistant config set|set-chat-model`, `telegram set-chat|
// set-users|set-topic`) and the assistant chat's own model switch; the assistant process reads the file and never
// writes it.

import { isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { withFileLock } from "../lib/file-lock";
import { parseAssistantConfig } from "./config";
import { assistantConfigPath, ensureAssistantDir } from "./paths";
import type { AssistantConfig } from "./types";

/** An interactive command must not wait the default 15 s for a contended lock. */
const CONFIG_LOCK_TIMEOUT_MS = 5_000;

/** `stale`: the edit's precondition found the file changed since the caller read it, so nothing was written. */
export type SaveConfigResult = { ok: true; config: AssistantConfig } | { ok: false; reason: string; stale?: true };

/**
 * Checked on the document as it is on disk, inside the write lock, before the edit: a reason refuses the write as
 * `stale` (the file changed since the caller read it) and nothing is written.
 */
export type ConfigPrecondition = (doc: Readonly<Record<string, unknown>>) => string | undefined;

/**
 * The keys `keryx assistant config set` accepts. The Telegram chat and users have verbs of their own.
 * `chat.provider` and `chat.model` are the assistant chat's own model, chosen in Settings → Assistant
 * (review r1 F-064); an empty value means "not chosen". Desktop and the ACP assistant profile use these names.
 */
export const SETTABLE_CONFIG_KEYS = ["deadlineSeconds", "tiers.triage", "tiers.judgement", "telegram.topicName", "chat.provider", "chat.model"] as const;
export type SettableConfigKey = (typeof SETTABLE_CONFIG_KEYS)[number];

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
  const result = withFileLock(`${file}.lock`, () => editLocked(file, edit, dir, precondition), { timeoutMs: CONFIG_LOCK_TIMEOUT_MS });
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
  return value;
}

/**
 * `keryx assistant config set <key> <value>`. An unknown key and a value the schema refuses are both a
 * reason naming the key; the file is then not touched.
 */
export function setAssistantConfigValue(key: string, value: string, dir?: string): SaveConfigResult {
  if (!isSettableConfigKey(key)) {
    return { ok: false, reason: `unknown config key "${key}"; settable keys: ${SETTABLE_CONFIG_KEYS.join(", ")}` };
  }
  const typed = typedValue(key, value);
  const dot = key.indexOf(".");
  return editAssistantConfigFile(
    (doc) => (dot < 0 ? { ...doc, [key]: typed } : withNested(doc, key.slice(0, dot), key.slice(dot + 1), typed)),
    dir,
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
 * `keryx assistant telegram set-users <id,...>`: replace `telegram.allowedUserIds`, keep the chat. Each
 * word that is not plainly a positive whole number is passed on as written, so the schema refuses it.
 */
export function setAssistantTelegramUsers(words: readonly string[], dir?: string): SaveConfigResult {
  const ids = words.map((word) => (/^\d+$/.test(word.trim()) ? Number(word.trim()) : word));
  return editAssistantConfigFile((doc) => withNested(doc, "telegram", "allowedUserIds", ids), dir);
}

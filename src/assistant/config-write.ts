// Writing the assistant's `config.json` (flow 541, task T9, R26, AC7).
//
// Every write is one read-modify-write under a lock beside the file: the document is read as it is (the
// other keys keep their place), the edit is applied to a copy, the result goes through the SAME closed
// schema as a load (`parseAssistantConfig`), and only a document that validates is written, atomically
// and owner-only. A refused edit names the key and leaves the file byte for byte as it was.
//
// Only operator commands write here (`keryx assistant config set`, `telegram set-chat|set-users|
// set-topic`); the assistant process reads the file and never writes it.

import { isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { withFileLock } from "../lib/file-lock";
import { parseAssistantConfig } from "./config";
import { assistantConfigPath, ensureAssistantDir } from "./paths";
import type { AssistantConfig } from "./types";

/** An interactive command must not wait the default 15 s for a contended lock. */
const CONFIG_LOCK_TIMEOUT_MS = 5_000;

export type SaveConfigResult = { ok: true; config: AssistantConfig } | { ok: false; reason: string };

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

function editLocked(file: string, edit: (doc: Readonly<Record<string, unknown>>) => Record<string, unknown>, dir: string | undefined): SaveConfigResult {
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
 * document and returns a new one; it must not mutate its argument.
 */
export function editAssistantConfigFile(edit: (doc: Readonly<Record<string, unknown>>) => Record<string, unknown>, dir?: string): SaveConfigResult {
  const file = assistantConfigPath(dir);
  try {
    ensureAssistantDir(dir);
  } catch {
    return { ok: false, reason: `the directory of ${file} could not be created` };
  }
  const result = withFileLock(`${file}.lock`, () => editLocked(file, edit, dir), { timeoutMs: CONFIG_LOCK_TIMEOUT_MS });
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

/**
 * `keryx assistant telegram set-users <id,...>`: replace `telegram.allowedUserIds`, keep the chat. Each
 * word that is not plainly a positive whole number is passed on as written, so the schema refuses it.
 */
export function setAssistantTelegramUsers(words: readonly string[], dir?: string): SaveConfigResult {
  const ids = words.map((word) => (/^\d+$/.test(word.trim()) ? Number(word.trim()) : word));
  return editAssistantConfigFile((doc) => withNested(doc, "telegram", "allowedUserIds", ids), dir);
}

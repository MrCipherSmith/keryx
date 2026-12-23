// Loading and validating the assistant's `config.json` (flow 540, task T5).
//
// The file holds settings, never a model id: models come from the routing tiers on every call
// (src/assistant/model-tier.ts), so a tier name is the only model-shaped value accepted here.
// Missing file means defaults. A file that exists and does not validate is a reason, not a quiet
// fall back to defaults: an operator who wrote `deadlineSeconds: 5` and mistyped it must hear about
// it, and the caller (the process) refuses to start rather than run on settings nobody chose.
//
// Unknown keys are rejected for the same reason: a `model` key would be a model id stored in the
// assistant directory, which AC2 forbids.
//
// The one exception is the `chat` block (flow 541, review r1 F-064): the provider and model the operator
// chose for the assistant's own chat session in Settings → Assistant. It is the operator's choice for that
// session only; the request decider never reads it and still resolves its model from `tiers`.

import { isDefiniteAbsence, readConfigFile } from "../lib/config-dir";
import { assistantConfigPath } from "./paths";
import { ASSISTANT_SWITCHES, ASSISTANT_TIERS, type AssistantConfig, type AssistantTier } from "./types";

/** 0 is no deadline: a relayed request stays answerable until it is answered or its session settles it. */
export const DEFAULT_DEADLINE_SECONDS = 0;
/** The longest finite deadline that can be set. */
export const MAX_DEADLINE_SECONDS = 3600;

export function defaultAssistantConfig(): AssistantConfig {
  return {
    telegram: { topicName: null },
    relayDesktopSessions: true,
    switches: { addressBook: true, service: true, capabilities: false, doneCard: false, approvalCard: false },
    deadlineSeconds: DEFAULT_DEADLINE_SECONDS,
    breaker: { consecutive: 3, flood: 20 },
    tiers: { triage: "light", judgement: "standard" },
    chat: { provider: null, model: null },
    digest: { enabled: true, time: "09:00" },
  };
}

/**
 * The session deadline in ms as config.json holds it NOW. Read again on every call, by the sessions when they ask
 * (answer-provider.ts) and by the running assistant on every press and poll (process.ts), so a `config set
 * deadlineSeconds` holds for both at once (review r1 F-015). A file that cannot be used gives the default, the
 * same value on both sides.
 */
export function currentDeadlineMs(dir?: string): number {
  const config = loadAssistantConfig(dir);
  return deadlineMsOf(config.ok ? config.config.deadlineSeconds : DEFAULT_DEADLINE_SECONDS);
}

/** `deadlineSeconds` in ms; no deadline (0) is `Infinity`, so every "past its deadline" comparison is false. */
export function deadlineMsOf(seconds: number): number {
  return seconds === 0 ? Number.POSITIVE_INFINITY : seconds * 1000;
}

/** Longest `chat.provider` / `chat.model` value. */
export const CHAT_NAME_MAX = 200;

/** A provider or model name: empty or null is "not chosen"; otherwise no whitespace, no control character. */
function chatName(value: unknown, where: string): { ok: true; value: string | null } | { ok: false; reason: string } {
  if (value === null || value === "") return { ok: true, value: null };
  // eslint-disable-next-line no-control-regex -- a control character is exactly what is refused here
  if (typeof value !== "string" || value.length > CHAT_NAME_MAX || /[\s\u0000-\u001f\u007f]/.test(value)) {
    return { ok: false, reason: `${where} must be empty or a name of at most ${CHAT_NAME_MAX} characters with no spaces` };
  }
  return { ok: true, value };
}

/**
 * `unreadable`: config.json is there and could not be read (permissions, a directory in the way): the operator cannot
 * tell what it holds. `invalid`: it was read and its content is refused. `reason` is the sentence for either
 * (review r1 F-057).
 */
export type LoadConfigFailureKind = "unreadable" | "invalid";

export type LoadConfigResult =
  | { ok: true; config: AssistantConfig; source: "defaults" | "file" }
  | { ok: false; kind: LoadConfigFailureKind; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownKeys(value: Record<string, unknown>, allowed: readonly string[], where: string): string | undefined {
  const extra = Object.keys(value).find((key) => !allowed.includes(key));
  return extra === undefined ? undefined : `${where}: unknown key "${extra}"`;
}

function positiveInt(value: unknown, where: string, max: number): { ok: true; value: number } | { ok: false; reason: string } {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1 || value > max) {
    return { ok: false, reason: `${where} must be a whole number from 1 to ${max}` };
  }
  return { ok: true, value };
}

function tier(value: unknown, where: string): { ok: true; value: AssistantTier } | { ok: false; reason: string } {
  return typeof value === "string" && (ASSISTANT_TIERS as readonly string[]).includes(value)
    ? { ok: true, value: value as AssistantTier }
    : { ok: false, reason: `${where} must be "light" or "standard"` };
}

function invalid(reason: string): { ok: false; kind: "invalid"; reason: string } {
  return { ok: false, kind: "invalid", reason };
}

/** Validate a parsed `config.json` over the defaults. Pure. */
export function parseAssistantConfig(raw: unknown): LoadConfigResult {
  if (!isRecord(raw)) return { ok: false, kind: "invalid", reason: "config.json must be a JSON object" };
  const config = defaultAssistantConfig();
  const top = unknownKeys(raw, ["telegram", "deadlineSeconds", "breaker", "tiers", "chat", "relayDesktopSessions", "switches", "digest"], "config.json");
  if (top !== undefined) return invalid(top);

  if (raw.deadlineSeconds !== undefined) {
    const seconds = raw.deadlineSeconds;
    if (typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds < 0 || seconds > MAX_DEADLINE_SECONDS) {
      return invalid(`deadlineSeconds must be a whole number from 0 (no deadline) to ${MAX_DEADLINE_SECONDS}`);
    }
    config.deadlineSeconds = seconds;
  }

  if (raw.relayDesktopSessions !== undefined) {
    if (typeof raw.relayDesktopSessions !== "boolean") return invalid("relayDesktopSessions must be true or false");
    config.relayDesktopSessions = raw.relayDesktopSessions;
  }

  if (raw.switches !== undefined) {
    if (!isRecord(raw.switches)) return invalid("switches must be an object");
    const extra = unknownKeys(raw.switches, ASSISTANT_SWITCHES, "switches");
    if (extra !== undefined) return invalid(extra);
    for (const key of ASSISTANT_SWITCHES) {
      const value = raw.switches[key];
      if (value === undefined) continue;
      if (typeof value !== "boolean") return invalid(`switches.${key} must be true or false`);
      config.switches[key] = value;
    }
  }

  if (raw.telegram !== undefined) {
    if (!isRecord(raw.telegram)) return { ok: false, kind: "invalid", reason: "telegram must be an object" };
    const extra = unknownKeys(raw.telegram, ["topicName", "chatId", "allowedUserIds"], "telegram");
    if (extra !== undefined) return invalid(extra);
    const chatId = raw.telegram.chatId;
    if (chatId !== undefined) {
      if (typeof chatId !== "number" || !Number.isSafeInteger(chatId) || chatId === 0) {
        return { ok: false, kind: "invalid", reason: "telegram.chatId must be a non-zero whole number" };
      }
      config.telegram.chatId = chatId;
    }
    const allowed = raw.telegram.allowedUserIds;
    if (allowed !== undefined) {
      if (!Array.isArray(allowed) || allowed.length === 0 || allowed.length > 100 || !allowed.every((id) => typeof id === "number" && Number.isSafeInteger(id) && id > 0)) {
        return { ok: false, kind: "invalid", reason: "telegram.allowedUserIds must be a non-empty list of positive whole numbers" };
      }
      config.telegram.allowedUserIds = [...new Set(allowed as number[])];
    }
    const name = raw.telegram.topicName;
    if (name !== undefined && name !== null) {
      // Telegram caps a forum topic name at 128 characters.
      if (typeof name !== "string" || name.trim().length === 0 || name.length > 128) {
        return { ok: false, kind: "invalid", reason: "telegram.topicName must be a non-empty string of at most 128 characters" };
      }
      config.telegram.topicName = name;
    }
  }

  if (raw.breaker !== undefined) {
    if (!isRecord(raw.breaker)) return { ok: false, kind: "invalid", reason: "breaker must be an object" };
    const extra = unknownKeys(raw.breaker, ["consecutive", "flood"], "breaker");
    if (extra !== undefined) return invalid(extra);
    for (const key of ["consecutive", "flood"] as const) {
      if (raw.breaker[key] === undefined) continue;
      const parsed = positiveInt(raw.breaker[key], `breaker.${key}`, 10_000);
      if (!parsed.ok) return invalid(parsed.reason);
      config.breaker[key] = parsed.value;
    }
  }

  if (raw.tiers !== undefined) {
    if (!isRecord(raw.tiers)) return { ok: false, kind: "invalid", reason: "tiers must be an object" };
    const extra = unknownKeys(raw.tiers, ["triage", "judgement"], "tiers");
    if (extra !== undefined) return invalid(extra);
    for (const key of ["triage", "judgement"] as const) {
      if (raw.tiers[key] === undefined) continue;
      const parsed = tier(raw.tiers[key], `tiers.${key}`);
      if (!parsed.ok) return invalid(parsed.reason);
      config.tiers[key] = parsed.value;
    }
  }

  if (raw.chat !== undefined) {
    if (!isRecord(raw.chat)) return { ok: false, kind: "invalid", reason: "chat must be an object" };
    const extra = unknownKeys(raw.chat, ["provider", "model"], "chat");
    if (extra !== undefined) return invalid(extra);
    for (const key of ["provider", "model"] as const) {
      if (raw.chat[key] === undefined) continue;
      const parsed = chatName(raw.chat[key], `chat.${key}`);
      if (!parsed.ok) return invalid(parsed.reason);
      config.chat[key] = parsed.value;
    }
  }

  if (raw.digest !== undefined) {
    if (!isRecord(raw.digest)) return invalid("digest must be an object");
    const extra = unknownKeys(raw.digest, ["enabled", "time"], "digest");
    if (extra !== undefined) return invalid(extra);
    const { enabled, time } = raw.digest;
    if (enabled !== undefined) {
      if (typeof enabled !== "boolean") return invalid("digest.enabled must be true or false");
      config.digest.enabled = enabled;
    }
    if (time !== undefined) {
      if (typeof time !== "string" || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) return invalid("digest.time must be a local time from 00:00 to 23:59, as HH:MM");
      config.digest.time = time;
    }
  }

  return { ok: true, config, source: "file" };
}

/** Load `<assistant dir>/config.json`. Absent means defaults; anything else that fails is a reason. */
export function loadAssistantConfig(dir?: string): LoadConfigResult {
  const read = readConfigFile(assistantConfigPath(dir));
  if (!read.ok) {
    return isDefiniteAbsence(read.reason)
      ? { ok: true, config: defaultAssistantConfig(), source: "defaults" }
      : { ok: false, kind: "unreadable", reason: `config.json cannot be read (${read.reason})` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(read.text);
  } catch {
    return invalid("config.json is not valid JSON");
  }
  return parseAssistantConfig(raw);
}

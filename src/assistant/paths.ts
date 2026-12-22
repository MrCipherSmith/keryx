// Where the operator assistant keeps its state: `<keryx global dir>/assistant/` (flow 540, task T5).
//
// Same shape as src/remote/paths.ts. The `dir` argument is the seam every user-global module
// threads through (`keryxConfigDir(dir)`), so a test points the whole package at a temp directory
// and never touches the real home. This file only RESOLVES paths and creates owner-only
// directories; every read and write of a file below goes through the guarded helpers in
// src/lib/config-dir.ts (`readConfigFile`, `writeOwnerOnlyFileAtomic`,
// `createOwnerOnlyFileExclusive`, `appendOwnerOnlyLine`).
//
// Layout (specification section 2):
//   state/          durable request rows and the breaker state
//   inbox/          request channel: <id>.json requests, <id>.resolution.json answers (plan decision 1)
//   journal/        the assistant's own decision journal
//   config.json     telegram topic, deadlines, breaker limits, tier choices (no model id)
//   rights.json     the rights file; written only by the operator's command or their press on a card (rights-tighten.ts)
//   preferences.json  which assistant preferences the owner confirmed, and where
//   errands/        the errands the owner started, one file each (errands.ts)
//   assistant.pid   pid of the running process
//   assistant.lock  exclusive lock, one process per directory
//   telegram-state.json  the running process's Telegram loop state, read by the relay probe

import path from "node:path";
import { ensureKeryxSubdir, keryxConfigDir } from "../lib/config-dir";

export const ASSISTANT_DIRNAME = "assistant";
export const STATE_DIRNAME = "state";
export const INBOX_DIRNAME = "inbox";
export const JOURNAL_DIRNAME = "journal";
export const ASSISTANT_CONFIG_FILE = "config.json";
export const ASSISTANT_RIGHTS_FILE = "rights.json";
export const ASSISTANT_PID_FILE = "assistant.pid";
export const ASSISTANT_LOCK_FILE = "assistant.lock";

/** `<config dir>/assistant`, not created. */
export function assistantDirPath(dir?: string): string {
  return path.join(keryxConfigDir(dir), ASSISTANT_DIRNAME);
}

/** Create `<config dir>/assistant[/sub...]` owner-only at every level and return it. */
export function ensureAssistantDir(dir?: string, ...sub: string[]): string {
  return ensureKeryxSubdir([ASSISTANT_DIRNAME, ...sub], dir);
}

export function assistantStateDir(dir?: string): string {
  return path.join(assistantDirPath(dir), STATE_DIRNAME);
}

export function assistantInboxDir(dir?: string): string {
  return path.join(assistantDirPath(dir), INBOX_DIRNAME);
}

export function assistantJournalDir(dir?: string): string {
  return path.join(assistantDirPath(dir), JOURNAL_DIRNAME);
}

export function assistantConfigPath(dir?: string): string {
  return path.join(assistantDirPath(dir), ASSISTANT_CONFIG_FILE);
}

/** Which preferences the owner confirmed, and where (preferences.ts); their texts are memory entries. */
export function assistantPreferencesPath(dir?: string): string {
  return path.join(assistantDirPath(dir), "preferences.json");
}

export function assistantRightsPath(dir?: string): string {
  return path.join(assistantDirPath(dir), ASSISTANT_RIGHTS_FILE);
}

export function assistantPidPath(dir?: string): string {
  return path.join(assistantDirPath(dir), ASSISTANT_PID_FILE);
}

export function assistantLockPath(dir?: string): string {
  return path.join(assistantDirPath(dir), ASSISTANT_LOCK_FILE);
}

/** The assistant's own bot token, owner-only. Never the RemoteHub's `remote/bot-token`. */
export const ASSISTANT_BOT_TOKEN_FILE = "bot-token";
/** Exclusive lock of the assistant's own getUpdates loop. Never the RemoteHub's `remote/poller.lock`. */
export const ASSISTANT_TELEGRAM_LOCK_FILE = "telegram-poller.lock";
export const ASSISTANT_JOURNAL_FILE = "decisions.jsonl";
/** What the running assistant's Telegram loop is doing now (`{pid, state}`), written by that process only. */
export const ASSISTANT_TELEGRAM_STATE_FILE = "telegram-state.json";

export function assistantBotTokenPath(dir?: string): string {
  return path.join(assistantDirPath(dir), ASSISTANT_BOT_TOKEN_FILE);
}

export function assistantTelegramLockPath(dir?: string): string {
  return path.join(assistantDirPath(dir), ASSISTANT_TELEGRAM_LOCK_FILE);
}

export function assistantTelegramStatePath(dir?: string): string {
  return path.join(assistantDirPath(dir), ASSISTANT_TELEGRAM_STATE_FILE);
}

export function assistantJournalPath(dir?: string): string {
  return path.join(assistantJournalDir(dir), ASSISTANT_JOURNAL_FILE);
}

/** The request registry's append-only journal (src/assistant/request-registry.ts, assistant v2 P2). */
export const ASSISTANT_REQUESTS_JOURNAL_FILE = "requests.jsonl";

export function assistantRequestsJournalPath(dir?: string): string {
  return path.join(assistantJournalDir(dir), ASSISTANT_REQUESTS_JOURNAL_FILE);
}

/** The assistant chat's shell audit journal (src/assistant/shell-audit.ts, assistant v2 P4, ADR-0003). */
export const ASSISTANT_SHELL_AUDIT_JOURNAL_FILE = "shell-audit.jsonl";

export function assistantShellAuditJournalPath(dir?: string): string {
  return path.join(assistantJournalDir(dir), ASSISTANT_SHELL_AUDIT_JOURNAL_FILE);
}

/** The project sessions the assistant sent work to (src/assistant/spend-ledger.ts, ADR-0006), joined to the spend ledger when it is read. */
export function assistantDrivenPath(dir?: string): string {
  return path.join(assistantDirPath(dir), "driven.jsonl");
}

/** The assistant's errands, one file each, and their event journal (src/assistant/errands.ts, ADR-0006). */
export const ERRANDS_DIRNAME = "errands";

export function assistantErrandsDir(dir?: string): string {
  return path.join(assistantDirPath(dir), ERRANDS_DIRNAME);
}

export function assistantErrandsJournalPath(dir?: string): string {
  return path.join(assistantJournalDir(dir), "errands.jsonl");
}

/** The assistant's own service topics: its one general topic on this machine (telegram-topic.ts). */
export function assistantTopicsPath(dir?: string): string {
  return path.join(assistantDirPath(dir), "topics.json");
}

/** Which forum topic each project's requests go to (project-topics.ts). */
export function assistantProjectTopicsPath(dir?: string): string {
  return path.join(assistantDirPath(dir), "project-topics.json");
}

/** The owner's spend limits (limits.ts, ADR-0006), read-only like rights.json. */
export function assistantLimitsPath(dir?: string): string {
  return path.join(assistantDirPath(dir), "limits.json");
}

/** What the assistant process did about the daily limit today (limit-guard.ts). */
export function assistantLimitsStatePath(dir?: string): string {
  return path.join(assistantDirPath(dir), "limits-state.json");
}

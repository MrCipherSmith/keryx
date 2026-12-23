// A single atomic activation unit. Callers must not log records: connected records contain a credential.
import path from "node:path";
import { statSync } from "node:fs";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { withFileLock } from "../lib/fs";
import { releaseBotIdentity } from "./bot-identity";
import { eraseBotTokenFile, isBotTokenShape, loadBotToken, loadRemoteConfig, parseRemoteConfig, removeRemoteConfig, type Loaded, type RemoteConfig } from "./config";
import { BOT_TOKEN_FILE, REMOTE_CONFIG_FILE, botTokenPath, ensureRemoteDir, remoteConfigPath, remoteDirPath } from "./paths";

export interface ChannelBotIdentity { id: number; username?: string }
export interface ChannelCandidate { token: string; bot: ChannelBotIdentity | null; config: RemoteConfig; bindingId?: string }
export type ChannelRecord =
  | ({ schemaVersion: 1; revision: number; state: "connected" } & ChannelCandidate)
  | { schemaVersion: 1; revision: number; state: "disconnected" };
export type ChannelMutationResult = Loaded<ChannelRecord> | { ok: false; code: "conflict"; currentRevision: number | null; reason: string };

/** Fixed words, no path, token or id: Desktop shows them as they are. */
export const OLDER_FILES_NOT_ERASED = `Telegram was disconnected, but an old file in the remote folder of the Keryx config (${BOT_TOKEN_FILE} or ${REMOTE_CONFIG_FILE}) could not be erased; remove it by hand.`;

/** Fixed words, shown as they are: the record still says connected, so the bot is off until Disconnect works again. */
export const RECORD_NOT_WRITTEN = "The channel record could not be written, so nothing was disconnected and Telegram is off. Free disk space, then press Disconnect again or restart the service.";

export function channelRecordPath(dir?: string): string { return path.join(remoteDirPath(dir), "channel.json"); }

/** Readers use the committed revision when present, including its disconnected marker. */
export function loadActiveRemoteConfig(dir?: string): Loaded<RemoteConfig> {
  const record = loadChannelRecord(dir);
  if (!record.ok) return record;
  if (record.value === null) return loadRemoteConfig(dir);
  if (record.value.state === "disconnected") return { ok: false, reason: "Telegram is disconnected." };
  return { ok: true, value: record.value.config };
}

/** Who may answer from Telegram now; undefined when no bot is connected, so nobody may. */
export function remoteAllowedUserIds(dir?: string): readonly number[] | undefined {
  const loaded = loadActiveRemoteConfig(dir);
  return loaded.ok ? loaded.value.allowedUserIds : undefined;
}

/** Whether a file of a Keryx from before the record is there. */
export function hasLegacyChannelFiles(dir?: string): boolean {
  return [botTokenPath(dir), remoteConfigPath(dir)].some((file) => {
    const read = readConfigFile(file);
    return read.ok || read.reason !== "absent";
  });
}

export function loadChannelRecord(dir?: string): Loaded<ChannelRecord | null> {
  const file = channelRecordPath(dir);
  const read = readConfigFile(file);
  if (!read.ok) return read.reason === "absent" ? { ok: true, value: null } : { ok: false, reason: "channel record cannot be read" };
  try {
    const stats = statSync(file);
    if (!stats.isFile() || (process.platform !== "win32" && (stats.mode & 0o077) !== 0)) return { ok: false, reason: "channel record must be an owner-only regular file" };
    const raw: unknown = JSON.parse(read.text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error();
    const doc = raw as Record<string, unknown>;
    if (doc.schemaVersion !== 1 || !Number.isSafeInteger(doc.revision) || Number(doc.revision) < 1) throw new Error();
    const revision = Number(doc.revision);
    if (doc.state === "disconnected" && Object.keys(doc).every((key) => ["schemaVersion", "revision", "state"].includes(key))) return { ok: true, value: { schemaVersion: 1, revision, state: "disconnected" } };
    if (doc.state !== "connected" || !Object.keys(doc).every((key) => ["schemaVersion", "revision", "state", "token", "bot", "config", "bindingId"].includes(key))) throw new Error();
    const candidate = validateCandidate({ token: doc.token, bot: doc.bot, config: doc.config, bindingId: doc.bindingId });
    if (!candidate.ok) return candidate;
    return { ok: true, value: { schemaVersion: 1, revision, state: "connected", ...candidate.value } };
  } catch {
    return { ok: false, reason: "channel record is invalid" };
  }
}

function validateCandidate(value: { token: unknown; bot: unknown; config: unknown; bindingId?: unknown }): Loaded<ChannelCandidate> {
  if (typeof value.token !== "string" || !isBotTokenShape(value.token)) return { ok: false, reason: "invalid channel credential" };
  let bot: ChannelBotIdentity | null = null;
  if (value.bot !== null) {
    if (typeof value.bot !== "object" || value.bot === null || Array.isArray(value.bot)) return { ok: false, reason: "invalid channel bot identity" };
    const raw = value.bot as Record<string, unknown>;
    if (!Object.keys(raw).every((key) => key === "id" || key === "username") || !Number.isSafeInteger(raw.id) || Number(raw.id) <= 0 || (raw.username !== undefined && (typeof raw.username !== "string" || !/^[A-Za-z0-9_]{1,64}$/.test(raw.username)))) return { ok: false, reason: "invalid channel bot identity" };
    bot = { id: Number(raw.id), ...(typeof raw.username === "string" ? { username: raw.username } : {}) };
  }
  if (value.bindingId !== undefined && (typeof value.bindingId !== "string" || !/^[0-9a-f]{32}$/.test(value.bindingId))) return { ok: false, reason: "invalid channel binding id" };
  const config = parseRemoteConfig(value.config);
  if (!config.ok) return config;
  return { ok: true, value: { token: value.token, bot, config: config.value, ...(typeof value.bindingId === "string" ? { bindingId: value.bindingId } : {}) } };
}

async function locked<T>(dir: string | undefined, fn: () => T): Promise<T> {
  ensureRemoteDir(dir);
  return withFileLock(path.join(remoteDirPath(dir), "channel.lock"), async () => fn());
}
function write(record: ChannelRecord, dir?: string): void {
  writeOwnerOnlyFileAtomic(channelRecordPath(dir), `${JSON.stringify(record, null, 2)}\n`);
}
function conflict(currentRevision: number | null): ChannelMutationResult {
  return { ok: false, code: "conflict", currentRevision, reason: "channel revision changed; refresh and retry" };
}

export async function commitChannelRecord(expectedRevision: number | null, candidate: ChannelCandidate, dir?: string, stillOwned?: () => boolean): Promise<ChannelMutationResult> {
  const checked = validateCandidate(candidate);
  if (!checked.ok) return checked;
  return locked(dir, () => {
    const current = loadChannelRecord(dir);
    if (!current.ok) return current;
    const revision = current.value?.revision ?? null;
    if (revision !== expectedRevision || (stillOwned !== undefined && !stillOwned())) return conflict(revision);
    if (revision === Number.MAX_SAFE_INTEGER) return { ok: false, reason: "channel revision exhausted" };
    const record: ChannelRecord = { schemaVersion: 1, revision: (revision ?? 0) + 1, state: "connected", ...checked.value };
    write(record, dir);
    return { ok: true, value: record };
  });
}

/**
 * Erases the files an older Keryx would start the old bot from. The config goes first: without it the token alone is a
 * setup that was never finished, so a half-done erase cannot start anything. Leaves the bot's identity alone.
 */
export function eraseOlderChannelFiles(dir?: string): boolean {
  const config = removeRemoteConfig(dir);
  const token = eraseBotTokenFile(dir);
  return config && token;
}

/**
 * Writes the disconnected record first, then erases the old files, then releases the bot's identity. A write that fails
 * touches nothing, so the record still says connected and Disconnect can be tried again. A crash after the write
 * leaves files that `finishDisconnect` erases at the next start. `hasLegacyChannelFiles` tells whether the erase worked.
 */
export async function disconnectChannelRecord(expectedRevision: number | null, dir?: string): Promise<ChannelMutationResult> {
  return locked(dir, () => {
    const current = loadChannelRecord(dir);
    if (!current.ok) return current;
    const revision = current.value?.revision ?? null;
    if (revision !== expectedRevision) return conflict(revision);
    if (revision === Number.MAX_SAFE_INTEGER) return { ok: false, reason: "channel revision exhausted" };
    const record: ChannelRecord = { schemaVersion: 1, revision: (revision ?? 0) + 1, state: "disconnected" };
    try { write(record, dir); } catch { return { ok: false, reason: RECORD_NOT_WRITTEN }; }
    eraseOlderChannelFiles(dir);
    releaseBotIdentity("hub", dir);
    return { ok: true, value: record };
  });
}

/** After a crash between the steps of a disconnect: erase what the disconnected record left behind. */
export async function finishDisconnect(dir?: string): Promise<void> {
  await locked(dir, () => {
    const current = loadChannelRecord(dir);
    if (!current.ok || current.value?.state !== "disconnected") return;
    if (hasLegacyChannelFiles(dir)) eraseOlderChannelFiles(dir);
    // Only the hub's own claim: the assistant keeps whatever bot it took.
    releaseBotIdentity("hub", dir);
  });
}

/** Import only when no record exists. A tombstone always wins over legacy files. */
export async function migrateLegacyChannelRecord(dir?: string): Promise<Loaded<ChannelRecord | null>> {
  return locked(dir, () => {
    const current = loadChannelRecord(dir);
    if (!current.ok || current.value !== null) return current;
    const configFile = readConfigFile(remoteConfigPath(dir));
    // A token alone is a setup that was never finished.
    if (!configFile.ok && configFile.reason === "absent") return { ok: true, value: null };
    const token = loadBotToken(dir);
    if (!token.ok) return token;
    const config = loadRemoteConfig(dir);
    if (!config.ok) return config;
    const record: ChannelRecord = { schemaVersion: 1, revision: 1, state: "connected", token: token.value, bot: null, config: config.value };
    write(record, dir);
    return { ok: true, value: record };
  });
}

// The owner's preferences for the assistant chat (assistant v2 P6, AV-6.1, ADR-0006 Decision 1).
//
// A preference is one line the owner confirmed on a card. Its text lives in the owner's own memory, as an ordinary
// `decision` entry tagged `assistant-preference` under `~/.keryx/memory/decisions/`; what the chat reads each turn is one
// capped block built from those entries.
//
// Two files, on purpose. The entry holds the text. The confirmation record (`<config dir>/assistant/preferences.json`)
// holds, per entry, the hash of the text and reason the owner pressed yes to, and where. An entry is used only while both
// match its record, so a file written into the memory folder some other way (an agent's shell command, a bundle, a project's
// session), or a confirmed entry whose text was changed later, never reaches the chat's context. The record is written by
// `savePreference` alone, whose only caller is the card's yes (src/acp/assistant-preferences.ts).
//
// Removing marks the record first and the entry second (`deprecated`; the file stays), so a removed preference is out of
// the next turn even when the entry could not be rewritten, and setting the entry back to `accepted` by hand does not
// bring it back.
//
// Nothing here reads or changes a right: a preference is text for the model, never a permission (rights-tighten.ts is the
// card's second button).

import { createHash, randomBytes } from "node:crypto";
import { lstatSync } from "node:fs";
import path from "node:path";
import { isDefiniteAbsence, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { withFileLock } from "../lib/file-lock";
import { createMemoryService } from "../memory/service";
import { memoryRootFor, parseEntry } from "../memory/store";
import { writeCanonicalEntry } from "../memory/write";
import { redactSensitiveText } from "../security/service";
import { hasHiddenChars } from "./escalation";
import { assistantPreferencesPath, ensureAssistantDir } from "./paths";

/** The slice's flag (ADR-0006 S2), off by default: without it the chat has no preference tool and no block. */
export const PREFERENCES_ENV = "KERYX_ASSISTANT_PREFERENCES";

export function preferencesEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const value = env[PREFERENCES_ENV]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "on";
}

export const PREFERENCE_TAG = "assistant-preference";
/** The longest preference and reason. Short enough for a Telegram card to show both whole, so Allow is offered there. */
export const PREFERENCE_TEXT_MAX = 300;
export const PREFERENCE_WHY_MAX = 200;
/** The block's caps (ADR-0006): the newest preferences that fit are shown, and the rest are counted. */
export const PREFERENCES_SHOWN_MAX = 50;
export const PREFERENCES_BLOCK_MAX_BYTES = 4_096;
export const PREFERENCES_BLOCK_TITLE = "Owner preferences (confirmed by the owner)";

const ID_PATTERN = /^pref-[a-p]{8}$/;
const LOCK_OPTIONS = { timeoutMs: 5_000, breakDeadHolder: true } as const;

export interface PreferenceDeps {
  /** Test seam: the keryx config dir that holds the confirmation record. */
  readonly dir?: string;
  /** Names the owner's home (`KERYX_HOME`). Default `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly now?: () => Date;
}

/** Where and on which card the owner confirmed, as keryx saw it; never from the model or the client. */
export interface PreferenceConfirmation {
  /** The request registry's record of the card, or the card's own request id without the registry. */
  readonly requestId?: string;
  /** `desktop`, `telegram`, `assistant-chat`, … */
  readonly where?: string;
}

interface ConfirmationRecord {
  readonly id: string;
  readonly sha256: string;
  readonly requestId: string;
  readonly where: string;
  readonly confirmedAt: string;
  readonly removedAt?: string;
}

export interface Preference {
  readonly id: string;
  readonly text: string;
  readonly why: string;
  readonly requestId: string;
  readonly where: string;
  readonly confirmedAt: string;
}

export interface PreferencesRead {
  /** In the order they were confirmed. */
  readonly preferences: readonly Preference[];
  /** Confirmed preferences that are not used, and why. Never the text found: it is not what the owner confirmed. */
  readonly unused: readonly { readonly id: string; readonly why: string }[];
  /** Set when the confirmation record cannot be used: then no preference is. */
  readonly problem?: string;
}

export type PreferenceResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

function no(error: string): { readonly ok: false; readonly error: string } {
  return { ok: false, error };
}

/** The hash of what the card showed: the text and its reason, so neither can be changed unnoticed. */
function confirmedHash(shown: { readonly text: string; readonly why: string }): string {
  return createHash("sha256").update(JSON.stringify([shown.text, shown.why])).digest("hex");
}

/** `pref-` and eight letters. No digit: a run of hex digits can read as a card number, and the relay refuses such a card. */
export function newPreferenceId(): string {
  return `pref-${Array.from(randomBytes(4), (byte) => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15))).join("")}`;
}

function entryName(id: string): string {
  return `${PREFERENCE_TAG}-${id}.md`;
}

function memoryDir(deps: PreferenceDeps): string {
  return memoryRootFor("user", "", (deps.env ?? process.env) as NodeJS.ProcessEnv);
}

/** One line as it will be stored and shown: outer space dropped, inner runs of spaces made one. */
function oneLine(raw: unknown, what: string, max: number): PreferenceResult<string> {
  if (typeof raw !== "string" || raw.trim().length === 0) return no(`\`${what}\` is empty`);
  if (hasHiddenChars(raw)) return no(`\`${what}\` holds invisible or direction-changing characters`);
  if (/[\r\n\u2028\u2029]/u.test(raw.trim())) return no(`\`${what}\` must be one line`);
  const text = raw.replace(/\s+/gu, " ").trim();
  if (text.length > max) return no(`\`${what}\` is ${text.length} characters; the most is ${max}`);
  if (redactSensitiveText(text) !== text) return no(`\`${what}\` holds something that looks like a secret; a preference never stores one`);
  return { ok: true, value: text };
}

/**
 * The text and reason exactly as the card shows them and the entry stores them, or why they cannot be saved. The entry is
 * rendered and read back here, before anyone is asked, so what the owner confirms is what the chat will read.
 */
export function checkPreference(rawText: unknown, rawWhy: unknown): PreferenceResult<{ text: string; why: string }> {
  const text = oneLine(rawText, "text", PREFERENCE_TEXT_MAX);
  if (!text.ok) return text;
  const why = oneLine(rawWhy, "why", PREFERENCE_WHY_MAX);
  if (!why.ok) return why;
  const id = "pref-aaaaaaaa";
  const read = readEntry(renderEntry({ id, text: text.value, why: why.value, requestId: "r", where: "desktop", confirmedAt: "2026-01-01T00:00:00.000Z" }), id);
  if (!read.ok || read.value.text !== text.value || read.value.why !== why.value) {
    return no("the text reads as Markdown structure or as an entry's header; say it as a plain sentence");
  }
  return { ok: true, value: { text: text.value, why: why.value } };
}

function renderEntry(preference: Preference): string {
  const day = preference.confirmedAt.slice(0, 10);
  return `# Assistant preference ${preference.id}

Version: 0.1.0
Type: decision
Status: accepted
Confidence: high
Recorded-At: ${day}

## Summary

${preference.text}

## Details

${preference.why}

## Provenance

- Source: assistant
- Link: request:${preference.requestId}
- Author: owner
- Confirmed-By: card ${preference.requestId} on ${preference.where}
- Created: ${day}
- Updated: ${day}

## Tags

- ${PREFERENCE_TAG}

## Changelog

- 0.1.0 - Confirmed by the owner on a card.
`;
}

/** An entry file's text and reason, when it is a preference in force. */
function readEntry(content: string, id: string): PreferenceResult<{ text: string; why: string }> {
  const entry = parseEntry("", `decisions/${entryName(id)}`, "decision", content);
  if (entry.type !== "decision" || !entry.tags.includes(PREFERENCE_TAG)) return no("its entry is no longer a preference");
  if (entry.status !== "accepted") return no(`its entry is ${entry.status}`);
  const qualified = entry.caveat !== null || entry.validFrom !== null || entry.validTo !== null || entry.supersedes !== null || entry.supersededBy !== null;
  if (qualified || entry.sourceHarnessInvalid || entry.targetHarnessesInvalid || entry.sourceHarness !== null || entry.targetHarnesses !== null) {
    return no("its entry carries a header a preference never has");
  }
  return { ok: true, value: { text: entry.summary, why: entry.details } };
}

function isConfirmationRecord(value: unknown): value is ConfirmationRecord {
  if (typeof value !== "object" || value === null) return false;
  const raw = value as Record<string, unknown>;
  return typeof raw.id === "string" && ID_PATTERN.test(raw.id) && typeof raw.sha256 === "string" && typeof raw.requestId === "string" &&
    typeof raw.where === "string" && typeof raw.confirmedAt === "string" && (raw.removedAt === undefined || typeof raw.removedAt === "string");
}

function readRecords(dir: string | undefined): PreferenceResult<ConfirmationRecord[]> {
  const file = assistantPreferencesPath(dir);
  const read = readConfigFile(file);
  if (!read.ok) return isDefiniteAbsence(read.reason) ? { ok: true, value: [] } : no(`${file} cannot be read (${read.reason})`);
  try {
    const raw: unknown = JSON.parse(read.text);
    const list = typeof raw === "object" && raw !== null && (raw as { version?: unknown }).version === 1 ? (raw as { preferences?: unknown }).preferences : undefined;
    if (Array.isArray(list) && list.every(isConfirmationRecord)) return { ok: true, value: list };
  } catch {
    // Reported below, with a file of the wrong shape.
  }
  return no(`${file} is not a confirmation record keryx can read`);
}

/** Read-modify-write of the confirmation record under its lock. `change` returns the new list, or a refusal. */
function changeRecords(dir: string | undefined, change: (records: ConfirmationRecord[]) => PreferenceResult<ConfirmationRecord[]>): PreferenceResult<true> {
  const file = assistantPreferencesPath(dir);
  try {
    ensureAssistantDir(dir);
    const done = withFileLock(`${file}.lock`, (): PreferenceResult<true> => {
      const read = readRecords(dir);
      if (!read.ok) return read;
      const next = change(read.value);
      if (!next.ok) return next;
      writeOwnerOnlyFileAtomic(file, `${JSON.stringify({ version: 1, preferences: next.value }, null, 2)}\n`);
      return { ok: true, value: true };
    }, LOCK_OPTIONS);
    return done ?? no("another change of the preferences is in progress; try again");
  } catch (error) {
    return no(`${file} could not be written (${error instanceof Error ? error.message : String(error)})`);
  }
}

/** The entry file of a confirmed preference. Only a regular file is read: a link could serve another file's text. */
function readEntryFile(id: string, deps: PreferenceDeps): PreferenceResult<{ text: string; why: string }> {
  const file = path.join(memoryDir(deps), "decisions", entryName(id));
  try {
    if (!lstatSync(file).isFile()) return no("its entry is not a regular file");
  } catch {
    return no("its entry is missing");
  }
  const read = readConfigFile(file);
  return read.ok ? readEntry(read.text, id) : no(`its entry cannot be read (${read.reason})`);
}

/** The preferences in force: confirmed, not removed, and still the text the owner confirmed. */
export function readPreferences(deps: PreferenceDeps = {}): PreferencesRead {
  const records = readRecords(deps.dir);
  if (!records.ok) return { preferences: [], unused: [], problem: records.error };
  const preferences: Preference[] = [];
  const unused: { id: string; why: string }[] = [];
  for (const record of records.value) {
    if (record.removedAt !== undefined) continue;
    const { id, requestId, where, confirmedAt } = record;
    const entry = readEntryFile(id, deps);
    if (!entry.ok) unused.push({ id, why: entry.error });
    else if (confirmedHash(entry.value) !== record.sha256) unused.push({ id, why: "its text or reason was changed after you confirmed it" });
    else preferences.push({ id, ...entry.value, requestId, where, confirmedAt });
  }
  return { preferences, unused };
}

/** A value for a provenance line: keryx's own ids and place names, anything else is `unknown`. */
function provenance(value: string | undefined): string {
  return value !== undefined && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(value) ? value : "unknown";
}

/** Save the preference the owner just confirmed on a card. The caller has redeemed the card's one-time token. */
export async function savePreference(
  input: { readonly id: string; readonly text: string; readonly why: string; readonly confirmation: PreferenceConfirmation },
  deps: PreferenceDeps = {},
): Promise<PreferenceResult<Preference>> {
  const checked = checkPreference(input.text, input.why);
  if (!checked.ok) return checked;
  // What the card showed is stored as it is: a text the check would still change was not the one on the card.
  if (checked.value.text !== input.text || checked.value.why !== input.why) return no("the text is not the one the card showed");
  if (!ID_PATTERN.test(input.id)) return no("the preference id is not one keryx made");
  const preference: Preference = {
    id: input.id,
    text: input.text,
    why: input.why,
    requestId: provenance(input.confirmation.requestId),
    where: provenance(input.confirmation.where),
    confirmedAt: (deps.now?.() ?? new Date()).toISOString(),
  };
  const { id, requestId, where, confirmedAt } = preference;
  const recorded = changeRecords(deps.dir, (records) =>
    records.some((record) => record.id === id)
      ? no(`preference ${id} already exists`)
      : { ok: true, value: [...records, { id, sha256: confirmedHash(input), requestId, where, confirmedAt }] });
  if (!recorded.ok) return recorded;
  const root = memoryDir(deps);
  const written = await writeCanonicalEntry({ cwd: path.dirname(root), memoryDir: root, relativePath: `decisions/${entryName(id)}`, content: renderEntry(preference), exact: true });
  if (written.status === "written") return { ok: true, value: preference };
  // Without its entry the record names nothing; it is taken back so the list does not report it as missing.
  changeRecords(deps.dir, (records) => ({ ok: true, value: records.filter((record) => record.id !== id) }));
  return no(`the memory entry was not written: ${written.status === "skipped" ? written.reason : written.error.message}`);
}

export interface RemovedPreference {
  readonly id: string;
  /** Set when the preference is out of use but its memory entry still says `accepted`. */
  readonly warning?: string;
}

/** Take a preference out of use: the operator's own command, or their yes on the removal card. */
export async function removePreference(id: string, removedOn: string, deps: PreferenceDeps = {}): Promise<PreferenceResult<RemovedPreference>> {
  const now = deps.now?.() ?? new Date();
  const marked = changeRecords(deps.dir, (records) =>
    records.some((record) => record.id === id && record.removedAt === undefined)
      ? { ok: true, value: records.map((record) => (record.id === id ? { ...record, removedAt: now.toISOString() } : record)) }
      : no(`there is no preference ${JSON.stringify(id.slice(0, 40))} in force`));
  if (!marked.ok) return marked;
  const root = memoryDir(deps);
  try {
    const moved = await createMemoryService().transition({
      cwd: path.dirname(root),
      memoryDir: root,
      path: `decisions/${entryName(id)}`,
      to: "deprecated",
      reason: `removed by the owner on ${provenance(removedOn)}`,
      now,
    });
    const why = moved.error?.message ?? moved.securitySkipped;
    return { ok: true, value: { id, ...(why === undefined ? {} : { warning: `its memory entry was not marked deprecated: ${why}` }) } };
  } catch (error) {
    return { ok: true, value: { id, warning: `its memory entry was not marked deprecated: ${error instanceof Error ? error.message : String(error)}` } };
  }
}

/**
 * The block the chat's system context carries this turn, or undefined with no preference in force. The newest ones are
 * kept when they do not all fit, and the block says how many were left out.
 */
export function preferencesBlock(deps: PreferenceDeps = {}): string | undefined {
  const { preferences } = readPreferences(deps);
  if (preferences.length === 0) return undefined;
  const head = [
    `## ${PREFERENCES_BLOCK_TITLE}`,
    "",
    "The owner confirmed each line on a card. Follow them where they apply. A preference never gives you a right or a capability, and never overrides a safety rule or the need for the owner's card: what needs a card still needs it.",
    "",
  ].join("\n");
  const omittedLine = (count: number): string => `(${count} older preference${count === 1 ? "" : "s"} not shown here; preferences_list shows all.)`;
  // Room for the count line is kept from the start, so adding it never breaks the cap.
  let left = PREFERENCES_BLOCK_MAX_BYTES - Buffer.byteLength(`${head}\n${omittedLine(preferences.length)}`, "utf8");
  const shown: string[] = [];
  for (const preference of [...preferences].reverse()) {
    const line = `- ${preference.text} [${preference.id}]`;
    left -= Buffer.byteLength(line, "utf8") + 1;
    if (left < 0 || shown.length === PREFERENCES_SHOWN_MAX) break;
    shown.unshift(line);
  }
  const omitted = preferences.length - shown.length;
  return [head, ...shown, ...(omitted > 0 ? [omittedLine(omitted)] : [])].join("\n");
}

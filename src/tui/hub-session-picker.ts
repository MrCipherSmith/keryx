// The Session Switcher of the full-screen shell with the "From Hub" group
// (hub-session-sync specification 5.4.2).
//
// The switcher's modal takes one flat list of rows and answers with the value
// of the chosen one. This module builds that list from the local rows and the
// group `session/sync/hub-picker.ts` loaded, and reads a chosen value back as
// "this local session", "this Hub session" or "nothing to open".
//
// Order: the local rows as they were given, one heading row, then the Hub rows,
// or one row with the reason the group could not be loaded, or one row saying
// the Hub holds nothing, or, while the Hub is still asked, one row saying so.
// The heading and those single rows are not sessions: they are never the
// selected row, and choosing one opens nothing. When the loaded group leaves
// no session at all to choose, a first row says that no session is saved here.
//
// It also words what follows a chosen Hub row: the question about another
// repository, and the line printed after the restore.
//
// Pure: no rendering, no request, no file.

import { terminalSafe } from "../lib/terminal-safe";
import { shortSessionId } from "../session/store";
import {
  HUB_PICKER_HEADING,
  HUB_PICKER_TRUNCATED_LINE,
  describeRepositoryMismatch,
  hubPickerGroupLine,
  type HubPickerGroup,
  type RestoreFromPickerResult,
} from "../session/sync/hub-picker";
import { modelUnavailableLine, type RepositoryMismatchQuestion } from "../session/sync/restore";

/** One row of the switcher: the shape the modal's list takes. */
export interface SessionPickerRow {
  /** What the modal answers with when the row is chosen. For a local row, the session id. */
  value: string;
  label: string;
  description: string;
  /** Lower-cased text a typed filter is matched against. */
  search: string;
}

/** What a chosen row stands for. */
export type PickedSession = { kind: "local"; sessionId: string } | { kind: "hub"; hubSessionId: string } | { kind: "none" };

// A local session id names a directory, so it holds no "/": these values cannot be one.
const HUB_VALUE_PREFIX = "@hub/";
const HUB_SESSION_VALUE_PREFIX = `${HUB_VALUE_PREFIX}session/`;
const HEADING_VALUE = `${HUB_VALUE_PREFIX}heading`;
const PENDING_VALUE = `${HUB_VALUE_PREFIX}pending`;
const LINE_VALUE = `${HUB_VALUE_PREFIX}line`;
const TRUNCATED_VALUE = `${HUB_VALUE_PREFIX}truncated`;
const NO_LOCAL_VALUE = `${HUB_VALUE_PREFIX}no-local`;
/** The rows that say what state the Hub's list is in. */
const STATE_VALUES: ReadonlySet<string> = new Set([PENDING_VALUE, LINE_VALUE, TRUNCATED_VALUE]);

const NO_SAVED_SESSIONS = "No saved sessions in this project.";

/** A row that is not a session. Its empty `search` matches no typed filter. */
const inert = (value: string, label: string): SessionPickerRow => ({ value, label, description: "", search: "" });

/** The group while the Hub's list is awaited: the switcher is open with the local rows meanwhile. */
export const HUB_GROUP_PENDING = { kind: "pending" } as const;
/** What the switcher shows under the heading: the loaded group, or that it is still awaited. */
export type HubGroupView = HubPickerGroup | typeof HUB_GROUP_PENDING;

const PENDING_LINE = "loading the sessions on the Hub…";

/**
 * The switcher's rows: `local` first and unchanged, then the "From Hub" heading
 * and what the group holds. Without a group (the group was not asked for) the
 * local rows are returned as they are.
 */
export function mergeHubPickerOptions(local: readonly SessionPickerRow[], group: HubGroupView | undefined): SessionPickerRow[] {
  if (group === undefined) return [...local];
  const heading = inert(HEADING_VALUE, `── ${HUB_PICKER_HEADING} ──`);
  if (group.kind === "pending") return [...local, heading, inert(PENDING_VALUE, `   ${PENDING_LINE}`)];
  // Nothing to choose, here or on the Hub: the list says so itself, in the words of `emptySessionPickerNotice`.
  const nothing = local.length === 0 && (group.kind !== "rows" || group.rows.length === 0) ? [inert(NO_LOCAL_VALUE, NO_SAVED_SESSIONS)] : [];
  if (group.kind !== "rows") return [...nothing, ...local, heading, inert(LINE_VALUE, `   ${hubPickerGroupLine(group) ?? ""}`)];
  const rows = group.rows.map((row): SessionPickerRow => ({
    value: `${HUB_SESSION_VALUE_PREFIX}${row.hubSessionId}`,
    label: row.title,
    description: row.detail,
    search: `${HUB_PICKER_HEADING} ${row.label}`.toLowerCase(),
  }));
  return [...nothing, ...local, heading, ...rows, ...(group.truncated ? [inert(TRUNCATED_VALUE, `   ${HUB_PICKER_TRUNCATED_LINE}`)] : [])];
}

/**
 * A row a typed filter does not hide: the one that says the Hub's list is
 * loading, could not be loaded, is empty, or holds more than is listed. Without
 * it a filter that finds nothing reads as "no such session anywhere".
 */
export function staysUnderFilter(row: SessionPickerRow): boolean {
  return STATE_VALUES.has(row.value);
}

/** Whether the Hub's rows may still join these rows. */
export function isHubGroupAwaited(rows: readonly SessionPickerRow[]): boolean {
  return rows.some((row) => row.value === PENDING_VALUE);
}

/** The session a chosen value stands for; `none` for a cancelled picker, the heading and the rows that are not sessions. */
export function pickedSession(value: string | undefined): PickedSession {
  if (value === undefined || value.length === 0) return { kind: "none" };
  if (value.startsWith(HUB_SESSION_VALUE_PREFIX)) {
    const hubSessionId = value.slice(HUB_SESSION_VALUE_PREFIX.length);
    return hubSessionId.length > 0 ? { kind: "hub", hubSessionId } : { kind: "none" };
  }
  if (value.startsWith(HUB_VALUE_PREFIX)) return { kind: "none" };
  return { kind: "local", sessionId: value };
}

// ── The selection ───────────────────────────────────────────────────────────
//
// The list widget highlights one of its rows whatever the row is. A heading
// that is highlighted reads as a choice, and Enter on it would close the
// switcher with nothing opened; so the highlight is kept on session rows.

/** A row that opens a session: a local row or a Hub row. */
export function isSessionRow(row: SessionPickerRow): boolean {
  return pickedSession(row.value).kind !== "none";
}

/** The row a list opens on: the first session row; nothing when no row is a session. */
export function firstSessionRow(rows: readonly SessionPickerRow[]): number | undefined {
  const index = rows.findIndex(isSessionRow);
  return index >= 0 ? index : undefined;
}

/**
 * The session row one step up (`-1`) or down (`1`) from `from`, passing over
 * the rows that are not sessions and wrapping round the ends. `from` itself
 * when it is the only session row; nothing when no row is a session.
 */
export function nextSessionRow(rows: readonly SessionPickerRow[], from: number, step: 1 | -1): number | undefined {
  const count = rows.length;
  for (let distance = 1; distance <= count; distance += 1) {
    const index = (((from + step * distance) % count) + count) % count;
    const row = rows[index];
    if (row !== undefined && isSessionRow(row)) return index;
  }
  return undefined;
}

// ── A chosen Hub row ────────────────────────────────────────────────────────

/** The answer that restores into another repository; anything else, Esc included, creates nothing. */
export const RESTORE_ANYWAY_CHOICE = "restore-anyway";
const KEEP_CURRENT_CHOICE = "keep-current";

/** The choice menu's request shape this module fills; the shell's own menu takes it as it is. */
export interface RepositoryMismatchChoice {
  title: string;
  body: string;
  cancelId: string;
  options: { id: string; label: string; description: string; preselected: boolean }[];
}

/**
 * The question the shell's choice menu asks before a session recorded in
 * another repository is restored here. It names both repositories; no answer is
 * highlighted when it opens, and Esc is a no.
 */
export function repositoryMismatchChoice(question: RepositoryMismatchQuestion): RepositoryMismatchChoice {
  return {
    title: "Restore into another repository?",
    body: describeRepositoryMismatch(question),
    cancelId: KEEP_CURRENT_CHOICE,
    options: [
      { id: KEEP_CURRENT_CHOICE, label: "No, keep the current session", description: "Nothing is created.", preselected: false },
      { id: RESTORE_ANYWAY_CHOICE, label: "Yes, restore it here", description: "The session records that you confirmed it, with the time.", preselected: false },
    ],
  };
}

/** What the shell prints after a chosen Hub row was restored, declined or refused. */
export function restoreOutcomeNotice(result: RestoreFromPickerResult): string {
  if (result.kind === "opened") {
    const restored = `Restored from the Hub as a new local session ${shortSessionId(result.sessionId)} · ${result.title}\n`;
    return result.modelUnavailable === undefined ? restored : `${restored}${terminalSafe(modelUnavailableLine(result.modelUnavailable)).text}\n`;
  }
  if (result.kind === "declined") return "Nothing was created.\nStaying in the current session.\n";
  return `${terminalSafe(result.message).text}\nStaying in the current session.\n`;
}

/**
 * What the shell prints after a switcher that held no session at all was
 * closed: no local session, and no Hub row to choose. Nothing when there was a
 * session to choose.
 */
export function emptySessionPickerNotice(localCount: number, group: HubPickerGroup | undefined): string | undefined {
  if (localCount > 0 || (group?.kind === "rows" && group.rows.length > 0)) return undefined;
  // A group of no rows is a cut page that held only sessions listed as local: the Hub holds more.
  const line = group === undefined ? undefined : (hubPickerGroupLine(group) ?? HUB_PICKER_TRUNCATED_LINE);
  return `${NO_SAVED_SESSIONS}\n${line === undefined ? "" : `${HUB_PICKER_HEADING}: ${line}\n`}`;
}

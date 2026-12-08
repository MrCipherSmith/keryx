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
// the Hub holds nothing. The heading and those single rows are not sessions:
// choosing one opens nothing.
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
import type { RepositoryMismatchQuestion } from "../session/sync/restore";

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
const LINE_VALUE = `${HUB_VALUE_PREFIX}line`;
const TRUNCATED_VALUE = `${HUB_VALUE_PREFIX}truncated`;

/** A row that is not a session. Its empty `search` keeps it out of a filtered list. */
const inert = (value: string, label: string): SessionPickerRow => ({ value, label, description: "", search: "" });

/**
 * The switcher's rows: `local` first and unchanged, then the "From Hub" heading
 * and what the group holds. Without a group (the group was not asked for) the
 * local rows are returned as they are.
 */
export function mergeHubPickerOptions(local: readonly SessionPickerRow[], group: HubPickerGroup | undefined): SessionPickerRow[] {
  if (group === undefined) return [...local];
  const heading = inert(HEADING_VALUE, `── ${HUB_PICKER_HEADING} ──`);
  if (group.kind !== "rows") return [...local, heading, inert(LINE_VALUE, `   ${hubPickerGroupLine(group) ?? ""}`)];
  const rows = group.rows.map((row): SessionPickerRow => ({
    value: `${HUB_SESSION_VALUE_PREFIX}${row.hubSessionId}`,
    label: row.title,
    description: row.detail,
    search: `${HUB_PICKER_HEADING} ${row.label}`.toLowerCase(),
  }));
  return [...local, heading, ...rows, ...(group.truncated ? [inert(TRUNCATED_VALUE, `   ${HUB_PICKER_TRUNCATED_LINE}`)] : [])];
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
  if (result.kind === "opened") return `Restored from the Hub as a new local session ${shortSessionId(result.sessionId)} · ${result.title}\n`;
  if (result.kind === "declined") return "Nothing was created.\nStaying in the current session.\n";
  return `${terminalSafe(result.message).text}\nStaying in the current session.\n`;
}

/**
 * What the shell says instead of opening the switcher when it would hold no
 * session at all: no local session, and no Hub row to choose. Nothing when
 * there is a session to choose.
 */
export function emptySessionPickerNotice(localCount: number, group: HubPickerGroup | undefined): string | undefined {
  if (localCount > 0 || group?.kind === "rows") return undefined;
  const line = group === undefined ? undefined : hubPickerGroupLine(group);
  return `No saved sessions in this project.\n${line === undefined ? "" : `${HUB_PICKER_HEADING}: ${line}\n`}`;
}

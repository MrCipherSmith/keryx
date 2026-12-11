// `/sessions` in the readline shell (hub-session-sync specification 5.4.2).
//
// The full-screen shell has a modal for this; a line reader has a numbered
// list. The handler prints the local sessions of the checkout and, after them,
// the "From Hub" group as one list numbered through, reads one line (a number,
// or an empty line to cancel) and answers with the session the shell should
// switch to. A Hub row is restored first; when it was recorded in another
// repository the person is asked y/N, with both repositories named, before
// anything is created.
//
// When the group cannot be loaded it is one line with the reason, and the
// local rows can be chosen as before.
//
// Both parts of the list are capped, so a Hub with many sessions does not push
// the local rows off the screen; the rest is counted, with the command that
// lists it.
//
// The handler switches nothing itself: the shell does, through its own session
// switch. The output and the line reader are passed in, and so is everything
// the group and the restore need (`session/sync/hub-picker.ts`).

import { terminalSafe } from "../lib/terminal-safe";
import { listSessions, shortSessionId, type SessionSummary } from "../session/store";
import type { CheckoutGitState } from "../session/sync/git-state";
import {
  HUB_PICKER_HEADING,
  HUB_PICKER_TRUNCATED_LINE,
  describeRepositoryMismatch,
  hubPickerGroupLine,
  loadHubPickerGroup,
  restoreFromPicker,
  type HubPickerCheckout,
  type HubPickerGroup,
  type RestoreFromPickerInput,
} from "../session/sync/hub-picker";
import { modelUnavailableLine } from "../session/sync/restore";

/** Local sessions listed; the newest first. The rest are named by their count. */
export const READLINE_SESSIONS_LOCAL_LIMIT = 20;
/** Hub sessions listed, in the Hub's order. The rest are named by their count, as the local ones are. */
export const READLINE_SESSIONS_HUB_LIMIT = 20;

export interface ReadlineSessionsInput extends HubPickerCheckout {
  /** The session the shell has open; marked in the list, and choosing it switches nowhere. */
  currentSessionId?: string;
  /** Writes text to the person. The text ends its own lines. */
  print: (text: string) => void;
  /** Shows `question` and reads one line; `undefined` at the end of input. */
  prompt: (question: string) => Promise<string | undefined>;
  now?: () => Date;
  collectGitState?: (projectPath: string) => Promise<CheckoutGitState | undefined>;
  /** Whether this machine can run the model a restored session was recorded with (`hubRestoreModelCheck`). */
  isModelConfigured?: RestoreFromPickerInput["isModelConfigured"];
  /** The longest the Hub's list is waited for. */
  waitMs?: number;
  waitSignal?: (milliseconds: number) => AbortSignal;
}

/** What the shell does next: switch to a session of the checkout, or stay where it is. */
export type ReadlineSessionsChoice =
  | { kind: "switch"; sessionId: string }
  | { kind: "none" };

type Target = { kind: "local"; sessionId: string } | { kind: "hub"; hubSessionId: string };

const NONE: ReadlineSessionsChoice = { kind: "none" };
const MAX_LOCAL_TITLE_CHARS = 56;
const safe = (text: string): string => terminalSafe(text).text;

function clip(text: string, width: number): string {
  const characters = Array.from(text);
  return characters.length > width ? `${characters.slice(0, width - 1).join("")}…` : text;
}

function localLine(number: number, summary: SessionSummary, open: boolean): string {
  const updated = summary.updatedAt.slice(0, 16).replace("T", " ");
  const messages = `${summary.messageCount} ${summary.messageCount === 1 ? "message" : "messages"}`;
  return `  ${number}. ${safe(clip(summary.title, MAX_LOCAL_TITLE_CHARS))}  ·  ${shortSessionId(summary.id)} · updated ${safe(updated)} · ${messages}${open ? "  (open)" : ""}\n`;
}

/** Prints the local part of the list, which needs nothing from the Hub, and returns what each number stands for. */
function printLocalList(input: ReadlineSessionsInput, local: readonly SessionSummary[]): Target[] {
  const targets: Target[] = [];
  const listed = local.slice(0, READLINE_SESSIONS_LOCAL_LIMIT);
  input.print(listed.length > 0 ? "Sessions of this checkout:\n" : "No saved sessions in this project.\n");
  for (const summary of listed) {
    targets.push({ kind: "local", sessionId: summary.id });
    input.print(localLine(targets.length, summary, summary.id === input.currentSessionId));
  }
  if (local.length > listed.length) input.print(`  … and ${local.length - listed.length} older: keryx sessions list\n`);
  return targets;
}

/** Prints the "From Hub" part after the local rows and adds its rows to `targets`, numbered on from them. */
function printHubList(input: ReadlineSessionsInput, group: HubPickerGroup, targets: Target[]): void {
  input.print(`${HUB_PICKER_HEADING}:\n`);
  if (group.kind !== "rows") {
    input.print(`  ${safe(hubPickerGroupLine(group) ?? "")}\n`);
    return;
  }
  const hubListed = group.rows.slice(0, READLINE_SESSIONS_HUB_LIMIT);
  for (const row of hubListed) {
    targets.push({ kind: "hub", hubSessionId: row.hubSessionId });
    input.print(`  ${targets.length}. ${safe(row.label)}\n`);
  }
  const unlisted = group.rows.length - hubListed.length;
  // The picker read one page: when the Hub holds more than that page, the count is a lower bound.
  if (unlisted > 0) input.print(`  … and ${group.truncated ? "at least " : ""}${unlisted} more on the Hub: keryx sessions list --hub\n`);
  else if (group.truncated) input.print(`  ${HUB_PICKER_TRUNCATED_LINE}\n`);
}

/** The target a typed line names: whole digits, from 1 to the length of the list. */
function chosen(line: string, targets: readonly Target[]): Target | undefined {
  if (!/^\d{1,6}$/.test(line)) return undefined;
  return targets[Number(line) - 1];
}

/** The part of the input the group and the restore share. */
function checkoutOf(input: ReadlineSessionsInput): HubPickerCheckout {
  return {
    cwd: input.cwd,
    ...(input.dataDir !== undefined ? { dataDir: input.dataDir } : {}),
    resolveBinding: input.resolveBinding,
    env: input.env,
    ...(input.fetch !== undefined ? { fetch: input.fetch } : {}),
    ...(input.timeoutSignal !== undefined ? { timeoutSignal: input.timeoutSignal } : {}),
  };
}

async function restore(input: ReadlineSessionsInput, hubSessionId: string): Promise<ReadlineSessionsChoice> {
  const result = await restoreFromPicker({
    ...checkoutOf(input),
    ...(input.now !== undefined ? { now: input.now } : {}),
    ...(input.collectGitState !== undefined ? { collectGitState: input.collectGitState } : {}),
    hubSessionId,
    ...(input.isModelConfigured !== undefined ? { isModelConfigured: input.isModelConfigured } : {}),
    // The end of input is a no: nothing is created without a typed yes.
    confirmRepositoryMismatch: async (question) => /^y(es)?$/i.test(((await input.prompt(`${describeRepositoryMismatch(question)} [y/N] `)) ?? "").trim()),
  });
  if (result.kind === "declined") {
    input.print("Nothing was created. Kept the current session.\n");
    return NONE;
  }
  if (result.kind === "refused") {
    input.print(`${safe(result.message)}\nKept the current session.\n`);
    return NONE;
  }
  input.print(`Restored from the Hub as a new local session ${shortSessionId(result.sessionId)} · ${safe(result.title)}\n`);
  if (result.modelUnavailable !== undefined) input.print(`${safe(modelUnavailableLine(result.modelUnavailable))}\n`);
  return { kind: "switch", sessionId: result.sessionId };
}

/**
 * `/sessions` for a line reader: prints the list, reads one line, restores a
 * chosen Hub row, and answers with the session to switch to. Reads no line when
 * there is nothing to choose.
 */
export async function runReadlineSessions(input: ReadlineSessionsInput): Promise<ReadlineSessionsChoice> {
  // Started first so the Hub works while the local rows, which need no network, are printed.
  const pendingGroup = loadHubPickerGroup({
    ...checkoutOf(input),
    ...(input.waitMs !== undefined ? { waitMs: input.waitMs } : {}),
    ...(input.waitSignal !== undefined ? { waitSignal: input.waitSignal } : {}),
  });
  const targets = printLocalList(input, listSessions(input.cwd, input.dataDir));
  printHubList(input, await pendingGroup, targets);
  if (targets.length === 0) return NONE;

  const line = ((await input.prompt("Open which session? Type its number, or press Enter to cancel: ")) ?? "").trim();
  if (line.length === 0) return NONE;
  const target = chosen(line, targets);
  if (target === undefined) {
    input.print("No session has that number. Type /sessions to see the list again.\n");
    return NONE;
  }
  if (target.kind === "hub") return restore(input, target.hubSessionId);
  if (target.sessionId === input.currentSessionId) {
    input.print("That session is already open.\n");
    return NONE;
  }
  return { kind: "switch", sessionId: target.sessionId };
}

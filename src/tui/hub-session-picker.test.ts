// The Session Switcher rows of the full-screen shell with the "From Hub" group
// (hub-session-sync specification 5.4.2; flow 534 AC9): the order of the merged
// list, the rows that are not sessions, and the way back from a chosen row.

import { describe, expect, test } from "bun:test";
import type { HubPickerGroup, HubPickerRow } from "../session/sync/hub-picker";
import { commandsForMode } from "../commands/agent-commands";
import { SESSION_SCHEMA_VERSION, shortSessionId, type SessionSummary } from "../session/store";
import { createShellChrome } from "./shell-chrome";
import { pickSessionInTui } from "./tui-shell";
import {
  RESTORE_ANYWAY_CHOICE,
  emptySessionPickerNotice,
  mergeHubPickerOptions,
  pickedSession,
  repositoryMismatchChoice,
  restoreOutcomeNotice,
  type SessionPickerRow,
} from "./hub-session-picker";

const local = (id: string, title: string): SessionPickerRow => ({ value: id, label: `${title}  ·  ${id.slice(0, 8)}`, description: "updated 2026-12-08 10:00", search: `${id} ${title}`.toLowerCase() });
const hubRow = (hubSessionId: string, title: string): HubPickerRow => ({
  hubSessionId, title, detail: "Owner · laptop · synced 2026-12-08 09:30 · private", label: `${title}  ·  Owner · laptop · synced 2026-12-08 09:30 · private`,
});

const LOCALS = [local("11111111-aaaa-4aaa-8aaa-111111111111", "First local"), local("22222222-bbbb-4bbb-8bbb-222222222222", "Second local")];
const ROWS: HubPickerGroup = { kind: "rows", rows: [hubRow("hub-a", "Stored one"), hubRow("hub-b", "Stored two")], truncated: false };

const kinds = (options: readonly SessionPickerRow[]): string[] => options.map((option) => pickedSession(option.value).kind);

describe("mergeHubPickerOptions", () => {
  test("the local rows come first and unchanged, then one heading row, then the Hub rows in their order", () => {
    const merged = mergeHubPickerOptions(LOCALS, ROWS);

    expect(merged.slice(0, 2)).toEqual(LOCALS);
    expect(merged).toHaveLength(5);
    expect(merged[2]?.label).toContain("From Hub");
    expect(merged.slice(3).map((option) => option.label)).toEqual(["Stored one", "Stored two"]);
    expect(merged.slice(3).map((option) => option.description)).toEqual([hubRow("x", "x").detail, hubRow("x", "x").detail]);
    expect(kinds(merged)).toEqual(["local", "local", "none", "hub", "hub"]);
    // Every row has its own value, so a choice names one row.
    expect(new Set(merged.map((option) => option.value)).size).toBe(merged.length);
  });

  test("a group that cannot be loaded is the heading and one row with the reason; the local rows stay", () => {
    const merged = mergeHubPickerOptions(LOCALS, { kind: "unavailable", reason: "not-connected", message: "This checkout is not connected to a Team Hub." });

    expect(merged.slice(0, 2)).toEqual(LOCALS);
    expect(merged).toHaveLength(4);
    expect(merged[2]?.label).toContain("From Hub");
    expect(merged[3]?.label).toContain("This checkout is not connected to a Team Hub.");
    expect(kinds(merged)).toEqual(["local", "local", "none", "none"]);
  });

  test("an empty Hub is the heading and one row that says so", () => {
    const merged = mergeHubPickerOptions(LOCALS, { kind: "empty", shownAsLocal: 0 });

    expect(merged).toHaveLength(4);
    expect(merged[3]?.label).toContain("no sessions on the Hub");
    expect(kinds(merged)).toEqual(["local", "local", "none", "none"]);
  });

  test("a list the Hub cut is followed by one row that says so", () => {
    const merged = mergeHubPickerOptions(LOCALS, { ...ROWS, truncated: true });

    expect(merged).toHaveLength(6);
    expect(merged[5]?.label).toContain("keryx sessions list --hub");
    expect(pickedSession(merged[5]?.value)).toEqual({ kind: "none" });
  });

  test("without a group the local rows are returned as they are", () => {
    expect(mergeHubPickerOptions(LOCALS, undefined)).toEqual(LOCALS);
  });

  test("a typed filter finds Hub rows by their text and by `hub`, and never the heading or the reason row", () => {
    const merged = mergeHubPickerOptions(LOCALS, ROWS);
    const matching = (query: string): string[] => merged.filter((option) => option.search.includes(query)).map((option) => option.label);

    expect(matching("stored two")).toEqual(["Stored two"]);
    expect(matching("hub")).toEqual(["Stored one", "Stored two"]);
    expect(matching("laptop")).toEqual(["Stored one", "Stored two"]);
    const reason = mergeHubPickerOptions(LOCALS, { kind: "unavailable", reason: "token-missing", message: "No Hub token found." });
    expect(reason.filter((option) => option.search.includes("hub")).map((option) => option.label)).toEqual([]);
  });
});

describe("pickedSession", () => {
  test("a local row maps back to its session and a Hub row to its Hub session", () => {
    const merged = mergeHubPickerOptions(LOCALS, ROWS);

    expect(pickedSession(merged[1]?.value)).toEqual({ kind: "local", sessionId: "22222222-bbbb-4bbb-8bbb-222222222222" });
    expect(pickedSession(merged[4]?.value)).toEqual({ kind: "hub", hubSessionId: "hub-b" });
  });

  test("the heading, the reason row, the empty row and a cancelled picker open nothing", () => {
    const withReason = mergeHubPickerOptions(LOCALS, { kind: "unavailable", reason: "hub-unreachable", message: "The Hub did not answer." });
    const withEmpty = mergeHubPickerOptions(LOCALS, { kind: "empty", shownAsLocal: 2 });

    for (const value of [withReason[2]?.value, withReason[3]?.value, withEmpty[2]?.value, withEmpty[3]?.value, undefined, ""]) {
      expect(pickedSession(value)).toEqual({ kind: "none" });
    }
  });

  test("a Hub session id is taken whole, whatever characters it holds", () => {
    const [, row] = mergeHubPickerOptions([], { kind: "rows", rows: [hubRow("odd/id @hub/heading", "Odd")], truncated: false });
    expect(pickedSession(row?.value)).toEqual({ kind: "hub", hubSessionId: "odd/id @hub/heading" });
  });
});

describe("after a Hub row is chosen", () => {
  test("the question about another repository names both, highlights no answer, and Esc is the no", () => {
    const choice = repositoryMismatchChoice({ recorded: "git.example.test/team/recorded-repo", current: "git.example.test/team/other-repo" });

    expect(choice.body).toContain("git.example.test/team/recorded-repo");
    expect(choice.body).toContain("git.example.test/team/other-repo");
    expect(choice.options.map((option) => option.id)).toContain(RESTORE_ANYWAY_CHOICE);
    expect(choice.cancelId).not.toBe(RESTORE_ANYWAY_CHOICE);
    expect(choice.options.map((option) => option.id)).toContain(choice.cancelId);
    expect(choice.options.every((option) => option.preselected === false)).toBe(true);
  });

  test("the line after the restore: the new session, a declined question, or the reason", () => {
    const id = "33333333-cccc-4ccc-8ccc-333333333333";
    expect(restoreOutcomeNotice({ kind: "opened", sessionId: id, sessionDir: "/data/sessions/key/x", title: "Stored one" })).toBe(`Restored from the Hub as a new local session ${shortSessionId(id)} · Stored one\n`);
    expect(restoreOutcomeNotice({ kind: "declined" })).toBe("Nothing was created.\nStaying in the current session.\n");
    const refused = restoreOutcomeNotice({ kind: "refused", reason: "not-found", message: "Session not found\u001b[2J or not shared with you." });
    expect(refused).toContain("Session not found");
    expect(refused).toContain("Staying in the current session.");
    expect(refused).not.toContain("\u001b");
  });
});

// The real Session Switcher modal of the full-screen shell, given the group: what it shows and what a
// chosen row comes back as. Skipped where the terminal UI library cannot be loaded.
async function loadOpenTui(): Promise<{ core: typeof import("@opentui/core"); testing: typeof import("@opentui/core/testing") } | undefined> {
  try {
    return { core: await import("@opentui/core"), testing: await import("@opentui/core/testing") };
  } catch {
    return undefined;
  }
}
const OTUI = await loadOpenTui();

describe.skipIf(OTUI === undefined)("the Session Switcher modal with the group", () => {
  const summary = (id: string, title: string): SessionSummary => ({
    id, title, projectPath: "/work/repo", projectKey: "fixture-project-key", createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T11:00:00.000Z",
    messageCount: 2, archiveMessageCount: 2, compactCount: 0, schemaVersion: SESSION_SCHEMA_VERSION,
  });
  const SESSIONS = [summary("sess-local-11111111", "Local parser work")];

  async function open(group: HubPickerGroup) {
    if (OTUI === undefined) throw new Error("unreachable: the block is skipped without the terminal UI library");
    const setup = await OTUI.testing.createTestRenderer({ width: 120, height: 40 });
    const chrome = await createShellChrome(OTUI.core, setup.renderer, { title: "keryx", status: "s/m", footerHint: "/ commands", placeholder: "ask", commands: commandsForMode("agent") });
    await setup.flush();
    const chosen = pickSessionInTui(OTUI.core, chrome, SESSIONS, undefined, undefined, group);
    await setup.flush();
    return { setup, chosen, close: (): void => { chrome.destroy(); setup.renderer.destroy(); } };
  }

  test("the Hub rows are listed under the heading after the local row, and a chosen one comes back as its Hub session", async () => {
    const h = await open(ROWS);
    try {
      const frame = h.setup.captureCharFrame();
      const at = (text: string): number => frame.indexOf(text);
      expect(at("Local parser work")).toBeGreaterThan(-1);
      expect(at("From Hub")).toBeGreaterThan(at("Local parser work"));
      expect(at("Stored one")).toBeGreaterThan(at("From Hub"));
      expect(at("Stored two")).toBeGreaterThan(at("Stored one"));
      expect(frame).toContain("Owner · laptop · synced 2026-12-08 09:30 · private");

      await h.setup.mockInput.pressKeys([..."stored two"]);
      await h.setup.flush();
      h.setup.mockInput.pressEnter();
      await h.setup.flush();

      expect(pickedSession(await h.chosen)).toEqual({ kind: "hub", hubSessionId: "hub-b" });
    } finally {
      h.close();
    }
  });

  test("Enter on the heading row opens nothing, and the local row above it still opens the local session", async () => {
    const onHeading = await open(ROWS);
    try {
      onHeading.setup.mockInput.pressArrow("down");
      await onHeading.setup.flush();
      onHeading.setup.mockInput.pressEnter();
      await onHeading.setup.flush();
      expect(pickedSession(await onHeading.chosen)).toEqual({ kind: "none" });
    } finally {
      onHeading.close();
    }

    const unavailable = await open({ kind: "unavailable", reason: "not-connected", message: "This checkout is not connected to a Team Hub." });
    try {
      const frame = unavailable.setup.captureCharFrame();
      expect(frame).toContain("From Hub");
      expect(frame).toContain("not available: This checkout is not connected to a Team Hub.");
      unavailable.setup.mockInput.pressEnter();
      await unavailable.setup.flush();
      expect(pickedSession(await unavailable.chosen)).toEqual({ kind: "local", sessionId: "sess-local-11111111" });
    } finally {
      unavailable.close();
    }
  });
});

describe("emptySessionPickerNotice", () => {
  test("with local sessions, or with Hub rows to choose from, the picker opens", () => {
    expect(emptySessionPickerNotice(2, { kind: "unavailable", reason: "not-connected", message: "Not connected." })).toBeUndefined();
    expect(emptySessionPickerNotice(0, ROWS)).toBeUndefined();
  });

  test("with nothing to choose it is one notice that keeps the reason", () => {
    const notice = emptySessionPickerNotice(0, { kind: "unavailable", reason: "token-missing", message: "No Hub token found." });
    expect(notice).toContain("No saved sessions in this project.");
    expect(notice).toContain("From Hub: not available: No Hub token found.");
    expect(emptySessionPickerNotice(0, { kind: "empty", shownAsLocal: 0 })).toContain("From Hub: no sessions on the Hub");
    expect(emptySessionPickerNotice(0, undefined)).toBe("No saved sessions in this project.\n");
  });
});

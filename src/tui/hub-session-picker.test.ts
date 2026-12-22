// The Session Switcher rows of the full-screen shell with the "From Hub" group
// (hub-session-sync specification 5.4.2; flow 534 AC9): the order of the merged
// list, the rows that are not sessions, and the way back from a chosen row.

import { describe, expect, test } from "bun:test";
import type { HubPickerGroup, HubPickerRow } from "../session/sync/hub-picker";
import { commandsForMode } from "../commands/agent-commands";
import { SESSION_SCHEMA_VERSION, shortSessionId, type SessionSummary } from "../session/store";
import { terminalSafe } from "../lib/terminal-safe";
import { modelUnavailableLine } from "../session/sync/restore";
import { createShellChrome } from "./shell-chrome";
import { pickSessionInTui } from "./tui-shell";
import {
  HUB_GROUP_PENDING,
  RESTORE_ANYWAY_CHOICE,
  emptySessionPickerNotice,
  firstSessionRow,
  isHubGroupAwaited,
  isSessionRow,
  mergeHubPickerOptions,
  nextSessionRow,
  pickedSession,
  repositoryMismatchChoice,
  restoreOutcomeNotice,
  staysUnderFilter,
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

  test("while the Hub's list is awaited the group is the heading and one row that says so; the local rows stay", () => {
    const merged = mergeHubPickerOptions(LOCALS, HUB_GROUP_PENDING);

    expect(merged.slice(0, 2)).toEqual(LOCALS);
    expect(merged).toHaveLength(4);
    expect(merged[2]?.label).toContain("From Hub");
    expect(merged[3]?.label).toContain("loading the sessions on the Hub");
    expect(kinds(merged)).toEqual(["local", "local", "none", "none"]);
  });

  test("a page that held only sessions listed as local, with more on the Hub, is the heading and the row that says so", () => {
    const merged = mergeHubPickerOptions(LOCALS, { kind: "rows", rows: [], truncated: true });

    expect(merged).toHaveLength(4);
    expect(merged[3]?.label).toContain("keryx sessions list --hub");
    expect(kinds(merged)).toEqual(["local", "local", "none", "none"]);
  });

  test("with no local session and no Hub row to choose, the first row says no session is saved and the reason follows the heading", () => {
    const labels = (group: HubPickerGroup): string[] => mergeHubPickerOptions([], group).map((option) => option.label.trim());

    expect(labels({ kind: "unavailable", reason: "not-connected", message: "This checkout is not connected to a Team Hub." })).toEqual([
      "No saved sessions in this project.", "── From Hub ──", "not available: This checkout is not connected to a Team Hub.",
    ]);
    expect(labels({ kind: "empty", shownAsLocal: 0 })[0]).toBe("No saved sessions in this project.");
    expect(labels({ kind: "rows", rows: [], truncated: true })[0]).toBe("No saved sessions in this project.");
    expect(kinds(mergeHubPickerOptions([], { kind: "empty", shownAsLocal: 0 }))).toEqual(["none", "none", "none"]);
    // Not while the list is awaited, and not when there is a session to choose.
    expect(mergeHubPickerOptions([], HUB_GROUP_PENDING)[0]?.label).toContain("From Hub");
    expect(labels(ROWS)[0]).toBe("── From Hub ──");
    expect(mergeHubPickerOptions(LOCALS, { kind: "empty", shownAsLocal: 0 }).slice(0, 2)).toEqual(LOCALS);
  });

  test("the rows that say what state the Hub's list is in stay under a filter; the heading and the sessions do not", () => {
    const kept = (group: Parameters<typeof mergeHubPickerOptions>[1]): string[] => mergeHubPickerOptions(LOCALS, group).filter(staysUnderFilter).map((option) => option.label.trim());

    expect(kept(HUB_GROUP_PENDING)).toEqual(["loading the sessions on the Hub…"]);
    expect(kept({ ...ROWS, truncated: true })).toHaveLength(1);
    expect(kept({ ...ROWS, truncated: true })[0]).toContain("keryx sessions list --hub");
    expect(kept({ kind: "unavailable", reason: "token-missing", message: "No Hub token found." })).toEqual(["not available: No Hub token found."]);
    expect(kept(ROWS)).toEqual([]);
    expect(kept(undefined)).toEqual([]);
  });

  test("the list is awaited only while the group is pending", () => {
    expect(isHubGroupAwaited(mergeHubPickerOptions(LOCALS, HUB_GROUP_PENDING))).toBe(true);
    expect(isHubGroupAwaited(mergeHubPickerOptions(LOCALS, ROWS))).toBe(false);
    expect(isHubGroupAwaited(mergeHubPickerOptions(LOCALS, { kind: "unavailable", reason: "not-connected", message: "Not connected." }))).toBe(false);
    expect(isHubGroupAwaited(LOCALS)).toBe(false);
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
    // A Hub value with nothing after its prefix names no session.
    expect(pickedSession("@hub/session/")).toEqual({ kind: "none" });
  });
});

describe("the selection never rests on a row that is not a session", () => {
  const merged = mergeHubPickerOptions(LOCALS, { ...ROWS, truncated: true });
  // local, local, heading, hub, hub, truncated

  test("a session row is a local row or a Hub row, and nothing else", () => {
    expect(merged.map(isSessionRow)).toEqual([true, true, false, true, true, false]);
  });

  test("the first session row is the first local row, or the first Hub row when there is no local one", () => {
    expect(firstSessionRow(merged)).toBe(0);
    expect(firstSessionRow(mergeHubPickerOptions([], ROWS))).toBe(1);
    expect(firstSessionRow(mergeHubPickerOptions([], HUB_GROUP_PENDING))).toBeUndefined();
    expect(firstSessionRow([])).toBeUndefined();
  });

  test("a step passes over the heading and the closing line, and wraps round the ends", () => {
    expect(nextSessionRow(merged, 1, 1)).toBe(3);
    expect(nextSessionRow(merged, 3, -1)).toBe(1);
    expect(nextSessionRow(merged, 4, 1)).toBe(0);
    expect(nextSessionRow(merged, 0, -1)).toBe(4);
    // From a row that is not a session (a list that changed under the selection) the step still lands on one.
    expect(nextSessionRow(merged, 2, 1)).toBe(3);
    expect(nextSessionRow(merged, 5, -1)).toBe(4);
  });

  test("with one session row the step stays on it, and with none there is nowhere to go", () => {
    const one = mergeHubPickerOptions([], { kind: "rows", rows: [hubRow("hub-a", "Stored one")], truncated: false });
    expect(nextSessionRow(one, 1, 1)).toBe(1);
    expect(nextSessionRow(one, 1, -1)).toBe(1);
    expect(nextSessionRow(mergeHubPickerOptions([], HUB_GROUP_PENDING), 0, 1)).toBeUndefined();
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
    const recorded = { provider: "far-provider", model: "far\u001b[2J-model" };
    expect(restoreOutcomeNotice({ kind: "opened", sessionId: id, sessionDir: "/data/sessions/key/x", title: "Stored one", modelUnavailable: recorded })).toBe(
      `Restored from the Hub as a new local session ${shortSessionId(id)} · Stored one\n${terminalSafe(modelUnavailableLine(recorded)).text}\n`,
    );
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

const summary = (id: string, title: string): SessionSummary => ({
  id, title, projectPath: "/work/repo", projectKey: "fixture-project-key", createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T11:00:00.000Z",
  messageCount: 2, archiveMessageCount: 2, compactCount: 0, schemaVersion: SESSION_SCHEMA_VERSION,
});

describe.skipIf(OTUI === undefined)("the Session Switcher modal with the group", () => {
  const SESSIONS = [summary("sess-local-11111111", "Local parser work")];

  async function open(group: HubPickerGroup, sessions: SessionSummary[] = SESSIONS) {
    if (OTUI === undefined) throw new Error("unreachable: the block is skipped without the terminal UI library");
    const setup = await OTUI.testing.createTestRenderer({ width: 120, height: 40 });
    const chrome = await createShellChrome(OTUI.core, setup.renderer, { title: "keryx", status: "s/m", footerHint: "/ commands", placeholder: "ask", commands: commandsForMode("agent") });
    await setup.flush();
    const chosen = pickSessionInTui(OTUI.core, chrome, sessions, undefined, undefined, group);
    let settled = false;
    void chosen.then(() => { settled = true; });
    await setup.flush();
    return { setup, chosen, isSettled: (): boolean => settled, close: (): void => { chrome.destroy(); setup.renderer.destroy(); } };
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

  test("with no local session the first Hub row is selected: Enter without moving opens it, not the heading", async () => {
    const h = await open(ROWS, []);
    try {
      const frame = h.setup.captureCharFrame();
      expect(frame).toContain("From Hub");
      expect(frame).toContain("Stored one");

      h.setup.mockInput.pressEnter();
      await h.setup.flush();

      expect(pickedSession(await h.chosen)).toEqual({ kind: "hub", hubSessionId: "hub-a" });
    } finally {
      h.close();
    }
  });

  test("Down from the last local row passes over the heading to the first Hub row, and Up from the first row wraps to the last session, not the closing line", async () => {
    const down = await open({ ...ROWS, truncated: true });
    try {
      down.setup.mockInput.pressArrow("down");
      await down.setup.flush();
      down.setup.mockInput.pressEnter();
      await down.setup.flush();
      expect(pickedSession(await down.chosen)).toEqual({ kind: "hub", hubSessionId: "hub-a" });
    } finally {
      down.close();
    }

    const up = await open({ ...ROWS, truncated: true });
    try {
      expect(up.setup.captureCharFrame()).toContain("keryx sessions list --hub");
      up.setup.mockInput.pressArrow("up");
      await up.setup.flush();
      up.setup.mockInput.pressEnter();
      await up.setup.flush();
      expect(pickedSession(await up.chosen)).toEqual({ kind: "hub", hubSessionId: "hub-b" });
    } finally {
      up.close();
    }
  });

  test("with no session to choose Enter answers nothing and the switcher stays; Esc closes it", async () => {
    const h = await open({ kind: "unavailable", reason: "not-connected", message: "This checkout is not connected to a Team Hub." }, []);
    try {
      h.setup.mockInput.pressEnter();
      await h.setup.flush();
      h.setup.mockInput.pressArrow("down");
      await h.setup.flush();
      h.setup.mockInput.pressEnter();
      await h.setup.flush();
      expect(h.isSettled()).toBe(false);
      expect(h.setup.captureCharFrame()).toContain("Session Switcher");

      h.setup.mockInput.pressEscape();
      await h.setup.flush();
      expect(pickedSession(await h.chosen)).toEqual({ kind: "none" });
    } finally {
      h.close();
    }
  });

  test("a filter keeps the line that says the Hub holds more, and Enter on the placeholder of a loaded list closes the switcher", async () => {
    const h = await open({ ...ROWS, truncated: true });
    try {
      await h.setup.mockInput.pressKeys([..."stored two"]);
      await h.setup.flush();
      const found = h.setup.captureCharFrame();
      expect(found).toContain("Stored two");
      expect(found).toContain("keryx sessions list --hub");

      await h.setup.mockInput.pressKeys([..."zzz"]);
      await h.setup.flush();
      const missed = h.setup.captureCharFrame();
      expect(missed).toContain("(no match)");
      expect(missed).toContain("keryx sessions list --hub");
      expect(missed).toContain("filter: stored twozzz  (0)");

      // The list is complete: nothing more can arrive, so Enter on the placeholder is a cancel, as without the group.
      h.setup.mockInput.pressEnter();
      await h.setup.flush();
      expect(pickedSession(await h.chosen)).toEqual({ kind: "none" });
    } finally {
      h.close();
    }
  });

  test("a filter that matches no session leaves the highlight on the placeholder: Down does not move it onto the Hub's line, and Enter closes the switcher", async () => {
    const h = await open({ ...ROWS, truncated: true });
    try {
      await h.setup.mockInput.pressKeys([..."zzz"]);
      await h.setup.flush();
      expect(h.setup.captureCharFrame()).toContain("keryx sessions list --hub");

      h.setup.mockInput.pressArrow("down");
      await h.setup.flush();
      h.setup.mockInput.pressEnter();
      await h.setup.flush();

      expect(pickedSession(await h.chosen)).toEqual({ kind: "none" });
    } finally {
      h.close();
    }
  });

  test("the local row above the group still opens the local session", async () => {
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

describe.skipIf(OTUI === undefined)("the Session Switcher modal while the Hub's list is awaited", () => {
  const TWO = [summary("sess-local-11111111", "Local parser work"), summary("sess-local-22222222", "Local lexer work")];

  async function open(sessions: SessionSummary[], signal?: AbortSignal) {
    if (OTUI === undefined) throw new Error("unreachable: the block is skipped without the terminal UI library");
    const setup = await OTUI.testing.createTestRenderer({ width: 120, height: 40 });
    const chrome = await createShellChrome(OTUI.core, setup.renderer, { title: "keryx", status: "s/m", footerHint: "/ commands", placeholder: "ask", commands: commandsForMode("agent") });
    await setup.flush();
    let resolve = (_group: HubPickerGroup): void => {};
    const group = new Promise<HubPickerGroup>((done) => { resolve = done; });
    const chosen = pickSessionInTui(OTUI.core, chrome, sessions, undefined, signal, group);
    const openAtOnce = chrome.overlayActive();
    let settled = false;
    void chosen.then(() => { settled = true; });
    await setup.flush();
    return {
      setup, chrome, chosen, openAtOnce,
      isSettled: (): boolean => settled,
      arrive: async (value: HubPickerGroup): Promise<void> => { resolve(value); await group; await setup.flush(); },
      close: (): void => { chrome.destroy(); setup.renderer.destroy(); },
    };
  }

  test("the switcher is open at once with the local rows and a row that says the Hub's list is loading; the rows take its place when they arrive", async () => {
    const h = await open(TWO);
    try {
      expect(h.openAtOnce).toBe(true);
      const waiting = h.setup.captureCharFrame();
      expect(waiting).toContain("Session Switcher");
      expect(waiting).toContain("Local parser work");
      expect(waiting).toContain("From Hub");
      expect(waiting).toContain("loading the sessions on the Hub");

      await h.arrive(ROWS);

      const filled = h.setup.captureCharFrame();
      expect(filled).toContain("Local parser work");
      expect(filled).toContain("Stored one");
      expect(filled).toContain("Stored two");
      expect(filled).not.toContain("loading the sessions on the Hub");
      expect(h.isSettled()).toBe(false);
    } finally {
      h.close();
    }
  });

  test("a local row can be opened while the Hub's list is still awaited", async () => {
    const h = await open(TWO);
    try {
      h.setup.mockInput.pressEnter();
      await h.setup.flush();
      expect(pickedSession(await h.chosen)).toEqual({ kind: "local", sessionId: "sess-local-11111111" });
    } finally {
      h.close();
    }
  });

  test("the row a person moved to stays selected when the Hub's rows arrive", async () => {
    const h = await open(TWO);
    try {
      h.setup.mockInput.pressArrow("down");
      await h.setup.flush();

      await h.arrive(ROWS);
      h.setup.mockInput.pressEnter();
      await h.setup.flush();

      expect(pickedSession(await h.chosen)).toEqual({ kind: "local", sessionId: "sess-local-22222222" });
    } finally {
      h.close();
    }
  });

  test("a filter typed during the wait is kept and finds the Hub's rows when they arrive", async () => {
    const h = await open(TWO);
    try {
      await h.setup.mockInput.pressKeys([..."stored two"]);
      await h.setup.flush();
      expect(h.setup.captureCharFrame()).toContain("(no match)");

      await h.arrive(ROWS);

      const frame = h.setup.captureCharFrame();
      expect(frame).toContain("filter: stored two");
      expect(frame).toContain("Stored two");
      h.setup.mockInput.pressEnter();
      await h.setup.flush();
      expect(pickedSession(await h.chosen)).toEqual({ kind: "hub", hubSessionId: "hub-b" });
    } finally {
      h.close();
    }
  });

  test("with no local session the first Hub row is selected when the rows arrive", async () => {
    const h = await open([]);
    try {
      expect(h.setup.captureCharFrame()).toContain("loading the sessions on the Hub");
      h.setup.mockInput.pressEnter();
      await h.setup.flush();
      expect(h.isSettled()).toBe(false);

      await h.arrive(ROWS);
      h.setup.mockInput.pressEnter();
      await h.setup.flush();

      expect(pickedSession(await h.chosen)).toEqual({ kind: "hub", hubSessionId: "hub-a" });
    } finally {
      h.close();
    }
  });

  const NOT_CONNECTED: HubPickerGroup = { kind: "unavailable", reason: "not-connected", message: "This checkout is not connected to a Team Hub." };

  test("with no local session and no Hub row to choose, the switcher stays open with the reason in place of the loading row; only the person closes it", async () => {
    const h = await open([]);
    try {
      await h.arrive(NOT_CONNECTED);

      expect(h.isSettled()).toBe(false);
      expect(h.chrome.overlayActive()).toBe(true);
      const frame = h.setup.captureCharFrame();
      expect(frame).toContain("Session Switcher");
      expect(frame).toContain("No saved sessions in this project.");
      expect(frame).toContain("not available: This checkout is not connected to a Team Hub.");
      expect(frame).not.toContain("loading the sessions on the Hub");

      h.setup.mockInput.pressEnter();
      await h.setup.flush();
      expect(h.isSettled()).toBe(false);
      expect(h.chrome.overlayActive()).toBe(true);

      h.setup.mockInput.pressEscape();
      await h.setup.flush();
      expect(pickedSession(await h.chosen)).toEqual({ kind: "none" });
      expect(h.chrome.overlayActive()).toBe(false);
    } finally {
      h.close();
    }
  });

  test("a group that leaves nothing to choose looks the same whether it was given loaded or arrived later", async () => {
    if (OTUI === undefined) throw new Error("unreachable: the block is skipped without the terminal UI library");
    const later = await open([]);
    const setup = await OTUI.testing.createTestRenderer({ width: 120, height: 40 });
    const chrome = await createShellChrome(OTUI.core, setup.renderer, { title: "keryx", status: "s/m", footerHint: "/ commands", placeholder: "ask", commands: commandsForMode("agent") });
    try {
      await later.arrive(NOT_CONNECTED);
      await setup.flush();
      void pickSessionInTui(OTUI.core, chrome, [], undefined, undefined, NOT_CONNECTED);
      await setup.flush();

      expect(later.setup.captureCharFrame()).toBe(setup.captureCharFrame());
    } finally {
      later.close();
      chrome.destroy();
      setup.renderer.destroy();
    }
  });

  test("a filter typed during the wait keeps the loading row in sight, and Enter on the placeholder does not close the switcher", async () => {
    const h = await open(TWO);
    try {
      await h.setup.mockInput.pressKeys([..."lexer"]);
      await h.setup.flush();
      const found = h.setup.captureCharFrame();
      expect(found).toContain("Local lexer work");
      expect(found).not.toContain("Local parser work");
      expect(found).toContain("loading the sessions on the Hub");
      expect(found).toContain("filter: lexer  (1)");

      await h.setup.mockInput.pressKeys([..." stored"]);
      await h.setup.flush();
      const missed = h.setup.captureCharFrame();
      expect(missed).toContain("(no match)");
      expect(missed).toContain("loading the sessions on the Hub");

      h.setup.mockInput.pressEnter();
      await h.setup.flush();
      expect(h.isSettled()).toBe(false);
      expect(h.chrome.overlayActive()).toBe(true);

      h.setup.mockInput.pressEscape();
      await h.setup.flush();
      expect(pickedSession(await h.chosen)).toEqual({ kind: "none" });
    } finally {
      h.close();
    }
  });

  test("an aborted switch closes the switcher, and rows that arrive afterwards are not painted", async () => {
    const stop = new AbortController();
    const h = await open(TWO, stop.signal);
    try {
      stop.abort();
      expect(await h.chosen).toBeUndefined();
      await h.setup.flush();
      expect(h.chrome.overlayActive()).toBe(false);

      await h.arrive(ROWS);

      expect(h.chrome.overlayActive()).toBe(false);
      expect(h.setup.captureCharFrame()).not.toContain("Stored one");
    } finally {
      h.close();
    }
  });

  test("rows that arrive after the shell was torn down paint nothing and throw nothing", async () => {
    const h = await open(TWO);
    h.close();
    const onClose = h.setup.renderer.root.findDescendantById("sp-sel");

    // An error thrown while the rows are taken in would fail this test as an unhandled rejection.
    await h.arrive(ROWS).catch(() => {});
    await new Promise<void>((resolve) => { setImmediate(resolve); });

    // The rows were not taken in: no list was mounted again over the torn-down tree, and the switcher did not answer.
    expect(h.setup.renderer.root.findDescendantById("sp-sel")).toBe(onClose);
    expect(h.isSettled()).toBe(false);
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
    // A cut page with no row to offer is not a session to choose either.
    expect(emptySessionPickerNotice(0, { kind: "rows", rows: [], truncated: true })).toContain("From Hub: the Hub holds more: keryx sessions list --hub");
  });
});

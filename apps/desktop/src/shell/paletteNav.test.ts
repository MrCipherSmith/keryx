import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SideGroup, SideSubOf } from "../lib/prefs";
import { registerDom, unregisterDom } from "../test/dom";
import type { BoardKind, NavigationPaletteInput } from "./paletteNav";
import type { PaletteItem } from "./CommandPalette";

// Spec §6.2 / AC2: the palette's navigation items. The function is pure; the DOM is registered only because the module it
// reads the views from (AppShell) pulls in browser modules, and bun shares one module registry across test files.

let navigationPaletteItems: typeof import("./paletteNav").navigationPaletteItems;
let MOD: string;

beforeAll(async () => {
  registerDom();
  ({ navigationPaletteItems } = await import("./paletteNav"));
  ({ MOD } = await import("../lib/prefs"));
});
afterAll(async () => { await unregisterDom(); });

type Call = ["go", string] | ["side", SideGroup, string | undefined] | ["board", BoardKind];

function palette(connected: boolean) {
  const calls: Call[] = [];
  const input: NavigationPaletteInput = {
    project: "alpha",
    connected,
    go: view => { calls.push(["go", view]); },
    openSideGroup: <G extends SideGroup>(group: G, sub?: SideSubOf<G>) => { calls.push(["side", group, sub]); },
    openBoard: kind => { calls.push(["board", kind]); },
  };
  const items = navigationPaletteItems(input);
  /** Runs the item with this label and returns what it did. */
  const run = (label: string) => {
    const item = items.find(entry => entry.label === label);
    if (!item) throw new Error("Missing palette item " + label);
    calls.length = 0;
    item.run();
    return [...calls];
  };
  return { items, run };
}

const labels = (items: readonly PaletteItem[]) => items.map(item => item.label);
const GITHUB_ITEMS = ["Open pull requests", "Open issues", "Open pull request board", "Open issue board"];

describe("AC2: the palette's navigation items (spec §6.2)", () => {
  test("Go to items for the four modules, in menu order with their shortcuts, and none for Pull requests or Issues", () => {
    for (const connected of [false, true]) {
      const { items, run } = palette(connected);
      const goTo = items.filter(item => item.label.startsWith("Go to "));
      expect(labels(goTo)).toEqual(["Go to Sessions", "Go to Flows", "Go to Reviews", "Go to Metaproject"]);
      expect(goTo.map(item => item.hint)).toEqual([`${MOD}1`, `${MOD}2`, `${MOD}3`, `${MOD}4`]);
      expect(goTo.every(item => item.group === "alpha")).toBe(true);
      expect(run("Go to Sessions")).toEqual([["go", "session"]]);
      expect(run("Go to Flows")).toEqual([["go", "flows"]]);
      expect(run("Go to Reviews")).toEqual([["go", "reviews"]]);
      expect(run("Go to Metaproject")).toEqual([["go", "metaproject"]]);
    }
  });

  test("R1-m3: Settings follows the four modules directly, ahead of the Side panel and GitHub groups", () => {
    for (const connected of [false, true]) {
      const { items, run } = palette(connected);
      expect(labels(items).slice(0, 7)).toEqual(["Go to Sessions", "Go to Flows", "Go to Reviews", "Go to Metaproject", "Settings", "Assistant", "Schedules"]);
      const settings = items[4]!; // five labels asserted above
      expect(settings).toMatchObject({ id: "v-settings", group: "Go to", icon: "settings", hint: `${MOD},` });
      expect(run("Settings")).toEqual([["go", "settings"]]);
      // Every later item belongs to the Side panel or GitHub group.
      expect(items.slice(7).every(item => item.group === "Side panel" || item.group === "GitHub")).toBe(true);
    }
  });

  test("Assistant is a global Go to item with the Keryx mark that opens the assistant view", () => {
    const { items, run } = palette(false);
    expect(items[5]).toMatchObject({ id: "v-assistant", group: "Go to", label: "Assistant", icon: "keryx" });
    expect(run("Assistant")).toEqual([["go", "assistant"]]);
  });

  test("Schedules opens the screen with the tasks of every project", () => {
    expect(palette(false).run("Schedules")).toEqual([["go", "schedules"]]);
  });

  test("Show session panel and Show changed files are always offered and open the Session group and Code · Changes", () => {
    for (const connected of [false, true]) {
      const { run } = palette(connected);
      expect(run("Show session panel")).toEqual([["side", "session", undefined]]);
      expect(run("Show changed files")).toEqual([["side", "code", "changes"]]);
    }
  });

  test("while GitHub is not connected, no GitHub item is offered", () => {
    const { items } = palette(false);
    for (const label of GITHUB_ITEMS) expect(labels(items)).not.toContain(label);
    // Four modules, Settings, Assistant, Schedules, and the two side-panel items.
    expect(items).toHaveLength(9);
  });

  test("while GitHub is connected, the lists open the GitHub group on their sub-tab and the boards open the board modal", () => {
    const { items, run } = palette(true);
    expect(labels(items).filter(label => GITHUB_ITEMS.includes(label))).toEqual(GITHUB_ITEMS);
    expect(run("Open pull requests")).toEqual([["side", "github", "pulls"]]);
    expect(run("Open issues")).toEqual([["side", "github", "issues"]]);
    expect(run("Open pull request board")).toEqual([["board", "pulls"]]);
    expect(run("Open issue board")).toEqual([["board", "issues"]]);
  });

  test("every item has a distinct id, so the palette keys and option ids stay unique", () => {
    const { items } = palette(true);
    expect(new Set(items.map(item => item.id)).size).toBe(items.length);
  });
});

// Review RG2-001 / logic F-002: a global view draws no side panel and no board, so the window's opener must leave it
// first. `globalViewExit` says what App.tsx's opener has to do.
describe("the palette's openers leave a global view first", () => {
  let globalViewExit: typeof import("./paletteNav").globalViewExit;
  beforeAll(async () => {
    ({ globalViewExit } = await import("./paletteNav"));
  });

  test("the Assistant and Settings are left, down to the session view when Settings would return to the Assistant", () => {
    expect(globalViewExit("assistant", "session")).toEqual({ leaveSettings: false, goSession: true });
    expect(globalViewExit("settings", "flows")).toEqual({ leaveSettings: true, goSession: false });
    expect(globalViewExit("settings", "assistant")).toEqual({ leaveSettings: true, goSession: true });
  });

  test("a project view is not left", () => {
    expect(globalViewExit("reviews", "session")).toEqual({ leaveSettings: false, goSession: false });
  });
});

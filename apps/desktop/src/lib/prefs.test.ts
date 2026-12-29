import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { CHAT_MIN, DOCUMENT_CHAT_MIN, documentLayout, fitSidePanelWidth, sidePanelOverlays, GITHUB_SECTIONS, PALETTES, parsePrefs, SIDE_GROUPS } from "./prefs";

describe("palette pref", () => {
  test("defaults both display modes independently", () => {
    for (const stored of [null, "{}"]) {
      expect(parsePrefs(stored).lightPalette).toBe("default");
      expect(parsePrefs(stored).darkPalette).toBe("default");
    }
  });

  test("migrates each legacy dark or black palette to the dark choice", () => {
    for (const palette of PALETTES.filter((p) => p.group !== "light")) {
      const parsed = parsePrefs(JSON.stringify({ theme: "light", palette: palette.id }));
      expect(parsed.theme).toBe("light");
      expect(parsed.lightPalette).toBe("default");
      expect(parsed.darkPalette).toBe(palette.id);
    }
  });

  test("keeps the saved light and dark choices and rejects cross-mode or unknown IDs", () => {
    const light = PALETTES.find((p) => p.group === "light")!;
    const dark = PALETTES.find((p) => p.group === "dark")!;
    expect(parsePrefs(JSON.stringify({ lightPalette: light.id, darkPalette: dark.id }))).toMatchObject({
      lightPalette: light.id, darkPalette: dark.id,
    });
    for (const id of ["neon", 3, "__proto__", dark.id]) {
      expect(parsePrefs(JSON.stringify({ lightPalette: id })).lightPalette).toBe("default");
    }
    expect(parsePrefs(JSON.stringify({ darkPalette: light.id })).darkPalette).toBe("default");
  });

  test("black themes exist and their canvases are #000", () => {
    const black = PALETTES.filter((p) => p.group === "black");
    expect(black.length).toBeGreaterThan(0);
    for (const p of black) expect(p.canvas).toBe("#000000");
  });

  test("each mode has distinct palettes that define every color role", () => {
    const css = readFileSync(new URL("../styles/themes.css", import.meta.url), "utf8");
    const tokens = readFileSync(new URL("../styles/tokens.css", import.meta.url), "utf8");
    const darkBlock = tokens.split(':root[data-theme="dark"] {')[1]!.split("}")[0]!;
    // Shared tokens (scrim, paper, terminal and syntax colours, blame width, the small shadows) are not themed per palette.
    const SHARED = /^--(?:term-|syn-|bg-scrim$|bg-paper$|blame-w$|shadow-(?:sm|card|menu)$)/;
    const roles = [...darkBlock.matchAll(/(--[\w-]+):/g)].map((m) => m[1]!).filter((r) => !SHARED.test(r));
    expect(roles.length).toBeGreaterThan(30);
    expect(PALETTES.filter((p) => p.group === "light").length).toBeGreaterThan(2);
    for (const p of PALETTES) {
      const mode = p.group === "light" ? "light" : "dark";
      const block = css.split(`:root[data-palette="${p.id}"][data-theme="${mode}"] {`)[1]!.split("}")[0]!;
      for (const role of roles) expect(block).toContain(`${role}:`);
      expect(block).toContain(`--bg-canvas: ${p.canvas};`);
      expect(block).toContain(`--accent: ${p.accent};`);
    }
  });
});

describe("fitSidePanelWidth", () => {
  test("a width stored in a larger window leaves the chat its minimum and takes at most 60% of the window", () => {
    // 1200 px wide, session sidebar 248, group strip 44: 1200 - 60 - 44 - 248 - 480 = 368 left for the panel.
    expect(fitSidePanelWidth(1100, 1200, 248)).toBe(368);
    expect(1200 - 60 - 44 - 248 - fitSidePanelWidth(1100, 1200, 248) >= CHAT_MIN).toBe(true);
    // Without the sidebar 1200 - 60 - 44 - 480 = 616; in a wide window the 60% share binds first.
    expect(fitSidePanelWidth(1100, 1200)).toBe(616);
    expect(fitSidePanelWidth(1100, 1700)).toBe(1020);
  });

  test("a width that fits is kept, and out-of-range values are brought into range", () => {
    expect(fitSidePanelWidth(520, 1800, 248)).toBe(520);
    expect(fitSidePanelWidth(100, 1800)).toBe(320);
    expect(fitSidePanelWidth(Number.NaN, 1800)).toBe(320);
    expect(fitSidePanelWidth(5000, 4000)).toBe(1200);
  });

  test("a window with no room for both puts the panel over the chat, at up to 60% of the window", () => {
    expect(sidePanelOverlays(1180, 248)).toBe(false);
    expect(sidePanelOverlays(1100, 248)).toBe(true);
    expect(sidePanelOverlays(1100)).toBe(false);
    expect(fitSidePanelWidth(520, 1100, 248)).toBe(520);
    expect(fitSidePanelWidth(520, 600)).toBe(360);
    // No window size yet keeps the stored width.
    expect(fitSidePanelWidth(520, 0)).toBe(520);
    expect(sidePanelOverlays(0, 248)).toBe(false);
  });
});

describe("documentLayout", () => {
  test("the document takes what the rails, the sessions and the chat leave", () => {
    // 1600 - 60 - 44 - 248 = 1248 for both; the document keeps 420 of it.
    expect(documentLayout(1600, 248, 440)).toEqual({ left: 248, chat: 440, chatMax: 828 });
    // The sidebar is never drawn wider than a fifth of the window.
    expect(documentLayout(1600, 560, 440)!.left).toBe(320);
    expect(documentLayout(1600, 0, 440)!.left).toBe(0);
  });

  test("a stored chat width stays inside its limits", () => {
    expect(documentLayout(1600, 248, 5000)!.chat).toBe(828);
    expect(documentLayout(1600, 248, 100)!.chat).toBe(DOCUMENT_CHAT_MIN);
  });

  test("a window without room for both has no document layout", () => {
    expect(documentLayout(1100, 248, 440)).toBeUndefined();
    expect(documentLayout(0, 0, 440)).toBeUndefined();
  });
});

describe("side panel group pref", () => {
  test("every known group is kept; an unknown one is dropped", () => {
    for (const group of SIDE_GROUPS) expect(parsePrefs(JSON.stringify({ sidePanel: group })).sidePanel).toBe(group);
    expect(parsePrefs(JSON.stringify({ sidePanel: "diff" })).sidePanel).toBeNull();
  });

  test("migrates each legacy tab per §5.2 and keeps panel width", () => {
    expect(parsePrefs(JSON.stringify({ sidePanel: "terminal", sidePanelWidth: 640 }))).toMatchObject({
      sidePanel: "terminal",
      sidePanelWidth: 640,
    });
    expect(parsePrefs(JSON.stringify({ sidePanel: "browser" })).sidePanel).toBe("browser");
    expect(parsePrefs(JSON.stringify({ sidePanel: "changes" })).sidePanel).toBe("code");
    expect(parsePrefs(JSON.stringify({ sidePanel: "changes" })).sidePanelSub.code).toBe("changes");
    expect(parsePrefs(JSON.stringify({ sidePanel: "files" })).sidePanel).toBe("code");
    expect(parsePrefs(JSON.stringify({ sidePanel: "files" })).sidePanelSub.code).toBe("files");
    expect(parsePrefs(JSON.stringify({ sidePanel: "activity" })).sidePanel).toBe("session");
    expect(parsePrefs(JSON.stringify({ sidePanel: "activity" })).sidePanelSub.session).toBe("agents");
    expect(parsePrefs(JSON.stringify({ sidePanel: "info" })).sidePanel).toBe("session");
    expect(parsePrefs(JSON.stringify({ sidePanel: "info" })).sidePanelSub.session).toBe("overview");
    expect(parsePrefs(JSON.stringify({ infoPanel: true })).sidePanel).toBe("session");
    expect(parsePrefs(JSON.stringify({ infoPanel: true })).sidePanelSub.session).toBe("overview");
    expect(parsePrefs(JSON.stringify({ sidePanel: "nonsense" })).sidePanel).toBeNull();
    expect("activityWidth" in parsePrefs(JSON.stringify({ infoPanel: true, activityWidth: 500 }))).toBe(false);
    expect(parsePrefs(JSON.stringify({ infoPanel: true, sidePanel: "browser" })).sidePanel).toBe("browser");
  });

  test("defaults sidePanelSub and githubCollapsedSections", () => {
    const p = parsePrefs("{}");
    expect(p.sidePanelSub).toEqual({ session: "overview", code: "changes", github: "pulls" });
    expect(p.githubCollapsedSections).toEqual(["pulls:others", "issues:others"]);
  });
  test("githubCollapsedSections keeps the known §7.6 section ids and drops unknown strings", () => {
    const stored = ["pulls:waiting", "pulls:nonsense", 7, "issues:assigned", "reviews:others", "issues:others", null];
    expect(parsePrefs(JSON.stringify({ githubCollapsedSections: stored })).githubCollapsedSections).toEqual([
      "pulls:waiting",
      "issues:assigned",
      "issues:others",
    ]);
    for (const id of GITHUB_SECTIONS) expect(parsePrefs(JSON.stringify({ githubCollapsedSections: [id] })).githubCollapsedSections).toEqual([id]);
    // Every section unfolded is a choice, kept as such; a non-list falls back to the default.
    expect(parsePrefs(JSON.stringify({ githubCollapsedSections: [] })).githubCollapsedSections).toEqual([]);
    expect(parsePrefs(JSON.stringify({ githubCollapsedSections: "pulls:others" })).githubCollapsedSections).toEqual(["pulls:others", "issues:others"]);
  });
});

test("voice settings keep a Kesha voice id, a rate and a pause within range, and drop anything else", () => {
  expect(parsePrefs(null)).toMatchObject({ speechVoiceRu: "", speechVoiceOther: "", speechRate: 1, dictationPauseMs: 1000 });
  expect(parsePrefs(JSON.stringify({ speechVoiceRu: "ru-giga-f01", speechVoiceOther: "en-am_michael", speechRate: 1.25, dictationPauseMs: 1500 })))
    .toMatchObject({ speechVoiceRu: "ru-giga-f01", speechVoiceOther: "en-am_michael", speechRate: 1.25, dictationPauseMs: 1500 });
  expect(parsePrefs(JSON.stringify({ speechVoiceRu: "--out=/tmp/x", speechVoiceOther: 7, speechRate: 9, dictationPauseMs: 10 })))
    .toMatchObject({ speechVoiceRu: "", speechVoiceOther: "", speechRate: 2, dictationPauseMs: 300 });
});

// Flow 112 — T2. The first headless mount test of the shell's OWN chrome.
//
// `launchTuiAgentShell` is 1610 lines, has one caller and zero tests, and ~900
// of those lines are about to be lifted into `src/tui/shell-chrome.ts` (plan
// S1). These tests are that refactor's only safety net, so — unlike
// `mountBlockHarness` in `tui-shell.test.ts`, which builds a REPLICA layout —
// every test below mounts the shipped `createShellChrome` factory and asserts on
// captured frames.
//
// They fail until T3 lands `./shell-chrome`.
//
// `@opentui/core` is reached ONLY structurally, via `loadOpenTui`'s inferred
// return type: the chrome takes `otui` as a parameter and never imports the
// package at module top level. The optional-dependency guard in
// `src/capability/no-optional-imports` is a regex over file TEXT, so the
// forbidden import form must not be spelled out in a comment here either.
import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { commandsForMode } from "../commands/agent-commands";
import {
  composerHeightForLines,
  composerMaxRowsForViewport,
  createShellChrome,
  formatSidebarVersionUpdateAdvisory,
  SIDEBAR_TEXT_WIDTH,
  wrappedLineCount,
  type ShellChrome,
  type ShellChromeOptions,
} from "./shell-chrome";
import {
  FIXED_INSTALL_COMMAND,
  VERSION_STRING_LIMIT_CHARS,
  type VersionCheckResult,
} from "../lib/version-check";
import { applyThemeId, getThemeId, resolveTheme } from "./theme";
import * as themeModule from "./theme";
import { paintRendererBackground, selectThemeColors, themeColorToHex } from "./shell-chrome";
import { appendUserEcho, createAssistantMessageStream, createBlockView, createBlockMount, createBlockRegistry, createSegmentView } from "./transcript-blocks";
import * as shellChromeModule from "./shell-chrome";
import { createShellRenderer } from "./shell-chrome";

async function loadOpenTui(): Promise<{
  core: typeof import("@opentui/core");
  testing: typeof import("@opentui/core/testing");
} | undefined> {
  try {
    // SEQUENTIAL, never `Promise.all`: the two entrypoints share a module cycle
    // (`core-slot.ts` extends `Renderable`), and evaluating them concurrently
    // hits the cycle mid-initialization — `Cannot access 'Renderable' before
    // initialization` / `… 'TestWriteStream' …`. Awaiting core first settles it.
    const core = await import("@opentui/core");
    const testing = await import("@opentui/core/testing");
    return { core, testing };
  } catch {
    return undefined;
  }
}

type OtuiBundle = NonNullable<Awaited<ReturnType<typeof loadOpenTui>>>;
type TestSetup = Awaited<ReturnType<OtuiBundle["testing"]["createTestRenderer"]>>;

/**
 * Loaded ONCE, at module scope, so an absent optional dependency SKIPS these
 * tests instead of passing them. Each test used to `return` early, which bun
 * reports as a pass — the refactor's only safety net could evaporate into green
 * no-ops without anyone noticing.
 */
const OTUI = await loadOpenTui();
const otuiTest = test.skipIf(OTUI === undefined);

/** The bundle, inside a body that only runs when it is present. */
function requireOtui(): OtuiBundle {
  if (OTUI === undefined) {
    throw new Error("unreachable: otuiTest skips without @opentui/core");
  }
  return OTUI;
}

/**
 * OpenTUI's stdin parser holds a lone `\x1b` in its pending buffer for
 * `DEFAULT_TIMEOUT_MS` (20ms on the real clock) to tell a bare Esc apart from the
 * START of an escape sequence. `flush()` only awaits a render frame, not wall
 * time, so `pressEscape()` + `flush()` observes nothing at all. Real terminals
 * pay exactly the same 20ms — a harness timing accommodation, not a workaround.
 * (Duplicated from `tui-shell.test.ts` rather than extracted: importing across
 * two `*.test.ts` files would re-register that file's 68 tests.)
 */
const ESC_PARSER_TIMEOUT_MS = 20;

async function pressEscapeAndSettle(h: {
  mockInput: TestSetup["mockInput"];
  flush: TestSetup["flush"];
}): Promise<void> {
  h.mockInput.pressEscape();
  await new Promise((resolve) => setTimeout(resolve, ESC_PARSER_TIMEOUT_MS * 3));
  await h.flush();
}

/**
 * The rendered lines INSIDE the shell frame (`shell-frame.ts`), trailing blank
 * rows dropped: the frame's top and bottom border rows are removed and each row
 * loses the gutter and the border on both sides, so a row reads exactly as it
 * did before the frame existed (the footer is the last line, the composer's
 * rounded box starts with " ╭" / " ╰").
 */
function nonEmptyLines(frame: string): string[] {
  const lines = frame
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line) => !/^ *[╭╰]─*[╮╯]$/.test(line))
    .map((line) => line.replace(/^ │/, "").replace(/│$/, "").trimEnd());
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/** The rendered line containing `needle`, or "". */
function lineWith(frame: string, needle: string): string {
  return frame.split("\n").find((line) => line.includes(needle)) ?? "";
}

// Short chrome labels: the sidebar is a fixed 30 columns, so `main` is only 30
// wide at the narrowest terminal the resize sweep visits. Long labels would clip
// and the assertions would be measuring truncation instead of layout.
const TITLE = "keryx · chrome";
const STATUS = "s/m";
const FOOTER_HINT = "/ commands";
const PLACEHOLDER = "ask keryx";
/**
 * Toast window for every test that asserts the toast is PRESENT.
 *
 * `showToast` arms `setTimeout(…, toastMs)` from the CALL, but the frame a test
 * reads is painted inside the FOLLOWING `flush()` — and `flush()` awaits a
 * render frame, not wall time (same clock/frame split as `ESC_PARSER_TIMEOUT_MS`
 * above). So the auto-clear and the paint race on the real clock. Measured on
 * this harness, at the exact AC2 sequence (`showToast` + `startBusy` +
 * `setBusyPhase`, then flush) the paint lands ~35-40ms after the call: with the
 * window at 35ms the toast survived into 0/10 frames, at 40ms into 10/10 — the
 * previous value sat ON that cliff, and a full `src/tui` run under CPU
 * contention lost the toast in 2/20 iterations. Holding the window open past
 * any possible frame takes the clock out of every presence assertion; only the
 * auto-clear test opts out, below. (`destroy()` clears the pending timer, so a
 * long window never outlives its test.)
 */
const TOAST_HOLD_MS = 60_000;
/**
 * …and the window for the one test that asserts the toast EXPIRES. Kept an
 * order of magnitude above that ~40ms paint deadline, so that test's own "it
 * rendered first" assertion is not racing the expiry it then waits for.
 */
const TOAST_CLEAR_MS = 300;
function numericVersionWithLength(length: number, digit: "8" | "9"): string {
  return `${digit.repeat(length - ".0.0".length)}.0.0`;
}

test("flow 142 AC4: sidebar notice keeps the fixed install command complete on two bounded rows", () => {
  const notice = formatSidebarVersionUpdateAdvisory({
    status: "update-available",
    currentVersion: "0.2.17",
    latestVersion: "0.2.18",
    installCommand: FIXED_INSTALL_COMMAND,
    source: "registry",
  });
  const commandRows = notice?.split("\n").slice(-2) ?? [];
  expect(commandRows).toHaveLength(2);
  expect(commandRows.every((line) => line.length <= SIDEBAR_TEXT_WIDTH)).toBe(true);
  expect(commandRows.join("")).toBe(FIXED_INSTALL_COMMAND);
});

async function mountChrome(
  otui: OtuiBundle,
  opts: { width?: number; height?: number; chrome?: Partial<ShellChromeOptions> } = {},
): Promise<TestSetup & { chrome: ShellChrome; destroy: () => void }> {
  const setup = await otui.testing.createTestRenderer({ width: opts.width ?? 90, height: opts.height ?? 24 });
  const chrome = await createShellChrome(otui.core, setup.renderer, {
    title: TITLE,
    status: STATUS,
    footerHint: FOOTER_HINT,
    placeholder: PLACEHOLDER,
    commands: commandsForMode("agent"),
    toastMs: TOAST_HOLD_MS,
    ...opts.chrome,
  });
  await setup.flush();
  return {
    ...setup,
    chrome,
    destroy: () => {
      chrome.destroy(); // clears the spinner/toast timers; a live interval outlives the test
      setup.renderer.destroy();
    },
  };
}

otuiTest("the shell sits inside a rounded frame with a gutter, and drops it on a small terminal", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 100, height: 30 });
  try {
    const rows = h.captureCharFrame().split("\n");
    // A one-column gutter, then the rounded corners, on the first and last rows.
    expect(rows[0]?.startsWith(" ╭")).toBe(true);
    expect(rows[0]?.trimEnd().endsWith("╮")).toBe(true);
    expect(rows[29]?.startsWith(" ╰")).toBe(true);
    // Every row between them is bordered on the left.
    expect(rows.slice(1, 29).every((row) => row.startsWith(" │"))).toBe(true);

    h.resize(70, 20);
    await h.flush();
    // No frame rows: the header is the first row and the footer the last, as before the frame.
    const narrow = h.captureCharFrame().split("\n").filter((row) => row.trim() !== "");
    expect(narrow[0]).toContain(TITLE);
    expect(narrow.at(-1)).toContain(FOOTER_HINT);
  } finally {
    h.destroy();
  }
});

otuiTest("a press on a clickable text or row starts no selection; plain transcript text still selects", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 100, height: 30 });
  try {
    let clicks = 0;
    const button = new otui.core.TextRenderable(h.renderer, {
      id: "probe-button", content: "[ Answer ]", onMouseDown: () => { clicks += 1; },
    });
    const row = new otui.core.BoxRenderable(h.renderer, { id: "probe-row", flexDirection: "row", onMouseDown: () => { clicks += 1; } });
    row.add(new otui.core.TextRenderable(h.renderer, { id: "probe-row-text", content: "failed  brew install" }));
    h.chrome.transcript.add(button);
    h.chrome.transcript.add(row);
    h.chrome.transcript.add(new otui.core.TextRenderable(h.renderer, { id: "probe-plain", content: "plain transcript line to copy" }));
    await h.flush();

    const at = (id: string): { x: number; y: number } => h.renderer.root.findDescendantById(id) as unknown as { x: number; y: number };
    const selected = (): string => h.renderer.getSelection()?.getSelectedText() ?? "";

    // A press-and-drag across a button or a row clicks it and selects nothing.
    await h.mockMouse.drag(at("probe-button").x, at("probe-button").y, at("probe-button").x + 6, at("probe-button").y);
    await h.flush();
    expect(selected()).toBe("");
    await h.mockMouse.drag(at("probe-row-text").x, at("probe-row-text").y, at("probe-row-text").x + 6, at("probe-row-text").y);
    await h.flush();
    expect(selected()).toBe("");
    expect(clicks).toBe(2);

    // Ordinary text keeps copy-on-select.
    await h.mockMouse.drag(at("probe-plain").x, at("probe-plain").y, at("probe-plain").x + 5, at("probe-plain").y);
    await h.flush();
    expect(selected()).toContain("plain");
  } finally {
    h.destroy();
  }
});

otuiTest("flow 413: trimming preserves a retained viewport anchor", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui);
  try {
    for (let i = 0; i < 256; i++) {
      h.chrome.transcript.add(new otui.core.TextRenderable(h.renderer, {
        id: `anchor-${i}`, content: `row ${i}`, flexShrink: 0,
      }));
    }
    await h.flush();
    h.chrome.scroll.stickyScroll = false;
    h.chrome.scroll.scrollTop = 100;
    await h.flush();
    const anchor = h.chrome.transcript.getChildren().find(n => n.id === "anchor-110")!;
    const y = anchor.y;
    for (let i = 256; i < 266; i++) {
      h.chrome.transcript.add(new otui.core.TextRenderable(h.renderer, {
        id: `anchor-${i}`, content: `row ${i}`, flexShrink: 0,
      }));
    }
    await h.flush();
    await h.flush();
    expect(anchor.isDestroyed).toBe(false);
    expect(anchor.y).toBe(y);
  } finally { h.destroy(); }
});
otuiTest("flow 413: expanded historical blocks are bounded too", async () => {
  const otui = requireOtui(); const h = await mountChrome(otui);
  try {
    const registry = createBlockRegistry();
    const mount = createBlockMount(otui.core, h.renderer, h.chrome.transcript, registry);
    for (let i = 0; i < 600; i++) {
      mount.add({ kind: "output", summary: `block ${i}`, fullText: "body", lineCount: 1 }, { startExpanded: true });
    }
    expect(h.chrome.transcript.getChildren().length).toBeLessThanOrEqual(257);
    expect(registry.list().length).toBeLessThanOrEqual(256);
  } finally { h.destroy(); }
});
otuiTest("flow 413: reset and empty finalize destroy streamed containers", async () => {
  const otui = requireOtui(); const h = await mountChrome(otui);
  try {
    const stream = createAssistantMessageStream(otui.core, h.renderer, h.chrome.transcript);
    for (const finish of [() => stream.reset(), () => stream.finalize("")]) {
      stream.push("partial");
      const node = h.chrome.transcript.getChildren().at(-1)!;
      finish();
      expect(node.isDestroyed).toBe(true);
      expect(h.chrome.transcript.getChildren()).not.toContain(node);
    }
  } finally { h.destroy(); }
});
otuiTest("flow 413: trim anchor does not undo intervening user scroll", async () => {
  const otui = requireOtui(); const h = await mountChrome(otui);
  try {
    for (let i = 0; i < 256; i++) {
      h.chrome.transcript.add(new otui.core.TextRenderable(h.renderer, {
        id: `scroll-${i}`, content: `row ${i}`, flexShrink: 0,
      }));
    }
    await h.flush(); h.chrome.scroll.stickyScroll = false;
    h.chrome.scroll.scrollTop = 100; await h.flush();
    h.chrome.transcript.add(new otui.core.TextRenderable(h.renderer, { id: "scroll-new", content: "new", flexShrink: 0 }));
    h.chrome.scroll.scrollTop = 150; await h.flush(); await h.flush();
    expect(h.chrome.scroll.scrollTop).toBe(150);
  } finally { h.destroy(); }
});
otuiTest("flow 413: completed transcript history plateaus and typing stays live", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui);
  try {
    let first: InstanceType<OtuiBundle["core"]["TextRenderable"]> | undefined;
    for (let i = 0; i < 4000; i++) {
      const node = new otui.core.TextRenderable(h.renderer, { id: `bounded-${i}`, content: `history ${i}` });
      first ??= node;
      h.chrome.transcript.add(node);
      if ([100, 500, 1000, 2000, 4000].includes(i + 1)) {
        expect(h.chrome.transcript.getChildren().length).toBeLessThanOrEqual(257);
      }
    }
    expect(first?.isDestroyed).toBe(true);
    await h.mockInput.pressKeys(["a", "b"]);
    await h.flush();
    expect(h.chrome.input.value).toBe("ab");
    expect(h.captureCharFrame()).toContain("ab");
  } finally {
    h.destroy();
  }
});
otuiTest("AC1: mounting the chrome renders header, transcript, composer and footer, with the composer focused", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });

  // The transcript handle is the real scrollbox content the IO renders into.
  h.chrome.transcript.add(new otui.core.TextRenderable(h.renderer, { id: "t1", content: "transcript line one" }));
  await h.flush();
  const frame = h.captureCharFrame();
  const lines = nonEmptyLines(frame);

  expect(frame).toContain(TITLE); // header bar
  expect(frame).toContain("transcript line one"); // transcript
  expect(frame).toContain(PLACEHOLDER); // composer placeholder
  expect(frame).toContain(FOOTER_HINT); // footer

  // Ordering, not mere presence: header above the transcript, transcript above
  // the composer, footer last. A pile of detached renderables would pass a
  // `toContain` sweep and fail this.
  const rowOf = (needle: string): number => lines.findIndex((line) => line.includes(needle));
  expect(rowOf(TITLE)).toBeGreaterThanOrEqual(0);
  expect(rowOf("transcript line one")).toBeGreaterThan(rowOf(TITLE));
  expect(rowOf(PLACEHOLDER)).toBeGreaterThan(rowOf("transcript line one"));
  expect(lines[lines.length - 1]).toContain(FOOTER_HINT);
  expect(lines.find((line) => line.includes("transcript line one"))?.startsWith("  ")).toBe(true); // workspace + transcript inset
  expect(lines[lines.length - 2]?.startsWith(" ╰")).toBe(true); // inset bordered composer, bottom row
  expect(lines[lines.length - 4]?.startsWith(" ╭")).toBe(true); // …and top row

  // The `/`-menu starts closed; the sidebar is mounted and carries the chrome's
  // right-hand column (its left border runs the full height).
  expect(h.chrome.menu.visible).toBe(false);
  expect(h.chrome.menuActive()).toBe(false);
  expect(lineWith(frame, TITLE)).toContain("│"); // sidebar border on the header row

  // The composer holds focus from mount, and is the live composer: typed keys
  // land in it and are readable through the input adapter.
  expect(h.chrome.textarea.focused).toBe(true);
  await h.mockInput.pressKeys(["h", "i"]);
  await h.flush();
  expect(h.chrome.input.value).toBe("hi");
  expect(h.captureCharFrame()).toContain("hi");

  // …and `focusComposer()` brings focus back after something else takes it.
  h.chrome.menu.focus();
  expect(h.chrome.textarea.focused).toBe(false);
  h.chrome.focusComposer();
  expect(h.chrome.textarea.focused).toBe(true);
  h.destroy();
});

otuiTest("full-width operator prompts become a replacing sticky context strip while scrolling", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 14 });
  const firstLine = "find merged branches";
  const secondLine = "remove their worktrees";
  const first = appendUserEcho(otui.core, h.renderer, h.chrome.transcript, {
    id: "prompt-1",
    line: firstLine,
    fullWidth: true,
  });
  h.chrome.registerUserPrompt(first, firstLine);
  for (let i = 0; i < 16; i += 1) {
    h.chrome.transcript.add(
      new otui.core.TextRenderable(h.renderer, { id: `answer-1-${i}`, content: `first answer ${i}` }),
    );
  }
  const second = appendUserEcho(otui.core, h.renderer, h.chrome.transcript, {
    id: "prompt-2",
    line: secondLine,
    fullWidth: true,
  });
  h.chrome.registerUserPrompt(second, secondLine);
  for (let i = 0; i < 16; i += 1) {
    h.chrome.transcript.add(
      new otui.core.TextRenderable(h.renderer, { id: `answer-2-${i}`, content: `second answer ${i}` }),
    );
  }
  await h.flush();
  await h.flush();
  expect(first.width).toBeGreaterThanOrEqual(h.chrome.transcript.width - 2);
  expect(first.height).toBe(1);

  h.chrome.scroll.scrollTop = 0;
  await h.flush();
  expect(h.chrome.promptPin.visible).toBe(false);
  expect(h.chrome.pinnedUserPrompt()).toBeUndefined();

  const firstTop = first.y - h.chrome.transcript.y;
  h.chrome.scroll.scrollTop = firstTop + 1;
  await h.flush();
  await h.flush();
  expect(h.chrome.promptPin.visible).toBe(true);
  expect(h.chrome.pinnedUserPrompt()).toBe(firstLine);
  expect(h.captureCharFrame()).toContain(`↥ ❯ ${firstLine}`);

  const secondTop = second.y - h.chrome.transcript.y;
  h.chrome.scroll.scrollTop = secondTop + 1;
  await h.flush();
  await h.flush();
  expect(h.chrome.pinnedUserPrompt()).toBe(secondLine);
  expect(h.captureCharFrame()).toContain(`↥ ❯ ${secondLine}`);
  h.destroy();
});

otuiTest("flow 142 AC4: shared chrome paints a persistent nonmodal update notice", async () => {
  const otui = requireOtui();
  let resolveCheck: (result: VersionCheckResult) => void = () => {};
  const check = new Promise<VersionCheckResult>((resolve) => {
    resolveCheck = resolve;
  });
  const h = await mountChrome(otui, { width: 100, height: 24, chrome: { versionCheck: check } });
  expect(h.chrome.textarea.focused).toBe(true);
  expect(h.captureCharFrame()).not.toContain("Keryx update");

  resolveCheck({
    status: "update-available",
    currentVersion: "0.2.17",
    latestVersion: "0.2.18",
    installCommand: FIXED_INSTALL_COMMAND,
    source: "registry",
  });
  await Promise.resolve();
  await h.flush();
  const first = h.captureCharFrame();
  const compact = first.replace(/[\s│]/g, "");
  expect(first).toContain("Keryx update");
  expect(compact).toContain("0.2.17→0.2.18");
  expect(first).toContain("npm install -g");
  expect(compact).toContain("@mrciphersmith/keryx@latest");
  expect(h.chrome.textarea.focused).toBe(true); // notice never steals focus

  await h.flush();
  expect(h.captureCharFrame()).toContain("Keryx update"); // persistent, not a toast
  h.destroy();
});

otuiTest("flow 142 AC4: 24-row shared chrome keeps the full command visible at the version boundary", async () => {
  const otui = requireOtui();
  const currentVersion = numericVersionWithLength(VERSION_STRING_LIMIT_CHARS, "8");
  const latestVersion = numericVersionWithLength(VERSION_STRING_LIMIT_CHARS, "9");
  const h = await mountChrome(otui, {
    width: 100,
    height: 24,
    chrome: {
      versionCheck: Promise.resolve({
        status: "update-available",
        currentVersion,
        latestVersion,
        installCommand: FIXED_INSTALL_COMMAND,
        source: "registry",
      }),
    },
  });
  await Promise.resolve();
  await h.flush();

  const compact = h.captureCharFrame().replace(/[\s│]/g, "");
  expect(currentVersion).toHaveLength(VERSION_STRING_LIMIT_CHARS);
  expect(latestVersion).toHaveLength(VERSION_STRING_LIMIT_CHARS);
  expect(compact).toContain(currentVersion);
  expect(compact).toContain(latestVersion);
  expect(compact).toContain(FIXED_INSTALL_COMMAND.replace(/\s/g, ""));
  h.destroy();
});

otuiTest("flow 142 AC4: late notice remains visible above a full 12-agent sidebar", async () => {
  const otui = requireOtui();
  let resolveCheck: (result: VersionCheckResult) => void = () => {};
  const check = new Promise<VersionCheckResult>((resolve) => { resolveCheck = resolve; });
  const h = await mountChrome(otui, { width: 100, height: 24, chrome: { versionCheck: check } });
  const sidebar = h.chrome.sidebarTop;
  sidebar.add(new otui.core.TextRenderable(h.renderer, { id: "full-title", content: "keryx" }));
  for (const [id, label, value] of [
    ["model", "Model", "provider/model"],
    ["cwd", "Directory", "/workspace"],
    ["ctx", "Context", "0 tokens"],
    ["tools", "Tools", "12 available"],
  ] as const) {
    sidebar.add(new otui.core.TextRenderable(h.renderer, { id: `full-${id}-k`, content: label, marginTop: 1 }));
    sidebar.add(new otui.core.TextRenderable(h.renderer, { id: `full-${id}-v`, content: value }));
  }
  sidebar.add(new otui.core.TextRenderable(h.renderer, { id: "full-status-k", content: "Status", marginTop: 1 }));
  sidebar.add(new otui.core.TextRenderable(h.renderer, {
    id: "full-status-v",
    content: Array.from({ length: 12 }, (_, index) => `● agent-${index + 1}`).join("\n"),
  }));
  await h.flush();

  resolveCheck({
    status: "update-available",
    currentVersion: "0.2.17",
    latestVersion: "0.2.18",
    installCommand: FIXED_INSTALL_COMMAND,
    source: "registry",
  });
  await Promise.resolve();
  await h.flush();

  const frame = h.captureCharFrame();
  expect(frame).toContain("Keryx update");
  // The advisory SPLITS the install command across two rows on purpose — it does
  // not fit one sidebar column — so the frame carries the two halves with the
  // sidebar's own chrome, the scrollbox's scrollbar cell included, between them.
  // Asserting on the halves proves the command is complete and unclipped without
  // depending on whatever that chrome paints between them.
  const halfAt = Math.ceil(FIXED_INSTALL_COMMAND.length / 2);
  expect(frame).toContain(FIXED_INSTALL_COMMAND.slice(0, halfAt));
  expect(frame).toContain(FIXED_INSTALL_COMMAND.slice(halfAt));
  expect(h.chrome.textarea.focused).toBe(true);
  h.destroy();
});

// flow 266 P2 — `sb-top` used to be a plain `BoxRenderable` with
// `flexShrink: 0`: content past what fit the terminal height was silently
// CLIPPED, not scrollable (a real defect, not cosmetic). It is now a
// `ScrollBoxRenderable` (`sidebarTop` bound to its `.content`, mirroring the
// transcript's own `scroll`/`transcript` pair). This test proves the
// scrollability against the real `@opentui/core` test renderer rather than
// assuming the flexbox shrink math, per the flow's own stated risk.
otuiTest("flow 266 AC7-AC9: sidebarTop is a real ScrollBoxRenderable that scrolls past clipped panels", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 14, chrome: { toastMs: TOAST_HOLD_MS } });

  // AC7: `sidebarTop` is `.content` of a real `ScrollBoxRenderable`, not a
  // bare box — same relationship `transcript` already has to `scroll`.
  expect(h.chrome.sidebarScroll).toBeInstanceOf(otui.core.ScrollBoxRenderable);
  expect(h.chrome.sidebarTop).toBe(h.chrome.sidebarScroll.content);

  // Mount enough sidebar panels — mirroring the real shell's Model/Usage/
  // Context/Directory/Branch/PR/Workspace/Review/Tools/Status/Subagents/
  // Background Jobs stack — to exceed the 14-row test terminal.
  const panels = [
    ["Model", "provider/model"],
    ["Usage", "1,234 tokens"],
    ["Context", "0 tokens"],
    ["Directory", "/workspace"],
    ["Branch", "feature/x"],
    ["PR", "#123"],
    ["Workspace", "ws-1"],
    ["Review", "pending"],
    ["Tools", "12 available"],
    ["Status", "idle"],
    ["Subagents", "0 running"],
    ["Background Jobs", "0 running"],
  ] as const;
  for (const [index, [label, value]] of panels.entries()) {
    h.chrome.sidebarTop.add(
      new otui.core.TextRenderable(h.renderer, { id: `sc-${index}-k`, content: label, marginTop: 1 }),
    );
    h.chrome.sidebarTop.add(new otui.core.TextRenderable(h.renderer, { id: `sc-${index}-v`, content: value }));
  }
  await h.flush();

  // AC9: the scrollbox reports more content than its own viewport height —
  // a real, provable overflow, not a clipped-but-unreachable one.
  expect(h.chrome.sidebarScroll.scrollHeight).toBeGreaterThan(h.chrome.sidebarScroll.height);

  // The last panel is out of view at the default (top) scroll position...
  expect(h.captureCharFrame()).not.toContain("Background Jobs");

  // AC8: `sidebarSpacer`/the toast stay direct children of `sidebar`, outside
  // the new scrollbox — reachable and pinned to the bottom regardless of how
  // full `sidebarTop` is. Checked BEFORE scrolling, at the box's resting
  // (top) position.
  h.chrome.showToast("still pinned");
  await h.flush();
  expect(h.captureCharFrame()).toContain("still pinned");

  // ...and the clipped panel is reachable by scrolling the box, proving the
  // content is actually retrievable through the scrollbox rather than merely
  // present-but-clipped (what the old `flexShrink: 0` plain box did).
  h.chrome.sidebarScroll.scrollTop = h.chrome.sidebarScroll.scrollHeight;
  await h.flush();
  expect(h.captureCharFrame()).toContain("Background Jobs");

  h.destroy();
});

otuiTest("flow 142 AC4-AC5: shared chrome stays silent for non-updates and ignores late teardown", async () => {
  const otui = requireOtui();
  for (const result of [
    { status: "up-to-date", currentVersion: "0.2.17", latestVersion: "0.2.17", source: "cache" },
    { status: "unavailable", currentVersion: "0.2.17", reason: "network" },
  ] satisfies VersionCheckResult[]) {
    const h = await mountChrome(otui, { chrome: { versionCheck: Promise.resolve(result) } });
    await Promise.resolve();
    await h.flush();
    expect(h.captureCharFrame()).not.toContain("Keryx update");
    h.destroy();
  }

  let resolveLate: (result: VersionCheckResult) => void = () => {};
  const late = new Promise<VersionCheckResult>((resolve) => {
    resolveLate = resolve;
  });
  const h = await mountChrome(otui, { chrome: { versionCheck: late } });
  h.destroy();
  resolveLate({
    status: "update-available",
    currentVersion: "0.2.17",
    latestVersion: "0.2.18",
    installCommand: FIXED_INSTALL_COMMAND,
    source: "registry",
  });
  await Promise.resolve(); // no paint into the destroyed renderer and no rejection
});

otuiTest("AC2: showToast and the busy status are live at mount, not placeholder no-ops rebound later", async () => {
  const otui = requireOtui();
  // The pre-extraction closure assigned `showToast` / `setBusyPhase` as no-ops
  // and rebound them 100-400 lines later; anything firing in between was
  // silently dropped. Here both are the FIRST calls after mount, on a toast
  // window (`TOAST_HOLD_MS`) that cannot expire before the frame is painted —
  // a toast missing from that frame therefore means it was SWALLOWED, which is
  // the only thing this test is entitled to conclude.
  const h = await mountChrome(otui, { width: 90, height: 20 });
  h.chrome.showToast("Copied to clipboard");
  h.chrome.startBusy("waiting for model");
  h.chrome.setBusyPhase("thinking");
  await h.flush();

  const frame = h.captureCharFrame();
  expect(frame).toContain("Copied to clipboard"); // the toast was NOT swallowed
  // flow 468 AC20: the phase lives on the single busy line above the composer, not in the footer row.
  expect(frame).toContain("thinking"); // the phase was NOT swallowed
  h.destroy();
});

otuiTest("AC3: `/` opens the menu, printable keys filter it, Esc closes it and returns focus to the composer", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  expect(h.chrome.menu.visible).toBe(false);

  // `/` alone opens the dropdown with the whole registry, and the dropdown —
  // not the composer — owns the keyboard from that moment.
  await h.mockInput.pressKeys(["/"]);
  await h.flush();
  expect(h.chrome.menu.visible).toBe(true);
  expect(h.chrome.menuActive()).toBe(true);
  expect(h.chrome.textarea.focused).toBe(false);
  const opened = h.captureCharFrame();
  expect(opened).toContain("/help");
  // `/model` is the second entry: on screen when unfiltered, gone once filtered.
  // (`/clear` is further down than the menu's visible window — a described
  // option costs two rows — so it is not a usable frame marker.)
  expect(opened).toContain("/model");
  expect(h.chrome.menu.options.length).toBe(commandsForMode("agent").length);

  // A printable key is re-routed back into the composer value so typing still
  // filters live, even though the composer is not the focused renderable.
  await h.mockInput.pressKeys(["h"]);
  await h.flush();
  expect(h.chrome.input.value).toBe("/h");
  const filtered = h.captureCharFrame();
  expect(filtered).toContain("/help");
  expect(filtered).toContain("/history");
  expect(filtered).not.toContain("/model"); // filtered out by the `h` prefix
  expect(h.chrome.menu.options.length).toBe(2); // /help and /history
  expect(h.chrome.menu.visible).toBe(true);

  // Backspace widens the filter again.
  await h.mockInput.pressKeys(["\x7f"]);
  await h.flush();
  expect(h.chrome.input.value).toBe("/");
  expect(h.captureCharFrame()).toContain("/model");
  expect(h.chrome.menu.options.length).toBe(commandsForMode("agent").length);

  // Esc closes the menu, clears the query and hands the keyboard back.
  await pressEscapeAndSettle(h);
  expect(h.chrome.menu.visible).toBe(false);
  expect(h.chrome.menuActive()).toBe(false);
  expect(h.chrome.textarea.focused).toBe(true);
  expect(h.chrome.input.value).toBe("");
  expect(h.captureCharFrame()).not.toContain("/help");

  // The composer is genuinely usable again afterwards.
  await h.mockInput.pressKeys(["o", "k"]);
  await h.flush();
  expect(h.chrome.input.value).toBe("ok");
  h.destroy();
});

otuiTest("Tab ACCEPTS the highlighted command into the composer instead of running it", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });

  // Filter down to `/goal` — a command with a required text argument that
  // Enter-select (`ITEM_SELECTED`) alone has no way to supply.
  await h.mockInput.pressKeys(["/", "g", "o", "a", "l"]);
  await h.flush();
  expect(h.chrome.input.value).toBe("/goal");
  expect(h.chrome.menu.visible).toBe(true);
  expect(h.chrome.menuActive()).toBe(true);

  h.mockInput.pressTab();
  await h.flush();

  // The dropdown closes and hands the keyboard back — WITHOUT submitting —
  // pre-filled so the user can keep typing the goal text right away.
  expect(h.chrome.menu.visible).toBe(false);
  expect(h.chrome.menuActive()).toBe(false);
  expect(h.chrome.textarea.focused).toBe(true);
  expect(h.chrome.input.value).toBe("/goal ");

  // Genuinely continuable: further typing lands after the accepted command.
  await h.mockInput.pressKeys(["h", "i"]);
  await h.flush();
  expect(h.chrome.input.value).toBe("/goal hi");
  h.destroy();
});

otuiTest("hideMenu: dropping the dropdown for an overlay keeps the draft and re-arms a FOCUSED reopen", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });

  // The user typed a `/…` query, then an approval dock / ask_user / resume
  // picker needs the screen. Those callers used to write `chrome.menu.visible =
  // false` directly, which left the private `menuNav` true.
  await h.mockInput.pressKeys(["/"]);
  await h.flush();
  expect(h.chrome.menuActive()).toBe(true);

  h.chrome.hideMenu();
  await h.flush();
  expect(h.chrome.menu.visible).toBe(false);
  expect(h.chrome.menuActive()).toBe(false);
  expect(h.chrome.input.value).toBe("/"); // unlike closeMenu, the draft survives

  // The dock closes and hands focus back (every one of those call sites does).
  h.chrome.focusComposer();
  await h.flush();
  expect(h.chrome.textarea.focused).toBe(true);

  // The next keystroke must reopen a menu that OWNS THE KEYBOARD. With `menuNav`
  // left stuck true, `refilter` skips its `menu.focus()` and the dropdown comes
  // back visible but unfocused — ↑/↓/Enter would go to the composer behind it.
  await h.mockInput.pressKeys(["h"]);
  await h.flush();
  expect(h.chrome.input.value).toBe("/h");
  expect(h.chrome.menu.visible).toBe(true);
  expect(h.chrome.menuActive()).toBe(true);
  expect(h.chrome.menu.focused).toBe(true);
  expect(h.chrome.textarea.focused).toBe(false);
  h.destroy();
});

otuiTest("AC3: an active overlay suppresses the `/`-menu key router", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  await h.mockInput.pressKeys(["/"]);
  await h.flush();
  expect(h.chrome.menu.visible).toBe(true);
  expect(h.chrome.overlayActive()).toBe(false);

  // An overlay owns the keyboard (a picker, an approval dock): printable keys
  // must not be swallowed into the menu's filter query behind it.
  let overlayUp = false;
  const release = h.chrome.addOverlaySource(() => overlayUp);
  overlayUp = true;
  expect(h.chrome.overlayActive()).toBe(true);

  await h.mockInput.pressKeys(["h"]);
  await h.flush();
  expect(h.chrome.input.value).toBe("/"); // NOT "/h" — the router stayed out of it
  expect(h.captureCharFrame()).toContain("/model"); // …so the menu never refiltered
  expect(h.chrome.menu.options.length).toBe(commandsForMode("agent").length);

  // Same for Esc: the overlay, not the menu, decides what Esc means.
  await pressEscapeAndSettle(h);
  expect(h.chrome.menu.visible).toBe(true);

  // Dropping the overlay re-arms the router — the suppression is the overlay's,
  // not a menu that stopped working.
  overlayUp = false;
  expect(h.chrome.overlayActive()).toBe(false);
  await h.mockInput.pressKeys(["h"]);
  await h.flush();
  expect(h.chrome.input.value).toBe("/h");
  expect(h.captureCharFrame()).not.toContain("/model");

  // `withOverlay` is the same guard for the duration of an async run …
  const seen: boolean[] = [];
  await h.chrome.withOverlay(async () => {
    seen.push(h.chrome.overlayActive());
    await h.mockInput.pressKeys(["e"]);
    await h.flush();
  });
  expect(seen).toEqual([true]);
  expect(h.chrome.input.value).toBe("/h"); // the key never reached the filter
  expect(h.chrome.overlayActive()).toBe(false); // …and the depth unwound

  // Releasing the registered source removes it for good.
  overlayUp = true;
  release();
  expect(h.chrome.overlayActive()).toBe(false);
  h.destroy();
});

otuiTest("AC4: showToast renders and auto-clears", async () => {
  const otui = requireOtui();
  // The ONE test that wants a toast to expire, so the ONE that opts out of
  // `TOAST_HOLD_MS`. Its own presence assertions still need to outrun the
  // window, hence `TOAST_CLEAR_MS` rather than a value near the paint deadline.
  const h = await mountChrome(otui, { width: 90, height: 20, chrome: { toastMs: TOAST_CLEAR_MS } });
  h.chrome.showToast("Copied to clipboard");
  await h.flush();
  expect(h.captureCharFrame()).toContain("Copied to clipboard");

  // A second toast replaces the first rather than queueing behind it.
  h.chrome.showToast("Session saved");
  await h.flush();
  const replaced = h.captureCharFrame();
  expect(replaced).toContain("Session saved");
  expect(replaced).not.toContain("Copied to clipboard");

  // …and it clears itself after `toastMs`. The wait is generous in the SAFE
  // direction: overshooting the window can only make the clear more certain,
  // where undershooting a presence assertion is what made AC2 flaky.
  await new Promise((resolve) => setTimeout(resolve, TOAST_CLEAR_MS * 2));
  await h.flush();
  expect(h.captureCharFrame()).not.toContain("Session saved");

  // The rest of the chrome is untouched by the toast's expiry.
  expect(h.captureCharFrame()).toContain(FOOTER_HINT);
  h.destroy();
});

otuiTest("flow 468 AC20: AC4: setBusyPhase is reflected in the footer, and stopBusy restores the idle hint", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  const footerRow = (): string => {
    const lines = nonEmptyLines(h.captureCharFrame());
    return lines[lines.length - 1] ?? "";
  };
  // Idle: the hint, and the status label on the right of the same row.
  expect(footerRow()).toContain(FOOTER_HINT);
  expect(footerRow()).toContain(STATUS);

  h.chrome.startBusy("waiting for model");
  await h.flush();
  // flow 468 AC20: the phase is painted ONCE, on the busy line above the
  // composer; the footer row keeps the status label and swaps the idle hint
  // for the busy key hints.
  expect(h.captureCharFrame()).toContain("waiting for model");
  expect(footerRow()).not.toContain("waiting for model");
  expect(footerRow()).toContain(STATUS);
  expect(footerRow()).toContain("Esc interrupt");

  h.chrome.setBusyPhase("running read_file");
  await h.flush();
  expect(h.captureCharFrame()).toContain("running read_file");
  expect(h.captureCharFrame()).not.toContain("waiting for model");
  expect(footerRow()).not.toContain("running read_file");

  h.chrome.setBusyPhase("thinking");
  await h.flush();
  expect(h.captureCharFrame()).toContain("thinking");
  expect(footerRow()).not.toContain("thinking");

  h.chrome.stopBusy();
  await h.flush();
  expect(footerRow()).toContain(FOOTER_HINT);
  expect(footerRow()).not.toContain("Esc interrupt");
  expect(h.captureCharFrame()).not.toContain("thinking");

  // Idle `setBusyPhase` does not paint a phase over the idle hint.
  h.chrome.setBusyPhase("waiting for model");
  await h.flush();
  expect(footerRow()).toContain(FOOTER_HINT);
  h.destroy();
});

otuiTest("setStatus survives stopBusy: footer-right keeps the new provider/model", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  const footerRow = (): string => {
    const lines = nonEmptyLines(h.captureCharFrame());
    return lines[lines.length - 1] ?? "";
  };
  expect(footerRow()).toContain(STATUS);

  h.chrome.setStatus("grok/grok-4.6");
  await h.flush();
  expect(footerRow()).toContain("grok/grok-4.6");
  expect(footerRow()).not.toContain(STATUS);

  // The next busy/idle cycle used to restore the launch-time `opts.status`,
  // so a mid-session `/model` switch looked updated until the turn ended.
  h.chrome.startBusy("waiting for model");
  await h.flush();
  h.chrome.stopBusy();
  await h.flush();
  expect(footerRow()).toContain(FOOTER_HINT);
  expect(footerRow()).toContain("grok/grok-4.6");
  expect(footerRow()).not.toContain(STATUS);
  h.destroy();
});

otuiTest("flow 468 AC20: AC4b: the in-transcript busy line is re-pinned to the end when content is added after it", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 30 });
  h.chrome.startBusy("waiting for model");
  await h.flush();
  // A block streams BELOW the busy line (the line was added first, so it used
  // to drift to the top); the chrome must re-pin it as the last transcript row.
  h.chrome.transcript.add(
    new otui.core.TextRenderable(h.chrome.renderer, { id: "pin-probe", content: "block after busy" }),
  );
  await h.flush();
  const lines = nonEmptyLines(h.captureCharFrame());
  // The in-transcript copy is the dim line WITHOUT the status label (the
  // footer copy carries STATUS on the same row).
  const inTranscript = (): string =>
    lines.find((l) => l.includes("waiting for model") && !l.includes(STATUS)) ?? "";
  const blockIdx = lines.findIndex((l) => l.includes("block after busy"));
  const busyIdx = lines.indexOf(inTranscript());
  expect(blockIdx).toBeGreaterThanOrEqual(0);
  expect(busyIdx).toBeGreaterThan(blockIdx); // status stayed BELOW the new block
  // flow 468 AC20: the footer row no longer repeats the phase + timer; it keeps the status.
  expect(lines[lines.length - 1]).not.toContain("waiting for model");
  expect(lines[lines.length - 1]).toContain(STATUS);
  h.destroy();
});

otuiTest("flow 468 AC20: AC4c: the footer right slot shows the permission mode while busy", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, {
    width: 90,
    height: 24,
    chrome: { permissionMode: () => "auto" },
  });
  const footerRow = (): string => {
    const lines = nonEmptyLines(h.captureCharFrame());
    return lines[lines.length - 1] ?? "";
  };
  expect(footerRow()).not.toContain("auto"); // idle: status label only
  h.chrome.startBusy("waiting for model");
  await h.flush();
  expect(footerRow()).not.toContain("waiting for model"); // flow 468 AC20: busy line is not repeated here
  expect(footerRow()).toContain("mode auto");
  h.chrome.stopBusy();
  await h.flush();
  expect(footerRow()).toContain(FOOTER_HINT);
  expect(footerRow()).not.toContain("mode auto");
  h.destroy();
});

otuiTest("AC5: resize keeps the composer and footer on screen at four terminal sizes (flow-075 guard)", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 24 });
  // Enough transcript to overflow every viewport below. Deliberately PLAIN text
  // renderables: the pinned upstream defect (a BORDERED child in a ScrollBox at
  // `scrollTop === 2` overdraws the row beneath it, `tui-shell.test.ts`) needs a
  // bordered child, so nothing here can accidentally depend on it.
  for (let i = 0; i < 60; i++) {
    h.chrome.transcript.add(new otui.core.TextRenderable(h.renderer, { id: `f${i}`, content: `payload line ${i}` }));
  }
  h.chrome.input.value = "draft prompt";
  await h.flush();
  expect(h.captureCharFrame()).toContain("payload line 59"); // the transcript really did fill

  for (const [width, height] of [
    [90, 24],
    [70, 18],
    [120, 30],
    [60, 12],
  ] as const) {
    h.resize(width, height);
    await h.flush();
    const at = `${width}x${height}`;
    const frame = h.captureCharFrame();
    const lines = nonEmptyLines(frame);

    // A full transcript must not shove the chrome out of the viewport: the
    // footer is the last row and the composer's rounded box owns exactly the
    // three rows directly above it.
    expect(`${at}: ${lines[lines.length - 1]?.includes(FOOTER_HINT)}`).toBe(`${at}: true`);
    expect(`${at}: ${lines[lines.length - 2]?.startsWith(" ╰")}`).toBe(`${at}: true`);
    expect(`${at}: ${lines[lines.length - 4]?.startsWith(" ╭")}`).toBe(`${at}: true`);
    // The draft survives every resize and stays rendered.
    expect(`${at}: ${h.chrome.input.value}`).toBe(`${at}: draft prompt`);
    expect(`${at}: ${frame.includes("draft prompt")}`).toBe(`${at}: true`);
    // The composer still holds focus and still accepts keys after the resize.
    expect(`${at}: ${h.chrome.textarea.focused}`).toBe(`${at}: true`);
  }
  h.destroy();
});

otuiTest("AC1: composer submissions and `/`-menu selections both reach the submit hook", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  const submitted: string[] = [];
  h.chrome.onSubmit((line) => {
    submitted.push(line);
  });

  // Enter in the composer submits the trimmed line and clears the composer.
  h.chrome.input.value = "  where am I?  ";
  await h.flush();
  h.mockInput.pressEnter();
  await h.flush();
  expect(submitted).toEqual(["where am I?"]);
  expect(h.chrome.input.value).toBe("");

  // Selecting a command from the `/` dropdown runs it through the same hook and
  // hands focus back to the composer.
  await h.mockInput.pressKeys(["/", "h"]);
  await h.flush();
  expect(h.chrome.menu.visible).toBe(true);
  h.mockInput.pressEnter();
  await h.flush();
  expect(submitted).toEqual(["where am I?", "/help"]);
  expect(h.chrome.menu.visible).toBe(false);
  expect(h.chrome.textarea.focused).toBe(true);
  expect(h.chrome.input.value).toBe("");
  h.destroy();
});

otuiTest("Enter runs the command typed in full, not a longer or earlier one that starts with it", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  const submitted: string[] = [];
  h.chrome.onSubmit((line) => {
    submitted.push(line);
  });
  for (const typed of ["/mode", "/flow", "/mo"]) {
    await h.mockInput.pressKeys([...typed]);
    await h.flush();
    h.mockInput.pressEnter();
    await h.flush();
  }
  // A part of a name still runs the first match.
  expect(submitted).toEqual(["/mode", "/flow", "/model"]);
  h.destroy();
});

test("composerMaxRowsForViewport: one third of the terminal, at least one row", () => {
  expect(composerMaxRowsForViewport(24)).toBe(8);
  expect(composerMaxRowsForViewport(9)).toBe(3);
  expect(composerMaxRowsForViewport(2)).toBe(1);
  expect(composerMaxRowsForViewport(0)).toBe(6);
});

test("wrappedLineCount: long lines become extra visual rows", () => {
  expect(wrappedLineCount("", 10)).toBe(1);
  expect(wrappedLineCount("abc", 10)).toBe(1);
  expect(wrappedLineCount("a".repeat(25), 10)).toBe(3);
  expect(wrappedLineCount("one\ntwo", 10)).toBe(2);
  expect(composerHeightForLines(wrappedLineCount("a".repeat(80), 20), 8)).toBe(4);
});

otuiTest("composer grows with wrapped text up to one third of the viewport", async () => {
  const otui = requireOtui();
  const height = 24;
  const h = await mountChrome(otui, { width: 90, height });
  const cap = composerMaxRowsForViewport(height);

  h.chrome.input.value = "a".repeat(200);
  h.chrome.syncComposerHeight();
  await h.flush();
  expect(h.chrome.textarea.height).toBeGreaterThan(1);
  expect(h.chrome.textarea.height).toBeLessThanOrEqual(cap);

  h.chrome.input.value = Array.from({ length: 20 }, () => "line").join("\n");
  h.chrome.syncComposerHeight();
  await h.flush();
  expect(h.chrome.textarea.height).toBe(cap);
  h.destroy();
});

otuiTest("AC1: multiline paste inserts as one composer value and submits once", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  const submitted: string[] = [];
  h.chrome.onSubmit((line) => {
    submitted.push(line);
  });

  await h.mockInput.pasteBracketedText("first line\nsecond line\nthird");
  await h.flush();
  expect(submitted).toEqual([]);
  expect(h.chrome.input.value).toBe("first line\nsecond line\nthird");

  h.mockInput.pressEnter();
  await h.flush();
  expect(submitted).toEqual(["first line\nsecond line\nthird"]);
  expect(h.chrome.input.value).toBe("");
  h.destroy();
});

// Flow 170 T6 (PRD FR-11/FR-13/FR-15): region click-to-focus. `queueDock`'s
// own handler is wired in `tui-shell.ts` (it fires the `enterQueueNav`
// closure that lives there, not in this module) and has no headless harness
// to test against — same documented limitation flow 170's own plan records
// for `launchTuiAgentShell` — so only the two handlers actually owned by
// `createShellChrome` are covered here.

otuiTest("AC12/AC14: clicking the transcript focuses the composer, deferring to an active overlay", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  const scrollBox = h.renderer.root.findDescendantById("transcript") as unknown as { x: number; y: number };

  // Move focus off the composer first so the click is what brings it back,
  // not mount's own ambient default (AC1 already covers that).
  h.chrome.menu.focus();
  expect(h.chrome.textarea.focused).toBe(false);
  await h.mockMouse.click(scrollBox.x + 1, scrollBox.y + 1);
  await h.flush();
  expect(h.chrome.textarea.focused).toBe(true);

  // FR-15: the same click must NOT steal focus while an overlay (here: the
  // approval/choice dock) is active.
  h.chrome.menu.focus();
  expect(h.chrome.textarea.focused).toBe(false);
  h.chrome.dock.visible = true;
  await h.mockMouse.click(scrollBox.x + 1, scrollBox.y + 1);
  await h.flush();
  expect(h.chrome.textarea.focused).toBe(false);
  h.chrome.dock.visible = false;
  h.destroy();
});

otuiTest("AC11/AC14: clicking the sidebar never steals or blocks composer focus", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  const sidebarBox = h.renderer.root.findDescendantById("sidebar") as unknown as { x: number; y: number };

  // The sidebar is display-only (no focusable child of its own today, see
  // shell-chrome.ts's `sidebar.onMouseDown` comment) — clicking it must
  // leave the composer exactly as it was: focused, and still live for
  // typing. Making the sidebar itself "focused" would blur the composer and
  // swallow keystrokes into nothing, since a plain BoxRenderable has no
  // `handleKeyPress` — this test is the regression guard for that.
  expect(h.chrome.textarea.focused).toBe(true);
  await h.mockMouse.click(sidebarBox.x + 1, sidebarBox.y);
  await h.flush();
  expect(h.chrome.textarea.focused).toBe(true);
  await h.mockInput.pressKeys(["h", "i"]);
  await h.flush();
  expect(h.chrome.input.value).toBe("hi");

  // FR-15 guard, kept for symmetry with the other two region handlers even
  // though this one has no focus side effect to guard yet.
  h.chrome.dock.visible = true;
  await h.mockMouse.click(sidebarBox.x + 1, sidebarBox.y);
  await h.flush();
  expect(h.chrome.textarea.focused).toBe(true);
  h.chrome.dock.visible = false;
  h.destroy();
});

otuiTest("a theme switch repaints every theme-colored renderable in place, not just the chrome's own surfaces", async () => {
  const otui = requireOtui();
  const previous = getThemeId();
  let h: Awaited<ReturnType<typeof mountChrome>> | undefined;
  try {
    h = await mountChrome(otui);
    // Deterministic base palette for the walk: content below is painted with
    // groknight's hexes, and a switch to grokday must move every one of them.
    applyThemeId("groknight");
    await h.flush();
    expect(themeColorToHex(h.chrome.sidebar.borderColor)).toBe(resolveTheme("groknight").border);
    expect(themeColorToHex(h.chrome.composer.borderColor)).toBe(resolveTheme("groknight").border);
    expect(themeColorToHex(h.chrome.header.backgroundColor)).toBe(resolveTheme("groknight").bg);
    expect(themeColorToHex(h.chrome.footer.backgroundColor)).toBe(resolveTheme("groknight").bg);
    expect(themeColorToHex(h.chrome.promptPin.backgroundColor)).toBe(resolveTheme("groknight").highlight);

    // Content painted at creation with the CURRENT palette: a user echo frame,
    // an assistant code-segment frame and a red-toned tool block header.
    const echo = appendUserEcho(otui.core, h.renderer, h.chrome.transcript, { id: "ue-1", line: "hello" });
    createSegmentView(otui.core, h.renderer, h.chrome.transcript, { kind: "code", lang: "ts", body: "const x = 1;" });
    const toolState = {
      id: "b1",
      kind: "tool",
      summary: "ran ls",
      lineCount: 3,
      fullText: "a\nb\nc",
      collapsed: true,
      retained: true,
      truncated: false,
    };
    const block = createBlockView(otui.core, h.renderer, h.chrome.transcript, toolState, { tone: "red" });
    block.render(toolState);
    expect(block).toBeDefined();
    await h.flush();

    const collect = (node: unknown, out: string[]): void => {
      const target = node as {
        borderColor?: unknown;
        backgroundColor?: unknown;
        fg?: unknown;
        getChildren?: () => readonly unknown[];
      };
      for (const prop of ["borderColor", "backgroundColor", "fg"] as const) {
        const hex = themeColorToHex(target[prop]);
        if (hex !== undefined) {
          out.push(hex);
        }
      }
      if (typeof target.getChildren === "function") {
        for (const child of target.getChildren()) {
          collect(child, out);
        }
      }
    };
    const slots = (id: "groknight" | "grokday"): string[] => {
      const palette = resolveTheme(id);
      return [
        palette.bg,
        palette.panel,
        palette.highlight,
        palette.border,
        palette.text,
        palette.muted,
        palette.user,
        palette.assistant,
        palette.tool,
        palette.side,
        palette.focus,
        palette.error,
        palette.ok,
      ];
    };

    const before: string[] = [];
    collect(h.chrome.transcript, before);
    expect(before.length).toBeGreaterThan(0);
    // The walk must have captured the theme-painted elements, not just the
    // boxes' DEFAULT border (#ffffff, materialized for every borderless box).
    const night = slots("groknight");
    expect(before.some((color) => night.includes(color))).toBe(true);

    // The switch: every renderable painted with a groknight slot must move to
    // the matching grokday slot; no groknight slot may survive anywhere under
    // the transcript (the chrome's own surfaces are covered by the explicit
    // assignments in `applyTheme`).
    applyThemeId("grokday");
    await h.flush();
    expect(themeColorToHex(h.chrome.sidebar.borderColor)).toBe(resolveTheme("grokday").border);
    expect(themeColorToHex(h.chrome.composer.borderColor)).toBe(resolveTheme("grokday").border);
    expect(themeColorToHex(h.chrome.header.backgroundColor)).toBe(resolveTheme("grokday").bg);
    expect(themeColorToHex(h.chrome.footer.backgroundColor)).toBe(resolveTheme("grokday").bg);
    expect(themeColorToHex(h.chrome.promptPin.backgroundColor)).toBe(resolveTheme("grokday").highlight);

    const after: string[] = [];
    collect(h.chrome.transcript, after);
    expect(after.length).toBe(before.length);
    const day = slots("grokday");
    for (const color of before) {
      const slot = night.indexOf(color);
      const expected = slot >= 0 ? day[slot] : undefined;
      if (expected !== undefined) {
        expect(expected).not.toBe(color);
        expect(after).toContain(expected);
      }
    }
    expect(after.some((color) => night.includes(color))).toBe(false);
    expect(after).not.toEqual(before);

    // Direct handles: the echo frame's border moved with the palette.
    expect(themeColorToHex(echo.borderColor)).toBe(day[night.indexOf(resolveTheme("groknight").border)]);
  } finally {
    applyThemeId(previous);
    h?.destroy();
  }
});

test("theme repaint updates existing styled prose, syntax, diff backgrounds, and table-cell chunks in place", () => {
  const from = resolveTheme("groknight");
  const to = resolveTheme("grokday");
  const derive = (theme: typeof from) => (themeModule as unknown as {
    deriveTranscriptPalette(value: typeof from): {
      prose: string;
      codeKeyword: string;
      diffAdd: string;
      diffAddBackground: string;
      tableHeader: string;
    };
  }).deriveTranscriptPalette(theme);
  const oldPalette = derive(from);
  const nextPalette = derive(to);
  const proseChunk = { text: "prose", fg: oldPalette.prose };
  const keywordChunk = { text: "const", fg: oldPalette.codeKeyword };
  const diffChunk = { text: "+added", fg: oldPalette.diffAdd, bg: oldPalette.diffAddBackground };
  const tableChunk = { text: "Header", fg: oldPalette.tableHeader };
  const prose = { content: { chunks: [proseChunk, keywordChunk, diffChunk] } };
  const tableCell = { content: { chunks: [tableChunk] } };
  const table = { getChildren: () => [tableCell] };
  const root = { getChildren: () => [prose, table] };

  (shellChromeModule as unknown as {
    recolorThemeTree(node: unknown, fromTheme: typeof from, toTheme: typeof to): void;
  }).recolorThemeTree(root, from, to);

  expect(root.getChildren()[0]).toBe(prose);
  expect(proseChunk.fg).toBe(nextPalette.prose);
  expect(keywordChunk.fg).toBe(nextPalette.codeKeyword);
  expect(diffChunk).toMatchObject({ fg: nextPalette.diffAdd, bg: nextPalette.diffAddBackground });
  expect(tableChunk.fg).toBe(nextPalette.tableHeader);
});

otuiTest("next-step suggestion: shows in the composer placeholder while empty, hides on input and returns when the text is erased", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  h.chrome.showSuggestion("git push origin main");
  await h.flush();
  // Empty composer → the suggestion is the placeholder.
  expect(h.captureCharFrame()).toContain("git push origin main");
  expect(h.chrome.suggestionActive()).toBe(true);

  // Typing hides the hint (the key still lands in the composer) without dropping it.
  await h.mockInput.pressKeys(["h"]);
  await h.flush();
  expect(h.chrome.input.value).toBe("h");
  expect(h.captureCharFrame()).not.toContain("git push origin main");
  expect(h.chrome.suggestionActive()).toBe(true);

  // Erasing the typed text brings it back, still acceptable with Tab.
  h.mockInput.pressBackspace();
  await h.flush();
  expect(h.chrome.input.value).toBe("");
  expect(h.captureCharFrame()).toContain("git push origin main");
  h.mockInput.pressTab();
  await h.flush();
  expect(h.chrome.input.value).toBe("git push origin main");

  // A new turn retires it.
  h.chrome.clearSuggestion();
  expect(h.chrome.suggestionActive()).toBe(false);
  h.destroy();
});

otuiTest("next-step suggestion: Tab inserts it without submitting", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  const submitted: string[] = [];
  h.chrome.onSubmit((line) => submitted.push(line));

  // Tab fills the composer, does NOT submit.
  h.chrome.showSuggestion("run the tests");
  await h.flush();
  h.mockInput.pressTab();
  await h.flush();
  expect(h.chrome.input.value).toBe("run the tests");
  // Stored until a new turn, so erasing the accepted text shows it again.
  expect(h.chrome.suggestionActive()).toBe(true);
  expect(submitted).toEqual([]);
  h.destroy();
});

// AC14 (flow 268): a bare Enter on an empty composer must NOT submit an
// active placeholder suggestion — it behaves exactly like Enter on an empty
// composer with no suggestion at all (a no-op `emitSubmit("")`; the actual
// no-op behavior for an empty line lives in tui-shell.ts's `runLine`, out of
// this file's reach, so this test only proves shell-chrome itself never
// special-cases Enter+suggestion into an implicit accept). Only Tab/Right
// (tested above / below) accept a suggestion into the composer.
otuiTest("next-step suggestion: bare Enter on an empty composer does not submit it, and the hint stays active", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  const submitted: string[] = [];
  h.chrome.onSubmit((line) => submitted.push(line));

  h.chrome.showSuggestion("commit the fix");
  await h.flush();
  expect(h.chrome.input.value).toBe("");
  h.mockInput.pressEnter();
  await h.flush();
  // `emitSubmit("")` still fires (mirrors Enter-on-empty-composer with no
  // hint) — it is `runLine`'s job upstream to no-op on an empty line, not
  // shell-chrome's job to swallow the submit.
  expect(submitted).toEqual([""]);
  expect(h.chrome.suggestionActive()).toBe(true);
  expect(h.chrome.input.value).toBe("");

  // Tab/Right still accepts it after the no-op Enter.
  h.mockInput.pressTab();
  await h.flush();
  expect(h.chrome.input.value).toBe("commit the fix");
  h.destroy();
});

otuiTest("onComposerActivity fires on typing even with no suggestion shown, and stops after unsubscribe", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  let calls = 0;
  const unsubscribe = h.chrome.onComposerActivity(() => {
    calls += 1;
  });

  // No suggestion is active at all — this is the seam a caller uses to
  // invalidate an in-flight suggestion REQUEST before any text exists to
  // dismiss (AC14).
  expect(h.chrome.suggestionActive()).toBe(false);
  await h.mockInput.pressKeys(["h"]);
  await h.flush();
  expect(calls).toBeGreaterThan(0);

  const callsAfterFirstKey = calls;
  unsubscribe();
  await h.mockInput.pressKeys(["i"]);
  await h.flush();
  expect(calls).toBe(callsAfterFirstKey);
  h.destroy();
});

otuiTest("next-step suggestion: stored but hidden while the composer has text; reappears once emptied", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  await h.mockInput.pressKeys(["h", "i"]);
  await h.flush();
  h.chrome.showSuggestion("does not appear");
  await h.flush();
  expect(h.captureCharFrame()).toContain("hi");
  expect(h.captureCharFrame()).not.toContain("does not appear");
  expect(h.chrome.suggestionActive()).toBe(true); // stored, just hidden

  // Clearing the composer reveals the hint again (live placeholder).
  h.chrome.input.value = "";
  await h.flush();
  expect(h.captureCharFrame()).toContain("does not appear");
  h.destroy();
});

otuiTest("AC5: submitting text in composer scrolls transcript to bottom and enables stickyScroll", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  const scroll = h.chrome.scroll;
  for (let i = 0; i < 40; i++) {
    h.chrome.transcript.add(new otui.core.TextRenderable(h.renderer, { content: `line ${i}` }));
  }
  await h.flush();
  expect(scroll.scrollHeight).toBeGreaterThan(scroll.height ?? 0);

  // Artificially scroll away from bottom and disable stickyScroll
  scroll.scrollTop = 0;
  scroll.stickyScroll = false;
  expect(scroll.scrollTop).toBe(0);
  expect(scroll.stickyScroll).toBe(false);

  h.chrome.input.value = "test message";
  await h.flush();
  h.mockInput.pressEnter();
  await h.flush();

  expect(scroll.stickyScroll).toBe(true);
  expect(scroll.scrollTop).toBeGreaterThan(0);
  h.destroy();
});


otuiTest("AC5: a bare Enter on an empty composer leaves a scrolled-up transcript where it is", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 90, height: 20 });
  const scroll = h.chrome.scroll;
  for (let i = 0; i < 40; i++) {
    h.chrome.transcript.add(new otui.core.TextRenderable(h.renderer, { content: `line ${i}` }));
  }
  await h.flush();
  scroll.scrollTop = 0;
  scroll.stickyScroll = false;

  h.mockInput.pressEnter();
  await h.flush();

  expect(scroll.scrollTop).toBe(0);
  expect(scroll.stickyScroll).toBe(false);
  h.destroy();
});

// The renderer's own background — the colour every frame is cleared with — is
// NOT set by `createCliRenderer({ backgroundColor })`: @opentui/core 0.4.5
// never reads that config key, so the renderer keeps its transparent default
// and clears both frame buffers with it (emitting no background SGR at all).
// The transcript canvas is transparent by design, so the feed inherited the
// TERMINAL's background on a fresh start and only looked right after a
// `/theme` switch ran `setBackgroundColor` — the bug this closes.
otuiTest("paintRendererBackground paints the renderer's own clear colour, and the default is transparent", async () => {
  const otui = requireOtui();
  const setup = await otui.testing.createTestRenderer({ width: 40, height: 6 });
  const clear = (): unknown => (setup.renderer as unknown as { backgroundColor: unknown }).backgroundColor;
  // The mechanism, asserted rather than assumed: the default is not opaque, so
  // nothing is emitted for it and the terminal's own background shows through.
  expect(themeColorToHex(clear())).toBeUndefined();

  paintRendererBackground(setup.renderer as never, resolveTheme("groknight"));
  expect(themeColorToHex(clear())).toBe(resolveTheme("groknight").bg);

  paintRendererBackground(setup.renderer as never, resolveTheme("grokday"));
  expect(themeColorToHex(clear())).toBe(resolveTheme("grokday").bg);
  setup.renderer.destroy();
});

test("selectThemeColors replaces OpenTUI's fixed dark select palette with the theme's own", () => {
  const theme = resolveTheme("grokday");
  expect(selectThemeColors(theme)).toEqual({
    backgroundColor: theme.panel,
    focusedBackgroundColor: theme.panel,
    selectedBackgroundColor: theme.highlight,
    textColor: theme.text,
    focusedTextColor: theme.text,
    selectedTextColor: theme.focus,
    descriptionColor: theme.muted,
    selectedDescriptionColor: theme.muted,
  });
  // The light themes are where OpenTUI's fixed defaults actually break:
  // `#FFFFFF` text on a `#f5f5f5` canvas is invisible.
  expect(theme.text).not.toBe("#FFFFFF");
  expect(theme.panel).not.toBe("#1a1a1a");
});

otuiTest("the composer's own text and placeholder come from the palette and follow a switch", async () => {
  const otui = requireOtui();
  const previous = getThemeId();
  let h: Awaited<ReturnType<typeof mountChrome>> | undefined;
  try {
    applyThemeId("groknight");
    h = await mountChrome(otui, { width: 90, height: 20 });
    const night = resolveTheme("groknight");
    // OpenTUI's textarea defaults are `#FFFFFF` text and `#666666` placeholder:
    // the first is invisible on the light themes, the second is not a palette
    // colour on any of them.
    expect(themeColorToHex(h.chrome.textarea.textColor)).toBe(night.text);
    expect(themeColorToHex(h.chrome.textarea.placeholderColor)).toBe(night.muted);
    expect(h.captureCharFrame()).toContain(PLACEHOLDER);

    applyThemeId("grokday");
    await h.flush();
    const day = resolveTheme("grokday");
    expect(themeColorToHex(h.chrome.textarea.textColor)).toBe(day.text);
    expect(themeColorToHex(h.chrome.textarea.placeholderColor)).toBe(day.muted);
    expect(day.text).not.toBe(night.text); // a real move, not a coincidence
  } finally {
    applyThemeId(previous);
    h?.destroy();
  }
});

test("the shell renderer paints the theme background at creation, not only on a switch", () => {
  const source = readFileSync(new URL("./shell-chrome.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function createShellRenderer(");
  expect(start).toBeGreaterThanOrEqual(0);
  const body = source.slice(start, source.indexOf("\nexport async function createShellChrome(", start));
  // Without this call the renderer keeps @opentui/core's transparent default
  // and clears every frame with it, so a fresh start shows the terminal's own
  // background behind the transcript until a `/theme` switch repaints it.
  expect(body).toContain("paintRendererBackground(renderer, getTheme());");
});

// AC6 (flow 418): Ctrl+C is the caller's to interpret, not an unconditional exit.
function fakeRendererOtui() {
  const handlers = new Set<(key: unknown) => void>();
  const seen: { config?: Record<string, unknown> } = {};
  const renderer = {
    isDestroyed: false,
    setBackgroundColor() {},
    _internalKeyInput: {
      onInternal: (_e: string, h: (key: unknown) => void) => void handlers.add(h),
      offInternal: (_e: string, h: (key: unknown) => void) => void handlers.delete(h),
    },
  };
  const otui = {
    createCliRenderer: async (config: Record<string, unknown>) => {
      seen.config = config;
      return renderer;
    },
  } as unknown as Parameters<typeof createShellRenderer>[0];
  const press = (key: { name: string; ctrl: boolean }) => {
    const calls = { prevented: 0, stopped: 0 };
    for (const h of [...handlers]) h({ ...key, meta: false, sequence: "", preventDefault: () => calls.prevented++, stopPropagation: () => calls.stopped++ });
    return calls;
  };
  return { otui, seen, press, handlers };
}

test("createShellRenderer without onCtrlC keeps OpenTUI's exit-on-Ctrl+C", async () => {
  const f = fakeRendererOtui();
  await createShellRenderer(f.otui);
  expect(f.seen.config?.exitOnCtrlC).toBe(true);
  (f.seen.config?.onDestroy as () => void)();
});

test("createShellRenderer with onCtrlC turns exit-on-Ctrl+C off and routes only Ctrl+C to the caller", async () => {
  const f = fakeRendererOtui();
  let presses = 0;
  await createShellRenderer(f.otui, { onCtrlC: () => void presses++ });
  expect(f.seen.config?.exitOnCtrlC).toBe(false);

  const calls = f.press({ name: "c", ctrl: true });
  expect(presses).toBe(1);
  expect(calls).toEqual({ prevented: 1, stopped: 1 });

  f.press({ name: "c", ctrl: false });
  f.press({ name: "d", ctrl: true });
  expect(presses).toBe(1);

  (f.seen.config?.onDestroy as () => void)();
  f.press({ name: "c", ctrl: true });
  expect(presses).toBe(1);
});


// ---------------------------------------------------------------------------
// flow 468 (phase C, items 9) -- one busy line above the composer, a useful
// busy footer, and ONE compact duration formatter.
//
// API pinned for the implementer (T26):
//   - `src/tui/duration-format.ts` exports `formatDuration(ms: number): string`:
//     <60s "58.3s", <1h "12:04.5", >=1h "1:02:15.4"; tenths are ROUNDED first
//     (59_950ms -> "1:00.0", never "60.0s"); non-finite or negative -> "—".
//   - `chrome.setBusyFooter(info | undefined)` where
//       info = { tokensIn?, tokensOut?, costUsd?, contextPct?, queued?, backgroundJobs?, subagents? }
//     (all optional; costUsd only when the price is known; counts hidden at 0).
//     It repaints the busy footer immediately; it is ignored when idle.
//   - busy footer-left text, parts joined by " · ", dropped whole, last first:
//       1 "Esc interrupt · Enter queue · / commands"
//       2 "↑<in> ↓<out>" plus " $<cost>" when costUsd is given (K-suffix for >= 1000)
//       3 "ctx <pct>%"
//       4 "queue <n>", "jobs <n>", "agents <n>" (each only when non-zero)
//     footer-right keeps "mode <permission>" (else the status label).
// ---------------------------------------------------------------------------

type BusyFooterInfo = {
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  contextPct?: number;
  queued?: number;
  backgroundJobs?: number;
  subagents?: number;
};

function setBusyFooter(chrome: ShellChrome, info: BusyFooterInfo | undefined): void {
  (chrome as unknown as { setBusyFooter: (i: BusyFooterInfo | undefined) => void }).setBusyFooter(info);
}

const SPINNER_GLYPHS = /[\u280b\u2819\u2839\u2838\u283c\u2834\u2826\u2827\u2807\u280f]/g;

test("flow 468 AC21: formatDuration prints <1m as 58.3s, <1h as 12:04.5, >=1h as 1:02:15.4", async () => {
  const { formatDuration } = await import("./duration-format");
  expect(formatDuration(0)).toBe("0.0s");
  expect(formatDuration(999)).toBe("1.0s");
  expect(formatDuration(5_000)).toBe("5.0s");
  expect(formatDuration(58_300)).toBe("58.3s");
  expect(formatDuration(59_949)).toBe("59.9s");
  expect(formatDuration(724_500)).toBe("12:04.5");
  expect(formatDuration(3_735_400)).toBe("1:02:15.4");
});

test("flow 468 AC21: formatDuration rolls over at the unit boundaries instead of printing 60.0s", async () => {
  const { formatDuration } = await import("./duration-format");
  expect(formatDuration(59_950)).toBe("1:00.0"); // rounds up across the minute
  expect(formatDuration(60_000)).toBe("1:00.0");
  expect(formatDuration(61_000)).toBe("1:01.0");
  expect(formatDuration(3_599_900)).toBe("59:59.9");
  expect(formatDuration(3_599_950)).toBe("1:00:00.0"); // rounds up across the hour
  expect(formatDuration(3_600_000)).toBe("1:00:00.0");
  expect(formatDuration(36_000_000)).toBe("10:00:00.0");
});

test("flow 468 AC21: formatDuration prints a dash for NaN and negative input", async () => {
  const { formatDuration } = await import("./duration-format");
  expect(formatDuration(Number.NaN)).toBe("\u2014");
  expect(formatDuration(-1)).toBe("\u2014");
});

otuiTest("flow 468 AC21: the busy timer prints 58.3s, 12:04.5 and 1:02:15.4, never 3735.4s", async () => {
  const otui = requireOtui();
  let now = 1_000_000;
  const clock = spyOn(Date, "now").mockImplementation(() => now);
  const h = await mountChrome(otui, { width: 90, height: 24 });
  try {
    h.chrome.startBusy("waiting for model");
    for (const [elapsed, shown] of [
      [58_300, "58.3s"],
      [724_500, "12:04.5"],
      [3_735_400, "1:02:15.4"],
    ] as const) {
      now = 1_000_000 + elapsed;
      h.chrome.setBusyPhase("thinking"); // repaints the busy line at the mocked clock
      await h.flush();
      const frame = h.captureCharFrame();
      expect(`${shown}: ${frame.includes(`\u00b7 ${shown}`)}`).toBe(`${shown}: true`);
      expect(frame).not.toMatch(/\d{4,}\.\ds/);
    }
  } finally {
    clock.mockRestore();
    h.destroy();
  }
});

otuiTest("flow 468 AC20: while busy the phase and timer appear once, above the composer, and not in the footer", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 120, height: 24, chrome: { permissionMode: () => "auto" } });
  try {
    h.chrome.startBusy("waiting for model");
    await h.flush();
    const frame = h.captureCharFrame();
    const lines = nonEmptyLines(frame);
    expect(frame.split("waiting for model").length - 1).toBe(1);
    expect((frame.match(SPINNER_GLYPHS) ?? []).length).toBe(1);
    const busyIdx = lines.findIndex((l) => l.includes("waiting for model"));
    expect(busyIdx).toBeGreaterThanOrEqual(0);
    expect(busyIdx).toBeLessThan(lines.length - 4); // above the composer's top border
    expect(lines[lines.length - 4]?.startsWith(" \u256d")).toBe(true);
    const footer = lines[lines.length - 1] ?? "";
    expect(footer).not.toContain("waiting for model");
    expect(footer).not.toMatch(/\d+\.\ds|\d+:\d\d\.\d/); // no timer in the footer
    expect(footer).not.toMatch(SPINNER_GLYPHS);
    expect(footer).toContain("mode auto"); // the right slot keeps the permission mode
  } finally {
    h.destroy();
  }
});

otuiTest("flow 468 AC20: the busy footer shows the key hints Esc interrupt, Enter queue and / commands", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 160, height: 24 });
  try {
    h.chrome.startBusy("waiting for model");
    await h.flush();
    const footer = nonEmptyLines(h.captureCharFrame()).at(-1) ?? "";
    expect(footer).toContain("Esc interrupt");
    expect(footer).toContain("Enter queue");
    expect(footer).toContain("/ commands");
  } finally {
    h.destroy();
  }
});

otuiTest("flow 468 AC20: the busy footer shows the turn's tokens in and out, with the cost only when the price is known", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 200, height: 24 });
  try {
    h.chrome.startBusy("waiting for model");
    setBusyFooter(h.chrome, { tokensIn: 850, tokensOut: 420, costUsd: 0.5 });
    await h.flush();
    let footer = nonEmptyLines(h.captureCharFrame()).at(-1) ?? "";
    expect(footer).toContain("\u2191850");
    expect(footer).toContain("\u2193420");
    // Two decimals, as the operator chose («Как предложено», preview "$0.50").
    expect(footer).toContain("$0.50");

    setBusyFooter(h.chrome, { tokensIn: 1_200, tokensOut: 420 }); // price unknown
    await h.flush();
    footer = nonEmptyLines(h.captureCharFrame()).at(-1) ?? "";
    expect(footer).toContain("\u21911.2K");
    expect(footer).toContain("\u2193420");
    expect(footer).not.toContain("$");
  } finally {
    h.destroy();
  }
});

otuiTest("flow 468 AC20: the busy footer shows context fill, and queue, job and subagent counts only when non-zero", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 220, height: 24 });
  try {
    h.chrome.startBusy("waiting for model");
    setBusyFooter(h.chrome, { contextPct: 42, queued: 2, backgroundJobs: 1, subagents: 3 });
    await h.flush();
    let footer = nonEmptyLines(h.captureCharFrame()).at(-1) ?? "";
    expect(footer).toContain("ctx 42%");
    expect(footer).toContain("queue 2");
    expect(footer).toContain("jobs 1");
    expect(footer).toContain("agents 3");

    setBusyFooter(h.chrome, { contextPct: 42, queued: 0, backgroundJobs: 0, subagents: 0 });
    await h.flush();
    footer = nonEmptyLines(h.captureCharFrame()).at(-1) ?? "";
    expect(footer).toContain("ctx 42%");
    // "Enter queue" is part of the key hints, so look for a count, not the word.
    expect(footer).not.toMatch(/(^|\s)queue \d/);
    expect(footer).not.toContain("jobs");
    expect(footer).not.toContain("agents");
  } finally {
    h.destroy();
  }
});

otuiTest("flow 468 AC20: an empty busy footer part shows nothing: no placeholders, no stray separators", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 160, height: 24 });
  try {
    h.chrome.startBusy("waiting for model");
    setBusyFooter(h.chrome, {});
    await h.flush();
    const footer = nonEmptyLines(h.captureCharFrame()).at(-1) ?? "";
    expect(footer).toContain("Esc interrupt");
    for (const absent of ["\u2191", "\u2193", "$", "ctx", "jobs", "agents", "undefined", "NaN", "null", "0%"]) {
      expect(`${absent}: ${footer.includes(absent)}`).toBe(`${absent}: false`);
    }
    // "Enter queue" is part of the key hints; an empty queue part would be a "queue <n>" count.
    expect(footer).not.toMatch(/(^|\s)queue \d/);
    expect(footer).not.toMatch(/\u00b7\s*\u00b7/); // no "· ·" from an empty part
  } finally {
    h.destroy();
  }
});

otuiTest("flow 468 AC20: the busy footer is fitted to its width by priority and the key hints stay", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 220, height: 24, chrome: { permissionMode: () => "auto" } });
  try {
    h.chrome.startBusy("waiting for model");
    setBusyFooter(h.chrome, {
      tokensIn: 850,
      tokensOut: 420,
      costUsd: 0.5,
      contextPct: 42,
      queued: 2,
      backgroundJobs: 1,
      subagents: 3,
    });
    // Priority order, highest first: hints, tokens, context fill, counts.
    const parts = ["Esc interrupt", "\u2191850", "ctx 42%", "queue 2"] as const;
    const present = (footer: string): boolean[] => parts.map((p) => footer.includes(p));
    let widest: boolean[] = [];
    let sawDrop = false;
    for (const width of [220, 150, 120, 100, 90, 80, 70, 60]) {
      h.resize(width, 24);
      await h.flush();
      const footer = nonEmptyLines(h.captureCharFrame()).at(-1) ?? "";
      const p = present(footer);
      if (width === 220) widest = p;
      // Never wider than the terminal.
      expect(`${width}: ${footer.length <= width}`).toBe(`${width}: true`);
      // The key hints stay at every width.
      expect(`${width}: ${p[0]}`).toBe(`${width}: true`);
      // Lower priority parts drop first: once a part is missing, so is every later one.
      for (let i = 1; i < p.length; i++) {
        if (!p[i]) {
          expect(`${width}: ${p.slice(i).some(Boolean)}`).toBe(`${width}: false`);
          sawDrop = true;
          break;
        }
      }
      // The permission mode in the right slot survives the fitting.
      expect(`${width}: ${footer.includes("mode auto")}`).toBe(`${width}: true`);
    }
    expect(widest).toEqual([true, true, true, true]); // everything fits on a wide terminal
    expect(sawDrop).toBe(true); // and something really is dropped on a narrow one
  } finally {
    h.destroy();
  }
});

otuiTest("flow 468 AC20: stopBusy restores the idle footer (hint and status) and the busy parts do not leak into it", async () => {
  const otui = requireOtui();
  const h = await mountChrome(otui, { width: 160, height: 24 });
  try {
    h.chrome.startBusy("waiting for model");
    setBusyFooter(h.chrome, { tokensIn: 850, tokensOut: 420, contextPct: 42, queued: 2 });
    await h.flush();
    h.chrome.stopBusy();
    await h.flush();
    const footer = nonEmptyLines(h.captureCharFrame()).at(-1) ?? "";
    expect(footer).toContain(FOOTER_HINT);
    expect(footer).toContain(STATUS);
    for (const gone of ["Esc interrupt", "Enter queue", "\u2191850", "ctx 42%", "queue 2"]) {
      expect(`${gone}: ${footer.includes(gone)}`).toBe(`${gone}: false`);
    }
    // Idle ignores a late setBusyFooter.
    setBusyFooter(h.chrome, { tokensIn: 1, tokensOut: 2 });
    await h.flush();
    const after = nonEmptyLines(h.captureCharFrame()).at(-1) ?? "";
    expect(after).toContain(FOOTER_HINT);
    expect(after).not.toContain("\u21911");
  } finally {
    h.destroy();
  }
});

// The mode-agnostic OpenTUI shell chrome (flow 112, plan S1).
//
// Everything `launchTuiAgentShell` builds that does not know what a tool is:
// the rootRow / main / sidebar / header / transcript / dock / `/`-menu /
// composer / footer layout, the toast, the busy spinner, the overlay guard and
// the `/`-menu key router. The agent shell (S2) and the chat driver (S3) both
// mount THIS and add only their own concerns on top, so the two surfaces cannot
// drift apart by construction.
//
// Why an object and not a base class: D-A1 — the closure's coupling is data, not
// behaviour, so explicit fields are testable without an inheritance hierarchy
// over renderables.
//
// **Construction order is the point of this module.** The pre-extraction closure
// forward-declared four mutable bindings and rewired them 100-400 lines later,
// so anything firing in between was silently dropped:
//
//   - `showToast` was a no-op until the sidebar toast existed, yet the
//     copy-on-select handler could already fire → here the toast slot is built
//     BEFORE the selection handler subscribes, so `showToast` is real from its
//     first call.
//   - `clearBusyTimer` was assigned only once the spinner existed → here it is
//     part of {@link ShellChrome.destroy}, defined after the spinner, and the
//     renderer teardown calls `destroy()` instead of an optional binding.
//   - `setBusyPhase` was a no-op until the footer existed, so an early
//     `onReasoning` painted nothing → here the footer is built before the chrome
//     object is returned, and the IO hooks that call it are wired by the CALLER,
//     necessarily after this factory has returned.
//   - `createBlockNavController` closed over `menu` / `menuNav` /
//     `overlayActive` / `input` / `textarea`, all declared later → those are now
//     chrome fields (`menu`, `menuActive()`, `overlayActive()`, `input`,
//     `textarea`), so the controller is built after them and closes over nothing
//     that does not yet exist.
//
// Two cycles are real and are explicit registration points rather than rebound
// `let`s — see {@link ShellChrome.addOverlaySource} and
// {@link ShellChrome.setFooterOverride}.
//
// `@opentui/core` is an OPTIONAL dependency (ADR-0005): it is referenced here
// ONLY structurally, through `typeof import(...)`, and the renderer plus the
// module object arrive as parameters. There is no top-level import of it (the
// static guard in `src/capability/no-optional-imports` is a regex over file
// text, so the forbidden form must not appear in a comment either).
import type { SlashCommandOption } from "../commands/agent-commands";
import { formatVersionUpdateAdvisory, type VersionCheckResult } from "../lib/version-check";
import { deriveTranscriptPalette, getTheme, onThemeChange, type Theme } from "./theme";
import { boldChunk, dimChunk, roleChunk } from "./theme-text";
import type { UsageSegment } from "./usage-format";
import { destroyModalHost } from "./modal-host";
import { currentDebugRun, debugEvent } from "./debug-log";
import { attachRendererGuards } from "./renderer-debug";
import { isCtrlC } from "./ctrl-c-policy";
import { SIDEBAR_WIDTH } from "./sidebar-metrics";
import { SHELL_FRAME_GUTTER_X, SHELL_FRAME_GUTTER_Y, shellFrameFits, shellInnerColumns } from "./shell-frame";
import { SIDEBAR_MODES, sidebarModeIcon, type SidebarGeometry, type SidebarMode } from "./sidebar-geometry";
import { BUSY_FOOTER_MIN_HINT, formatBusyFooter, type BusyFooterInfo } from "./busy-footer";
import { formatDuration } from "./duration-format";
import { TRANSCRIPT_HISTORY_LIMIT, transcriptNodeProtected, forgetTranscriptNode } from "./transcript-history";

/** The `@opentui/core` module shape, referenced structurally (type-only). */
type OpenTui = typeof import("@opentui/core");
type Renderer = Awaited<ReturnType<OpenTui["createCliRenderer"]>>;
type Box = InstanceType<OpenTui["BoxRenderable"]>;
type ScrollBox = InstanceType<OpenTui["ScrollBoxRenderable"]>;
type Select = InstanceType<OpenTui["SelectRenderable"]>;
type Textarea = InstanceType<OpenTui["TextareaRenderable"]>;
type Text = InstanceType<OpenTui["TextRenderable"]>;
/** Plain text or an OpenTUI styled template. */
type StyledContent = string | ReturnType<OpenTui["t"]>;

/** OpenTUI keypress event fields the `/`-menu router reads. */
type KeypressEvent = {
  name: string;
  ctrl: boolean;
  meta: boolean;
  sequence: string;
  readonly defaultPrevented: boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
};

/**
 * Subscribe to OpenTUI's internal keypress stream; returns an unsubscribe fn.
 * Declared locally (as `composer-choice.ts` already does) rather than imported
 * from `tui-shell.ts`: that module will import THIS one after S2, and the repo
 * has already been bitten by `@opentui/core` module cycles.
 */
function onKeypress(r: Renderer, handler: (key: KeypressEvent) => void): () => void {
  r._internalKeyInput.onInternal("keypress", handler);
  return () => r._internalKeyInput.offInternal("keypress", handler);
}

/**
 * Composer grows 1…max rows with wrap; beyond max the textarea scrolls.
 * Exported because {@link composerHeightForLines} is: the clamp that ships is
 * the one the tests must pin (a second copy in `tui-shell.ts` used to be the
 * tested one while THIS one — the only live caller — went unguarded).
 */
export const COMPOSER_MIN_ROWS = 1;
/** Fallback cap when the viewport height is unknown (tests / no renderer). */
export const COMPOSER_MAX_ROWS = 6;
/** Rounded border adds one row above and below the textarea. */
const COMPOSER_BORDER_ROWS = 2;
/** Rows the `/` dropdown occupies when open (a described option costs two). */
const MENU_HEIGHT = 10;
/**
 * Re-exported for the chrome's own callers (the shell, the splash, the tests).
 * The value, and the reason the column is fixed, live in `sidebar-metrics.ts` —
 * which `modal-host.ts` can import without a cycle, so the two files share one
 * number instead of two.
 */
export { SIDEBAR_WIDTH };
const SIDEBAR_BORDER_LEFT = 1;
const SIDEBAR_PADDING_LEFT = 2;
const SIDEBAR_PADDING_RIGHT = 1;
/** Rail: border (1) + padding (1) + three text cells = `SIDEBAR_RAIL_WIDTH`. */
const SIDEBAR_RAIL_PADDING_LEFT = 1;
const WORKSPACE_GUTTER_X = 1;
const TRANSCRIPT_PADDING_X = 1;
/**
 * Columns a sidebar panel's TEXT actually gets: the fixed width less the left
 * border and the horizontal padding (34 - 1 - 2 - 1 = 30). Derived from the very
 * constants the sidebar box below is built from, so a caller that fits a label to
 * this budget cannot drift from the layout — and exported because a caller has
 * fit in 26 columns and must be told how much room it has, not guess.
 * fit in 26 columns and must be told how much room it has, not guess.
 */
export const SIDEBAR_TEXT_WIDTH =
  SIDEBAR_WIDTH - SIDEBAR_BORDER_LEFT - SIDEBAR_PADDING_LEFT - SIDEBAR_PADDING_RIGHT;

/** Keep the fixed install command complete while fitting it on two sidebar rows. */
export function formatSidebarVersionUpdateAdvisory(
  result: VersionCheckResult,
): string | undefined {
  const advisory = formatVersionUpdateAdvisory(result);
  if (advisory === undefined || result.status !== "update-available") return undefined;
  const split = Math.ceil(result.installCommand.length / 2);
  return advisory.replace(
    result.installCommand,
    `${result.installCommand.slice(0, split)}\n${result.installCommand.slice(split)}`,
  );
}
const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;
const SPINNER_MS = 120;
const TOAST_MS = 5000;

/**
 * Pure: clamp visual line count into the composer height band. Exported so the
 * clamp {@link ShellChrome.syncComposerHeight} actually calls is the one under
 * test. `maxRows` defaults to {@link COMPOSER_MAX_ROWS}; the live chrome passes
 * one third of the viewport.
 */
export function composerHeightForLines(visualLines: number, maxRows: number = COMPOSER_MAX_ROWS): number {
  const cap =
    Number.isFinite(maxRows) && maxRows >= COMPOSER_MIN_ROWS ? Math.floor(maxRows) : COMPOSER_MAX_ROWS;
  const n = Number.isFinite(visualLines) ? Math.floor(visualLines) : COMPOSER_MIN_ROWS;
  return Math.min(cap, Math.max(COMPOSER_MIN_ROWS, n < 1 ? COMPOSER_MIN_ROWS : n));
}

/** Live composer cap: at least one row, at most one third of the terminal. */
export function composerMaxRowsForViewport(viewportRows: number): number {
  if (!Number.isFinite(viewportRows) || viewportRows < 1) {
    return COMPOSER_MAX_ROWS;
  }
  return Math.max(COMPOSER_MIN_ROWS, Math.floor(viewportRows / 3));
}

/**
 * Normalize a renderable's color prop to a lowercase `#rrggbb` hex so a theme
 * slot lookup can compare it. OpenTUI stores colors as parsed RGBA objects
 * (its setters parse the hex strings the shell writes), so a read of
 * `borderColor` / `backgroundColor` / `fg` is an object with `toInts()`, not
 * the original string. Non-opaque colors (`transparent`, the default) are
 * deliberately skipped — they are not theme slot hexes.
 */
export function themeColorToHex(value: unknown): string | undefined {
  if (typeof value === "string") {
    return /^#[0-9a-fA-F]{6}$/.test(value) ? value.toLowerCase() : undefined;
  }
  if (
    value !== null &&
    typeof value === "object" &&
    typeof (value as { toInts?: unknown }).toInts === "function"
  ) {
    const [r, g, b, a] = (value as { toInts(): [number, number, number, number] }).toInts();
    if (a !== 255) {
      return undefined;
    }
    return `#${[r, g, b].map((x) => x.toString(16).padStart(2, "0")).join("")}`;
  }
  return undefined;
}

/**
 * Old→new hex map over every color slot of a theme switch. `name` is a
 * label, not a color. The map feeds {@link recolorThemeTree} so a `/theme`
 * switch repaints every renderable the shell painted with the OLD palette —
 * not just the chrome's own surfaces listed in `applyTheme` below.
 *
 * Why value matching is safe: the shell writes theme and derived transcript
 * colours into renderable props and styled chunks. Values matching the old
 * palette are therefore theme-painted elements and can move to the equivalent
 * role in the new palette.
 */
function themeColorRemap(from: Theme, to: Theme): Map<string, string> {
  const remap = new Map<string, string>();
  for (const slot of Object.keys(from) as ReadonlyArray<keyof Theme>) {
    if (slot === "name") {
      continue;
    }
    const oldColor = from[slot];
    const newColor = to[slot];
    if (typeof oldColor === "string" && typeof newColor === "string" && oldColor !== newColor) {
      remap.set(oldColor, newColor);
    }
  }
  const fromTranscript = deriveTranscriptPalette(from);
  const toTranscript = deriveTranscriptPalette(to);
  for (const slot of Object.keys(fromTranscript) as ReadonlyArray<keyof typeof fromTranscript>) {
    const oldColor = fromTranscript[slot];
    const newColor = toTranscript[slot];
    if (oldColor !== newColor) {
      remap.set(oldColor, newColor);
    }
  }
  return remap;
}

type ThemePainted = {
  borderColor?: unknown;
  backgroundColor?: unknown;
  fg?: unknown;
  content?: unknown;
  getChildren?: () => readonly unknown[];
};

type ChunkColorFactory = (hex: string) => unknown;

function recolorContent(value: unknown, remap: Map<string, string>, color: ChunkColorFactory): boolean {
  if (Array.isArray(value)) {
    let changed = false;
    for (const item of value) {
      changed = recolorContent(item, remap, color) || changed;
    }
    return changed;
  }
  if (value === null || typeof value !== "object") {
    return false;
  }
  const target = value as { chunks?: unknown; text?: unknown; fg?: unknown; bg?: unknown };
  let changed = false;
  if (typeof target.text === "string") {
    for (const prop of ["fg", "bg"] as const) {
      const hex = themeColorToHex(target[prop]);
      const next = hex === undefined ? undefined : remap.get(hex);
      if (next !== undefined) {
        target[prop] = color(next);
        changed = true;
      }
    }
  }
  if (target.chunks !== undefined) {
    changed = recolorContent(target.chunks, remap, color) || changed;
  }
  return changed;
}

/**
 * Recolor one renderable and its descendants from the old to the new theme.
 * Props go through OpenTUI setters; styled chunks are replaced with parsed RGBA
 * values in production and their owning content is reassigned to rebuild the
 * backing text buffer. A second pass finds no old values, so overlapping walks
 * are harmless.
 *
 * Covers what `applyTheme`'s explicit list cannot know: transcript frames
 * (user echoes, code segments, block bodies, side-worker boxes), tone-colored
 * block headers (`theme.error` / `theme.tool`), dock/queue-dock buttons and
 * sidebar panels painted with `getTheme()` at creation time.
 */
export function recolorThemeTree(
  node: unknown,
  fromTheme: Theme,
  toTheme: Theme,
  color: ChunkColorFactory = (hex) => hex,
): void {
  if (node === null || node === undefined) {
    return;
  }
  const remap = themeColorRemap(fromTheme, toTheme);
  const target = node as ThemePainted;
  for (const prop of ["borderColor", "backgroundColor", "fg"] as const) {
    const hex = themeColorToHex(target[prop]);
    if (hex !== undefined) {
      const next = remap.get(hex);
      if (next !== undefined) {
        target[prop] = next;
      }
    }
  }
  const content = target.content;
  if (content !== undefined && recolorContent(content, remap, color)) {
    // Reassign through OpenTUI's setter so its backing text buffer is rebuilt.
    target.content = content;
  }
  if (typeof target.getChildren === "function") {
    for (const child of target.getChildren()) {
      recolorThemeTree(child, fromTheme, toTheme, color);
    }
  }
}

/**
 * Soft-wrap estimate for a single paragraph at `width` columns (char wrap).
 * Used when OpenTUI's `virtualLineCount` has not yet seen a finite width.
 */
export function wrappedLineCount(text: string, width: number): number {
  const inner = Number.isFinite(width) ? Math.floor(width) : 0;
  const paragraphs = text.length === 0 ? [""] : text.split("\n");
  if (inner < 1) {
    return Math.max(COMPOSER_MIN_ROWS, paragraphs.length);
  }
  let total = 0;
  for (const paragraph of paragraphs) {
    total += Math.max(1, Math.ceil(Math.max(paragraph.length, 1) / inner));
  }
  return total;
}

/**
 * The menu runs its first row on Enter, so a command typed in full comes first: `/mode` must not run `/model`, which
 * only starts with it. The other matches keep their order. Pure.
 */
function exactMatchFirst(matches: readonly SlashCommandOption[], query: string): SlashCommandOption[] {
  const typed = query.toLowerCase();
  const isTyped = (option: SlashCommandOption): boolean => option.name.toLowerCase() === typed;
  return [...matches.filter(isTyped), ...matches.filter((option) => !isTyped(option))];
}

/**
 * Prefix-filter `commands` by a composer query. `[]` when the query is not a
 * slash query; `/` alone returns all of them. Mirrors `filterCommands`
 * (`commands/agent-commands.ts`) but over the chrome's OWN list, because the
 * chrome may be mounted with a mode's subset. The real shells override it via
 * {@link ShellChromeOptions.filterCommands} with the mode-aware registry (S4);
 * this fallback keeps the chrome mountable on its own in tests. Not trimmed —
 * see `filterCommands`'s own note on why a trailing space must never match.
 * Pure.
 */
function prefixFilter(commands: readonly SlashCommandOption[], query: string): SlashCommandOption[] {
  const q = query.toLowerCase();
  if (!q.startsWith("/")) {
    return [];
  }
  const needle = q.slice(1);
  return commands.filter((c) => c.name.slice(1).toLowerCase().startsWith(needle));
}

/** The composer handle: `.value` / `.focus()` over the underlying Textarea. */
export interface ComposerInput {
  value: string;
  focus(): void;
}

/** Everything the chrome needs that differs between the agent and chat modes. */
export interface ShellChromeOptions {
  /** Header identity line, e.g. `keryx · agent · anthropic/sonnet`. */
  title: string;
  /** Footer right-hand label, e.g. `provider/model`. */
  status: string;
  /** Footer left-hand hint shown whenever the shell is idle. */
  footerHint: string;
  /** Composer placeholder. */
  placeholder: string;
  /** Slash commands offered by the `/` dropdown, in menu order. */
  commands: readonly SlashCommandOption[];
  /** Header right-hand slot (token counter). Empty by default. */
  headerMeta?: string | undefined;
  /** Toast auto-clear window in ms (default 5000). */
  toastMs?: number | undefined;
  /** Menu filter override; defaults to a prefix match over `commands`. */
  filterCommands?: ((query: string) => readonly SlashCommandOption[]) | undefined;
  /** One shell-scoped, already-started advisory check. Never awaited by chrome. */
  versionCheck?: Promise<VersionCheckResult> | undefined;
  /** Current permission mode (ask/trust/auto), shown in the footer's right slot while busy. */
  permissionMode?: (() => string | undefined) | undefined;
  /**
   * Flow 468 phase C: the sidebar's geometry store. With it the chrome pins a
   * header (`sb-header`: the `sb-title` row and three mode buttons) above the
   * scroll area, sizes the sidebar from the store, re-clamps it when the terminal
   * resizes, and binds Ctrl+L to cycle the modes. Without it the sidebar is the
   * fixed 34-column column it always was.
   */
  sidebar?: { geometry: SidebarGeometry; version?: string | undefined; asciiIcons?: boolean | undefined } | undefined;
}

/**
 * The mounted chrome: renderables the caller renders into, plus the behaviour
 * that used to be trapped in the closure. Every field is live from the moment
 * this object exists — there are no placeholders to rebind (AC2).
 */
export interface ShellChrome {
  /** The renderer this chrome was mounted on. */
  readonly renderer: Renderer;
  /** Root row: `main` + `sidebar`. */
  readonly root: Box;
  /** Left column: header, transcript, queue dock, dock, menu, composer, footer. */
  readonly main: Box;
  /** Right status column: `sidebarTop`, a spacer, then the pinned toast. */
  readonly sidebar: Box;
  /**
   * Where caller-owned sidebar panels (model, context, tools, workers) go. A
   * dedicated slot because the toast is pinned to the BOTTOM by a `flexGrow`
   * spacer: anything added to `sidebar` itself would land under that spacer,
   * beside the toast, instead of at the top.
   */
  readonly sidebarTop: Box;
  /**
   * The scrollbox `sidebarTop` is `.content` of (mirrors `scroll`/`transcript`
   * below). Exposed so callers/tests can read `scrollHeight`/`scrollTop` to
   * confirm sidebar overflow is actually scrollable, not merely clipped.
   */
  readonly sidebarScroll: ScrollBox;
  readonly header: Box;
  /** Compact context strip shown when the active operator prompt scrolls above the viewport. */
  readonly promptPin: Box;
  readonly scroll: ScrollBox;
  /** The scrollbox content the IO renders into. */
  readonly transcript: Box;
  /** Choice dock above the composer (`showComposerChoice` mounts into it). */
  readonly dock: Box;
  /**
   * Persistent queue dock above `dock`, listing queued main-turn messages
   * (`paintMainQueue` in `tui-shell.ts` mounts into it). Unlike `dock` it is
   * multi-item and stays mounted for as long as the queue is non-empty
   * (`.visible` toggles with `turnLoop.queue.length > 0`).
   */
  readonly queueDock: Box;
  readonly menu: Select;
  readonly composer: Box;
  readonly textarea: Textarea;
  readonly footer: Box;
  readonly input: ComposerInput;
  /**
   * Track a main-turn prompt so it can become the scroll context pin. `marker` replaces the
   * user's own `❯` when the line is not theirs (an hc agent message, flow 481).
   */
  registerUserPrompt(box: Box, line: string, marker?: string): void;
  /** The prompt currently pinned above the transcript, if any. */
  pinnedUserPrompt(): string | undefined;

  focusComposer(): void;
  blurComposer(): void;
  /** Recompute the composer height from its current wrapped line count. */
  syncComposerHeight(): void;

  /** True while the `/` dropdown is open AND owns the keyboard. */
  menuActive(): boolean;
  /**
   * Hide the dropdown and release its keyboard claim WITHOUT clearing the
   * composer or grabbing focus — for callers about to raise an overlay (an
   * approval dock, `ask_user`, the resume picker) over a still-typed `/…`
   * query. Writing `chrome.menu.visible = false` instead leaves the private
   * `menuNav` true, and the next keystroke then reopens a VISIBLE BUT UNFOCUSED
   * menu. Idempotent.
   */
  hideMenu(): void;

  /**
   * True while any overlay owns the keyboard: the dock, a `withOverlay` run, or
   * a registered source.
   */
  overlayActive(): boolean;
  /**
   * Register an extra overlay predicate; returns an unsubscribe fn. This is one
   * of the two REAL cycles: overlays the caller owns (a pending approval, a
   * full-screen picker) must suppress the chrome's own key router, but the
   * chrome cannot know about them. A registration function keeps the dependency
   * one-way instead of reintroducing a mutable binding rewired later.
   */
  addOverlaySource(isActive: () => boolean, opts?: { kind?: "modal" }): () => void;
  /**
   * True while something OTHER than the modal host owns the keyboard: the
   * composer dock (a choice or a permission prompt), a `withOverlay` run (a
   * full-screen picker), or any registered source that is not a modal (queue
   * navigation, for one). A modal's own key handler uses this to stand down
   * while such a prompt is up (flow 300 review N5) — `overlayActive()` would
   * always be true there, because the modal itself is an overlay source.
   */
  keyboardOwnedElsewhere(): boolean;
  /** Mark an overlay active for the duration of an async run. */
  withOverlay<T>(run: () => Promise<T>): Promise<T>;
  /** Bind Esc after the shell's own keyboard modes. The handler reports whether a turn was interrupted. */
  onEscapeInterrupt(interrupt: () => boolean): void;

  /** Transient `✓ msg` in the sidebar; replaces any pending toast. */
  showToast(message: string): void;
  /** Recolor chrome surfaces from the active theme. */
  applyTheme(theme?: Theme): void;

  /** Start the footer spinner + the in-transcript live status line. */
  startBusy(phase?: string): void;
  /** Stop the spinner, drop the live status line, restore the idle hint. */
  stopBusy(): void;
  /** Update the spinner phase; a no-op paint while idle. */
  setBusyPhase(phase: string): void;
  /**
   * Feed the busy footer (tokens, cost, context fill, queue / job / subagent
   * counts). Repaints at once; ignored while idle and cleared by `stopBusy`.
   * Pass `undefined` to drop the figures and keep only the key hints.
   */
  setBusyFooter(info: BusyFooterInfo | undefined): void;
  /** Flow 483: live usage text (turn + session) shown in the footer; undefined hides it. */
  setUsageSource(source: (() => readonly UsageSegment[] | undefined) | undefined): void;
  isBusy(): boolean;
  /** Repaint the footer status (after something changed the override). */
  repaintStatus(): void;
  /**
   * Override the footer's left hint while the callback returns content. The
   * second REAL cycle: block-nav mode owns the footer even mid-turn, and the
   * 120ms spinner interval would otherwise repaint over it — but block nav is
   * agent-specific and is built after the chrome. A setter keeps the arrow
   * pointing one way. Pass `undefined` to drop the override.
   */
  setFooterOverride(paint: (() => StyledContent | undefined) | undefined): void;

  setTitle(text: string): void;
  setStatus(text: string): void;
  setHeaderMeta(text: string): void;

  /** Subscribe to the submitted line and the original text for draft restoration. */
  onSubmit(handler: (line: string, draft: string) => void): () => void;

  /**
   * Show a model-suggested "next step" in the composer placeholder while the
   * composer is empty. Tab/Right inserts it into the composer (without
   * submitting); any printable input dismisses it. A bare Enter on an empty
   * composer does NOT submit it — it behaves exactly like Enter on an empty
   * composer with no suggestion (a no-op upstream). No-op while the composer
   * has text.
   */
  showSuggestion(text: string): void;
  /** Drop the stored suggestion and restore the default placeholder (a new turn started). */
  clearSuggestion(): void;
  /** True while a suggestion is set (test seam / footer hint). */
  suggestionActive(): boolean;
  /**
   * Subscribe to composer content changes (typing/paste), regardless of
   * whether a suggestion is currently shown — the seam a caller uses to
   * invalidate a next-step suggestion REQUEST still in flight, before any
   * suggestion text exists to dismiss. Returns an unsubscribe function.
   */
  onComposerActivity(handler: () => void): () => void;

  /** Clear timers and drop the chrome's own listeners. */
  destroy(): void;
}

/**
 * Paint the renderer's own background — the colour each frame is cleared with.
 *
 * `createCliRenderer({ backgroundColor })` does NOT apply it in @opentui/core
 * 0.4.5: the constructor never reads that config key, so the renderer keeps its
 * transparent default and every frame is cleared with it — which is why the
 * transcript feed carried the terminal's own background until `applyTheme` ran
 * (i.e. only AFTER a `/theme` switch).
 */
export function paintRendererBackground(renderer: Renderer, theme: Theme): void {
  try {
    renderer.setBackgroundColor(theme.bg);
  } catch {
    // renderer may not expose the setter in tests
  }
}

/**
 * Colour props every `SelectRenderable` this TUI mounts must carry.
 *
 * OpenTUI's own defaults are a fixed dark palette (`#FFFFFF` text, `#1a1a1a`
 * focus, `#334455` selection, `#FFFF00` selected text), so a select built
 * without them shows a bright blue-grey selection on every theme — light ones
 * included. Mirrors the `/`-dropdown's own colours in `createShellChrome`.
 */
export function selectThemeColors(theme: Theme): {
  backgroundColor: string;
  focusedBackgroundColor: string;
  selectedBackgroundColor: string;
  textColor: string;
  focusedTextColor: string;
  selectedTextColor: string;
  descriptionColor: string;
  selectedDescriptionColor: string;
} {
  return {
    backgroundColor: theme.panel,
    focusedBackgroundColor: theme.panel,
    selectedBackgroundColor: theme.highlight,
    textColor: theme.text,
    focusedTextColor: theme.text,
    selectedTextColor: theme.focus,
    descriptionColor: theme.muted,
    selectedDescriptionColor: theme.muted,
  };
}

/**
 * Create the renderer the shell chrome expects: full-screen (own the alternate
 * screen buffer so prior scrollback is cleared on launch and restored on exit)
 * with mouse tracking on, because the alternate screen would otherwise disable
 * the terminal's native selection — copy-on-select is re-implemented over OSC52
 * inside {@link createShellChrome}. Split out of the shell so both modes boot
 * the renderer identically; the caller's `onDestroy` should call the chrome's
 * `destroy()`.
 */
export async function createShellRenderer(
  otui: OpenTui,
  opts: {
    onDestroy?: (() => void) | undefined;
    /** Takes over Ctrl+C from OpenTUI's exit-on-Ctrl+C: the caller decides between cancel and quit. */
    onCtrlC?: (() => void) | undefined;
  } = {},
): Promise<Renderer> {
  // Input recovery (SIGUSR2) in every session, plus the `--debug` log when on.
  // Assigned after creation; `onDestroy` can only fire after that.
  const guards: { detach?: () => void; offCtrlC?: () => void } = {};
  const onCtrlC = opts.onCtrlC;
  const renderer = await otui.createCliRenderer({
    exitOnCtrlC: onCtrlC === undefined,
    screenMode: "alternate-screen",
    clearOnShutdown: true,
    useMouse: true,
    backgroundColor: getTheme().bg,
    onDestroy: () => {
      guards.detach?.();
      guards.offCtrlC?.();
      opts.onDestroy?.();
    },
  });
  guards.detach = attachRendererGuards(renderer);
  if (onCtrlC !== undefined) {
    guards.offCtrlC = onKeypress(renderer, (key) => {
      if (!isCtrlC(key)) return;
      key.preventDefault();
      key.stopPropagation();
      onCtrlC();
    });
  }
  // The config field above is declarative only — see `paintRendererBackground`.
  // THIS call is what puts the first frame, the boot animation and the startup
  // picker on the theme's background instead of the terminal's.
  paintRendererBackground(renderer, getTheme());
  return renderer;
}

/** How many ancestors above the pressed text are searched for a click handler. */
const CLICK_TARGET_DEPTH = 3;

type MouseListenerHost = { _mouseListeners?: Record<string, unknown>; parent?: unknown };

/**
 * True when `node` (or one of its nearest ancestors, stopping at a node in
 * `stopAt`) answers a click: it has a mouse down or up listener. `stopAt` holds
 * the chrome's own regions, whose catch-all handlers (focus the composer on a
 * transcript click) must not make every line in them a button.
 */
export function isClickTarget(node: unknown, stopAt: ReadonlySet<unknown>): boolean {
  let current: unknown = node;
  for (let depth = 0; depth <= CLICK_TARGET_DEPTH && current !== undefined && current !== null; depth += 1) {
    if (stopAt.has(current)) return false;
    const listeners = (current as MouseListenerHost)._mouseListeners;
    if (listeners !== undefined && (listeners["down"] !== undefined || listeners["up"] !== undefined)) return true;
    current = (current as MouseListenerHost).parent;
  }
  return false;
}

/**
 * Keep the renderer from starting a text selection on a press over a click
 * target ({@link isClickTarget}); the click itself is still dispatched. Returns
 * the undo. A renderer without `startSelection` (tests, a newer OpenTUI) is left
 * untouched.
 */
export function guardSelectionStart(renderer: unknown, stopAt: () => ReadonlySet<unknown>): () => void {
  const host = renderer as { startSelection?: (target: unknown, x: number, y: number) => void };
  const original = host.startSelection;
  if (typeof original !== "function") return () => {};
  host.startSelection = function guardedStartSelection(this: unknown, target: unknown, x: number, y: number): void {
    if (isClickTarget(target, stopAt())) return;
    original.call(this, target, x, y);
  };
  return () => {
    host.startSelection = original;
  };
}

/**
 * Mount the chrome on `renderer` and return the live handle.
 *
 * The body reads top to bottom in the order the layout stacks, and that order is
 * load-bearing: each section only ever references what is already above it.
 */
export async function createShellChrome(
  otui: OpenTui,
  renderer: Renderer,
  opts: ShellChromeOptions,
): Promise<ShellChrome> {
  const r = renderer;
  const toastMs = opts.toastMs ?? TOAST_MS;
  const matching = opts.filterCommands ?? ((query: string) => prefixFilter(opts.commands, query));
  const filter = (query: string): SlashCommandOption[] => exactMatchFirst(matching(query), query);
  /** Unique suffix for generated renderable ids. */
  let uid = 0;
  let alive = true;
  /** The palette every currently-painted renderable was colored with. */
  let appliedTheme: Theme = getTheme();

  // --- layout skeleton ----------------------------------------------------
  // Keryx workspace: a calm transcript canvas with a persistent telemetry rail.
  // A thin rounded frame with a one-column gutter outside it (`shell-frame.ts`):
  // without it the transcript and the sidebar run into the terminal's edges and
  // read as clipped, most of all inside a multiplexer pane.
  // On a small terminal (`shellFrameFits`) the frame is dropped so the shell keeps
  // every cell; `fitFrame` re-decides on each resize.
  const frame = new otui.BoxRenderable(r, {
    id: "shell-frame",
    flexGrow: 1,
    flexDirection: "row",
    borderStyle: "rounded",
    borderColor: getTheme().border,
  });
  r.root.add(frame);
  const innerColumns = (): number => shellInnerColumns(r.width, r.height);
  const fitFrame = (): void => {
    const on = typeof r.width === "number" && typeof r.height === "number" && shellFrameFits(r.width, r.height);
    frame.border = on;
    frame.marginLeft = on ? SHELL_FRAME_GUTTER_X : 0;
    frame.marginRight = on ? SHELL_FRAME_GUTTER_X : 0;
    frame.marginTop = on ? SHELL_FRAME_GUTTER_Y : 0;
    frame.marginBottom = on ? SHELL_FRAME_GUTTER_Y : 0;
  };
  fitFrame();
  r.on(otui.CliRenderEvents.RESIZE, fitFrame);
  const rootRow = new otui.BoxRenderable(r, { id: "root-row", flexGrow: 1, flexDirection: "row" });
  frame.add(rootRow);
  const main = new otui.BoxRenderable(r, {
    id: "main",
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    flexDirection: "column",
    paddingLeft: WORKSPACE_GUTTER_X,
    paddingRight: WORKSPACE_GUTTER_X,
  });
  rootRow.add(main);
  const geometry = opts.sidebar?.geometry;
  // The renderer's width is the truth: a store built before the terminal reported its size catches up here.
  if (geometry !== undefined && typeof r.width === "number" && r.width > 0) geometry.resize(innerColumns());
  const sidebarWidth = (): number => geometry?.state().width ?? SIDEBAR_WIDTH;
  const sidebar = new otui.BoxRenderable(r, {
    id: "sidebar",
    width: sidebarWidth(),
    flexShrink: 0,
    flexDirection: "column",
    border: ["left"],
    borderColor: getTheme().border,
    backgroundColor: getTheme().panel,
    paddingLeft: geometry?.state().mode === "rail" ? SIDEBAR_RAIL_PADDING_LEFT : SIDEBAR_PADDING_LEFT,
    paddingRight: geometry?.state().mode === "rail" ? 0 : SIDEBAR_PADDING_RIGHT,
    paddingTop: 1,
  });
  rootRow.add(sidebar);

  // --- pinned sidebar header (flow 468 AC14) ---------------------------------
  // Above the scroll area, so it stays on screen while the panels scroll. It keeps
  // the id `sb-title` the title row had inside the scroll area (flow 266). Built
  // only when a geometry store was passed; the buttons are Text renderables whose
  // glyphs are single cells (`sidebarModeIcon`), clickable like every other
  // sidebar row.
  const sbVersion = opts.sidebar?.version ?? "";
  const asciiIcons = opts.sidebar?.asciiIcons === true;
  const sbHeader =
    geometry === undefined
      ? undefined
      : new otui.BoxRenderable(r, {
          id: "sb-header",
          flexShrink: 0,
          flexDirection: "row",
          justifyContent: "space-between",
        });
  const sbTitle =
    sbHeader === undefined
      ? undefined
      : new otui.TextRenderable(r, { id: "sb-title", content: "", flexShrink: 1, minWidth: 0 });
  const sbModes =
    sbHeader === undefined
      ? undefined
      : new otui.BoxRenderable(r, { id: "sb-modes", flexShrink: 0, flexDirection: "row", gap: 1 });
  const modeButtons = new Map<SidebarMode, Text>();
  if (sbHeader !== undefined && sbTitle !== undefined && sbModes !== undefined && geometry !== undefined) {
    for (const mode of SIDEBAR_MODES) {
      const button = new otui.TextRenderable(r, {
        id: `sb-mode-${mode}`,
        content: "",
        flexShrink: 0,
        width: 3,
        onMouseDown: () => {
          geometry.setMode(mode);
        },
      });
      modeButtons.set(mode, button);
      sbModes.add(button);
    }
    sbHeader.add(sbTitle);
    sbHeader.add(sbModes);
    sidebar.add(sbHeader);
  }
  /** Paint the header from the geometry: title, button glyphs, which button is accented, rail collapse. */
  const paintSidebarHeader = (theme: Theme = getTheme()): void => {
    if (geometry === undefined || sbHeader === undefined || sbTitle === undefined || sbModes === undefined) return;
    const state = geometry.state();
    const rail = state.mode === "rail";
    sbHeader.flexDirection = rail ? "column" : "row";
    sbTitle.content = rail
      ? otui.t` ${boldChunk(otui, asciiIcons ? "k" : "◆")}`
      : otui.t`${boldChunk(otui, "keryx")} ${dimChunk(otui, sbVersion.length > 0 ? `v${sbVersion}` : "")}`;
    sbModes.flexDirection = rail ? "column" : "row";
    for (const mode of SIDEBAR_MODES) {
      const button = modeButtons.get(mode);
      if (button === undefined) continue;
      // Two buttons: the modes the sidebar is NOT set to. The id names the mode a click switches TO.
      button.visible = mode !== state.preferred;
      button.content = ` ${sidebarModeIcon(mode, asciiIcons)} `;
      button.fg = theme.text;
      button.bg = theme.highlight;
    }
  };
  paintSidebarHeader();

  // --- toast, FIRST so `showToast` is never a no-op -----------------------
  // Pinned to the bottom of the sidebar; the spacer pushes it down and leaves
  // `sidebarTop` above it for the caller's panels (model, context, tools,
  // workers). Both slots exist from mount so the caller never has to insert
  // renderables around a spacer it does not own.
  // `flexShrink: 1` + `minHeight: 0` (not `flexGrow`) keeps `sidebarSpacer`
  // below the only growing sibling, so the toast stays pinned to the bottom
  // when content is short; when sidebar content overflows the terminal
  // height, standard flexbox shrink math puts nearly all the negative space
  // on this large-flex-basis box rather than the ~0-basis spacer, bounding
  // its rendered height so the scrollbox actually scrolls instead of merely
  // clipping (mirrors the transcript's own `scroll`/`.content` below).
  const sidebarTopScroll = new otui.ScrollBoxRenderable(r, {
    id: "sb-top",
    flexShrink: 1,
    minHeight: 0,
    scrollY: true,
    contentOptions: { flexDirection: "column" },
  });
  sidebar.add(sidebarTopScroll);
  const sidebarTop = sidebarTopScroll.content;
  /** The pinned update notice; rail mode has three cells, so the Session card's badge stands for it there. */
  let versionNoticeNode: Text | undefined;
  if (opts.versionCheck !== undefined) {
    // Reserve the notice's position before callers append model/context/worker
    // panels. Late settlement then changes content in place instead of appending
    // below a full sidebar where the advisory can be clipped off-screen.
    const versionNotice = new otui.TextRenderable(r, {
      id: `sb-version-${uid++}`,
      content: "",
    });
    sidebarTop.add(versionNotice);
    versionNoticeNode = versionNotice;
    versionNotice.visible = geometry?.state().mode !== "rail";
    void opts.versionCheck.then(
      (result) => {
        const advisory = formatSidebarVersionUpdateAdvisory(result);
        if (!alive || advisory === undefined) return;
        try {
          versionNotice.content = otui.t`${roleChunk(otui, "attention", advisory)}`;
        } catch {
          // The renderer may have been torn down between settlement and paint.
        }
      },
      () => {
        // The production service resolves typed unavailable, but an injected
        // promise is still prevented from becoming an unhandled rejection.
      },
    );
  }
  const sidebarSpacer = new otui.BoxRenderable(r, { id: "sb-spacer", flexGrow: 1 });
  sidebar.add(sidebarSpacer);
  const toastText = new otui.TextRenderable(r, { id: "sb-toast", content: "" });
  sidebar.add(toastText);
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  const clearToastTimer = (): void => {
    if (toastTimer !== undefined) {
      clearTimeout(toastTimer);
      toastTimer = undefined;
    }
  };
  const showToast = (message: string): void => {
    toastText.content = otui.t`${roleChunk(otui, "ok", `✓ ${message}`)}`;
    clearToastTimer();
    toastTimer = setTimeout(() => {
      toastText.content = "";
      toastTimer = undefined;
    }, toastMs);
  };

  // Copy-on-select (grok/opencode): a changed mouse selection is copied to the
  // SYSTEM clipboard over OSC52 (works locally and over SSH, if the terminal
  // permits clipboard access). Best-effort; any failure is ignored. Subscribed
  // AFTER `showToast` exists — the old closure's ordering bug in reverse.
  const onSelection = (): void => {
    try {
      const text = r.getSelection()?.getSelectedText() ?? "";
      if (text.length > 0) {
        r.copyToClipboardOSC52(text);
        showToast("Copied to clipboard");
      }
    } catch {
      // clipboard access not permitted — ignore
    }
  };
  r.on(otui.CliRenderEvents.SELECTION, onSelection);
  // A click on a button, a card or a list row must not start a text selection:
  // OpenTUI starts one on every left press over selectable text, so clicking
  // "answer" on a question card or the sidebar's mode button highlighted it as
  // if it were being copied. Text with no click handler near it — the
  // transcript, the sidebar's values — still selects and copies as before.
  const restoreSelectionStart = guardSelectionStart(r, () => new Set<unknown>([scroll, sidebar, main, rootRow]));

  // --- header -------------------------------------------------------------
  // Identity on the left, a caller-owned meta slot on the right.
  const header = new otui.BoxRenderable(r, {
    id: "header",
    flexShrink: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    backgroundColor: getTheme().bg,
    paddingLeft: 1,
    paddingRight: 1,
  });
  const headerLeft = new otui.TextRenderable(r, {
    id: "header-left",
    content: otui.t`${boldChunk(otui, `◆ ${opts.title}`)}`,
  });
  header.add(headerLeft);
  const headerRight = new otui.TextRenderable(r, { id: "header-right", content: "" });
  header.add(headerRight);
  main.add(header);
  const paintDim = (target: Text, text: string): void => {
    target.content = text.length === 0 ? "" : otui.t`${dimChunk(otui, text)}`;
  };
  paintDim(headerRight, opts.headerMeta ?? "");

  // --- active prompt pin --------------------------------------------------
  // OpenTUI has sticky scrolling for viewport edges, but no CSS-like sticky
  // child. Keep the source prompt in transcript history and mirror only the
  // active one into this compact strip once its source row crosses the top.
  const promptPin = new otui.BoxRenderable(r, {
    id: "prompt-pin",
    flexShrink: 0,
    width: "100%",
    height: 1,
    visible: false,
    border: ["left"],
    borderColor: getTheme().user,
    backgroundColor: getTheme().highlight,
    paddingLeft: 1,
    paddingRight: 1,
  });
  const promptPinText = new otui.TextRenderable(r, {
    id: "prompt-pin-text",
    content: "",
    fg: getTheme().user,
    wrapMode: "none",
    truncate: true,
  });
  promptPin.add(promptPinText);
  main.add(promptPin);

  // --- transcript ---------------------------------------------------------
  // Scrollable and sticky-to-bottom so long conversations auto-follow; the IO
  // renders into `.content`.
  const scroll = new otui.ScrollBoxRenderable(r, {
    id: "transcript",
    flexGrow: 1,
    minHeight: 0,
    scrollY: true,
    stickyScroll: true,
    stickyStart: "bottom",
    contentOptions: {
      flexDirection: "column",
      paddingLeft: TRANSCRIPT_PADDING_X,
      paddingRight: TRANSCRIPT_PADDING_X,
      paddingTop: 1,
    },
  });
  main.add(scroll);
  const transcript = scroll.content;
  const userPrompts: { box: Box; line: string; marker: string }[] = [];
  let pinnedPrompt: { box: Box; line: string; marker: string } | undefined;
  const syncPromptPin = (): void => {
    let active: { box: Box; line: string; marker: string } | undefined;
    for (let i = userPrompts.length - 1; i >= 0; i -= 1) {
      const candidate = userPrompts[i];
      if (candidate === undefined) continue;
      if ((candidate.box as { parent?: unknown }).parent !== transcript) {
        userPrompts.splice(i, 1);
        continue;
      }
      // Subtracting the translated content position yields the prompt's stable
      // logical row. It avoids feedback when this pin reduces the viewport.
      const logicalTop = candidate.box.y - transcript.y;
      if (logicalTop < scroll.scrollTop) {
        active = candidate;
        break;
      }
    }
    if (active?.box === pinnedPrompt?.box) return;
    pinnedPrompt = active;
    promptPin.visible = active !== undefined;
    promptPinText.content = active === undefined ? "" : `↥ ${active.marker} ${active.line}`;
  };
  const registerUserPrompt = (box: Box, line: string, marker = "❯"): void => {
    if (line.length === 0 || userPrompts.some((item) => item.box === box)) return;
    userPrompts.push({ box, line, marker });
  };
  r.on(otui.CliRenderEvents.FRAME, syncPromptPin);

  /** In-transcript live status line; re-pinned to the END of the transcript on every add. */
  let liveStatus: Text | undefined;
  // The busy line used to be added FIRST and every later block landed BELOW it,
  // so it scrolled off the top while a turn streamed (user-reported: the line
  // "shows the overall state" yet drifts away). Patching transcript.add here
  // (the chrome owns the transcript) keeps the line the LAST child whenever
  // anything else is added: pull it out, append the new child, re-append the
  // status. Every caller — transcript.add(...) in tui-shell and the block
  // renderers — goes through this instance method, so pinning is free for all.
  const originalTranscriptAdd = transcript.add.bind(transcript);
  const originalTranscriptRemove = transcript.remove.bind(transcript);
  let historyNotice: Text | undefined;
  let historyAnchor: { node: ReturnType<typeof transcript.getChildren>[number]; y: number; scrollTop: number } | undefined;
  const restoreHistoryAnchor = (): void => {
    const anchor = historyAnchor;
    historyAnchor = undefined;
    if (anchor === undefined || anchor.node.isDestroyed || scroll.stickyScroll || scroll.scrollTop !== anchor.scrollTop) return;
    scroll.scrollTop += anchor.node.y - anchor.y;
  };
  r.on(otui.CliRenderEvents.FRAME, restoreHistoryAnchor);
  const trimHistory = (): void => {
    const completed = transcript.getChildren().filter(
      (node) => node !== liveStatus && node !== historyNotice && !transcriptNodeProtected(node),
    );
    const excess = completed.length - TRANSCRIPT_HISTORY_LIMIT;
    if (excess <= 0) return;
    if (!scroll.stickyScroll && historyAnchor === undefined) {
      const evicted = new Set(completed.slice(0, excess));
      const node = transcript.getChildren().find(
        (child) => child !== liveStatus && child !== historyNotice && !evicted.has(child)
          && child.y + child.height > scroll.y && child.y < scroll.y + scroll.height,
      );
      if (node !== undefined) historyAnchor = { node, y: node.y, scrollTop: scroll.scrollTop };
    }
    for (const node of completed.slice(0, excess)) {
      forgetTranscriptNode(node);
      node.destroyRecursively();
    }
    for (let i = userPrompts.length - 1; i >= 0; i--) {
      if (userPrompts[i]?.box.isDestroyed) userPrompts.splice(i, 1);
    }
    if (pinnedPrompt?.box.isDestroyed) {
      pinnedPrompt = undefined;
      promptPin.visible = false;
    }
    if (historyNotice === undefined || historyNotice.isDestroyed) {
      historyNotice = new otui.TextRenderable(r, {
        id: "transcript-history-notice",
        content: "Older output is no longer mounted in this view.",
        fg: getTheme().muted,
        flexShrink: 0,
      });
      originalTranscriptAdd(historyNotice, 0);
    }
  };
  transcript.add = (child: unknown, index?: number): number => {
    if (liveStatus !== undefined && child !== liveStatus) {
      originalTranscriptRemove(liveStatus);
      const added = originalTranscriptAdd(child, index);
      originalTranscriptAdd(liveStatus);
      trimHistory();
      return added;
    }
    const added = originalTranscriptAdd(child, index);
    trimHistory();
    return added;
  };

  // --- queue dock -----------------------------------------------------------
  // Persistent (not ephemeral like `dock` below): lists queued main-turn
  // messages so they stop being painted into `transcript` (flow 170). Mirrors
  // `dock`'s own styling below so the two docks read as one visual family, but
  // starts hidden — `paintMainQueue()` in tui-shell.ts flips `.visible` once
  // `turnLoop.queue.length > 0`. Inserted between `scroll` and `dock` in add-order:
  // the passive queue reminder sits one step further from the composer than
  // the active choice dock.
  const queueDock = new otui.BoxRenderable(r, {
    id: "queue-dock",
    flexShrink: 0,
    flexDirection: "column",
    visible: false,
    backgroundColor: getTheme().panel,
    borderStyle: "rounded",
    border: true,
    borderColor: getTheme().border,
    paddingLeft: 1,
    paddingRight: 1,
    paddingTop: 0,
    paddingBottom: 0,
  });
  main.add(queueDock);

  // --- bottom stack: dock, menu, composer ---------------------------------
  // Layout order = the visual bottom stack: dock and menu open *upward* into the
  // transcript, so they are added before the composer.
  const dock = new otui.BoxRenderable(r, {
    id: "choice-dock",
    flexShrink: 0,
    flexDirection: "column",
    visible: false,
    backgroundColor: getTheme().panel,
    borderStyle: "rounded",
    border: true,
    borderColor: getTheme().border,
    paddingLeft: 1,
    paddingRight: 1,
    paddingTop: 0,
    paddingBottom: 0,
  });
  main.add(dock);

  // A picker/approval overlay owns the keyboard while it is up, so the `/`-menu
  // router below must stay inert. `dock.visible` covers every composer-dock menu;
  // `overlayDepth` covers `withOverlay` runs (the full-screen pickers live on
  // `r.root`); registered sources cover whatever the caller owns.
  let overlayDepth = 0;
  const overlaySources = new Set<() => boolean>();
  /** The subset of `overlaySources` registered by the modal host. */
  const modalSources = new Set<() => boolean>();
  const overlayActive = (): boolean => {
    if (overlayDepth > 0 || dock.visible === true) {
      return true;
    }
    for (const isActive of overlaySources) {
      if (isActive()) {
        return true;
      }
    }
    return false;
  };
  const withOverlay = async <T>(run: () => Promise<T>): Promise<T> => {
    overlayDepth += 1;
    debugEvent("overlay.enter", { depth: overlayDepth, dockVisible: dock.visible });
    try {
      return await run();
    } finally {
      overlayDepth -= 1;
      debugEvent("overlay.exit", { depth: overlayDepth, dockVisible: dock.visible });
    }
  };
  const addOverlaySource = (isActive: () => boolean, opts: { kind?: "modal" } = {}): (() => void) => {
    overlaySources.add(isActive);
    if (opts.kind === "modal") modalSources.add(isActive);
    return () => {
      overlaySources.delete(isActive);
      modalSources.delete(isActive);
    };
  };
  const keyboardOwnedElsewhere = (): boolean => {
    if (overlayDepth > 0 || dock.visible === true) return true;
    for (const isActive of overlaySources) {
      if (!modalSources.has(isActive) && isActive()) return true;
    }
    return false;
  };

  // Live `/` command dropdown: a Select filtered as the composer
  // changes.
  const menu = new otui.SelectRenderable(r, {
    id: "menu",
    flexShrink: 0,
    height: MENU_HEIGHT,
    visible: false,
    options: [...opts.commands],
    showScrollIndicator: true,
    wrapSelection: true,
    backgroundColor: getTheme().panel,
    focusedBackgroundColor: getTheme().panel,
    selectedBackgroundColor: getTheme().highlight,
    textColor: getTheme().text,
    focusedTextColor: getTheme().text,
    selectedTextColor: getTheme().focus,
    descriptionColor: getTheme().muted,
    selectedDescriptionColor: getTheme().muted,
  });
  main.add(menu);

  // Bordered composer: wrap at the column width, grow up to 1/3 of the
  // viewport, then scroll. Enter submits (Shift/Alt+Enter insert a newline).
  // minWidth: 0 is load-bearing — without it Yoga sizes the textarea to the
  // unwrapped text and wrap never fires, so the cursor scrolls off to the left.
  const composer = new otui.BoxRenderable(r, {
    id: "composer",
    flexShrink: 0,
    minWidth: 0,
    width: "100%",
    flexDirection: "column",
    borderStyle: "rounded",
    border: true,
    borderColor: getTheme().border,
    backgroundColor: getTheme().panel,
    paddingLeft: 1,
    paddingRight: 1,
  });
  const textarea = new otui.TextareaRenderable(r, {
    id: "prompt",
    placeholder: opts.placeholder,
    // OpenTUI's textarea defaults its text to `#FFFFFF` and its placeholder to
    // `#666666` — theme-blind everywhere, and unreadable on the light themes.
    textColor: getTheme().text,
    focusedTextColor: getTheme().text,
    placeholderColor: getTheme().muted,
    wrapMode: "word",
    minWidth: 0,
    width: "100%",
    minHeight: COMPOSER_MIN_ROWS,
    height: COMPOSER_MIN_ROWS,
    flexShrink: 0,
    overflow: "scroll",
    // Enter = submit; Shift/Meta+Enter = newline (the default Textarea bindings
    // are inverted).
    keyBindings: [
      { name: "return", action: "submit" },
      { name: "kpenter", action: "submit" },
      { name: "linefeed", action: "newline" },
      { name: "return", shift: true, action: "newline" },
      { name: "linefeed", shift: true, action: "newline" },
      { name: "kpenter", shift: true, action: "newline" },
      { name: "return", meta: true, action: "newline" },
      { name: "linefeed", meta: true, action: "newline" },
    ],
  });
  composer.add(textarea);
  main.add(composer);

  const viewportRows = (): number => {
    const h = (r as { height?: number }).height;
    return typeof h === "number" && h > 0 ? h : COMPOSER_MAX_ROWS * 3;
  };

  const syncComposerHeight = (): void => {
    const cap = composerMaxRowsForViewport(viewportRows());
    let lines: number;
    try {
      const wrapWidth = typeof textarea.width === "number" && textarea.width > 0 ? textarea.width : 0;
      lines = Math.max(
        textarea.virtualLineCount || 0,
        textarea.lineCount || 0,
        wrappedLineCount(textarea.plainText, wrapWidth),
        1,
      );
    } catch {
      lines = wrappedLineCount(textarea.plainText, 0);
    }
    const h = composerHeightForLines(lines, cap);
    if (textarea.height !== h) {
      textarea.height = h;
    }
    const boxH = h + COMPOSER_BORDER_ROWS;
    if (composer.height !== boxH) {
      composer.height = boxH;
    }
    textarea.maxHeight = cap;
  };

  /** Adapter so callers keep using `.value` / `.focus()` over the Textarea. */
  const input: ComposerInput = {
    get value(): string {
      return textarea.plainText;
    },
    set value(v: string) {
      const next = v ?? "";
      if (textarea.plainText !== next) {
        textarea.setText(next);
        try {
          textarea.cursorOffset = next.length;
        } catch {
          // best-effort
        }
      }
      syncComposerHeight();
    },
    focus(): void {
      textarea.focus();
    },
  };

  // --- region click-to-focus (flow 170 T6, PRD FR-11/FR-13/FR-15) ---------
  // Clicking a region routes keyboard focus to whatever it logically belongs
  // to. Both handlers defer entirely to an active overlay (FR-15) via the
  // SAME `overlayActive()` the `/`-menu key router above already relies on —
  // confirmed by reading its body (a few lines up) rather than assumed: it
  // already folds in anything registered through `addOverlaySource` (e.g.
  // flow 170 T5's queue-nav mode), so this one check is sufficient on its
  // own, no separate queue-nav-aware guard needed.
  scroll.onMouseDown = (event) => {
    if (overlayActive()) return;
    input.focus(); // FR-13: transcript/output-area (or empty space below it,
    // since `scroll` is the flexGrow:1 filler) click -> composer.
    // `ScrollBoxRenderable` is itself focusable (for keyboard scrolling), and
    // the renderer's OWN mouse dispatch (`dispatchMouseEvent`, bundled
    // `@opentui/core`) walks from the click target up through `.parent`
    // AFTER firing this handler, auto-focusing the first focusable ancestor
    // it finds — which would be `scroll` itself, immediately blurring the
    // composer this handler just focused. `preventDefault()` is exactly the
    // renderer's own escape hatch for that walk (confirmed against the
    // bundled implementation, not assumed) — without it, every transcript
    // click would visibly focus the composer for one frame and then silently
    // lose it again.
    event.preventDefault();
  };
  // FR-11: `sidebar` is display-only today — model/context/tools/status text
  // plus per-row subagent entries that already own their own `onMouseDown`
  // (`subagent-inspector.ts`'s `paintSubagentSidebar`). It has no focusable
  // child of its own, and `Renderable.focus()` (the OpenTUI base class every
  // Box inherits) is a real, stateful operation: making `sidebar` focusable
  // and calling `.focus()` on it would blur whatever currently holds
  // keyboard focus (`ctx.focusRenderable` blurs the previously focused
  // renderable — confirmed against the bundled `@opentui/core`
  // implementation, not assumed) and then swallow every subsequent keystroke
  // into nothing, since a plain `BoxRenderable` has no `handleKeyPress` to
  // route them anywhere — a keyboard dead-zone strictly worse than today's
  // no-op. So this handler intentionally does NOT call `.focus()` on
  // anything: it exists — and keeps the `overlayActive()` guard — so the
  // click-to-focus routing point FR-11 asks for is uniformly present across
  // all three regions, ready to wire to a real focus target the day the
  // sidebar gains one (a keyboard-navigable subagent list, say), without
  // faking keyboard ownership over content that cannot use it today.
  sidebar.onMouseDown = () => {
    if (overlayActive()) return;
  };

  // --- footer + busy spinner ----------------------------------------------
  // Live status (spinner + phase + elapsed) while busy; the idle hint otherwise.
  const footer = new otui.BoxRenderable(r, {
    id: "footer",
    flexShrink: 0,
    flexDirection: "row",
    justifyContent: "space-between",
    backgroundColor: getTheme().bg,
    paddingLeft: 1,
    paddingRight: 1,
  });
  const footerLeft = new otui.TextRenderable(r, { id: "footer-left", content: otui.t`${dimChunk(otui, opts.footerHint)}` });
  footer.add(footerLeft);
  const footerRight = new otui.TextRenderable(r, { id: "footer-right", content: otui.t`${dimChunk(otui, opts.status)}` });
  footer.add(footerRight);
  main.add(footer);

  // `liveStatus` is declared with the transcript pin wrapper above; this block
  // only owns the phase/timer/spinner state.
  let busyPhase = "waiting for model";
  let busyStartedAt = 0;
  let spinIdx = 0;
  let busyTimer: ReturnType<typeof setInterval> | undefined;
  let busy = false;
  let footerOverride: (() => StyledContent | undefined) | undefined;
  // Live copy of the footer-right label. `setStatus` must mutate THIS — not
  // just paint `footerRight` — because `paintBusyStatus` / `stopBusy` restore
  // the idle right-hand slot from it. Writing only the node left mid-session
  // `/model` switches looking updated until the next busy/idle cycle, which
  // then snapped back to the launch-time `opts.status`.
  let status = opts.status;

  let busyFooterInfo: BusyFooterInfo | undefined;

  /** Columns the footer's left text may use: the row less its padding and the right slot. */
  const footerLeftBudget = (rightText: string): number => {
    // The footer's laid-out width lags a resize by a frame, so also bound it by the
    // terminal width less the sidebar and the workspace gutters, and take the smaller.
    const laidOut = typeof footer.width === "number" && footer.width > 0 ? footer.width : Number.POSITIVE_INFINITY;
    const termWidth = typeof r.width === "number" && r.width > 0 ? innerColumns() : Number.POSITIVE_INFINITY;
    const rowWidth = Math.min(laidOut, termWidth - sidebarWidth() - 2 * WORKSPACE_GUTTER_X);
    if (!Number.isFinite(rowWidth)) return Number.POSITIVE_INFINITY;
    const room = rowWidth - 2 - rightText.length;
    // The gap before the right slot is the first thing to go: on a very narrow
    // terminal "Esc interrupt" outranks the breathing space.
    return Math.max(1, room - 1 >= BUSY_FOOTER_MIN_HINT.length ? room - 1 : room);
  };

  let usageSource: (() => readonly UsageSegment[] | undefined) | undefined;
  // Flow 483: the usage figures carry colour (tokens in/out, cost, cache); the rest of the footer stays dim.
  const usageContent = (segments: readonly UsageSegment[], suffix?: string) =>
    new otui.StyledText([
      ...segments.map((segment) =>
        segment.role === "muted" ? dimChunk(otui, segment.text) : roleChunk(otui, segment.role, segment.text),
      ),
      ...(suffix !== undefined ? [dimChunk(otui, suffix)] : []),
    ]);
  const paintBusyStatus = (): void => {
    // The busy line (spinner, phase, timer) is painted ONCE, in the transcript
    // above the composer; the footer never repeats it (flow 468 AC20).
    if (busy && liveStatus !== undefined) {
      const frame = SPINNER[spinIdx % SPINNER.length] ?? "\u280b";
      const line = `${frame} ${busyPhase} \u00b7 ${formatDuration(Date.now() - busyStartedAt)}`;
      liveStatus.content = otui.t`${dimChunk(otui, line)}`;
    }
    // The override owns the footer even mid-turn: the spinner interval would
    // otherwise repaint over it every 120ms.
    const override = footerOverride?.();
    if (override !== undefined) {
      footerLeft.content = override;
      return;
    }
    if (!busy) {
      const usageIdle = usageSource?.();
      // Once there are figures they replace the key hints (`/ commands`, `Ctrl+C`) instead of sharing the line.
      footerLeft.content =
        usageIdle !== undefined ? usageContent(usageIdle) : otui.t`${dimChunk(otui, opts.footerHint)}`;
      footerRight.content = otui.t`${dimChunk(otui, status)}`;
      return;
    }
    // The footer's right slot carries the permission mode while a turn runs
    // (provider/model stays in the header title); idle restores the status.
    const perm = opts.permissionMode?.();
    const right = perm !== undefined && perm.length > 0 ? `mode ${perm}` : status;
    footerRight.content = otui.t`${dimChunk(otui, right)}`;
    const usageBusy = usageSource?.();
    footerLeft.content =
      usageBusy !== undefined
        ? usageContent(usageBusy, ` \u00b7 ${BUSY_FOOTER_MIN_HINT}`)
        : otui.t`${dimChunk(otui, formatBusyFooter(busyFooterInfo, footerLeftBudget(right)))}`;
  };

  // The footer's width is known only after layout; refit the busy parts when it moves.
  const onFooterResized = (): void => {
    if (busy) paintBusyStatus();
  };
  footer.on(otui.LayoutEvents.RESIZED, onFooterResized);
  r.on(otui.CliRenderEvents.RESIZE, onFooterResized);

  const clearBusyTimer = (): void => {
    if (busyTimer !== undefined) {
      clearInterval(busyTimer);
      busyTimer = undefined;
    }
  };

  const setBusyPhase = (phase: string): void => {
    busyPhase = phase;
    paintBusyStatus();
  };

  const setBusyFooter = (info: BusyFooterInfo | undefined): void => {
    if (!busy) return;
    busyFooterInfo = info;
    paintBusyStatus();
  };

  const startBusy = (phase = "waiting for model"): void => {
    busy = true;
    busyFooterInfo = undefined;
    busyPhase = phase;
    busyStartedAt = Date.now();
    spinIdx = 0;
    liveStatus = new otui.TextRenderable(r, {
      id: `ls${uid++}`,
      content: otui.t`${dimChunk(otui, `⠋ ${phase} · ${formatDuration(0)}`)}`,
      marginTop: 1,
    });
    transcript.add(liveStatus);
    clearBusyTimer();
    busyTimer = setInterval(() => {
      spinIdx += 1;
      paintBusyStatus();
    }, SPINNER_MS);
    paintBusyStatus();
  };

  const stopBusy = (): void => {
    busy = false;
    busyFooterInfo = undefined;
    clearBusyTimer();
    // Remove the in-transcript spinner line; the caller's "worked for Ns"
    // replaces it.
    if (liveStatus !== undefined) {
      try {
        transcript.remove(liveStatus);
      } catch {
        // best-effort
      }
      liveStatus = undefined;
    }
    paintBusyStatus(); // the idle hint, or the override when one is installed
  };

  // --- `/`-menu wiring ----------------------------------------------------
  // `menuNav` = the dropdown (not the composer) currently owns the keyboard. The
  // dropdown is FOCUSED as soon as it opens, so ↑/↓/Enter work immediately;
  // printable keys and Backspace are re-routed into the composer value below so
  // typing still filters live.
  let menuNav = false;
  const refilter = (): void => {
    const matches = [...filter(input.value)];
    if (matches.length > 0 && input.value.startsWith("/")) {
      menu.options = matches;
      menu.visible = true;
      if (!menuNav) {
        menu.focus();
        menuNav = true;
      }
    } else {
      menu.visible = false;
      if (menuNav) {
        menuNav = false;
        input.focus();
      }
    }
  };
  /**
   * Drop the dropdown AND its keyboard claim. The two must always move together:
   * `menuNav` gates `refilter`'s `menu.focus()`, so hiding the menu on its own
   * leaves the next reopen visible-but-unfocused.
   */
  const hideMenu = (): void => {
    menu.visible = false;
    menuNav = false;
  };
  const closeMenu = (): void => {
    hideMenu();
    input.value = "";
    input.focus();
  };
  textarea.onContentChange = () => {
    syncComposerHeight();
    refilter();
  };
  const onComposerResized = (): void => {
    syncComposerHeight();
  };
  textarea.on(otui.LayoutEvents.RESIZED, onComposerResized);
  textarea.focus();
  syncComposerHeight();

  // --- submit hook --------------------------------------------------------
  const submitHandlers = new Set<(line: string, draft: string) => void>();
  const emitSubmit = (line: string, draft = line): void => {
    // Flow 269 AC5: sending something jumps the transcript to its end and
    // re-arms auto-follow, so the reply is on screen. A bare Enter on an empty
    // composer sends nothing and leaves an operator reading history in place.
    if (line.length > 0) {
      scroll.scrollTop = scroll.scrollHeight;
      scroll.stickyScroll = true;
    }
    for (const handler of [...submitHandlers]) {
      handler(line, draft);
    }
  };

  // Selecting a command from the dropdown runs it through the same hook as a
  // composer submission and hands focus back to the composer.
  menu.on(otui.SelectRenderableEvents.ITEM_SELECTED, () => {
    const opt = menu.getSelectedOption();
    closeMenu();
    if (opt !== null) {
      emitSubmit(opt.name);
    }
  });
  textarea.onSubmit = () => {
    // Dock/overlay owns Enter while a choice is up. Submitting here would
    // clear the composer and race a second `showComposerChoice` against the
    // still-open picker (the turn then waits forever with a dead selector).
    if (overlayActive()) {
      debugEvent("composer.submit-blocked", { reason: "overlay active", dockVisible: dock.visible, overlayDepth });
      return;
    }
    const draft = input.value;
    const line = draft.trim();
    debugEvent("composer.submit", { chars: line.length, slash: line.startsWith("/") });
    input.value = "";
    hideMenu();
    syncComposerHeight();
    // AC14 (flow 268): a bare Enter on an empty composer does NOT accept an
    // active placeholder suggestion — it behaves exactly like Enter on an
    // empty composer with no suggestion at all (`emitSubmit("")`, which
    // `runLine` in tui-shell.ts no-ops on for an operator-origin line). Only
    // Tab/Right (below) accepts a suggestion into the composer.
    emitSubmit(line, draft);
  };

  // Route printable keys / Backspace / Esc for the open dropdown — via the
  // GLOBAL internal key handler, which runs BEFORE the focused renderable, so a
  // handled key does not also move the composer's cursor or submit a turn.
  // ↑/↓/Enter deliberately fall through to the focused SelectRenderable.
  const unsubscribeMenuKeys = onKeypress(r, (key) => {
    // An overlay owns the keyboard: its keys must not be swallowed into the
    // filter query behind it, and Esc means whatever the overlay says it means.
    if (!menu.visible || !menuNav || overlayActive()) {
      return;
    }
    if (key.name === "escape") {
      closeMenu();
      key.preventDefault();
      key.stopPropagation();
      return;
    }
    // Tab ACCEPTS the highlighted command into the composer instead of running
    // it — unlike Enter (`ITEM_SELECTED` below), which submits immediately.
    // Commands that take a required text argument (`/goal <text>`, `/delegate
    // <agent> <task>`, …) have no way to receive one from Enter-select alone;
    // Tab hands the keyboard back to the composer, pre-filled with `<name> `,
    // so the user can keep typing right where the dropdown left off.
    if (key.name === "tab") {
      const opt = menu.getSelectedOption();
      if (opt !== null) {
        // `hideMenu()` below does NOT by itself protect this against a
        // re-fired `refilter()`: `textarea.setText`'s `onContentChange` is
        // DEFERRED, not synchronous, so it can still run after `hideMenu()`
        // has already reset `menuNav`. The only thing stopping that deferred
        // refilter from re-matching `"<name> "` and reopening/refocusing the
        // menu right out from under the user is `filterCommands`/
        // `prefixFilter` never matching a trailing space (see their own
        // docstrings) — do not reintroduce `.trim()` there without
        // re-verifying this Tab path stays closed.
        input.value = `${opt.name} `;
      }
      hideMenu();
      input.focus();
      key.preventDefault();
      key.stopPropagation();
      return;
    }
    if (key.name === "backspace") {
      input.value = input.value.slice(0, -1);
      refilter();
      key.preventDefault();
      key.stopPropagation();
      return;
    }
    // A printable single character (no modifiers) → append to the filter query.
    const ch = key.sequence;
    if (!key.ctrl && !key.meta && typeof ch === "string" && ch.length === 1 && ch >= " ") {
      input.value += ch;
      refilter();
      key.preventDefault();
      key.stopPropagation();
    }
  });

  // --- next-step suggestion (Claude-style placeholder + Tab/Right accept) ---
  // A model-generated next message to the agent, shown as the composer
  // placeholder while it is empty. Tab/Right fills it in without submitting;
  // typing only hides it, and emptying the composer shows it again. It stays
  // until `clearSuggestion` (a new turn) or a newer suggestion replaces it.
  // AC14 (flow 268): Enter does NOT accept it — a bare Enter on an empty
  // composer is always a no-op upstream, suggestion or not. The mechanism
  // is a placeholder swap + tab/right accept + hide on input, without an
  // enter-accepts variant.
  const defaultPlaceholder = opts.placeholder;
  let suggestion: string | null = null;
  const syncPlaceholder = (): void => {
    textarea.placeholder = suggestion !== null && input.value.length === 0 ? suggestion : defaultPlaceholder;
  };
  const showSuggestion = (text: string): void => {
    if (text.length === 0) return;
    suggestion = text;
    syncPlaceholder();
  };
  const clearSuggestion = (): void => {
    if (suggestion === null) return;
    suggestion = null;
    syncPlaceholder();
  };
  // Composer activity: fires on EVERY content change, not only while a
  // suggestion is shown — the caller-facing seam a next-step suggestion
  // REQUEST still in flight (no shown text yet) can key its own cancellation
  // off of. See `onComposerActivity` below.
  const composerActivityHandlers = new Set<() => void>();
  // Hide the suggestion the moment the composer gets text (typing, paste or
  // accepting it), and restore it when the field is emptied again — a live
  // placeholder, not a one-shot swap.
  const prevContentChange = textarea.onContentChange;
  textarea.onContentChange = (event) => {
    if (suggestion !== null) syncPlaceholder();
    for (const handler of [...composerActivityHandlers]) handler();
    prevContentChange?.(event);
  };
  const unsubscribeSuggestionKeys = onKeypress(r, (key) => {
    if (suggestion === null || overlayActive()) return;
    if (menu.visible && menuNav) return; // the `/`-menu owns Tab while open
    if (key.name === "tab" || key.name === "right") {
      if (input.value.length === 0) {
        // Kept, not cleared: erasing the accepted text shows it again.
        input.value = suggestion;
        syncPlaceholder();
        key.preventDefault();
        key.stopPropagation();
      }
    }
  });

  // --- sidebar geometry (flow 468 AC14, AC16) -----------------------------
  // The store owns the mode and the width; the chrome follows it. A renderer
  // resize is fed to the store (which re-clamps wide, or falls back to default
  // below the width threshold), and the store's notification moves the box.
  let unsubscribeGeometry: (() => void) | undefined;
  let offSidebarKeys: (() => void) | undefined;
  const onGeometryResize = (): void => {
    if (geometry !== undefined && typeof r.width === "number" && r.width > 0) geometry.resize(innerColumns());
  };
  if (geometry !== undefined) {
    unsubscribeGeometry = geometry.subscribe((state) => {
      if (!alive) return;
      const rail = state.mode === "rail";
      sidebar.width = state.width;
      sidebar.paddingLeft = rail ? SIDEBAR_RAIL_PADDING_LEFT : SIDEBAR_PADDING_LEFT;
      sidebar.paddingRight = rail ? 0 : SIDEBAR_PADDING_RIGHT;
      paintSidebarHeader();
      if (versionNoticeNode !== undefined) versionNoticeNode.visible = !rail;
      onFooterResized(); // the busy footer's budget depends on the sidebar width
    });
    r.on(otui.CliRenderEvents.RESIZE, onGeometryResize);
    // Ctrl+L cycles the modes. A modal, a prompt dock or any other overlay owns the
    // keyboard, so the shortcut does nothing there; the key never reaches the composer.
    offSidebarKeys = onKeypress(r, (key) => {
      if (!key.ctrl || key.meta || key.name !== "l") return;
      if (overlayActive()) return;
      key.preventDefault();
      key.stopPropagation();
      geometry.cycle();
    });
  }

  const applyTheme = (theme: Theme = getTheme()): void => {
    // Theme-switch repaint, in place. The chrome's own surfaces are listed
    // explicitly below; everything else the shell painted with the theme —
    // transcript frames, tone-colored block headers, dock/queue-dock buttons,
    // sidebar panels — carried the OLD palette's hex into `borderColor` /
    // `backgroundColor` / `fg` and is moved to the new palette by the tree
    // walk below (value-matching old slot hexes, see `themeColorRemap`).
    // The renderer's own clear colour: the same call `createShellRenderer`
    // makes at boot, so a switch and a fresh start cannot disagree.
    paintRendererBackground(r, theme);
    frame.borderColor = theme.border;
    sidebar.borderColor = theme.border;
    sidebar.backgroundColor = theme.panel;
    // The composer's text was painted from the theme at mount; move it too.
    textarea.textColor = theme.text;
    textarea.focusedTextColor = theme.text;
    textarea.placeholderColor = theme.muted;
    header.backgroundColor = theme.bg;
    promptPin.borderColor = theme.user;
    promptPin.backgroundColor = theme.highlight;
    promptPinText.fg = theme.user;
    footer.backgroundColor = theme.bg;
    dock.backgroundColor = theme.panel;
    dock.borderColor = theme.border;
    queueDock.backgroundColor = theme.panel;
    queueDock.borderColor = theme.border;
    composer.borderColor = theme.border;
    composer.backgroundColor = theme.panel;
    menu.backgroundColor = theme.panel;
    menu.focusedBackgroundColor = theme.panel;
    menu.selectedBackgroundColor = theme.highlight;
    menu.textColor = theme.text;
    menu.focusedTextColor = theme.text;
    menu.selectedTextColor = theme.focus;
    menu.descriptionColor = theme.muted;
    menu.selectedDescriptionColor = theme.muted;
    // Walk the content containers by direct reference rather than trusting a
    // parent chain (ScrollBox children semantics vary): each walk is
    // idempotent, so overlapping trees cost nothing.
    const chunkColor: ChunkColorFactory = (hex) => otui.RGBA.fromHex(hex);
    recolorThemeTree(transcript, appliedTheme, theme, chunkColor);
    recolorThemeTree(dock, appliedTheme, theme, chunkColor);
    recolorThemeTree(queueDock, appliedTheme, theme, chunkColor);
    recolorThemeTree(sidebarTop, appliedTheme, theme, chunkColor);
    recolorThemeTree(menu, appliedTheme, theme, chunkColor);
    recolorThemeTree(composer, appliedTheme, theme, chunkColor);
    recolorThemeTree(header, appliedTheme, theme, chunkColor);
    if (sbHeader !== undefined) {
      recolorThemeTree(sbHeader, appliedTheme, theme, chunkColor);
      paintSidebarHeader(theme);
    }
    recolorThemeTree(footer, appliedTheme, theme, chunkColor);
    appliedTheme = theme;
  };
  const unsubTheme = onThemeChange((theme) => applyTheme(theme));
  let offEscapeInterrupt: (() => void) | undefined;

  {
    const run = currentDebugRun();
    if (run !== undefined) {
      // Toasts need the layout mounted; defer one tick past the return.
      setTimeout(() => {
        if (alive) showToast(`debug log: ${run.dir}`);
      }, 0);
    }
  }

  return {
    renderer: r,
    root: rootRow,
    main,
    sidebar,
    sidebarTop,
    sidebarScroll: sidebarTopScroll,
    header,
    promptPin,
    scroll,
    transcript,
    dock,
    queueDock,
    menu,
    composer,
    textarea,
    footer,
    input,
    registerUserPrompt,
    pinnedUserPrompt: () => pinnedPrompt?.line,

    focusComposer: () => {
      textarea.focus();
    },
    blurComposer: () => {
      textarea.blur();
    },
    syncComposerHeight,

    menuActive: () => menu.visible && menuNav,
    hideMenu,

    overlayActive,
    addOverlaySource,
    keyboardOwnedElsewhere,
    withOverlay,
    onEscapeInterrupt: (interrupt) => {
      offEscapeInterrupt?.();
      offEscapeInterrupt = onKeypress(r, (key) => {
        if (key.name !== "escape" || key.ctrl || key.meta || key.defaultPrevented) return;
        if (overlayActive() || (menu.visible && menuNav) || !interrupt()) return;
        key.preventDefault();
        key.stopPropagation();
      });
    },

    showToast,
    applyTheme,

    startBusy,
    stopBusy,
    setBusyPhase,
    setBusyFooter,
    setUsageSource: (source) => {
      usageSource = source;
      paintBusyStatus();
    },
    isBusy: () => busy,
    repaintStatus: paintBusyStatus,
    setFooterOverride: (paint) => {
      footerOverride = paint;
      paintBusyStatus();
    },

    setTitle: (text) => paintDim(headerLeft, text),
    setStatus: (text) => {
      status = text;
      paintDim(footerRight, text);
    },
    setHeaderMeta: (text) => paintDim(headerRight, text),

    showSuggestion,
    clearSuggestion,
    suggestionActive: () => suggestion !== null,
    onComposerActivity: (handler) => {
      composerActivityHandlers.add(handler);
      return () => {
        composerActivityHandlers.delete(handler);
      };
    },

    onSubmit: (handler) => {
      submitHandlers.add(handler);
      return () => {
        submitHandlers.delete(handler);
      };
    },

    destroy: () => {
      alive = false;
      unsubTheme();
      unsubscribeGeometry?.();
      offSidebarKeys?.();
      destroyModalHost(r);
      clearBusyTimer();
      clearToastTimer();
      offEscapeInterrupt?.();
      unsubscribeMenuKeys();
      unsubscribeSuggestionKeys();
      try {
        textarea.off(otui.LayoutEvents.RESIZED, onComposerResized);
        footer.off(otui.LayoutEvents.RESIZED, onFooterResized);
        r.off(otui.CliRenderEvents.RESIZE, fitFrame);
        r.off(otui.CliRenderEvents.RESIZE, onFooterResized);
        r.off(otui.CliRenderEvents.RESIZE, onGeometryResize);
      } catch {
        // best-effort teardown
      }
      try {
        r.off(otui.CliRenderEvents.SELECTION, onSelection);
        restoreSelectionStart();
      } catch {
        // best-effort teardown
      }
      try {
        r.off(otui.CliRenderEvents.FRAME, syncPromptPin);
        r.off(otui.CliRenderEvents.FRAME, restoreHistoryAnchor);
      } catch {
        // best-effort teardown
      }
    },
  };
}

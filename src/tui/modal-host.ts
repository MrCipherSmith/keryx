// Reusable modal panel + tab strip for the OpenTUI shell (flow 154).
//
// Presentation only: callers own tab bodies via `renderTab`. The host registers
// as a chrome overlay source, paints an opaque full-window backdrop with a
// small inset bordered panel, and replaces an already-open modal on the same
// renderer instead of stacking. The panel must not sit under a parent
// `opacity < 1` — OpenTUI multiplies child alpha, which lets the transcript
// bleed through the modal.
//
// The optional renderer package is referenced ONLY structurally, through
// `typeof import(...)`. There is no top-level import of it (the static guard
// in `src/capability/no-optional-imports` is a regex over file text).
import type { ShellChrome } from "./shell-chrome";
import { SIDEBAR_WIDTH } from "./sidebar-metrics";
import { getTheme, onThemeChange } from "./theme";
import { boldChunk, dimChunk } from "./theme-text";
import { clearTranscriptChildren } from "./transcript-blocks";
import { shellInnerRows } from "./shell-frame";

type OpenTui = typeof import("@opentui/core");
type Renderer = Awaited<ReturnType<OpenTui["createCliRenderer"]>>;
type Box = InstanceType<OpenTui["BoxRenderable"]>;
type Text = InstanceType<OpenTui["TextRenderable"]>;
type ScrollBox = InstanceType<OpenTui["ScrollBoxRenderable"]>;

export type ModalTab = { id: string; label: string; temporary?: boolean; renderTab?: OpenModalInput["renderTab"] };

export type ModalFooterAction = { key: string; label: string };

export type ModalTabContext = {
  /** Columns available inside the panel after border + padding. */
  width: number;
  /** Rows available inside the panel body (the scrollbox viewport). */
  height: number;
  toolbar?: { controls: Box; scroll: ScrollBox };
};

export type OpenModalInput = {
  title: string;
  tabs: readonly ModalTab[];
  /** Use the fixed tab-strip row for the active tab's controls. */
  toolbar?: boolean;
  initialTab?: string;
  /** Footer key-hints. Default: tab switch + Esc close. */
  footer?: readonly ModalFooterAction[];
  /**
   * Footer key-hints per tab, evaluated each time a tab is mounted (tab switch, theme repaint),
   * so the footer lists the keys of the tab on screen. Absent: `footer` applies to every tab.
   */
  footerFor?: (tabId: string) => readonly ModalFooterAction[] | undefined;
  renderTab: (tabId: string, body: unknown, ctx: ModalTabContext) => void | (() => void);
  /** Claim left/right arrows before modal-host's tab switch. */
  onArrowKeys?: (key: KeypressEvent, direction: "left" | "right") => boolean | undefined;
  /**
   * Claim any key but Escape before the host's own handling (`x` close, tab
   * switches, digit jumps). Return true when the body consumed it; the host
   * then stops it there. For typed input the host would otherwise read as
   * navigation.
   */
  claimKey?: (key: { name: string; sequence: string }) => boolean | undefined;
  /**
   * True while the tab body takes every key itself (a hand-built secret field): the host then
   * neither closes on `x`/Esc nor switches tabs, whatever the focus and whichever handler is
   * registered first.
   */
  ownsKeys?: () => boolean;
  onClose?: () => void;
  /** Content row count for adaptive modal height (AC7). */
  contentRows?: number;
};

export type ModalHandle = {
  /**
   * `restoreFocus: false` leaves the composer unfocused: a wizard closing one
   * step's dialog while it still awaits work before the next must not hand the
   * operator a live composer in between (flow 270). Default `true`.
   */
  close(opts?: { restoreFocus?: boolean }): void;
  setTab(id: string): void;
  addTab(tab: ModalTab, afterId?: string): void;
  removeTab(id: string): void;
  activeTab(): string;
};

export type ModalChrome = Pick<
  ShellChrome,
  "renderer" | "overlayActive" | "addOverlaySource" | "focusComposer" | "blurComposer" | "hideMenu" | "scroll"
> & {
  main?: Box;
  sidebar?: Box;
};

type KeypressEvent = {
  name: string;
  ctrl: boolean;
  meta: boolean;
  shift?: boolean;
  sequence: string;
  preventDefault: () => void;
  stopPropagation: () => void;
};

function onKeypress(r: Renderer, handler: (key: KeypressEvent) => void): () => void {
  r._internalKeyInput.onInternal("keypress", handler);
  return () => r._internalKeyInput.offInternal("keypress", handler);
}

const BACKDROP_ID = "modal-backdrop";
const PANEL_ID = "modal-panel";
/**
 * Alpha of the backdrop's fill, 0 (transparent) to 1 (opaque). Fully opaque so
 * underlying transcript text does not bleed into the modal margins (flow 269 AC1).
 */
export const BACKDROP_ALPHA = 1.0;

/**
 * The backdrop's fill: the theme's own background hex, fully opaque so the
 * transcript and sidebar do not bleed through around the panel. `RGBA` comes off
 * the runtime `otui` parameter, never a top-level `@opentui/core` import —
 * this module's own optional-dependency rule (see the file header).
 */
function backdropFillColor(otui: OpenTui): InstanceType<OpenTui["RGBA"]> {
  const color = otui.RGBA.fromHex(getTheme().bg);
  color.a = BACKDROP_ALPHA;
  return color;
}
/** Inset between the opaque backdrop edge and the bordered panel. */
export const MODAL_PANEL_MARGIN = 1;
/** Border (2) + horizontal padding (2). Subtract from the panel to wrap text. */
export const MODAL_PANEL_CHROME_X = 4;
/** Floor so a 24-row test TTY still fits; live shells occupy the ratio below. */
export const MODAL_PANEL_MIN_WIDTH = 72;
export const MODAL_PANEL_MIN_HEIGHT = 18;
/** The panel occupies this fraction of the terminal — not a fixed target size — so it stays a small box in the middle of a large terminal instead of one that fills it. */
export const MODAL_PANEL_SIZE_RATIO = 0.95;
/** Maximum height ratio of terminal rows for adaptive modals (AC7). */
export const MODAL_PANEL_MAX_HEIGHT_RATIO = 0.85;
/** Header + tab strip + footer + rounded border. */
export const MODAL_CHROME_ROWS = 5;
/** @deprecated Use resolveModalPanelSize; kept as the floor for footer-fit tests. */
export const MODAL_PANEL_WIDTH = MODAL_PANEL_MIN_WIDTH;
export const MODAL_PANEL_HEIGHT = MODAL_PANEL_MIN_HEIGHT;
/** Fallback wrap budget before the panel has a measured width. */
export const MODAL_PANEL_INNER_WIDTH = MODAL_PANEL_MIN_WIDTH - MODAL_PANEL_CHROME_X;

export function resolveModalPanelSize(
  cols: number,
  rows: number,
  contentRows?: number,
): { width: number; height: number } {
  const width = Math.max(MODAL_PANEL_MIN_WIDTH, Math.round(cols * MODAL_PANEL_SIZE_RATIO));
  if (contentRows !== undefined) {
    const maxHeight = Math.max(6, Math.round(rows * MODAL_PANEL_MAX_HEIGHT_RATIO));
    const needed = Math.max(6, contentRows + MODAL_CHROME_ROWS);
    return {
      width,
      height: Math.min(maxHeight, needed),
    };
  }
  return {
    width,
    height: Math.max(MODAL_PANEL_MIN_HEIGHT, Math.round(rows * MODAL_PANEL_SIZE_RATIO)),
  };
}

export function modalBodyRows(panelHeight: number): number {
  return Math.max(1, panelHeight - MODAL_CHROME_ROWS);
}
const CLOSE_HINT = "[x] esc";

/**
 * Columns the sidebar occupies before the first layout pass has measured it.
 * Imported from the module that owns the number, never copied: a fallback that
 * drifted from the column it stands in for would under-reserve the panel by
 * exactly the drift (PR #591 F-013).
 */

/**
 * Columns the panel may occupy (flow 269 AC2): the main column when the chrome
 * has one — the backdrop mounts there, so the panel never reaches the sidebar —
 * else the whole terminal. Before the first layout pass `main` measures 0, so
 * fall back to the terminal less the sidebar.
 */
export function resolveModalAvailableWidth(chrome: ModalChrome): number {
  const rWidth = chrome.renderer.width;
  const mainWidth = chrome.main?.width ?? 0;
  // Flow 468 AC13: a WIDENED sidebar can leave `main` narrower than the panel's floor
  // (68 beside 100 columns leaves 32). The dialog is then sized against the terminal and
  // its backdrop spans it (see `modalSpansTerminal`), instead of being squeezed.
  if (modalSpansTerminal(chrome)) {
    return rWidth;
  }
  if (mainWidth > 0) {
    return Math.min(rWidth, mainWidth);
  }
  if (chrome.sidebar !== undefined) {
    const sidebarWidth = chrome.sidebar.width > 0 ? chrome.sidebar.width : SIDEBAR_WIDTH;
    return Math.max(20, rWidth - sidebarWidth);
  }
  return rWidth;
}

/**
 * True when the sidebar has been widened past its default column AND the main
 * column that remains is narrower than the panel floor: the one case where the
 * flow 269 AC2 clamp to `main` would squeeze the dialog below `MODAL_PANEL_MIN_WIDTH`.
 * With the default sidebar the clamp is unchanged, however narrow the terminal.
 */
export function modalSpansTerminal(chrome: ModalChrome): boolean {
  const sidebar = chrome.sidebar;
  if (sidebar === undefined || !(sidebar.width > SIDEBAR_WIDTH)) {
    return false;
  }
  const rWidth = chrome.renderer.width;
  const mainWidth = chrome.main?.width && chrome.main.width > 0 ? chrome.main.width : rWidth - sidebar.width;
  return mainWidth < MODAL_PANEL_MIN_WIDTH && rWidth >= MODAL_PANEL_MIN_WIDTH;
}

/**
 * Rows the panel may occupy: the terminal less the shell frame's border rows
 * (`shell-frame.ts`), so a dialog never runs past the frame's bottom edge.
 */
export function modalAvailableRows(chrome: ModalChrome): number {
  return shellInnerRows(chrome.renderer.height, chrome.renderer.width);
}

export function resolveModalInnerWidth(availableWidth: number): number {
  return Math.max(20, availableWidth - MODAL_PANEL_CHROME_X);
}
const DEFAULT_FOOTER: readonly ModalFooterAction[] = [
  { key: "←/→", label: "tabs" },
  { key: "esc", label: "close" },
];

export function formatModalFooter(actions: readonly ModalFooterAction[]): string {
  return actions.map((action) => `${action.key} ${action.label}`).join(" · ");
}

// Closed modal nodes remain in choice hand-back chains, but must never take focus.
const modalHandBack = new WeakMap<object, Renderer["currentFocusedRenderable"]>();
export function modalFocusFallback(node: object): Renderer["currentFocusedRenderable"] {
  return modalHandBack.get(node) ?? null;
}
function focusIsLive(node: NonNullable<Renderer["currentFocusedRenderable"]>, root: unknown): boolean {
  let current: typeof node | null = node;
  while (current !== null) {
    if (current.isDestroyed || !current.visible) return false;
    if (current === root) return true;
    current = current.parent as typeof node | null;
  }
  return false;
}

type HostState = {
  otui: OpenTui;
  chrome: ModalChrome;
  backdrop: Box;
  panel: Box;
  header: Box;
  titleText: Text;
  closeText: Text;
  tabStrip: Box;
  scroll: ScrollBox;
  body: Box;
  footer: Box;
  footerText: Text;
  open: boolean;
  generation: number;
  tabs: ModalTab[];
  temporaryParents: Map<string, string>;
  active: string;
  tabCleanup: (() => void) | undefined;
  onClose: (() => void) | undefined;
  input: OpenModalInput | undefined;
  releaseOverlay: (() => void) | undefined;
  unsubKeys: (() => void) | undefined;
  savedScrollTop: number | undefined;
  savedFocus: Renderer["currentFocusedRenderable"];
  unsubTheme: () => void;
  /** The renderable the backdrop is currently a child of (`main`, or the root for a wide sidebar). */
  mountedAt: { add: (child: unknown) => number; remove: (child: never) => void };
};

const hosts = new WeakMap<Renderer, HostState>();

/**
 * Review finding: `ensureHost` registers an `onThemeChange` listener once per
 * renderer, but `hosts` being a `WeakMap` only lets the STATE object itself
 * be collected — `theme.ts`'s own `listeners` Set is a process-lifetime,
 * non-weak Set, so the listener closure (holding `state.backdrop`/
 * `state.panel`) keeps the whole renderer's modal boxes alive forever once
 * registered. Any caller that creates more than one renderer per process
 * (every OpenTUI test suite; a relaunched TUI shell within one process) must
 * call this when tearing its renderer down, or every later `applyThemeId()`
 * keeps writing onto boxes belonging to renderers nobody can reach anymore.
 */
export function destroyModalHost(renderer: Renderer): void {
  const state = hosts.get(renderer);
  if (state === undefined) return;
  state.unsubTheme();
  state.tabCleanup?.();
  state.tabCleanup = undefined;
}


/** Shared with `composer-choice.ts` — one renderable-tree containment walk, not two copies. */
export function containsNode(root: { getChildren: () => unknown[] }, node: unknown): boolean {
  if (root === node) {
    return true;
  }
  for (const child of root.getChildren()) {
    if (containsNode(child as { getChildren: () => unknown[] }, node)) {
      return true;
    }
  }
  return false;
}

/**
 * True while the modal on `renderer` is open and `node` is outside it: focusing `node` then would put the
 * keyboard on something the opaque backdrop hides. A composer-dock choice asks this before it hands the
 * keyboard back on close (`composer-choice.ts`), so a modal that opened meanwhile keeps it.
 */
export function modalHides(renderer: Renderer, node: unknown): boolean {
  const state = hosts.get(renderer);
  return state !== undefined && state.open && !containsNode(state.backdrop, node);
}

/**
 * True while the open modal's tab body takes every key itself (a hand-built secret field, see
 * {@link OpenModalInput.ownsKeys}). Text pasted at a dialog over such a modal may be meant for that field.
 */
export function modalOwnsKeys(renderer: Renderer): boolean {
  const state = hosts.get(renderer);
  return state !== undefined && state.open && state.input?.ownsKeys?.() === true;
}

function resolveInitialTab(tabs: readonly ModalTab[], initialTab: string | undefined): string {
  const first = tabs[0];
  if (first === undefined) {
    return "";
  }
  if (initialTab !== undefined && tabs.some((tab) => tab.id === initialTab)) {
    return initialTab;
  }
  return first.id;
}

/** Columns the body scroll box's vertical scrollbar takes from the tab body. */
export const MODAL_BODY_SCROLLBAR_COLS = 1;

function innerWidthOf(state: HostState): number {
  const panelWidth = state.panel.width;
  if (typeof panelWidth === "number" && panelWidth > MODAL_PANEL_CHROME_X) {
    return panelWidth - MODAL_PANEL_CHROME_X;
  }
  return resolveModalInnerWidth(state.chrome.renderer.width - MODAL_PANEL_MARGIN * 2);
}

function paintTabs(state: HostState): void {
  clearTranscriptChildren(state.tabStrip);
  if (state.input?.toolbar === true) return;
  const theme = getTheme();
  for (const [index, tab] of state.tabs.entries()) {
    const active = tab.id === state.active;
    const label = active ? `[${tab.label}]` : ` ${tab.label} `;
    const prefix = index === 0 ? "" : " ";
    state.tabStrip.add(
      new state.otui.TextRenderable(state.chrome.renderer, {
        id: `modal-tab-${tab.id}`,
        content: active
          ? state.otui.t`${prefix}${boldChunk(state.otui, label)}`
          : state.otui.t`${prefix}${dimChunk(state.otui, label)}`,
        fg: active ? theme.focus : theme.muted,
        onMouseDown: () => {
          if (!state.open || state.input === undefined || tab.id === state.active) {
            return;
          }
          mountTab(state, state.input, tab.id);
        },
      }),
    );
  }
}

function paintHeader(state: HostState, title: string): void {
  const maxTitle = Math.max(8, innerWidthOf(state) - CLOSE_HINT.length - 1);
  const shown = title.length > maxTitle ? `${title.slice(0, Math.max(1, maxTitle - 1))}…` : title;
  state.titleText.content = state.otui.t`${boldChunk(state.otui, shown)}`;
  state.closeText.content = state.otui.t`${dimChunk(state.otui, CLOSE_HINT)}`;
}

function paintFooter(state: HostState, actions: readonly ModalFooterAction[] | undefined): void {
  const items = actions !== undefined && actions.length > 0 ? actions : DEFAULT_FOOTER;
  state.footerText.content = state.otui.t`${dimChunk(state.otui, formatModalFooter(items))}`;
}

function unmountActiveTab(state: HostState): void {
  const cleanup = state.tabCleanup;
  state.tabCleanup = undefined;
  if (cleanup !== undefined) {
    cleanup();
  }
  clearTranscriptChildren(state.body);
  state.scroll.scrollTop = 0;
}

function mountTab(state: HostState, input: OpenModalInput, tabId: string): void {
  const target = state.tabs.find((tab) => tab.id === tabId);
  if (target === undefined) return;
  const previous = state.tabs.find((tab) => tab.id === state.active);
  unmountActiveTab(state);
  if (previous?.temporary && previous.id !== tabId) {
    state.tabs = state.tabs.filter((tab) => tab.id !== previous.id);
    state.temporaryParents.delete(previous.id);
  }
  state.active = tabId;
  paintTabs(state);
  if (input.footerFor !== undefined) {
    paintFooter(state, input.footerFor(tabId) ?? input.footer);
  }
  // Deterministic panel-body size from the renderer, NOT from the panel's own
  // width/height getters: OpenTUI's getters return the last LAYOUT value, so
  // at mount time (before the first layout pass) they still read the
  // creation-time floor (72x18) even though openModal already assigned the
  // resolved 95%-of-terminal size — tab bodies would see a stale 68x13
  // viewport instead of the real one (the /game board/prompt budget depends
  // on ctx.height and must not be sized from that floor).
  const availWidth = resolveModalAvailableWidth(state.chrome);
  const size = resolveModalPanelSize(availWidth, modalAvailableRows(state.chrome), input.contentRows);
  const panelWidth = Math.min(availWidth, size.width);
  const cleanup = (target.renderTab ?? input.renderTab)(tabId, state.body, {
    // The body sits in a scroll box whose scrollbar takes a column; a line
    // wrapped to the full inner width lost its last characters to it and the
    // renderer wrapped the rest onto a blank-looking extra row (flow 270).
    width: resolveModalInnerWidth(panelWidth) - MODAL_BODY_SCROLLBAR_COLS,
    height: modalBodyRows(size.height),
    ...(input.toolbar === true ? { toolbar: { controls: state.tabStrip, scroll: state.scroll } } : {}),
  });
  state.tabCleanup = typeof cleanup === "function" ? cleanup : undefined;
}

function closeHost(state: HostState, opts: { restoreFocus: boolean; runOnClose: boolean }): void {
  if (!state.open) {
    return;
  }
  unmountActiveTab(state);
  if (state.input?.toolbar === true) clearTranscriptChildren(state.tabStrip);
  state.open = false;
  state.input = undefined;
  state.backdrop.visible = false;
  const onClose = state.onClose;
  state.onClose = undefined;
  if (opts.restoreFocus) {
    const scroll = state.chrome.scroll;
    if (state.savedScrollTop !== undefined && scroll !== undefined) {
      scroll.scrollTop = state.savedScrollTop;
    }
    const r = state.chrome.renderer;
    const current = r.currentFocusedRenderable;
    // A newer surface owns its focus; otherwise return to the still-live holder. A focus left on a node that is
    // detached, hidden or destroyed is no surface at all: a choice that closed under the modal leaves its options
    // list focused until its nodes are destroyed a tick later, and treating that list as the owner left the shell
    // with no keyboard when the modal closed within that tick.
    if (current === null || containsNode(state.backdrop, current) || !focusIsLive(current, r.root)) {
      const previous = state.savedFocus;
      if (previous !== null && focusIsLive(previous, r.root)) previous.focus();
      else state.chrome.focusComposer();
    }
  }
  if (opts.runOnClose && onClose !== undefined) {
    onClose();
  }
}

function mountBackdrop(state: HostState, target: { add: (child: unknown) => number; remove: (child: never) => void }): void {
  if (state.mountedAt === target) {
    return;
  }
  state.mountedAt?.remove(state.backdrop as never);
  target.add(state.backdrop);
  state.mountedAt = target;
}

function ensureHost(otui: OpenTui, chrome: ModalChrome): HostState {
  const existing = hosts.get(chrome.renderer);
  if (existing !== undefined) {
    return existing;
  }
  const r = chrome.renderer;
  const backdrop = new otui.BoxRenderable(r, {
    id: BACKDROP_ID,
    position: "absolute",
    top: 0,
    left: 0,
    width: "100%",
    height: "100%",
    // A translucent FILL COLOR (the color's own alpha channel), never the
    // `opacity` prop: `opacity` composes onto every descendant (this box's
    // own docstring above records the transcript-bleed-through regression
    // that came from setting it on a modal ancestor), so `panel` — a real
    // child of this box, added below — would fade along with it. Baking
    // alpha into backgroundColor's RGBA instead only affects backdrop's own
    // painted pixels; `panel`'s unrelated `backgroundColor` (still a plain
    // opaque string) is untouched either way.
    backgroundColor: backdropFillColor(otui),
    zIndex: 100,
    flexDirection: "column",
    justifyContent: "center",
    alignItems: "center",
    visible: false,
  });
  // Fixed (not flex-filling) size: `openModal` imperatively sets width/height
  // to `resolveModalPanelSize`'s result every time it opens, so the panel
  // occupies 95% of the terminal and floors at 72x18 for a tiny terminal,
  // rather than a plain `flexGrow`/`"100%"` here, which would fill the
  // backdrop and win on the next layout pass regardless of what was assigned
  // (and would butt the panel right up against the screen edge with no
  // visible backdrop margin).
  const panel = new otui.BoxRenderable(r, {
    id: PANEL_ID,
    width: MODAL_PANEL_WIDTH,
    height: MODAL_PANEL_HEIGHT,
    flexShrink: 0,
    flexGrow: 0,
    flexDirection: "column",
    borderStyle: "rounded",
    border: true,
    borderColor: getTheme().border,
    backgroundColor: getTheme().panel,
    paddingLeft: 1,
    paddingRight: 1,
    zIndex: 101,
  });
  const header = new otui.BoxRenderable(r, {
    id: "modal-header",
    width: "100%",
    height: 1,
    flexShrink: 0,
    flexDirection: "row",
    justifyContent: "space-between",
  });
  const titleText = new otui.TextRenderable(r, {
    id: "modal-title",
    content: "",
    flexGrow: 1,
    fg: getTheme().text,
  });
  const closeText = new otui.TextRenderable(r, {
    id: "modal-close",
    content: "",
    flexShrink: 0,
    fg: getTheme().muted,
    onMouseDown: () => {
      const current = hosts.get(r);
      if (current !== undefined && current.open) {
        closeHost(current, { restoreFocus: true, runOnClose: true });
      }
    },
  });
  header.add(titleText);
  header.add(closeText);
  const tabStrip = new otui.BoxRenderable(r, {
    id: "modal-tab-strip",
    flexShrink: 0,
    width: "100%",
    height: 1,
    flexDirection: "row",
    focusable: true,
  });
  const scroll = new otui.ScrollBoxRenderable(r, {
    id: "modal-body-scroll",
    width: "100%",
    flexGrow: 1,
    minHeight: 0,
    scrollY: true,
    contentOptions: { flexDirection: "column" },
  });
  const body = scroll.content;
  body.id = "modal-body";
  const footer = new otui.BoxRenderable(r, {
    id: "modal-footer",
    width: "100%",
    height: 1,
    flexShrink: 0,
    flexDirection: "row",
  });
  const footerText = new otui.TextRenderable(r, {
    id: "modal-footer-text",
    content: "",
    fg: getTheme().text,
  });
  footer.add(footerText);
  panel.add(header);
  panel.add(tabStrip);
  panel.add(scroll);
  panel.add(footer);
  backdrop.add(panel);
  // The host is created once per renderer and reused, so its mount point is
  // fixed by the first `openModal`: the shell chrome's `main` column when it has
  // one (the sidebar stays visible, AC2), the renderer root otherwise.
  const mountTarget = chrome.main ?? r.root;
  mountTarget.add(backdrop);

  const state: HostState = {
    otui,
    chrome,
    backdrop,
    panel,
    header,
    titleText,
    closeText,
    tabStrip,
    scroll,
    body,
    footer,
    footerText,
    open: false,
    generation: 0,
    tabs: [],
    temporaryParents: new Map(),
    active: "",
    tabCleanup: undefined,
    onClose: undefined,
    input: undefined,
    releaseOverlay: undefined,
    unsubKeys: undefined,
    savedScrollTop: undefined,
    savedFocus: null,
    unsubTheme: () => {},
    mountedAt: mountTarget,
  };

  state.releaseOverlay = chrome.addOverlaySource(() => state.open, { kind: "modal" });
  state.unsubKeys = onKeypress(r, (key) => {
    if (!state.open || state.input === undefined) {
      return;
    }
    if (state.input.ownsKeys?.() === true) {
      return;
    }
    if (key.name === "escape") {
      const parent = state.temporaryParents.get(state.active);
      if (parent !== undefined && state.tabs.some((tab) => tab.id === parent)) {
        mountTab(state, state.input, parent);
      } else {
        closeHost(state, { restoreFocus: true, runOnClose: true });
      }
      key.preventDefault();
      key.stopPropagation();
      return;
    }
    // Flow 364: a tab body in the middle of typed input (the governance
    // modal's flow-id confirmation) takes every key but Escape, so `x`, the
    // arrows, Tab and the digit tab-jumps below never reach the host.
    if (state.input.claimKey?.(key) === true) {
      key.preventDefault();
      key.stopPropagation();
      return;
    }
    const focused = r.currentFocusedRenderable;
    const inBody = focused !== null && ((state.input.toolbar === true && containsNode(state.tabStrip, focused))
      || containsNode(state.scroll, focused));
    if ((key.name === "x" || key.sequence === "x") && !inBody) {
      closeHost(state, { restoreFocus: true, runOnClose: true });
      key.preventDefault();
      key.stopPropagation();
      return;
    }
    const idx = state.tabs.findIndex((tab) => tab.id === state.active);
    const onStrip = focused !== null && containsNode(state.tabStrip, focused);
    // The arrows can be claimed by the tab body (review buttons) BEFORE the
    // tab-switch below; tab/shift+tab remain modal-host's own switch.
    const claimArrow = (direction: "left" | "right"): boolean =>
      state.input?.onArrowKeys?.(key, direction) === true;
    if (key.name === "left" && claimArrow("left")) {
      return;
    }
    if (key.name === "right" && claimArrow("right")) {
      return;
    }
    // A single tab has nowhere to switch to, so the arrows stay with the body:
    // a text field in a wizard step needs them to move its cursor (flow 270).
    if (state.tabs.length < 2 && (key.name === "left" || key.name === "right")) {
      return;
    }
    if (key.name === "left" || (onStrip && key.name === "tab" && key.shift === true)) {
      const prev = idx > 0 ? state.tabs[idx - 1] : undefined;
      if (prev !== undefined) {
        mountTab(state, state.input, prev.id);
      }
      key.preventDefault();
      key.stopPropagation();
      return;
    }
    if (key.name === "right" || (onStrip && key.name === "tab")) {
      const next = state.tabs[idx + 1];
      if (next !== undefined) {
        mountTab(state, state.input, next.id);
      }
      key.preventDefault();
      key.stopPropagation();
      return;
    }
    // MT-5: 1…9 jump only when the tab body is not capturing digits.
    // Review finding: this used to re-check `state.body` instead of reusing
    // `inBody` (computed above from `state.scroll`, the same container the
    // x-close guard uses) — when focus lands on `state.scroll` itself rather
    // than a descendant of `state.body`, the two checks disagreed: x-close
    // correctly treated it as "in body" but this one didn't, so a stray
    // digit keypress jumped tabs instead of being absorbed by the scroll box.
    // A single tab has nothing to jump to, so digits stay with the body: the external-diff
    // apply prompt needs every hex digit of the hash prefix, "1" included.
    if (inBody || state.tabs.length < 2) {
      return;
    }
    const digit = key.sequence.length === 1 ? key.sequence : key.name;
    if (digit.length === 1 && digit >= "1" && digit <= "9") {
      const jump = state.tabs[Number(digit) - 1];
      if (jump !== undefined) {
        mountTab(state, state.input, jump.id);
        key.preventDefault();
        key.stopPropagation();
      }
    }
  });

  hosts.set(r, state);
  state.unsubTheme = onThemeChange((theme) => {
    state.backdrop.backgroundColor = theme.bg;
    state.panel.backgroundColor = theme.panel;
    state.panel.borderColor = theme.border;
    state.titleText.fg = theme.text;
    state.closeText.fg = theme.muted;
    state.footerText.fg = theme.text;
    paintTabs(state);
    // PR #669 review, LOW: this used to recolour only the CHROME (backdrop,
    // panel, header, tab strip, footer) — every consumer's own BODY content
    // (`renderTab`'s own `TextRenderable`s, built with whatever theme chunk
    // helper was current at mount time) kept the OLD theme's colours until
    // something else caused that tab to remount. Re-running the active tab's
    // own `renderTab` is the general fix: every modal-host consumer already
    // hands `renderTab` a callback that reads `getTheme()` fresh each time it
    // runs (the same call `mountTab` already makes on an ordinary tab
    // switch), so replaying it repaints the body in the new theme without
    // modal-host needing to know anything about what any one consumer drew.
    // Only while genuinely open — a closed host's body is already torn down
    // and its `state.input` may be stale from a PRIOR open.
    if (state.open && state.input !== undefined) {
      mountTab(state, state.input, state.active);
    }
  });
  return state;
}

function makeHandle(state: HostState, generation: number): ModalHandle {
  return {
    close(opts?: { restoreFocus?: boolean }): void {
      if (state.generation !== generation) {
        return;
      }
      closeHost(state, { restoreFocus: opts?.restoreFocus ?? true, runOnClose: true });
    },
    setTab(id: string): void {
      if (state.generation !== generation || !state.open || state.input === undefined) {
        return;
      }
      if (!state.tabs.some((tab) => tab.id === id) || id === state.active) {
        return;
      }
      mountTab(state, state.input, id);
    },
    addTab(tab: ModalTab, afterId?: string): void {
      if (state.generation !== generation || !state.open || state.input === undefined) return;
      if (state.tabs.some((entry) => entry.id === tab.id)) return;
      const parent = afterId ?? state.temporaryParents.get(state.active) ?? state.active;
      const index = state.tabs.findIndex((entry) => entry.id === parent && !entry.temporary);
      if (index < 0) return;
      state.tabs.splice(index + 1, 0, { ...tab });
      if (tab.temporary) state.temporaryParents.set(tab.id, parent);
      mountTab(state, state.input, tab.id);
      state.chrome.renderer.requestRender();
    },
    removeTab(id: string): void {
      if (state.generation !== generation || !state.open || state.input === undefined) return;
      // Permanent source tabs belong to the modal, not to the drill-down caller.
      const tab = state.tabs.find((entry) => entry.id === id);
      if (!tab?.temporary) return;
      if (state.active === id) {
        const parent = state.temporaryParents.get(id);
        if (parent === undefined) return;
        mountTab(state, state.input, parent);
      } else {
        state.tabs = state.tabs.filter((entry) => entry.id !== id);
        state.temporaryParents.delete(id);
        paintTabs(state);
      }
      state.chrome.renderer.requestRender();
    },
    activeTab(): string {
      return state.active;
    },
  };
}

/**
 * Open (or replace) the single modal host on `chrome.renderer`.
 * Missing OpenTUI / chrome / tabs is a typed no-op so readline stays unchanged.
 */
export function openModal(
  otui: OpenTui | undefined,
  chrome: ModalChrome | undefined,
  input: OpenModalInput,
): ModalHandle | undefined {
  if (otui === undefined || chrome === undefined || input.tabs.length < 1) {
    return undefined;
  }

  const state = ensureHost(otui, chrome);
  const availWidth = resolveModalAvailableWidth(chrome);
  const size = resolveModalPanelSize(availWidth, modalAvailableRows(chrome), input.contentRows);
  state.panel.width = Math.min(availWidth, size.width);
  state.panel.height = size.height;
  // The backdrop lives in `main` (the sidebar stays visible, flow 269 AC2). When the dialog is
  // sized against the terminal it is moved to the renderer root instead: a child of `main` is
  // drawn under the sidebar however high its zIndex, and would be clipped at `main`'s edge.
  mountBackdrop(state, modalSpansTerminal(chrome) ? chrome.renderer.root : (chrome.main ?? chrome.renderer.root));

  if (state.open) {
    unmountActiveTab(state);
    const previousClose = state.onClose;
    state.onClose = undefined;
    previousClose?.();
  } else {
    state.savedFocus = chrome.renderer.currentFocusedRenderable;
    modalHandBack.set(state.tabStrip, state.savedFocus);
    state.savedScrollTop = chrome.scroll.scrollTop;
    chrome.hideMenu();
    chrome.blurComposer();
    state.backdrop.visible = true;
    state.open = true;
  }

  state.generation += 1;
  const generation = state.generation;
  state.input = input;
  state.tabs = input.tabs.map((tab) => ({ ...tab }));
  state.temporaryParents.clear();
  state.onClose = input.onClose;
  paintHeader(state, input.title);
  paintFooter(state, input.footer);
  mountTab(state, input, resolveInitialTab(input.tabs, input.initialTab));
  const focused = chrome.renderer.currentFocusedRenderable;
  if (focused === null || (!containsNode(state.scroll, focused)
    && !(input.toolbar === true && containsNode(state.tabStrip, focused)))) {
    state.tabStrip.focus();
  }
  // A modal opened from a promise continuation — the next wizard step after
  // Esc on the previous one closed it — lands while the renderer is still
  // handling that keypress, and the redraw it asks for is dropped: the dialog
  // was open, focused and invisible until some unrelated redraw (flow 270).
  // Ask again on the next tick, which also covers a caller that fills the body
  // right after this returns.
  const r = chrome.renderer;
  setTimeout(() => {
    if (state.generation === generation && state.open) {
      r.requestRender();
    }
  }, 0);
  return makeHandle(state, generation);
}

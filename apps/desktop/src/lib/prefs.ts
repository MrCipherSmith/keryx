// Per-viewer UI preferences in localStorage (theme, appearance, send key, sidebar).
// Conveniences only: everything works with storage unavailable.

import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "../platform/backend";

export type UiFont = "system" | "rounded" | "serif" | "mono";
export type CodeFont = "sf-mono" | "menlo" | "monaco" | "courier";
export type TextSize = "small" | "default" | "large" | "larger";
export type ChatWidth = "narrow" | "wide" | "full";
type AppearanceMode = "light" | "dark";

/** A selectable color theme; its colors live in styles/themes.css under `data-palette`. */
export interface PaletteInfo {
  id: string;
  label: string;
  group: "light" | "dark" | "black";
  canvas: string;
  surface: string;
  accent: string;
}

export const PALETTES = [
  { id: "light-sky", label: "Sky", group: "light", canvas: "#edf3fa", surface: "#fbfdff", accent: "#235a9d" },
  { id: "light-linen", label: "Linen", group: "light", canvas: "#f5eee2", surface: "#fffcf5", accent: "#895225" },
  { id: "light-rose", label: "Rose", group: "light", canvas: "#f7edf1", surface: "#fffafd", accent: "#8b3f65" },
  { id: "dark-navy", label: "Navy", group: "dark", canvas: "#20252b", surface: "#292f36", accent: "#a4caff" },
  { id: "dark-ember", label: "Ember", group: "dark", canvas: "#201b1b", surface: "#2b2424", accent: "#ff8f82" },
  { id: "dark-paper", label: "Paper", group: "dark", canvas: "#211c18", surface: "#2d251e", accent: "#f6b39b" },
  { id: "dark-petrol", label: "Petrol", group: "dark", canvas: "#132725", surface: "#1e3330", accent: "#91d9cc" },
  { id: "dark-wine", label: "Wine", group: "dark", canvas: "#271e27", surface: "#352733", accent: "#f2b1c9" },
  { id: "black-mono", label: "Mono", group: "black", canvas: "#000000", surface: "#0f0f0f", accent: "#f5f5f5" },
  { id: "black-navy", label: "Navy", group: "black", canvas: "#000000", surface: "#0a0d12", accent: "#a4caff" },
  { id: "black-petrol", label: "Petrol", group: "black", canvas: "#000000", surface: "#0a1110", accent: "#91d9cc" },
  { id: "black-wine", label: "Wine", group: "black", canvas: "#000000", surface: "#120c11", accent: "#f2b1c9" },
  { id: "black-ember", label: "Ember", group: "black", canvas: "#000000", surface: "#110b0b", accent: "#ff8f82" },
] as const satisfies readonly PaletteInfo[];

export type PaletteId = "default" | (typeof PALETTES)[number]["id"];

export interface Prefs {
  theme: "system" | AppearanceMode;
  lightPalette: PaletteId;
  darkPalette: PaletteId;
  /** Font of the interface and the conversation. */
  font: UiFont;
  /** Font of code, commands and tool output. */
  codeFont: CodeFont;
  textSize: TextSize;
  /** How wide the conversation and composer run. */
  chatWidth: ChatWidth;
  sendKey: "enter" | "mod-enter";
  sessionSidebar: boolean;
  /** The session sidebar's chosen width in pixels; shown at most a fifth of the window. */
  sessionSidebarWidth: number;
  /** Session sidebar groups the user folded ("Pinned", "Today", a month…). */
  collapsedGroups: string[];
  /** The right side panel's open group, or null when it is closed (navigation Stage 3). */
  sidePanel: SideGroup | null;
  /** Last chosen sub-tab per group. */
  sidePanelSub: Partial<SideSub>;
  /** The side panel's width in pixels. */
  sidePanelWidth: number;
  /** The chat's width in pixels while a document is in the centre (`documentLayout`). */
  documentChatWidth: number;
  /** Folded section ids in the GitHub group (Stage 4), each one of `GITHUB_SECTIONS`; kept here so Stage 3 prefs match §5.1. */
  githubCollapsedSections: string[];
  /** Per session: the user's choice to show (true) or fold (false) its subagents in the sidebar; absent = automatic. */
  subagentTree: Record<string, boolean>;
  /** Read each finished reply aloud (needs Kesha Voice Kit; the composer's speaker button). */
  speakReplies: boolean;
  /** The Kesha voice for Russian text (`ru-giga-m01`…); empty: Kesha's default. */
  speechVoiceRu: string;
  /** The Kesha voice for any other text (`en-am_michael`…); empty: Kesha picks by the text's language. */
  speechVoiceOther: string;
  /** Speaking rate for replies read aloud, 0.5–2.0 (1 is Kesha's own). */
  speechRate: number;
  /** How long a pause ends a dictated phrase, in milliseconds (1000 is Kesha's own). */
  dictationPauseMs: number;
}

/** Kesha's speaking-rate range, and the pause lengths a dictation accepts. */
export const SPEECH_RATE_MIN = 0.5;
export const SPEECH_RATE_MAX = 2;
export const DICTATION_PAUSE_MIN = 300;
export const DICTATION_PAUSE_MAX = 5000;
const VOICE_ID = /^[a-z][a-z0-9_.-]*-[a-z0-9_.-]+$/i;

/** A top-level side panel group on the vertical strip (GitHub lands in Stage 4). */
export type SideGroup = "session" | "code" | "terminal" | "browser" | "folios" | "github";
export type SideSub = {
  session: "overview" | "agents" | "tasks" | "schedules";
  code: "changes" | "files";
  github: "pulls" | "issues";
};
export type SideSubOf<G extends SideGroup> = G extends keyof SideSub ? SideSub[G] : never;

export const SIDE_GROUPS: readonly SideGroup[] = ["session", "code", "terminal", "browser", "folios", "github"];
const SIDE_GROUP_SET: ReadonlySet<string> = new Set(SIDE_GROUPS);
const SESSION_SUBS: ReadonlySet<string> = new Set(["overview", "agents", "tasks", "schedules"]);
const CODE_SUBS: ReadonlySet<string> = new Set(["changes", "files"]);
const GITHUB_SUBS: ReadonlySet<string> = new Set(["pulls", "issues"]);
const DEFAULT_SIDE_SUB: SideSub = { session: "overview", code: "changes", github: "pulls" };

/**
 * The GitHub group's list sections (§7.6) as `<sub-tab>:<section>`: Pull requests — waiting on you, yours, others;
 * Issues — assigned to you, others. `githubCollapsedSections` holds only these.
 */
export const GITHUB_SECTIONS = ["pulls:waiting", "pulls:yours", "pulls:others", "issues:assigned", "issues:others"] as const;
export type GitHubSection = (typeof GITHUB_SECTIONS)[number];
const GITHUB_SECTION_SET: ReadonlySet<string> = new Set(GITHUB_SECTIONS);
const DEFAULT_GITHUB_COLLAPSED: GitHubSection[] = ["pulls:others", "issues:others"];

export const SIDE_PANEL_MIN = 320;
export const SIDE_PANEL_MAX = 1200;
/** The narrowest the chat column gets while the side panel is open. */
export const CHAT_MIN = 480;
/** The side panel's share of the window, at most. */
export const SIDE_PANEL_SHARE = 0.6;
/** Below this the side panel is too narrow to use. */
const SIDE_PANEL_FLOOR = 240;
/** The project rail's width (`--rail-w`). */
const RAIL_W = 60;
/** The side group strip's width (`--side-group-rail-w`). */
const SIDE_GROUP_RAIL_W = 44;

/** The width left for the side panel once the chat column has its minimum. */
function besideChat(windowWidth: number, sidebarWidth: number): number {
  return windowWidth - RAIL_W - SIDE_GROUP_RAIL_W - sidebarWidth - CHAT_MIN;
}

/** Whether the side panel lies over the chat instead of beside it: the window has no room for both. */
export function sidePanelOverlays(windowWidth: number, sidebarWidth = 0): boolean {
  return Number.isFinite(windowWidth) && windowWidth > 0 && besideChat(windowWidth, sidebarWidth) < SIDE_PANEL_MIN;
}

/**
 * The side panel's width in a window `windowWidth` wide, from the stored width: at most 60% of the
 * window, and never so wide that the chat column (next to the session sidebar, `sidebarWidth` when
 * it shows) gets narrower than `CHAT_MIN`. A panel that lies over the chat (`sidePanelOverlays`) takes no width from it.
 */
export function fitSidePanelWidth(stored: number, windowWidth: number, sidebarWidth = 0): number {
  const wanted = Number.isFinite(stored) ? Math.min(SIDE_PANEL_MAX, Math.max(SIDE_PANEL_MIN, stored)) : SIDE_PANEL_MIN;
  if (!Number.isFinite(windowWidth) || windowWidth <= 0) return Math.round(wanted);
  const room = Math.min(
    Math.floor(windowWidth * SIDE_PANEL_SHARE),
    sidePanelOverlays(windowWidth, sidebarWidth) ? windowWidth - RAIL_W - SIDE_GROUP_RAIL_W : besideChat(windowWidth, sidebarWidth),
  );
  return Math.round(Math.max(SIDE_PANEL_FLOOR, Math.min(wanted, room)));
}
/** Beside a document the chat may be narrower than `CHAT_MIN`: the document is what is read. */
export const DOCUMENT_CHAT_MIN = 380;
const DOCUMENT_MIN = 420;

/**
 * The work area while a document is in the centre: sessions, document, chat. `left` is where the document starts after
 * the project rail (the docked session sidebar's drawn width), `chat` the chat column's width, `chatMax` its limit.
 * Undefined when the window has no room for both; the document then opens as any side panel does.
 */
export function documentLayout(windowWidth: number, sidebarWidth: number, storedChat: number): { left: number; chat: number; chatMax: number } | undefined {
  // `.session-view.with-sidebar` in styles.css draws the sidebar at clamp(200px, width, 20vw).
  const left = sidebarWidth === 0 ? 0 : Math.max(200, Math.min(sidebarWidth, windowWidth * 0.2));
  const room = Math.floor(windowWidth - RAIL_W - SIDE_GROUP_RAIL_W - left);
  const chatMax = room - DOCUMENT_MIN;
  if (!(chatMax >= DOCUMENT_CHAT_MIN)) return undefined;
  return { left, chat: Math.round(Math.min(chatMax, Math.max(DOCUMENT_CHAT_MIN, storedChat))), chatMax };
}
export const SESSION_SIDEBAR_MIN = 200;
export const SESSION_SIDEBAR_MAX = 560;

const KEY = "keryx.prefs.v1";
const DEFAULTS: Prefs = {
  theme: "system",
  lightPalette: "default",
  darkPalette: "default",
  font: "system",
  codeFont: "sf-mono",
  textSize: "default",
  chatWidth: "wide",
  sendKey: "enter",
  sessionSidebar: true,
  sessionSidebarWidth: 248,
  collapsedGroups: [],
  sidePanel: null,
  sidePanelSub: { ...DEFAULT_SIDE_SUB },
  sidePanelWidth: 520,
  documentChatWidth: 440,
  githubCollapsedSections: [...DEFAULT_GITHUB_COLLAPSED],
  subagentTree: {},
  speakReplies: false,
  speechVoiceRu: "",
  speechVoiceOther: "",
  speechRate: 1,
  dictationPauseMs: 1000,
};

/** Map a pre-Stage-3 `sidePanel` tab (or legacy `infoPanel`) onto a group and optional sub-tab. */
function migrateSidePanel(
  sidePanel: unknown,
  infoPanel: unknown,
): { group: SideGroup | null; sub?: Partial<SideSub> } {
  if (typeof sidePanel === "string" && SIDE_GROUP_SET.has(sidePanel)) {
    return { group: sidePanel as SideGroup };
  }
  switch (sidePanel) {
    case "changes":
      return { group: "code", sub: { code: "changes" } };
    case "files":
      return { group: "code", sub: { code: "files" } };
    case "activity":
      return { group: "session", sub: { session: "agents" } };
    case "info":
      return { group: "session", sub: { session: "overview" } };
    default:
      if (infoPanel === true) return { group: "session", sub: { session: "overview" } };
      return { group: null };
  }
}

function parseSidePanelSub(raw: unknown): Partial<SideSub> {
  const out: Partial<SideSub> = { ...DEFAULT_SIDE_SUB };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const o = raw as Record<string, unknown>;
  if (typeof o.session === "string" && SESSION_SUBS.has(o.session)) out.session = o.session as SideSub["session"];
  if (typeof o.code === "string" && CODE_SUBS.has(o.code)) out.code = o.code as SideSub["code"];
  if (typeof o.github === "string" && GITHUB_SUBS.has(o.github)) out.github = o.github as SideSub["github"];
  return out;
}

export const UI_FONTS: Record<UiFont, string> = {
  system: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", system-ui, sans-serif',
  rounded: 'ui-rounded, "SF Pro Rounded", -apple-system, system-ui, sans-serif',
  serif: 'ui-serif, "New York", Charter, Georgia, serif',
  mono: 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace',
};

export const CODE_FONTS: Record<CodeFont, string> = {
  "sf-mono": 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace',
  menlo: "Menlo, ui-monospace, monospace",
  monaco: "Monaco, ui-monospace, monospace",
  courier: '"Courier New", Courier, ui-monospace, monospace',
};

export const TEXT_SCALES: Record<TextSize, number> = { small: 0.92, default: 1, large: 1.1, larger: 1.22 };

/** The conversation's measure; "full" runs edge to edge with the usual gutters. */
export const CHAT_WIDTHS: Record<ChatWidth, string> = { narrow: "72ch", wide: "920px", full: "100vw" };

function valid<T extends string>(value: unknown, table: Record<T, unknown>, fallback: T): T {
  return typeof value === "string" && value in table ? (value as T) : fallback;
}

function validPalette(id: unknown, mode: AppearanceMode): PaletteId {
  const palette = PALETTES.find((p) => p.id === id);
  return palette && (palette.group === "light") === (mode === "light") ? palette.id : "default";
}

/** The preferences a stored JSON text holds, with every missing or unknown value at its default. */
export function parsePrefs(raw: string | null): Prefs {
  try {
    const stored = raw ? (JSON.parse(raw) as Partial<Prefs>) : {};
    const { infoPanel, activityWidth: _w, palette, ...known } =
      stored as Partial<Prefs> & { infoPanel?: unknown; activityWidth?: unknown; palette?: unknown };
    const merged = { ...DEFAULTS, ...known };
    const migrated = migrateSidePanel(merged.sidePanel, infoPanel);
    const sidePanelSub = {
      ...parseSidePanelSub(merged.sidePanelSub),
      ...migrated.sub,
    };
    // A value an older or newer build wrote that this one does not know falls back to the default.
    return {
      ...merged,
      theme: merged.theme === "light" || merged.theme === "dark" ? merged.theme : "system",
      lightPalette: validPalette(merged.lightPalette, "light"),
      darkPalette: validPalette(known.darkPalette ?? palette, "dark"),
      font: valid(merged.font, UI_FONTS, DEFAULTS.font),
      codeFont: valid(merged.codeFont, CODE_FONTS, DEFAULTS.codeFont),
      textSize: valid(merged.textSize, TEXT_SCALES, DEFAULTS.textSize),
      chatWidth: valid(merged.chatWidth, CHAT_WIDTHS, DEFAULTS.chatWidth),
      collapsedGroups: Array.isArray(merged.collapsedGroups) ? merged.collapsedGroups.filter((g) => typeof g === "string") : [],
      sidePanel: migrated.group,
      sidePanelSub,
      sidePanelWidth:
        typeof merged.sidePanelWidth === "number" && Number.isFinite(merged.sidePanelWidth)
          ? Math.min(SIDE_PANEL_MAX, Math.max(SIDE_PANEL_MIN, merged.sidePanelWidth))
          : DEFAULTS.sidePanelWidth,
      documentChatWidth:
        typeof merged.documentChatWidth === "number" && Number.isFinite(merged.documentChatWidth) ? merged.documentChatWidth : DEFAULTS.documentChatWidth,
      // §5.1: a section id this build does not know (an older or newer build's, or junk) is dropped.
      githubCollapsedSections: Array.isArray(merged.githubCollapsedSections)
        ? merged.githubCollapsedSections.filter((s): s is string => typeof s === "string" && GITHUB_SECTION_SET.has(s))
        : [...DEFAULT_GITHUB_COLLAPSED],
      sessionSidebarWidth:
        typeof merged.sessionSidebarWidth === "number" && Number.isFinite(merged.sessionSidebarWidth)
          ? Math.min(SESSION_SIDEBAR_MAX, Math.max(SESSION_SIDEBAR_MIN, merged.sessionSidebarWidth))
          : DEFAULTS.sessionSidebarWidth,
      subagentTree:
        merged.subagentTree && typeof merged.subagentTree === "object" && !Array.isArray(merged.subagentTree)
          ? Object.fromEntries(Object.entries(merged.subagentTree).filter(([, v]) => typeof v === "boolean"))
          : {},
      speakReplies: merged.speakReplies === true,
      speechVoiceRu: typeof merged.speechVoiceRu === "string" && VOICE_ID.test(merged.speechVoiceRu) ? merged.speechVoiceRu : "",
      speechVoiceOther: typeof merged.speechVoiceOther === "string" && VOICE_ID.test(merged.speechVoiceOther) ? merged.speechVoiceOther : "",
      speechRate:
        typeof merged.speechRate === "number" && Number.isFinite(merged.speechRate)
          ? Math.min(SPEECH_RATE_MAX, Math.max(SPEECH_RATE_MIN, merged.speechRate))
          : DEFAULTS.speechRate,
      dictationPauseMs:
        typeof merged.dictationPauseMs === "number" && Number.isFinite(merged.dictationPauseMs)
          ? Math.round(Math.min(DICTATION_PAUSE_MAX, Math.max(DICTATION_PAUSE_MIN, merged.dictationPauseMs)))
          : DEFAULTS.dictationPauseMs,
    };
  } catch {
    return DEFAULTS;
  }
}

function readStored(): string | null | undefined {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return undefined;
  }
}

const APPEARANCE_KEYS = ["theme", "lightPalette", "darkPalette", "font", "codeFont", "textSize", "chatWidth"] as const;

let stored = readStored();
let current = parsePrefs(stored ?? null);

/** Project windows share appearance; a change in another window leaves this one's panels alone. */
function withStoredAppearance(): Prefs {
  const raw = readStored();
  if (raw === undefined || raw === stored) return current;
  stored = raw;
  const saved = parsePrefs(raw);
  if (APPEARANCE_KEYS.every(key => current[key] === saved[key])) return current;
  return { ...current, ...Object.fromEntries(APPEARANCE_KEYS.map(key => [key, saved[key]])) };
}
const subs = new Set<() => void>();

/** The current preferences, outside React (event handlers registered once). */
export function getPrefs(): Prefs {
  return current;
}

export function setPrefs(patch: Partial<Prefs>): void {
  // Pick up a peer's palette even when a local button is pressed before its storage event arrives.
  current = { ...withStoredAppearance(), ...patch };
  try {
    const raw = JSON.stringify(current);
    localStorage.setItem(KEY, raw);
    stored = raw;
  } catch {
    /* storage unavailable: keep in memory */
  }
  applyTheme();
  subs.forEach((s) => s());
}

export function usePrefs(): Prefs {
  return useSyncExternalStore(
    (cb) => {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    () => current,
  );
}

function systemAppearanceQuery() {
  return typeof window === "undefined" ? undefined : window.matchMedia?.("(prefers-color-scheme: dark)");
}

function systemAppearance(): AppearanceMode {
  return systemAppearanceQuery()?.matches ? "dark" : "light";
}

function subscribeSystemAppearance(listener: () => void): () => void {
  const query = systemAppearanceQuery();
  query?.addEventListener("change", listener);
  return () => query?.removeEventListener("change", listener);
}

export function useAppearanceMode(theme: Prefs["theme"]): AppearanceMode {
  const system = useSyncExternalStore(subscribeSystemAppearance, systemAppearance);
  return theme === "system" ? system : theme;
}

/** Apply appearance changes to already-open project views, including one returning from the background. */
export function watchAppearance(): () => void {
  const refresh = () => {
    const next = withStoredAppearance();
    if (next === current) return;
    current = next;
    applyTheme();
    subs.forEach(listener => listener());
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) refresh();
  };
  const offSystem = subscribeSystemAppearance(applyTheme);
  window.addEventListener("storage", onStorage);
  window.addEventListener("focus", refresh);
  refresh();
  applyTheme();
  return () => {
    offSystem();
    window.removeEventListener("storage", onStorage);
    window.removeEventListener("focus", refresh);
  };
}

let nativeTheme: Prefs["theme"] | undefined;

/**
 * Gives the app itself the chosen theme. A folio is a page of its own: it sees only
 * `prefers-color-scheme`, which follows the app's appearance and not `data-theme`.
 */
function applyNativeTheme(): void {
  if (!isTauri() || nativeTheme === current.theme) return;
  const theme = (nativeTheme = current.theme);
  invoke("plugin:app|set_app_theme", { theme: theme === "system" ? null : theme }).catch(() => {
    // The window keeps its own theme; the next change tries again.
    if (nativeTheme === theme) nativeTheme = undefined;
  });
}

/** Theme and appearance onto the root element: `data-theme` and the font, size and width tokens. */
export function applyTheme(): void {
  applyNativeTheme();
  const root = document.documentElement;
  const mode = current.theme === "system" ? systemAppearance() : current.theme;
  const palette = mode === "light" ? current.lightPalette : current.darkPalette;
  root.setAttribute("data-theme", mode);
  if (palette === "default") root.removeAttribute("data-palette");
  else root.setAttribute("data-palette", palette);
  root.style.setProperty("--font", UI_FONTS[current.font]);
  root.style.setProperty("--mono", CODE_FONTS[current.codeFont]);
  root.style.setProperty("--text-scale", String(TEXT_SCALES[current.textSize]));
  root.style.setProperty("--measure", CHAT_WIDTHS[current.chatWidth]);
}

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
export const MOD = isMac ? "⌘" : "Ctrl+";

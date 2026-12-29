// Typed wrappers over the side panel's host commands (D-13): terminal tabs and browser tabs.

import { invoke, isTauri, listen, type Unlisten } from "./backend";

export interface PtyTab {
  sessionId?: string | null;
  id: number;
  title: string;
  owner: "user" | "agent";
  cwd: string;
  running: boolean;
  exitCode: number | null;
}

export type PtyEvent = { kind: "data"; data: string } | { kind: "exit"; code: number | null };

export const ptyOpen = (cwd: string, cols: number, rows: number, sessionId: string | null = null) => invoke<PtyTab>("pty_open", { cwd, cols, rows, sessionId });
/** A tab whose process is `argv` itself (`/delegate`'s vendor CLI, D-14), in `cwd`. Rejects when the program cannot start. */
export const ptyOpenRun = (cwd: string, argv: readonly string[], title: string, cols: number, rows: number, sessionId: string | null = null) =>
  invoke<PtyTab>("pty_open_run", { cwd, argv, title, cols, rows, sessionId });
/**
 * A tab whose process is the user's login shell running exactly `command` (`<shell> -l -i -c <command>`,
 * the Run button), in `cwd`, with a shell tab's environment; its end arrives through `onPtyExit`.
 * Rejects an empty command and a shell that cannot start.
 */
export const ptyOpenCommand = (cwd: string, command: string, title: string, cols: number, rows: number, sessionId: string | null = null) =>
  invoke<PtyTab>("pty_open_command", { cwd, command, title, cols, rows, sessionId });
/** A tab's output tail (`pty_tail`). */
export interface PtyTail {
  /** The last lines as plain text, escape sequences removed, whole lines only. */
  text: string;
  /** The host's buffer (the last 1 MiB of raw output) dropped earlier output, so the text is not all of it. */
  truncated: boolean;
}
/** The last `lines` lines (1–2000) of a tab's output; also after its process exited, until the tab is closed. */
export const ptyTail = (id: number, lines: number) => invoke<PtyTail>("pty_tail", { id, lines });
export const ptyList = () => invoke<PtyTab[]>("pty_list");
export const ptyWrite = (id: number, data: string) => invoke<void>("pty_write", { id, data });
export const ptyResize = (id: number, cols: number, rows: number) => invoke<void>("pty_resize", { id, cols, rows });
export const ptyClose = (id: number) => invoke<void>("pty_close", { id });

/** Stream a tab's output (the kept output first) to `onEvent`. */
export async function ptyAttach(id: number, onEvent: (e: PtyEvent) => void): Promise<PtyTab> {
  if (!isTauri()) throw new Error("The terminal needs the Keryx app.");
  const { Channel } = await import("@tauri-apps/api/core");
  const channel = new Channel<PtyEvent>();
  channel.onmessage = onEvent;
  return invoke<PtyTab>("pty_attach", { id, onEvent: channel });
}

/** A tab opened by `ptyOpenRun` or `ptyOpenCommand` ended; delivered whether or not its view is on screen. */
export const onPtyExit = (handler: (e: { id: number; code: number | null }) => void): Promise<Unlisten> =>
  listen<{ id: number; code: number | null }>("panel://pty-exit", handler);

/** A tab the agent opened through the panel MCP server. */
export const onAgentTerminal = (handler: (tab: PtyTab) => void): Promise<Unlisten> => listen<PtyTab>("panel://terminal", handler);

// ---- browser tabs ----------------------------------------------------------

export interface BrowserTab {
  id: number;
  url: string;
  title: string;
  loading: boolean;
  active: boolean;
  /** The page's own width and height, when it is not the panel's. */
  size?: [number, number];
}

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type BrowserEvent =
  | ({ sessionId: string | null } & BrowserTabEvent)
  /** The engine is shared by the project view, not owned by a session. */
  | { kind: "engine"; engine: "webkit" | "chromium"; reason?: string };

type BrowserTabEvent =
  | { kind: "tab"; tab: BrowserTab }
  | { kind: "closed"; id: number }
  | { kind: "show"; id: number }
  /** The user's action opened a JavaScript dialog on tab `id`; answer it with `browserDialogAnswer`. */
  | { kind: "dialog"; id: number; dialog: "alert" | "confirm" | "prompt"; message: string; defaultPrompt: string }
  /** Tab `id`'s dialog is gone (answered, timed out, or its page left). */
  | { kind: "dialogClosed"; id: number }
  /** The user opened a select on tab `id`; answer with `browserSelectPick`. */
  | { kind: "select"; id: number; options: SelectOption[]; selected: number }
  /** The cursor the page shows under the pointer on tab `id` (a CSS cursor keyword). */
  | { kind: "cursor"; id: number; cursor: string }
  /** The user opened a date, time or color input's picker on tab `id`; answer with `browserPickerSet`. */
  | { kind: "picker"; id: number; input: PickerInput; value: string; min: string; max: string; step: string }
  /** The user opened the context menu on tab `id` where the page has none: what is under the pointer. */
  | { kind: "contextMenu"; id: number; link: string | null; selection: boolean; editable: boolean }
  /** A download the user started on tab `id`: `started`, then `completed` (saved at `path`) or `canceled`. */
  | { kind: "download"; id: number; file: string; state: "started" | "completed" | "canceled"; path: string | null }
  /** Step `step` of `of` of the agent's run `run` begins on tab `id`; `browserRunStop` stops the run. */
  | { kind: "runStep"; id: number; run: number; step: number; of: number; title: string }
  | { kind: "runEnded"; id: number; run: number };

/** The input types the panel draws a picker for. */
export type PickerInput = "date" | "datetime-local" | "month" | "week" | "time" | "color";

/** One option of a page's select (the page's own text). */
export interface SelectOption {
  label: string;
  disabled: boolean;
  /** Its group's label; empty outside a group. */
  group: string;
}

export const browserList = (sessionId: string | null = null) => invoke<BrowserTab[]>("browser_list", { sessionId });
export const browserOpen = (cwd: string, url: string, sessionId: string | null = null) => invoke<BrowserTab>("browser_open", { cwd, url, sessionId });
export const browserNavigate = (id: number, url: string, sessionId: string | null = null) => invoke<void>("browser_navigate", { id, url, sessionId });
export const browserGo = (id: number, action: "back" | "forward" | "reload", sessionId: string | null = null) => invoke<void>("browser_go", { id, action, sessionId });
export const browserClose = (id: number, sessionId: string | null = null) => invoke<void>("browser_close", { id, sessionId });
export const browserSelect = (id: number, sessionId: string | null = null) => invoke<void>("browser_select", { id, sessionId });
// Layout calls carry a sequence number: the host runs commands concurrently and drops a call older
// than one it already applied, so a hide issued before a show cannot land after it.
let layoutSeq = 0;
export const browserLayout = (bounds: Bounds | null, visible: boolean, sessionId: string | null = null) =>
  invoke<void>("browser_layout", { bounds, visible, sessionId, seq: ++layoutSeq, scale: typeof window === "undefined" ? 2 : window.devicePixelRatio || 1 });

/** Which engine this project's browser runs on (decided by the host on first use). */
export type BrowserEngine = "webkit" | "chromium";
export const browserEngine = () => invoke<BrowserEngine>("browser_engine");
/**
 * Try Chrome again after it could not start (the project's browser tabs must be closed, in every
 * session; `sessionId` is the asking panel's, so the refusal can say where they are); resolves to the
 * engine decided now.
 */
export const browserEngineRetry = (sessionId: string | null = null) => invoke<BrowserEngine>("browser_engine_retry", { sessionId });

/**
 * A notice of a new Chromium screencast frame of `tab`, showing `width`×`height` CSS pixels of the
 * page; its JPEG is fetched with `browserFrame`. (The notice is small so the channel always sends it
 * inline: a large channel message goes through a fetch, and one failed fetch held back every later
 * message, freezing the canvas.)
 */
export interface BrowserFrame {
  tab: number;
  seq: number;
  width: number;
  height: number;
}

/** The JPEG of the newest frame of `tab` (empty when there is none). */
export const browserFrame = (tab: number, sessionId: string | null = null) => invoke<ArrayBuffer>("browser_frame", { tab, sessionId });

/** Stream notices of the active Chromium tab's frames to `onFrame` (replaces an earlier stream). */
let framesSeq = 0;
export async function browserFrames(onFrame: (f: BrowserFrame) => void, sessionId: string | null = null): Promise<void> {
  if (!isTauri()) throw new Error("The browser needs the Keryx app.");
  const seq = ++framesSeq;
  const { Channel } = await import("@tauri-apps/api/core");
  const channel = new Channel<BrowserFrame>();
  channel.onmessage = onFrame;
  return invoke<void>("browser_frames", { onFrame: channel, sessionId, seq });
}

/** The user's input on the Chromium canvas, in the page's CSS pixels. */
export type BrowserInput =
  | { kind: "mouse"; type: "mousePressed" | "mouseReleased" | "mouseMoved"; x: number; y: number; button?: "left" | "middle" | "right" | "none"; buttons?: number; clicks?: number; modifiers?: number }
  | { kind: "wheel"; x: number; y: number; dx: number; dy: number; modifiers?: number }
  | { kind: "key"; type: "keyDown" | "keyUp"; key: string; code: string; text?: string; keyCode?: number; modifiers?: number }
  | { kind: "text"; text: string }
  /** Cmd+C (Cmd+X with `cut`): the host puts the page's selection on the Mac's clipboard, then hands the page the chord. */
  | { kind: "copy"; cut: boolean };
export const browserInput = (id: number, event: BrowserInput, sessionId: string | null = null) => invoke<void>("browser_input", { id, event, sessionId });

/** The user's answer to tab `id`'s dialog: OK (`accept`, with `text` for a prompt) or Cancel. */
export const browserDialogAnswer = (id: number, accept: boolean, text?: string, sessionId: string | null = null) =>
  invoke<void>("browser_dialog_answer", { id, accept, text: text ?? null, sessionId });
/** The value the user chose in tab `id`'s date, time or color picker; `null` closes it unchanged. */
export const browserPickerSet = (id: number, value: string | null, sessionId: string | null = null) => invoke<void>("browser_picker_set", { id, value, sessionId });
/** End the agent's run `run` at the step it is on. */
export const browserRunStop = (run: number) => invoke<void>("browser_run_stop", { run });
/** Give tab `id` a page size of its own, or (`null`) the panel's. */
export const browserResize = (id: number, size: [number, number] | null, sessionId: string | null = null) => invoke<void>("browser_resize", { id, size, sessionId });
/** The MP4 of a browser test of this project; the host refuses any other file. */
export const browserRecording = (path: string) => invoke<ArrayBuffer>("browser_recording", { path });
export const browserShowRecording = (path: string) => invoke<void>("browser_show_recording", { path });
/** Show a file the panel's browser downloaded in the Finder (the host refuses any other path). */
export const browserShowDownload = (path: string, sessionId: string | null = null) => invoke<void>("browser_show_download", { path, sessionId });
/** The option the user chose in tab `id`'s select menu (its index); `null` closes the menu unchanged. */
export const browserSelectPick = (id: number, index: number | null, sessionId: string | null = null) => invoke<void>("browser_select_pick", { id, index, sessionId });

/** A profile of the installed Google Chrome. */
export interface ChromeProfile {
  dir: string;
  name: string;
}
export interface CookieDomain {
  domain: string;
  count: number;
}
export interface CookieImportResult {
  imported: number;
  skipped: number;
  domains: string[];
}
export const cookieProfiles = () => invoke<ChromeProfile[]>("cookie_profiles");
/** The domains in a Chrome profile with cookie counts (nothing is decrypted, no Keychain prompt). */
export const cookieScan = (profile: string) => invoke<CookieDomain[]>("cookie_scan", { profile });
/** Copy the picked domains' cookies into the browser panel's Chromium profile (macOS asks for Keychain access). */
export const cookieImport = (profile: string, domains: string[]) => invoke<CookieImportResult>("cookie_import", { profile, domains });

/** A Chrome profile is signed in to a page's site where the panel's browser is not. */
export interface SignInHint {
  /** The Chrome profile's folder, for `cookieImport`. */
  profile: string;
  profileName: string;
  /** The domains to import for the site. */
  domains: string[];
  /** Sign-in cookies Chrome has there that the panel's browser lacks. */
  missing: number;
}
/** Whether to offer `url`'s site sign-in from Chrome; `null` when there is nothing to offer (reads cookie names only, no Keychain). */
export const cookieHint = (url: string) => invoke<SignInHint | null>("cookie_hint", { url });

/** The host asks before the agent acts on a site that is not local. */
export interface ConsentRequest {
  id: number;
  action: string;
  origin: string;
  url: string;
  /** The agent would act in the user's own Chrome, signed in as them. */
  chrome?: boolean;
  /** The agent's browser test that waits for the answer (`browserRunStop` stops it). */
  run?: number | null;
  /** Not a site but the project's dev server is asked about; the site's fields are empty. */
  command?: { folder: string; command: string; runs: string } | null;
}

/** Whether the agent can use the user's own Chrome (connected from the browser panel). */
export interface UserChromeStatus {
  connected: boolean;
  /** Chrome's product string while connected. */
  version: string | null;
  /** Tabs the agent has open there. */
  tabs: number;
}
export const userChromeStatus = () => invoke<UserChromeStatus>("user_chrome_status");
/** Connect the user's Chrome for the agent; resolves once Chrome allowed it (Chrome asks the user). */
export const userChromeConnect = () => invoke<UserChromeStatus>("user_chrome_connect");
export const userChromeDisconnect = () => invoke<void>("user_chrome_disconnect");
/** Open chrome://inspect/#remote-debugging in Chrome, where the user turns remote debugging on. */
export const userChromeOpenSettings = () => invoke<void>("user_chrome_open_settings");
/** The connection to the user's Chrome changed (connected, disconnected, Chrome quit). */
export const onUserChrome = (handler: (s: UserChromeStatus) => void): Promise<Unlisten> => listen<UserChromeStatus>("panel://user-chrome", handler);
export const onConsent = (handler: (r: ConsentRequest) => void): Promise<Unlisten> => listen<ConsentRequest>("panel://consent", handler);
export const onConsentClosed = (handler: (id: number) => void): Promise<Unlisten> => listen<number>("panel://consent-closed", handler);
export const browserConsentAnswer = (id: number, allow: boolean, remember: boolean) =>
  invoke<void>("browser_consent_answer", { id, allow, remember });
/** An element the user picked on a page (`pick.js` in the host). Text, attributes and HTML are the page's. */
export interface PickedElement {
  url: string;
  title: string;
  tag: string;
  selector: string;
  role: string;
  name: string;
  text: string;
  attributes: Record<string, string>;
  html: string;
  styles: Record<string, string>;
  components: Array<{ framework: "react" | "vue" | "svelte"; name?: string; file?: string; line?: number }>;
  rect: Bounds;
  viewport: { width: number; height: number; scale: number };
  /** PNG of the element's visible part, when one could be taken. */
  screenshot?: string;
}

export type PickResult = PickedElement | { cancelled: true };

export const isPicked = (r: PickResult): r is PickedElement => !("cancelled" in r);

/** Let the user pick an element on tab `id`; resolves when they click one or cancel. */
export const browserPick = (id: number, sessionId: string | null = null) => invoke<PickResult>("browser_pick", { id, sessionId });
export const browserPickCancel = (id: number, sessionId: string | null = null) => invoke<void>("browser_pick_cancel", { id, sessionId });
export const onBrowserEvent =(handler: (e: BrowserEvent) => void): Promise<Unlisten> => listen<BrowserEvent>("panel://browser", handler);

// ---- the panel's MCP server, for keryx sessions -----------------------------

export interface McpServerEntry {
  name: string;
  command: string;
  args: string[];
  env: Array<{ name: string; value: string }>;
}

const entries = new Map<string, Promise<McpServerEntry[]>>();

export async function discardPanelMcpScope(cwd: string, scope: string): Promise<void> {
  const key = JSON.stringify([cwd, scope]);
  const pending = entries.get(key);
  entries.delete(key);
  if ((await pending)?.length) await invoke<void>("panel_mcp_discard", { sessionId: scope });
}

/**
 * Session scope `scope` ended (its session moved to the Trash): the host forgets its tool registration
 * and closes the terminal and browser tabs it owns, which no view lists any more.
 */
export async function closePanelSession(cwd: string, scope: string): Promise<void> {
  entries.delete(JSON.stringify([cwd, scope]));
  if (!isTauri()) return;
  await invoke<void>("panel_session_close", { sessionId: scope });
}

/** `mcpServers` for session/new and session/load: the side panel's tools inside the app, none elsewhere. */
export function panelMcpServers(cwd: string, scope: string): Promise<McpServerEntry[]> {
  if (!isTauri()) return Promise.resolve([]);
  const key = JSON.stringify([cwd, scope]);
  let p = entries.get(key);
  if (!p) {
    p = invoke<McpServerEntry>("panel_mcp_entry", { cwd, sessionId: scope })
      .then((e) => [e])
      .catch((err: unknown) => {
        entries.delete(key);
        console.warn("side panel tools unavailable:", err);
        return [];
      });
    entries.set(key, p);
  }
  return p;
}

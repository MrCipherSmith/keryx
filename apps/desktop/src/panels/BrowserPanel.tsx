import { Button, IconButton } from "../components/Button";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { Menu } from "../components/Menu";
import { Banner } from "../components/Status";
import { onOverlayChange, overlayOpen, Spinner } from "../components/ui";
import { copyText } from "../lib/format";
import { openInChrome } from "../platform/commands";
import {
  browserClose,
  browserDialogAnswer,
  browserEngine,
  browserEngineRetry,
  browserFrame,
  browserFrames,
  browserGo,
  browserInput,
  browserLayout,
  browserList,
  browserNavigate,
  browserOpen,
  browserPick,
  browserPickCancel,
  browserPickerSet,
  browserResize,
  browserRunStop,
  browserSelect,
  browserSelectPick,
  browserShowDownload,
  cookieHint,
  cookieImport,
  isPicked,
  onBrowserEvent,
  onUserChrome,
  userChromeConnect,
  userChromeDisconnect,
  userChromeOpenSettings,
  userChromeStatus,
  type BrowserEngine,
  type BrowserEvent,
  type BrowserTab,
  type SignInHint,
  type UserChromeStatus,
} from "../platform/panels";
import { browserProject, browserSetSelfCheck } from "../platform/browserTests";
import { ChromeView } from "./ChromeView";
import { CookieImportDialog } from "./CookieImportDialog";
import { PageDialog } from "./PageDialog";
import { addPick } from "./elementPicks";
import { visibleProse } from "../session/toolInput";
import type { BrowserActivity } from "./browserActivity";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * The site a page may have a Chrome sign-in for: a named http(s) host, never a local server (the
 * host decides the same way; this only spares it the question).
 */
export function hintSite(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== "http:" && u.protocol !== "https:") return null;
    const h = u.hostname.toLowerCase();
    if (!h.includes(".") || h.startsWith("[") || /^[\d.]+$/.test(h)) return null;
    if (h === "localhost" || [".localhost", ".test", ".local", ".internal"].some((s) => h.endsWith(s))) return null;
    return h;
  } catch {
    return null;
  }
}

/** Whether a page is served on loopback (in an SSH project: the remote's, which this Mac cannot open). */
export function isLoopback(url: string): boolean {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return h === "localhost" || h.endsWith(".localhost") || h.startsWith("127.") || h === "[::1]" || h === "0.0.0.0";
  } catch {
    return false;
  }
}

/** The host of a page's address, or nothing for an address without one. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** What the panel's context menu can do on a page. */
export type PageAction = "openLinkTab" | "openLinkChrome" | "copyLink" | "cut" | "copy" | "back" | "forward" | "reload" | "pick";

/**
 * The context menu's items for what is under the pointer: the link's actions first, then the
 * selection's (Cut only in a text field), then the page's.
 */
export function contextMenuItems(at: { link: string | null; selection: boolean; editable: boolean }): { label: string; action: PageAction }[] {
  const items: { label: string; action: PageAction }[] = [];
  if (at.link) {
    items.push(
      { label: "Open link in new tab", action: "openLinkTab" },
      { label: "Open link in Chrome", action: "openLinkChrome" },
      { label: "Copy link address", action: "copyLink" },
    );
  }
  if (at.selection && at.editable) items.push({ label: "Cut", action: "cut" });
  if (at.selection) items.push({ label: "Copy", action: "copy" });
  items.push(
    { label: "Back", action: "back" },
    { label: "Forward", action: "forward" },
    { label: "Reload", action: "reload" },
    { label: "Pick element for the chat", action: "pick" },
  );
  return items;
}

/** The page sizes the panel offers; `null` is the panel's own. */
export const PAGE_SIZES: readonly { id: string; label: string; size: [number, number] | null }[] = [
  { id: "panel", label: "Fit the panel", size: null },
  { id: "phone", label: "Phone", size: [390, 844] },
  { id: "tablet", label: "Tablet", size: [820, 1180] },
  { id: "desktop", label: "Desktop", size: [1440, 900] },
];

/** Sites whose sign-in offer the user turned down, for the rest of the app run. */
const declinedSites = new Set<string>();

export function tabLabel(t: BrowserTab): string {
  if (t.title.trim()) return t.title.trim();
  try {
    const u = new URL(t.url);
    return u.host || t.url;
  } catch {
    return t.url || "New tab";
  }
}

/** Tabs by id after one browser event. */
export function applyBrowserTab(tabs: BrowserTab[], tab: BrowserTab): BrowserTab[] {
  const i = tabs.findIndex((t) => t.id === tab.id);
  if (i < 0) return [...tabs, tab];
  const next = tabs.slice();
  next[i] = tab;
  return next;
}

/**
 * Browser tabs of the side panel. This view owns the chrome (tabs, address, back/forward/reload) and
 * reports where `.browser-body` is. On the WebKit engine the pages are native child web views the
 * host lays over the body (hidden while a dialog or menu is open, which they would cover); on the
 * Chromium engine the host sizes the page to the body and this view draws it (`ChromeView`).
 */
type BrowserPanelProps = {
  cwd: string;
  visible: boolean;
  remoteHost?: string;
  sessionId?: string | null;
  pickSessionId?: string | null;
  activity: BrowserActivity;
};

export function BrowserPanel({ sessionId = null, ...props }: BrowserPanelProps) {
  // Async opens and transient page UI (address drafts, menus, picks) belong to this incarnation only.
  return <SessionBrowserPanel key={JSON.stringify([props.cwd, sessionId])} {...props} sessionId={sessionId} />;
}

function SessionBrowserPanel({ cwd, visible, remoteHost, sessionId, pickSessionId = sessionId, activity }: BrowserPanelProps & { sessionId: string | null }) {
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [restore, setRestore] = useState<"loading" | "ready" | "failed">("loading");
  const [listAttempt, setListAttempt] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const [address, setAddress] = useState("");
  const [editing, setEditing] = useState(false);
  // The address a new tab is being opened on, shown in the bar until the tab exists.
  const [opening, setOpening] = useState<string | null>(null);
  // A click that focuses the bar selects its whole text (the click's release would put the caret
  // at the click point and drop the selection, so new typing was added to the old address).
  const selectOnRelease = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const body = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const activeTab = tabs.find((t) => t.id === active) ?? null;
  const [engine, setEngine] = useState<BrowserEngine | null>(null);
  const [cookiesOpen, setCookiesOpen] = useState(false);
  // Why Chrome could not start (the project's browser fell back to WebKit), until dismissed or retried.
  // Kept by the side panel for the project, so a session switch (a new incarnation of this view) keeps it.
  const { engineNote, setEngineNote } = activity;
  // Chrome is signed in to the active page's site and this browser is not.
  const [hint, setHint] = useState<{ site: string; tab: number; offer: SignInHint } | null>(null);
  const [importing, setImporting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Transient UI the page shows outside its own pixels (Chromium).
  const download = visible ? activity.download : null;
  const [menu, setMenu] = useState<Extract<BrowserEvent, { kind: "select" }> | null>(null);
  const [cursor, setCursor] = useState<Extract<BrowserEvent, { kind: "cursor" }> | null>(null);
  const [contextMenu, setContextMenu] = useState<Extract<BrowserEvent, { kind: "contextMenu" }> | null>(null);
  const [valuePicker, setValuePicker] = useState<Extract<BrowserEvent, { kind: "picker" }> | null>(null);
  // The user's own Chrome, which the agent may use once the user connects it (app-wide).
  const [userChrome, setUserChrome] = useState<UserChromeStatus | null>(null);
  const [chromeBusy, setChromeBusy] = useState(false);
  // Why connecting failed (usually: remote debugging is off in Chrome), or that it worked.
  const [chromeNote, setChromeNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    userChromeStatus()
      .then((s) => live && setUserChrome(s))
      .catch(() => {});
    let off: (() => void) | null = null;
    void onUserChrome((s) => {
      setUserChrome(s);
      if (!s.connected) setChromeNote((n) => (n?.ok ? null : n));
    }).then((u) => (live ? (off = u) : u()));
    return () => {
      live = false;
      off?.();
    };
  }, []);

  const toggleUserChrome = async () => {
    setError(null);
    if (userChrome?.connected) {
      setChromeNote(null);
      await userChromeDisconnect().catch((e) => setError(errText(e)));
      return;
    }
    setChromeBusy(true);
    setChromeNote(null);
    try {
      const s = await userChromeConnect();
      setUserChrome(s);
      setChromeNote({ ok: true, text: "The agent can now work in your own Chrome, signed in as you, on tabs it opens there. It asks before each site." });
    } catch (e) {
      setChromeNote({ ok: false, text: errText(e) });
    } finally {
      setChromeBusy(false);
    }
  };

  useEffect(() => {
    let live = true;
    browserEngine()
      .then((e) => live && setEngine(e))
      .catch(() => live && setEngine("webkit"));
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    let off: (() => void) | null = null;
    const pending: BrowserEvent[] = [];
    let loading = true;
    const handle = (e: BrowserEvent) => {
      if (e.kind === "tab") {
        setTabs((t) => applyBrowserTab(t, e.tab));
        if (e.tab.active) setActive(e.tab.id);
      } else if (e.kind === "engine") {
        // Its reason goes to `activity.engineNote` (useBrowserActivity listens for it).
        setEngine(e.engine);
      } else if (e.kind === "closed") {
        setTabs((t) => t.filter((x) => x.id !== e.id));
        setActive((a) => (a === e.id ? null : a));
        setMenu((m) => (m?.id === e.id ? null : m));
      } else if (e.kind === "select") setMenu(e);
      else if (e.kind === "cursor") setCursor(e);
      else if (e.kind === "contextMenu") setContextMenu(e);
      else if (e.kind === "picker") setValuePicker(e);
      else if (e.kind === "show") setActive(e.id);
    };
    void (async () => {
      try {
        const unlisten = await onBrowserEvent((e) => {
          if (!live || (e.kind !== "engine" && e.sessionId !== sessionId)) return;
          if (e.kind === "dialog" || e.kind === "dialogClosed" || e.kind === "download" || e.kind === "runStep" || e.kind === "runEnded") return;
          if (loading) pending.push(e);
          else handle(e);
        });
        if (!live) return unlisten();
        off = unlisten;
        const list = await browserList(sessionId);
        if (!live) return;
        setTabs(list);
        setActive(list.find((t) => t.active)?.id ?? list.at(-1)?.id ?? null);
        setRestore("ready");
      } catch (e) {
        if (live) {
          setError(`Could not restore browser tabs: ${errText(e)}`);
          setRestore("failed");
        }
      } finally {
        loading = false;
        if (live) pending.forEach(handle);
      }
    })();
    return () => {
      live = false;
      off?.();
    };
  }, [sessionId, listAttempt]);

  // The address bar follows the active page unless the user is typing in it.
  const shownUrl = activeTab ? (activeTab.url !== "about:blank" ? activeTab.url : "") : (opening ?? "");
  useEffect(() => {
    if (!editing) setAddress(shownUrl);
  }, [shownUrl, editing]);

  // Offer Chrome's sign-in for the active page's site once it has loaded (Chromium only: the import
  // goes into its profile). The host reads cookie names, never values, and asks for no Keychain.
  const hintUrl = engine === "chromium" && activeTab && !activeTab.loading ? activeTab.url : "";
  const hintTab = activeTab?.id ?? null;
  useEffect(() => {
    const site = hintSite(hintUrl);
    if (!site || hintTab === null || declinedSites.has(site)) {
      setHint(null);
      return;
    }
    let live = true;
    const timer = setTimeout(() => {
      cookieHint(hintUrl)
        .then((offer) => live && setHint(offer ? { site, tab: hintTab, offer } : null))
        .catch(() => live && setHint(null));
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [hintUrl, hintTab]);

  // A note about one tab's import does not follow the user to another tab.
  useEffect(() => setNotice(null), [active]);

  // A select menu belongs to the tab it opened on: leaving that tab closes it unchanged.
  useEffect(() => {
    if (menu && menu.id !== active) {
      void browserSelectPick(menu.id, null, sessionId).catch(() => {});
      setMenu(null);
    }
  }, [menu, active, sessionId]);

  const pickOption = (index: number | null) => {
    if (!menu) return;
    setMenu(null);
    void browserSelectPick(menu.id, index, sessionId).catch((e) => setError(errText(e)));
  };

  // Wait for tab metadata before attributing the dialog to its site; hidden panes must not trap focus.
  const pageDialog = visible && restore === "ready"
    ? activity.dialogs.find((d) => d.id === active) ?? activity.dialogs[0] ?? null
    : null;
  const answerDialog = (accept: boolean, text?: string) => {
    if (!pageDialog) return;
    activity.dismissDialog(pageDialog);
    void browserDialogAnswer(pageDialog.id, accept, text, sessionId).catch((e) => setError(errText(e)));
  };
  // The dialog's site comes from its tab's address, never from the page.
  const dialogSite = pageDialog ? (tabs.find((t) => t.id === pageDialog.id)?.url ?? "") : "";

  const copyChromeSignIn = async () => {
    if (!hint) return;
    const { offer, tab, site } = hint;
    setImporting(true);
    setError(null);
    try {
      const r = await cookieImport(offer.profile, offer.domains);
      setHint(null);
      setNotice(`Copied Chrome's sign-in to ${site} (${offer.profileName}): ${r.imported} cookies.`);
      void browserGo(tab, "reload", sessionId).catch(() => {});
    } catch (e) {
      setError(`Could not copy the sign-in from Chrome: ${errText(e)}`);
    } finally {
      setImporting(false);
    }
  };

  const retryChrome = async () => {
    setError(null);
    try {
      const next = await browserEngineRetry(sessionId);
      setEngine(next);
      setEngineNote(null);
      if (next !== "chromium") setError("Chrome is not available, so this project's browser keeps using WebKit (see Settings → Browser panel).");
    } catch (e) {
      setError(errText(e));
    }
  };

  // Opening the page in Chrome: an SSH project's loopback pages are the remote's, which this Mac cannot reach.
  const outsideUrl = activeTab && /^https?:\/\//i.test(activeTab.url) ? activeTab.url : null;
  const remoteOnly = outsideUrl !== null && remoteHost !== undefined && isLoopback(outsideUrl);

  // Tell the host where the page goes; hide it when the panel or tab is hidden, or an overlay is up.
  const layout = useCallback(() => {
    const el = body.current;
    const show = visible && active !== null && !overlayOpen() && el !== null && el.offsetWidth > 0;
    if (!el || !show) {
      void browserLayout(null, false, sessionId).catch(() => {});
      return;
    }
    const r = el.getBoundingClientRect();
    void browserLayout({ x: r.left, y: r.top, width: r.width, height: r.height }, true, sessionId).catch(() => {});
  }, [visible, active, sessionId]);

  // Layout cleanup runs before the next scope reports its layout, not after it in a passive effect.
  useLayoutEffect(() => () => void browserLayout(null, false, sessionId).catch(() => {}), [sessionId]);

  useLayoutEffect(() => {
    layout();
    const el = body.current;
    const ro = new ResizeObserver(layout);
    if (el) ro.observe(el);
    window.addEventListener("resize", layout);
    // Dialogs and menus come and go without resizing anything.
    const offOverlay = onOverlayChange(layout);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", layout);
      offOverlay();
    };
  }, [layout]);

  const go = async (raw: string) => {
    // A second Enter while the new tab opens would open another one.
    if (restore !== "ready" || (!activeTab && opening !== null)) return;
    setError(null);
    // The page takes over: the bar shows its address from now on, not the draft.
    setEditing(false);
    input.current?.blur();
    try {
      if (activeTab) await browserNavigate(activeTab.id, raw, sessionId);
      else {
        setOpening(raw.trim());
        const t = await browserOpen(cwd, raw, sessionId);
        setTabs((list) => applyBrowserTab(list, t));
        setActive(t.id);
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setOpening(null);
    }
  };

  const newTab = () => {
    setActive(null);
    setAddress("");
    setEditing(true);
    input.current?.focus();
  };

  const select = (id: number) => {
    setError(null);
    setActive(id);
    void browserSelect(id, sessionId).catch(() => {});
  };

  // The element picker: one at a time, on the active tab. It ends when the user clicks an element or
  // presses Esc in the page, when the button is pressed again, or when the tab or panel goes away.
  const [picking, setPicking] = useState<number | null>(null);
  const pickingRef = useRef(picking);
  pickingRef.current = picking;
  const togglePick = useCallback(async () => {
    const current = pickingRef.current;
    if (current !== null) {
      void browserPickCancel(current, sessionId).catch(() => {});
      return;
    }
    if (active === null) return;
    const id = active;
    setError(null);
    setPicking(id);
    try {
      const result = await browserPick(id, sessionId);
      if (isPicked(result)) addPick(cwd, result, pickSessionId);
    } catch (e) {
      setError(`Could not pick an element: ${errText(e)}`);
    } finally {
      setPicking((p) => (p === id ? null : p));
    }
  }, [active, cwd, sessionId, pickSessionId]);

  // The context menu belongs to the tab it opened on, like a select's.
  useEffect(() => {
    if (contextMenu && contextMenu.id !== active) setContextMenu(null);
  }, [contextMenu, active]);
  // So does a picker: leaving its tab closes it unchanged.
  useEffect(() => {
    if (valuePicker && valuePicker.id !== active) {
      void browserPickerSet(valuePicker.id, null, sessionId).catch(() => {});
      setValuePicker(null);
    }
  }, [valuePicker, active, sessionId]);
  const finishPicker = (value: string | null) => {
    if (!valuePicker) return;
    setValuePicker(null);
    void browserPickerSet(valuePicker.id, value, sessionId).catch((e) => setError(errText(e)));
  };
  const contextItems = contextMenu ? contextMenuItems(contextMenu) : [];
  const runContextAction = (index: number | null) => {
    const at = contextMenu;
    setContextMenu(null);
    const item = index === null ? undefined : contextItems[index];
    if (!at || !item) return;
    const fail = (e: unknown) => setError(errText(e));
    switch (item.action) {
      case "openLinkTab":
        if (at.link)
          void browserOpen(cwd, at.link, sessionId)
            .then((t) => {
              setTabs((list) => applyBrowserTab(list, t));
              setActive(t.id);
            })
            .catch(fail);
        break;
      case "openLinkChrome":
        if (at.link) void openInChrome(at.link).catch(fail);
        break;
      case "copyLink":
        if (at.link) void copyText(at.link).then((ok) => ok || setError("Could not copy the link."));
        break;
      case "cut":
      case "copy":
        void browserInput(at.id, { kind: "copy", cut: item.action === "cut" }, sessionId).catch(fail);
        break;
      case "back":
      case "forward":
      case "reload":
        void browserGo(at.id, item.action, sessionId).catch(fail);
        break;
      case "pick":
        void togglePick();
        break;
    }
  };
  useEffect(() => {
    if (picking === null || (visible && active === picking)) return;
    void browserPickCancel(picking, sessionId).catch(() => {});
  }, [picking, visible, active, sessionId]);
  useEffect(() => () => void (pickingRef.current !== null && browserPickCancel(pickingRef.current, sessionId).catch(() => {})), [sessionId]);
  // Cmd+Shift+C starts or stops it while the app (not the page) has focus.
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "KeyC" || !e.metaKey || !e.shiftKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      void togglePick();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [visible, togglePick]);

  // The agent's test on the shown tab: its steps take the address bar's place, so the page keeps its size.
  const run = activity.runs.find((r) => r.id === active) ?? null;
  const [stopping, setStopping] = useState<number | null>(null);
  const testing = run !== null;
  useEffect(() => {
    // The bar goes without a blur event, and a draft in it would outlive the test.
    if (testing) setEditing(false);
  }, [testing]);
  const stopRun = (id: number) => {
    setStopping(id);
    void browserRunStop(id).catch((e) => {
      setStopping(null);
      setError(errText(e));
    });
  };

  const [selfCheck, setSelfCheck] = useState<boolean | null>(null);
  useEffect(() => {
    // An SSH project has no folder here to keep the choice for: no button then.
    if (engine === "chromium") browserProject().then((p) => setSelfCheck(p.selfCheck), () => setSelfCheck(null));
  }, [engine]);
  const toggleSelfCheck = () => void browserSetSelfCheck(!selfCheck).then((p) => setSelfCheck(p.selfCheck), (e) => setError(errText(e)));

  const [sizeMenu, setSizeMenu] = useState<HTMLElement | null>(null);
  const size = activeTab?.size ?? null;
  const sizeText = size ? `${size[0]} × ${size[1]}` : "the panel's";
  const setSize = (next: [number, number] | null) => {
    if (activeTab) void browserResize(activeTab.id, next, sessionId).catch((e) => setError(errText(e)));
  };

  const close = (id: number) => {
    void browserClose(id, sessionId).catch(() => {});
    const rest = tabs.filter((t) => t.id !== id);
    setTabs(rest);
    if (active === id) setActive(rest.at(-1)?.id ?? null);
  };

  return (
    <div className="browser-panel">
      <div className="panel-tabs" role="tablist" aria-label="Browser tabs">
        {tabs.map((t) => (
          <div key={t.id} className={`panel-tab${t.id === active ? " is-active" : ""}`}>
            <button role="tab" aria-selected={t.id === active} className="panel-tab-btn" onClick={() => select(t.id)} title={t.url}>
              {activity.runs.some((r) => r.id === t.id) ? <Spinner size={12} /> : <Icon name="globe" size={12} />}
              <span className="truncate">{tabLabel(t)}</span>
            </button>
            <IconButton size="sm" onClick={() => close(t.id)} label={`Close ${tabLabel(t)}`} title="Close tab">
              <Icon name="x" size={11} />
            </IconButton>
          </div>
        ))}
        <IconButton size="sm" disabled={restore !== "ready"} onClick={newTab} label="New browser tab" title="New tab">
          <Icon name="plus" size={13} />
        </IconButton>
        {selfCheck !== null ? (
          <Button
            type="button" size="sm" className={`browser-self-check${selfCheck ? " is-on" : ""}`} aria-pressed={selfCheck} onClick={toggleSelfCheck}
            title={selfCheck
              ? "On for this project: after a turn that changed the UI, the agent tests the page here. Click to turn it off."
              : "Off for this project. Turned on, the agent tests the page here after every turn that changed the UI."}
          >
            <Icon name={selfCheck ? "circleCheck" : "circle"} size={12} /> Check UI changes
          </Button>
        ) : null}
      </div>
      {run ? (
        <div className="browser-bar browser-run" role="group" aria-label="Browser test">
          <Spinner size={13} />
          <span className="browser-run-step">Step {run.step} of {run.of}</span>
          <span className="truncate browser-run-title" title={visibleProse(run.title)}>{visibleProse(run.title)}</span>
          <Button type="button" size="sm" disabled={stopping === run.run} onClick={() => stopRun(run.run)} title="Stop the agent's test">
            <Icon name="stop" size={12} /> {stopping === run.run ? "Stopping…" : "Stop"}
          </Button>
        </div>
      ) : (
      <form
        className="browser-bar"
        onSubmit={(e) => {
          e.preventDefault();
          if (address.trim()) void go(address);
        }}
      >
        <IconButton type="button" size="sm" disabled={!activeTab} onClick={() => activeTab && void browserGo(activeTab.id, "back", sessionId)} label="Back" title="Back">
          <Icon name="arrowLeft" size={13} />
        </IconButton>
        <IconButton type="button" size="sm" disabled={!activeTab} onClick={() => activeTab && void browserGo(activeTab.id, "forward", sessionId)} label="Forward" title="Forward">
          <Icon name="arrowRight" size={13} />
        </IconButton>
        <IconButton type="button" size="sm" disabled={!activeTab} onClick={() => activeTab && void browserGo(activeTab.id, "reload", sessionId)} label="Reload" title="Reload">
          <Icon name={activeTab?.loading ? "loader" : "refresh"} size={13} />
        </IconButton>
        <input
          ref={input}
          className="browser-address"
          disabled={restore !== "ready"}
          value={address}
          placeholder="localhost:5173 or an address"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          aria-label="Address"
          onMouseDown={(e) => {
            selectOnRelease.current = document.activeElement !== e.currentTarget;
          }}
          onMouseUp={(e) => {
            if (!selectOnRelease.current) return;
            selectOnRelease.current = false;
            e.preventDefault();
            e.currentTarget.select();
          }}
          onFocus={(e) => {
            setEditing(true);
            e.currentTarget.select();
          }}
          onBlur={() => setEditing(false)}
          onChange={(e) => {
            // Typing is editing, whatever the focus events said: the page's address never replaces a draft.
            setEditing(true);
            setAddress(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              setEditing(false);
              e.currentTarget.blur();
            }
          }}
        />
        {engine === "chromium" ? (
          <IconButton
            type="button"
            size="sm"
            className={size ? "is-on" : undefined}
            disabled={!activeTab}
            onClick={(e) => setSizeMenu(e.currentTarget)}
            aria-haspopup="menu"
            aria-expanded={sizeMenu !== null}
            label={`Page size: ${sizeText}`}
            title={`Page size: ${sizeText}`}
          >
            <Icon name="screen" size={13} />
          </IconButton>
        ) : null}
        <IconButton
          type="button"
          size="sm" className={picking !== null ? "is-on" : undefined}
          disabled={!activeTab || activeTab.loading}
          onClick={() => void togglePick()}
          aria-pressed={picking !== null}
          label={picking !== null ? "Stop picking" : "Pick an element"}
          title={picking !== null ? "Stop picking (Esc in the page)" : "Pick an element to add to the message (⌘⇧C)"}
        >
          <Icon name="pick" size={13} />
        </IconButton>
        <IconButton
          type="button" size="sm" onClick={() => setCookiesOpen(true)}
          label="Import cookies from Chrome"
          title="Import cookies from Chrome…"
>
          <Icon name="lock" size={13} />
        </IconButton>
        <IconButton
          type="button"
          size="sm"
          disabled={outsideUrl === null || remoteOnly}
          onClick={() => outsideUrl && void openInChrome(outsideUrl).catch((e) => setError(errText(e)))}
          label="Open in Chrome"
          title={remoteOnly ? `This page is served on ${remoteHost}; open it from there` : "Open in Chrome, with your own sign-ins"}
        >
          <Icon name="external" size={13} />
        </IconButton>
        <IconButton
          type="button"
          size="sm"
          className={userChrome?.connected ? "is-on" : undefined}
          disabled={chromeBusy}
          aria-pressed={userChrome?.connected ?? false}
          onClick={() => void toggleUserChrome()}
          label={userChrome?.connected ? "Stop letting the agent use your Chrome" : "Let the agent use your Chrome"}
          title={
            userChrome?.connected
              ? `The agent may work in your Chrome (${userChrome.version ?? "Chrome"}); click to disconnect`
              : "Let the agent work in your own Chrome, for sites that need your sign-in"
          }
        >
          {chromeBusy ? <Spinner /> : <Icon name="user" size={13} />}
        </IconButton>
      </form>
      )}
      {sizeMenu ? (
        <Menu
          anchor={sizeMenu}
          label="Page size"
          width={220}
          onClose={() => setSizeMenu(null)}
          items={PAGE_SIZES.map((s) => ({
            id: s.id,
            label: s.label,
            hint: s.size ? `${s.size[0]} × ${s.size[1]}` : undefined,
            checked: s.size?.[0] === size?.[0] && s.size?.[1] === size?.[1],
            onSelect: () => setSize(s.size),
          }))}
        />
      ) : null}
      {cookiesOpen ? <CookieImportDialog cwd={cwd} engine={engine} onClose={() => setCookiesOpen(false)} /> : null}
      {pageDialog ? (
        <PageDialog key={`${pageDialog.id}:${pageDialog.message}`} request={pageDialog} site={hostOf(dialogSite)} onAnswer={answerDialog} />
      ) : null}
      {error ? (
        <div className="browser-error" role="alert">
          <Icon name="alert" size={13} />
          <span>{error}</span>
        </div>
      ) : null}
      {engineNote ? (
        <Banner tone="warn" className="browser-note" role="status">
          <Icon name="alert" size={13} />
          <span>{engineNote}. This project's browser uses WebKit for now.</span>
          <Button
            type="button"
            size="sm"
            disabled={tabs.length > 0}
            title={tabs.length > 0 ? "Close this project's browser tabs first" : undefined}
            onClick={() => void retryChrome()}
          >
            Try Chrome again
          </Button>
          <IconButton type="button" size="sm" label="Dismiss" title="Dismiss" onClick={() => setEngineNote(null)}>
            <Icon name="x" size={11} />
          </IconButton>
        </Banner>
      ) : null}
      {hint && hint.tab === active ? (
        <Banner tone="info" className="browser-note" role="status">
          <Icon name="user" size={13} />
          <span>
            Chrome ({hint.offer.profileName}) is signed in to {hint.site}; this browser is not.
          </span>
          <Button type="button" size="sm" variant="primary" disabled={importing} onClick={() => void copyChromeSignIn()}>
            {importing ? <Spinner /> : null} Use Chrome's sign-in
          </Button>
          <IconButton
            type="button"
            size="sm"
            label={`Not now for ${hint.site}`}
            title="Not now"
            onClick={() => {
              declinedSites.add(hint.site);
              setHint(null);
            }}
          >
            <Icon name="x" size={11} />
          </IconButton>
        </Banner>
      ) : null}
      {chromeBusy ? (
        <Banner tone="info" className="browser-note" role="status">
          <Spinner />
          <span>Connecting to your Chrome… If Chrome asks whether to allow the connection, allow it there.</span>
        </Banner>
      ) : null}
      {chromeNote ? (
        <Banner tone={chromeNote.ok ? "neutral" : "warn"} className="browser-note" role="status">
          <Icon name={chromeNote.ok ? "check" : "alert"} size={13} />
          <span>{chromeNote.text}</span>
          {chromeNote.ok ? null : (
            <Button type="button" size="sm" onClick={() => void userChromeOpenSettings().catch((e) => setError(errText(e)))}>
              Open Chrome's setting
            </Button>
          )}
          <IconButton type="button" size="sm" label="Dismiss Chrome note" title="Dismiss" onClick={() => setChromeNote(null)}>
            <Icon name="x" size={11} />
          </IconButton>
        </Banner>
      ) : null}
      {download ? (
        <Banner tone="neutral" className="browser-note" role="status">
          <Icon name={download.state === "canceled" ? "alert" : download.state === "completed" ? "check" : "loader"} size={13} />
          <span>
            {download.state === "started"
              ? `Downloading ${download.file}…`
              : download.state === "completed"
                ? `Saved ${download.file} to Downloads.`
                : `The download of ${download.file} stopped.`}
          </span>
          {download.state === "completed" && download.path ? (
            <Button type="button" size="sm" onClick={() => download.path && void browserShowDownload(download.path, sessionId).catch((e) => setError(errText(e)))}>
              Show in Finder
            </Button>
          ) : null}
          <IconButton type="button" size="sm" label="Dismiss download" title="Dismiss" onClick={() => activity.dismissDownload(download)}>
            <Icon name="x" size={11} />
          </IconButton>
        </Banner>
      ) : null}
      {notice ? (
        <Banner tone="neutral" className="browser-note" role="status">
          <Icon name="check" size={13} />
          <span>{notice}</span>
          <IconButton type="button" size="sm" label="Dismiss" title="Dismiss" onClick={() => setNotice(null)}>
            <Icon name="x" size={11} />
          </IconButton>
        </Banner>
      ) : null}
      <div ref={body} className="browser-body" data-testid="browser-body">
        {engine === "chromium" && activeTab ? (
          <ChromeView
            tab={activeTab.id}
            io={{
              frames: (onFrame) => browserFrames(onFrame, sessionId),
              frame: (id) => browserFrame(id, sessionId),
              input: (id, e) => browserInput(id, e, sessionId),
            }}
            cursor={cursor?.id === activeTab.id ? cursor.cursor : undefined}
            menu={
              menu?.id === activeTab.id
                ? menu
                : contextMenu?.id === activeTab.id
                  ? { options: contextItems.map((i) => ({ label: i.label, disabled: false, group: "" })), selected: -1 }
                  : null
            }
            onMenuPick={menu?.id === activeTab.id ? pickOption : runContextAction}
            picker={valuePicker?.id === activeTab.id ? valuePicker : null}
            onPickerDone={finishPicker}
          />
        ) : null}
        {restore === "loading" ? (
          <div className="panel-empty" role="status"><Spinner /> <span>Restoring browser tabs…</span></div>
        ) : restore === "failed" ? (
          <div className="panel-empty">
            <Button type="button" onClick={() => {
              setError(null);
              setRestore("loading");
              setListAttempt((n) => n + 1);
            }}>Retry loading browser tabs</Button>
          </div>
        ) : !activeTab ? (
          <div className="panel-empty">
            <span>{remoteHost ? `Open a development server on ${remoteHost} using localhost:5173, or enter a web address.` : "Type a local dev server address (localhost:5173) or any http(s) address. Sign-ins made here stay in this browser; the ↗ button opens a page in Chrome with your own."}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}

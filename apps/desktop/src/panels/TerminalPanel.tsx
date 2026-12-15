import { panelSessionScope } from "./panelSessionScope";
import { Button, IconButton } from "../components/Button";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toasts";
import { onAgentTerminal, ptyClose, ptyList, ptyOpen, ptyOpenCommand, type PtyTab } from "../platform/panels";
import { notifyTabClosed, onCloseTabRequest, onRunRequest, onShowTab, runFailed, runOpened, runTabTitle } from "./panelBus";
import { TermView } from "./TermView";
import { StreamView } from "./StreamView";
import { onStreamTab, type StreamTab } from "./streamTabs";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Terminal tabs of the side panel. The PTYs belong to the window and outlive this view. */
export function TerminalPanel({ cwd, sessionId = null, visible = true }: { cwd: string; sessionId?: string | null; visible?: boolean }) {
  const toast = useToast();
  const [tabs, setTabs] = useState<PtyTab[]>([]);
  const [selected, setSelected] = useState<ReadonlyMap<string | null, number | string>>(() => new Map());
  const [shellErrors, setShellErrors] = useState<ReadonlyMap<string | null, string>>(() => new Map());
  const [attachErrors, setAttachErrors] = useState<ReadonlyMap<number, string>>(() => new Map());
  const [listError, setListError] = useState<string | null>(null);
  const [listenerError, setListenerError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  // Read-only tabs fed by the app (a background task's output); one of them is shown when `activeStream` is set.
  const [streams, setStreams] = useState<Array<StreamTab & { ended: boolean }>>([]);
  const shownTabs = tabs.filter((t) => t.sessionId == null || t.sessionId === sessionId);
  const shownStreams = streams.filter((t) => t.sessionId == null || panelSessionScope(t.sessionId) === sessionId);
  const selection = selected.get(sessionId);
  const active = shownTabs.find((t) => t.id === selection)?.id ?? shownTabs.at(-1)?.id ?? null;
  // After a stream closes, prefer another visible stream before falling back to a shell.
  const activeStream = (typeof selection === "string" || active === null)
    ? (shownStreams.find((t) => t.key === selection) ?? shownStreams.at(-1))?.key ?? null
    : null;
  const error = (active === null ? null : attachErrors.get(active)) ?? shellErrors.get(sessionId) ?? listError ?? listenerError;
  const currentScope = useRef(sessionId);
  currentScope.current = sessionId;
  const opening = useRef(new Set<string | null>());
  const initialScope = useRef(sessionId);
  const mayBootstrap = useRef(true);
  const focus = useCallback((scope: string | null, id: number | string) => {
    setSelected((old) => new Map(old).set(scope, id));
  }, []);
  const receive = useCallback((tab: PtyTab, focusScope = tab.sessionId ?? currentScope.current) => {
    setTabs((list) => list.some((t) => t.id === tab.id) ? list : [...list, tab]);
    focus(focusScope, tab.id);
    // A tab arrived, so the host answers again: a failed enumeration before it is no longer the news.
    setListError(null);
  }, [focus]);

  // Store the failure under the initiating scope, even when a shared bootstrap shell was requested.
  const openShell = useCallback(async (owner: string | null, scope: string | null) => {
    if (opening.current.has(owner)) return;
    opening.current.add(owner);
    try {
      const tab = await ptyOpen(cwd, 80, 24, owner);
      receive({ ...tab, sessionId: owner }, scope);
      // The user has a working shell; an earlier failure to listen for agent tabs was shown already.
      setListenerError(null);
      setShellErrors((old) => {
        const next = new Map(old);
        next.delete(scope);
        return next;
      });
    } catch (e) {
      setShellErrors((old) => new Map(old).set(scope, errText(e)));
    } finally {
      opening.current.delete(owner);
    }
  }, [cwd, receive]);
  const newShell = () => {
    mayBootstrap.current = false;
    void openShell(sessionId, sessionId);
  };

  // PTY enumeration and its errors are project-wide, not a request for the selected session.
  useEffect(() => {
    let live = true;
    setLoaded(false);
    setListError(null);
    ptyList()
      .then((list) => {
        if (!live) return;
        setLoaded(true);
        if (list.length > 0) {
          // A run tab opened meanwhile stays (the list may have been taken before it existed).
          setTabs((t) => [...list, ...t.filter((x) => !list.some((y) => y.id === x.id))]);
        }
      })
      .catch((e) => {
        if (!live) return;
        setLoaded(true);
        setListError(errText(e));
      });
    return () => {
      live = false;
    };
  }, [cwd]);

  useEffect(() => {
    let off: (() => void) | null = null;
    let live = true;
    void onAgentTerminal((tab) => {
      if (live) receive(tab);
    }).then((u) => (live ? (off = u) : u())).catch((e) => {
      if (live) setListenerError(errText(e));
    });
    return () => {
      live = false;
      off?.();
    };
  }, [receive]);

  // Run buttons (flow 523): a tab of its own whose process is the login shell running exactly the
  // command, in the project root; no other tab gets any input. Its end reaches the run tracker through
  // `panel://pty-exit`.
  useEffect(() => {
    let live = true;
    const off = onRunRequest((request) => {
      const owner = panelSessionScope(request.sessionId ?? null);
      const scope = owner ?? currentScope.current;
      mayBootstrap.current = false;
      void ptyOpenCommand(cwd, request.command, runTabTitle(request.command), 80, 24, owner).then(
        (tab) => {
          if (live) receive({ ...tab, sessionId: owner }, scope);
          runOpened(request, tab);
        },
        (e: unknown) => {
          const message = errText(e);
          if (live && currentScope.current === scope) toast({ level: "error", title: "Could not run the command", body: message });
          runFailed(request, message);
        },
      );
    });
    return () => { live = false; off(); };
  }, [cwd, receive, toast]);

  // `/delegate`: a tab opened by the app; shown and focused.
  useEffect(() => onShowTab(receive), [receive]);

  const closeRef = useRef<(id: number) => void>(() => {});
  function close(id: number) {
    notifyTabClosed(id);
    void ptyClose(id).catch(() => {});
    setTabs((t) => t.filter((x) => x.id !== id));
    setAttachErrors((old) => {
      if (!old.has(id)) return old;
      const next = new Map(old);
      next.delete(id);
      return next;
    });
  }

  closeRef.current = close;
  // A model-started `/delegate` run that returned its answer: its tab closes like the user's close button.
  useEffect(() => onCloseTabRequest((id) => closeRef.current(id)), []);
  const markExited = (id: number, code: number | null) =>
    setTabs((t) => t.map((x) => (x.id === id ? { ...x, running: false, exitCode: code } : x)));

  useEffect(
    () =>
      onStreamTab((tab) => {
        setStreams((s) => (s.some((x) => x.key === tab.key) ? s : [...s, { ...tab, ended: false }]));
        focus(tab.sessionId == null ? currentScope.current : panelSessionScope(tab.sessionId), tab.key);
      }),
    [focus],
  );
  // The first visible panel may bootstrap one shared shell for an empty project. Neither a
  // session change nor closing an existing tab should ever trigger another shell. A failed enumeration
  // does not use the bootstrap up: it may still run once the list is read (a new project root).
  useEffect(() => {
    if (sessionId !== initialScope.current) mayBootstrap.current = false;
    if (!mayBootstrap.current || !visible || !loaded || listError !== null) return;
    mayBootstrap.current = false;
    if (tabs.length === 0 && streams.length === 0) void openShell(null, sessionId);
  }, [listError, loaded, openShell, sessionId, streams.length, tabs.length, visible]);

  const closeStream = (key: string) => setStreams((s) => s.filter((x) => x.key !== key));

  return (
    <div className="term-panel">
      <div className="panel-tabs" role="tablist" aria-label="Terminal tabs">
        {shownStreams.map((s) => (
          <div key={s.key} className={`panel-tab${s.key === activeStream ? " is-active" : ""}${s.ended ? " is-exited" : ""}`}>
            <button role="tab" aria-selected={s.key === activeStream} className="panel-tab-btn" onClick={() => focus(sessionId, s.key)} title={s.detail ?? s.title}>
              <Icon name="list" size={12} />
              <span className="truncate">{s.title}</span>
            </button>
            <IconButton size="sm" onClick={() => closeStream(s.key)} label={`Close ${s.title}`} title="Close tab (the task keeps running)">
              <Icon name="x" size={11} />
            </IconButton>
          </div>
        ))}
        {shownTabs.map((t) => (
          <div key={t.id} className={`panel-tab${t.id === active && activeStream === null ? " is-active" : ""}${t.running ? "" : " is-exited"}`}>
            <button role="tab" aria-selected={t.id === active && activeStream === null} className="panel-tab-btn" onClick={() => focus(sessionId, t.id)} title={t.cwd}>
              <Icon name={t.owner === "agent" ? "sparkle" : "terminal"} size={12} />
              <span className="truncate">{t.title}</span>
            </button>
            <IconButton size="sm" onClick={() => close(t.id)} label={`Close ${t.title}`} title="Close tab">
              <Icon name="x" size={11} />
            </IconButton>
          </div>
        ))}
        <IconButton size="sm" onClick={newShell} label="New terminal" title="New terminal">
          <Icon name="plus" size={13} />
        </IconButton>
      </div>
      <div className="term-body">
        {tabs.map((t) => (
          <TermView key={t.id} id={t.id} active={visible && t.id === active && activeStream === null}
            onExit={(code) => markExited(t.id, code)} onError={(message) => setAttachErrors((old) => new Map(old).set(t.id, message))} />
        ))}
        {streams.map((s) => (
          <StreamView
            key={s.key}
            source={s.source}
            active={visible && s.key === activeStream}
            onEnd={() => setStreams((all) => all.map((x) => (x.key === s.key ? { ...x, ended: true } : x)))}
          />
        ))}
        {activeStream !== null ? null : error ? (
          <div className="panel-empty" role="alert">
            <Icon name="alert" size={16} />
            <span>{error}</span>
          </div>
        ) : loaded && shownTabs.length === 0 && shownStreams.length === 0 ? (
          <div className="panel-empty">
            <Button size="sm" onClick={newShell}>
              <Icon name="plus" size={13} /> New terminal
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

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
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  // Read-only tabs fed by the app (a background task's output); one of them is shown when `activeStream` is set.
  const [streams, setStreams] = useState<Array<StreamTab & { ended: boolean }>>([]);
  const shownTabs = tabs.filter((t) => t.sessionId == null || t.sessionId === sessionId);
  const shownStreams = streams.filter((t) => t.sessionId == null || panelSessionScope(t.sessionId) === sessionId);
  const selection = selected.get(sessionId);
  const activeStream = shownStreams.find((t) => t.key === selection)?.key ?? null;
  const active = shownTabs.find((t) => t.id === selection)?.id ?? shownTabs.at(-1)?.id ?? null;
  const currentScope = useRef(sessionId);
  currentScope.current = sessionId;
  const opening = useRef(new Map<string | null, Promise<PtyTab>>());
  const runRequested = useRef(new Set<string | null>());
  const openedShell = useRef(new Set<string | null>());
  const focus = useCallback((scope: string | null, id: number | string) => {
    setSelected((old) => new Map(old).set(scope, id));
  }, []);
  const receive = useCallback((tab: PtyTab) => {
    setTabs((list) => list.some((t) => t.id === tab.id) ? list : [...list, tab]);
    focus(tab.sessionId ?? currentScope.current, tab.id);
  }, [focus]);

  /** A shell belongs to the session selected when it was requested. */
  const open = useCallback((scope: string | null): Promise<PtyTab> => {
    const pending = opening.current.get(scope);
    if (pending) return pending;
    const request = ptyOpen(cwd, 80, 24, scope).then((tab) => {
      receive({ ...tab, sessionId: scope });
      if (currentScope.current === scope) setError(null);
      return tab;
    }).finally(() => opening.current.delete(scope));
    opening.current.set(scope, request);
    return request;
  }, [cwd, receive]);

  // Tabs that already run (the panel was closed and reopened), or a first one.
  useEffect(() => {
    let live = true;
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
        setError(errText(e));
      });
    return () => {
      live = false;
    };
  }, [cwd]);

  useEffect(() => {
    setError(null);
  }, [sessionId]);

  useEffect(() => {
    if (!visible || !loaded || shownTabs.length || shownStreams.length || runRequested.current.has(sessionId) || openedShell.current.has(sessionId)) return;
    openedShell.current.add(sessionId);
    void open(sessionId).catch((e) => { if (currentScope.current === sessionId) setError(errText(e)); });
  }, [loaded, open, sessionId, shownStreams.length, shownTabs.length, visible]);

  useEffect(() => {
    let off: (() => void) | null = null;
    let live = true;
    void onAgentTerminal((tab) => {
      if (live) receive(tab);
    }).then((u) => (live ? (off = u) : u()));
    return () => {
      live = false;
      off?.();
    };
  }, [receive]);

  // Run buttons (flow 523): a tab of its own whose process is the login shell running exactly the
  // command, in the project root; no other tab gets any input. Its end reaches the run tracker through
  // `panel://pty-exit`.
  useEffect(
    () =>
      onRunRequest((request) => {
        const scope = panelSessionScope(request.sessionId ?? null);
        runRequested.current.add(scope ?? currentScope.current);
        void ptyOpenCommand(cwd, request.command, runTabTitle(request.command), 80, 24, scope).then(
          (t) => {
            receive({ ...t, sessionId: scope });
            if (currentScope.current === scope || scope === null) setError(null);
            runOpened(request, t);
          },
          (e: unknown) => {
            toast({ level: "error", title: "Could not run the command", body: errText(e) });
            runFailed(request, errText(e));
          },
        );
      }),
    [cwd, receive, toast],
  );

  // `/delegate`: a tab opened by the app; shown and focused.
  useEffect(() => onShowTab(receive), [receive]);

  const closeRef = useRef<(id: number) => void>(() => {});
  function close(id: number) {
    notifyTabClosed(id);
    void ptyClose(id).catch(() => {});
    setTabs((t) => t.filter((x) => x.id !== id));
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
        <IconButton size="sm" onClick={() => void open(sessionId).catch((e) => setError(errText(e)))} label="New terminal" title="New terminal">
          <Icon name="plus" size={13} />
        </IconButton>
      </div>
      <div className="term-body">
        {tabs.map((t) => (
          <TermView key={t.id} id={t.id} active={visible && t.id === active && activeStream === null} onExit={(code) => markExited(t.id, code)} onError={setError} />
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
            <Button size="sm" onClick={() => void open(sessionId).catch((e) => setError(errText(e)))}>
              <Icon name="plus" size={13} /> New terminal
            </Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

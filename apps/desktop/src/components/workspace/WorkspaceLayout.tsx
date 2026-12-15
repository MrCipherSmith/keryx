import { useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useOverlayOpen } from "../ui";
import { Button } from "../Button";
import { ResizeHandle } from "./ResizeHandle";
import { MIN_DETAIL_WIDTH, MIN_MAIN_WIDTH, usePanelWidth, type WorkspaceModule } from "./usePanelWidth";
import "./workspace.css";

interface Props {
  module: WorkspaceModule;
  selectionKey: string | null;
  main: ReactNode;
  detail: ReactNode;
  onClose: () => void;
  detailLabel?: string;
}

export function WorkspaceLayout({ module, selectionKey, main, detail, onClose, detailLabel = "Details" }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const initiator = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  const lastDetailFocus = useRef<HTMLElement | null>(null);
  const lastWorkspaceFocus = useRef<HTMLElement | null>(null);
  const focusBeforeResize = useRef<HTMLElement | null>(null);
  const overlayAbove = useOverlayOpen();
  const [available, setAvailable] = useState(0);
  const [maximized, setMaximized] = useState(false);
  const { width, setWidth, commitWidth } = usePanelWidth(module);
  const open = selectionKey !== null;
  const narrow = available < MIN_MAIN_WIDTH + MIN_DETAIL_WIDTH;
  const hideMain = open && (narrow || maximized);
  const max = Math.max(MIN_DETAIL_WIDTH, available - MIN_MAIN_WIDTH);
  const visibleWidth = Math.min(max, Math.max(MIN_DETAIL_WIDTH, width));

  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setAvailable(element.getBoundingClientRect().width);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (!entry) return;
      const active = document.activeElement;
      // Removing the focused control can fire blur during the DOM commit.
      focusBeforeResize.current = active instanceof HTMLElement && element.contains(active) ? active : null;
      setAvailable(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (open && !wasOpen.current) {
      const active = document.activeElement;
      initiator.current = active instanceof HTMLElement && mainRef.current?.contains(active) ? active : null;
      (detailRef.current?.querySelector<HTMLElement>("[data-workspace-heading]") ?? detailRef.current)?.focus();
    } else if (!open && wasOpen.current) {
      setMaximized(false);
      const target = initiator.current;
      if (target?.isConnected && !target.closest("[hidden], [inert]")) target.focus();
      if (!target || document.activeElement !== target) mainRef.current?.querySelector<HTMLElement>('[data-workspace-focus-fallback], input[type="search"], h1[tabindex], h2[tabindex]')?.focus();
      initiator.current = null;
    }
    wasOpen.current = open;
  }, [open]);
  useLayoutEffect(() => {
    if (open && lastDetailFocus.current && !lastDetailFocus.current.isConnected && document.activeElement === document.body) {
      (detailRef.current?.querySelector<HTMLElement>("[data-workspace-heading]") ?? detailRef.current)?.focus();
    }
  }, [selectionKey]);
  useLayoutEffect(() => {
    if (hideMain && mainRef.current?.contains(document.activeElement)) {
      (detailRef.current?.querySelector<HTMLElement>("[data-workspace-heading]") ?? detailRef.current)?.focus();
    }
  }, [hideMain]);
  useLayoutEffect(() => {
    const target = lastWorkspaceFocus.current ?? focusBeforeResize.current;
    focusBeforeResize.current = null;
    if (open && target && !target.isConnected && document.activeElement === document.body) {
      (detailRef.current?.querySelector<HTMLElement>("[data-workspace-heading]") ?? detailRef.current)?.focus();
    }
  }, [open, available, hideMain]);
  function keyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || overlayAbove()) return;
    const target = event.target;
    if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;
    if (!open || (!detailRef.current?.contains(target) && !target.matches(".workspace-resize"))) return;
    const nested = target.closest('[role="menu"], [role="dialog"], [role="alertdialog"]');
    if (nested && event.currentTarget.contains(nested)) return;
    event.preventDefault();
    onClose();
  }
  return <div ref={container} className="workspace-layout" onKeyDown={keyDown}
    onFocusCapture={event => { if (event.target instanceof HTMLElement) lastWorkspaceFocus.current = event.target; }}
    onBlurCapture={event => { if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget)) lastWorkspaceFocus.current = null; }}>
    <div ref={mainRef} className="workspace-main" hidden={hideMain}>{main}</div>
    {open && <>
      {!hideMain && max > MIN_DETAIL_WIDTH && <ResizeHandle width={visibleWidth} preferredWidth={width} min={MIN_DETAIL_WIDTH} max={max} onChange={setWidth} onCommit={commitWidth} />}
      <section ref={detailRef} className="workspace-detail" role="region" aria-label={detailLabel} tabIndex={-1}
        style={hideMain ? undefined : { width: visibleWidth }}
        onFocusCapture={event => { if (event.target instanceof HTMLElement) lastDetailFocus.current = event.target; }}
        onBlurCapture={event => { if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) lastDetailFocus.current = null; }}>
        <div className="workspace-controls">
          {narrow && <Button type="button" size="sm" onClick={onClose}>Back</Button>}
          {!narrow && <Button type="button" size="sm" aria-label={maximized ? "Restore details" : "Maximize details"} onClick={() => setMaximized(value => !value)}>{maximized ? "Restore" : "Maximize"}</Button>}
          <Button type="button" size="sm" aria-label="Close details" onClick={onClose}>Close</Button>
        </div>
        {detail}
      </section>
    </>}
  </div>;
}

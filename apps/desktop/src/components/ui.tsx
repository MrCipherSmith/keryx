// Shared primitives: overlays with focus management, empty states, spinners.

import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type DependencyList, type EffectCallback, type ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

// Same pattern as Tabs: choose on every call, not at module load. The kit gallery SSRs Dialogs where a layout
// effect only prints a warning; a test process may load this module with a document and later render without one.
function useIsomorphicLayoutEffect(effect: EffectCallback, deps: DependencyList): void {
  const useChosenEffect = typeof document === "undefined" ? useEffect : useLayoutEffect;
  useChosenEffect(effect, deps);
}

// Every alternative leaves out tabindex="-1": a control the Tab key skips (one tab of a roving-tabindex row, a Retry
// button kept out of the order) is not where the trap starts or ends, nor where focus lands on open.
const FOCUSABLE = [
  'button:not([disabled]):not([tabindex="-1"])',
  '[href]:not([tabindex="-1"])',
  'input:not([disabled]):not([tabindex="-1"])',
  'select:not([disabled]):not([tabindex="-1"])',
  'textarea:not([disabled]):not([tabindex="-1"])',
  'details > summary:first-of-type:not([tabindex="-1"])',
  '[tabindex]:not([tabindex="-1"])',
].join(", ");

/** Traps Tab inside `ref`, focuses the first field (or `[data-autofocus]`), restores focus on unmount. */
export function useFocusTrap(ref: React.RefObject<HTMLElement>, active = true, focusRoot = false) {
  useEffect(() => {
    if (!active) return;
    const root = ref.current;
    if (!root) return;
    const before = document.activeElement as HTMLElement | null;
    const target = focusRoot ? null : (root.querySelector<HTMLElement>("[data-autofocus]") ?? root.querySelector<HTMLElement>(FOCUSABLE));
    (target ?? root).focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const items = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && (document.activeElement === root || document.activeElement === first)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    root.addEventListener("keydown", onKey);
    return () => {
      root.removeEventListener("keydown", onKey);
      if (before && document.contains(before)) before.focus();
    };
  }, [ref, active, focusRoot]);
}

/** One overlay layer on the Esc stack: its handler, read when Esc reaches it (`null` holds the layer without closing). */
export interface OverlayLayer {
  readonly current: (() => void) | null;
}

// Esc closes only the topmost layer: layers register on a stack in mount order.
const escapeStack: OverlayLayer[] = [];

function onEscapeKey(e: KeyboardEvent) {
  if (e.key !== "Escape" || e.isComposing || e.defaultPrevented) return;
  const top = escapeStack[escapeStack.length - 1];
  if (!top) return;
  e.preventDefault();
  top.current?.();
}

/**
 * Register a layer; `null` holds the layer (it blocks lower ones) without closing. Returns the layer's stack entry, made
 * once per mount, so a `Dialog` can hand it to its content (`useOverlayOpen`).
 *
 * Registration is a layout effect so `overlayOpen()` is true before paint: native Browser webviews that hide under an
 * overlay must not cover the dialog's buttons for a frame (or for the whole time a late effect + async layout leave them up).
 */
export function useEscape(handler: (() => void) | null): OverlayLayer {
  const ref = useRef(handler);
  ref.current = handler;
  const [entry] = useState<OverlayLayer>(() => ({ get current() { return ref.current; } }));
  useIsomorphicLayoutEffect(() => {
    if (!escapeStack.length) window.addEventListener("keydown", onEscapeKey);
    escapeStack.push(entry);
    overlayListeners.forEach((l) => l());
    return () => {
      const i = escapeStack.indexOf(entry);
      if (i >= 0) escapeStack.splice(i, 1);
      if (!escapeStack.length) window.removeEventListener("keydown", onEscapeKey);
      overlayListeners.forEach((l) => l());
    };
  }, [entry]);
  return entry;
}

/** The layer a component is drawn in: the nearest enclosing `Dialog` or `Sheet`, or null outside any. */
const OverlayLayerContext = createContext<OverlayLayer | null>(null);

const overlayListeners = new Set<() => void>();

/** Called whenever an overlay layer opens or closes (native views laid over the page hide under one). */
export function onOverlayChange(listener: () => void): () => void {
  overlayListeners.add(listener);
  return () => overlayListeners.delete(listener);
}

/** True while any overlay layer is open (global shortcuts back off). */
export function overlayOpen(): boolean {
  return escapeStack.length > 0;
}

/**
 * `overlayOpen` for a component that may itself be drawn inside a layer (a board inside the full-window board modal):
 * the returned check is true while a layer sits above the nearest enclosing `Dialog` or `Sheet`, so that layer does not
 * count. Outside any layer it is `overlayOpen()`. A layer that is not on the stack (its effect has not run yet, or it is
 * leaving) cannot tell what is above it, so the check falls back to `overlayOpen()`. Call the result when the event
 * happens, not during render: the stack changes without rendering the caller.
 */
export function useOverlayOpen(): () => boolean {
  const layer = useContext(OverlayLayerContext);
  return useCallback(() => {
    if (!layer) return overlayOpen();
    const index = escapeStack.indexOf(layer);
    return index < 0 ? overlayOpen() : index < escapeStack.length - 1;
  }, [layer]);
}

interface DialogBaseProps {
  title: ReactNode;
  icon?: IconName;
  tone?: "default" | "danger" | "warn";
  onClose: (() => void) | null;
  children: ReactNode;
  footer?: ReactNode;
  overlayClassName?: string;
  /** Name and focus target for a dialog's scrollable details. */
  bodyLabel?: string;
  /** Esc is handled by the caller (permission dialogs answer instead of closing). */
  ownEscape?: boolean;
  /** Focus the dialog container instead of a control, so a stray Enter cannot hit a default action. */
  focusRoot?: boolean;
  /** Key handling scoped to the dialog: only events whose target is inside it arrive here. */
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  /** Controls drawn at the end of the header, beside the title (the item modal's stepping, links and Close). */
  headerActions?: ReactNode;
}

/** How much of the window the dialog takes. `width` belongs to the `default` size only: with `wide` or `full` it is a type error. */
type DialogSizing =
  | {
      /** `default` is a question or a short form, `width` pixels across and as tall as its content. */
      size?: "default";
      /** Pixels across (460 when left out). */
      width?: number;
    }
  | {
      /**
       * `wide` is a working surface: up to 1120px across and as tall as its content, up to the window less a margin; its body
       * scrolls past that, and a body that must fill the window wants `full`. `full` fills the window less a margin, and its
       * body takes all the room between header and footer. Both set their own size in the stylesheet.
       */
      size: "wide" | "full";
      width?: never;
    };

type DialogProps = DialogBaseProps & DialogSizing;

export function Dialog({ title, icon, tone = "default", onClose, children, footer, width = 460, size = "default", overlayClassName, bodyLabel, ownEscape, focusRoot, onKeyDown, headerActions }: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const id = useId();
  useFocusTrap(ref, true, focusRoot);
  const layer = useEscape(ownEscape ? null : onClose);
  // `wide` and `full` are sized by styles/components.css from `data-size` on the overlay: no inline width. The type refuses a
  // `width` with them; a caller that gets one past the type still has it dropped here.
  const sized = size !== "default";
  return (
    // The content's overlay checks (`useOverlayOpen`) count only the layers above this one.
    <OverlayLayerContext.Provider value={layer}>
      {/* The backdrop never dismisses (an accidental click must not decline a request) and never steals focus. */}
      <div
        className={overlayClassName ? `overlay ${overlayClassName}` : "overlay"}
        data-size={sized ? size : undefined}
        onMouseDown={(e) => e.target === e.currentTarget && e.preventDefault()}
      >
        <div
          ref={ref}
          className={`dialog tone-${tone}`}
          role="dialog"
          aria-modal="true"
          aria-labelledby={id}
          tabIndex={-1}
          style={sized ? undefined : { width }}
          onKeyDown={onKeyDown}
        >
          <header className="dialog-head">
            {icon ? (
              <span className="dialog-icon">
                <Icon name={icon} size={18} />
              </span>
            ) : null}
            <h2 id={id}>{title}</h2>
            {headerActions}
          </header>
          <div className="dialog-body" role={bodyLabel ? "region" : undefined} aria-label={bodyLabel} tabIndex={bodyLabel ? 0 : undefined}>{children}</div>
          {footer ? <footer className="dialog-foot">{footer}</footer> : null}
        </div>
      </div>
    </OverlayLayerContext.Provider>
  );
}

interface SheetProps {
  label: string;
  onClose: () => void;
  children: ReactNode;
  width?: number;
}

/** A side sheet over the right edge; Esc and the scrim close it. */
export function Sheet({ label, onClose, children, width = 560 }: SheetProps) {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  const layer = useEscape(onClose);
  return (
    <OverlayLayerContext.Provider value={layer}>
      <div className="sheet-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
        <aside ref={ref} className="sheet" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} style={{ width }}>
          {children}
        </aside>
      </div>
    </OverlayLayerContext.Provider>
  );
}

export function Spinner({ size = 14, label }: { size?: number; label?: string }) {
  return (
    <span className="spinner" role={label ? "status" : undefined} aria-label={label}>
      <Icon name="loader" size={size} strokeWidth={2} />
    </span>
  );
}

export function EmptyState({
  icon,
  title,
  children,
  actions,
}: {
  icon: IconName;
  title: string;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Icon name={icon} size={22} />
      </span>
      <h3>{title}</h3>
      {children ? <div className="empty-body">{children}</div> : null}
      {actions ? <div className="empty-actions">{actions}</div> : null}
    </div>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

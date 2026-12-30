import { useLayoutEffect, useRef, type FocusEvent, type RefObject } from "react";

/**
 * Closing and focus for a popover anchored to a button: a press outside both closes it, and focus goes back to the
 * anchor when the popover goes away while focus is still inside it (Escape, a selection). `leave` says that focus is
 * on its way elsewhere and must stay there. Spread `focusProps` on the popover's root.
 */
export function usePopoverFocus(ref: RefObject<HTMLElement>, anchor: HTMLElement | null, onClose: () => void) {
  const closeRef = useRef(onClose);
  useLayoutEffect(() => { closeRef.current = onClose; });

  const inside = useRef(false);
  useLayoutEffect(() => {
    if (!anchor) return;
    return () => {
      if (inside.current) anchor.focus();
    };
  }, [anchor]);

  useLayoutEffect(() => {
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor?.contains(t)) return;
      inside.current = false;
      closeRef.current();
    };
    window.addEventListener("mousedown", onDown, true);
    return () => window.removeEventListener("mousedown", onDown, true);
  }, [anchor, ref]);

  return {
    closeRef,
    leave: () => { inside.current = false; },
    focusProps: {
      onFocus: () => { inside.current = true; },
      onBlur: (e: FocusEvent<HTMLElement>) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) inside.current = false; },
    },
  };
}

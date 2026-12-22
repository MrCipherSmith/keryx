import { useEffect, useRef, useState } from "react";

/**
 * Moves focus to a named element after the next render, for elements that mount or change with the
 * result of an action. With `within`, only while focus is still inside that area or lost to the page
 * body: a reply that lands later must not take focus from a control the person has moved to.
 *
 * A request lives for that one render. If the element is not on the page then, the request is
 * dropped: kept, it would fire whenever the element appeared later and take focus from wherever the
 * person had put it by then.
 */
export function useFocusAfterRender() {
  const elements = useRef(new Map<string, HTMLElement>());
  const wanted = useRef<{ target: string; within?: string } | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    const next = wanted.current;
    if (!next) return;
    wanted.current = null;
    const element = elements.current.get(next.target);
    if (!element) return;
    if (next.within) {
      const active = document.activeElement;
      const area = elements.current.get(next.within);
      if (active && active !== document.body && !area?.contains(active)) return;
    }
    element.focus();
  });
  return {
    focus(target: string, within?: string) {
      wanted.current = { target, within };
      setTick((tick) => tick + 1);
    },
    register: (target: string) => (element: HTMLElement | null) => {
      if (element) elements.current.set(target, element);
      else elements.current.delete(target);
    },
  };
}

/** True while the component is mounted: a reply that lands after its view was left sets no state. */
export function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return mounted;
}

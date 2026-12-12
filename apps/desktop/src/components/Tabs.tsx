// The kit's tab row: one way to say "this surface has several views of the same thing, show one". Its
// box and looks live in styles/components.css (`.tabstrip`, `.tabstrip-tab`); nothing else spells those
// class names. The older `.tab` / `.tabs` rules on the flow, review and metaproject screens are a
// separate family and stay as they are until a screen moves to this component.
//
// Controlled (`value` / `onChange`) and WAI-ARIA tabs with automatic activation: the arrow keys move
// focus and choose in one step, so the panel never lags behind the focused tab. The row never wraps; it
// scrolls sideways and keeps the chosen tab in view by moving its own scrollLeft, never an ancestor's.

import { useEffect, useLayoutEffect, useRef, type DependencyList, type EffectCallback, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { Icon, type IconName } from "./Icon";
import { Badge } from "./Status";

export interface TabItem<Id extends string = string> {
  /** What `value` and `onChange` carry; with an `idBase`, also the end of the tab's DOM id. Unique within the row. */
  id: Id;
  /** What the tab says. Keep it short: the row never wraps, it scrolls. */
  label: ReactNode;
  /** A 14px icon before the label. Decorative: the label names the tab. */
  icon?: IconName;
  /** A number after the label, drawn as a neutral `Badge`. A count of 0 is shown. */
  count?: number;
  /** What the count counts ("running"). A screen reader then reads "3 running" and skips the visible badge. Ignored without a `count`. */
  countLabel?: string;
  /** Cannot be chosen by pointer or key, and is dimmed. A disabled tab that is the `value` stays marked as chosen. */
  disabled?: boolean;
}

export interface TabsProps<Id extends string = string> {
  /** Names the tab list for a screen reader ("Flow sections"): a row of tabs has no heading of its own. */
  label: string;
  /** The tabs, left to right. Keep the array stable between renders: a new array brings the chosen tab back into view, even if the user scrolled it away. */
  tabs: readonly TabItem<Id>[];
  /** The id of the chosen tab, or `null` when none is chosen yet (Tab then lands on the first enabled tab). */
  value: Id | null;
  /** The user chose a tab, by click or by arrow, Home or End key. Not called for the tab that is already `value`. */
  onChange: (id: Id) => void;
  /**
   * Ties each tab to its panel: tab ids become `${idBase}-tab-${id}` and the chosen tab gets `aria-controls`
   * pointing at the id `tabPanelProps(idBase, id)` gives the panel. Omit when the content is not a separate panel.
   */
  idBase?: string;
  /** Placement only (margin, grid area, flex): the row's size and look belong to the kit (DESIGN.md rule 2). */
  className?: string;
}

/** The props the panel of tab `id` needs, so that its tab names it and the tab points at it. Spread them on the element that holds the chosen tab's content. */
export function tabPanelProps(idBase: string, id: string): { id: string; role: "tabpanel"; "aria-labelledby": string } {
  return { id: `${idBase}-panel-${id}`, role: "tabpanel", "aria-labelledby": `${idBase}-tab-${id}` };
}

// The gallery renders on the server, where a layout effect only prints a warning. The choice is made on every call,
// not once when the module loads: a process that loads this module with a document and renders it later without one
// (a test run) must still get the plain effect. It is constant within one environment, so the order of hooks is stable.
function useIsomorphicLayoutEffect(effect: EffectCallback, deps: DependencyList): void {
  const useChosenEffect = typeof document === "undefined" ? useEffect : useLayoutEffect;
  useChosenEffect(effect, deps);
}

/**
 * Scrolls the row, and only the row, by as much as it takes to show the chosen tab; a tab already in view moves nothing.
 * Not `scrollIntoView`: that scrolls every ancestor too, the page included.
 */
function revealChosen(row: HTMLElement): void {
  const chosen = row.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
  if (!chosen) return;
  const rowBox = row.getBoundingClientRect();
  const tabBox = chosen.getBoundingClientRect();
  const clippedLeft = rowBox.left - tabBox.left;
  const clippedRight = tabBox.right - rowBox.right;
  // Clipped on the right: only as far as the tab's own left edge, so a tab wider than the row shows its start and stays there.
  let by = 0;
  if (clippedLeft > 0) by = -clippedLeft;
  else if (clippedRight > 0) by = Math.min(clippedRight, -clippedLeft);
  if (by !== 0) row.scrollLeft += by;
}

/** Where the Tab key lands: the chosen tab, else the first enabled one (none chosen, or the chosen one is disabled). -1 when every tab is disabled. */
function tabStopIndex(tabs: readonly Pick<TabItem, "id" | "disabled">[], value: string | null): number {
  const chosen = tabs.findIndex((tab) => tab.id === value);
  if (chosen >= 0 && !tabs[chosen]?.disabled) return chosen;
  return tabs.findIndex((tab) => !tab.disabled);
}

/** The enabled tab `step` places (+1 or -1) from index `from`, wrapping around; -1 when no tab is enabled. */
function nextEnabled(tabs: readonly Pick<TabItem, "disabled">[], from: number, step: 1 | -1): number {
  const n = tabs.length;
  for (let k = 1; k <= n; k++) {
    const index = (((from + step * k) % n) + n) % n;
    if (!tabs[index]?.disabled) return index;
  }
  return -1;
}

/** Where a navigation key leads from tab `from`: an index, -1 for "nowhere to go", undefined for a key that is not navigation. */
function keyTarget(key: string, tabs: readonly Pick<TabItem, "disabled">[], from: number): number | undefined {
  switch (key) {
    case "ArrowRight":
      return nextEnabled(tabs, from, 1);
    case "ArrowLeft":
      return nextEnabled(tabs, from, -1);
    case "Home":
      return nextEnabled(tabs, -1, 1);
    case "End":
      return nextEnabled(tabs, tabs.length, -1);
    default:
      return undefined;
  }
}

function TabCount({ count, label }: { count: number; label: string | undefined }) {
  if (label === undefined) return <Badge tone="neutral">{count}</Badge>;
  return (
    <>
      <Badge tone="neutral" aria-hidden="true">{count}</Badge>
      <span className="sr-only">{`${count} ${label}`}</span>
    </>
  );
}

/**
 * Keeps the chosen tab in view: when the choice changes, when the set of tabs changes (a count grows, tabs come and go)
 * and, where the browser has ResizeObserver, when the row is resized (a narrower panel). Without it the first two remain.
 */
function useKeepChosenInView(rowRef: RefObject<HTMLElement>, value: string | null, tabs: readonly unknown[]): void {
  useIsomorphicLayoutEffect(() => {
    if (rowRef.current) revealChosen(rowRef.current);
  }, [rowRef, value, tabs]);

  useEffect(() => {
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    let live = true;
    const observer = new ResizeObserver(() => {
      if (live) revealChosen(row);
    });
    observer.observe(row);
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [rowRef]);
}

/** A row of tabs: pick one of several views of the same thing. The file header describes the keyboard and scroll behaviour. */
export function Tabs<Id extends string>({ label, tabs, value, onChange, idBase, className }: TabsProps<Id>) {
  const rowRef = useRef<HTMLDivElement>(null);
  const tabStop = tabStopIndex(tabs, value);
  useKeepChosenInView(rowRef, value, tabs);

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, from: number): void {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const to = keyTarget(event.key, tabs, from);
    if (to === undefined) return;
    // The arrow keys would otherwise scroll the row by themselves.
    event.preventDefault();
    const next = to >= 0 ? tabs[to] : undefined;
    if (!next) return;
    // The focus move must not scroll anything: when the choice changes, the row brings the tab into view itself.
    rowRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[to]?.focus({ preventScroll: true });
    if (next.id !== value) onChange(next.id);
  }

  return (
    <div ref={rowRef} role="tablist" aria-label={label} aria-orientation="horizontal" className={className ? `tabstrip ${className}` : "tabstrip"}>
      {tabs.map((tab, index) => {
        const chosen = tab.id === value;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={idBase === undefined ? undefined : `${idBase}-tab-${tab.id}`}
            className="tabstrip-tab"
            aria-selected={chosen}
            aria-controls={chosen && idBase !== undefined ? tabPanelProps(idBase, tab.id).id : undefined}
            tabIndex={index === tabStop ? 0 : -1}
            disabled={tab.disabled}
            onClick={() => {
              if (!chosen) onChange(tab.id);
            }}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {tab.icon ? <Icon name={tab.icon} size={14} /> : null}
            {tab.label}
            {tab.count !== undefined ? <TabCount count={tab.count} label={tab.countLabel} /> : null}
          </button>
        );
      })}
    </div>
  );
}

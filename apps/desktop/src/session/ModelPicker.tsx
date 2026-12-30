import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ConfigOption, ConfigSelectOption } from "../acp/types";
import { Icon } from "../components/Icon";
import { useEscape } from "../components/ui";
import { usePopoverFocus } from "../components/usePopoverFocus";
import { currentModelChoice, isFreeChoice, modelChoices, providerLabelOf, providerOf } from "./modelChoices";

interface Props {
  anchor: HTMLElement | null;
  model: ConfigOption;
  /** `null` where a model is chosen without an effort: the section is left out. */
  thoughtLevel?: ConfigOption | null | undefined;
  /** The free filter is a preference: it outlives the popover, the search text does not. */
  freeOnly: boolean;
  onFreeOnly: (on: boolean) => void;
  /** A pick of a model or an effort level, by the id of its option. */
  onPick: (configId: string, value: string) => void;
  /** Open the Providers dialog; without it the provider column has no such row. */
  onProviders?: (() => void) | undefined;
  /** The side of the anchor it opens on; its height is limited to the room there. */
  placement?: "above" | "below";
  /** When a picked effort applies, said under the levels. */
  effortNote?: string;
  onClose: () => void;
}

const WIDTH = 480;
const MARGIN = 8;

/**
 * Provider, model and reasoning effort in one popover. A provider only narrows the list: the session changes when a
 * model is picked. The popover stays open after a pick, because the effort levels below follow the model.
 */
export function ModelPicker({ anchor, model, thoughtLevel, freeOnly, onFreeOnly, onPick, onProviders, placement = "above", effortNote = "Applies from the next turn and is remembered for new sessions.", onClose }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const { closeRef, leave, focusProps } = usePopoverFocus(ref, anchor, onClose);
  useEscape(onClose);

  const choices = useMemo(() => modelChoices(model), [model]);
  // Provider id → the name it is shown under (an account's name; otherwise the id).
  const providers = useMemo(() => {
    const labels = new Map<string, string>();
    for (const c of choices) {
      const p = providerOf(c);
      if (p && !labels.has(p)) labels.set(p, providerLabelOf(c));
    }
    return labels;
  }, [choices]);
  const current = currentModelChoice(model);
  const currentProvider = current ? providerOf(current) : "";
  const [picked, setPicked] = useState<string | null>(null);
  // A provider disconnected while the popover is open is no longer a choice.
  const viewed = picked !== null && providers.has(picked) ? picked : currentProvider;

  const [providerQuery, setProviderQuery] = useState("");
  const providerWords = providerQuery.toLowerCase().split(/\s+/).filter(Boolean);
  // The id counts too: an account shown as "Work" is still found by its provider's name.
  const shownProviders = [...providers].filter(([id, label]) => providerWords.every((w) => `${label} ${id}`.toLowerCase().includes(w)));

  const [query, setQuery] = useState("");
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const searching = words.length > 0;
  // The search looks through every provider; without one the list is the chosen provider's.
  const scope = searching || !viewed ? choices : choices.filter((c) => providerOf(c) === viewed);
  const hasFree = scope.some(isFreeChoice);
  const shown = scope
    .filter((c) => !(freeOnly && hasFree) || isFreeChoice(c))
    .filter((c) => words.every((w) => `${c.name} ${c.value} ${c.description ?? ""}`.toLowerCase().includes(w)));

  const levels = useMemo(() => modelChoices(thoughtLevel ?? undefined), [thoughtLevel]);

  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    if (!anchor) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      setPos({
        left: Math.max(MARGIN, Math.min(r.left, window.innerWidth - WIDTH - MARGIN)),
        ...(placement === "above"
          ? { bottom: window.innerHeight - r.top + 4, maxHeight: Math.max(0, r.top - 4 - MARGIN) }
          : { top: r.bottom + 4, maxHeight: Math.max(0, window.innerHeight - r.bottom - 4 - MARGIN) }),
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
    // The chip's text follows the pick, and a longer one can move the chip to another line.
  }, [anchor, placement, model.currentValue, thoughtLevel?.currentValue]);

  const placed = pos !== null;
  useLayoutEffect(() => {
    if (!placed) return;
    ref.current?.querySelector<HTMLElement>('[data-picker-search="models"]')?.focus();
    ref.current?.querySelectorAll('.menu-item[aria-pressed="true"]').forEach((e) => e.scrollIntoView?.({ block: "nearest" }));
  }, [placed]);

  const viewProvider = (id: string) => {
    setPicked(id);
    setQuery("");
  };

  const pickModel = (c: ConfigSelectOption) => {
    // The list goes back to one provider when the search is cleared: the one just picked, not the one viewed before.
    setPicked(providerOf(c));
    if (c.value !== model.currentValue) onPick(model.id, c.value);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const target = e.target as HTMLElement;
    const buttons = (list: string) =>
      Array.from(ref.current?.querySelectorAll<HTMLElement>(`[data-picker-list="${list}"] button:not([disabled])`) ?? []);
    const go = (el: HTMLElement | undefined) => {
      if (!el) return;
      e.preventDefault();
      el.focus();
    };
    const field = (list: string | undefined) => ref.current?.querySelector<HTMLElement>(`[data-picker-search="${list}"]`) ?? undefined;
    const searchOf = target.dataset["pickerSearch"];
    if (searchOf) {
      if (e.key === "ArrowDown") go(buttons(searchOf)[0]);
      else if (e.key === "Enter") {
        e.preventDefault();
        if (searchOf === "providers") {
          const first = shownProviders[0];
          if (providerWords.length === 0 || !first) return;
          viewProvider(first[0]);
          go(field("models"));
        } else {
          if (searching && shown[0]) pickModel(shown[0]);
          onClose();
        }
      }
      return;
    }
    const list = target.closest<HTMLElement>("[data-picker-list]")?.dataset["pickerList"];
    if (!list) return;
    const all = buttons(list);
    const i = all.indexOf(target);
    const [back, next] = list === "effort" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    if (e.key === next) go(all[i + 1]);
    else if (e.key === back) go(i > 0 ? all[i - 1] : field(list));
    else if (e.key === "ArrowRight" && list === "providers") go(buttons("models")[0]);
    else if (e.key === "ArrowLeft" && list === "models") {
      const rows = buttons("providers");
      go(rows.find((b) => b.getAttribute("aria-pressed") === "true") ?? rows[0]);
    }
  };

  return (
    <div ref={ref} className="model-picker" role="dialog" aria-label="Provider, model and reasoning effort"
      style={pos ? { ...pos, width: WIDTH } : { left: -9999, top: -9999, width: WIDTH }}
      onKeyDown={onKeyDown}
      onFocus={focusProps.onFocus}
      onBlur={(e) => {
        focusProps.onBlur(e);
        // Tab past either end closes it. The anchor is left out: its own click toggles the popover.
        const to = e.relatedTarget as Node | null;
        if (!to || e.currentTarget.contains(to) || anchor?.contains(to)) return;
        leave();
        closeRef.current();
      }}>
      <div className="model-picker-body">
        {providers.size > 0 || onProviders ? (
          <div className="model-picker-providers">
            <div className="model-picker-search">
              <label className="search-field">
                <Icon name="search" size={14} />
                <input data-picker-search="providers" type="search" aria-label="Filter providers" placeholder="Provider" value={providerQuery}
                  onChange={(e) => setProviderQuery(e.target.value)} />
              </label>
            </div>
            <div className="model-picker-list" role="group" aria-label="Provider" data-picker-list="providers">
              {shownProviders.map(([id, label]) => (
                <button key={id} type="button" className="menu-item" aria-pressed={!searching && id === viewed} onClick={() => viewProvider(id)}>
                  <span className="menu-label truncate" title={label}>{label}</span>
                  {id === currentProvider ? <Icon name="check" size={14} label="in use" /> : null}
                </button>
              ))}
              {providers.size > 0 && shownProviders.length === 0 ? <p className="model-picker-empty" role="status">No provider matches.</p> : null}
            </div>
            {onProviders ? (
              <button type="button" className="menu-item model-picker-manage" onClick={() => { onClose(); onProviders(); }}>
                <Icon name="plus" size={14} />
                <span className="menu-label">Add or manage…</span>
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="model-picker-models">
          <div className="model-picker-search">
            <label className="search-field">
              <Icon name="search" size={14} />
              <input data-picker-search="models" type="search" aria-label="Search models" placeholder="Search all models" value={query}
                onChange={(e) => setQuery(e.target.value)} />
            </label>
            {hasFree ? (
              <label className="menu-check">
                <input type="checkbox" checked={freeOnly} onChange={(e) => onFreeOnly(e.target.checked)} />
                Free only
              </label>
            ) : null}
          </div>
          <div className="model-picker-list" role="group" aria-label="Model" data-picker-list="models">
            {shown.map((c) => (
              <button key={c.value} type="button" className="menu-item" aria-pressed={c.value === model.currentValue} onClick={() => pickModel(c)}>
                <span className="menu-icon">{c.value === model.currentValue ? <Icon name="check" size={14} /> : null}</span>
                <span className="menu-text">
                  <span className="menu-label">{c.name}</span>
                  {searching && providerOf(c) ? <span className="menu-desc">{providerLabelOf(c)}</span> : null}
                </span>
                {isFreeChoice(c) ? <span className="menu-hint">free</span> : null}
              </button>
            ))}
            {shown.length === 0 ? <p className="model-picker-empty" role="status">No model matches.</p> : null}
          </div>
        </div>
      </div>
      {thoughtLevel === null ? null : (
        <div className="model-picker-effort">
          <div className="menu-header">Reasoning effort</div>
          {thoughtLevel && levels.length > 0 ? (
            <div className="segmented" role="group" aria-label="Reasoning effort" data-picker-list="effort">
              {levels.map((l) => (
                <button key={l.value} type="button" aria-pressed={l.value === thoughtLevel.currentValue} title={l.description ?? undefined}
                  onClick={() => l.value !== thoughtLevel.currentValue && onPick(thoughtLevel.id, l.value)}>{l.name}</button>
              ))}
            </div>
          ) : null}
          <p className="model-picker-note">
            {thoughtLevel && levels.length > 0 ? effortNote : "No effort levels for this model."}
          </p>
        </div>
      )}
    </div>
  );
}

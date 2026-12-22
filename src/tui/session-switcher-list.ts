// The list inside the Session Switcher: a filter line over a focused select,
// as every picker of the shell has (`filter-list.ts`), with two things the
// switcher needs since it shows the "From Hub" group
// (hub-session-sync specification 5.4.2).
//
// The highlight stays on session rows. The group brings rows that are not
// sessions: its heading, the line that says why it is not available, the line
// that says the Hub holds more. The list opens on the first session row and ↑/↓
// pass over the others. When no row is a session the highlight has nowhere
// else to be, and Enter answers nothing.
//
// A typed filter lists the sessions it matches and keeps the rows that say what
// state the Hub's list is in. While that list is awaited, Enter on "(no match)"
// answers nothing: the rows that may match have not arrived yet.
//
// The list can be mounted again without losing the person's place. The Hub's
// rows arrive while the switcher is already open, and the switcher mounts the
// list anew with them; `view()` of the old list, given to the new one, keeps
// the typed filter and the selected session.
//
// Esc belongs to the host, as in `filter-list.ts`.

import type { KeypressEvent } from "./filter-list";
import { firstSessionRow, isHubGroupAwaited, isSessionRow, nextSessionRow, staysUnderFilter, type SessionPickerRow } from "./hub-session-picker";
import { selectThemeColors } from "./shell-chrome";
import { getTheme } from "./theme";
import { dimChunk } from "./theme-text";

type OpenTui = typeof import("@opentui/core");
type Renderer = Awaited<ReturnType<OpenTui["createCliRenderer"]>>;
type Box = InstanceType<OpenTui["BoxRenderable"]>;

/** A person's place in the list: what they typed and the session they are on. */
export interface SessionSwitcherView {
  filter: string;
  /** The `value` of the selected row; nothing when no session row is selected. */
  selectedValue: string | undefined;
}

export interface SessionSwitcherListSpec {
  idPrefix: string;
  rows: readonly SessionPickerRow[];
  /** Filter-line text while no filter is typed. */
  idleHint: string;
  width: number | "100%";
  height: number;
  /** The place to open on, from the list this one replaces. */
  view?: SessionSwitcherView;
  /**
   * Enter on a session row: the row. Enter on the "(no match)" placeholder: `undefined`, unless the Hub's list is
   * still awaited. Never a row that is not a session.
   */
  onPick: (row: SessionPickerRow | undefined) => void;
}

/** Listed first when a filter matches no session. Its empty value is not a session. */
const NO_MATCH: SessionPickerRow = { value: "", label: "(no match)", description: "", search: "" };

export function mountSessionSwitcherList(
  otui: OpenTui,
  r: Renderer,
  parent: Box,
  spec: SessionSwitcherListSpec,
): { onKey: (key: KeypressEvent) => void; view: () => SessionSwitcherView } {
  const filterLine = new otui.TextRenderable(r, { id: `${spec.idPrefix}-filter`, content: "" });
  parent.add(filterLine);
  const sel = new otui.SelectRenderable(r, {
    id: `${spec.idPrefix}-sel`,
    width: spec.width,
    showDescription: true,
    height: spec.height,
    showScrollIndicator: true,
    wrapSelection: true,
    options: [],
    ...selectThemeColors(getTheme()),
  });
  parent.add(sel);
  sel.focus();

  let filter = spec.view?.filter ?? "";
  let selectedValue = spec.view?.selectedValue;
  let shown: readonly SessionPickerRow[] = spec.rows;
  /** The row the highlight was on before the select last moved it. */
  let restingIndex = 0;
  let placing = false;

  const select = (index: number): void => {
    // Placing the highlight is not a move of the person's: the select's own change event is not answered.
    placing = true;
    sel.selectedIndex = index;
    placing = false;
    restingIndex = index;
    const row = shown[index];
    selectedValue = row !== undefined && isSessionRow(row) ? row.value : undefined;
  };

  /** Lists the rows the filter leaves. `keep` holds the selected session when it is still listed. */
  const apply = (keep: boolean): void => {
    const q = filter.trim().toLowerCase();
    let matches = 0;
    if (q.length === 0) {
      shown = spec.rows;
    } else {
      // A row that is not a session has an empty `search` and matches nothing; the Hub's state rows are kept by name.
      const listed = spec.rows.filter((row) => row.search.includes(q) || staysUnderFilter(row));
      matches = listed.filter(isSessionRow).length;
      shown = matches > 0 ? listed : [NO_MATCH, ...listed];
    }
    sel.options = shown.map((row) => ({ name: row.label, description: row.description }));
    const kept = keep && selectedValue !== undefined ? shown.findIndex((row) => row.value === selectedValue) : -1;
    select(kept >= 0 ? kept : (firstSessionRow(shown) ?? 0));
    filterLine.content = otui.t`${dimChunk(otui, q.length > 0 ? `filter: ${filter}  (${matches})` : spec.idleHint)}`;
  };
  apply(true);

  // ↑/↓ are the select's own keys and cannot be taken from it. When it lands on a row that is not a session,
  // the highlight goes on in the direction it was moving, to the next session row.
  sel.on(otui.SelectRenderableEvents.SELECTION_CHANGED, () => {
    if (placing) return;
    const index = sel.getSelectedIndex();
    const row = shown[index];
    if (row === undefined || isSessionRow(row)) {
      restingIndex = index;
      selectedValue = row?.value;
      return;
    }
    const count = shown.length;
    // One row up, wrapping from the first row to the last, is a move up; anything else is read by its sign.
    const up = index === (restingIndex - 1 + count) % count || (index !== (restingIndex + 1) % count && index < restingIndex);
    const next = nextSessionRow(shown, index, up ? -1 : 1);
    // No session row to go to: the highlight is put back where `apply` rests it, never on a Hub state row.
    select(next ?? firstSessionRow(shown) ?? 0);
  });

  sel.on(otui.SelectRenderableEvents.ITEM_SELECTED, () => {
    const row = shown[sel.getSelectedIndex()];
    if (row === NO_MATCH) {
      if (!isHubGroupAwaited(spec.rows)) spec.onPick(undefined);
      return;
    }
    if (row !== undefined && isSessionRow(row)) spec.onPick(row);
  });

  return {
    onKey: (key) => {
      if (key.name === "backspace") {
        filter = filter.slice(0, -1);
        apply(false);
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      const ch = key.sequence;
      if (!key.ctrl && !key.meta && typeof ch === "string" && ch.length === 1 && ch >= " ") {
        filter += ch;
        apply(false);
        key.preventDefault();
        key.stopPropagation();
      }
    },
    view: () => ({ filter, selectedValue }),
  };
}

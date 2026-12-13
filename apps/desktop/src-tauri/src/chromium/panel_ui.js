// The browser panel's script in every document of a Chromium tab. It runs in an isolated world (it
// shares the page's DOM, not its globals) and reports through `__kxUi`, a CDP binding only this
// world can call. A screencast shows the page itself and nothing Chrome draws outside it, so what
// the user would see there comes to the panel instead:
// - a select's option list (the native popup is kept closed; `__kxUiPick` applies the choice);
// - a date, time or color input's picker (`__kxUiSetValue` applies the value);
// - the cursor under the pointer;
// - the context menu, where the page has none of its own (what is under the pointer: a link, a
//   selection, a text field).
(() => {
  // A symbol, not a name: an element with id "…" shows up as a window property in every world, so a
  // page could otherwise switch this script off.
  const READY = Symbol.for("keryx.panel-ui");
  if (globalThis[READY]) return;
  globalThis[READY] = true;
  const report = (message) => {
    try {
      __kxUi(JSON.stringify(message));
    } catch {
      // The binding is gone (the tab is closing): nothing to report to.
    }
  };

  // ---- select menus ----
  let open = null;
  const single = (s) => s instanceof HTMLSelectElement && !s.multiple && s.size <= 1 && !s.disabled;
  const clean = (t, max) => String(t || "").replace(/\s+/g, " ").trim().slice(0, max);
  const showMenu = (s) => {
    open = s;
    const options = [...s.options].slice(0, 500).map((o) => {
      const group = o.parentElement instanceof HTMLOptGroupElement ? o.parentElement : null;
      return { label: clean(o.label || o.text, 200), disabled: o.disabled || Boolean(group && group.disabled), group: group ? clean(group.label, 100) : "" };
    });
    report({ kind: "select", options, selected: s.selectedIndex });
  };
  addEventListener(
    "mousedown",
    (e) => {
      // Only real presses (the user's or the agent's input), never one the page's script made up.
      if (!e.isTrusted || e.button !== 0) return;
      const s = e.target instanceof Element ? e.target.closest("select") : null;
      if (!single(s)) return;
      e.preventDefault();
      s.focus();
      showMenu(s);
    },
    true,
  );
  // Keys are left alone: the agent chooses an option with the arrows and Enter, and a page script
  // cannot tell its keys from the user's.

  // ---- date, time and color pickers ----
  // Their native pickers are as invisible as a select's popup. A press on a color input, or on the
  // picker button at the right edge of a date or time input, opens the panel's own picker instead;
  // the fields themselves still take typing. `__kxUiSetValue` applies the choice.
  const PICKED = ["date", "datetime-local", "month", "week", "time", "color"];
  let pickerInput = null;
  addEventListener(
    "mousedown",
    (e) => {
      const t = e.target;
      if (!e.isTrusted || e.button !== 0 || !(t instanceof HTMLInputElement) || !PICKED.includes(t.type) || t.disabled || t.readOnly) return;
      if (t.type !== "color" && e.clientX < t.getBoundingClientRect().right - 28) return;
      e.preventDefault();
      t.focus();
      pickerInput = t;
      const attr = (k) => String(t.getAttribute(k) || "").slice(0, 64);
      report({ kind: "picker", type: t.type, value: t.value.slice(0, 64), min: attr("min"), max: attr("max"), step: attr("step") });
    },
    true,
  );
  globalThis.__kxUiSetValue = (v) => {
    const t = pickerInput;
    pickerInput = null;
    if (!t || !t.isConnected || typeof v !== "string") return false;
    if (t.value !== v) {
      // The native setter of this world: a framework's own value tracking (React's) sees a change.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(t, v);
      t.dispatchEvent(new Event("input", { bubbles: true }));
      t.dispatchEvent(new Event("change", { bubbles: true }));
    }
    t.focus();
    return true;
  };
  globalThis.__kxUiPick = (i) => {
    const s = open;
    open = null;
    if (!s || !s.isConnected) return false;
    if (Number.isInteger(i) && i >= 0 && i < s.options.length && !s.options[i].disabled && s.selectedIndex !== i) {
      s.selectedIndex = i;
      s.dispatchEvent(new Event("input", { bubbles: true }));
      s.dispatchEvent(new Event("change", { bubbles: true }));
    }
    s.focus();
    return true;
  };

  // ---- the cursor ----
  const EDITABLE =
    "input:not([type=button]):not([type=submit]):not([type=reset]):not([type=checkbox]):not([type=radio]):not([type=range]):not([type=color]):not([type=file]),textarea,[contenteditable='']:not([contenteditable=false]),[contenteditable=true]";
  let cursor = "";
  addEventListener(
    "mousemove",
    (e) => {
      const t = e.isTrusted && e.target instanceof Element ? e.target : null;
      if (!t) return;
      // `url(…) , pointer`: the keyword after the images is what the panel can show.
      let c = String(getComputedStyle(t).cursor || "auto").split(",").pop().trim();
      if (c === "auto") {
        const text = [...t.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        c = t.closest(EDITABLE) || text ? "text" : "default";
      }
      if (c !== cursor) {
        cursor = c;
        report({ kind: "cursor", cursor: c });
      }
    },
    true,
  );

  // ---- the context menu ----
  // Decided once the event has been through every handler, the page's included (its window
  // listeners may run after this one): a page with a menu of its own has called preventDefault by
  // then, and the panel shows none.
  addEventListener("contextmenu", (e) => {
    if (!e.isTrusted) return;
    const t = e.target instanceof Element ? e.target : null;
    const a = t ? t.closest("a[href]") : null;
    // A link longer than the panel takes is left out rather than offered cut short.
    const link = a && /^https?:/i.test(a.href) && a.href.length <= 2000 ? a.href : "";
    const f = document.activeElement;
    const inField = (f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement) && f.type !== "password" && typeof f.selectionStart === "number";
    const selection = inField ? f.selectionEnd > f.selectionStart : String(getSelection() || "").length > 0;
    const editable = Boolean(t && t.closest(EDITABLE));
    setTimeout(() => {
      if (!e.defaultPrevented) report({ kind: "contextmenu", link, selection, editable });
    }, 0);
  });
})();

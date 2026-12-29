// What the agent's actions need to know from inside the page: where an element can be pressed and
// what is in the way, what a locator matches, how a field takes a value. It is evaluated in an
// isolated world of the element's own frame (`Page::frame_world`), which shares the DOM and none of
// the page's globals, so a page cannot fake an answer.
(() => {
  const VERSION = Symbol.for("keryx.agent-actions");
  if (globalThis[VERSION]) return globalThis[VERSION];

  const squash = (t) => String(t ?? "").replace(/\s+/g, " ").trim();
  const cut = (t, n) => (t.length > n ? `${t.slice(0, n)}…` : t);
  const elementOf = (n) => (n && n.nodeType === Node.ELEMENT_NODE ? n : (n?.parentElement ?? null));

  /** An element in words, for messages: `div.overlay "Loading"`. */
  const describe = (el) => {
    if (!el) return "nothing";
    const id = el.id ? `#${el.id}` : "";
    const cls = !id && typeof el.className === "string" && el.className.trim() ? `.${el.className.trim().split(/\s+/)[0]}` : "";
    const text = cut(squash(el.getAttribute("aria-label") || el.innerText || el.value), 40);
    return `${el.localName}${id}${cls}${text && el.type !== "password" ? ` ${JSON.stringify(text)}` : ""}`;
  };

  const visible = (el) => {
    if (!el.isConnected || !el.checkVisibility({ visibilityProperty: true })) return false;
    if (getComputedStyle(el).display === "contents") return [...el.childNodes].some((c) => (c.nodeType === 3 ? squash(c.data) : c.nodeType === 1 && visible(c)));
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  const disabled = (el) => el.matches(":disabled") || Boolean(el.closest("[aria-disabled=true]"));

  /** Whether `inner` is `outer` or inside it, through shadow roots and slots. */
  const within = (outer, inner) => {
    for (let n = inner; n; n = n.assignedSlot ?? n.parentNode ?? n.host) if (n === outer) return true;
    return false;
  };

  /** What is in the way of a press on `el` at the point, or null when the press reaches it. */
  const blocker = (el, x, y) => {
    for (let node = el; node; ) {
      const root = node.getRootNode();
      const hit = root.elementFromPoint?.(x, y);
      const reaches = hit && (within(node, hit) || (node === el && hit.closest("label")?.control === el));
      if (!reaches) return hit ?? document.documentElement;
      node = root.host ?? null;
    }
    return null;
  };

  const frames = () =>
    new Promise((done) => {
      // A tab the browser does not draw (behind another one) gets no animation frames.
      const timer = setTimeout(done, 80);
      requestAnimationFrame(() => requestAnimationFrame(() => (clearTimeout(timer), done())));
    });

  /**
   * Where to press `node`: `{ state: "ok", x, y }` in the frame's own viewport, or why it cannot be
   * pressed. A hidden checkbox or radio is pressed through its label, as a user does.
   */
  const probe = async (node, { settle = true, enabled = true } = {}) => {
    const el = elementOf(node);
    if (!el || !el.isConnected) return { state: "gone" };
    if (enabled && disabled(el)) return { state: "disabled", what: describe(el) };
    const choices = el.matches("input[type=checkbox],input[type=radio],input[type=file]") ? [el, ...(el.labels ?? [])] : [el];
    let problem = { state: "hidden", what: describe(el) };
    for (const target of choices) {
      if (!visible(target)) continue;
      target.scrollIntoViewIfNeeded(true);
      if (settle) {
        const before = target.getBoundingClientRect();
        await frames();
        const after = target.getBoundingClientRect();
        if (Math.abs(before.x - after.x) + Math.abs(before.y - after.y) > 1) return { state: "moving", what: describe(el) };
      }
      const rects = [...target.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
      for (const r of rects) {
        const [left, right] = [Math.max(0, r.left), Math.min(innerWidth, r.right)];
        const [top, bottom] = [Math.max(0, r.top), Math.min(innerHeight, r.bottom)];
        if (right <= left || bottom <= top) {
          problem = { state: "offscreen", what: describe(el) };
          continue;
        }
        const [x, y] = [(left + right) / 2, (top + bottom) / 2];
        const by = blocker(target, x, y);
        if (!by) return { state: "ok", x, y, what: describe(el) };
        problem = { state: "covered", what: describe(el), by: describe(by) };
      }
    }
    return problem;
  };

  /** A point inside the frame element's document, in this frame's own viewport. */
  const frameOrigin = (frame, x, y) => {
    const r = frame.getBoundingClientRect();
    const s = getComputedStyle(frame);
    const scaleX = frame.offsetWidth ? r.width / frame.offsetWidth : 1;
    const scaleY = frame.offsetHeight ? r.height / frame.offsetHeight : 1;
    return {
      x: r.left + (frame.clientLeft + parseFloat(s.paddingLeft) + x) * scaleX,
      y: r.top + (frame.clientTop + parseFloat(s.paddingTop) + y) * scaleY,
    };
  };

  /** That point as a place to press: whether it is on screen and nothing of this frame covers it. */
  const framePoint = (frame, x, y) => {
    const at = frameOrigin(frame, x, y);
    if (at.x < 0 || at.y < 0 || at.x > innerWidth || at.y > innerHeight) return { state: "offscreen" };
    const by = blocker(frame, at.x, at.y);
    return by ? { state: "covered", by: describe(by) } : { state: "ok", ...at };
  };

  const box = (node) => {
    const r = elementOf(node)?.getBoundingClientRect();
    return r ? { x: r.x, y: r.y, width: r.width, height: r.height } : {};
  };

  const TEXTLESS = ["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"];
  const PICKED = ["color", "date", "datetime-local", "month", "range", "time", "week"];
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true, composed: true }));
  const setValue = (el, value) => Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set.call(el, value);

  /** Focus a field with its text selected, ready for typed input; date and similar fields are set at once. */
  const prepareText = (node, text, secret) => {
    const el = elementOf(node);
    if (!el || !el.isConnected) return { state: "gone" };
    const password = el instanceof HTMLInputElement && el.type === "password";
    if (password !== !!secret) return secret ? { state: "not-password", what: describe(el) } : { state: "password" };
    if (el instanceof HTMLSelectElement) return { state: "select" };
    const input = el instanceof HTMLInputElement;
    if (input && TEXTLESS.includes(el.type) && !PICKED.includes(el.type)) return { state: "not-text", what: describe(el) };
    if (!input && !(el instanceof HTMLTextAreaElement) && !el.isContentEditable) return { state: "not-text", what: describe(el) };
    if (disabled(el)) return { state: "disabled", what: describe(el) };
    if (el.readOnly) return { state: "readonly", what: describe(el) };
    el.focus();
    if (input && PICKED.includes(el.type)) {
      const before = el.value;
      setValue(el, text);
      if (el.value !== text) {
        setValue(el, before);
        return { state: "rejected", what: describe(el), type: el.type };
      }
      fire(el, "input");
      fire(el, "change");
      return { state: "set" };
    }
    if (typeof el.select === "function") el.select();
    else {
      const range = document.createRange();
      range.selectNodeContents(el);
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    return { state: "ok" };
  };

  const focus = (node) => {
    const el = elementOf(node);
    if (!el || !el.isConnected) return { state: "gone" };
    el.focus();
    return el.matches(":focus-within") ? { state: "ok" } : { state: "unfocusable", what: describe(el) };
  };

  /** What has the keyboard in this frame, through shadow roots a script can see. */
  const focused = () => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el;
  };

  /** What the field holds now. */
  const readText = (node) => {
    const el = elementOf(node);
    if (!el || !el.isConnected || el.type === "password") return null;
    return el.isContentEditable ? el.innerText : (el.value ?? null);
  };

  /** Choose options of a native select by label or value. */
  const choose = (node, wanted) => {
    const el = elementOf(node);
    if (!el || !el.isConnected) return { state: "gone" };
    if (!(el instanceof HTMLSelectElement)) return { state: "custom" };
    if (disabled(el)) return { state: "disabled", what: describe(el) };
    if (wanted.length > 1 && !el.multiple) return { state: "single" };
    const options = [...el.options];
    const label = (o) => squash(o.label || o.text);
    const picked = [];
    for (const w of wanted) {
      const o =
        options.find((o) => label(o) === squash(w)) ??
        options.find((o) => o.value === w) ??
        options.find((o) => label(o).toLowerCase() === squash(w).toLowerCase());
      if (!o) return { state: "missing", wanted: w, options: options.slice(0, 30).map(label) };
      if (o.disabled || o.closest("optgroup")?.disabled) return { state: "option-disabled", wanted: w };
      picked.push(o);
    }
    el.focus();
    const changed = options.some((o) => o.selected !== picked.includes(o));
    if (changed) {
      if (el.multiple) for (const o of options) o.selected = picked.includes(o);
      else el.selectedIndex = picked[0].index;
      fire(el, "input");
      fire(el, "change");
    }
    return { state: "ok", chosen: [...el.selectedOptions].map(label) };
  };

  /** The element's state for a check or an assertion. */
  const inspect = (node) => {
    const el = elementOf(node);
    if (!el || !el.isConnected) return { visible: false, gone: true };
    const aria = el.getAttribute("aria-checked");
    return {
      what: describe(el),
      visible: visible(el),
      enabled: !disabled(el),
      checked: "checked" in el ? el.checked : aria === null ? null : aria === "true",
      value: el.type === "password" ? null : el instanceof HTMLSelectElement ? squash(el.selectedOptions[0]?.label) : (el.value ?? null),
      text: cut(squash(el.innerText ?? el.textContent), 500),
    };
  };

  /** The file input an upload to `node` means: itself, its label's, or the one inside it. */
  const fileInput = (node) => {
    const el = elementOf(node);
    const is = (e) => e instanceof HTMLInputElement && e.type === "file";
    return [el, el?.closest("label")?.control, el?.querySelector("input[type=file]")].find(is) ?? null;
  };

  const scroller = (node) => {
    for (let el = elementOf(node); el; el = el.parentElement ?? el.getRootNode().host) {
      const o = getComputedStyle(el).overflowY;
      if (el !== document.body && el !== document.documentElement && el.scrollHeight > el.clientHeight + 1 && /auto|scroll|overlay/.test(o)) return el;
    }
    return document.scrollingElement ?? document.documentElement;
  };

  /** Scroll the element's scroll area (the page without an element), wait for it, and say where it is. */
  const scroll = async (node, { to, dx = 0, dy = 0 }) => {
    if (node && !elementOf(node)?.isConnected) return { state: "gone" };
    if (node && !to && !dx && !dy) {
      elementOf(node).scrollIntoView({ block: "center", behavior: "instant" });
    } else {
      const area = scroller(node);
      if (to) area.scrollTo({ top: to === "top" ? 0 : area.scrollHeight, behavior: "instant" });
      else area.scrollBy({ left: dx, top: dy, behavior: "instant" });
    }
    await frames();
    const area = scroller(node);
    return { state: "ok", top: Math.round(area.scrollTop), of: Math.max(0, area.scrollHeight - area.clientHeight) };
  };

  // ---- locators ----

  const walk = function* (root) {
    for (const el of root.querySelectorAll("*")) {
      yield el;
      if (el.shadowRoot) yield* walk(el.shadowRoot);
    }
  };
  const matcher = (wanted, exact) => {
    const w = squash(wanted);
    const lower = w.toLowerCase();
    return (t) => {
      const s = squash(t);
      return s === w ? 2 : !exact && s.toLowerCase().includes(lower) ? 1 : 0;
    };
  };
  const labels = (el) => {
    const by = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => el.getRootNode().getElementById?.(id)?.textContent);
    return [by.join(" "), el.getAttribute("aria-label"), ...[...(el.labels ?? [])].map((l) => labelText(l)), el.getAttribute("placeholder"), el.getAttribute("title")].filter(Boolean);
  };
  // A label's own words, without those of a control inside it (a select's options, say).
  const labelText = (l) => {
    const copy = l.cloneNode(true);
    for (const c of copy.querySelectorAll("input,select,textarea,button")) c.remove();
    return copy.textContent;
  };
  const FIELD = "input:not([type=hidden]),select,textarea,[contenteditable],[role=textbox],[role=searchbox],[role=combobox],[role=listbox],[role=checkbox],[role=radio],[role=switch],[role=slider],[role=spinbutton]";
  const IGNORED = ["script", "style", "noscript", "template", "head", "title"];

  /**
   * The visible elements a locator matches, whole matches before partial ones: when any element
   * matches the whole text, the partial matches are dropped.
   */
  const find = ({ css, text, label, placeholder, testid, exact }) => {
    const all = [];
    const add = (el, rank) => rank && visible(el) && all.push([el, rank]);
    if (css !== undefined) {
      const roots = [document];
      for (const el of walk(document)) if (el.shadowRoot) roots.push(el.shadowRoot);
      for (const r of roots) for (const el of r.querySelectorAll(css)) add(el, 1);
    } else if (testid !== undefined) {
      for (const el of walk(document)) if (["data-testid", "data-test-id", "data-test"].some((a) => el.getAttribute(a) === testid)) add(el, 1);
    } else if (placeholder !== undefined) {
      const m = matcher(placeholder, exact);
      for (const el of walk(document)) if (el.hasAttribute("placeholder")) add(el, m(el.getAttribute("placeholder")));
    } else if (label !== undefined) {
      const m = matcher(label, exact);
      for (const el of walk(document)) if (el.matches(FIELD)) add(el, Math.max(0, ...labels(el).map(m)));
    } else if (text !== undefined) {
      const m = matcher(text, exact);
      const buttons = "input[type=button],input[type=submit],input[type=reset]";
      const hits = new Map();
      for (const el of walk(document)) {
        if (IGNORED.includes(el.localName)) continue;
        // Cheap first: textContent needs no layout.
        const rank = el.matches(buttons) ? m(el.value) : m(el.textContent) && m(el.innerText ?? el.textContent);
        if (rank) hits.set(el, rank);
      }
      // The innermost element with the text, not every box around it.
      const outer = new Set();
      for (const el of hits.keys()) for (let p = el.parentElement ?? el.getRootNode().host; p; p = p.parentElement ?? p.getRootNode().host) outer.add(p);
      for (const [el, rank] of hits) if (!outer.has(el)) add(el, rank);
    }
    const best = Math.max(0, ...all.map(([, r]) => r));
    return all.filter(([, r]) => r === best).map(([el]) => el);
  };

  return (globalThis[VERSION] = { probe, framePoint, frameOrigin, box, prepareText, readText, choose, inspect, focus, focused, fileInput, scroll, find });
})()

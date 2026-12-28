import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { Button } from "../components/Button";
import { browserFrame, browserFrames, browserInput, type BrowserFrame, type BrowserInput, type PickerInput, type SelectOption } from "../platform/panels";
import { chordLetter, isAppShortcut, keyInput, mouseInput, pagePoint, wheelInput } from "./chromeInput";
import { framePump } from "./framePump";

/**
 * The active Chromium tab, drawn from the host's screencast on a canvas that fills the panel body.
 * The canvas is the page's viewport: the host sizes the page to the panel body, or to a size the
 * agent tests, which is shown whole and in proportion (`fitted`). A point on the canvas is that
 * point on the page; mouse, wheel, keys and pasted text go back as real input.
 *
 * A screencast holds the page only, so what Chrome draws outside it is drawn here: the page's
 * cursor (`cursor`) and a select's option list (`menu`, answered through `onMenuPick`).
 */
export interface ChromeViewIo {
  frames: typeof browserFrames;
  frame: typeof browserFrame;
  input: typeof browserInput;
}

/** A select the user opened on the page, listed by the host. */
export interface PageMenu {
  options: SelectOption[];
  selected: number;
}

/** A date, time or color input whose picker the user opened on the page. */
export interface PagePicker {
  input: PickerInput;
  value: string;
  min: string;
  max: string;
  step: string;
}

const EDITABLE_MARKER = "​";

const hostIo: ChromeViewIo = { frames: browserFrames, frame: browserFrame, input: browserInput };

export function ChromeView({
  tab,
  io = hostIo,
  cursor,
  menu = null,
  onMenuPick,
  picker = null,
  onPickerDone,
}: {
  tab: number;
  io?: ChromeViewIo;
  /** The CSS cursor the page shows under the pointer. */
  cursor?: string;
  menu?: PageMenu | null;
  /** The option index chosen in `menu`, or `null` when the menu closes unchanged. */
  onMenuPick?: (index: number | null) => void;
  picker?: PagePicker | null;
  /** The value chosen in `picker`, or `null` when it closes unchanged. */
  onPickerDone?: (value: string | null) => void;
}) {
  const ioRef = useRef(io);
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  // Keys, paste and IME need an editable element: a transparent textarea over the canvas takes focus.
  const keys = useRef<HTMLTextAreaElement>(null);
  const last = useRef<BrowserFrame | null>(null);
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const composing = useRef(false);
  // Where the last press on the page was, in the view's own coordinates: a select's menu opens there.
  const lastPress = useRef<{ x: number; y: number } | null>(null);
  // Something of the panel's is open over the page (a select's menu or a picker): it takes the keys,
  // and a press beside it only closes it.
  const menuOpen = useRef(false);
  menuOpen.current = menu !== null || picker !== null;
  const pickRef = useRef(onMenuPick);
  pickRef.current = onMenuPick;
  const pickerDoneRef = useRef(onPickerDone);
  pickerDoneRef.current = onPickerDone;
  const pickerShown = useRef(false);
  pickerShown.current = picker !== null;

  useEffect(() => {
    const c = canvas.current;
    if (c) c.style.cursor = cursor ?? "";
  }, [cursor, tab]);

  // Frames: the host sends a notice per frame; one fetch and draw at a time, always of the newest
  // frame, and a frame that fails or hangs is skipped (`framePump`).
  useEffect(() => {
    let drawn = 0;
    const pump = framePump({
      fetch: (t) => ioRef.current.frame(t),
      shown: () => tabRef.current,
      draw: async (jpeg, f) => {
        const c = canvas.current;
        if (!c) return;
        const bitmap = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }));
        try {
          // A draw that outlived its time limit never paints over a newer frame.
          if (c !== canvas.current || f.tab !== tabRef.current || f.seq < drawn) return;
          drawn = f.seq;
          last.current = f;
          const box = root.current;
          const fit = box ? fitted(f, box.clientWidth, box.clientHeight) : null;
          c.style.width = fit ? `${fit.width}px` : "";
          c.style.height = fit ? `${fit.height}px` : "";
          const dpr = window.devicePixelRatio || 1;
          const w = Math.max(1, Math.round(c.clientWidth * dpr));
          const h = Math.max(1, Math.round(c.clientHeight * dpr));
          if (c.width !== w || c.height !== h) {
            c.width = w;
            c.height = h;
          }
          c.getContext("2d")?.drawImage(bitmap, 0, 0, w, h);
        } finally {
          bitmap.close();
        }
      },
    });
    void ioRef.current.frames(pump.push).catch(() => {});
    return () => pump.stop();
  }, []);

  useEffect(() => {
    const r = root.current;
    const c = canvas.current;
    const k = keys.current;
    if (!r || !c || !k) return;
    const send = (e: BrowserInput) => void ioRef.current.input(tab, e).catch(() => {});
    // A press on the page gives it the keyboard: the textarea (for paste and IME), or the view
    // itself if the textarea cannot take focus. Keys are handled on the view, so either works.
    const resetKeys = () => {
      k.value = EDITABLE_MARKER;
      k.setSelectionRange(EDITABLE_MARKER.length, EDITABLE_MARKER.length);
    };
    resetKeys();
    const takeKeys = () => {
      if (document.activeElement !== k && !composing.current) resetKeys();
      k.focus({ preventScroll: true });
      if (document.activeElement !== k) r.focus({ preventScroll: true });
    };
    const point = (e: MouseEvent) => {
      const f = last.current?.tab === tab ? last.current : null;
      const r = c.getBoundingClientRect();
      return pagePoint(e, r, f?.width || r.width, f?.height || r.height);
    };
    let moveQueued: MouseEvent | null = null;
    let wheelQueued: Extract<BrowserInput, { kind: "wheel" }> | null = null;
    let inputFrame = 0;
    const flushInput = () => {
      if (inputFrame) cancelAnimationFrame(inputFrame);
      inputFrame = 0;
      if (moveQueued) send(mouseInput("mouseMoved", moveQueued, point(moveQueued), held));
      if (wheelQueued) send(wheelQueued);
      moveQueued = wheelQueued = null;
    };
    const requestInputFrame = () => {
      if (!inputFrame) inputFrame = requestAnimationFrame(flushInput);
    };
    // The button pressed on the canvas, held until it is released (anywhere): drags and releases
    // outside the canvas still reach the page, and no stray release is sent for a press elsewhere.
    let held: number | null = null;
    const onDown = (e: MouseEvent) => {
      // Not the browser's default focus handling: it would move focus to the canvas's container.
      e.preventDefault();
      // A press beside an open menu closes it, as a click outside a native popup does, and goes no further.
      if (menuOpen.current) {
        if (pickerShown.current) pickerDoneRef.current?.(null);
        else pickRef.current?.(null);
        return;
      }
      flushInput();
      takeKeys();
      const box = r.getBoundingClientRect();
      lastPress.current = { x: e.clientX - box.left, y: e.clientY - box.top };
      held = e.button;
      send(mouseInput("mousePressed", e, point(e)));
    };
    const onUp = (e: MouseEvent) => {
      if (held === null) return;
      flushInput();
      held = null;
      send(mouseInput("mouseReleased", e, point(e)));
    };
    const onMove = (e: MouseEvent) => {
      if (wheelQueued) flushInput();
      moveQueued = e;
      requestInputFrame();
    };
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (menuOpen.current) return;
      const wheel = wheelInput(e, point(e));
      if (wheelQueued && wheelQueued.modifiers !== wheel.modifiers) flushInput();
      wheelQueued = {
        ...wheel,
        dx: wheel.dx + (wheelQueued?.dx ?? 0),
        dy: wheel.dy + (wheelQueued?.dy ?? 0),
      };
      requestInputFrame();
    };
    // Cmd+C / Cmd+X arrive as a keydown, or only as a copy/cut event when the app's Edit menu takes the
    // chord: whichever comes first is sent, the other one within a moment is the same copy.
    let copiedAt = 0;
    const sendCopy = (cut: boolean) => {
      if (performance.now() - copiedAt < 300) return;
      copiedAt = performance.now();
      flushInput();
      send({ kind: "copy", cut });
    };
    const onKey = (e: KeyboardEvent) => {
      // The menu over the page takes its own keys.
      if (menuOpen.current || composing.current || e.isComposing || isAppShortcut(e)) return;
      const letter = e.metaKey ? chordLetter(e) : "";
      // Cmd+V arrives as a paste event with the clipboard's text.
      if (letter === "v") return;
      if (!e.ctrlKey && !e.altKey && !e.shiftKey && (letter === "c" || letter === "x")) {
        e.preventDefault();
        if (e.type === "keydown") sendCopy(letter === "x");
        return;
      }
      e.preventDefault();
      flushInput();
      send(keyInput(e.type === "keydown" ? "keyDown" : "keyUp", e));
    };
    const onCopy = (e: ClipboardEvent) => {
      if (menuOpen.current) return;
      e.preventDefault();
      sendCopy(e.type === "cut");
    };
    // macOS can handle Edit > Select All in the native editor without a DOM keydown.
    // Its selection of the marker carries that command to the actual page.
    const relayNativeSelectAll = () => {
      if (document.activeElement !== k || composing.current || k.value !== EDITABLE_MARKER ||
          k.selectionStart !== 0 || k.selectionEnd !== EDITABLE_MARKER.length) return;
      resetKeys();
      flushInput();
      const command = { key: "a", code: "KeyA", keyCode: 65, metaKey: true, ctrlKey: false, altKey: false, shiftKey: false };
      send(keyInput("keyDown", command));
      send(keyInput("keyUp", command));
    };
    const onPaste = (e: ClipboardEvent) => {
      if (menuOpen.current) return;
      const text = e.clipboardData?.getData("text/plain");
      if (!text) return;
      e.preventDefault();
      relayNativeSelectAll();
      flushInput();
      send({ kind: "text", text });
    };
    const onCompStart = () => (composing.current = true);
    const onCompEnd = (e: CompositionEvent) => {
      composing.current = false;
      flushInput();
      if (e.data) send({ kind: "text", text: e.data });
      resetKeys();
    };
    // Whatever lands in the textarea was sent already.
    const onInput = () => {
      if (!composing.current) resetKeys();
    };
    const onContext = (e: MouseEvent) => e.preventDefault();
    c.addEventListener("mousedown", onDown);
    window.addEventListener("mouseup", onUp);
    c.addEventListener("mousemove", onMove);
    // While a button is held the drag continues outside the canvas.
    const onWindowMove = (e: MouseEvent) => {
      if (held !== null && e.target !== c) onMove(e);
    };
    window.addEventListener("mousemove", onWindowMove);
    c.addEventListener("wheel", onWheel, { passive: false });
    r.addEventListener("keydown", onKey);
    r.addEventListener("keyup", onKey);
    r.addEventListener("paste", onPaste);
    r.addEventListener("copy", onCopy);
    r.addEventListener("cut", onCopy);
    k.addEventListener("compositionstart", onCompStart);
    k.addEventListener("compositionend", onCompEnd);
    c.addEventListener("contextmenu", onContext);
    k.addEventListener("input", onInput);
    k.addEventListener("select", relayNativeSelectAll);
    return () => {
      if (inputFrame) cancelAnimationFrame(inputFrame);
      composing.current = false;
      c.removeEventListener("mousedown", onDown);
      window.removeEventListener("mouseup", onUp);
      c.removeEventListener("mousemove", onMove);
      window.removeEventListener("mousemove", onWindowMove);
      c.removeEventListener("wheel", onWheel);
      r.removeEventListener("keydown", onKey);
      r.removeEventListener("keyup", onKey);
      r.removeEventListener("paste", onPaste);
      r.removeEventListener("copy", onCopy);
      r.removeEventListener("cut", onCopy);
      k.removeEventListener("compositionstart", onCompStart);
      k.removeEventListener("compositionend", onCompEnd);
      c.removeEventListener("contextmenu", onContext);
      k.removeEventListener("input", onInput);
      k.removeEventListener("select", relayNativeSelectAll);
    };
  }, [tab]);

  const pick = (index: number | null) => {
    pickRef.current?.(index);
    keys.current?.focus({ preventScroll: true });
  };
  const pickValue = (value: string | null) => {
    pickerDoneRef.current?.(value);
    keys.current?.focus({ preventScroll: true });
  };

  return (
    <div ref={root} className="chrome-view" tabIndex={-1}>
      <canvas key={tab} ref={canvas} aria-label="Page" data-testid="chrome-view" />
      <textarea ref={keys} className="chrome-keys" aria-label="Page keyboard input" autoCapitalize="off" autoCorrect="off" spellCheck={false} tabIndex={-1} />
      {menu ? <SelectMenu menu={menu} at={lastPress.current} onPick={pick} /> : null}
      {picker && !menu ? <ValuePicker picker={picker} at={lastPress.current} onDone={pickValue} /> : null}
    </div>
  );
}

/**
 * The canvas size for a page that is not the panel's size: as large as fits, in the page's own
 * proportions and never enlarged. `null` for a page that fills the panel (a pixel of rounding, and
 * the moment a resize takes to reach the page, are not a size of its own).
 */
export function fitted(page: { width: number; height: number }, width: number, height: number): { width: number; height: number } | null {
  if (page.width <= 0 || page.height <= 0 || width <= 0 || height <= 0) return null;
  if (Math.abs(page.width - width) <= 2 && Math.abs(page.height - height) <= 2) return null;
  const scale = Math.min(1, width / page.width, height / page.height);
  return { width: Math.round(page.width * scale), height: Math.round(page.height * scale) };
}

/** The next option from `from` in direction `dir` that can be chosen, or `from` when there is none. */
export function nextEnabled(options: readonly SelectOption[], from: number, dir: 1 | -1): number {
  for (let n = 1; n <= options.length; n++) {
    const i = (((from + dir * n) % options.length) + options.length) % options.length;
    if (!options[i]!.disabled) return i;
  }
  return from;
}

/**
 * A page's select drawn by the panel where the user pressed (headless Chrome's own popup is never on
 * the screencast). Arrows, Home/End and a typed letter move; Enter or a click chooses; Esc or Tab
 * closes unchanged.
 */
export function SelectMenu({ menu, at, onPick }: { menu: PageMenu; at: { x: number; y: number } | null; onPick: (index: number | null) => void }) {
  const { options, selected } = menu;
  const [current, setCurrent] = useState(() => (selected >= 0 && !options[selected]?.disabled ? selected : nextEnabled(options, -1, 1)));
  const list = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: at?.x ?? 0, top: at?.y ?? 0 });

  // Inside the view: below the press when it fits, above it otherwise.
  useLayoutEffect(() => {
    const el = list.current;
    const box = el?.parentElement;
    if (!el || !box) return;
    const x = at?.x ?? 0;
    const y = at?.y ?? 0;
    const left = Math.max(0, Math.min(x, box.clientWidth - el.offsetWidth));
    const top = y + el.offsetHeight <= box.clientHeight ? y : Math.max(0, y - el.offsetHeight);
    setPos({ left, top });
    el.focus({ preventScroll: true });
  }, [at]);

  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-index="${current}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const k = e.key;
    let handled = true;
    if (k === "ArrowDown") setCurrent((c) => nextEnabled(options, c, 1));
    else if (k === "ArrowUp") setCurrent((c) => nextEnabled(options, c, -1));
    else if (k === "Home") setCurrent(nextEnabled(options, -1, 1));
    else if (k === "End") setCurrent(nextEnabled(options, options.length, -1));
    else if (k === "Enter" || k === " ") onPick(current >= 0 && !options[current]?.disabled ? current : null);
    else if (k === "Escape" || k === "Tab") onPick(null);
    else if (k.length === 1 && !e.metaKey && !e.ctrlKey) {
      // Type-ahead: the next option starting with the letter.
      const letter = k.toLowerCase();
      const n = options.length;
      for (let step = 1; step <= n; step++) {
        const i = (current + step) % n;
        if (!options[i]!.disabled && options[i]!.label.toLowerCase().startsWith(letter)) {
          setCurrent(i);
          break;
        }
      }
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  let group = "";
  return (
    <div ref={list} className="chrome-menu" role="listbox" aria-label="Options" tabIndex={-1} style={{ left: pos.left, top: pos.top }} onKeyDown={onKeyDown}>
      {options.map((o, i) => {
        const heading = o.group && o.group !== group ? o.group : null;
        group = o.group;
        return (
          <div key={i}>
            {heading ? <div className="chrome-menu-group" role="presentation">{heading}</div> : null}
            <div
              role="option"
              data-index={i}
              aria-selected={i === current}
              aria-disabled={o.disabled || undefined}
              className={`chrome-menu-option${i === current ? " is-current" : ""}${i === selected ? " is-selected" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => !o.disabled && setCurrent(i)}
              onClick={() => !o.disabled && onPick(i)}
            >
              {o.label || " "}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/**
 * A date, time or color input's picker drawn by the panel where the user pressed: an input of the
 * same type in the app, whose own picker (WebKit's calendar, the system color panel) is visible.
 * Enter or OK applies the value to the page's input; Esc or Cancel closes it unchanged.
 */
export function ValuePicker({ picker, at, onDone }: { picker: PagePicker; at: { x: number; y: number } | null; onDone: (value: string | null) => void }) {
  const [value, setValue] = useState(picker.value);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: at?.x ?? 0, top: at?.y ?? 0 });

  useLayoutEffect(() => {
    const el = box.current;
    const view = el?.parentElement;
    if (!el || !view) return;
    const x = at?.x ?? 0;
    const y = at?.y ?? 0;
    setPos({
      left: Math.max(0, Math.min(x, view.clientWidth - el.offsetWidth)),
      top: y + el.offsetHeight <= view.clientHeight ? y : Math.max(0, y - el.offsetHeight),
    });
    field.current?.focus({ preventScroll: true });
  }, [at]);

  return (
    <div
      ref={box}
      className="chrome-picker"
      role="dialog"
      aria-label="Choose a value for the page"
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={(e) => {
        if (e.key === "Escape") onDone(null);
        else if (e.key === "Enter") onDone(value);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <input
        ref={field}
        type={picker.input}
        aria-label="Value"
        value={value}
        min={picker.min || undefined}
        max={picker.max || undefined}
        step={picker.step || undefined}
        onChange={(e) => setValue(e.target.value)}
      />
      <Button type="button" size="sm" onClick={() => onDone(null)}>
        Cancel
      </Button>
      <Button type="button" size="sm" variant="primary" onClick={() => onDone(value)}>
        OK
      </Button>
    </div>
  );
}

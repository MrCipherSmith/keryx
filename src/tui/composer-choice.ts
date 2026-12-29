// Composer-anchored choice menus.
//
// Permissions, wiki-enrich plans, and agent `ask_user` questions share one UI:
// a mouse+keyboard option list with label + description, docked above the
// input (not in the transcript). Esc returns cancelId. A recommended option is
// marked in the label; whether it is also pre-selected is a separate flag
// (`preselected`), which the decision journal's arms vary.

import type { MenuDecisionAnswer } from "../lib/menu-decisions";

/** One selectable answer. */
export interface ChoiceOption {
  id: string;
  label: string;
  description: string;
  /** When true, the label is prefixed with "(Recommended)". Preselection is separate: see `preselected`. */
  recommended?: boolean;
  /**
   * Whether the menu opens with this option highlighted. Absent: a recommended option is preselected (every
   * menu that never set it behaves as before). The decision journal sets it explicitly: true on the recommended
   * option in arm A, false on every option in arms B, C and D, where no option starts highlighted.
   */
  preselected?: boolean;
}

/** The label as the menu shows it: the "(Recommended)" prefix follows `recommended` only, never preselection. */
export function choiceDisplayLabel(option: Pick<ChoiceOption, "label" | "recommended">): string {
  return option.recommended === true ? `(Recommended) ${option.label}` : option.label;
}

/**
 * The row highlighted when the menu opens, or -1 for none. An option with `preselected: true` wins; when every
 * option says `preselected: false` nothing is highlighted (arms B, C and D); otherwise a recommended option
 * is highlighted, else the first row (every menu that does not set `preselected`).
 */
export function initialChoiceSelection(options: ReadonlyArray<Pick<ChoiceOption, "recommended" | "preselected">>): number {
  const preselected = options.findIndex((o) => o.preselected === true);
  if (preselected >= 0) return preselected;
  if (options.length > 0 && options.every((o) => o.preselected === false)) return -1;
  const recommended = options.findIndex((o) => o.recommended === true && o.preselected !== false);
  return recommended >= 0 ? recommended : 0;
}

/** Request shown in the composer-dock choice menu. */
export interface ComposerChoiceRequest {
  title: string;
  /** Full question, word-wrapped in a viewport of at most ten visible rows. */
  body?: string;
  subtitle?: string;
  /**
   * Short advisory context (one renderable per line) mounted between subtitle and
   * options WHEN IT RESOLVES — the menu is interactive from the first frame, so a
   * slow lookup can never delay the decision. A rejected promise, an empty string,
   * or a resolution that arrives after the menu closed simply shows nothing: the
   * context is advisory and must never gate, alter, or delay an answer.
   */
  context?: Promise<string>;
  options: ChoiceOption[];
  /** Returned when the user presses Esc. */
  cancelId: string;
  /**
   * Called synchronously — instead of waiting or mounting — when another choice
   * already holds this dock and `enqueue` is false. The promise still resolves
   * to `cancelId`, so every existing caller's cancel path runs unchanged.
   */
  onBusy?: () => void;
  /**
   * Default true: wait for the previous choice on this dock to finish, then
   * show this one (so two parallel `spawn_subagent` approvals cannot stack
   * two key listeners in one dock). False: if the dock is already claimed,
   * resolve `cancelId` immediately after `onBusy`.
   */
  enqueue?: boolean;
  /** When aborted, cleanup and resolve `cancelId` (Esc-equivalent). */
  signal?: AbortSignal;
  /** Called once the menu is mounted, before it takes keyboard focus. */
  onOpen?: () => void;
  /** Register only while this specific decision owns the dock. */
  registerMenuDecision?: (request: ComposerChoiceRequest, answer: (value: MenuDecisionAnswer) => boolean, focus: () => void) => () => void;
  /** A second surface can select a displayed option while this exact dock is open. */
  onSelectReady?: (select: (id: string) => boolean) => void;
  /**
   * Enter is ignored for this long after the menu mounts, and for this long
   * after the last printable key reached the menu. A dialog that pops up while
   * the user is typing a message must not be answered by the Enter that was
   * meant to send that message — observed: a typed prompt's Enter approved a
   * shell command the user never read. Default {@link DEFAULT_ACCEPT_DELAY_MS}
   * (0 under `bun test`, where keys are driven synchronously). Esc and clicks
   * are never delayed: refusing, or a deliberate click, is always safe.
   */
  acceptDelayMs?: number;
  /**
   * Flow 401: offer the operator a way to answer in their own words. Adds a last row
   * ("Other answer…") that opens a text input (Enter sends, Esc goes back to the list), and makes Tab on a
   * highlighted option open the same input with that option fixed, so what is typed is the reason for
   * the pick. Only the detailed form ({@link showComposerChoiceDetailed}) can return either result; a
   * menu without this field (an approval, a mode picker, a slash-command picker) has neither row nor key.
   */
  ownAnswer?: { label?: string };
}

/**
 * What the dock resolved with. `id` is an option (or `cancelId`) exactly as before; `own` is the text of
 * the operator's own answer; `reason` is a picked option plus the reason typed for it (flow 401).
 */
export type ComposerChoiceResult =
  | { kind: "id"; id: string }
  | { kind: "own"; text: string }
  | { kind: "reason"; id: string; reason: string };

/** The row that opens the own-answer input. Not an option id anyone can pick: it is never returned. */
const OWN_ROW_ID = "\u0000own-answer";

/** See {@link ComposerChoiceRequest.acceptDelayMs}. */
export const DEFAULT_ACCEPT_DELAY_MS = 400;

function resolveAcceptDelay(request: ComposerChoiceRequest): number {
  if (request.acceptDelayMs !== undefined) {
    return Math.max(0, request.acceptDelayMs);
  }
  return process.env.NODE_ENV === "test" ? 0 : DEFAULT_ACCEPT_DELAY_MS;
}

import { getTheme } from "./theme";
import { boldChunk, dimChunk, roleChunk } from "./theme-text";
import { containsNode, modalHides, modalFocusFallback, modalOwnsKeys } from "./modal-host";
import { debugEvent } from "./debug-log";

type OpenTui = typeof import("@opentui/core");
type Renderer = Awaited<ReturnType<OpenTui["createCliRenderer"]>>;
type Box = InstanceType<OpenTui["BoxRenderable"]>;
type Text = InstanceType<OpenTui["TextRenderable"]>;
type ScrollBox = InstanceType<OpenTui["ScrollBoxRenderable"]>;

type KeypressEvent = {
  name: string;
  ctrl: boolean;
  sequence: string;
  preventDefault: () => void;
  stopPropagation: () => void;
};

/**
 * Defensive cap on the subtitle (command/code preview) text — bounds a
 * pathologically large model-proposed command before it ever reaches the
 * renderer, mirroring `MAX_CHILD_SUMMARY_CHARS`'s bound-everything-that-reaches-
 * a-renderer convention elsewhere in this codebase.
 */
const MAX_SUBTITLE_CHARS = 8_000;

/** Visible rows for the scrollable command/code preview before it scrolls. */
const MAX_SUBTITLE_ROWS = 10;

/**
 * A single-line subtitle at or under this length renders as a plain,
 * non-interactive line — same as before the scrollable-preview rewrite.
 * Only a genuinely multi-line or long subtitle (a real command/code preview,
 * not a short hint like "Esc = new session") gets the ctrl+o-focusable
 * scroll box; otherwise every dialog with any subtitle at all — including
 * ones that never needed it — stole ctrl+o and confused arrow-key nav for no
 * reason.
 */
const SUBTITLE_INLINE_MAX_CHARS = 76;

/** Rows per option (label + description) — mirrors the old `SelectRenderable` layout. */
const OPTION_ROWS = 2;

/** Visible rows for the options list before it scrolls — matches the old `SelectRenderable` cap. */
const MAX_OPTIONS_ROWS = 16;

function onKeypress(r: Renderer, handler: (key: KeypressEvent) => void): () => void {
  (r as unknown as { _internalKeyInput: { onInternal: (e: string, h: (k: KeypressEvent) => void) => void } })._internalKeyInput.onInternal(
    "keypress",
    handler,
  );
  return () =>
    (r as unknown as { _internalKeyInput: { offInternal: (e: string, h: (k: KeypressEvent) => void) => void } })._internalKeyInput.offInternal(
      "keypress",
      handler,
    );
}

type PasteEvent = {
  bytes: Uint8Array;
  preventDefault: () => void;
  stopPropagation: () => void;
};

function onPaste(r: Renderer, handler: (event: PasteEvent) => void): () => void {
  const input = (r as unknown as {
    _internalKeyInput: {
      onInternal: (e: string, h: (p: PasteEvent) => void) => void;
      offInternal: (e: string, h: (p: PasteEvent) => void) => void;
    };
  })._internalKeyInput;
  input.onInternal("paste", handler);
  return () => input.offInternal("paste", handler);
}

/**
 * Receives text that was pasted into an open choice's list step. `afterClose` is true for text that was held
 * while the choice was open: the sink then runs once the dock is released and the caller that awaited the choice
 * has continued, and should hand the text to the same queue a busy shell uses.
 */
export type ChoicePasteSink = (text: string, afterClose?: boolean) => void;

/**
 * What to do with a paste into the list step, read at paste time. `deliver`: to the sink now. `hold`: keep it
 * and deliver once the choice closes (an idle shell, where delivery would start a turn into an open picker).
 * `drop`: discard it with a notice (a modal is open behind the dialog, so the text may be a secret meant for it).
 */
export type ChoicePasteDecision = "deliver" | "hold" | "drop";

/**
 * What to do with a paste, from the three facts that decide it. A modal open behind the dialog drops the paste
 * only when that modal is taking typed text (a secret could be meant for it); behind a read-only modal such as
 * /status the text is an ordinary report and goes the usual way: now when the shell is busy, held when idle.
 */
export function decideChoicePaste(input: { modalOverDock: boolean; modalTakesText: boolean; busy: boolean }): ChoicePasteDecision {
  if (input.modalOverDock && input.modalTakesText) return "drop";
  return input.busy ? "deliver" : "hold";
}

/** Where the keyboard was when each open choice mounted: the field a paste typed at the dialog was most likely meant for. */
const choiceOrigin = new WeakMap<object, FocusTarget | null>();

/**
 * The paste decision for the choice open on `dock`. A modal "takes text" when it says it owns every key (the
 * hand-built secret field) or when a text input inside it holds the keyboard now or held it before the choice
 * opened. Both are signals the modal host and the renderer already expose; a read-only modal has neither.
 */
export function choicePasteDecision(otui: OpenTui, r: Renderer, dock: object, busy: boolean): ChoicePasteDecision {
  const modalOverDock = modalHides(r, dock);
  const isModalField = (node: FocusTarget | null): boolean =>
    node !== null && !modalHides(r, node) && (node instanceof otui.InputRenderable || node instanceof otui.TextareaRenderable);
  const modalTakesText = modalOwnsKeys(r) || isModalField(choiceOrigin.get(dock) ?? null) || isModalField(focusedNode(r));
  return decideChoicePaste({ modalOverDock, modalTakesText, busy });
}

/** One sink per dock, so the call sites that open a choice never have to know about paste. */
const pasteSinks = new WeakMap<object, { sink: ChoicePasteSink; decide: () => ChoicePasteDecision }>();

/**
 * Register (or, with `undefined`, remove) the place where text pasted into an open choice on `dock` goes.
 * A paste into the list step can never answer the dialog: it restarts the accept delay, swallows the next
 * Enter, and lands here. Without a sink the text is dropped and the dialog says so. `decide()` is read at paste
 * time (see {@link ChoicePasteDecision}).
 */
export function setChoicePasteSink(dock: object, sink: ChoicePasteSink | undefined, decide: () => ChoicePasteDecision = () => "deliver"): void {
  if (sink === undefined) {
    pasteSinks.delete(dock);
    heldForDock.delete(dock);
  } else {
    pasteSinks.set(dock, { sink, decide });
  }
}

/** Text held by choices that already closed and not yet delivered, per dock (see {@link flushHeld}). */
const heldForDock = new WeakMap<object, string>();

/**
 * Deliver what closed choices held, on a later task. If another choice has the dock by then (a queued one
 * mounted right after the lock was released) the text stays held for that choice's close: handing it over now
 * would start a turn under an open picker. After the sink was removed (shutdown) nothing is delivered.
 */
function flushHeld(dock: object): void {
  const text = heldForDock.get(dock);
  if (text === undefined) return;
  const sink = pasteSinks.get(dock)?.sink;
  if (sink === undefined) {
    heldForDock.delete(dock);
    return;
  }
  if (dockBusy(dock)) return;
  heldForDock.delete(dock);
  sink(text, true);
}

/** Held pastes are bounded: a flood of them must not grow without limit nor become one huge turn. */
const MAX_HELD_PASTES = 8;
const MAX_HELD_CHARS = 16_384;

/** Control characters other than tab and newline: an escape sequence in a pasted report must not reach the transcript or the model. */
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** The pasted bytes as text the way OpenTUI's own paste handlers read them, with escape and control sequences removed. */
function pastedText(otui: OpenTui, bytes: Uint8Array): string {
  // Line breaks first: a bare CR is a control character too, and would otherwise be stripped and glue two lines.
  const text = otui.decodePasteBytes(bytes).replace(/\r\n?/g, "\n");
  return otui.stripAnsiSequences(text).replace(CONTROL_CHARS, "");
}

/** The slice of a renderable that handing the keyboard back reads. */
type FocusTarget = {
  focus(): void;
  readonly id?: string;
  readonly isDestroyed?: boolean;
  readonly visible?: boolean;
  readonly parent?: unknown;
};

/** What holds the keyboard right now, read through the slice of it this module uses. */
function focusedNode(r: Renderer): FocusTarget | null {
  return r.currentFocusedRenderable as unknown as FocusTarget | null;
}

/**
 * Where each open choice hands the keyboard back, keyed by the choice's own focusable nodes. A choice that
 * opens while another choice holds the keyboard captures one of THOSE nodes; when the outer choice closes
 * first, that node is gone by the time the inner one closes, and following this map from it reaches whatever
 * the outer choice would have handed back instead of nothing.
 */
const handBackFrom = new WeakMap<object, FocusTarget | null>();

/**
 * True when `node` can hold the keyboard again: not destroyed, still attached under `root`, and neither it nor
 * an ancestor hidden. A detached node, or one inside a hidden dropdown, accepts `focus()` and then swallows
 * every key with nothing on screen to show for it.
 */
function canTakeKeyboard(node: FocusTarget, root: unknown): boolean {
  let current: FocusTarget | null | undefined = node;
  while (current !== null && current !== undefined) {
    if (current.isDestroyed === true || current.visible === false) {
      return false;
    }
    if (current === root) {
      return true;
    }
    current = current.parent as FocusTarget | null | undefined;
  }
  return false;
}

/** The first node on the hand-back chain from `start` that can hold the keyboard, or undefined when it runs out. */
function resolveHandBack(start: FocusTarget | null, root: unknown): FocusTarget | undefined {
  const seen = new Set<object>();
  let candidate = start;
  while (candidate !== null && !seen.has(candidate)) {
    if (canTakeKeyboard(candidate, root)) {
      return candidate;
    }
    seen.add(candidate);
    candidate = handBackFrom.get(candidate) ?? modalFocusFallback(candidate);
  }
  return undefined;
}

/**
 * Give the keyboard back to what held it when the choice opened, unless something newer took it while the
 * choice was up: a focus outside the choice's own nodes (another dialog, a modal's tab strip, a field a caller
 * focused) or an open modal that would hide the target. Focus still on the choice, or on nothing at all, is
 * the choice's to return — the case that used to leave the shell with no focus once the busy-agent routing
 * choice closed, because that caller has no `input.focus()` after it.
 */
function handBackFocus(
  r: Renderer,
  previous: FocusTarget | null,
  mounted: ReadonlyArray<{ getChildren: () => unknown[] }>,
  title: string,
): void {
  if ((r as { isDestroyed?: boolean }).isDestroyed === true) {
    return;
  }
  const current = focusedNode(r);
  if (current !== null && !mounted.some((node) => containsNode(node, current))) {
    debugEvent("choice.focus-kept", { title, focused: current.id ?? null });
    return;
  }
  const target = resolveHandBack(previous, r.root);
  if (target === undefined || modalHides(r, target)) {
    debugEvent("choice.focus-not-restored", { title, previous: previous?.id ?? null, modal: target !== undefined });
    return;
  }
  try {
    target.focus();
    debugEvent("choice.focus-restored", { title, focused: target.id ?? null });
  } catch {
    // best-effort: the renderer may be going down under us
  }
}

/** Per-dock waiter chain so concurrent callers cannot both pass `visible===false`. */
const dockChain = new WeakMap<object, Promise<void>>();
/** How many callers currently hold or wait for this dock (sync, for `enqueue:false`). */
const dockDepth = new WeakMap<object, number>();

/** Process-wide dock accounting for stall diagnostics (flow 487): who waits, and how long the holder has held it. */
let diagWaiting = 0;
let diagHolders = 0;
let diagHeldSince = 0;
const diagQueuedSince: number[] = [];

export function composerDockDiagnostics(now: number = Date.now()): {
  holders: number;
  waiting: number;
  holderAgeMs: number | null;
  oldestWaitMs: number | null;
} {
  return {
    holders: diagHolders,
    waiting: diagWaiting,
    holderAgeMs: diagHolders > 0 ? now - diagHeldSince : null,
    oldestWaitMs: diagQueuedSince.length > 0 ? now - Math.min(...diagQueuedSince) : null,
  };
}

function dockBusy(dock: object): boolean {
  return (dockDepth.get(dock) ?? 0) > 0;
}

function lockDock(dock: object): Promise<() => void> {
  dockDepth.set(dock, (dockDepth.get(dock) ?? 0) + 1);
  const queuedAt = Date.now();
  diagWaiting += 1;
  diagQueuedSince.push(queuedAt);
  const prev = dockChain.get(dock) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  dockChain.set(
    dock,
    prev.then(() => mine),
  );
  return prev.then(() => {
    diagWaiting -= 1;
    const at = diagQueuedSince.indexOf(queuedAt);
    if (at >= 0) diagQueuedSince.splice(at, 1);
    diagHolders += 1;
    diagHeldSince = Date.now();
    return (): void => {
      diagHolders -= 1;
      const n = (dockDepth.get(dock) ?? 1) - 1;
      if (n <= 0) {
        dockDepth.delete(dock);
      } else {
        dockDepth.set(dock, n);
      }
      release();
    };
  });
}

/**
 * Show an interactive choice menu inside `dock` (placed above the composer in
 * the main column, same band as the `/` command dropdown). Resolves the chosen
 * option id, or `cancelId` on Esc. Options are a manually painted list (not
 * OpenTUI's `SelectRenderable`) so each row can be clicked directly — the
 * native `SelectRenderable` has no per-item mouse routing, only keyboard.
 *
 * Concurrent calls on the same dock are serialized (queued) unless
 * `enqueue: false`, which cancels immediately while another choice is live.
 *
 * However it closes (answer, Esc, click, abort), the menu hands the keyboard
 * back to whatever held it when the menu opened, provided that is still
 * mounted, visible and not destroyed, and that nothing newer (another focus,
 * an open modal) has taken over meanwhile. A caller that focuses something
 * itself after the await still has the last word.
 */
export async function showComposerChoice(
  otui: OpenTui,
  r: Renderer,
  dock: Box,
  request: ComposerChoiceRequest,
): Promise<string> {
  const result = await showComposerChoiceDetailed(otui, r, dock, request);
  // only a menu that asked for `ownAnswer` can produce the other kinds; a caller that did not is never handed one
  return result.kind === "id" ? result.id : result.kind === "reason" ? result.id : request.cancelId;
}

/** {@link showComposerChoice} that also reports an own answer or a reason (flow 401). */
export async function showComposerChoiceDetailed(
  otui: OpenTui,
  r: Renderer,
  dock: Box,
  request: ComposerChoiceRequest,
): Promise<ComposerChoiceResult> {
  const cancelled: ComposerChoiceResult = { kind: "id", id: request.cancelId };
  const enqueue = request.enqueue !== false;
  if (!enqueue && dockBusy(dock)) {
    debugEvent("choice.busy-cancel", { title: request.title });
    request.onBusy?.();
    return cancelled;
  }
  const queuedAt = Date.now();
  debugEvent("choice.request", { title: request.title, waitingBehind: dockDepth.get(dock) ?? 0 });
  const unlock = await lockDock(dock);
  debugEvent("choice.lock-acquired", { title: request.title, waitedMs: Date.now() - queuedAt });
  let held: string | undefined;
  try {
    if (request.signal?.aborted === true) {
      debugEvent("choice.aborted-before-open", { title: request.title });
      return cancelled;
    }
    const outcome = await presentComposerChoice(otui, r, dock, request);
    held = outcome.held;
    return outcome.result;
  } finally {
    unlock();
    if (held !== undefined) {
      // Text pasted while an idle shell showed this choice. Delivered on a later task: the lock is released and
      // the code awaiting the choice (a picker applying its pick) has run, so a turn it starts sees that state.
      const before = heldForDock.get(dock);
      // The hold branch of the paste handler already counted this join, so it stays inside MAX_HELD_CHARS.
      heldForDock.set(dock, before === undefined ? held : `${before}\n${held}`);
    }
    // Also when this choice held nothing: it may be the one a previous choice's text was waiting behind.
    if (heldForDock.has(dock)) setTimeout(() => flushHeld(dock), 0);
  }
}

function presentComposerChoice(
  otui: OpenTui,
  r: Renderer,
  dock: Box,
  request: ComposerChoiceRequest,
): Promise<{ result: ComposerChoiceResult; held: string | undefined }> {
  // Reentrancy guard: every choice menu in this shell shares one `dock`, and
  // each call below mounts its own rows AND wires its own global keypress
  // listener directly onto the renderer. Nothing stops a second call from
  // starting while the first is still pending — without this check, two
  // menus stack in the same dock and two listeners both react to the same
  // keystroke, so an Enter meant for the second dialog can also resolve the
  // first with whatever it happened to have selected, silently answering an
  // approval the user never actually looked at. One choice open at a time,
  // full stop.
  if (dock.visible === true) {
    debugEvent("choice.dock-already-visible", { title: request.title });
    request.onBusy?.();
    return Promise.resolve({ result: { kind: "id", id: request.cancelId }, held: undefined });
  }
  return new Promise((resolve) => {
    // Read before anything below can move it: `onOpen` may blur the composer (the shell approval does), and the
    // options list takes the keyboard at the end. `cleanup` hands it back (see `handBackFocus`).
    const previousFocus = focusedNode(r);
    choiceOrigin.set(dock, previousFocus);
    const ownEnabled = request.ownAnswer !== undefined;
    const options = request.options.map((o) => ({
      ...o,
      displayLabel: choiceDisplayLabel(o),
    }));
    if (ownEnabled) {
      options.push({
        id: OWN_ROW_ID,
        label: request.ownAnswer?.label ?? "Other answer…",
        description: "Type your own answer instead of choosing an option",
        displayLabel: request.ownAnswer?.label ?? "Other answer…",
      });
    }
    /** The text step: the own answer (no fixed option) or the reason for the option that was fixed. */
    let textStep: { fixed: string | undefined } | undefined;
    let ownInput: InstanceType<OpenTui["InputRenderable"]> | undefined;
    let ownNote: Text | undefined;

    // The own-answer row (appended last, no preselection flag) is not an option to judge: it must not turn a
    // "nothing highlighted" menu into one that highlights the first row, which one Enter would answer.
    let selected = initialChoiceSelection(request.options);

    dock.visible = true;
    const openedAt = Date.now();
    const acceptDelayMs = resolveAcceptDelay(request);
    let lastTypedAt = 0;
    /** A paste reached the list step: the next Enter, whatever the gap, is part of it and answers nothing. */
    let pasteArmed = false;
    /** The same guard for the text step: a paste stays in the input, and the next Enter is not the one that sends it. */
    let textPasteArmed = false;
    let pasteNotice: string | undefined;
    const heldPastes: string[] = [];
    let heldChars = 0;
    /** What was held while the choice was open; handed to the caller of `presentComposerChoice`. */
    let heldText: string | undefined;
    request.onOpen?.();
    const theme = getTheme();

    const rawSubtitle = request.subtitle !== undefined && request.subtitle.length > 0 ? request.subtitle : undefined;
    const subtitleText =
      rawSubtitle !== undefined && rawSubtitle.length > MAX_SUBTITLE_CHARS
        ? `${rawSubtitle.slice(0, MAX_SUBTITLE_CHARS)}\n…(truncated: ${rawSubtitle.length - MAX_SUBTITLE_CHARS} more characters)`
        : rawSubtitle;
    const subtitleLines = subtitleText?.split("\n") ?? [];
    const hasScrollableSubtitle =
      subtitleLines.length > 1 || (subtitleLines[0]?.length ?? 0) > SUBTITLE_INLINE_MAX_CHARS;
    const subtitleRows = Math.min(Math.max(subtitleLines.length, 1), MAX_SUBTITLE_ROWS);

    const listHint = `${request.body !== undefined ? "↑/↓ Enter · Esc · ctrl+o scroll question" : hasScrollableSubtitle ? "↑/↓ Enter · Esc · ctrl+o scroll cmd" : "↑/↓ Enter · Esc"}${ownEnabled ? " · Tab = pick + reason" : ""}`;
    const title = new otui.TextRenderable(r, {
      id: `ch-title-${Date.now()}`,
      content: otui.t`${boldChunk(otui, request.title)} ${dimChunk(otui, listHint)}`,
    });
    dock.add(title);
    const paintTitle = (): void => {
      const hint = textStep !== undefined ? "Enter send · Esc back" : pasteNotice !== undefined ? `${listHint} · ${pasteNotice}` : listHint;
      title.content = otui.t`${boldChunk(otui, request.title)} ${dimChunk(otui, hint)}`;
    };

    let subtitleScroll: ScrollBox | undefined;
    let subtitleLine: Text | undefined;
    if (hasScrollableSubtitle) {
      subtitleScroll = new otui.ScrollBoxRenderable(r, {
        id: `ch-sub-scroll-${Date.now()}`,
        width: "100%",
        height: subtitleRows,
        scrollY: true,
        contentOptions: { flexDirection: "column" },
      });
      handBackFrom.set(subtitleScroll, previousFocus);
      for (const [i, line] of subtitleLines.entries()) {
        subtitleScroll.content.add(
          new otui.TextRenderable(r, {
            id: `ch-sub-line-${i}-${Date.now()}`,
            content: otui.t`${roleChunk(otui, "attention", line)}`,
          }),
        );
      }
      dock.add(subtitleScroll);
    } else if (subtitleLines.length > 0) {
      // Trivial one-liner: a plain, non-interactive line — no scroll box, no
      // ctrl+o hint, exactly the pre-rewrite behavior for short subtitles.
      subtitleLine = new otui.TextRenderable(r, {
        id: `ch-sub-${Date.now()}`,
        content: otui.t`${roleChunk(otui, "attention", subtitleLines[0] ?? "")}`,
      });
      dock.add(subtitleLine);
    }

    // Separate from command previews: a question is never character-truncated.
    let bodyScroll: ScrollBox | undefined;
    if (request.body !== undefined) {
      const bodyText = new otui.TextRenderable(r, {
        id: `ch-body-text-${Date.now()}`,
        content: request.body,
        width: "100%",
        wrapMode: "word",
        flexShrink: 0,
      });
      bodyScroll = new otui.ScrollBoxRenderable(r, {
        id: `ch-body-scroll-${Date.now()}`,
        width: "100%",
        height: 1,
        flexShrink: 0,
        scrollX: false,
        scrollY: true,
        contentOptions: { flexDirection: "column" },
        // Use OpenTUI's wrapped line count, not source newlines or JS string length.
        // Layout/resize can change it without changing the question itself.
        renderAfter() {
          const lines = Math.max(1, bodyText.virtualLineCount);
          if (bodyText.height !== lines) bodyText.height = lines;
          // Account for wrapped hints and the input, not just source lines.
          const extraRows = textStep === undefined ? 0 : (ownNote?.height ?? 0) + (ownInput?.height ?? 1);
          // Reserve measured non-shrinking host rows, including multiline input.
          const hostRows = dock.parent?.getChildren()
            .filter((node) => node !== dock && node.visible && node.id !== "transcript")
            .reduce((height, node) => height + node.height, 0) ?? 6;
          const overhead = hostRows + 2 + title.height
            + (subtitleScroll?.height ?? subtitleLine?.height ?? 0) + extraRows;
          const optionHeight = Math.min(4, Math.max(OPTION_ROWS, r.height - overhead - 1), Math.max(optionsRows, OPTION_ROWS));
          if (optionsScroll.height !== optionHeight) optionsScroll.height = optionHeight;
          const available = Math.max(1, r.height - overhead - (textStep === undefined ? optionHeight : 0));
          const height = Math.min(10, available, lines);
          if (this.height !== height) this.height = height;
        },
      });
      bodyScroll.add(bodyText);
      handBackFrom.set(bodyScroll, previousFocus);
      dock.add(bodyScroll);
    }

    const optionsRows = options.length * OPTION_ROWS;
    let optionsLayout = "";
    const optionsScroll = new otui.ScrollBoxRenderable(r, {
      id: `ch-opts-scroll-${Date.now()}`,
      width: "100%",
      height: Math.min(Math.max(optionsRows, OPTION_ROWS), request.body === undefined ? MAX_OPTIONS_ROWS : 4),
      scrollY: true,
      contentOptions: { flexDirection: "column" },
      renderAfter() {
        if (request.body === undefined || textStep !== undefined) return;
        const layout = `${this.width}:${this.viewport.height}:${this.scrollHeight}:${selected}`;
        if (layout === optionsLayout) return;
        optionsLayout = layout;
        const row = rows[selected];
        if (row === undefined) return;
        // The native nearest-edge helper does not move equal-sized rows.
        if (row.box.y < this.viewport.y || row.box.y + row.label.height > this.viewport.y + this.viewport.height) {
          this.scrollTo(this.scrollTop + row.box.y - this.viewport.y);
        }
      },
    });
    dock.add(optionsScroll);
    handBackFrom.set(optionsScroll, previousFocus);
    const optionsBox = optionsScroll.content;

    const rows: { id: string; box: Box; label: Text; desc: Text }[] = [];
    const paintOptions = (): void => {
      for (const [i, o] of options.entries()) {
        const row = rows[i];
        if (row === undefined) {
          continue;
        }
        const active = i === selected;
        row.box.backgroundColor = active ? theme.highlight : undefined;
        row.label.fg = active ? theme.focus : theme.text;
        row.label.content = active ? otui.t`${boldChunk(otui, o.displayLabel)}` : o.displayLabel;
        row.desc.content = otui.t`${dimChunk(otui, o.description.length > 0 ? o.description : " ")}`;
        if (active) {
          // Keyboard nav (↑/↓) must keep the highlighted row on-screen once
          // the list is taller than `MAX_OPTIONS_ROWS` — a mouse click never
          // needs this since the row is already visible to be clicked.
          optionsScroll.scrollChildIntoView(row.id);
        }
      }
    };

    let unregisterMenuDecision: (() => void) | undefined;
    let settled = false;
    const onAbort = (): void => {
      finish(request.cancelId, "abort");
    };
    const settle = (result: ComposerChoiceResult, via: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      // the typed text is never logged: only that a text step ended, and how
      debugEvent("choice.finish", {
        title: request.title,
        id: result.kind === "own" ? "(own answer)" : result.id,
        kind: result.kind,
        via,
        openMs: Date.now() - openedAt,
      });
      cleanup();
      resolve({ result, held: heldText });
    };
    const finish = (id: string, via = "key"): void => {
      if (id === OWN_ROW_ID) {
        openTextStep(undefined);
        return;
      }
      settle({ kind: "id", id }, via);
    };
    const mountedExtras = (): Array<Box | Text | InstanceType<OpenTui["InputRenderable"]>> => [
      ...(ownInput !== undefined ? [ownInput] : []),
      ...(ownNote !== undefined ? [ownNote] : []),
    ];
    /** Swap the list for the text input. `fixed` is the picked option (a reason), or undefined (an own answer). */
    function openTextStep(fixed: string | undefined): void {
      if (settled || textStep !== undefined) {
        return;
      }
      textStep = { fixed };
      optionsScroll.visible = false;
      const picked = fixed === undefined ? undefined : options.find((o) => o.id === fixed);
      ownNote = new otui.TextRenderable(r, {
        id: `ch-own-note-${Date.now()}`,
        content: otui.t`${dimChunk(otui, picked === undefined ? "Your own answer — Enter sends, Esc goes back to the options" : `Reason for "${picked.label}" — Enter sends, Esc goes back to the options`)}`,
      });
      ownInput = new otui.InputRenderable(r, { id: `ch-own-input-${Date.now()}`, value: "", marginTop: 0 });
      handBackFrom.set(ownInput, previousFocus);
      dock.add(ownNote);
      dock.add(ownInput);
      paintTitle();
      ownInput.focus();
      debugEvent("choice.text-step", { title: request.title, fixed: fixed ?? null });
    }
    function closeTextStep(): void {
      if (textStep === undefined) {
        return;
      }
      textStep = undefined;
      textPasteArmed = false;
      try {
        ownInput?.blur();
        for (const node of mountedExtras()) {
          dock.remove(node);
        }
      } catch {
        // best-effort
      }
      const gone = mountedExtras();
      ownInput = undefined;
      ownNote = undefined;
      setTimeout(() => {
        for (const node of gone) {
          try {
            node.destroyRecursively();
          } catch {
            // already gone
          }
        }
      }, 0);
      optionsScroll.visible = true;
      paintTitle();
      paintOptions();
      optionsScroll.focus();
    }
    /** Enter in the text step: whitespace-only text is refused and the input stays open. */
    function submitTextStep(): void {
      const step = textStep;
      const typed = ownInput?.value ?? "";
      if (step === undefined) {
        return;
      }
      if (typed.trim().length === 0) {
        if (ownNote !== undefined) {
          ownNote.content = otui.t`${roleChunk(otui, "attention", "Type something first — an empty answer is not sent (Esc goes back)")}`;
        }
        return;
      }
      if (step.fixed === undefined) {
        settle({ kind: "own", text: typed.trim() }, "own-text");
      } else {
        settle({ kind: "reason", id: step.fixed, reason: typed.trim() }, "reason-text");
      }
    }

    for (const [i, o] of options.entries()) {
      const rowId = `ch-opt-${i}-${Date.now()}`;
      const box = new otui.BoxRenderable(r, {
        id: rowId,
        width: "100%",
        flexDirection: "column",
        onMouseDown: (event) => {
          // Otherwise the renderer focuses the options scrollbox after this
          // handler, stealing focus from the own-answer input just opened.
          event.preventDefault();
          finish(o.id, "click");
        },
      });
      const label = new otui.TextRenderable(r, { id: `ch-opt-l-${i}-${Date.now()}`, content: o.displayLabel });
      const desc = new otui.TextRenderable(r, {
        id: `ch-opt-d-${i}-${Date.now()}`,
        content: otui.t`${dimChunk(otui, o.description.length > 0 ? o.description : " ")}`,
      });
      box.add(label);
      box.add(desc);
      optionsBox.add(box);
      rows.push({ id: rowId, box, label, desc });
    }
    paintOptions();

    // Late-arriving advisory context. It is mounted ABOVE the options (so the
    // command stays the first thing read) but AFTER the menu is already usable.
    let closed = false;
    const contextLines: Text[] = [];
    const mountContext = (text: string): void => {
      if (closed || contextLines.length > 0) {
        return;
      }
      const lines = text.split("\n").map((l) => l.trim()).filter((l) => l.length > 0);
      for (const [i, line] of lines.entries()) {
        const renderable = new otui.TextRenderable(r, {
          id: `ch-ctx-${i}-${Date.now()}`,
          content: otui.t`${dimChunk(otui, line)}`,
        });
        contextLines.push(renderable);
        try {
          dock.insertBefore(renderable, optionsScroll);
        } catch {
          dock.add(renderable); // best-effort: still visible, just below the options
        }
      }
    };
    if (request.context !== undefined) {
      void request.context.then(mountContext).catch(() => {
        // Advisory only: a failed lookup shows no context and no error.
      });
    }

    function cleanup(): void {
      closed = true;
      unregisterMenuDecision?.();
      unregisterMenuDecision = undefined;
      choiceOrigin.delete(dock);
      unsub();
      unsubPaste();
      if (heldPastes.length > 0) {
        heldText = heldPastes.join("\n");
        heldPastes.length = 0;
      }
      request.signal?.removeEventListener("abort", onAbort);
      const mounted = [
        title,
        ...(subtitleScroll !== undefined ? [subtitleScroll] : []),
        ...(subtitleLine !== undefined ? [subtitleLine] : []),
        ...(bodyScroll !== undefined ? [bodyScroll] : []),
        ...contextLines,
        optionsScroll,
        ...mountedExtras(),
      ];
      try {
        // blur first: a delayed duplicate key can otherwise still reach the input after it is detached
        ownInput?.blur();
        for (const node of mounted) {
          dock.remove(node);
        }
      } catch {
        // best-effort
      }
      dock.visible = false;
      // The keyboard goes back on the next microtask, not here. A click on a row is still being dispatched at this
      // point, and the renderer then focuses the nearest focusable ancestor of that row (see `scroll.onMouseDown`
      // in shell-chrome.ts), which is the options box detached just above. A microtask still runs before the
      // caller's continuation, so a caller that focuses something itself after the await keeps the last word.
      queueMicrotask(() => {
        handBackFocus(r, previousFocus, mounted, request.title);
      });
      // `remove` only detaches. A ScrollBox subscribes to the renderer's
      // `selection` event and lets go of it only in `destroy()`, and every
      // renderable stays in OpenTUI's global registry until destroyed — so each
      // dialog used to leak its scroll boxes and rows. After a handful of
      // approvals Node printed a MaxListenersExceededWarning straight onto the
      // TUI ("11 selection listeners added to [CliRenderer]"), corrupting the
      // screen. Destroyed on the next tick, because `finish` can run from a
      // row's own mouse handler, which is still on the stack here.
      setTimeout(() => {
        for (const node of mounted) {
          try {
            node.destroyRecursively();
          } catch {
            // already gone
          }
        }
      }, 0);
    }

    const focusDecision = (): void => {
      if (!settled && !modalHides(r, dock)) (ownInput ?? optionsScroll).focus();
    };
    const onKey = (key: KeypressEvent): void => {
      if (request.registerMenuDecision && key.name === "f6" && !modalHides(r, dock)) {
        focusDecision();
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (!key.ctrl && typeof key.sequence === "string" && key.sequence.length === 1 && key.sequence >= " ") {
        lastTypedAt = Date.now();
      }
      if (textStep !== undefined) {
        // the text step: Esc goes back to the list (it does NOT cancel the question), Enter sends, every
        // other key belongs to the input, which has the focus. No accept-delay here: the operator is
        // deliberately typing into this input, unlike the Enter that approves a dialog.
        if (key.name === "escape") {
          closeTextStep();
        } else if (key.name === "return" || key.name === "linefeed" || key.name === "kpenter") {
          if (textPasteArmed) {
            // The Enter that ends a paste is not the operator's: swallowed once, and the next one sends.
            textPasteArmed = false;
            lastTypedAt = Date.now();
            debugEvent("choice.enter-ignored", { title: request.title, afterPaste: true, textStep: true });
            if (ownNote !== undefined) {
              ownNote.content = otui.t`${roleChunk(otui, "attention", "Text was pasted: press Enter again to send (Esc goes back)")}`;
            }
          } else {
            submitTextStep();
          }
        } else {
          return;
        }
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (key.name === "escape") {
        pasteArmed = false;
        finish(request.cancelId, "escape");
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (ownEnabled && key.name === "tab") {
        const target = options[selected];
        if (target !== undefined && target.id !== OWN_ROW_ID) {
          const now = Date.now();
          if (now - openedAt >= acceptDelayMs && now - lastTypedAt >= acceptDelayMs) {
            openTextStep(target.id);
          }
        } else if (target !== undefined) {
          openTextStep(undefined);
        }
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      const textScroll = bodyScroll ?? subtitleScroll;
      if (textScroll !== undefined && key.ctrl && key.name === "o") {
        const focused = r.currentFocusedRenderable;
        const inScroll = focused !== null && containsNode(textScroll, focused);
        if (inScroll) {
          optionsScroll.focus();
        } else {
          textScroll.focus();
        }
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      const focused = r.currentFocusedRenderable;
      const inScroll = textScroll !== undefined && focused !== null && containsNode(textScroll, focused);
      if (inScroll && key.name !== "return" && key.name !== "linefeed" && key.name !== "kpenter") {
        // Arrow keys / PageUp / PageDown fall through to the scroll box's own
        // native `handleKeyPress`. Enter still confirms the highlighted option
        // — otherwise a focused command preview swallows the only accept key
        // and the turn waits forever with the selector still on screen.
        return;
      }
      if (key.name === "up") {
        selected = selected > 0 ? selected - 1 : options.length - 1; // from "none" (-1) this lands on the last row
        paintOptions();
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (key.name === "down") {
        selected = selected < options.length - 1 ? selected + 1 : 0;
        paintOptions();
        key.preventDefault();
        key.stopPropagation();
        return;
      }
      if (key.name === "return" || key.name === "linefeed" || key.name === "kpenter") {
        if (pasteArmed) {
          // The Enter that ends a paste: swallowed whatever the gap, once. A later, deliberate Enter answers.
          pasteArmed = false;
          // a second Enter right behind it (another paste's) is inside the accept delay again
          lastTypedAt = Date.now();
          debugEvent("choice.enter-ignored", { title: request.title, afterPaste: true });
          key.preventDefault();
          key.stopPropagation();
          return;
        }
        const now = Date.now();
        if (now - openedAt < acceptDelayMs || now - lastTypedAt < acceptDelayMs) {
          // Swallowed, not forwarded: it must not reach the composer either.
          debugEvent("choice.enter-ignored", {
            title: request.title,
            sinceOpenMs: now - openedAt,
            sinceTypingMs: lastTypedAt === 0 ? undefined : now - lastTypedAt,
          });
          key.preventDefault();
          key.stopPropagation();
          return;
        }
        const chosen = options[selected];
        if (chosen !== undefined) {
          finish(chosen.id);
        }
        key.preventDefault();
        key.stopPropagation();
      }
    };
    const onPasteEvent = (event: PasteEvent): void => {
      if (settled) {
        return;
      }
      if (textStep !== undefined) {
        // the text step: the paste belongs to its input, which has the focus; only the Enter after it is guarded
        textPasteArmed = true;
        return;
      }
      lastTypedAt = Date.now();
      pasteArmed = true;
      event.preventDefault();
      event.stopPropagation();
      const text = pastedText(otui, event.bytes);
      const registered = pasteSinks.get(dock);
      const sink = registered?.sink;
      const decision = registered?.decide() ?? "deliver";
      // the pasted text is never logged: only its size
      debugEvent("choice.paste", { title: request.title, chars: text.length, sink: sink !== undefined, decision });
      if (sink === undefined || decision === "drop") {
        pasteNotice = "paste dropped";
        paintTitle();
        return;
      }
      if (decision === "hold") {
        // What this close will join: text an earlier choice left for the dock, then this choice's pastes, one newline apart.
        const before = heldForDock.get(dock);
        const joinedChars = (before === undefined ? 0 : before.length + 1) + heldChars + heldPastes.length + text.length;
        if (heldPastes.length >= MAX_HELD_PASTES || joinedChars > MAX_HELD_CHARS) {
          pasteNotice = "paste dropped: too much held";
          paintTitle();
          return;
        }
        heldPastes.push(text);
        heldChars += text.length;
        pasteNotice = "paste held";
        paintTitle();
        return;
      }
      pasteNotice = "paste queued";
      paintTitle();
      sink(text);
    };
    const unsub = onKeypress(r, onKey);
    const unsubPaste = onPaste(r, onPasteEvent);
    if (request.signal !== undefined) {
      request.signal.addEventListener("abort", onAbort, { once: true });
    }
    optionsScroll.focus();
    debugEvent("choice.open", {
      title: request.title,
      options: options.map((o) => o.id),
      selected: options[selected]?.id,
      scrollableSubtitle: hasScrollableSubtitle,
      acceptDelayMs,
    });
    unregisterMenuDecision = request.registerMenuDecision?.(request, (answer) => {
      if (settled || request.signal?.aborted) return false;
      if (answer.kind === "own") {
        if (!ownEnabled || !answer.text.trim()) return false;
        settle({ kind: "own", text: answer.text.trim() }, "desktop");
      } else {
        if (!request.options.some(option => option.id === answer.choice)) return false;
        finish(answer.choice, "desktop");
      }
      return true;
    }, focusDecision);
    request.onSelectReady?.((id) => {
      if (settled || request.signal?.aborted || !request.options.some((option) => option.id === id)) return false;
      finish(id, "remote");
      return true;
    });
  });
}

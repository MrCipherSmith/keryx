import { IconButton } from "../components/Button";
import { forwardRef, useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AvailableCommand, ConfigOption, ConfigSelectGroup, ConfigSelectOption, SessionModeState } from "../acp/types";
import { MOD } from "../lib/prefs";
import { AttachmentImage } from "./AttachmentImage";
import { Icon, type IconName } from "../components/Icon";
import { RoundButton } from "../components/RoundButton";
import { Menu, type MenuItem } from "../components/Menu";
import { flattenGroups, groupCommands } from "../acp/commands";
import { ContextMeter } from "./ContextMeter";
import type { Usage } from "./reducer";
import { lineCommentRange, type LineComment } from "./lineComments";
import { useChatAttachments, type LocalAttachment, type SaveChatFile, type SaveChatImage } from "./chatImages";
import { adoptNoSessionDraft, draftOf, withDraft } from "./drafts";
import { decodeDraftText, useDraftStorage } from "./draftStorage";
import { appendDictation } from "./speech";
import { buildMentionGroups, type MentionData, type MentionItem } from "../assistant/addressBook";

export interface ComposerHandle {
  focus(): void;
  hasDrafts(): boolean;
  /** Something is typed or attached for `sessionId` (or waits for the next session): it is the operator's, not empty. */
  hasDraftFor(sessionId: string): boolean;
  /** Prefill the target session independently of which session the view has rendered. */
  setText(text: string, sessionId?: string): void;
  /** Add dictated text to the end of the draft on screen. */
  insertText(text: string): void;
  /** Open the mode or model picker (the /mode and /model commands). */
  openMenu(kind: "mode" | "model"): void;
  /** Attach a remark on a changed line to the next message (the Changes tab). False when it was not added. */
  addLineComment(comment: LineComment): boolean;
}

interface Props {
  /** The session the draft belongs to; each session keeps its own draft. */
  sessionId: string | null;
  /** Stable project identity, including the host for remote workspaces. */
  projectIdentity?: string;
  busy: boolean;
  /** The running turn waits for the answer to a card above the message box. */
  waitingForUser?: boolean;
  /** Why sending is impossible right now; null when it is possible. */
  disabledReason: string | null;
  onSide?: (text: string) => boolean;
  commands: AvailableCommand[];
  modes: SessionModeState | null;
  model: ConfigOption | undefined;
  /**
   * The session's reasoning-effort option (category `thought_level`): the levels its current model accepts. Absent
   * when keryx publishes none for the model; then there is no selector. A pick goes through `onModel` with its id.
   */
  thoughtLevel?: ConfigOption | undefined;
  sendKey: "enter" | "mod-enter";
  /**
   * Everything the user submits: a command line, plain text, or text for the queue while a turn runs.
   * True when it was handled; the draft is cleared only then (a refused command keeps it).
   */
  onSend: (text: string, imagePaths: readonly string[], localAttachments: readonly LocalAttachment[], lineComments?: readonly LineComment[]) => boolean | Promise<boolean>;
  saveImage?: SaveChatImage;
  saveFile?: SaveChatFile;
  discardFile?: (path: string) => Promise<void>;
  /** Called with the saved file/image paths that went out with a message the host accepted; the host now owns them. */
  onAttachmentsSent?: (paths: readonly string[]) => void;
  loadImage?: (path: string) => Promise<string>;
  pickAttachmentFolder?: () => Promise<string | null>;
  /** Ranked project-relative paths for an `@` mention query (the caller caps the list; a bare `@` is a query too). Without it `@` does nothing. */
  searchFiles?: (query: string) => Promise<string[]>;
  /**
   * The assistant chat's `@` popup (ADR-0005): projects, requests waiting for the operator and live sessions. `load`
   * reads them when the popup opens (null: nothing to offer, e.g. keryx has the address book off) and may hand over what
   * it already has through `onFirst`; a picked request is handed to `onOpenRequest` and its `@query` leaves the text.
   */
  mentionSource?: { load: (onFirst: (data: MentionData) => void) => Promise<MentionData | null>; onOpenRequest: (requestId: string) => void };
  onStop: () => void;
  onMode: (id: string) => void;
  onModel: (configId: string, value: string) => void;
  /** Open the Providers dialog (the provider picker's last item, the same as /connect). */
  onProviders?: () => void;
  /** Context that goes out with the next message (page elements picked in the browser panel). */
  attachments?: readonly ComposerAttachment[];
  onRemoveAttachment?: (key: number) => void;
  /** Whether any session has unsent text or attachments in this project view. */
  onDraftsChange?: (dirty: boolean) => void;
  replyPlaceholder?: string | undefined;
  replyDraftKey?: string | undefined;
  /** Context fill for the toolbar gauge; with `onCompact` and `onDetails` it shows its menu. */
  usage?: Usage | null;
  onCompact?: () => void;
  onDetails?: () => void;
  /** Voice controls; each part is present only where it works. */
  voice?: ComposerVoice | undefined;
}

export interface ComposerVoice {
  /**
   * The microphone button: one press starts a dictation, the next ends it. Each phrase lands in the draft at
   * the pause that ends it; `state` and `seconds` are what the status line under the text says meanwhile.
   */
  dictation?: { state: DictationState; seconds: number; onToggle: () => void };
  /** The speaker button: whether finished replies are read aloud; while one is being read, a press silences it. */
  speech?: { enabled: boolean; speaking: boolean; /** The reply's recap is being written; nothing is audible yet. */ preparing?: boolean; onToggle: () => void; onStop: () => void };
}

export interface ComposerAttachment {
  key: number;
  label: string;
  /** Tooltip: where it came from. */
  title?: string;
}

type DictationState = "idle" | "preparing" | "listening" | "transcribing" | "stopping";

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** What the voice status line says; null when nothing is being recorded or read. */
export function voiceStatusText(voice: ComposerVoice | undefined): string | null {
  const d = voice?.dictation;
  if (d && d.state !== "idle") {
    if (d.state === "preparing") return "Preparing the microphone…";
    if (d.state === "listening") return `Listening ${clock(d.seconds)} · pause and your words appear · press the microphone to finish`;
    if (d.state === "transcribing") return "Writing down what you said… wait before the next phrase";
    return "Finishing…";
  }
  if (!voice?.speech?.speaking) return null;
  return voice.speech.preparing ? "Preparing a spoken recap of the reply… · press the speaker to cancel" : "Reading aloud · press the speaker to stop";
}

export const COMPOSER_MAX_PX = 260;

/** An empty box stays at its CSS minimum: the wrapped placeholder must never size it. */
export function fitComposerHeight(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  if (el.value === "") {
    el.style.height = "";
    return;
  }
  el.style.height = `${Math.min(el.scrollHeight, COMPOSER_MAX_PX)}px`;
}

const MODE_ICON: Record<string, IconName> = { ask: "shield", trust: "shieldCheck", auto: "sparkle" };

function isGroup(o: ConfigSelectOption | ConfigSelectGroup): o is ConfigSelectGroup {
  return "group" in o && Array.isArray((o as ConfigSelectGroup).options);
}

function modelName(option: ConfigOption): string {
  for (const o of option.options) {
    if (isGroup(o)) {
      const hit = o.options.find((x) => x.value === option.currentValue);
      if (hit) return hit.name;
    } else if (o.value === option.currentValue) return o.name;
  }
  return option.currentValue;
}

/**
 * The provider id a model option belongs to: keryx writes `<provider>/<model>` and describes it with the
 * provider id — or, for a provider account, with the account's name, when the value's prefix decides.
 */
export function providerOf(o: ConfigSelectOption): string {
  if (o.description && o.value.startsWith(`${o.description}/`)) return o.description;
  const i = o.value.indexOf("/");
  return i > 0 ? o.value.slice(0, i) : "";
}

/**
 * The name a model option's provider is shown under. keryx describes an account's models (flow 542)
 * with the account's name while the value keeps the account id (`deepseek-2/<model>` described as
 * "Work"); every other option is described with its provider id, which is then the name.
 */
export function providerLabelOf(o: ConfigSelectOption): string {
  return o.description ? o.description : providerOf(o);
}

export function modelChoices(option: ConfigOption | undefined): ConfigSelectOption[] {
  return (option?.options ?? []).flatMap((o) => (isGroup(o) ? o.options : [o]));
}

/** OpenRouter's `:free` suffix covers a keryx that does not send the flag yet. */
export function isFreeChoice(o: ConfigSelectOption): boolean {
  return o._meta?.keryx?.free === true || o.value.endsWith(":free");
}

export const Composer = forwardRef<ComposerHandle, Props>(function Composer(
  { sessionId, projectIdentity, busy, waitingForUser = false, disabledReason, replyPlaceholder, replyDraftKey, commands, modes, model, thoughtLevel, sendKey, onSend, onSide, saveImage, saveFile, discardFile, onAttachmentsSent, loadImage, pickAttachmentFolder, searchFiles, mentionSource, onStop, onMode, onModel, onProviders, attachments = [], onRemoveAttachment, usage, onCompact, onDetails, onDraftsChange, voice },
  ref,
) {
  const [drafts, setDrafts, draftSaveFailed] = useDraftStorage(projectIdentity, "text", decodeDraftText);
  // A prefill made before the first session exists waits in the no-session slot; the session inherits it.
  useLayoutEffect(() => setDrafts((d) => adoptNoSessionDraft(d, sessionId)), [sessionId]);
  const draftKey = replyDraftKey ?? sessionId;
  const renderedDraftKey = useRef(draftKey);
  useLayoutEffect(() => { renderedDraftKey.current = draftKey; }, [draftKey]);
  const text = draftOf(drafts, draftKey);
  const setText = (t: string) => setDrafts((d) => withDraft(d, draftKey, t));
  const [sel, setSel] = useState(0);
  const listId = useId();
  const [dismissed, setDismissed] = useState(false);
  const [slashSession, setSlashSession] = useState<string | null>(null);
  useLayoutEffect(() => setSlashSession(null), [sessionId]);
  const showAllCommands = sessionId !== null && slashSession === sessionId;
  const [menu, setMenu] = useState<"add" | "mode" | "provider" | "model" | "reasoning" | null>(null);
  const [modelQuery, setModelQuery] = useState("");
  const [freeOnly, setFreeOnly] = useState(false);
  // Each opening starts with an empty search; the free filter is a preference and stays.
  useLayoutEffect(() => { if (menu !== "model") setModelQuery(""); }, [menu]);
  const addBtn = useRef<HTMLButtonElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const modeBtn = useRef<HTMLButtonElement>(null);
  const modelBtn = useRef<HTMLButtonElement>(null);
  const providerBtn = useRef<HTMLButtonElement>(null);
  const reasoningBtn = useRef<HTMLButtonElement>(null);
  // The model each provider last ran in this window; picking that provider again returns to it.
  const lastModel = useRef(new Map<string, string>());
  const disabled = disabledReason !== null;
  const localDraft = useChatAttachments(sessionId, { projectIdentity, saveImage, saveFile, discardFile, pickFolder: pickAttachmentFolder });
  const hasUnavailableAttachments = localDraft.items.some(item => item.kind === "unavailable");
  const hasAttachments = attachments.length > 0 || localDraft.items.length > 0;
  const hasDrafts = Object.keys(drafts).length > 0 || localDraft.hasDrafts || attachments.length > 0;
  useLayoutEffect(() => onDraftsChange?.(hasDrafts), [hasDrafts, onDraftsChange]);
  useImperativeHandle(ref, () => ({
    focus: () => area.current?.focus(),
    hasDraftFor: (target: string) =>
      draftOf(drafts, target) !== "" || draftOf(drafts, null) !== "" || attachments.length > 0 || (target === sessionId && localDraft.hasDrafts),
    hasDrafts: () => hasDrafts,
    setText: (t: string, targetSessionId?: string) => {
      const target = targetSessionId ?? draftKey;
      setDrafts((d) => withDraft(d, target, t));
      requestAnimationFrame(() => {
        if (renderedDraftKey.current !== target) return;
        const el = area.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(t.length, t.length);
      });
    },
    insertText: (spoken: string) => {
      setDrafts((d) => withDraft(d, draftKey, appendDictation(draftOf(d, draftKey), spoken)));
      requestAnimationFrame(() => {
        const el = area.current;
        if (!el) return;
        el.focus();
        el.setSelectionRange(el.value.length, el.value.length);
      });
    },
    openMenu: (kind) => setMenu(kind),
    addLineComment: localDraft.addLineComment,
  }));

  // `/` opens the palette over every advertised command, grouped; a space ends the name and closes it.
  const groups = useMemo(() => {
    if (disabled || menu === "add") return [];
    if (showAllCommands) return groupCommands(commands, "");
    if (dismissed || !text.startsWith("/") || /\s/.test(text)) return [];
    return groupCommands(commands, text.slice(1));
  }, [text, commands, dismissed, disabled, menu, showAllCommands]);
  const commandMatches = useMemo(() => flattenGroups(groups), [groups]);

  // `@word` ending at the caret (at the start or after whitespace) opens a file picker over the same popup.
  const [caret, setCaret] = useState(0);
  // Results are tagged with the query they answer, so a stale list is never shown or selectable.
  const [found, setFound] = useState<{ query: string; files: string[] } | null>(null);
  const pendingCaret = useRef<number | null>(null);
  const searchRef = useRef(searchFiles);
  useEffect(() => {
    searchRef.current = searchFiles;
  });
  const slashMode = text.startsWith("/") && !/\s/.test(text);
  const mention = useMemo(() => {
    if ((!searchFiles && !mentionSource) || disabled || menu === "add" || showAllCommands || slashMode || dismissed) return null;
    const m = /(^|\s)@(\S*)$/.exec(text.slice(0, Math.min(caret, text.length)));
    return m ? { start: m.index + (m[1] ?? "").length, query: m[2] ?? "" } : null;
  }, [text, caret, searchFiles, mentionSource, disabled, menu, showAllCommands, slashMode, dismissed]);
  const mentionQuery = mention ? mention.query : null;
  useEffect(() => {
    if (mentionQuery === null) {
      setFound((f) => (f ? null : f));
      return;
    }
    let stale = false;
    const timer = setTimeout(() => {
      const search = searchRef.current;
      if (!search) return;
      search(mentionQuery).then(
        (r) => { if (!stale) setFound({ query: mentionQuery, files: r }); },
        () => { if (!stale) setFound(null); },
      );
    }, 120);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [mentionQuery]);
  // The address book's data is read once each time the popup opens; typing filters it here.
  const [bookData, setBookData] = useState<MentionData | null>(null);
  const bookOpen = mentionSource !== undefined && mention !== null;
  const sourceRef = useRef(mentionSource);
  useEffect(() => {
    sourceRef.current = mentionSource;
  });
  useEffect(() => {
    if (!bookOpen) {
      setBookData(null);
      return;
    }
    let stale = false;
    sourceRef.current?.load((data) => { if (!stale) setBookData(data); }).then(
      (data) => { if (!stale) setBookData(data); },
      () => { if (!stale) setBookData(null); },
    );
    return () => { stale = true; };
  }, [bookOpen]);
  const bookGroups = useMemo(() => (bookData && mention ? buildMentionGroups(bookData, mention.query) : []), [bookData, mention?.query]);
  const bookItems = useMemo(() => bookGroups.flatMap((g) => g.items), [bookGroups]);
  const mentionFiles = mention && commandMatches.length === 0 && found?.query === mention.query ? found.files : [];
  const matches: ReadonlyArray<AvailableCommand | string | MentionItem> =
    mentionFiles.length > 0 ? mentionFiles : commandMatches.length > 0 ? commandMatches : bookItems;
  const active = Math.min(sel, matches.length - 1);

  useEffect(() => setSel(0), [text]);
  // Rows that arrive while the popup is open (the waiting requests) must not move the highlight to another row.
  const activeBookKey = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const at = bookItems.findIndex((item) => item.key === activeBookKey.current);
    if (at >= 0) setSel(at);
  }, [bookData]);
  useLayoutEffect(() => {
    activeBookKey.current = matches === bookItems ? bookItems[active]?.key : undefined;
  });
  useEffect(() => {
    document.getElementById(`${listId}-opt-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, matches, listId]);
  // Grow with the text up to COMPOSER_MAX_PX. Re-fit when the column's width changes too: a narrow moment (a side
  // panel opening, a drag) wraps the text, and a height measured then must not outlive it.
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    fitComposerHeight(el);
    if (typeof ResizeObserver === "undefined") return;
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      fitComposerHeight(el);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [text]);
  useEffect(() => {
    // A chat that gets ready in a hidden view (the assistant attaching in the background) takes no focus.
    if (!disabled && !area.current?.closest("[hidden]")) area.current?.focus();
  }, [disabled]);

  useLayoutEffect(() => {
    const at = pendingCaret.current;
    if (at === null) return;
    pendingCaret.current = null;
    area.current?.setSelectionRange(at, at);
  }, [text]);

  const completeMention = (path: string) => {
    if (!mention) return;
    const before = text.slice(0, mention.start);
    const after = text.slice(Math.min(caret, text.length));
    const insert = `@${path} `;
    pendingCaret.current = before.length + insert.length;
    setText(`${before}${insert}${after}`);
    setCaret(before.length + insert.length);
    area.current?.focus();
  };

  /** A project or a session inserts its project's handle; a request opens its card and the `@query` leaves the text. */
  const pickBookItem = (item: MentionItem) => {
    if (item.mentionKind !== "request") {
      completeMention(item.handle);
      return;
    }
    if (!mention) return;
    const before = text.slice(0, mention.start);
    const after = text.slice(Math.min(caret, text.length));
    pendingCaret.current = before.length;
    setText(`${before}${after}`);
    setCaret(before.length);
    sourceRef.current?.onOpenRequest(item.requestId);
  };

  const complete = (c: AvailableCommand) => {
    const suffix = showAllCommands ? (text.startsWith("/") ? text.match(/\s[\s\S]*/)?.[0] ?? " " : ` ${text}`) : " ";
    setText(`/${c.name}${suffix}`);
    setSlashSession(null);
    setDismissed(false);
    area.current?.focus();
  };

  const send = async () => {
    // A command line is trimmed; other text keeps a leading space, which is what makes "/x" text for the model.
    const t = text.startsWith("/") ? text.trim() : text.replace(/^[\r\n]+/, "").trimEnd();
    if ((!t.trim() && !hasAttachments) || disabled || hasUnavailableAttachments) return;
    if (localDraft.isSaving()) {
      localDraft.warn("Wait for the attachments to finish, then send again.");
      return;
    }
    const images = localDraft.items.flatMap((item) => item.kind === "image" ? [item.path] : []);
    const local = localDraft.items.flatMap((item) => item.kind === "file" || item.kind === "folder" ? [item] : []);
    const comments = localDraft.items.flatMap((item) => item.kind === "line-comment" ? [item.comment] : []);
    const sentFiles = localDraft.items.filter((item) => item.kind === "image" || item.kind === "file").map((item) => item.path);
    const finishSend = localDraft.beginSend(sentFiles);
    let ok = false;
    try {
      ok = await onSend(t, images, local, comments);
    } finally {
      finishSend(ok);
    }
    if (ok) {
      setSlashSession(null);
      if (sentFiles.length > 0) onAttachmentsSent?.(sentFiles);
      localDraft.remove(localDraft.items.map((item) => item.path));
      setDrafts((d) => draftOf(d, draftKey) === text ? withDraft(d, draftKey, "") : d);
    }
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (matches.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSel((s) => (Math.min(s, matches.length - 1) + 1) % matches.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSel((s) => (Math.min(s, matches.length - 1) - 1 + matches.length) % matches.length);
        return;
      }
      const chosen = matches[active];
      const exact = commandMatches.some((c) => `/${c.name}` === text);
      const isFile = typeof chosen === "string" || (chosen !== undefined && "mentionKind" in chosen);
      if (chosen && (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && (isFile || showAllCommands || !exact)))) {
        e.preventDefault();
        if (typeof chosen === "string") completeMention(chosen);
        else if ("mentionKind" in chosen) pickBookItem(chosen);
        else complete(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setSlashSession(null);
        setDismissed(true);
        return;
      }
    }
    if (e.key === "Escape" && busy) {
      e.preventDefault();
      onStop();
      return;
    }
    if (e.key !== "Enter") return;
    const mod = e.metaKey || e.ctrlKey;
    if (sendKey === "enter" ? !e.shiftKey && !mod : mod) {
      e.preventDefault();
      void send();
    } else if (sendKey === "enter" && mod) {
      e.preventDefault();
      void send();
    }
  };

  const choices = useMemo(() => modelChoices(model), [model]);
  const providers = useMemo(() => [...new Set(choices.map(providerOf).filter(Boolean))], [choices]);
  // Provider id → the name it is shown under (an account's name; otherwise the id).
  const providerLabels = useMemo(() => {
    const labels = new Map<string, string>();
    for (const c of choices) {
      const p = providerOf(c);
      if (p && !labels.has(p)) labels.set(p, providerLabelOf(c));
    }
    return labels;
  }, [choices]);
  const currentChoice = choices.find((c) => c.value === model?.currentValue);
  const currentProvider = currentChoice ? providerOf(currentChoice) : "";
  const currentProviderLabel = providerLabels.get(currentProvider) ?? currentProvider;
  if (currentProvider && currentChoice) lastModel.current.set(currentProvider, currentChoice.value);
  const pickProvider = (p: string) => {
    if (!model || p === currentProvider) return;
    const own = choices.filter((c) => providerOf(c) === p);
    const remembered = own.find((c) => c.value === lastModel.current.get(p));
    const target = remembered ?? own[0];
    if (target) onModel(model.id, target.value);
  };
  const providerItems: MenuItem[] = [
    { kind: "header", id: "h", label: "Provider" },
    ...providers.map<MenuItem>((p) => ({ id: p, label: providerLabels.get(p) ?? p, checked: p === currentProvider, onSelect: () => pickProvider(p) })),
  ];
  if (onProviders) {
    providerItems.push(
      { kind: "separator", id: "providers-sep" },
      { id: "providers", label: "Add or manage providers…", icon: "plus", onSelect: onProviders },
    );
  }

  const currentMode = modes?.availableModes.find((m) => m.id === modes.currentModeId);
  const modeItems: MenuItem[] = [
    { kind: "header", id: "h", label: "Permission mode for this session" },
    ...(modes?.availableModes ?? []).map<MenuItem>((m) => ({
      id: m.id,
      label: m.name,
      description: m.description ?? undefined,
      checked: m.id === modes?.currentModeId,
      onSelect: () => m.id !== modes?.currentModeId && onMode(m.id),
    })),
  ];
  const providerChoices = choices.filter((x) => !currentProvider || providerOf(x) === currentProvider);
  const hasFree = providerChoices.some(isFreeChoice);
  const words = modelQuery.toLowerCase().split(/\s+/).filter(Boolean);
  const modelItems: MenuItem[] = model
    ? providerChoices
        .filter((x) => !(freeOnly && hasFree) || isFreeChoice(x))
        .filter((x) => words.every((w) => `${x.name} ${x.value}`.toLowerCase().includes(w)))
        .map<MenuItem>((x) => ({
          id: x.value,
          label: x.name,
          description: x.description ?? undefined,
          hint: isFreeChoice(x) ? "free" : undefined,
          checked: x.value === model.currentValue,
          onSelect: () => onModel(model.id, x.value),
        }))
    : [];

  const reasoningChoices = useMemo(() => modelChoices(thoughtLevel), [thoughtLevel]);
  const currentReasoning = reasoningChoices.find((x) => x.value === thoughtLevel?.currentValue);
  const reasoningLabel = currentReasoning?.name ?? thoughtLevel?.currentValue ?? "";
  const reasoningItems: MenuItem[] = thoughtLevel
    ? [
        { kind: "header", id: "h", label: "Reasoning effort" },
        ...reasoningChoices.map<MenuItem>((x) => ({
          id: x.value,
          label: x.name,
          description: x.description ?? undefined,
          checked: x.value === thoughtLevel.currentValue,
          onSelect: () => x.value !== thoughtLevel.currentValue && onModel(thoughtLevel.id, x.value),
        })),
      ]
    : [];

  const voiceLine = voiceStatusText(voice);
  const sendHint = sendKey === "enter" ? "Return to send · Shift+Return for a new line" : `${MOD}Return to send`;

  return (
    <div className={`composer${disabled ? " is-disabled" : ""}${busy ? " is-busy" : ""}`}>
      {mentionFiles.length > 0 ? (
        <ul id={listId} className="slash-pop" role="listbox" aria-label="File mentions">
          <li role="presentation" className="slash-group-wrap">
            <div className="slash-group">Files</div>
            <ul role="presentation">
              {mentionFiles.map((path, i) => {
                const cut = path.lastIndexOf("/") + 1;
                return (
                  <li
                    key={path}
                    id={`${listId}-opt-${i}`}
                    role="option"
                    aria-selected={i === active}
                    className={i === active ? "is-sel" : ""}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      completeMention(path);
                    }}
                    onMouseMove={() => i !== active && setSel(i)}
                  >
                    <span className="slash-name truncate" title={path}>
                      @<span style={{ opacity: 0.6, fontWeight: 400 }}>{path.slice(0, cut)}</span>{path.slice(cut)}
                    </span>
                  </li>
                );
              })}
            </ul>
          </li>
        </ul>
      ) : commandMatches.length > 0 ? (
        <ul id={listId} className="slash-pop" role="listbox" aria-label="Slash commands">
          {groups.map((g) => (
            <li key={g.group} role="presentation" className="slash-group-wrap">
              <div className="slash-group">{g.group}</div>
              <ul role="presentation">
                {g.items.map((c) => {
                  const i = commandMatches.indexOf(c);
                  return (
                    <li
                      key={c.name}
                      id={`${listId}-opt-${i}`}
                      role="option"
                      aria-selected={i === active}
                      className={i === active ? "is-sel" : ""}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        complete(c);
                      }}
                      onMouseMove={() => i !== active && setSel(i)}
                    >
                      <span className="slash-name">/{c.name}</span>
                      {c.input?.hint ? <span className="slash-hint">{c.input.hint}</span> : null}
                      <span className="slash-desc truncate">{c.description}</span>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      ) : bookItems.length > 0 ? (
        <ul id={listId} className="slash-pop" role="listbox" aria-label="Project mentions">
          {bookGroups.map((g) => (
            <li key={g.title} role="presentation" className="slash-group-wrap">
              <div className="slash-group">{g.title}</div>
              <ul role="presentation">
                {g.items.map((item) => {
                  const i = bookItems.indexOf(item);
                  return (
                    <li
                      key={item.key}
                      id={`${listId}-opt-${i}`}
                      role="option"
                      aria-selected={i === active}
                      className={i === active ? "is-sel" : ""}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        pickBookItem(item);
                      }}
                      onMouseMove={() => i !== active && setSel(i)}
                    >
                      <span className="slash-name slash-name-fit truncate" title={item.label}>{item.label}</span>
                      <span className="slash-desc truncate" title={item.detail}>{item.detail}</span>
                    </li>
                  );
                })}
              </ul>
            </li>
          ))}
        </ul>
      ) : null}
      {attachments.length > 0 ? (
        <ul className="composer-attachments" aria-label="Attached page elements">
          {attachments.map((a) => (
            <li key={a.key} className="attach-chip" title={a.title}>
              <Icon name="pick" size={12} />
              <span className="truncate">{a.label}</span>
              {onRemoveAttachment ? (
                <IconButton size="sm" onClick={() => onRemoveAttachment(a.key)} label={`Remove ${a.label}`} title="Remove">
                  <Icon name="x" size={10} />
                </IconButton>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {localDraft.items.length > 0 ? (
        <ul className="composer-attachments" aria-label="Local attachments">
          {localDraft.items.map((item, i) => (
            <li className={`attach-chip${item.kind === "image" ? " image-chip" : ""}${item.kind === "line-comment" ? " comment-chip" : ""}`} key={item.path}
              title={item.kind === "image" ? undefined : item.kind === "line-comment" ? item.comment.text : item.kind === "unavailable" ? item.label : item.path}>
              {item.kind === "image" ? <AttachmentImage path={item.path} alt={`Attached image ${i + 1}`} eager load={loadImage} /> : item.kind === "line-comment" ? <>
                <Icon name="comment" size={12} />
                <span className="truncate">{lineCommentRange(item.comment)} {item.comment.text}</span>
              </> : <>
                <Icon name={item.kind === "unavailable" ? "alert" : item.kind === "folder" ? "folder" : "file"} size={12} />
                <span className="truncate">{item.label}{item.kind === "unavailable" ? " · unavailable" : ""}</span>
              </>}
              <IconButton type="button" size="sm" disabled={localDraft.pending} onClick={() => void localDraft.discard(item)}
                label={`Remove ${item.kind === "image" ? `image ${i + 1}` : item.kind === "line-comment" ? `comment on ${lineCommentRange(item.comment)}` : item.label}`} title="Remove attachment"><Icon name="x" size={12} /></IconButton>
            </li>
          ))}
        </ul>
      ) : null}
      {hasUnavailableAttachments && (
        <div className="composer-image-status" role="status">Remove unavailable items before sending. Add them again to include them.</div>
      )}
      {(draftSaveFailed || localDraft.saveFailed) && (
        <div className="composer-image-status" role="alert">Draft changes could not be saved for reopening.</div>
      )}
      {localDraft.pending || localDraft.error ? (
        <div className="composer-image-status" role={localDraft.error ? "alert" : "status"}>
          {localDraft.error ?? "Adding attachments…"}
        </div>
      ) : null}
      <textarea
        ref={area}
        rows={1}
        value={text}
        disabled={disabled}
        aria-label="Message keryx"
        role={matches.length > 0 ? "combobox" : undefined}
        aria-autocomplete={matches.length > 0 ? "list" : undefined}
        aria-expanded={matches.length > 0 ? true : undefined}
        aria-controls={matches.length > 0 ? listId : undefined}
        aria-activedescendant={matches.length > 0 ? `${listId}-opt-${active}` : undefined}
        placeholder={disabledReason ?? replyPlaceholder ?? (busy ? `${waitingForUser ? "keryx is waiting for your answer above" : "keryx is working"}. ${sendKey === "enter" ? "Enter" : `${MOD}Return`} queues your next message` : "Ask keryx, or type / for commands")}
        onChange={(e) => {
          setText(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          setSlashSession(null);
          setDismissed(false);
        }}
        onPaste={(e) => {
          if (!saveImage || disabled || !sessionId) return;
          const files = Array.from(e.clipboardData.files).filter((file) => file.type.startsWith("image/"));
          if (!files.length) return;
          if (!e.clipboardData.getData("text/plain")) e.preventDefault();
          void localDraft.addFiles(files, true);
        }}
        onKeyDown={onKeyDown}
        onKeyUp={(e) => setCaret(e.currentTarget.selectionStart)}
        onClick={(e) => setCaret(e.currentTarget.selectionStart)}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
      />
      <input key={sessionId} ref={fileInput} type="file" multiple hidden
        aria-label="Choose files or images" accept={saveFile ? undefined : "image/*"}
        onChange={(e) => {
          const files = Array.from(e.currentTarget.files ?? []);
          e.currentTarget.value = "";
          if (!disabled) void localDraft.addFiles(files);
          area.current?.focus();
        }} />
      {voiceLine ? (
        <div className="composer-voice-status" role="status" aria-live="polite">
          {voice?.dictation?.state === "listening" ? <span className="voice-dot" aria-hidden="true" /> : null}
          <span className="truncate">{voiceLine}</span>
        </div>
      ) : null}
      <div className="composer-bar">
        <RoundButton ref={addBtn} tone="outline" glyph="plus" label="Add to message"
          title="Add attachments or slash commands" aria-haspopup="menu" aria-expanded={menu === "add"}
          disabled={disabled} onClick={() => setMenu(menu === "add" ? null : "add")} />
        {modes && modes.availableModes.length > 0 ? (
          <button
            ref={modeBtn}
            className={`chip-btn mode-${modes.currentModeId}`}
            onClick={() => setMenu(menu === "mode" ? null : "mode")}
            aria-haspopup="menu"
            aria-expanded={menu === "mode"}
            disabled={disabled}
            title={`${currentMode?.description ?? "Permission mode"} — applies to this session only; it is not saved as the project default.`}
          >
            <Icon name={MODE_ICON[modes.currentModeId] ?? "shield"} size={13} />
            <span className="truncate" title={currentMode?.name ?? modes.currentModeId}>{currentMode?.name ?? modes.currentModeId}</span>
            <Icon name="chevronDown" size={11} />
          </button>
        ) : null}
        {model ? (
          <button
            ref={providerBtn}
            className="chip-btn"
            onClick={() => setMenu(menu === "provider" ? null : "provider")}
            aria-haspopup="menu"
            aria-expanded={menu === "provider"}
            aria-label="Provider"
            disabled={disabled}
            title="Provider for this session"
          >
            <Icon name="globe" size={13} />
            <span className="truncate chip-model" title={currentProviderLabel || "provider"}>{currentProviderLabel || "provider"}</span>
            <Icon name="chevronDown" size={11} />
          </button>
        ) : null}
        {model ? (
          <button
            ref={modelBtn}
            className="chip-btn"
            onClick={() => setMenu(menu === "model" ? null : "model")}
            aria-haspopup="menu"
            aria-expanded={menu === "model"}
            disabled={disabled}
            title="Model for this session"
          >
            <Icon name="sparkle" size={13} />
            <span className="truncate chip-model" title={modelName(model)}>{modelName(model)}</span>
            <Icon name="chevronDown" size={11} />
          </button>
        ) : null}
        {thoughtLevel && reasoningChoices.length > 0 ? (
          <button
            ref={reasoningBtn}
            className="chip-btn"
            onClick={() => setMenu(menu === "reasoning" ? null : "reasoning")}
            aria-haspopup="menu"
            aria-expanded={menu === "reasoning"}
            aria-label={`Reasoning effort: ${reasoningLabel}`}
            disabled={disabled}
            title="Reasoning effort — the levels this model offers; applies from the next turn and is remembered, like /reasoning"
          >
            <Icon name="gauge" size={13} />
            <span className="truncate">{reasoningLabel}</span>
            <Icon name="chevronDown" size={11} />
          </button>
        ) : null}
        {/* The send keys are the Send button's tooltip: spelled out in the row they pushed the button to a second line.
            The reason sending is off fills the row's free space in place of the spacer, and truncates there. */}
        {disabled && text && disabledReason ? <span className="composer-hint truncate" title={disabledReason}>{disabledReason}</span> : <div className="grow" />}
        {voice?.speech ? (
          <RoundButton
            tone={voice.speech.speaking ? "inverse" : "plain"}
            glyph={voice.speech.speaking ? "stop" : "speaker"}
            pressed={voice.speech.enabled}
            label={voice.speech.speaking ? "Stop reading aloud" : "Read replies aloud"}
            title={voice.speech.speaking ? "Stop reading this reply" : voice.speech.enabled ? "Replies are read aloud · click to turn off" : "Read replies aloud when keryx finishes"}
            onClick={voice.speech.speaking ? voice.speech.onStop : voice.speech.onToggle} />
        ) : null}
        {voice?.dictation ? (
          <RoundButton
            tone={voice.dictation.state === "idle" ? "plain" : "danger"}
            glyph={voice.dictation.state === "idle" ? "mic" : voice.dictation.state === "listening" ? "stop" : "busy"}
            pressed={voice.dictation.state !== "idle"}
            label={voice.dictation.state === "idle" ? "Dictate" : "Stop dictation"}
            title={voice.dictation.state === "idle" ? "Dictate a message" : voice.dictation.state === "stopping" ? "Finishing…" : "Finish dictation"}
            disabled={voice.dictation.state === "idle" ? disabled : voice.dictation.state === "stopping"}
            onClick={voice.dictation.onToggle} />
        ) : null}
        {onCompact && onDetails ? <ContextMeter usage={usage} busy={busy} onCompact={onCompact} onDetails={onDetails} /> : null}
        {busy && onSide && !disabled && !localDraft.pending && !hasAttachments && !text.trimStart().startsWith("/") ? (
          <button type="button" className="btn btn-sm" title="Ask without stopping the current turn" disabled={!text.trim()}
            onClick={() => { if (onSide(text)) setText(""); }}>Side</button>
        ) : null}
        {busy ? (
          <RoundButton className="send-btn" tone="inverse" glyph="stop" label="Stop" title="Stop the current turn (Esc)" onClick={onStop} />
        ) : (
          <RoundButton className="send-btn" tone="accent" glyph="arrowUp" label="Send" title={`Send · ${sendHint}`}
            disabled={disabled || localDraft.pending || hasUnavailableAttachments || (!text.trim() && !hasAttachments)} onClick={() => void send()} />
        )}
      </div>
      {menu === "add" && !disabled ? (
        <Menu anchor={addBtn.current} placement="above" label="Add to message" width={240}
          onClose={() => { setMenu(null); addBtn.current?.focus(); }}
          items={[
            { id: "files", label: "Add files or images", icon: "file", disabled: (!saveFile && !saveImage) || localDraft.pending,
              onSelect: () => fileInput.current?.click() },
            { id: "folder", label: "Add folder", icon: "folder", disabled: !pickAttachmentFolder || localDraft.pending,
              onSelect: () => void localDraft.addFolder() },
            { kind: "separator", id: "commands-separator" },
            { id: "commands", label: "Slash commands", icon: "command", disabled: !sessionId || commands.length === 0,
              onSelect: () => { setSel(0); setSlashSession(sessionId); area.current?.focus(); } },
          ]} />
      ) : null}
      {menu === "mode" ? (
        <Menu
          anchor={modeBtn.current}
          items={modeItems}
          onClose={() => setMenu(null)}
          placement="above"
          label="Permission mode"
          width={320}
          footer="Applies to this session only. The project default does not change."
        />
      ) : null}
      {menu === "reasoning" && thoughtLevel ? (
        <Menu anchor={reasoningBtn.current} items={reasoningItems} onClose={() => setMenu(null)} placement="above" label="Reasoning effort" width={240}
          footer="The levels this model offers. Applies from the next turn and is remembered for new sessions, like /reasoning." />
      ) : null}
      {menu === "provider" ? <Menu anchor={providerBtn.current} items={providerItems} onClose={() => setMenu(null)} placement="above" label="Provider" width={260} /> : null}
      {menu === "model" ? (
        <Menu anchor={modelBtn.current} items={modelItems} onClose={() => setMenu(null)} placement="above" label="Model" width={340}
          header={<>
            <label className="search-field">
              <Icon name="search" size={14} />
              <input data-menu-search type="search" aria-label="Search models" placeholder="Search models" value={modelQuery}
                onChange={(e) => setModelQuery(e.target.value)} />
            </label>
            {hasFree ? (
              <label className="menu-check">
                <input type="checkbox" checked={freeOnly} onChange={(e) => setFreeOnly(e.target.checked)} />
                Free only
              </label>
            ) : null}
          </>}
          footer={modelItems.length === 0 ? "No model matches." : undefined} />
      ) : null}
    </div>
  );
});

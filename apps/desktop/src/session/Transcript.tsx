import { Badge } from "../components/Status";
import { Fragment, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { BrandMark } from "../components/BrandMark";
import type { ToolCallContent, ToolKind } from "../acp/types";
import type { CommandItem, DelegateResultItem, Item, TerminalRunItem } from "./reducer";
import type { Subagent } from "./activity";
import { browserRunReport, browserRunSteps } from "./browserRun";
import { BrowserRunCard } from "./BrowserRunCard";
import { CommandCard } from "./CommandCard";
import { DelegateResultCard } from "./DelegateResultCard";
import { TerminalRunCard } from "./TerminalRunCard";
import { blockText, isUndeliveredRun, streamEndOf } from "./reducer";
import { ContentBlockView } from "./ContentBlockView";
import { formatDuration } from "./duration";
import { DesktopImagePreviews, Markdown, RunSessionContext } from "../components/Markdown";
import type { PrLinks } from "../components/prLinks";
import { UserMessage } from "./UserMessage";
import { readReviewCardPlaces, rememberReviewCardPlaces } from "../review/reviewPlacement";
import type { UserPromptContext } from "./userPrompt";
import { Icon, type IconName } from "../components/Icon";
import { Spinner } from "../components/ui";
import { argLabel, hasRestArgs, primaryInput, quoteArgv, restArgs, visibleProse, visibleText } from "./toolInput";
import { PatchFileView } from "./PatchFileView";
import { patchFiles } from "./patch";
import { feedItems } from "./feedNotices";
import { isRejected, isStoppedSubagentCall, summarizeTools } from "./toolSummary";
import { runButtonTitle, runInTerminal, runnableCommand } from "../panels/panelBus";

type ToolItem = Extract<Item, { kind: "tool" }>;
type BlockItem = Extract<Item, { kind: "block" }>;

const KIND_ICON: Record<ToolKind, IconName> = {
  read: "file",
  edit: "pencil",
  delete: "trash",
  move: "move",
  search: "search",
  execute: "terminal",
  think: "sparkle",
  fetch: "globe",
  switch_mode: "shield",
  other: "wand",
};

type RowStatus = ToolItem["status"] | "rejected" | "stopped";
const STATUS_LABEL: Record<RowStatus, string> = {
  stopped: "Stopped",
  rejected: "Rejected by you",
  pending: "Waiting",
  in_progress: "Running",
  completed: "Done",
  failed: "Failed",
};

function pretty(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

/**
 * Common prefix/suffix trimmed, with two lines of context: a readable change without a diff library.
 * The approval card passes `bodyRef` to measure the scroll box, `expanded` to lift its height cap,
 * and `faithful` to escape the path and every line like a call's input and keep them left to right;
 * the read-only transcript shows the text as it is.
 */
export function DiffView({
  path,
  oldText,
  newText,
  bodyRef,
  expanded = false,
  faithful = false,
}: {
  path: string;
  oldText?: string | null;
  newText: string;
  bodyRef?: Ref<HTMLPreElement>;
  expanded?: boolean;
  faithful?: boolean;
}) {
  const rows = useMemo(() => {
    const a = (oldText ?? "").split("\n");
    const b = newText.split("\n");
    if (!oldText) return b.map((t) => ({ t, k: "add" as const }));
    let pre = 0;
    while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
    let suf = 0;
    while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
    const ctx = 2;
    const out: Array<{ t: string; k: "ctx" | "add" | "del" | "gap" }> = [];
    if (pre > ctx) out.push({ t: `… ${pre - ctx} unchanged lines`, k: "gap" });
    for (let i = Math.max(0, pre - ctx); i < pre; i++) out.push({ t: a[i]!, k: "ctx" });
    for (let i = pre; i < a.length - suf; i++) out.push({ t: a[i]!, k: "del" });
    for (let i = pre; i < b.length - suf; i++) out.push({ t: b[i]!, k: "add" });
    for (let i = a.length - suf; i < Math.min(a.length, a.length - suf + ctx); i++) out.push({ t: a[i]!, k: "ctx" });
    if (suf > ctx) out.push({ t: `… ${suf - ctx} unchanged lines`, k: "gap" });
    return faithful ? out.map((r) => (r.k === "gap" ? r : { ...r, t: visibleText(r.t) })) : out;
  }, [oldText, newText, faithful]);
  const added = rows.filter((r) => r.k === "add").length;
  const removed = rows.filter((r) => r.k === "del").length;
  return (
    <div className={`diff${faithful ? " is-strict" : ""}`}>
      <div className="diff-head">
        <Icon name="file" size={13} />
        <span className="mono truncate">{faithful ? visibleText(path) : path}</span>
        <span className="grow" />
        <span className="diff-stat add">+{added}</span>
        <span className="diff-stat del">−{removed}</span>
      </div>
      <pre ref={bodyRef} className={`diff-body${expanded ? " is-expanded" : ""}`}>
        {rows.map((r, i) => (
          <div key={i} className={`diff-line diff-${r.k}`}>
            <span className="diff-sign" aria-hidden>
              {r.k === "add" ? "+" : r.k === "del" ? "−" : " "}
            </span>
            {r.t || " "}
          </div>
        ))}
      </pre>
    </div>
  );
}

function ToolContent({ c }: { c: ToolCallContent }) {
  if (c.type === "content") return <ContentBlockView block={c.content} />;
  if (c.type === "diff") return <DiffView path={c.path} oldText={c.oldText} newText={c.newText} />;
  return (
    <div className="feed-chip is-muted">
      <Icon name="terminal" size={13} /> Terminal {c.terminalId}
    </div>
  );
}

/** The call's text content, joined: raw output that only repeats it is not shown twice. */
export function contentText(content: readonly ToolCallContent[]): string {
  return content
    .map((c) => (c.type === "content" && c.content.type === "text" ? blockText(c.content) : ""))
    .join("")
    .trim();
}

/** The command an `execute` call ran, when it is one command shown exactly as it reads (D-13 Run button). */
export function runnableToolCommand(item: Pick<ToolItem, "toolKind" | "rawInput">): string | null {
  if (item.toolKind !== "execute") return null;
  const raw = item.rawInput;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const v = o["command"] ?? o["cmd"];
  const cmd = typeof v === "string" ? v : Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string") ? quoteArgv(v as string[]) : null;
  if (cmd === null || visibleText(cmd) !== cmd) return null;
  return runnableCommand(cmd);
}

function StatusGlyph({ status }: { status: RowStatus }) {
  if (status === "rejected") return <Icon name="x" size={13} />;
  if (status === "in_progress") return <Spinner size={13} />;
  if (status === "completed") return <Icon name="check" size={13} strokeWidth={2.25} />;
  if (status === "failed") return <Icon name="x" size={13} strokeWidth={2.25} />;
  return <Icon name="circle" size={11} />;
}

const ToolRow = memo(function ToolRow({ item, subagentId, onShowSubagent }: { item: ToolItem; subagentId?: string; onShowSubagent?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const raw = useMemo(() => {
    const r = pretty(item.rawOutput);
    return r.trim() === contentText(item.content) ? "" : r;
  }, [item.rawOutput, item.content]);
  const primary = useMemo(() => primaryInput(item.rawInput), [item.rawInput]);
  // The arguments are serialised only once the row is opened; a closed row needs just "are there any".
  const args = useMemo(() => (open ? restArgs(item.rawInput) : []), [open, item.rawInput]);
  const title = useMemo(() => visibleProse(item.title), [item.title]);
  const hasBody = item.content.length > 0 || raw !== "" || hasRestArgs(item.rawInput);
  const dur = item.endedAt !== null ? item.endedAt - item.startedAt : null;
  const runnable = useMemo(() => runnableToolCommand(item), [item]);
  const runSession = useContext(RunSessionContext);
  // A call the user refused never ran: it is their answer, not an error.
  const status = useMemo<RowStatus>(() => (isRejected(item) ? "rejected" : subagentId !== undefined && isStoppedSubagentCall(item) ? "stopped" : item.status), [item, subagentId]);
  return (
    <div className={`tool status-${status}${open ? " is-open" : ""}`}>
      <button className="tool-row" onClick={() => setOpen((o) => !o)} aria-expanded={hasBody ? open : undefined} disabled={!hasBody}>
        <span className={`tool-status-glyph status-${status}`} title={STATUS_LABEL[status]}>
          <StatusGlyph status={status} />
        </span>
        <span className="tool-kind-icon" title={item.toolKind}>
          <Icon name={KIND_ICON[item.toolKind] ?? "wand"} size={14} />
        </span>
        <span className="tool-title truncate">
          {title}
          {primary && !title.includes(primary.value) ? <span className="tool-target">{primary.value}</span> : null}
        </span>
        {item.autoApproved ? (
          <Badge tone="ok" title="Allowed by the session's permission mode without asking">
            auto-approved
          </Badge>
        ) : null}
        {status === "failed" ? <Badge tone="danger">failed</Badge> : status === "rejected" ? <Badge>Rejected by you</Badge> : status === "stopped" ? <Badge>stopped</Badge> : null}
        {dur !== null && dur >= 0 ? <span className="tool-dur">{formatDuration(dur)}</span> : null}
        {hasBody ? <Icon name={open ? "chevronDown" : "chevronRight"} size={13} className="tool-chev" /> : <span className="tool-chev" />}
      </button>
      {open && hasBody ? (
        <div className="tool-body">
          {primary ? (
            <div className="tool-section">
              <div className="tool-label">
                {primary.label}
                {runnable !== null ? (
                  <button
                    className="tool-run"
                    onClick={() => runInTerminal(runnable, runSession === null ? undefined : { sessionId: runSession })}
                    title={runButtonTitle(runSession !== null)}
                  >
                    <Icon name="play" size={10} /> Run
                  </button>
                ) : null}
              </div>
              <pre className="out-pre mono-strong">{primary.value}</pre>
            </div>
          ) : null}
          {args.map((a) => {
            const files = a.name === "patch" ? patchFiles(a.text) : null;
            return files ? files.map((file, n) => <PatchFileView key={`${a.id}-${n}`} file={file} />) : (
              <div key={a.id} className="tool-section">
                <div className="tool-label">{argLabel(a, primary !== null)}</div>
                <pre className="out-pre">{a.text}</pre>
              </div>
            );
          })}
          {item.content.map((c, i) => (
            <ToolContent key={i} c={c} />
          ))}
          {raw ? (
            <div className="tool-section">
              <div className="tool-label">Output</div>
              <pre className="out-pre">{raw}</pre>
            </div>
          ) : null}
        </div>
      ) : null}
      {subagentId && onShowSubagent ? (
        <button className="tool-link" onClick={() => onShowSubagent(subagentId)}>
          <Icon name="external" size={12} /> Show subagent
        </button>
      ) : null}
    </div>
  );
});

/**
 * The agent's consecutive calls: one call is its row, several are one line that opens to their rows. A call that started
 * a subagent stays outside the line, because its row is the way to that subagent.
 */
function ToolGroup({ items, spawned, onShowSubagent }: { items: ToolItem[]; spawned: ReadonlyMap<string, string>; onShowSubagent?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const folded = items.filter((t) => !spawned.has(t.toolCallId));
  const summary = summarizeTools(folded);
  const row = (t: ToolItem) => <ToolRow key={t.id} item={t} subagentId={spawned.get(t.toolCallId)} onShowSubagent={onShowSubagent} />;
  // A finished browser test says how it went, and shows its video, without a row being opened.
  const tests = items.map((t) => {
    const report = browserRunReport(t);
    return report ? <BrowserRunCard key={`run-${t.id}`} report={report} {...browserRunSteps(t, report.from)} /> : null;
  });
  if (folded.length < 2) return <><div className="tool-group">{items.map(row)}</div>{tests}</>;
  const { active } = summary;
  const target = active ? primaryInput(active.rawInput)?.value.split("\n")[0] : undefined;
  const now = active ? `${visibleProse(active.title)}${target && !active.title.includes(target) ? ` ${target}` : ""}` : "";
  return (
    <>
      <div className={`tool-fold${open ? " is-open" : ""}`}>
        <button type="button" className="tool-fold-row" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          {active ? <span className="tool-status-glyph status-in_progress"><StatusGlyph status={active.status} /></span> : null}
          <span className="tool-fold-text truncate">
            {summary.text}
            {active ? <span className="tool-fold-now">{summary.text ? " · " : ""}{now}</span> : null}
          </span>
          {summary.failed > 0 ? <span className="tool-fold-failed">{summary.failed} failed</span> : null}
          {summary.rejected > 0 ? <span>{summary.rejected} rejected by you</span> : null}
          <Icon name={open ? "chevronDown" : "chevronRight"} size={13} className="tool-chev" />
        </button>
        {open ? <div className="tool-group">{folded.map(row)}</div> : null}
      </div>
      {folded.length < items.length ? <div className="tool-group">{items.filter((t) => spawned.has(t.toolCallId)).map(row)}</div> : null}
      {tests}
    </>
  );
}

const Thought = memo(function Thought({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = useState(false);
  const summary = useMemo(() => {
    const line = text.replace(/[#*_`>]/g, "").trim().split("\n").find((l) => l.trim()) ?? "";
    return line.length > 110 ? `${line.slice(0, 110)}…` : line;
  }, [text]);
  return (
    <div className={`thought${open ? " is-open" : ""}`}>
      <button className="thought-row" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Icon name="sparkle" size={13} />
        <span className="thought-label">{live ? "Thinking" : "Reasoning"}</span>
        {!open ? <span className="thought-summary truncate">{summary}</span> : null}
        <Icon name={open ? "chevronDown" : "chevronRight"} size={13} />
      </button>
      {open ? (
        <div className="thought-body">
          <Markdown text={text} />
        </div>
      ) : null}
    </div>
  );
});

type Block =
  | { type: "user"; item: Extract<Item, { kind: "user" }> }
  | { type: "agent"; item: Extract<Item, { kind: "agent" }>; first: boolean }
  | { type: "thought"; item: Extract<Item, { kind: "thought" }>; first: boolean }
  | { type: "tools"; items: ToolItem[]; first: boolean }
  | { type: "notice"; item: Extract<Item, { kind: "notice" }> }
  | { type: "userBlock"; item: BlockItem }
  | { type: "agentBlock"; item: BlockItem; first: boolean }
  | { type: "command"; item: CommandItem }
  | { type: "delegate"; item: DelegateResultItem }
  | { type: "terminalRun"; item: TerminalRunItem };

function toBlocks(items: Item[]): Block[] {
  const out: Block[] = [];
  let agentTurnOpen = false;
  for (const it of items) {
    if (it.kind === "user") {
      out.push({ type: "user", item: it });
      agentTurnOpen = false;
      continue;
    }
    if (it.kind === "notice") {
      out.push({ type: "notice", item: it });
      continue;
    }
    if (it.kind === "command") {
      out.push({ type: "command", item: it });
      continue;
    }
    if (it.kind === "delegate") {
      out.push({ type: "delegate", item: it });
      continue;
    }
    // A delivered run's result starts the agent's follow-up turn, as a user message would; a card whose
    // result has not gone is no turn boundary (the turn it was clicked in may still be writing).
    if (it.kind === "terminalRun") {
      out.push({ type: "terminalRun", item: it });
      if (!isUndeliveredRun(it)) agentTurnOpen = false;
      continue;
    }
    if (it.kind === "block" && it.role === "user") {
      out.push({ type: "userBlock", item: it });
      agentTurnOpen = false;
      continue;
    }
    const first = !agentTurnOpen;
    agentTurnOpen = true;
    if (it.kind === "tool") {
      const last = out[out.length - 1];
      if (last?.type === "tools") last.items.push(it);
      else out.push({ type: "tools", items: [it], first });
    } else if (it.kind === "agent") out.push({ type: "agent", item: it, first });
    else if (it.kind === "block") out.push({ type: "agentBlock", item: it, first });
    else out.push({ type: "thought", item: it, first });
  }
  return out;
}

/**
 * The user messages nothing answered: no reply, tool call or agent block before the next user message. A model call that
 * failed, or a turn stopped before it wrote anything, leaves one. Not the newest while `busy` (its turn still runs), one
 * marked "not sent" (its own note says more), a project's reply (not the owner's text), or one sent again later.
 */
export function unansweredIds(items: readonly Item[], busy: boolean): ReadonlySet<number> {
  const ids = new Set<number>();
  const sentLater = new Set<string>();
  let answered = busy;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.kind === "agent" || it.kind === "tool" || (it.kind === "block" && it.role === "agent")) answered = true;
    if (it.kind !== "user") continue;
    if (!answered && !it.failed && it.source !== "project" && !sentLater.has(it.text)) ids.add(it.id);
    if (!it.failed) sentLater.add(it.text);
    answered = false;
  }
  return ids;
}

/** A finished agent turn, for the row under it: what it answered and what it ended on. */
export interface TurnEnd {
  /** Stable for the turn: its first item's id. */
  key: number;
  /** The user message it answers (`turnOpenerId`); null for a turn nobody's message opened. */
  openerId: number | null;
  /** The messages it ended on, after its last tool call; null when it ended on a tool call or a card. */
  reply: string | null;
}

const AGENT_SIDE = new Set(["agent", "thought", "tools", "agentBlock"]);

/**
 * The finished turns, by the index of the block each ends on. A turn is the agent's blocks between two user
 * messages (or a delivered Run result, which starts a new turn as `first` marks); cards and notes between them
 * neither end nor belong to it. The last turn is left out while `busy`: it is still being written.
 */
export function turnEnds(blocks: ReadonlyArray<{ type: string; first?: boolean; item?: unknown; items?: readonly unknown[] }>, busy: boolean): Map<number, TurnEnd> {
  const ends = new Map<number, TurnEnd>();
  let opener: number | null = null;
  let turn: { key: number; opener: number | null; last: number; parts: string[] } | null = null;
  const close = () => {
    if (!turn) return;
    const text = turn.parts.join("\n\n").trim();
    ends.set(turn.last, { key: turn.key, openerId: turn.opener, reply: text === "" ? null : text });
    turn = null;
  };
  blocks.forEach((block, index) => {
    if (block.type === "user" || block.type === "userBlock") {
      close();
      opener = blockItemId(block) ?? null;
      return;
    }
    if (!AGENT_SIDE.has(block.type)) return;
    if (block.first && turn) close();
    turn ??= { key: blockItemId(block) ?? index, opener, last: index, parts: [] };
    turn.last = index;
    if (block.type === "tools") turn.parts = [];
    else if (block.type === "agent") turn.parts.push(String((block.item as { text?: unknown }).text ?? ""));
  });
  if (!busy) close();
  return ends;
}

/** The newest finished turn of `items`, as its footer sees it. */
export function lastTurn(items: Item[]): TurnEnd | null {
  let last: TurnEnd | null = null;
  for (const end of turnEnds(toBlocks(items), false).values()) last = end;
  return last;
}

/**
 * A finished review round's card in the timeline. It sits right after the user message its round started from: the first
 * message containing one of `anchors` (tried in order: the round's head commit, the typed request, the pull request URL).
 * Cards are given oldest round first; a round claims the first matching message after the one the previous round of the
 * same `group` (pull request) claimed, so two rounds on one head land on their own start messages. A card no message
 * matches (the agent started the review mid-turn) keeps the place it first showed at, `places[key]`: it follows the item
 * that was last then, and the conversation continues below it. Only a card with neither goes after the last item, until
 * its place is recorded. Cards sharing a place keep the given (oldest first) order.
 */
export interface ReviewCardSlot {
  key: string;
  group: string;
  anchors: readonly string[];
  node: ReactNode;
}

/** Whether `text` holds `needle` as a whole token: a needle ending in a digit is not followed by another digit. */
function containsAnchor(text: string, needle: string): boolean {
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    if (!/\d$/.test(needle) || !/\d/.test(text.charAt(at + needle.length))) return true;
  }
  return false;
}

/** The id of a block's first item. */
function blockItemId(block: { item?: unknown; items?: readonly unknown[] }): number | undefined {
  const id = ((block.item ?? block.items?.[0]) as { id?: unknown } | undefined)?.id;
  return typeof id === "number" ? id : undefined;
}

/** The block index each card follows (-1: after the last block). */
export function reviewCardPlacement(blocks: ReadonlyArray<{ type: string; item?: unknown; items?: readonly unknown[] }>,
  cards: readonly ReviewCardSlot[], places?: ReadonlyMap<string, number>): Map<string, number> {
  const placed = new Map<string, number>();
  const claimed = new Map<string, number>();
  for (const card of cards) {
    const after = claimed.get(card.group) ?? -1;
    let at = -1;
    for (const needle of card.anchors) {
      if (!needle.trim()) continue;
      at = blocks.findIndex((block, index) => {
        if (index <= after || block.type !== "user") return false;
        const text = (block.item as { text?: unknown } | undefined)?.text;
        return typeof text === "string" && containsAnchor(text, needle);
      });
      if (at >= 0) break;
    }
    if (at >= 0) claimed.set(card.group, at);
    else {
      // Item ids only grow, so the remembered item's block is the last one starting at or before it.
      const place = places?.get(card.key);
      if (place !== undefined) {
        for (let index = blocks.length - 1; index >= 0 && at < 0; index--) {
          if ((blockItemId(blocks[index]!) ?? Infinity) <= place) at = index;
        }
      }
    }
    placed.set(card.key, at);
  }
  return placed;
}

interface Props {
  hideLocalAttachments?: boolean;
  items: Item[];
  /** Runs a command line a card's view sends; returns when its result is shown. */
  onRunCommand?: (line: string, opts: { display?: string; replaceId: number }) => void | Promise<unknown>;
  onEditMessage?: (text: string, context?: UserPromptContext, replaces?: number) => boolean;
  /** Why `onEditMessage` is absent, for the disabled Edit button to say. */
  editBlocked?: string | undefined;
  prLinks?: PrLinks;
  busy: boolean;
  /** The turn waits for the user's answer to a card above the message box: the feed says so instead of "working". */
  waitingFor?: "permission" | "question" | undefined;
  replaying: boolean;
  empty: ReactNode;
  /** Finished review rounds, each placed where its round started. Running rounds are pinned by SessionView instead. */
  reviewCards?: readonly ReviewCardSlot[];
  /** Keys of the rounds SessionView pins: the transcript notes where each started, the place its card takes once it finishes. */
  pinnedReviewKeys?: readonly string[];
  /** The session's subagents: a tool card whose call spawned one links to it. */
  subagents?: readonly Subagent[];
  onShowSubagent?: (id: string) => void;
  /** The session shown: a Run clicked in this transcript is its run, and its result goes back to it (flow 523). */
  sessionId?: string | null;
  /** The row under each finished turn (its actions and tokens). */
  renderTurnEnd?: (turn: TurnEnd) => ReactNode;
}

const NO_CARDS: readonly ReviewCardSlot[] = [];
const NO_KEYS: readonly string[] = [];

export function Transcript(props: Props) {
  return (
    <RunSessionContext.Provider value={props.sessionId ?? null}>
      <DesktopImagePreviews.Provider value={!props.hideLocalAttachments}><TranscriptView {...props} /></DesktopImagePreviews.Provider>
    </RunSessionContext.Provider>
  );
}

function TranscriptView({ hideLocalAttachments, items, busy, waitingFor, replaying, empty, reviewCards = NO_CARDS, pinnedReviewKeys = NO_KEYS, onRunCommand, onEditMessage, editBlocked, prLinks, subagents, onShowSubagent, renderTurnEnd }: Props) {
  const spawned = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of subagents ?? []) if (a.parentToolCallId && !m.has(a.parentToolCallId)) m.set(a.parentToolCallId, a.id);
    return m;
  }, [subagents]);
  const ref = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(true);
  const stick = useRef(true);
  /** The user just opened or closed something: the growth that follows is theirs, not the stream's. */
  const userGrew = useRef(false);
  /** The scroll box's height the last pin was made for; null until a ResizeObserver reports it. */
  const boxHeight = useRef<number | null>(null);
  const blocks = useMemo(() => toBlocks(feedItems(items)), [items]);
  const ends = useMemo(() => (renderTurnEnd && !replaying ? turnEnds(blocks, busy) : null), [blocks, busy, replaying, !renderTurnEnd]);
  const unanswered = useMemo(() => unansweredIds(items, busy || replaying), [items, busy, replaying]);
  const [places, setPlaces] = useState(readReviewCardPlaces);
  const placement = useMemo(() => reviewCardPlacement(blocks, reviewCards, places), [blocks, reviewCards, places]);
  // A round first seen (pinned or already finished) takes its place after the newest item; later items go below it.
  useEffect(() => {
    const newest = items[items.length - 1];
    if (replaying || !newest) return;
    const keys = [...pinnedReviewKeys, ...reviewCards.map(card => card.key)];
    if (keys.length) setPlaces(rememberReviewCardPlaces(keys.map(key => [key, newest.id] as const)));
  }, [items, replaying, reviewCards, pinnedReviewKeys]);
  const cardsAfter = (index: number) => reviewCards.filter(card => placement.get(card.key) === index)
    .map(card => <Fragment key={`review-${card.key}`}>{card.node}</Fragment>);
  // The item the turn streams into: the last before the undelivered Run cards that trail the turn.
  const last = items[streamEndOf(items, busy) - 1];
  const streamingAgent = busy && last?.kind === "agent";
  const streamingThought = busy && last?.kind === "thought";

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onScroll = () => {
      // The box was resized (a card came up under it) and is about to be pinned again: this is the scroll event of an
      // earlier pin, not the user leaving the bottom.
      if (stick.current && boxHeight.current !== null && el.clientHeight !== boxHeight.current) return;
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      stick.current = atBottom;
      setStuck(atBottom);
    };
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => el.removeEventListener("scroll", onScroll);
  }, []);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items, busy]);

  // A message also grows outside React's renders (streamed Markdown, the settle pass, a code block's
  // chrome), and the box itself shrinks when a card or a longer draft comes up under it: while stuck to
  // the bottom, follow every change of either size.
  useEffect(() => {
    const el = ref.current;
    const inner = innerRef.current;
    if (!el || !inner || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const boxResized = el.clientHeight !== boxHeight.current;
      boxHeight.current = el.clientHeight;
      if (userGrew.current && !boxResized) {
        userGrew.current = false;
        return;
      }
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(inner);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const jump = () => {
    const el = ref.current;
    if (!el) return;
    stick.current = true;
    el.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  };

  const renderBlock = (b: (typeof blocks)[number]) => {
    switch (b.type) {
              case "user":
          return <UserMessage key={b.item.id} message={b.item.text} context={hideLocalAttachments ? undefined : b.item.context} failed={b.item.failed} unanswered={unanswered.has(b.item.id)} itemId={b.item.id} source={b.item.source} onEdit={onEditMessage} editBlocked={editBlocked} />;
              case "agent":
                return (
                  <AgentMessage key={b.item.id} first={b.first} text={b.item.text} prLinks={prLinks}
                    streaming={streamingAgent && b.item === last} />
                );
              case "thought":
                return (
                  <div key={b.item.id} className={`turn-agent${b.first ? " turn-start" : ""}`}>
                    {b.first ? <AgentLabel /> : null}
                    <Thought text={b.item.text} live={streamingThought && b.item === last} />
                  </div>
                );
              case "tools":
                return (
                  <div key={`t-${b.items[0]!.id}`} className={`turn-agent${b.first ? " turn-start" : ""}`}>
                    {b.first ? <AgentLabel /> : null}
                    <ToolGroup items={b.items} spawned={spawned} onShowSubagent={onShowSubagent} />
                  </div>
                );
              case "delegate":
                return <DelegateResultCard key={b.item.id} item={b.item} />;
              case "terminalRun":
                return <TerminalRunCard key={b.item.id} item={b.item} />;
              case "command":
                return <CommandCard key={b.item.id} item={b.item} onRun={onRunCommand} />;
              case "userBlock":
                return (
                  <div key={b.item.id} className="turn-user">
                    <div className="user-block">
                      <ContentBlockView block={b.item.block} />
                    </div>
                  </div>
                );
              case "agentBlock":
                return (
                  <div key={b.item.id} className={`turn-agent${b.first ? " turn-start" : ""}`}>
                    {b.first ? <AgentLabel /> : null}
                    <ContentBlockView block={b.item.block} />
                  </div>
                );
              case "notice":
                return <NoticeRow key={b.item.id} item={b.item} />;
    }
  };

  return (
    <div className="transcript-wrap">
      <div className="transcript" ref={ref} aria-live="off">
        <div
          className="transcript-inner"
          ref={innerRef}
          onClickCapture={(e) => {
            if (!(e.target as HTMLElement).closest(".tool-row, .tool-fold-row, .thought-row, details > summary")) return;
            userGrew.current = true;
            // Only the resize this click causes; a click that changes nothing must not skip a later pin.
            window.setTimeout(() => (userGrew.current = false), 150);
          }}
        >
          {replaying ? (
            <div className="loading-row centered">
              <Spinner /> Loading session…
            </div>
          ) : null}
          {items.length === 0 && reviewCards.length === 0 && !replaying ? empty : null}
          {blocks.map((b, i) => (
            <Fragment key={b.type === "tools" ? `t-${b.items[0]!.id}` : `b-${b.item.id}`}>
              {renderBlock(b)}
              {ends?.has(i) && renderTurnEnd ? renderTurnEnd(ends.get(i)!) : null}
              {cardsAfter(i)}
            </Fragment>
          ))}
          {cardsAfter(-1)}
          {busy && waitingFor ? (
            <div className="working is-waiting" role="status">
              <Icon name="alert" size={13} />
              {waitingFor === "permission" ? "Waiting for you to allow or reject the request below" : "Waiting for your answer below"}
            </div>
          ) : busy && !streamingAgent && !streamingThought ? (
            <div className="working" role="status">
              <span className="working-dots" aria-hidden>
                <span />
                <span />
                <span />
              </span>
              keryx is working
            </div>
          ) : null}
        </div>
      </div>
      {!stuck ? (
        <button className="jump-latest" onClick={jump}>
          <Icon name="arrowDown" size={14} /> Jump to latest
        </button>
      ) : null}
    </div>
  );
}

const NoticeRow = memo(function NoticeRow({ item }: { item: Extract<Item, { kind: "notice" }> }) {
  const icon: IconName = item.level === "info" ? "info" : "alert";
  if (!item.system) {
    return (
      <div className={`notice notice-${item.level}`} role={item.level === "error" ? "alert" : undefined}>
        <Icon name={icon} size={14} />
        <span>{item.text}</span>
      </div>
    );
  }
  // keryx's own note: its tag as a label, the body as Markdown (a gate report carries a list of reasons).
  return (
    <div className={`notice notice-system notice-${item.level}`} role={item.level === "error" ? "alert" : undefined}>
      <Icon name={icon} size={14} />
      <div className="notice-main">
        {item.system.tag ? <span className="notice-tag">{item.system.tag}</span> : null}
        {item.text ? <Markdown text={item.text} className="notice-md" /> : null}
      </div>
    </div>
  );
});

export function AgentMessage({ text, label, first = true, streaming, prLinks, children }: {
  text: string; label?: string; first?: boolean; streaming?: boolean; prLinks?: PrLinks; children?: ReactNode;
}) {
  return <div className={`turn-agent${first ? " turn-start" : ""}`}>
    {first && <AgentLabel label={label} />}
    <Markdown text={text} prLinks={prLinks} className={streaming ? "is-streaming" : undefined} />
    {children}
  </div>;
}

function AgentLabel({ label }: { label?: string }) {
  return (
    <div className="agent-label" aria-hidden={label === undefined}>
      <BrandMark className="agent-mark" />
      {label ?? "keryx"}
    </div>
  );
}

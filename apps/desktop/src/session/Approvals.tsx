import { Badge, Banner } from "../components/Status";
import { Button } from "../components/Button";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AskUserResult, PermissionOption, PermissionOutcome, PermissionReasons, ToolKind } from "../acp/types";
import type { Fatal, PendingAsk, PendingPermission } from "./useAcpSession";
import { Icon, type IconName } from "../components/Icon";
import { Dialog, Kbd } from "../components/ui";
import { DiffView } from "./Transcript";
import { PatchFileView } from "./PatchFileView";
import { patchFiles, type PatchFile } from "./patch";
import { commandEffects } from "./commandEffects";
import { argLabel, lineCount, primaryInput, restArgs, visibleProse, visibleText } from "./toolInput";
import { ASK_CONTROLS, askEnter, enterKeyOf, PERMISSION_CONTROLS, permissionEnter } from "./enterGuard";
import { blockText } from "./reducer";
import { childPermission } from "./children";

/** Enter target: the first allow_once, else the first allow option. */
export function defaultAllow(options: PermissionOption[]): PermissionOption | undefined {
  return options.find((o) => o.kind === "allow_once") ?? options.find((o) => o.kind.startsWith("allow"));
}
/** Esc target: the first reject_once, else the first reject option. */
export function defaultReject(options: PermissionOption[]): PermissionOption | undefined {
  return options.find((o) => o.kind === "reject_once") ?? options.find((o) => o.kind.startsWith("reject"));
}

const KIND_COPY: Partial<Record<ToolKind, { icon: IconName; verb: string }>> = {
  execute: { icon: "terminal", verb: "run a command" },
  edit: { icon: "pencil", verb: "change a file" },
  delete: { icon: "trash", verb: "delete a file" },
  move: { icon: "move", verb: "move a file" },
  fetch: { icon: "globe", verb: "fetch from the network" },
  read: { icon: "file", verb: "read a file" },
  search: { icon: "search", verb: "search" },
};

/**
 * keryx tools whose approval is worded by name, because no ACP kind says what they do (flow 542, ledger follow-up
 * review-ui-ux-w1:fu1). `project_session_send` relays text to another project's session; keryx sent it as `execute`
 * before flow 542, which read as "run a command". Never applied to a managed child's request: its title is the child's.
 */
const TOOL_COPY: Readonly<Record<string, { icon: IconName; verb: string; tag: string }>> = {
  project_session_send: { icon: "chat", verb: "send a message to a project", tag: "send" },
};

const PATCH_VERB: Record<PatchFile["change"], string> = { changed: "change", new: "create", deleted: "delete" };

/** Only when keryx did not say why it asks. */
function whyGated(modeId: string | null): string {
  if (modeId === "trust") return "Trust mode still asks for destructive, credential-touching and other escalated calls.";
  if (modeId === "auto") return "Auto mode still asks for calls that touch credentials.";
  if (modeId === "ask") return "Ask mode asks before every gated tool call.";
  return "keryx asks before running gated tools.";
}

/** `toolCall._meta.keryx.reasons`, keeping only well-typed fields. */
export function permissionReasons(meta: unknown): PermissionReasons {
  const raw = (meta as { keryx?: { reasons?: unknown } } | undefined)?.keryx?.reasons;
  if (!raw || typeof raw !== "object") return {};
  const r = raw as Record<string, unknown>;
  const out: PermissionReasons = {};
  for (const k of ["untrustedOrigin", "credentials", "destructive", "publishLease", "hcLaunch", "hookAsk", "alwaysAsk"] as const) {
    if (r[k] === true) out[k] = true;
  }
  if (r.startedFrom === "assistant" || r.startedFrom === "telegram" || r.startedFrom === "hub" || r.startedFrom === "unknown") out.startedFrom = r.startedFrom;
  if (typeof r.ownerRisk === "string" && r.ownerRisk.trim()) out.ownerRisk = r.ownerRisk;
  if (typeof r.publishLeaseDetail === "string" && r.publishLeaseDetail.trim()) out.publishLeaseDetail = r.publishLeaseDetail;
  return out;
}

const STARTED_FROM: Readonly<Record<NonNullable<PermissionReasons["startedFrom"]>, string>> = {
  assistant: "You asked the assistant for this work from Telegram.",
  telegram: "This work started from a Telegram message, so keryx asks in every mode.",
  hub: "This work started from a Team Hub message, so keryx asks in every mode.",
  unknown: "keryx cannot tell where this work started, so it asks in every mode.",
};

/** The sentences that say why keryx asks; untrustedOrigin has its own banner. */
export function reasonLines(r: PermissionReasons): string[] {
  const out: string[] = [];
  if (r.ownerRisk) out.push(`It ${visibleProse(r.ownerRisk)}, so keryx asks you in every mode.`);
  if (r.startedFrom) out.push(STARTED_FROM[r.startedFrom]);
  if (r.destructive) out.push("It can delete or overwrite data, which cannot be undone.");
  if (r.credentials) out.push("It touches credentials or secrets.");
  if (r.publishLease || r.publishLeaseDetail) {
    out.push(r.publishLeaseDetail ? `It publishes outside this machine: ${visibleProse(r.publishLeaseDetail)}` : "It publishes outside this machine.");
  }
  if (r.hcLaunch) out.push("It launches another agent.");
  if (r.hookAsk) out.push("A project hook asked for your confirmation.");
  if (r.alwaysAsk) out.push("This tool is set to always ask.");
  return out;
}

/** Track which review boxes are still partly unread. */
function useUnreadBoxes() {
  const [unreadBoxes, setUnreadBoxes] = useState<ReadonlySet<string>>(() => new Set());
  const reportUnread = useCallback((id: string, isUnread: boolean) => {
    setUnreadBoxes((prev) => {
      if (prev.has(id) === isUnread) return prev;
      const next = new Set(prev);
      if (isUnread) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  return { unreadBoxes, reportUnread };
}

type ReportUnread = (id: string, isUnread: boolean) => void;

/** Report `isUnread` for `id` whenever it changes, and "read" when the box goes away. */
function useReport(id: string, isUnread: boolean, reportUnread: ReportUnread) {
  useEffect(() => reportUnread(id, isUnread), [id, isUnread, reportUnread]);
  useEffect(() => () => reportUnread(id, false), [id, reportUnread]);
}

/**
 * Whether a scroll box hides part of its content, and whether it has been scrolled to its end. It is
 * measured again whenever the box or its content changes size (a narrower window, a font that
 * finished loading, a box above it that expanded), and new content below the fold makes it unread again.
 */
function useOverflowRead(getEl: () => HTMLElement | null, deps: readonly unknown[]) {
  const [overflows, setOverflows] = useState(false);
  const [readToEnd, setReadToEnd] = useState(false);
  useLayoutEffect(() => {
    const el = getEl();
    if (!el) return;
    let lastHeight = el.scrollHeight;
    let alive = true;
    const atEnd = () => el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    const measure = () => {
      if (!alive) return;
      const over = el.scrollHeight > el.clientHeight + 1;
      setOverflows(over);
      if (el.scrollHeight > lastHeight + 1 && !atEnd()) setReadToEnd(false);
      lastHeight = el.scrollHeight;
    };
    const onScroll = () => {
      if (atEnd()) setReadToEnd(true);
    };
    measure();
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    ro?.observe(el);
    for (const child of Array.from(el.children)) ro?.observe(child);
    void document.fonts?.ready.then(measure);
    return () => {
      alive = false;
      ro?.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return { overflows, readToEnd };
}

/** An operator card keryx built for a decision only the operator takes (`toolCall._meta.keryx.card`). */
export interface OperatorCard {
  title: string;
  lines: string[];
}

/** `toolCall._meta.keryx.card`, or null when the request carries none or it is malformed. */
export function operatorCard(meta: unknown): OperatorCard | null {
  const raw = (meta as { keryx?: { card?: unknown } } | undefined)?.keryx?.card;
  if (!raw || typeof raw !== "object") return null;
  const { title, lines } = raw as { title?: unknown; lines?: unknown };
  if (typeof title !== "string" || !title.trim() || !Array.isArray(lines)) return null;
  return { title, lines: lines.filter((line): line is string => typeof line === "string") };
}

interface PermissionProps {
  pending: PendingPermission;
  modeId: string | null;
  queued: number;
  onAnswer: (p: PendingPermission, o: PermissionOutcome) => void;
}

/**
 * A permission request, docked above the message box like a question: the operator's yes/no card when keryx sent one,
 * the tool approval otherwise. It never takes focus by itself and keys typed in the message box never reach it: only its
 * own buttons answer, or Enter/Esc pressed after focus was moved into it.
 */
export function PermissionCard(props: PermissionProps) {
  const card = operatorCard(props.pending.req.toolCall._meta);
  return card ? <OperatorCardPrompt {...props} card={card} /> : <ToolPermissionPrompt {...props} />;
}

/** The card on screen for `sessionId`'s request, if any: a view switch must never land on another session's approval. */
export function shownPermissionCard(sessionId: string): HTMLElement | undefined {
  return [...document.querySelectorAll<HTMLElement>("[data-permission-card]")]
    .find((el) => el.dataset.permissionCard === sessionId && !el.closest("[hidden]"));
}

/** The frame both permission prompts share; `data-permission-card` names the session that asks (see `shownPermissionCard`). */
function PermissionFrame({ sessionId, title, icon, tone, bodyLabel, onKeyDown, footer, children }: {
  sessionId: string;
  title: string;
  icon: IconName;
  tone: "warn" | "danger";
  bodyLabel: string;
  onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void;
  footer: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={`ask-card permission-card tone-${tone}`} data-permission-card={sessionId} aria-labelledby={id} tabIndex={-1} onKeyDown={onKeyDown}>
      <header className="ask-card-head permission-card-head" role="status">
        <Icon name={icon} size={14} />
        <h2 id={id} className="permission-card-title">{title}</h2>
      </header>
      <div className="permission-card-body" role="region" aria-label={bodyLabel} tabIndex={0}>{children}</div>
      <footer className="permission-card-foot">{footer}</footer>
    </section>
  );
}

/** Esc inside a permission card answers it with `decline`; true when it did. */
function escapeDeclines(e: React.KeyboardEvent<HTMLElement>, decline: () => void): boolean {
  if (e.key !== "Escape" || e.nativeEvent.isComposing || e.defaultPrevented) return false;
  e.preventDefault();
  e.stopPropagation();
  decline();
  return true;
}

/** Shown on every approval of a call made after outside content entered the turn (`reasons.untrustedOrigin`). */
export function UntrustedOriginBanner() {
  return (
    <Banner tone="info">
      <Icon name="shield" size={14} />
      <span>This call follows content from an untrusted source (a web page or tool output). Check what it does with care.</span>
    </Banner>
  );
}

/**
 * A decision only the operator takes (close a review round, uphold a finding's premise, waive a gate), asked as a
 * card. The text is the one keryx built from the state the decision changes, not the model's arguments. No is the
 * default: Esc declines, and Yes takes a click or a deliberate move to it.
 */
function OperatorCardPrompt({ pending, queued, onAnswer, card }: PermissionProps & { card: OperatorCard }) {
  const options = pending.req.options ?? [];
  // The first allow is the plain yes; one after it is the card's second yes, named by keryx (`ApprovalMeta.cardChoice`).
  const [allow, ...choices] = options.filter((o) => o.kind === "allow_once");
  const reject = defaultReject(options);
  const decline = () => onAnswer(pending, reject ? { outcome: "selected", optionId: reject.optionId } : { outcome: "cancelled" });
  return (
    <PermissionFrame
      sessionId={pending.sessionId}
      title={visibleProse(card.title)}
      icon="shield"
      tone="warn"
      bodyLabel="Decision details"
      onKeyDown={(e) => { escapeDeclines(e, decline); }}
      footer={
        <div className="approval-main">
          <Button onClick={decline}>No</Button>
          {choices.map((choice) => (
            <Button key={choice.optionId} onClick={() => onAnswer(pending, { outcome: "selected", optionId: choice.optionId })}>
              {visibleText(choice.name)}
            </Button>
          ))}
          <Button variant="primary" disabled={!allow} onClick={() => allow && onAnswer(pending, { outcome: "selected", optionId: allow.optionId })}>
            Yes
          </Button>
        </div>
      }
    >
      <div className="approval-content operator-card" data-testid="operator-card">
        {permissionReasons(pending.req.toolCall._meta).untrustedOrigin ? <UntrustedOriginBanner /> : null}
        <div className="approval-tool">
          <span className="tag">your decision</span>
          <span className="approval-title">{visibleText(pending.req.toolCall.title ?? pending.req.toolCall.toolCallId)}</span>
        </div>
        <ul className="operator-card-lines">
          {card.lines.map((line, i) => (
            <li key={i} className="is-prose" dir="auto">{visibleProse(line)}</li>
          ))}
        </ul>
        <p className="approval-why">
          <Icon name="info" size={13} />
          <span>Only you can take this decision. keryx records your answer with this card; No changes nothing.</span>
        </p>
        {queued > 0 ? <p className="approval-queue">{queued} more request{queued > 1 ? "s" : ""} waiting</p> : null}
      </div>
    </PermissionFrame>
  );
}

function ToolPermissionPrompt({ pending, modeId, queued, onAnswer }: PermissionProps) {
  const { req } = pending;
  const options = req.options ?? [];
  const allow = defaultAllow(options);
  const reject = defaultReject(options);
  const once = options.filter((o) => o.kind === "allow_once" || o.kind === "reject_once");
  // Boxes whose content is partly hidden; Enter does not approve until each is read to its end or expanded.
  const { unreadBoxes, reportUnread } = useUnreadBoxes();
  const contentRef = useRef<HTMLDivElement>(null);
  const [blocked, setBlocked] = useState(false);

  // The card body scrolls too: a call taller than the card hides its last boxes below the fold.
  const body = useOverflowRead(() => contentRef.current?.closest<HTMLElement>(".permission-card-body") ?? null, []);
  useReport("card-body", body.overflows && !body.readToEnd, reportUnread);

  /** A blocked Enter shows where the unread part is. */
  const pointAtUnread = () => {
    setBlocked(true);
    const first = contentRef.current?.querySelector<HTMLElement>('[data-unread="true"]');
    if (first) {
      first.scrollIntoView({ block: "nearest" });
      first.querySelector<HTMLElement>("button")?.focus();
    } else {
      const bodyEl = contentRef.current?.closest<HTMLElement>(".permission-card-body");
      bodyEl?.scrollBy({ top: bodyEl.clientHeight * 0.8 });
    }
  };

  // Enter/Esc act only on keys that start inside this card, never on text fields, and never right after it appears.
  const openedAt = useRef(performance.now());
  const decline = () => onAnswer(pending, reject ? { outcome: "selected", optionId: reject.optionId } : { outcome: "cancelled" });
  const onKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (escapeDeclines(e, decline)) return;
    const v = permissionEnter({ ...enterKeyOf(e, openedAt.current, PERMISSION_CONTROLS, performance.now()), allow, unread: unreadBoxes.size > 0 });
    if (v.verdict === "pass") return;
    e.preventDefault();
    if (v.verdict === "submit") onAnswer(pending, { outcome: "selected", optionId: v.option.optionId });
    else pointAtUnread();
  };

  const tc = req.toolCall;
  const kind = (tc.kind ?? "other") as ToolKind;
  // A managed child's request (child channel §7.2): `rawInput` holds `child`, `agent` and the request itself.
  const child = useMemo(() => childPermission(req), [req]);
  const named = !child && tc.title ? (Object.hasOwn(TOOL_COPY, tc.title) ? TOOL_COPY[tc.title] : undefined) : undefined;
  const copy = named ?? KIND_COPY[kind] ?? { icon: "shield" as IconName, verb: "use a tool" };
  // Only a call of kind `execute` that no name rewords is shown as a shell command.
  const command = kind === "execute" && !named;
  const input = child ? child.request : tc.rawInput;
  const primary = primaryInput(input);
  const diffs = (tc.content ?? []).filter((c) => c.type === "diff");
  const texts = (tc.content ?? []).filter((c) => c.type === "content").map((c) => (c.type === "content" ? blockText(c.content).trim() : "")).filter(Boolean);
  const args = useMemo(() => restArgs(input), [input]);
  const reasons = useMemo(() => permissionReasons(tc._meta), [tc._meta]);
  const why = reasonLines(reasons);
  const effects = useMemo(() => (command && primary ? commandEffects(primary.value) : []), [command, primary?.value]);
  const danger = kind === "delete" || reasons.destructive === true || effects.some((e) => e.kind === "delete");
  // A command that deletes or reaches the network is answered one at a time, as long as there is a yes for just this one.
  const always = options.filter((o) => o.kind === "reject_always" || (o.kind === "allow_always" && (effects.length === 0 || !once.some((x) => x.kind === "allow_once"))));
  // A patch argument is shown as its files; its text is already escaped by `restArgs`.
  const patches = useMemo(() => args.map((a) => (a.name === "patch" ? patchFiles(a.text) : null)), [args]);
  const patched = patches.flatMap((files) => files ?? []);
  const patchTitle = child || patched.length === 0 ? null
    : patched.length > 1 ? `Allow keryx to change ${patched.length} files?`
    : `Allow keryx to ${PATCH_VERB[patched[0]!.change]} ${patched[0]!.path}?`;
  const unread = unreadBoxes.size > 0;

  const answer = (o: PermissionOption) => onAnswer(pending, { outcome: "selected", optionId: o.optionId });
  const label = (o: PermissionOption) => visibleProse(o.name);

  return (
    <PermissionFrame
      sessionId={pending.sessionId}
      title={patchTitle ?? (child ? `Allow @${visibleText(child.child)} to ${copy.verb}?` : `Allow keryx to ${copy.verb}?`)}
      bodyLabel="Request details"
      icon={copy.icon}
      tone={danger ? "danger" : "warn"}
      onKeyDown={onKeyDown}
      footer={
        <div className="approval-foot">
          {always.length > 0 ? (
            <div className="approval-always">
              <span className="approval-always-label">For the rest of this session</span>
              {always.map((o) => (
                <Button key={o.optionId} size="sm" variant="ghost" onClick={() => answer(o)}>
                  {label(o)}
                </Button>
              ))}
            </div>
          ) : null}
          <div className="approval-main">
            <p className={`approval-hint${unread && blocked ? " is-blocked" : ""}`} aria-live="polite">
              {unread ? "Part of this call is not shown yet. Read every box to its end, or show all, before ↵ approves." : ""}
            </p>
            {once
              .filter((o) => o.kind === "reject_once")
              .map((o) => (
                <Button key={o.optionId} onClick={() => answer(o)}>
                  {label(o)}
                </Button>
              ))}
            {once
              .filter((o) => o.kind === "allow_once")
              .map((o) => (
                <Button key={o.optionId} variant={danger ? "danger" : "primary"} onClick={() => answer(o)}>
                  {label(o)}
                </Button>
              ))}
            {once.length === 0
              ? options.map((o) => (
                  <Button key={o.optionId} onClick={() => answer(o)}>
                    {label(o)}
                  </Button>
                ))
              : null}
          </div>
        </div>
      }
    >
      <div ref={contentRef} className="approval-content">
        {patchTitle ? null : (
          <div className="approval-tool">
            <span className="tag">{named?.tag ?? kind}</span>
            <span className="approval-title">{visibleText(tc.title ?? tc.toolCallId)}</span>
          </div>
        )}
        {effects.length > 0 ? (
          <Banner tone={danger ? "danger" : "warn"} data-command-effects="">
            <Icon name="alert" size={14} />
            <span className="approval-effects">{effects.map((e) => <span key={e.text}>{e.text}</span>)}</span>
          </Banner>
        ) : null}
        {child ? (
          <Banner tone="info" data-child-request={child.child}>
            <Icon name="shield" size={14} />
            <span>
              Asked by the child agent @{visibleText(child.child)}{child.agent ? ` (${visibleText(child.agent)})` : ""}, which works in its own worktree. Its text is the agent's output, not yours.
            </span>
          </Banner>
        ) : null}
        {/* A child's request is always marked untrusted by keryx (its text is the agent's output); the child banner says so. */}
        {reasons.untrustedOrigin && !child ? <UntrustedOriginBanner /> : null}
        {primary ? (
          <div className="approval-what">
            <div className="tool-label">{primary.label}</div>
            <ReviewPre
              id="primary"
              text={primary.value}
              className={`out-pre mono-strong is-strict${command ? " is-command" : ""}`}
              prefix={command ? <span className="prompt-sign">$ </span> : null}
              reportUnread={reportUnread}
            />
          </div>
        ) : null}
        {diffs.map((d, i) =>
          d.type === "diff" ? <ReviewDiff key={i} id={`diff-${i}`} path={d.path} oldText={d.oldText} newText={d.newText} reportUnread={reportUnread} /> : null,
        )}
        {texts.map((t, i) => (
          <ReviewPre key={i} id={`content-${i}`} text={visibleText(t)} className="out-pre is-strict" reportUnread={reportUnread} />
        ))}
        {args.map((a, i) => patches[i] ? (
          <div key={a.id} className="approval-what">
            {patches[i]!.map((file, n) => <ReviewPatchFile key={n} id={`${a.id}-${n}`} file={file} reportUnread={reportUnread} />)}
          </div>
        ) : (
          <div key={a.id} className="approval-what">
            <div className="tool-label">{argLabel(a, primary !== null)}</div>
            <ReviewPre id={a.id} text={a.text} className="out-pre is-strict" reportUnread={reportUnread} />
          </div>
        ))}
        {why.length > 0 ? (
          <div className="approval-why">
            <Icon name="info" size={13} />
            <ul>
              {why.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </div>
        ) : reasons.untrustedOrigin ? null : (
          <p className="approval-why">
            <Icon name="info" size={13} />
            <span>{whyGated(modeId)}</span>
          </p>
        )}
        {queued > 0 ? <p className="approval-queue">{queued} more request{queued > 1 ? "s" : ""} waiting</p> : null}
      </div>
    </PermissionFrame>
  );
}

type AskUserProps = {
  pending: PendingAsk;
  onAnswer: (p: PendingAsk, r: AskUserResult) => void;
  onSendToTelegram?: (p: PendingAsk) => Promise<boolean>;
};

export function AskUserDialog(props: AskUserProps) {
  return <AskUserPicker {...props} modal />;
}

export function AskUserCard(props: AskUserProps & { queued?: number }) {
  return <AskUserPicker {...props} />;
}

function AskUserPicker({ pending, onAnswer, onSendToTelegram, modal, queued = 0 }: AskUserProps & {
  modal?: boolean;
  queued?: number;
}) {
  const [projection, setProjection] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const sendToTelegram = async () => {
    setProjection("sending");
    try { setProjection(await onSendToTelegram?.(pending) ? "sent" : "failed"); }
    catch { setProjection("failed"); }
  };
  const { req } = pending;
  const meta = req._meta?.keryx;
  const options = req.options ?? [];
  const recommended = meta?.recommended;
  // Free text only when keryx allows it; an older keryx without the extras and no options still needs a field.
  const allowFree = meta?.allowFreeform === true || (meta === undefined && options.length === 0);
  const irreversible = meta?.irreversible === true;
  // An option starts checked when the journal's arm names it (`_meta.keryx.preselected` is its label); `null` means the arm
  // preselects nothing; absent (no journal, an older keryx) falls back to the recommended option, as the TUI does. An
  // irreversible question pre-checks nothing, and a label that is no option is ignored.
  const flag = meta?.preselected;
  const named = typeof flag === "string" ? flag : flag === undefined ? recommended : undefined;
  const preselected = !irreversible && options.some((o) => o.label === named) ? named : undefined;
  const [picked, setPicked] = useState<string[]>(() => (preselected !== undefined ? [preselected] : []));
  // Where focus lands on open: the option the arm preselected; otherwise the first one, so the recommended row gets no head start.
  const focusIndex = Math.max(0, options.findIndex((o) => o.label === preselected));
  const [free, setFree] = useState("");

  // The raw label is the answer sent back; only what is shown is escaped.
  const toggle = (label: string) => {
    if (!req.multiSelect) setFree("");
    setPicked((p) => (req.multiSelect ? (p.includes(label) ? p.filter((x) => x !== label) : [...p, label]) : [label]));
  };
  const onFree = (v: string) => {
    setFree(v);
    // Single choice: the typed text is the answer, so the checked option must not stay shown as selected.
    if (!req.multiSelect && v.trim()) setPicked([]);
  };
  const answers = free.trim() ? (req.multiSelect ? [...picked, free.trim()] : [free.trim()]) : picked;
  const submit = () => answers.length > 0 && onAnswer(pending, { outcome: "answered", answers });

  // One Enter handler for the whole dialog: ignored right after open, on key repeat, and on buttons (they act on their own).
  const openedAt = useRef(performance.now());
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const verdict = askEnter(enterKeyOf(e, openedAt.current, ASK_CONTROLS, performance.now()));
    if (verdict === "pass") return;
    e.preventDefault();
    if (verdict === "submit") submit();
  };

  const decline = () => onAnswer(pending, { outcome: "cancelled" });
  const footer = <>
    <Button onClick={decline}>Decline {modal ? <Kbd>esc</Kbd> : null}</Button>
    <Button variant={irreversible ? "danger" : "primary"} onClick={submit} disabled={answers.length === 0}>
      Answer {modal ? <Kbd>↵</Kbd> : null}
    </Button>
  </>;
  const body = <>

      <p className="ask-question is-prose" dir="auto">
        {visibleProse(req.question)}
      </p>
      {onSendToTelegram && req._meta?.keryx?.telegramProjectable === true ? (
        <div className="settings-actions">
          <Button type="button" disabled={projection === "sending" || projection === "sent"} onClick={() => void sendToTelegram()}>
            {projection === "sending" ? "Sending…" : projection === "sent" ? "Sent to Telegram" : "Send to Telegram"}
          </Button>
          {projection === "failed" ? <span role="status">Telegram could not receive this question. You can answer here.</span> : null}
        </div>
      ) : null}
      {meta?.irreversible ? (
        <Banner tone="warn">
          <Icon name="alert" size={14} />
          <span>Your answer leads to something that cannot be undone.</span>
        </Banner>
      ) : null}
      {meta?.untrustedContent ? (
        <Banner tone="info">
          <Icon name="shield" size={14} />
          <span>This question includes content from an untrusted source (a web page or tool output). Read it with care.</span>
        </Banner>
      ) : null}
      {options.length > 0 ? (
        <div className="choice-list" role={req.multiSelect ? "group" : "radiogroup"} aria-label="Options">
          {options.map((o, i) => {
            const on = picked.includes(o.label);
            return (
              <label key={i} className={`choice${on ? " is-on" : ""}`}>
                <input
                  type={req.multiSelect ? "checkbox" : "radio"}
                  name={`ask-${pending.id}`}
                  checked={on}
                  onChange={() => toggle(o.label)}
                  data-autofocus={i === focusIndex ? true : undefined}
                />
                <span>
                  <span className="choice-label">
                    <bdi className="is-prose">{visibleProse(o.label)}</bdi>
                    {o.label === recommended ? <Badge tone="ok">Recommended</Badge> : null}
                  </span>
                  {o.description ? (
                    <span className="choice-help is-prose" dir="auto">
                      {visibleProse(o.description)}
                    </span>
                  ) : null}
                </span>
              </label>
            );
          })}
        </div>
      ) : null}
  </>;
  const freeField = allowFree ? (
    <label className="field" style={{ marginTop: options.length ? 12 : 0 }}>
      <span className="field-label">{options.length > 0 ? "Or answer in your own words" : "Your answer"}</span>
      <input value={free} data-autofocus={options.length === 0 ? true : undefined} onChange={(e) => onFree(e.target.value)} />
    </label>
  ) : null;
  return modal ? (
    <Dialog title="keryx has a question" icon={irreversible ? "alert" : "chat"} tone={irreversible ? "warn" : "default"}
      onClose={decline} focusRoot={irreversible && options.length > 0} onKeyDown={onKeyDown} width={540} footer={footer}>
      {body}
      {freeField}
    </Dialog>
  ) : (
    <section className="ask-card" aria-label="Agent question" onKeyDown={onKeyDown}>
      <header className="ask-card-head" role="status"><Icon name="chat" size={14} /> keryx is waiting for your answer
        {queued > 0 ? ` · ${queued} more waiting` : null}
      </header>
      <div className="ask-card-body">{body}</div>
      {/* Outside the scrolling body: a long question or list of options never hides that a free answer is possible. */}
      {freeField}
      <footer className="ask-card-actions">{footer}</footer>
    </section>
  );
}

/**
 * The line above a review box that does not fit: how long it is, whether it has been read, and a
 * Show all / Show less toggle that stays mounted (so it keeps focus).
 */
function ReviewNote({
  size,
  unread,
  expanded,
  onToggle,
}: {
  size: string;
  unread: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <div className={`review-warn${unread ? " is-unread" : ""}`} role="note">
      <Icon name={unread ? "alert" : "check"} size={13} />
      <span>
        {unread
          ? `${size}, not all shown. Scroll to the end or show all before approving with ↵.`
          : expanded
            ? `${size}, all shown.`
            : `${size} — read to the end.`}
      </span>
      <button type="button" className="link-btn" onClick={onToggle} aria-expanded={expanded}>
        {expanded ? "Show less" : "Show all"}
      </button>
    </div>
  );
}

/** Lines of a box's text, as the note says them. */
function sizeOf(lines: number): string {
  return lines > 1 ? `${lines} lines` : "Long value";
}

/**
 * A text box in an approval. When its content does not fit, it says how long it is and reports itself
 * unread until it has been scrolled to the end or expanded; expanding counts as read.
 */
function ReviewPre({
  id,
  text,
  className,
  prefix,
  reportUnread,
}: {
  id: string;
  text: string;
  className: string;
  prefix?: ReactNode;
  reportUnread: ReportUnread;
}) {
  const ref = useRef<HTMLPreElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [seen, setSeen] = useState(false);
  const { overflows, readToEnd } = useOverflowRead(() => ref.current, [text, expanded]);
  const unread = overflows && !expanded && !seen && !readToEnd;
  useReport(id, unread, reportUnread);
  const toggle = () => {
    setSeen(true);
    setExpanded((x) => !x);
  };

  return (
    <div className="review-box" data-unread={unread ? "true" : undefined}>
      {overflows || expanded ? <ReviewNote size={sizeOf(lineCount(text))} unread={unread} expanded={expanded} onToggle={toggle} /> : null}
      <pre ref={ref} tabIndex={overflows ? 0 : undefined} className={`${className}${expanded ? " is-expanded" : ""}`}>
        {prefix}
        {text}
      </pre>
    </div>
  );
}

/** One file of a patch in an approval, under the same read-before-Enter rule. */
function ReviewPatchFile({ id, file, reportUnread }: { id: string; file: PatchFile; reportUnread: ReportUnread }) {
  const ref = useRef<HTMLPreElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [seen, setSeen] = useState(false);
  const { overflows, readToEnd } = useOverflowRead(() => ref.current, [file, expanded]);
  const unread = overflows && !expanded && !seen && !readToEnd;
  useReport(id, unread, reportUnread);
  const toggle = () => {
    setSeen(true);
    setExpanded((x) => !x);
  };
  return (
    <div className="review-box" data-unread={unread ? "true" : undefined}>
      {overflows || expanded ? <ReviewNote size={sizeOf(file.lines.length)} unread={unread} expanded={expanded} onToggle={toggle} /> : null}
      <PatchFileView file={file} bodyRef={ref} expanded={expanded} strict />
    </div>
  );
}

/** A diff in an approval: escaped like every other box, and under the same read-before-Enter rule. */
function ReviewDiff({
  id,
  path,
  oldText,
  newText,
  reportUnread,
}: {
  id: string;
  path: string;
  oldText?: string | null;
  newText: string;
  reportUnread: ReportUnread;
}) {
  const ref = useRef<HTMLPreElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [seen, setSeen] = useState(false);
  const { overflows, readToEnd } = useOverflowRead(() => ref.current, [oldText, newText, expanded]);
  const unread = overflows && !expanded && !seen && !readToEnd;
  useReport(id, unread, reportUnread);
  const lines = useMemo(() => lineCount(newText) + lineCount(oldText ?? ""), [oldText, newText]);
  const toggle = () => {
    setSeen(true);
    setExpanded((x) => !x);
  };

  return (
    <div className="review-box" data-unread={unread ? "true" : undefined}>
      {overflows || expanded ? <ReviewNote size={sizeOf(lines)} unread={unread} expanded={expanded} onToggle={toggle} /> : null}
      <DiffView path={path} oldText={oldText} newText={newText} bodyRef={ref} expanded={expanded} faithful />
    </div>
  );
}

export function FatalDialog({
  host,
  onRestart,
  fatal,
  agentVersion,
  onContinue,
  onNewSession,
  leasedSessionTitle,
  onRetrySession,
  onDismiss,
  onClose,
  onSettings,
}: {
  host?: string;
  onRestart?: () => void;
  fatal: Fatal;
  agentVersion: string | null;
  onContinue: () => void;
  onNewSession: () => void;
  leasedSessionTitle?: string;
  onRetrySession: () => void;
  onDismiss: () => void;
  onClose: () => void;
  onSettings: () => void;
}) {
  if (fatal.kind === "incompatible" || fatal.kind === "noShell") {
    return (
      <Dialog
        title="This keryx is too old for the app"
        icon="alert"
        tone="warn"
        onClose={null}
        footer={
          <>
            {fatal.kind === "incompatible" ? (
              <Button variant="ghost" onClick={onContinue}>
                Continue anyway
              </Button>
            ) : null}
            <Button onClick={host ? onRestart : onSettings}>
              {host ? "Reconnect" : "Choose another keryx…"}
            </Button>
            <Button variant="primary" data-autofocus onClick={onClose}>
              {host ? "Disconnect" : "Close project"}
            </Button>
          </>
        }
      >
        {fatal.kind === "incompatible" ? (
          <p>
            It reports version <strong>{fatal.found}</strong>
            {agentVersion === null ? " (it did not report one)" : ""}; Keryx Desktop needs <strong>{fatal.required}</strong> or newer.
          </p>
        ) : fatal.reason === "no-profile" ? (
          <p>
            This keryx{fatal.found !== "unknown" ? ` (${fatal.found})` : ""} has no shell profile (<code className="mono">keryx acp --profile shell</code>), which
            the desktop app runs on.
          </p>
        ) : (
          <p>
            This keryx ({fatal.found}) has a shell profile, but it closes a session whenever another one opens. The desktop app keeps every
            session alive while you switch between them, so it needs a newer keryx.
          </p>
        )}
        <p className="dialog-sub">
          {host ? `Update Keryx on ${host}, then reconnect to the project.` : <>Update keryx (<code className="mono">npm i -g @mrciphersmith/keryx</code>), or use the bundled keryx in Settings — it always matches this app.</>}
        </p>
      </Dialog>
    );
  }
  return (
    <Dialog
      title="This session is open somewhere else"
      icon="lock"
      tone="warn"
      onClose={onDismiss}
      footer={
        <>
          <Button data-autofocus onClick={onDismiss}>
            Dismiss
          </Button>
          <Button onClick={onNewSession}>
            Start new session
          </Button>
          <Button variant="primary" onClick={onRetrySession}>Try again</Button>
        </>
      }
    >
      <p>
        {leasedSessionTitle ? <strong>{leasedSessionTitle}</strong> : "This session"} is open in another window or Keryx process.
        Switch to the window that holds it to continue. To open it here, wait for its work to finish, close its window or process, and try again.
      </p>
    </Dialog>
  );
}

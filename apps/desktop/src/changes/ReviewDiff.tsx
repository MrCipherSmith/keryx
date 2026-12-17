import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { Button } from "../components/Button";
import { DiffLines, highlightDiffLines } from "../components/diff/DiffLines";
import { languageForPath } from "../components/highlight";
import type { NumberedDiffLine } from "../components/unifiedDiff";
import type { FileDiff } from "../platform/commands";
import { extendSelection } from "../panels/ChangesPanel";
import type { LineComment } from "../session/lineComments";
import type { SideEntry } from "../session/SideQuestionsPanel";
import { buildChangeContext, planAsk, routeAsk } from "./askAboutChange";
import { BlameCell } from "./BlameGutter";
import { buildReviewComment } from "./reviewComments";
import { SplitDiff } from "./SplitDiff";
import type { BaseRef, BlameLine } from "./types";

const LINE_CAP = 3000;

/** What the session offers for asking about a selected change (spec §5.3, §5.4). */
export interface ReviewAsk {
  /** A turn is running and the agent takes side questions: the question goes out as one. Otherwise it starts a new turn. */
  turnRunning: boolean;
  /** A turn is running (whether or not the agent takes side questions). With `turnRunning` false, Ask is then unavailable. */
  busy?: boolean;
  /** Send `_keryx/side_question`; false when it was not accepted. */
  askSide: (text: string) => boolean;
  /** Send a plain prompt (a new turn); false when it was not accepted. */
  sendPrompt: (text: string) => boolean;
  /** The session's Side questions; the answer to an ask is found here by its text. */
  sideEntries: readonly SideEntry[];
}

/** The hunk of `lines` that holds the selected lines, as the text of its diff (header included). */
export function hunkExcerpt(lines: readonly NumberedDiffLine[], side: "new" | "old", start: number, end: number): string {
  const at = lines.findIndex((l) => { const n = side === "new" ? l.newNo : l.oldNo; return n !== undefined && n >= start && n <= end; });
  if (at < 0) return "";
  let head = at;
  while (head > 0 && lines[head]!.kind !== "hunk") head -= 1;
  let tail = at + 1;
  while (tail < lines.length && lines[tail]!.kind !== "hunk") tail += 1;
  return lines.slice(head, tail).map((l) => l.text).join("\n");
}

/** Whether every line of the range is on `side` of `lines`: the selection still means the same lines. */
export function rangeExists(lines: readonly NumberedDiffLine[], r: { start: number; end: number; side: "new" | "old" }): boolean {
  const have = new Set<number>();
  for (const l of lines) {
    const n = r.side === "new" ? l.newNo : l.oldNo;
    if (n !== undefined) have.add(n);
  }
  for (let n = r.start; n <= r.end; n++) if (!have.has(n)) return false;
  return true;
}

/** The text of the range's lines on its side: what a selection (or an asked question) was made over. */
export function rangeText(lines: readonly NumberedDiffLine[], r: { start: number; end: number; side: "new" | "old" }): string {
  const out: string[] = [];
  for (const l of lines) {
    const n = r.side === "new" ? l.newNo : l.oldNo;
    if (n !== undefined && n >= r.start && n <= r.end) out.push(l.text);
  }
  return out.join("\n");
}

const BUSY_NO_SIDE = "The agent is working and does not take side questions. Ask again when it finishes.";

export interface ReviewDiffProps {
  diff: FileDiff;
  /** `numberedDiffLines` of `diff.text`, computed once by the caller (it also counts the hunks). */
  lines: readonly NumberedDiffLine[];
  base: BaseRef | null;
  layout: "unified" | "split";
  wrap: boolean;
  /** The authors column: old-side blame for context and removed lines, new-side blame for added lines. */
  blame: { on: boolean; old: Record<number, BlameLine>; new: Record<number, BlameLine> };
  canComment: boolean;
  /** Add the comment to the next message; false when it could not be added. */
  onComment?: (comment: LineComment) => boolean | Promise<boolean>;
  /** 1-based hunk to bring into view. */
  cursor: number;
  /** Ask about the selected lines. No Ask action when absent. */
  ask?: ReviewAsk;
  /** Pull request number, named in the question's change context for a `pr` base. */
  prNumber?: number;
}

type Side = "new" | "old";
type Selection = ReturnType<typeof extendSelection>;
type AskedState = { path: string; sent: string; question: string; start: number; end: number; side: Side; snap: string };

const numberOf = (l: NumberedDiffLine, side: Side) => (side === "new" ? l.newNo : l.oldNo);

/** The text of the open file's diff in the chosen layout, with line comments, an authors column and the current hunk marked. */
export function ReviewDiff({ diff, lines, base, layout, wrap, blame, canComment, onComment, cursor, ask, prNumber }: ReviewDiffProps) {
  const [shown, setShown] = useState(LINE_CAP);
  const [sel, setSel] = useState<Selection | null>(null);
  /** The typed comment or question; a ref so a keystroke does not re-render the diff (the form shows it). */
  const draft = useRef("");
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  /** The question sent from the open selection, kept (with its file and range) to show its answer under the lines. */
  const [asked, setAsked] = useState<AskedState | null>(null);
  const root = useRef<HTMLDivElement>(null);
  /** The text of the selected lines when they were selected: a re-read keeps the selection only while it is the same. */
  const snap = useRef<string | null>(null);
  const sending = useRef(false);
  const live = useRef(true);
  useEffect(() => { live.current = true; return () => { live.current = false; }; }, []);
  const visible = useMemo(() => lines.slice(0, shown), [lines, shown]);
  const html = useMemo(() => highlightDiffLines(visible, languageForPath(diff.path)), [visible, diff.path]);
  // The diff was re-read under an open selection: it stays while its whole range is still on its side of the new lines
  // and those lines read the same (a typed comment or an answer is not thrown away by a turn ending), and goes when not.
  const linesRef = useRef(lines);
  linesRef.current = lines;
  useEffect(() => {
    setSel((cur) => (cur && rangeExists(lines, cur) && (snap.current === null || rangeText(lines, cur) === snap.current) ? cur : null));
    setAsked((a) => (a && a.path === diff.path && rangeExists(lines, a) && rangeText(lines, a) === a.snap ? a : null));
  }, [lines, diff.path]);
  useEffect(() => { snap.current = sel ? rangeText(linesRef.current, sel) : null; }, [sel]);
  // Another file or another base: the line numbers belong to something else.
  useEffect(() => { setSel(null); setAsked(null); }, [diff.path, base?.fromRev, base?.toRev]);

  // The current hunk is marked and scrolled into view; a hunk beyond the shown lines is not drawn yet.
  useEffect(() => {
    const heads = root.current?.querySelectorAll<HTMLElement>(".changes-line.changes-hunk");
    if (!heads) return;
    heads.forEach((h) => h.removeAttribute("data-current-hunk"));
    const el = heads[cursor - 1];
    if (!el) return;
    el.setAttribute("data-current-hunk", "true");
    if (typeof el.scrollIntoView === "function") el.scrollIntoView({ block: "nearest" });
  }, [cursor, visible, layout, diff.path]);

  const inSel = useCallback((l: NumberedDiffLine) => {
    if (!sel) return false;
    const n = numberOf(l, sel.side);
    return n !== undefined && n >= sel.start && n <= sel.end;
  }, [sel]);
  const formAfter = useMemo(() => {
    let at = -1;
    if (sel) visible.forEach((l, i) => { if (numberOf(l, sel.side) === sel.end) at = i; });
    return at;
  }, [sel, visible]);
  const pick = useCallback((side: Side, line: number, shift: boolean) => {
    setNotice(null);
    setSel((cur) => extendSelection(cur, side, line, shift));
  }, []);
  const authorOf = useCallback((l: NumberedDiffLine): BlameLine | undefined => {
    if (l.kind === "add") return l.newNo === undefined ? undefined : blame.new[l.newNo];
    if (l.kind === "del" || l.kind === "ctx") return l.oldNo === undefined ? undefined : blame.old[l.oldNo];
    return undefined;
  }, [blame.new, blame.old]);
  const renderMeta = useMemo(() => (blame.on ? (_i: number, l: NumberedDiffLine) => <BlameCell line={authorOf(l)} /> : undefined), [blame.on, authorOf]);
  // The form is its own component and holds the typed text, so a keystroke re-renders it and not the rows; this callback
  // depends on the form's inputs, never on the text.
  const renderAfter = useCallback((i: number) => (sel && i === formAfter ? (
    <ReviewCommentForm
      sel={sel} base={base} path={diff.path} prNumber={prNumber} lines={lines} ask={ask} asked={asked} onComment={onComment}
      draft={draft} sending={sending} live={live} setSel={setSel} setAsked={setAsked} setNotice={setNotice}
    />
  ) : null), [sel, formAfter, base, diff.path, prNumber, lines, ask, asked, onComment]);

  if (diff.binary) return <div className="changes-note">Binary file; no diff to show.</div>;
  if (diff.tooLarge) return <div className="changes-note">This diff is too large to show.</div>;
  if (lines.length === 0) return <div className="changes-note">No textual changes.</div>;

  const Diff = layout === "split" ? SplitDiff : DiffLines;

  return (
    <div ref={root} className={`review-lines${wrap ? " is-wrapped" : ""}`}>
      {notice ? <div className={`changes-note${notice.ok ? "" : " changes-error"}`} role={notice.ok ? "status" : "alert"}>{notice.text}</div> : null}
      <Diff
        lines={visible}
        html={html}
        ariaLabel={`Diff of ${diff.path}`}
        isSelected={inSel}
        canPick={canComment && !!onComment}
        onPickLine={pick}
        renderMeta={renderMeta}
        renderAfter={renderAfter}
      />
      {lines.length > shown ? (
        <Button type="button" size="sm" className="changes-more" onClick={() => setShown((n) => n + LINE_CAP)}>
          Show {Math.min(LINE_CAP, lines.length - shown)} more lines
        </Button>
      ) : null}
    </div>
  );
}

type FormProps = {
  sel: NonNullable<Selection>;
  base: BaseRef | null;
  path: string;
  prNumber: number | undefined;
  lines: readonly NumberedDiffLine[];
  ask: ReviewAsk | undefined;
  asked: AskedState | null;
  onComment: ReviewDiffProps["onComment"];
  /** The typed text outlives the form (a new selection moves the form), without re-rendering the diff. */
  draft: MutableRefObject<string>;
  sending: MutableRefObject<boolean>;
  live: MutableRefObject<boolean>;
  setSel: Dispatch<SetStateAction<Selection | null>>;
  setAsked: Dispatch<SetStateAction<AskedState | null>>;
  setNotice: Dispatch<SetStateAction<{ ok: boolean; text: string } | null>>;
};

/** The comment / Ask form under the selected lines. It owns the draft text, so typing re-renders only this form. */
function ReviewCommentForm({ sel, base, path, prNumber, lines, ask, asked, onComment, draft, sending, live, setSel, setAsked, setNotice }: FormProps) {
  const [text, setTextState] = useState(draft.current);
  const setText = (v: string) => { draft.current = v; setTextState(v); };
  // An answer that has not come yet (a comment sent to another window) keeps the form and its text as they are.
  const settle = (result: boolean | Promise<boolean>, done: (ok: boolean) => void) => {
    if (typeof result === "boolean") return done(result);
    sending.current = true;
    const finish = (ok: boolean) => {
      sending.current = false;
      if (live.current) done(ok);
    };
    result.then(finish, () => finish(false));
  };
  const submit = () => {
    if (!text.trim() || !onComment) return;
    if (sending.current) return;
    const added = onComment(buildReviewComment(base, { path, startLine: sel.start, endLine: sel.end, side: sel.side, text: text.trim() }));
    settle(added, (ok) => {
      if (ok) {
        setSel(null);
        setText("");
        setNotice({ ok: true, text: "Comment added to your next message." });
      } else setNotice({ ok: false, text: "The comment could not be added." });
    });
  };
  const question = text.trim();
  const plan = ask && base && question
    ? planAsk({
      question,
      context: buildChangeContext({
        path, startLine: sel.start, endLine: sel.end, side: sel.side,
        base: { kind: base.kind, fromRev: base.fromRev, toRev: base.toRev, ...(prNumber !== undefined ? { prNumber } : {}) },
      }),
      excerpt: hunkExcerpt(lines, sel.side, sel.start, sel.end),
      turnRunning: ask.turnRunning,
    })
    : null;
  const askReason = ask && ask.busy && !ask.turnRunning ? BUSY_NO_SIDE : plan?.kind === "disabled" ? plan.reason : null;
  const submitAsk = () => {
    if (!ask || !plan || plan.kind === "disabled" || (ask.busy && !ask.turnRunning)) return;
    const range = { start: sel.start, end: sel.end, side: sel.side };
    void routeAsk(plan, { sendSideQuestion: ask.askSide, sendPrompt: ask.sendPrompt }).then((ok) => {
      if (!live.current) return;
      if (!ok) return setNotice({ ok: false, text: "The question could not be sent." });
      setText("");
      if (plan.kind === "side") setAsked({ path, sent: plan.text.trim(), question, ...range, snap: rangeText(lines, range) });
      else {
        setSel(null);
        setNotice({ ok: true, text: "Sent as a new turn." });
      }
    });
  };
  // The answer to the question asked from this selection: shown under its lines, with a way to keep it as a comment.
  const shown = asked && asked.path === path && asked.start === sel.start && asked.end === sel.end && asked.side === sel.side ? asked : null;
  const answer = shown ? ask?.sideEntries.filter((e) => e.question.trim() === shown.sent).pop() ?? null : null;
  const answerToComment = () => {
    if (!shown || !answer || answer.status === "pending" || !onComment || sending.current) return;
    const added = onComment(buildReviewComment(base, {
      path, startLine: shown.start, endLine: shown.end, side: shown.side,
      text: `Q: ${shown.question}\nA: ${answer.text}`,
    }));
    settle(added, (ok) => {
      if (ok) {
        setSel(null);
        setText("");
        setAsked(null);
        setNotice({ ok: true, text: "Comment added to your next message." });
      } else setNotice({ ok: false, text: "The comment could not be added." });
    });
  };
  return (
    <form className="changes-comment" onSubmit={(e) => { e.preventDefault(); submit(); }}>
      <label className="changes-comment-label">
        Comment on {sel.side === "old" ? "old " : ""}line{sel.end > sel.start ? `s ${sel.start}-${sel.end}` : ` ${sel.start}`}
        <textarea
          rows={2}
          value={text}
          autoFocus
          placeholder="What should change here?"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); setSel(null); }
            else if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
          }}
        />
      </label>
      {ask && askReason ? <div className="changes-note changes-error" role="note" data-testid="ask-disabled">{askReason}</div> : null}
      <div className="changes-comment-actions">
        <Button type="button" size="sm" onClick={() => setSel(null)}>Cancel</Button>
        {ask ? (
          <Button type="button" size="sm" disabled={!plan || plan.kind === "disabled" || !!(ask.busy && !ask.turnRunning)} onClick={submitAsk}>
            {plan?.kind === "prompt" ? plan.label : ask.turnRunning ? "Ask" : "Ask (new turn)"}
          </Button>
        ) : null}
        <Button type="submit" size="sm" variant="primary" disabled={!text.trim()}>Add comment</Button>
      </div>
      {shown ? (
        <div className="changes-ask-answer" data-testid="ask-answer">
          <strong dir="auto">{shown.question}</strong>
          <div role="status" dir="auto">{!answer || answer.status === "pending" ? "Answering…" : answer.status === "failed" ? `Side failed: ${answer.text}` : answer.text}</div>
          {answer && answer.status === "answered" && onComment ? <Button type="button" size="sm" onClick={answerToComment}>To comment</Button> : null}
        </div>
      ) : null}
    </form>
  );
}

import { Badge, Banner } from "../components/Status";
import { Button } from "../components/Button";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PublicationAnswer, PublicationRequest, PublicationSettings, PublicationState } from "../../../../src/review/desk-publication-types";
import type { DeskRunKey } from "../../../../src/review/desk-run-types";
import { Dialog, Spinner } from "../components/ui";
import { absoluteTime, errMessage } from "../lib/format";
import { invoke, isTauri } from "../platform/backend";
import { openExternal } from "../platform/commands";
import { ReviewReportMarkdown } from "./ReviewReportMarkdown";

export function reviewPublish(cwd: string, target: DeskRunKey, request: PublicationRequest) {
  return invoke<PublicationState>("review_publish", { cwd, target, request });
}

const verdicts: ReadonlyArray<{ value: PublicationSettings["verdict"]; label: string }> = [
  { value: "approve", label: "Approve" },
  { value: "suggestions", label: "Approve with suggestions" },
  { value: "changes", label: "Request changes" },
  { value: "comment", label: "Comment only" },
];

const unsupportedCli = "The selected Keryx CLI does not support review publishing. Update it or select Bundled in Settings → Desktop.";

const findingActions = [
  { id: "uphold", label: "Keep finding" },
  { id: "dismiss", label: "Dismiss finding" },
] as const;

function choicesFor(question: PublicationState["questions"][number]): ReadonlyArray<{ id: PublicationAnswer; label: string }> {
  return question.options?.length ? question.options : findingActions;
}

function Preview({ text, label = "Review comment preview" }: { text: string; label?: string }) {
  return text.trim() ? <ReviewReportMarkdown text={text} label={label} className="review-publish-markdown" /> : <p>No general comment in this draft.</p>;
}

const shortSha = (sha: string) => sha.slice(0, 7);

export function ReviewPublishDialog({ cwd, target, id, desktopRound, command = reviewPublish, onAccessLost, onDecision, onCatchUp, catchUpDisabled = false, onClose }: {
  cwd: string;
  target: DeskRunKey;
  id: string;
  desktopRound?: number | undefined;
  command?: typeof reviewPublish | undefined;
  onAccessLost?: ((message: string) => void) | undefined;
  onDecision?: (() => void) | undefined;
  /**
   * «Catch up round»: a new pass of the same, unpublished round on the current head it is given (flow 566, R1/R3);
   * offered, as the primary action, only while the head has moved.
   */
  onCatchUp?: ((currentHead: string) => void) | undefined;
  /** The catch-up cannot start now, because another action of the same review is in flight. */
  catchUpDisabled?: boolean | undefined;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<PublicationState>();
  const [settings, setSettings] = useState<PublicationSettings>();
  const [pending, setPending] = useState<PublicationRequest["kind"] | null>("preview");
  const [previewStale, setPreviewStale] = useState(false);
  const [questionIndex, setQuestionIndex] = useState(0);
  const [inlineOpen, setInlineOpen] = useState(false);
  const [error, setError] = useState("");
  /** The general comment being edited here, not yet applied; null while the editor is closed. */
  const [editing, setEditing] = useState<string | null>(null);
  const currentSettings = useRef<PublicationSettings>();
  /**
   * The edit this dialog made: undefined until the operator edits or resets here. Until then a request names no edit, so
   * the draft keeps one an agent saved after this dialog opened, and Refresh preview shows it.
   */
  const localEdit = useRef<string | null | undefined>(undefined);
  const requestNumber = useRef(0);
  const activeRequest = useRef<PublicationRequest["kind"] | null>(null);
  const queuedPreview = useRef<Extract<PublicationRequest, { kind: "preview" }>>();
  const decision = useRef(onDecision);
  decision.current = onDecision;
  const verdictName = useId();
  const answerName = useId();
  const headMovedNotice = useId();
  const catchUpReasonId = useId();

  const send = useCallback(async (initialRequest: PublicationRequest) => {
    if (activeRequest.current) {
      if (activeRequest.current === "preview" && initialRequest.kind === "preview") queuedPreview.current = initialRequest;
      return;
    }
    const number = ++requestNumber.current;
    let request: PublicationRequest | undefined = initialRequest;
    try {
      while (request) {
        activeRequest.current = request.kind;
        setPending(request.kind);
        setError("");
        try {
          const result = await command(cwd, target, request);
          if (number !== requestNumber.current) return;
          if (result?.version !== 1) throw new Error(unsupportedCli);
          if (!queuedPreview.current) {
            currentSettings.current = result.settings;
            setDraft(result);
            setSettings(result.settings);
            setPreviewStale(false);
          }
          if (request.kind === "skip" || request.kind === "submit") decision.current?.();
        } catch (cause) {
          if (number !== requestNumber.current) return;
          const reason = errMessage(cause);
          if (/^access:/i.test(reason)) {
            queuedPreview.current = undefined;
            setPreviewStale(true);
            onAccessLost?.(reason);
          }
          if (!queuedPreview.current) {
            setError(/\bunknown review command:\s*desk-publish\b/i.test(reason) ? unsupportedCli : reason);
            if (/^(stale|unavailable):/i.test(reason)) setPreviewStale(true);
          }
        }
        request = queuedPreview.current;
        queuedPreview.current = undefined;
      }
    } finally {
      if (number === requestNumber.current) {
        activeRequest.current = null;
        setPending(null);
      }
    }
  }, [command, cwd, onAccessLost, target]);

  useEffect(() => {
    currentSettings.current = undefined;
    localEdit.current = undefined;
    setEditing(null);
    setDraft(undefined);
    setSettings(undefined);
    setQuestionIndex(0);
    setInlineOpen(false);
    setPreviewStale(true);
    void send({ kind: "preview", id, refresh: true });
    return () => {
      requestNumber.current++;
      activeRequest.current = null;
      queuedPreview.current = undefined;
    };
  }, [send, id]);

  /** Settings for a request: the dialog's own edit when it made one, otherwise none, so the saved draft's edit stands. */
  function outgoing(value: PublicationSettings): PublicationSettings {
    const { bodyOverride: _saved, ...rest } = value;
    return localEdit.current === undefined ? rest : { ...rest, bodyOverride: localEdit.current };
  }

  function applyEdit(text: string | null) {
    const current = currentSettings.current;
    if (!current || (activeRequest.current && activeRequest.current !== "preview")) return;
    localEdit.current = text === null || text.trim() === "" ? null : text;
    setEditing(null);
    setPreviewStale(true);
    void send({ kind: "preview", id, settings: outgoing(current) });
  }

  function update(changes: Partial<PublicationSettings>) {
    const current = currentSettings.current;
    if (!current || (activeRequest.current && activeRequest.current !== "preview")) return;
    const options = { ...current, verdictOverride: current.verdictOverride ?? null, ...changes };
    currentSettings.current = options;
    setSettings(options);
    setPreviewStale(true);
    void send({ kind: "preview", id, settings: outgoing(options) });
  }

  function refreshPreview() {
    const latest = currentSettings.current;
    setPreviewStale(true);
    void send({ kind: "preview", id, refresh: true, ...(latest && { settings: outgoing(latest) }) });
  }

  const busy = pending !== null;
  const writing = pending !== null && pending !== "preview";
  const posted = Boolean(draft?.published || draft?.publishedUrl);
  const questions = draft?.questions ?? [];
  const question = questions[Math.min(questionIndex, questions.length - 1)];
  const unanswered = questions.filter(item => !choicesFor(item).some(choice => choice.id === settings?.answers[item.id])).length;
  // An edit still open in the editor is not what the preview shows, so nothing is saved or sent until it is applied.
  const canUsePreview = !!draft && !!settings && !busy && !previewStale && !posted && editing === null;
  const headMoved = draft?.headMoved;
  // Merged at the reviewed commit: the review is a Comment only, so the verdict is not a choice.
  const merged = !!draft?.merged;
  const verdictFixed = !!headMoved || merged;
  // Catching the round up is the primary action while the preview offers it (R3: an unpublished round whose pull request
  // moved past it, rewritten history included); publishing as is becomes the alternative.
  const catchUpHead = draft?.catchUp?.headSha;
  const catchUpOffered = !!catchUpHead && !!onCatchUp && !posted;
  const laterPass = draft?.laterPass;
  // The current head comes from the latest preview: a preview in flight or out of date may name an intermediate head.
  const catchUpReason = catchUpDisabled ? "Another action of this review is still running. Catch up round is available when it finishes."
    : busy ? "The preview is updating." : previewStale ? "Refresh the preview to catch this round up." : undefined;
  const publishButton = <Button type="button" variant={catchUpOffered ? "default" : "primary"}
    disabled={!canUsePreview || !draft.canSubmit || unanswered > 0}
    onClick={() => { if (canUsePreview && draft.canSubmit && !unanswered) void send({ kind: "submit", id, settings: outgoing(settings), digest: draft.digest }); }}>
    {headMoved ? <>Publish as is for <code>{shortSha(headMoved.reviewedHead)}</code></> : merged ? "Publish comment" : "Submit review"}</Button>;
  const skipButton = !draft?.skipped && <Button type="button" disabled={busy || !draft}
    onClick={() => void send({ kind: "skip", id })}>Skip publication</Button>;
  const saveButton = <Button type="button" disabled={!canUsePreview}
    onClick={() => { if (canUsePreview) void send({ kind: "save", id, settings: outgoing(settings) }); }}>Save locally</Button>;

  return createPortal(<Dialog title="Publish to GitHub" width={780} focusRoot
    onClose={writing ? null : onClose} footer={
      // A moved head lists its choices in the order the operator weighs them (R3): catch the round up, publish as is
      // for the reviewed commit, save locally, skip; Close last. Otherwise the primary action ends the row.
      <div className="review-publish-footer">
        {(headMoved || catchUpOffered) && !posted ? <>
          {catchUpOffered && onCatchUp && catchUpHead && <Button type="button" variant="primary" disabled={!!catchUpReason} title={catchUpReason}
            aria-describedby={catchUpReason && !busy ? catchUpReasonId : undefined}
            onClick={() => { if (!catchUpReason) onCatchUp(catchUpHead); }}>Catch up round to <code>{shortSha(catchUpHead)}</code></Button>}
          {publishButton}
          {saveButton}
          {skipButton}
          <Button type="button" disabled={writing} onClick={onClose}>Close</Button>
        </> : <>
          <Button type="button" disabled={writing} onClick={onClose}>Close</Button>
          {!posted && <>
            {skipButton}
            {saveButton}
            {publishButton}
          </>}
        </>}
      </div>
    }>
    <div className="review-publish" aria-busy={writing}>
      <p className="review-detail-meta">{target.repo} #{target.number} · @{target.viewer}
        {desktopRound !== undefined && ` · Desktop round ${desktopRound}`}</p>
      {draft?.skipped && <p className="review-detail-muted" role="status">Publication skipped. This review is saved locally.</p>}
      {/* The decision stands (a post on GitHub, or a skip saved locally); only the pull request's review.json missed it. */}
      {draft?.reviewStateWarning && <Banner tone="warn" role="status" className="review-publish-state-warning"><span>{draft.reviewStateWarning}</span></Banner>}
      {error && <Banner tone="warn" role="alert">
        <span>{error}</span>
        {!draft && <Button type="button" size="sm" disabled={busy} onClick={refreshPreview}>Refresh preview</Button>}
      </Banner>}
      {settings && draft && !posted && <>
        {headMoved && <Banner id={headMovedNotice} tone="warn" className="review-publish-head-moved" role="status"><span>
          Reviewed commit <code title={headMoved.reviewedHead}>{shortSha(headMoved.reviewedHead)}</code>. The pull request has moved
          to <code title={headMoved.currentHead}>{shortSha(headMoved.currentHead)}</code> since. Publishing as is posts a Comment
          for the reviewed commit only. The verdict is Comment only, and inline comments are off because they cannot be
          placed on an earlier commit.
        </span></Banner>}
        {merged && <Banner id={headMovedNotice} tone="warn" className="review-publish-head-moved" role="status"><span>
          This pull request was merged at the reviewed commit. The review is published as a Comment: Approve and Request
          changes are not available on a merged pull request.
        </span></Banner>}
        {/* While the preview updates, its progress line below already says so. */}
        {catchUpOffered && catchUpReason && !busy && <p id={catchUpReasonId} className="review-detail-muted">{catchUpReason}</p>}
        {laterPass && <Banner tone="warn" role="status"><span>
          Pass {laterPass.pass} of this round {laterPass.status === "running" ? "is still running" : laterPass.status === "ready" ? "has a result" : "has no result"}.
          A round publishes its last pass, so publish from that pass (attempt <code title={laterPass.attemptId}>{laterPass.attemptId.slice(0, 8)}</code>).
        </span></Banner>}
        <div className="review-publish-settings">
          <fieldset disabled={writing} aria-describedby={headMoved ? headMovedNotice : undefined}>
            <legend>Include in the review</legend>
            <label><input type="checkbox" checked={settings.general}
              onChange={e => update({ general: e.currentTarget.checked })} /> General comment</label>
            <label><input type="checkbox" checked={settings.inline} disabled={!!headMoved}
              onChange={e => update({ inline: e.currentTarget.checked })} /> Inline comments</label>
            <small className="review-detail-muted">English · Keryx template{draft.overlayAvailable ? " + project overlay" : ""}</small>
            {draft.overlayRequiresApproval && <small className="review-detail-muted">This project requires confirmation of the finished report.</small>}
            {draft.overlayWarning && <small className="review-detail-muted" role="status">{draft.overlayWarning}</small>}
          </fieldset>
          <fieldset disabled={writing} aria-describedby={verdictFixed ? headMovedNotice : undefined}>
            <legend>Review verdict</legend>
            <label><input type="radio" name={verdictName} value="recommended" checked={settings.verdictOverride == null} disabled={verdictFixed}
              onChange={() => update({ verdictOverride: null })} />
              <span>Use recommendation{settings.verdictOverride == null && <>
                <br /><small>{verdicts.find(option => option.value === settings.verdict)?.label} recommended</small>
              </>}</span>
            </label>
            {verdicts.map(({ value, label }) => <label key={value}>
              <input type="radio" name={verdictName} value={value} checked={settings.verdictOverride === value} disabled={verdictFixed}
                onChange={() => update({ verdict: value, verdictOverride: value })} /> {label}
            </label>)}
          </fieldset>
        </div>
        {question && <section className="review-publish-questions" aria-label="Finding questions">
          <div className="review-detail-meta" aria-live="polite">
            <strong>Question {Math.min(questionIndex + 1, questions.length)} of {questions.length}</strong>
            {!!unanswered && <span>{unanswered} unanswered</span>}
          </div>
          <fieldset disabled={writing}>
            <legend>{question.text}</legend>
            {!question.recommendation && <small className="review-detail-muted">The report has no recommendation.</small>}
            {choicesFor(question).map(choice => <label key={choice.id}>
              <input type="radio" name={answerName} value={choice.id} checked={settings.answers[question.id] === choice.id}
                onChange={() => update({ answers: { ...currentSettings.current?.answers, [question.id]: choice.id } })} />
              <span className="review-publish-choice">{choice.label}
                {choice.id === question.recommendation && <> <Badge>Recommended</Badge></>}
              </span>
            </label>)}
          </fieldset>
          <div className="review-publish-navigation">
            <Button type="button" size="sm" disabled={questionIndex === 0}
              onClick={() => setQuestionIndex(index => index - 1)}>Previous question</Button>
            <Button type="button" size="sm" disabled={questionIndex >= questions.length - 1}
              onClick={() => setQuestionIndex(index => index + 1)}>Next question</Button>
          </div>
        </section>}
      </>}
      {draft && <section className="review-publish-preview" aria-label="Draft preview" aria-busy={pending === "preview"}>
        <div className="review-detail-meta review-publish-preview-header">
          <strong>General comment preview</strong><span>{draft.inlineCount} inline comments</span>
          {draft.edited && <Badge title="The general comment was edited. Reset to generated brings back the text Keryx wrote.">Edited</Badge>}
          {!posted && settings?.general && editing === null && <>
            <Button type="button" size="sm" disabled={busy} onClick={() => setEditing(draft.body)}>Edit</Button>
            {draft.edited && <Button type="button" size="sm" disabled={busy} onClick={() => applyEdit(null)}>Reset to generated</Button>}
          </>}
          {!posted && editing === null && <Button type="button" size="sm" disabled={busy} onClick={refreshPreview}>Refresh preview</Button>}
        </div>
        {editing !== null ? <div className="review-publish-editor">
          <textarea aria-label="Edit the general comment" value={editing} spellCheck
            onChange={event => setEditing(event.currentTarget.value)} />
          <small className="review-detail-muted">Markdown. This text replaces the generated general comment. It is checked again before it is published.</small>
          <div className="review-publish-navigation">
            <Button type="button" size="sm" variant="primary" disabled={busy} onClick={() => applyEdit(editing)}>Apply</Button>
            <Button type="button" size="sm" onClick={() => setEditing(null)}>Cancel</Button>
          </div>
        </div> : <Preview text={draft.body} />}
        {!!draft.inlineComments?.length && <details className="review-publish-inline" open={inlineOpen}
          onToggle={event => setInlineOpen(event.currentTarget.open)}>
          <summary>Preview inline comments</summary>
          {inlineOpen && <ol>{draft.inlineComments.map((comment, index) => {
            const location = `${comment.path}:${comment.line}`;
            return <li key={`${location}:${index}`}>
              <code>{location}</code>
              <Preview text={comment.body} label={`Inline comment at ${location}`} />
            </li>;
          })}</ol>}
        </details>}
      </section>}
      {pending !== null && <p className="review-detail-meta"><Spinner />{
        pending === "preview" ? "Updating preview…" : pending === "save" ? "Saving draft locally…"
          : pending === "skip" ? "Saving your decision…"
          : import.meta.env?.DEV && !isTauri() ? "Confirm publication in the dev server terminal." : "Submitting review…"
      }</p>}
      {!busy && !error && !posted && draft?.blockedReason && <p className="review-detail-muted" role="status">{draft.blockedReason}</p>}
      {!posted && !previewStale && draft?.savedAt && <p className="review-detail-muted" role="status">Last saved locally · {absoluteTime(draft.savedAt)}</p>}
      {posted && <p className="review-detail-meta" role="status">
        Review published on GitHub.
        {!draft?.publishedUrl && " Its address is unknown."}
        {draft?.publishedUrl?.startsWith(`https://github.com/${target.repo}/pull/${target.number}#pullrequestreview-`) &&
          <button type="button" className="link-btn"
            onClick={() => void openExternal(draft.publishedUrl!).catch(cause => setError(errMessage(cause)))}>Open published review</button>}
      </p>}
    </div>
  </Dialog>, document.body);
}

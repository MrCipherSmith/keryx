import { Badge, Banner } from "../components/Status";
import { Button } from "../components/Button";
import { createContext, useEffect, useId, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import type { PublicationAnswer, PublicationRequest, PublicationSettings, PublicationState, PublicationVerdict } from "../../../../src/review/desk-publication-types";
import type { DeskRevision, DeskRun, DeskRunKey } from "../../../../src/review/desk-run-types";
import { Dialog, Spinner } from "../components/ui";
import { absoluteTime, errMessage } from "../lib/format";
import { invoke, isTauri } from "../platform/backend";
import { openExternal } from "../platform/commands";
import { ReviewReportMarkdown } from "./ReviewReportMarkdown";
import { createReviewPublication, useReviewPublication, type ReviewPublication } from "./reviewPublication";

export function reviewPublish(cwd: string, target: DeskRunKey, request: PublicationRequest) {
  return invoke<PublicationState>("review_publish", { cwd, target, request });
}

const verdicts: ReadonlyArray<{ value: PublicationSettings["verdict"]; label: string }> = [
  { value: "approve", label: "Approve" },
  { value: "suggestions", label: "Approve with suggestions" },
  { value: "changes", label: "Request changes" },
  { value: "comment", label: "Comment only" },
];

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

/** Keep the external link on the exact pull request, regardless of repository-name casing. */
function publishedReviewLink(url: string | undefined, target: DeskRunKey): string | undefined {
  if (!url) return;
  const match = /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/pull\/([1-9]\d*)#pullrequestreview-([1-9]\d*)$/.exec(url);
  if (match?.[0] === url && match[1]?.toLowerCase() === target.repo.toLowerCase() && match[2] === String(target.number) &&
      Number.isSafeInteger(Number(match[3]))) return url;
}

export interface ReviewPublishDialogProps {
  cwd: string;
  target: DeskRunKey;
  id: string;
  desktopRound?: number | undefined;
  command?: typeof reviewPublish | undefined;
  publishedVerdict?: PublicationVerdict | undefined;
  publication?: ReviewPublication | undefined;
  onDecision?: (() => void) | undefined;
  onAccessLost?: ((message: string) => void) | undefined;
  /** Starts an update round on the current head it is given; offered only while the head has moved. */
  onUpdateReview?: ((currentHead: string) => void) | undefined;
  /** The update round cannot start now, because another action of the same review is in flight. */
  updateDisabled?: boolean | undefined;
  onClose?: (() => void) | undefined;
  keepReceiptUntilDone?: boolean | undefined;
}

/** Reviews renders the dialog above its replaceable latest attempt and private panel. */
export const ReviewPublicationHost = createContext<((props: ReviewPublishDialogProps & { publication: ReviewPublication }) => void) | null>(null);

/** The hosted receipt outlives a range-keyed workspace; actions never do. */
export interface PublicationWorkspaceActions {
  target: DeskRunKey;
  cwd: string;
  working: boolean;
  loaded: boolean;
  runs: readonly DeskRun[];
  update: (run: DeskRun, revision: DeskRevision) => void;
  refresh: () => void;
}
export const PublicationWorkspaceHost = createContext<((actions: PublicationWorkspaceActions | null) => void) | null>(null);


export function ReviewPublishDialog(props: ReviewPublishDialogProps) {
  const { cwd, target, id, command = reviewPublish, publication } = props;
  const scope = JSON.stringify([cwd, target.repositoryId, target.repo, target.number, target.viewer, id]);
  const owner = useMemo(createReviewPublication, [scope]);
  useEffect(() => {
    if (!publication) owner.open(request => command(cwd, target, request), id);
  }, [publication, owner, command, cwd, target, id]);
  return <PublicationDialog key={scope} {...props} publication={publication ?? owner} />;
}

function PublicationDialog({ cwd, target, id, desktopRound, publishedVerdict, publication, command = reviewPublish,
  onDecision, onAccessLost, onUpdateReview, updateDisabled = false, onClose, keepReceiptUntilDone = false }: ReviewPublishDialogProps & { publication: ReviewPublication }) {
  const { draft, settings, pending, stale: previewStale, questionIndex, inlineOpen, error, editing, accessLost,
    checking, decisions, submittedVerdict } = useReviewPublication(publication);
  useEffect(() => {
    if (accessLost) onAccessLost?.(error);
  }, [accessLost, error, onAccessLost]);
  function close() {
    publication.close();
    onClose?.();
  }
  const lastDecision = useRef(decisions);
  useEffect(() => {
    if (lastDecision.current !== decisions) {
      lastDecision.current = decisions;
      onDecision?.();
    }
  }, [decisions, onDecision]);
  const verdictName = useId();
  const answerName = useId();
  const headMovedNotice = useId();
  const updateReasonId = useId();
  const invokeCommand = (request: PublicationRequest) => command(cwd, target, request);
  const send = (request: PublicationRequest) => publication.send(invokeCommand, request);
  const applyEdit = (text: string | null) => publication.applyEdit(invokeCommand, id, text);
  const update = (changes: Partial<PublicationSettings>) => publication.update(invokeCommand, id, changes);
  const refreshPreview = () => publication.refresh(invokeCommand, id);

  const busy = pending !== null;
  const writing = pending !== null && pending !== "preview";
  const publishedUrl = draft?.publishedUrl;
  const receiptLink = publishedReviewLink(publishedUrl, target);
  const posted = Boolean(publishedUrl);
  const done = posted && keepReceiptUntilDone;
  const actualVerdict = submittedVerdict ?? publishedVerdict;
  const publishedLabel = actualVerdict && verdicts.find(option => option.value === actualVerdict)?.label;
  const questions = draft?.questions ?? [];
  const question = questions[Math.min(questionIndex, questions.length - 1)];
  const unanswered = questions.filter(item => !choicesFor(item).some(choice => choice.id === settings?.answers[item.id])).length;
  // An edit still open in the editor is not what the preview shows, so nothing is saved or sent until it is applied.
  const canUsePreview = !!draft && !!settings && !busy && !previewStale && !checking && !posted && editing === null;
  const headMoved = draft?.headMoved;
  // Merged at the reviewed commit: the review is a Comment only, so the verdict is not a choice.
  const merged = !!draft?.merged;
  const verdictFixed = !!headMoved || merged;
  // The update round is the primary action while it is offered; publishing as is becomes the alternative.
  const updateOffered = !!headMoved && !!onUpdateReview && !posted && !checking;
  // The current head comes from the latest preview: a preview in flight or out of date may name an intermediate head.
  const updateReason = updateDisabled ? "Another action of this review is still running. Update review is available when it finishes."
    : busy ? "The preview is updating." : previewStale ? "Refresh the preview to update this review." : undefined;
  const publishButton = <Button type="button" variant={updateOffered ? "default" : "primary"}
    disabled={!canUsePreview || !draft.canSubmit || unanswered > 0}
    onClick={() => { if (canUsePreview && draft.canSubmit && !unanswered) void send({ kind: "submit", id, settings: publication.outgoing(settings), digest: draft.digest }); }}>
    {headMoved ? <>Publish as is for <code>{shortSha(headMoved.reviewedHead)}</code></> : merged ? "Publish comment" : "Submit review"}</Button>;

  return createPortal(<Dialog title="Publish to GitHub" width={780} focusRoot={!done}
    onClose={writing || done ? null : close} footer={
      <div className="review-publish-footer">
        {/* The two head-moved alternatives stay next to each other, so a wrapping footer keeps them on one row. */}
        {updateOffered && headMoved && onUpdateReview && <>
          <Button type="button" variant="primary" disabled={!!updateReason} title={updateReason}
            aria-describedby={updateReason && !busy ? updateReasonId : undefined}
            onClick={() => { if (!updateReason) onUpdateReview(headMoved.currentHead); }}>Update review to <code>{shortSha(headMoved.currentHead)}</code></Button>
          {publishButton}
        </>}
        <Button type="button" disabled={writing} onClick={close} data-autofocus={done || undefined}>{done ? "Done" : "Close"}</Button>
        {!posted && !accessLost && !checking && <>
          {!draft?.skipped && <Button type="button" disabled={busy || !draft}
            onClick={() => void send({ kind: "skip", id })}>Skip publication</Button>}
          <Button type="button" disabled={!canUsePreview}
            onClick={() => { if (canUsePreview) void send({ kind: "save", id, settings: publication.outgoing(settings) }); }}>Save locally</Button>
          {!updateOffered && publishButton}
        </>}
      </div>
    }>
    <div className="review-publish" aria-busy={writing}>
      {!accessLost && <p className="review-detail-meta">{target.repo} #{target.number} · @{target.viewer}
        {desktopRound !== undefined && ` · Desktop round ${desktopRound}`}</p>}
      {draft?.skipped && <p className="review-detail-muted" role="status">Publication skipped. This review is saved locally.</p>}
      {error && <Banner tone="warn" role="alert">
        <span>{error}</span>
        {accessLost && <span> Sign in or reconnect GitHub in Project Settings, then refresh.</span>}
        {(!draft || checking) && <Button type="button" size="sm" disabled={busy} onClick={refreshPreview}>{checking ? "Check publication status" : "Refresh preview"}</Button>}
      </Banner>}
      {settings && draft && !posted && !checking && <>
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
        {updateOffered && updateReason && !busy && <p id={updateReasonId} className="review-detail-muted">{updateReason}</p>}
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
                onChange={() => update({ answers: { ...publication.getSnapshot().settings?.answers, [question.id]: choice.id } })} />
              <span className="review-publish-choice">{choice.label}
                {choice.id === question.recommendation && <> <Badge>Recommended</Badge></>}
              </span>
            </label>)}
          </fieldset>
          <div className="review-publish-navigation">
            <Button type="button" size="sm" disabled={questionIndex === 0}
              onClick={() => publication.moveQuestion(-1)}>Previous question</Button>
            <Button type="button" size="sm" disabled={questionIndex >= questions.length - 1}
              onClick={() => publication.moveQuestion(1)}>Next question</Button>
          </div>
        </section>}
      </>}
      {draft && !posted && !checking && <section className="review-publish-preview" aria-label="Draft preview" aria-busy={pending === "preview"}>
        <div className="review-detail-meta review-publish-preview-header">
          <strong>General comment preview</strong><span>{draft.inlineCount} inline comments</span>
          {draft.edited && <Badge title="The general comment was edited. Reset to generated brings back the text Keryx wrote.">Edited</Badge>}
          {!posted && settings?.general && editing === null && <>
            <Button type="button" size="sm" disabled={busy} onClick={() => publication.setEditing(draft.body)}>Edit</Button>
            {draft.edited && <Button type="button" size="sm" disabled={busy} onClick={() => applyEdit(null)}>Reset to generated</Button>}
          </>}
          {!posted && editing === null && <Button type="button" size="sm" disabled={busy} onClick={refreshPreview}>Refresh preview</Button>}
        </div>
        {editing !== null ? <div className="review-publish-editor">
          <textarea aria-label="Edit the general comment" value={editing} spellCheck
            onChange={event => publication.setEditing(event.currentTarget.value)} />
          <small className="review-detail-muted">Markdown. This text replaces the generated general comment. It is checked again before it is published.</small>
          <div className="review-publish-navigation">
            <Button type="button" size="sm" variant="primary" disabled={busy} onClick={() => applyEdit(editing)}>Apply</Button>
            <Button type="button" size="sm" onClick={() => publication.setEditing(null)}>Cancel</Button>
          </div>
        </div> : <Preview text={draft.body} />}
        {!!draft.inlineComments?.length && <details className="review-publish-inline" open={inlineOpen}
          onToggle={event => publication.setInlineOpen(event.currentTarget.open)}>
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
      {pending !== null && <p className="review-detail-meta" role="status"><Spinner />{
        pending === "preview" ? checking ? "Checking publication status…" : "Updating preview…" : pending === "save" ? "Saving draft locally…"
          : pending === "skip" ? "Saving your decision…"
          : import.meta.env?.DEV && !isTauri() ? "Confirm publication in the dev server terminal." : "Submitting review…"
      }</p>}
      {!busy && !error && !posted && draft?.blockedReason && <p className="review-detail-muted" role="status">{draft.blockedReason}</p>}
      {!posted && !previewStale && draft?.savedAt && <p className="review-detail-muted" role="status">Last saved locally · {absoluteTime(draft.savedAt)}</p>}
      {publishedUrl && <p className="review-detail-meta" role="status">
        Review published on GitHub.{publishedLabel && <> Verdict: {publishedLabel}.</>}
        {receiptLink &&
          <button type="button" className="link-btn"
            onClick={() => void openExternal(receiptLink).catch(cause => publication.setError(errMessage(cause)))}>Open published review</button>}
      </p>}
    </div>
  </Dialog>, document.body);
}

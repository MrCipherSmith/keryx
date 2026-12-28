import { Button, IconButton } from "../components/Button";
import { memo, useId, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toasts";
import { copyText } from "../lib/format";
import { ReviewLaunchReceipt } from "../review/ReviewTranscript";
import { reviewLaunchReceipt } from "../review/reviewTurn";
import { AttachmentImage } from "./AttachmentImage";
import type { MessageSource } from "./reducer";
import { sourceMark } from "./remoteTurn";
import { parseTelegramOrigin, telegramFileLabel } from "./telegramOrigin";
import { replayHasFlattenedContext, type UserPromptContext } from "./userPrompt";

const NO_IMAGES: readonly string[] = [];
/** The one wording for "this replayed message cannot be resent": the button title is this alone, the note adds the reason. */
const CANNOT_RESEND = "Cannot resend";

export const UserMessage = memo(function UserMessage({ message: text, context, onEdit, editBlocked, failed, unanswered, itemId, source }: {
  message: string;
  failed?: boolean;
  /** Nothing answered it (`unansweredIds`): the row says so and offers to send it again. */
  unanswered?: boolean;
  source?: MessageSource | undefined;
  /** The transcript item this row shows: an edit names it, so only its "not sent" flag clears. */
  itemId?: number;
  context?: UserPromptContext;
  onEdit?: (text: string, context?: UserPromptContext, replaces?: number) => boolean;
  /** Why editing is off right now (a turn is running, the session is not ready): the Edit button's tooltip says it. */
  editBlocked?: string | undefined;
}) {
  const paths = context?.images ?? NO_IMAGES;
  const review = reviewLaunchReceipt(text);
  const origin = parseTelegramOrigin(text);
  const shown = origin?.text ?? text;
  const unavailable = !context && replayHasFlattenedContext(text);
  const hasContext = Boolean(context?.blocks.length);
  const noteId = useId();
  const failedId = `${noteId}-failed`;
  const pickedLabel = context?.pickedCount ? `${context.pickedCount} picked page ${context.pickedCount === 1 ? "element" : "elements"}` : "";
  const row = useRef<HTMLDivElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const [draft, setDraft] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (draft !== null || !returnFocus.current) return;
    returnFocus.current = false;
    (editButton.current?.disabled === false ? editButton.current : row.current)?.focus();
  }, [draft]);
  const cancel = () => { returnFocus.current = true; setDraft(null); };
  const toast = useToast();
  const copy = async () => {
    const ok = await copyText(shown ||[...paths, ...(context?.local.map((item) => item.path) ?? []), ...(origin?.files?.map((file) => file.path) ?? [])].join("\n") || pickedLabel);
    toast({ level: ok ? "ok" : "error", title: ok ? "Message copied" : "Could not copy message" });
  };
  return (
    <div ref={row} tabIndex={-1} className="turn-user with-actions">
      <div className={`user-msg${draft === null ? "" : " is-editing"}`}>
        {sourceMark(source) && <div className="sent-image-label">{sourceMark(source)}</div>}
        {paths.length ? <div className="sent-images">{paths.map((path, i) => <AttachmentImage key={`${i}:${path}`} path={path} alt="Attached image" />)}</div> : null}
        {context?.local.map((item) => <div className="sent-image-label" key={item.path} title={item.path}>{item.kind === "folder" ? "Folder" : "File"}: {item.label}</div>)}
        {draft === null ? origin?.files?.map((file) => <div className="sent-image-label" key={file.path} title={file.path}>{telegramFileLabel(file)}</div>) : null}
        {pickedLabel ? <div className="sent-image-label">{pickedLabel}</div> : null}
        {draft === null ? review ? <ReviewLaunchReceipt receipt={review} text={text} /> : origin ? (
          <>
            <span className="tg-origin">
              <Icon name="telegram" size={12} label="From Telegram" />
              {origin.topic ? <span className="tg-origin-topic">{origin.topic}</span> : null}
              {origin.voice ? <Icon name="mic" size={12} label="Voice note" /> : null}
              {origin.forwarded ? <span className="tg-origin-topic">Forwarded</span> : null}
            </span>{" "}
            {origin.text}
          </>
        ) : text : (
          <form className="user-msg-edit" onSubmit={(e) => {
            e.preventDefault();
            if ((draft.trim() || hasContext) && onEdit?.(draft, context, itemId)) { returnFocus.current = true; setDraft(null); }
          }}>
            <textarea aria-label="Edit sent message" autoFocus rows={3} value={draft} onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape" && !e.nativeEvent.isComposing) { e.stopPropagation(); cancel(); } }} />
            <div className="user-msg-actions">
              <Button type="button" size="sm" aria-label="Cancel editing" onClick={cancel}>Cancel</Button>
              <Button type="submit" size="sm" variant="primary" disabled={!onEdit || (!draft.trim() && !hasContext)}>Send as new message</Button>
            </div>
          </form>
        )}
      </div>
      {draft === null ? (
        <div className="user-msg-actions" role="group" aria-label="Message actions">
          {/* A project session's reply is not the owner's text: it is not theirs to edit or resend. */}
          {source === "project" ? null : <IconButton ref={editButton} type="button" size="sm" label="Edit message" aria-describedby={unavailable ? noteId : failed ? failedId : undefined} title={unavailable ? CANNOT_RESEND : !onEdit && editBlocked ? editBlocked : "Edit and resend"}
            disabled={!onEdit || unavailable} onClick={() => setDraft(text)}><Icon name="pencil" size={14} /></IconButton>}
          <IconButton type="button" size="sm" label="Copy message" title="Copy message"
            onClick={() => void copy()}><Icon name="copy" size={14} /></IconButton>
        </div>
      ) : null}
      {unavailable ? <div id={noteId} className="user-msg-note" role="note">{CANNOT_RESEND}: the saved history does not keep the original attachments. Send a new message with fresh attachments.</div> : null}
      {failed && draft === null ? <div id={failedId} className="user-msg-note is-failed" role="alert">{onEdit && !unavailable ? "Not sent — edit to retry" : "Not sent"}</div> : null}
      {unanswered && !failed && draft === null ? (
        <div className="user-msg-note is-unanswered">
          <span>No reply</span>
          {/* A review request is bound to the round it started: it is started again from the review, not resent. */}
          {/* Nor is a message that came from Telegram, Team Hub or the assistant: sent from here it would count as typed here. */}
          {onEdit && !unavailable && !review && !source && !origin && (text.trim() || hasContext)
            ? <Button type="button" size="sm" onClick={() => onEdit(text, context, itemId)}>Retry</Button> : null}
        </div>
      ) : null}
    </div>
  );
});

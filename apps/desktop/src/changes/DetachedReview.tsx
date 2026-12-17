// The detached review window (keryx-desktop-change-review R9, AC17): the review view alone in a window of its own,
// opened at the place the project window handed over (src-tauri/src/review_window.rs). "Reattach" reopens it in the
// project window at the same place and closes this window; closing the project closes this window too. While detached
// it stays linked to that project view: a line comment made here goes to the view's composer (while its session can take
// one), and a turn that ends there re-reads this view, as it does the view in the project window. Esc does not close
// this window, and Ask is not offered here.

import { useEffect, useRef, useState } from "react";
import { errMessage } from "../lib/format";
import { watchAppearance } from "../lib/prefs";
import { notifyWorktreeChanged } from "../panels/useWorktreeRefresh";
import type { Unlisten } from "../platform/backend";
import { onReviewCommentResult, onReviewOwnerState, onReviewTurnEnded, reviewCanComment, reviewClose, reviewComment, reviewReattach } from "../platform/commands";
import type { LineComment } from "../session/lineComments";
import { decodeCommentResult, readDetachedPlace, type CommentResult, type ReviewComment, type ReviewPlace } from "./reviewDetach";
import { ReviewMode, type ReviewApi } from "./ReviewMode";

/** The detached window's link to the project view that owns it. */
export interface OwnerLink {
  /** Whether the owner's session takes line comments now; rejects when the owner is gone. */
  canComment: () => Promise<boolean>;
  /** Add a line comment to the owner's composer; rejects when it could not be sent. */
  comment: (comment: ReviewComment) => Promise<void>;
  /** The owner's answer to the comment forwarded last (added, or refused with a reason). Without it the host's delivery is the answer. */
  onCommentResult?: (handler: (payload: unknown) => void) => Promise<Unlisten>;
  /** The owner's session starts or stops taking line comments. */
  onState: (handler: (canComment: boolean) => void) => Promise<Unlisten>;
  /** A turn ended in the owner. */
  onTurnEnded: (handler: () => void) => Promise<Unlisten>;
}

const HOST_LINK: OwnerLink = { canComment: reviewCanComment, comment: reviewComment, onCommentResult: onReviewCommentResult, onState: onReviewOwnerState, onTurnEnded: onReviewTurnEnded };

export interface DetachedReviewProps {
  /** The place the host handed this window; read from the window's arguments when absent (tests pass it). */
  place?: ReviewPlace | null;
  /** Send the view back to its project window. The host's command when absent. */
  reattach?: (place: ReviewPlace) => Promise<void>;
  /** Close this window. The host's command when absent. */
  close?: () => Promise<void>;
  /** Follow the app's appearance (theme). The project views' shared preference when absent. */
  watchTheme?: () => () => void;
  /** The link to the owning project view. The host's commands and events when absent. */
  link?: OwnerLink;
  api?: ReviewApi;
}

/** How long the owner has to answer a forwarded comment. */
const ANSWER_MS = 10_000;
const FULL_WINDOW = { height: "100vh", display: "flex", flexDirection: "column" } as const;

export function DetachedReview({ place, reattach = reviewReattach, close = reviewClose, watchTheme = watchAppearance, link = HOST_LINK, api }: DetachedReviewProps) {
  const [initial] = useState(() => (place === undefined ? readDetachedPlace() : place));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [canComment, setCanComment] = useState(false);
  const [ownerGone, setOwnerGone] = useState(false);
  // The comment waiting for the owner's answer: its text stays in the form until that answer says it was added.
  // Each forwarded comment has a request id, and only the owner's answer with that id counts. A comment the window gave
  // up on keeps its id here: sending the same comment again reuses it, so the owner adds it once even if the first send
  // lands late, and an answer for an older id never settles a newer request.
  const pending = useRef<{ id: string; resolve: (r: CommentResult) => void; timer: ReturnType<typeof setTimeout> } | null>(null);
  const givenUp = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => watchTheme(), [watchTheme]);

  // The owner's comment state and its turn ends. Listening comes first, then the question: a change between is not lost.
  const cwd = initial?.cwd ?? null;
  useEffect(() => {
    if (cwd === null) return;
    let live = true;
    const offs = [
      link.onState((can) => {
        if (live) setCanComment(can);
      }),
      // The same path a turn that ends in the project window takes (useWorktreeRefresh, then the reducer's "turnEnded").
      link.onTurnEnded(() => {
        if (live) notifyWorktreeChanged(cwd);
      }),
      ...(link.onCommentResult
        ? [
            link.onCommentResult((payload) => {
              const waiting = pending.current;
              if (!live || !waiting) return;
              const result = decodeCommentResult(payload);
              if (result.id !== waiting.id) return;
              pending.current = null;
              clearTimeout(waiting.timer);
              waiting.resolve(result);
            }),
          ]
        : []),
    ];
    Promise.all(offs)
      .catch(() => undefined)
      .then(() => link.canComment())
      .then(
        (can) => {
          if (live) setCanComment(can);
        },
        () => {
          if (!live) return;
          setCanComment(false);
          setOwnerGone(true);
        },
      );
    return () => {
      live = false;
      for (const off of offs) void off.then((unlisten) => unlisten()).catch(() => {});
    };
  }, [cwd, link]);

  if (!initial) {
    return (
      <div className="changes-note changes-error" role="alert">
        This window has no review to show. Close it and detach the review again from the project window.
      </div>
    );
  }
  const fail = (e: unknown) => {
    setBusy(false);
    setError(errMessage(e));
  };
  const back = (at: ReviewPlace) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    // On success the host closes this window, so the answer may never arrive.
    reattach(at).then(() => setBusy(false), fail);
  };
  // A comment goes to the owner's composer. It counts as added only when the owner says so: until then the form keeps
  // its text, and a refusal (or no answer) is shown here and ends with the owner's state asked again.
  const comment = (c: LineComment): boolean | Promise<boolean> => {
    if (!canComment || pending.current) return false;
    const key = JSON.stringify(c);
    const id = givenUp.current?.key === key ? givenUp.current.id : crypto.randomUUID();
    const answered = link.onCommentResult
      ? new Promise<CommentResult>((resolve) => {
          const timer = setTimeout(() => {
            pending.current = null;
            givenUp.current = { key, id };
            resolve({ accepted: false, reason: "The project window did not answer.", id });
          }, ANSWER_MS);
          pending.current = { id, resolve, timer };
        })
      : null;
    const drop = () => {
      if (pending.current) clearTimeout(pending.current.timer);
      pending.current = null;
    };
    return link.comment({ cwd: initial.cwd, comment: c, id }).then(
      (): CommentResult | Promise<CommentResult> => answered ?? { accepted: true, reason: null, id },
      (e): CommentResult => {
        drop();
        return { accepted: false, reason: errMessage(e), id };
      },
    ).then((r) => {
      if (r.accepted) {
        if (givenUp.current?.id === id) givenUp.current = null;
        setError(null);
        return true;
      }
      setError(`The comment was not added to the project window's message${r.reason ? `: ${r.reason}` : "."}`);
      link.canComment().then(setCanComment, () => {
        setCanComment(false);
        setOwnerGone(true);
      });
      return false;
    });
  };
  const hint = canComment
    ? null
    : ownerGone
      ? "The project window of this review is closed: line comments cannot be added here."
      : "Line comments go to the project window's session, which cannot take one now.";
  return (
    <div className="detached-review" style={FULL_WINDOW}>
      {error !== null ? <div className="changes-note changes-error" role="alert">{error}</div> : null}
      {hint !== null ? <div className="changes-note detached-review-hint" role="status">{hint}</div> : null}
      <ReviewMode
        cwd={initial.cwd}
        initialPath={initial.path}
        initialBase={initial.baseKind}
        initialCursor={initial.hunkPosition}
        detached
        onDetach={back}
        onClose={() => void close().catch(fail)}
        canComment={canComment}
        onComment={comment}
        api={api}
      />
    </div>
  );
}

import { Badge } from "../components/Status";
import { Button } from "../components/Button";
import { memo, useMemo, useState } from "react";
import { openPullRequest } from "../platform/commands";
import { useToast } from "../components/Toasts";
import { errMessage } from "../lib/format";
import { reviewUrl } from "./ReviewBrowserLink";
import { Icon } from "../components/Icon";
import { absoluteTime, relativeTime } from "../lib/format";
import { CI_LABEL, DECISION_LABEL, LANES, STATE_LABEL, drawnLanes, laneReason, newestFirst, prState, reviewLane, type Filters, type Grouping, type Lane } from "./model";
import { PrWorkRow, type PrWork } from "./PrWorkRow";
import { SavedReviewOrigin, savedOutcomeText } from "./ReviewOutcome";
import { sameRange } from "../../../../src/review/board-badges";
import type { ReviewCard } from "./types";

interface ReviewActions {
  onOpen: (number: number) => void;
  selectedNumber?: number | undefined;
  onReview: (card: ReviewCard, trigger: HTMLButtonElement) => void;
  onSubscribe?: (card: ReviewCard) => void;
  subscriptions?: ReadonlySet<number>;
  /** Follow mode: the watcher keeps the viewer's Keryx review current with every new commit. */
  onFollow?: (card: ReviewCard, follow: boolean) => void;
  followed?: ReadonlySet<number>;
  followPending?: ReadonlySet<number>;
  work: PrWork;
}

type CardActions = Pick<ReviewActions, "onSubscribe" | "subscriptions" | "onFollow" | "followed" | "followPending">;

function ReviewTags({ card, viewer }: { card: ReviewCard; viewer: string }) {
  return <span className="review-tags">
    <Badge className={`pr-${card.state}`}>{STATE_LABEL[card.state]}</Badge>
    {prState(card) === "draft" && <Badge>Draft</Badge>}
    {card.decision && <Badge className={`pr-${card.decision.toLowerCase()}`}>{DECISION_LABEL[card.decision]}</Badge>}
    {card.reviewers.length > 0 && <Badge className="pr-review_requested" title={card.reviewers.join(", ")}>{viewer && card.reviewers.some(r => r.toLowerCase() === viewer.toLowerCase()) ? "Requested from you" : "Review requested"}</Badge>}
    {!!viewer && card.author.toLowerCase() === viewer.toLowerCase() && card.decision === "CHANGES_REQUESTED" && <Badge>Changes requested on your PR</Badge>}
    {!!card.addressedReplyIds?.length && <Badge>{card.addressedReplyIds.length} unread replies</Badge>}
    <KeryxReviewTag card={card} />
  </span>;
}

const PUBLISHED_TAG = {
  approve: { icon: "check", tone: "pr-approved", label: "Approved" },
  suggestions: { icon: "check", tone: "pr-approved", label: "Approved with suggestions" },
  changes: { icon: "x", tone: "pr-changes_requested", label: "Changes requested" },
  comment: { icon: "chat", tone: "", label: "Commented" },
} as const;

/** The current range's Keryx review is published and nothing newer runs: the PR needs no new round. */
function KeryxReviewTag({ card }: { card: ReviewCard }) {
  const published = card.localReview?.published;
  if (!published) return null;
  const tag = published.verdict ? PUBLISHED_TAG[published.verdict] : undefined;
  const text = `Reviewed${tag ? ` · ${tag.label}` : ""}`;
  return <Badge className={`keryx-reviewed ${tag?.tone ?? ""}`} title={`Keryx review published on GitHub${tag ? `: ${tag.label}` : ""}`}>
    <Icon name={tag?.icon ?? "check"} size={11} />{text}</Badge>;
}

/** The card's own actions, each with visible text; the Keryx work (review, Flow, session) is the work row. */
function ReviewAction({ card, viewer, onSubscribe, subscriptions, onFollow, followed, followPending }: CardActions & { card: ReviewCard; viewer: string }) {
  const toast = useToast();
  const href = reviewUrl(card.url);
  const following = subscriptions?.has(card.number) ?? false;
  const watchText = following ? "Following" : "Subscribe";
  const watchTitle = `${following ? "Edit subscription for" : "Subscribe to"} PR #${card.number}`;
  // Only PRs the viewer reviews: their own PRs have automatic repairs in the subscription instead.
  const canFollow = !!onFollow && card.state === "open" && card.author.toLowerCase() !== viewer.toLowerCase();
  const followOn = followed?.has(card.number) ?? false;
  return <div className="card-actions">
    {href && <a className="btn btn-sm" href={href} rel="noreferrer" title={`Open PR #${card.number} on GitHub`}
      aria-label={`Open on GitHub: PR #${card.number}`}
      onClick={event => {
        event.preventDefault();
        void openPullRequest(href).catch(error => toast({ level: "error", title: "Could not open pull request", body: errMessage(error) }));
      }}><Icon name="external" size={13} />Open on GitHub</a>}
    {onSubscribe && <Button type="button" size="sm" className={following ? "is-following" : undefined} aria-haspopup="dialog"
      aria-label={`${watchText}: PR #${card.number}`} title={watchTitle} onClick={() => onSubscribe(card)}>
      <Icon name="bell" size={13} />{watchText}</Button>}
    {canFollow && <Button type="button" size="sm" className={followOn ? "is-following" : undefined} aria-pressed={followOn}
      disabled={followPending?.has(card.number) ?? false} aria-label={`Follow review: PR #${card.number}`}
      title={followOn ? `Stop updating your review of PR #${card.number} on new commits`
        : `Update your Keryx review of PR #${card.number} on every new commit. Publishing stays manual.`}
      onClick={() => onFollow!(card, !followOn)}>
      <Icon name="refresh" size={13} />{followOn ? "Following review" : "Follow review"}</Button>}
  </div>;
}

function PrSavedOutcome({ card, work }: { card: ReviewCard; work: PrWork }) {
  const attempt = work.savedForCard?.(card);
  if (!attempt?.reviewed) return null;
  const revision = sameRange(card, attempt.reviewed) ? "Local review" : "Earlier local review";
  return <div className="review-reason" role="group" aria-label={`${revision} for #${card.number}`}>
    <div>{revision} · {savedOutcomeText(attempt)}</div>
    <SavedReviewOrigin key={attempt.id} sessionId={attempt.sessionId} onOpen={work.onOpenReviewSession} label="Open originating session" />
  </div>;
}

function ReviewTile({ card, viewer, onOpen, onReview, work, selectedNumber, ...actions }: ReviewActions & { card: ReviewCard; viewer: string }) {
  return <article className="flow-card">
    <button className="review-card" data-pr-number={card.number} aria-current={selectedNumber === card.number ? "true" : undefined} onClick={event => { event.currentTarget.focus(); onOpen(card.number); }}>
      <span className="flow-card-top">
        <span className="flow-id">#{card.number}</span>
        <span className="grow" />
        <time className="flow-time" dateTime={card.updatedAt} title={absoluteTime(card.updatedAt)}>{relativeTime(card.updatedAt)}</time>
      </span>
      <span className="flow-title">{card.title}</span>
      <ReviewTags card={card} viewer={viewer} />
      <span className="flow-meta"><span className="meta-item"><Icon name="user" size={12} />{card.author || "Unknown author"}</span>
        <span className={'review-ci ci-' + card.ci}>{CI_LABEL[card.ci]}</span>
      </span>
      <span className="review-reason">{laneReason(card)}</span>
      {card.assignees.length > 0 && <span className="review-request">Assigned to {card.assignees.join(", ")}</span>}
      {card.reviewers.length > 0 && <span className="review-request">Requested from {card.reviewers.join(", ")}</span>}
    </button>
    <PrWorkRow card={card} work={work} onReview={onReview} />
    <PrSavedOutcome card={card} work={work} />
    <ReviewAction card={card} viewer={viewer} {...actions} />
  </article>;
}

function ReviewLane({ lane, cards, viewer, anchorNumber, ...actions }: ReviewActions & { lane: Lane; cards: ReviewCard[]; viewer: string; anchorNumber?: number | undefined }) {
  const [pageLimit, setLimit] = useState(30);
  const limit = Math.max(pageLimit, cards.findIndex(card => card.number === anchorNumber) + 1);
  return <section className="lane" aria-label={LANES[lane]}>
    <header className="lane-head"><span className={'lane-dot review-lane-' + lane} /><h2>{LANES[lane]}</h2><span className="lane-count">{cards.length}</span></header>
    <div className="lane-body">
      {!cards.length && <div className="lane-empty">No pull requests</div>}
      {cards.slice(0, limit).map((card) => <ReviewTile key={card.number} card={card} viewer={viewer} {...actions} />)}
      {cards.length > limit && <button className="lane-more" onClick={() => setLimit(limit + 30)}>Show more ({cards.length - limit})</button>}
    </div>
  </section>;
}

interface ResultsProps extends ReviewActions {
  anchorNumber?: number | undefined;
  cards: ReviewCard[];
  view: "board" | "list";
  grouping: Grouping;
  filters: Filters;
  viewer: string;
}

export const ReviewResults = memo(function ReviewResults({ cards, view, grouping, filters, viewer, onOpen, onReview, work, selectedNumber, anchorNumber, ...actions }: ResultsProps) {
  const [pageLimit, setLimit] = useState(150);
  const ordered = useMemo(() => newestFirst(cards), [cards]);
  const limit = Math.max(pageLimit, ordered.findIndex(card => card.number === anchorNumber) + 1);
  if (view === "board") {
    const lanes = new Map<Lane, ReviewCard[]>();
    for (const card of ordered) {
      const lane = reviewLane(card, grouping, viewer);
      const bucket = lanes.get(lane);
      if (bucket) bucket.push(card);
      else lanes.set(lane, [card]);
    }
    // A lane the filters rule out is not drawn, unless a card is in it anyway: no shown card may vanish.
    const possible = new Set(drawnLanes(grouping, filters, viewer));
    const drawn = (Object.keys(LANES) as Lane[]).filter((lane) => possible.has(lane) || lanes.has(lane));
    return <div className="board review-lanes">{drawn.map((lane) =>
      <ReviewLane key={lane} lane={lane} anchorNumber={anchorNumber} cards={lanes.get(lane) ?? []} viewer={viewer} onOpen={onOpen} onReview={onReview} work={work} selectedNumber={selectedNumber} {...actions} />)}</div>;
  }
  return <div className="flow-list-wrap">
    <table className="flow-list review-table"><thead><tr>
      <th>Pull request</th><th>Author</th><th>State</th><th>Reason</th><th>Checks</th><th>Keryx work</th><th>Actions</th>
    </tr></thead><tbody>{ordered.slice(0, limit).map((c) => {
      const reason = laneReason(c);
      return <tr key={c.number} aria-current={selectedNumber === c.number ? "true" : undefined}>
        <td><button className="review-list-link" data-pr-number={c.number} aria-current={selectedNumber === c.number ? "true" : undefined} onClick={event => { event.currentTarget.focus(); onOpen(c.number); }}><span className="flow-id">#{c.number}</span> {c.title}</button><time className="flow-time" dateTime={c.updatedAt} title={absoluteTime(c.updatedAt)}>{relativeTime(c.updatedAt)}</time></td>
        <td>{c.author || "Unknown author"}</td><td><ReviewTags card={c} viewer={viewer} /></td><td title={reason}><span>{reason}</span></td>
        <td><span className={'review-ci ci-' + c.ci}>{CI_LABEL[c.ci]}</span></td>
        <td><PrWorkRow card={c} work={work} onReview={onReview} /><PrSavedOutcome card={c} work={work} /></td>
        <td><ReviewAction card={c} viewer={viewer} {...actions} /></td>
      </tr>;
    })}</tbody></table>
    {ordered.length > limit && <button className="lane-more" onClick={() => setLimit(limit + 150)}>Show more ({ordered.length - limit})</button>}
  </div>;
});

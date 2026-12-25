// Desktop wire contract for the draft a user can explicitly publish from Review.
export type PublicationOptionId = `option:${string}`;
export type PublicationAnswer = "uphold" | "dismiss" | PublicationOptionId;
export type PublicationVerdict = "approve" | "suggestions" | "changes" | "comment";
export const PUBLICATION_REQUEST_LIMIT = 1024 * 1024;

export interface PublicationSettings {
  inline: boolean;
  general: boolean;
  keryxTemplate: boolean;
  overlay: boolean;
  verdict: PublicationVerdict;
  verdictOverride?: PublicationVerdict | null;
  answers: Record<string, PublicationAnswer>;
  /**
   * The general comment as the operator or an agent edited it, published in place of the generated text. `null` drops
   * a saved edit. Absent from a request: the saved draft's edit applies, so an agent's edit is not lost to a dialog that
   * opened before it.
   */
  bodyOverride?: string | null;
}

export type PublicationRequest =
  | { kind: "skip"; id: string; settings?: never }
  | { kind: "preview"; id: string; settings?: PublicationSettings; refresh?: boolean }
  | { kind: "save"; id: string; settings: PublicationSettings }
  | { kind: "submit"; id: string; settings: PublicationSettings; digest: string }
  /** Saves an edited general comment in the draft (`null`: back to the generated text). Publishes nothing. */
  | { kind: "edit"; id: string; body: string | null; settings?: never };

export interface PublicationState {
  version: 1;
  settings: PublicationSettings;
  body: string;
  /** Present when `body` is an edited general comment: the text Keryx generated for the same settings. */
  generatedBody?: string;
  edited?: true;
  inlineCount: number;
  inlineComments?: { path: string; line: number; body: string }[];
  questions: {
    id: string;
    text: string;
    recommendation?: PublicationAnswer;
    options?: { id: PublicationOptionId; label: string }[];
  }[];
  overlayAvailable: boolean;
  overlayRequiresApproval?: true;
  overlayWarning?: string;
  canSubmit: boolean;
  blockedReason?: string;
  digest: string;
  savedAt?: string;
  /** Present once GitHub accepted the review. Without {@link publishedUrl} GitHub named no address for it. */
  published?: true;
  publishedUrl?: string;
  /** Present when the review was published but the pull request's review.json could not record it. The post stands. */
  reviewStateWarning?: string;
  skipped?: true;
  /** Present when the pull request moved past the reviewed commit, whatever its base did (flow 566, R3): this draft is
   * the as-is variant, a Comment for the reviewed commit only. The dialog's second choice, after {@link catchUp}. */
  headMoved?: { reviewedHead: string; currentHead: string };
  /**
   * Present when the pull request's head is not the reviewed one and this attempt's round is unpublished, so the round
   * can be caught up to `headSha` with a new pass of the same round (flow 566, R1/R3; `keryx review catch-up`). It is
   * the dialog's primary action, offered before {@link headMoved}'s as-is Comment, and replaces "update review / new
   * round". Absent for a base-only move (R2: the review stays current), on a closed pull request, when a later pass or
   * round already exists, and once the round is published or skipped.
   */
  catchUp?: { headSha: string };
  /**
   * Present when a later pass of this attempt's round exists: the round publishes its last pass, so this draft is not
   * published and the dialog offers that pass (`attemptId`) instead. `status` as for a newer round: `ready` (it has a
   * result), `running`, or `no-result`.
   */
  laterPass?: { pass: number; status: "ready" | "running" | "no-result"; attemptId: string };
  /** Present when the pull request was merged at the reviewed commit: this draft is a Comment only,
   * since Approve and Request changes decide nothing on merged code. */
  merged?: true;
}

export type PublicationOutcome = "pending" | "published" | "skipped";
export const PUBLICATION_RECEIPT = "publication-receipt.json";
/** Desktop's saved publication settings for one attempt (written by desk-publication). */
export const PUBLICATION_DRAFT = "publication-draft.json";

/** The GitHub review event a publication posted; the receipt keeps it so the board can show the verdict. */
export type PublishedEvent = "COMMENT" | "REQUEST_CHANGES" | "APPROVE";
export const isPublicationVerdict = (value: unknown): value is PublicationVerdict =>
  value === "approve" || value === "suggestions" || value === "changes" || value === "comment";
const EVENT_VERDICT: Readonly<Record<PublishedEvent, PublicationVerdict>> = { APPROVE: "approve", REQUEST_CHANGES: "changes", COMMENT: "comment" };

/**
 * The verdict a confirmed receipt records: Desktop's own verdict when it posted, else the GitHub event any publisher
 * posted (`keryx review publish` included). Undefined for a receipt written before the event was kept.
 */
export function receiptVerdict(receipt: unknown): PublicationVerdict | undefined {
  if (!receipt || typeof receipt !== "object" || Array.isArray(receipt)) return undefined;
  const record = receipt as Record<string, unknown>;
  if (isPublicationVerdict(record.verdict)) return record.verdict;
  return typeof record.event === "string" && Object.hasOwn(EVENT_VERDICT, record.event)
    ? EVENT_VERDICT[record.event as PublishedEvent] : undefined;
}
export const PUBLICATION_SKIPPED = "publication-skipped.json";

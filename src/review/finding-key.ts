// One rule for the id a reviewer's raw finding gets, and one for how a verifier or premise claim names a finding.
//
// A raw finding's id is `<raw stem>:<reviewer id>`. Reviewers often write their ids already prefixed with their own
// stem (`review-logic-w1:F-001`); prefixing again produced `review-logic-w1:review-logic-w1:F-001`, and every claim a
// verifier made with the id it was shown then missed (2026-12-22: 5 of 5 verifier claims rejected "unknown-finding").

/** The canonical raw-finding key: the stem is added once, never to an id that already carries it. */
export function rawFindingKey(stem: string, reviewerId: string): string {
  return reviewerId === stem || reviewerId.startsWith(`${stem}:`) ? reviewerId : `${stem}:${reviewerId}`;
}

type Keyed = { id?: string | undefined; global_id?: string | undefined };

/**
 * The findings a claim's id names: the exact `global_id` or `id`, else the finding whose id ends with the claim's
 * wave-qualified id (`review-logic-w1:F-001` names `review-logic-w1:review-logic-w1:F-001`, a key older rounds hold).
 *
 * A bare reviewer id (`F-001`) never resolves by its ending, even when one finding carries it: reviewers restart their
 * ids in every wave, so the one left in the round may be another wave's, and a verdict would land on the wrong finding.
 * {@link claimHint} names the candidates instead. An id with `#` is a global id and matches exactly or not at all.
 */
export function claimTargetsById<T extends Keyed>(findings: readonly T[], claimId: unknown): T[] {
  if (typeof claimId !== "string" || claimId === "") return [];
  const exact = findings.filter((finding) => finding.global_id === claimId || finding.id === claimId);
  if (exact.length > 0 || claimId.includes("#") || !claimId.includes(":")) return exact;
  return findings.filter((finding) => finding.id?.endsWith(`:${claimId}`) === true);
}

/** For a refused bare id: the full ids of the findings that end with it, or "" when there are none. */
export function claimHint(findings: readonly Keyed[], claimId: unknown): string {
  if (typeof claimId !== "string" || claimId === "" || claimId.includes("#")) return "";
  const candidates = findings.filter((finding) => finding.id?.endsWith(`:${claimId}`) === true).slice(0, 5);
  return candidates.length === 0 ? "" : ` An id must name its wave; findings ending in it: ${candidates.map((finding) => finding.global_id ?? finding.id).join(", ")}.`;
}

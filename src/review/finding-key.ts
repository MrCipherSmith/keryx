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
 * The findings a claim's id names, tried in order and stopping at the first step that names any:
 * 1. the exact `global_id` or `id`;
 * 2. the id without a package prefix (`<package>#<id>`);
 * 3. findings whose id ends with `:<claim id>` — a reviewer's short id (`VDS-001`) or a stem-prefixed one
 *    (`review-logic-w1:F-001`) against a longer canonical id.
 * More than one match is returned as is, so the caller reports it as ambiguous with the candidates' global ids.
 * A claim never introduces a finding: every step returns findings of this round only.
 */
export function claimTargetsById<T extends Keyed>(findings: readonly T[], claimId: unknown): T[] {
  if (typeof claimId !== "string" || claimId.trim() === "") return [];
  const id = claimId.trim();
  const exact = findings.filter((finding) => finding.global_id === id || finding.id === id);
  if (exact.length > 0) return exact;
  const local = id.includes("#") ? id.slice(id.lastIndexOf("#") + 1) : id;
  const unprefixed = local === id ? [] : findings.filter((finding) => finding.id === local);
  if (unprefixed.length > 0) return unprefixed;
  return findings.filter((finding) => typeof finding.id === "string" && finding.id.endsWith(`:${local}`));
}

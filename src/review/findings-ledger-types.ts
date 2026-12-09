// The findings of one Review across its rounds, as Desktop lists them. Types only: Desktop imports this file.

/**
 * What a finding is on the Review's latest reviewed head.
 * - `open`, `partial`, `regressed`, `held` (waits on the operator's answer): still to deal with.
 * - `closed`: a later round re-checked the code and found it fixed, or the finding was recorded as acted on.
 * - `withdrawn`, `dismissed`, `refuted`: the claim itself did not stand.
 */
export type LedgerStatus = "open" | "partial" | "regressed" | "held" | "closed" | "withdrawn" | "dismissed" | "refuted";

export type LedgerSeverity = "blocker" | "major" | "minor" | "info";

/**
 * How the latest round that knew the finding treated it: it `found` it, `rechecked` it against changed code, or
 * `carried` it with the status it had. `carried` also covers a finding a later round did not mention at all.
 */
export type LedgerCheck = "found" | "rechecked" | "carried";

export interface LedgerFinding {
  /** Unique in the ledger: the round that found it and its id there (ids repeat between rounds). */
  key: string;
  id: string;
  /** The round that found it. */
  round: number;
  /** The round its status comes from: the one that found it, or the latest one that re-checked it. */
  statusRound: number;
  check: LedgerCheck;
  status: LedgerStatus;
  severity: LedgerSeverity;
  reviewer: string;
  problem: string;
  /** `file:line`, when the finding names a place. */
  location?: string;
}

export interface LedgerRound {
  number: number;
  /** The attempt whose package the round was read from. */
  attemptId: string;
  headSha: string;
  /** Findings this round found itself. */
  found: number;
  /** Earlier findings this round re-checked against the code. */
  rechecked: number;
  /** Earlier findings it named that the ledger does not hold (another id scheme, a round that was removed). */
  unmatched: number;
}

export interface FindingsLedger {
  version: 1;
  /** Oldest first. Only rounds with a readable findings list are here. */
  rounds: LedgerRound[];
  /** The head of the newest round: the commit the statuses are true for. */
  headSha: string;
  /** Still-to-deal-with first, then by severity, then by round. */
  findings: LedgerFinding[];
  /** Still to deal with, by severity. */
  open: Record<LedgerSeverity, number>;
  /** Closed by a later round's re-check. */
  fixed: number;
  /** Withdrawn, dismissed or refuted. */
  dropped: number;
}

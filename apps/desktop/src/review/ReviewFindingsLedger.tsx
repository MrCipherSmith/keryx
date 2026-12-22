// The findings of one Review across its rounds: what is still open on the head the latest round read, what a later
// round found fixed, and what did not stand. Before this, each round showed only its own counts, and after an update
// round nothing said which of the first round's findings were still there.
import { Badge } from "../components/Status";
import { useState } from "react";
import type { FindingsLedger, LedgerFinding, LedgerSeverity, LedgerStatus } from "../../../../src/review/findings-ledger-types";

const SEVERITY: Record<LedgerSeverity, { label: string; tone: string }> = {
  blocker: { label: "Blocker", tone: "badge-danger" },
  major: { label: "Major", tone: "badge-warn" },
  minor: { label: "Minor", tone: "badge-info" },
  info: { label: "Info", tone: "badge-neutral" },
};
/** Said beside the severity when the status is more than the group's name. */
const STATUS_NOTE: Partial<Record<LedgerStatus, string>> = {
  partial: "Partly fixed", regressed: "Regressed", held: "Awaiting your answer",
  withdrawn: "Withdrawn", dismissed: "Dismissed", refuted: "Refuted",
};
const PENDING: ReadonlySet<LedgerStatus> = new Set(["open", "partial", "regressed", "held"]);
/** The section sits above the rounds and the latest review: a first page any longer buries them. */
const PAGE = 10;
const short = (sha: string) => sha.slice(0, 7) || "unknown";
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Where the finding stands between the rounds, in words. */
export function findingHistory(finding: LedgerFinding, latestRound: number): string {
  const found = `Round ${finding.round}`;
  if (finding.check === "found") return finding.round === latestRound && latestRound > 1 ? `New in round ${finding.round}` : found;
  if (finding.check === "rechecked") return `${found} · re-checked in round ${finding.statusRound}`;
  return finding.statusRound > finding.round ? `${found} · re-checked in round ${finding.statusRound}, carried since` : `${found} · carried, not re-checked`;
}

/** `2 major, 3 minor`: the severities that have findings, most severe first. */
export function openSummary(open: FindingsLedger["open"]): string {
  return (Object.keys(SEVERITY) as LedgerSeverity[]).filter(severity => open[severity] > 0)
    .map(severity => `${open[severity]} ${SEVERITY[severity].label.toLowerCase()}`).join(", ");
}

function Group({ title, findings, latestRound, open }: { title: string; findings: LedgerFinding[]; latestRound: number; open?: boolean }) {
  const [limit, setLimit] = useState(PAGE);
  if (!findings.length) return null;
  return <details className="review-ledger-group" open={open}>
    <summary>{title} <span className="lane-count">{findings.length}</span></summary>
    <ul>{findings.slice(0, limit).map(finding => {
      const note = STATUS_NOTE[finding.status];
      return <li key={finding.key} className="review-ledger-finding">
        <span className="review-ledger-tags">
          <Badge className={`${SEVERITY[finding.severity].tone}`}>{SEVERITY[finding.severity].label}</Badge>
          {note && <Badge tone="neutral">{note}</Badge>}
        </span>
        <span className="review-ledger-problem" title={finding.problem}>{finding.problem}</span>
        <span className="review-ledger-meta">
          {finding.location && <span className="mono" title={finding.location}>{finding.location}</span>}
          <span>{findingHistory(finding, latestRound)}</span>
          <span title={finding.id}>{finding.reviewer}</span>
        </span>
      </li>;
    })}</ul>
    {findings.length > limit && <button type="button" className="lane-more" onClick={() => setLimit(limit + PAGE)}>Show more ({findings.length - limit})</button>}
  </details>;
}

export function ReviewFindingsLedger({ ledger }: { ledger: FindingsLedger }) {
  if (!ledger.findings.length) return null;
  const latestRound = ledger.rounds[ledger.rounds.length - 1]?.number ?? 1;
  const pending = ledger.findings.filter(finding => PENDING.has(finding.status));
  const fixed = ledger.findings.filter(finding => finding.status === "closed");
  const dropped = ledger.findings.filter(finding => !PENDING.has(finding.status) && finding.status !== "closed");
  const rounds = ledger.rounds.length === 1 ? `round ${latestRound}` : `rounds ${ledger.rounds.map(round => round.number).join(", ")}`;
  const unmatched = ledger.rounds.reduce((sum, round) => sum + round.unmatched, 0);
  return <section className="review-ledger" aria-label="Findings across rounds">
    <h3>Findings</h3>
    <p className="review-ledger-summary">
      As of <code title={ledger.headSha}>{short(ledger.headSha)}</code>, from {rounds}: {pending.length ? `${pending.length} open (${openSummary(ledger.open)})` : "nothing open"}
      {fixed.length > 0 && ` · ${fixed.length} fixed`}{dropped.length > 0 && ` · ${dropped.length} not counted`}.
    </p>
    {unmatched > 0 && <p className="review-detail-muted">
      {count(unmatched, "earlier finding")} a later round answered could not be matched to this list, so {unmatched === 1 ? "its" : "their"} status here may be older than that round.
    </p>}
    <Group title="Open" findings={pending} latestRound={latestRound} open />
    <Group title="Fixed" findings={fixed} latestRound={latestRound} />
    <Group title="Not counted" findings={dropped} latestRound={latestRound} />
  </section>;
}

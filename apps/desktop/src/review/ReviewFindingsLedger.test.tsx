import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "bun:test";
import type { FindingsLedger, LedgerFinding } from "../../../../src/review/findings-ledger-types";
import { findingHistory, openSummary, ReviewFindingsLedger } from "./ReviewFindingsLedger";

const HEAD = "0123456789abcdef0123456789abcdef01234567";
const finding = (over: Partial<LedgerFinding>): LedgerFinding => ({
  key: `r${over.round ?? 1}:${over.id ?? "F-1"}`, id: "F-1", round: 1, statusRound: 1, check: "found", status: "open", severity: "minor",
  reviewer: "review-logic", problem: "The submit handler runs on stale values", location: "src/form.ts:42", ...over,
});
const ledger = (findings: LedgerFinding[], over: Partial<FindingsLedger> = {}): FindingsLedger => ({
  version: 1, headSha: HEAD, findings, open: { blocker: 0, major: 1, minor: 2, info: 0 }, fixed: 1, dropped: 1,
  rounds: [{ number: 1, attemptId: "a", headSha: "f".repeat(40), found: 4, rechecked: 0, unmatched: 0 },
    { number: 2, attemptId: "b", headSha: HEAD, found: 1, rechecked: 2, unmatched: 0 }],
  ...over,
});
const render = (value: FindingsLedger) => renderToStaticMarkup(createElement(ReviewFindingsLedger, { ledger: value }));

test("the summary names the head, the rounds and what is open, fixed and not counted", () => {
  const html = render(ledger([
    finding({ id: "N-1", round: 2, statusRound: 2, severity: "major", problem: "Cache key lacks the language" }),
    finding({ id: "F-2", check: "rechecked", statusRound: 2, status: "partial" }),
    finding({ id: "F-3", check: "carried" }),
    finding({ id: "F-1", check: "rechecked", statusRound: 2, status: "closed", problem: "Prefill is not probed" }),
    finding({ id: "F-4", check: "carried", status: "dismissed" }),
  ]));
  expect(html).toContain('aria-label="Findings across rounds"');
  expect(html).toContain(`As of <code title="${HEAD}">0123456</code>, from rounds 1, 2: 3 open (1 major, 2 minor) · 1 fixed · 1 not counted.`);
  // Open is the group shown; the others are there, closed.
  expect(html).toMatch(/<details class="review-ledger-group" open=""><summary>Open <span class="lane-count">3<\/span>/);
  expect(html).toMatch(/<details class="review-ledger-group"><summary>Fixed <span class="lane-count">1<\/span>/);
  expect(html).toMatch(/<details class="review-ledger-group"><summary>Not counted <span class="lane-count">1<\/span>/);
  expect(html).toContain("Cache key lacks the language");
  expect(html).toContain("New in round 2");
  expect(html).toContain("Partly fixed");
  expect(html).toContain("Round 1 · re-checked in round 2");
  expect(html).toContain("Round 1 · carried, not re-checked");
  expect(html).toContain("Dismissed");
  expect(html).toContain("src/form.ts:42");
});

test("one round reads as that round, with nothing said about carrying", () => {
  const html = render(ledger([finding({})], { rounds: [{ number: 1, attemptId: "a", headSha: HEAD, found: 1, rechecked: 0, unmatched: 0 }], open: { blocker: 0, major: 0, minor: 1, info: 0 }, fixed: 0, dropped: 0 }));
  expect(html).toContain("from round 1: 1 open (1 minor).");
  expect(html).not.toContain("New in round");
  expect(html).not.toContain("carried");
});

test("nothing open is said plainly, and an empty ledger draws nothing", () => {
  const html = render(ledger([finding({ check: "rechecked", statusRound: 2, status: "closed" })], { open: { blocker: 0, major: 0, minor: 0, info: 0 }, fixed: 1, dropped: 0 }));
  expect(html).toContain("nothing open · 1 fixed.");
  expect(html).not.toContain("<summary>Open");
  expect(render(ledger([]))).toBe("");
});

test("answers a later round gave that match nothing are admitted", () => {
  const rounds = ledger([]).rounds.map((round, index) => ({ ...round, unmatched: index === 1 ? 2 : 0 }));
  expect(render(ledger([finding({})], { rounds }))).toContain("2 earlier findings a later round answered could not be matched to this list, so their status here may be older than that round.");
});

test("a group shows 10 findings and offers the rest", () => {
  const many = Array.from({ length: 30 }, (_, index) => finding({ id: `F-${index}`, key: `k${index}`, problem: `problem number ${index}.` }));
  const html = render(ledger(many));
  expect(html).toContain("problem number 9.");
  expect(html).not.toContain("problem number 10.");
  expect(html).toContain("Show more (20)");
});

test("history and summary wording", () => {
  expect(findingHistory(finding({ check: "carried", statusRound: 2 }), 3)).toBe("Round 1 · re-checked in round 2, carried since");
  expect(findingHistory(finding({ round: 2, statusRound: 2 }), 3)).toBe("Round 2");
  expect(openSummary({ blocker: 1, major: 0, minor: 2, info: 4 })).toBe("1 blocker, 2 minor, 4 info");
});

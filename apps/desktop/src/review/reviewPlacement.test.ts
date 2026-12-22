import { expect, test } from "bun:test";
import { oneCardPerRange } from "./reviewPlacement";
import { splitReviewCards } from "./reviewPlacement";
import type { SessionReviewLink } from "./sessionReview";

const key = { repo: "Org/Repo", repositoryId: "R", viewer: "me", number: 9464 };
const link = (id: string, head: string, extra: Partial<SessionReviewLink> = {}): SessionReviewLink =>
  ({ id, sessionId: "s1", key, revision: { baseSha: "b".repeat(40), headSha: head.repeat(40) }, ...extra });

test("a session shows one card per review of a range: the newest of its retried attempts", () => {
  const links = [link("newest", "a"), link("retry", "a"), link("first", "a"), link("other-head", "c")];
  expect(oneCardPerRange(links).map(item => item.id)).toEqual(["newest", "other-head"]);
});

test("another pull request, session or base keeps its own card", () => {
  const links = [link("one", "a"), link("pr", "a", { key: { ...key, number: 1 } }), link("session", "a", { sessionId: "s2" }),
    link("base", "a", { revision: { baseSha: "d".repeat(40), headSha: "a".repeat(40) } })];
  expect(oneCardPerRange(links)).toHaveLength(4);
});

test("a different settings round on the same SHA remains visible beside its earlier attempt", () => {
  const links = [link("r2", "a", { round: 2 }), link("r1-retry", "a", { round: 1 }), link("r1-original", "a", { round: 1 })];
  const cards = splitReviewCards(oneCardPerRange(links), new Set(["r1-retry", "r2"]));
  expect(cards.pinned.map(item => item.id)).toEqual(["r2"]);
  expect(cards.timeline.map(item => item.id)).toEqual(["r1-retry"]);
});

test("a round saved in review.json and its run-store attempt show one card, the attempt's", () => {
  const saved = (id: string, round: number, createdAt: string) => link(id, "a", { round, createdAt,
    savedRound: { id, round, state: "running" } as NonNullable<SessionReviewLink["savedRound"]> });
  // The attempt is registered moments after the round opens, and a resumed turn registers another one.
  const links = [link("resumed", "a", { round: 1, createdAt: "2026-12-09T06:42:44Z" }), link("attempt", "a", { round: 1, createdAt: "2026-12-09T06:40:35Z" }),
    saved("review#1", 1, "2026-12-09T06:40:07Z")];
  expect(oneCardPerRange(links).map(item => item.id)).toEqual(["resumed"]);
  // The card stands for the saved round: its number and state come with it.
  expect(oneCardPerRange(links)[0]?.joinedRound).toMatchObject({ id: "review#1", state: "running" });
  // A saved round with no attempt keeps its card; so does a later saved round once the earlier one took the attempt.
  expect(oneCardPerRange([saved("review#1", 1, "2026-12-09T06:40:07Z")]).map(item => item.id)).toEqual(["review#1"]);
  expect(oneCardPerRange([saved("review#2", 2, "2026-12-09T08:00:00Z"), ...links]).map(item => item.id)).toEqual(["review#2", "resumed"]);
  // An attempt on another range joins nothing.
  expect(oneCardPerRange([link("elsewhere", "c", { round: 1, createdAt: "2026-12-09T07:00:00Z" }), saved("review#1", 1, "2026-12-09T06:40:07Z")])
    .map(item => item.id)).toEqual(["elsewhere", "review#1"]);
});

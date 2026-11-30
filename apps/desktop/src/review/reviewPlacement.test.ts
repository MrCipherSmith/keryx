import { expect, test } from "bun:test";
import { oneCardPerRange } from "./reviewPlacement";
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

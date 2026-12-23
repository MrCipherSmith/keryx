// The gate nudges a session about ITS review only. Two sessions of one project review two pull requests at once; the
// newest open package is whichever the other session touched last, so it is never a candidate for a session that knows
// its own id (live session 194222ee: 23 nudges about another session's package).

import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { decideReviewGate, findReviewGateState, keryxReviewInvocations, reviewRunSeenInHistory, sessionBinding, stripHeredocBodies } from "./completion-gate";
import { openReviewRound, reviewStatePath, updateReviewRound } from "./review-state";
import { releaseSessionReview } from "./active-review";

let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "gate-session-"));
});

afterEach(async () => {
  setSystemTime();
  await rm(root, { recursive: true, force: true });
});

const sha = (c: string): string => c.repeat(40);

async function writePackage(name: string, status = "draft"): Promise<string> {
  const dir = path.join(root, ".metaproject", "reviews", name);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "manifest.json"), JSON.stringify({ reviewId: name, mode: "review-flow", status }));
  return dir;
}

/** A Desktop review of pull request `n`, opened by `session`; its round names `pkg` when given. */
async function desktopReview(n: number, session: string, pkg?: string): Promise<void> {
  const pr = { repo: "acme/app", number: n, url: `https://github.com/acme/app/pull/${n}` };
  const { review } = await openReviewRound(root, { pr, viewer: "alice", baseSha: sha("a"), headSha: sha("b"), sessionId: session });
  if (pkg !== undefined) await updateReviewRound(root, review.id, { package: pkg, state: "dispatching" });
}

test("two parallel reviews in one project: each session is nudged about its own package, never the other's", async () => {
  const mine = await writePackage("2026-r05");
  const theirs = await writePackage("2026-r06");
  // The other session's package is the newest one: the old "newest open package" rule picked it for both.
  const t0 = new Date(Date.now() - 60_000);
  const t1 = new Date(Date.now() - 5_000);
  await utimes(path.join(mine, "manifest.json"), t0, t0);
  await utimes(path.join(theirs, "manifest.json"), t1, t1);
  await desktopReview(9464, "session-a", mine);
  await desktopReview(9470, "session-b", theirs);

  const a = await findReviewGateState(root, 0, {}, { sessionIds: ["session-a"] });
  const b = await findReviewGateState(root, 0, {}, { sessionIds: ["session-b"] });
  expect(a?.packageDir).toBe(mine);
  expect(a?.binding).toMatchObject({ round: 1 });
  expect(b?.packageDir).toBe(theirs);

  const nudge = decideReviewGate({ open: a, runSeen: true, continues: 0, stalls: 0, lastSignature: undefined });
  expect(nudge.action).toBe("continue");
  if (nudge.action === "continue") {
    expect(nudge.message).toContain("2026-r05");
    expect(nudge.message).not.toContain("2026-r06");
  }
});

test("dispatch progress ignores unrelated and truncated replies", async () => {
  const pkg = await writePackage("dispatch-progress");
  const reviewer = "review-logic";
  const result = `raw/${reviewer}-w1.txt`;
  await mkdir(path.join(pkg, "drivers"));
  await mkdir(path.join(pkg, "raw"));
  await writeFile(path.join(pkg, "drivers", "w1.json"), JSON.stringify({ reviewer, result }));
  const done = JSON.stringify({ status: "DONE", reviewer, findings: [] });
  await writeFile(path.join(pkg, "raw", "unrelated.txt"), done);
  const named = { reviewIds: ["dispatch-progress"] };
  const scan = () => findReviewGateState(root, 0, named);
  expect(await scan()).toMatchObject({ plannedDispatches: 1, rawResults: 0 });
  await writeFile(path.join(pkg, result), '{"status":"DONE","reviewer":');
  expect(await scan()).toMatchObject({ plannedDispatches: 1, rawResults: 0 });
  await writeFile(path.join(pkg, result), JSON.stringify({ status: "DONE", reviewer: "review-testing", findings: [] }));
  expect(await scan()).toMatchObject({ plannedDispatches: 1, rawResults: 0 });
  await writeFile(path.join(pkg, result), done);
  expect(await scan()).toMatchObject({ plannedDispatches: 1, rawResults: 1 });
});

test("a session that is in no review round and named no package is shown no package, not the newest one of the project", async () => {
  const theirs = await writePackage("2026-r06");
  await desktopReview(9470, "session-b", theirs);
  const found = await findReviewGateState(root, 0, {}, { sessionIds: ["session-c"] });
  expect(found?.packageDir).toBe("");
  expect(found?.reviewId).not.toBe("2026-r06");
  expect(found?.blockers[0]).toContain("no review package this session opened or named");
  // Main also refuses to adopt an unnamed package when the caller has no session id.
  expect((await findReviewGateState(root, 0))?.packageDir).toBe("");
});

test("a round of this session with no package says so; it never falls back to another package", async () => {
  await writePackage("2026-r05");
  await desktopReview(9464, "session-a");
  const found = await findReviewGateState(root, 0, {}, { sessionIds: ["session-a"] });
  expect(found?.packageDir).toBe("");
  expect(found?.blockers[0]).toContain("has no package bound");
  expect(found?.binding).toMatchObject({ round: 1 });
});

test("a round with no package is let go by releasing its Desktop review id (history or the session's stamp)", async () => {
  const session = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  await desktopReview(9409, session);
  const held = await findReviewGateState(root, 0, {}, { sessionIds: [session] });
  const stateId = held?.binding?.stateId ?? "";
  expect(stateId).not.toBe("");
  expect(held?.blockers[0]).toContain(`keryx review release ${stateId}`);
  // The session ran `keryx review release <state id>` itself: its history names the id.
  expect(await findReviewGateState(root, 0, { releasedIds: [stateId] }, { sessionIds: [session] })).toBeNull();
  // Releasing some other review lets go of nothing here.
  expect(await findReviewGateState(root, 0, { releasedIds: ["another-review"] }, { sessionIds: [session] })).not.toBeNull();
  // The operator released it at a terminal: the session's stamp on disk names the id.
  await releaseSessionReview(root, { id: stateId }, session);
  expect(await findReviewGateState(root, 0, {}, { sessionIds: [session] })).toBeNull();
});

test("a review whose current round another session advanced is not this session's any more", async () => {
  const pkg = await writePackage("2026-r05");
  await desktopReview(9464, "session-a", pkg);
  const pr = { repo: "acme/app", number: 9464, url: "https://github.com/acme/app/pull/9464" };
  await openReviewRound(root, { pr, viewer: "alice", baseSha: sha("a"), headSha: sha("c"), sessionId: "session-z" });
  expect(await sessionBinding([root], ["session-a"])).toBeUndefined();
  // The new head is a pass of the same round (flow 566, R1); the number does not move, the binding does.
  expect((await sessionBinding([root], ["session-z"]))?.round).toBe(1);
});

test("passes opened in one millisecond bind only the sessions that joined the current one", async () => {
  // Record times have millisecond resolution, so a time cannot tell these passes apart.
  setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
  const pr = { repo: "acme/app", number: 9464, url: "https://github.com/acme/app/pull/9464" };
  const open = (head: string, sessionId: string) => openReviewRound(root, { pr, viewer: "alice", baseSha: sha("a"), headSha: sha(head), sessionId });
  await open("b", "session-a");
  await open("c", "session-y");
  await open("c", "session-z");
  expect(await sessionBinding([root], ["session-a"])).toBeUndefined();
  // Joined the current pass, although session-z has taken it over since.
  expect((await sessionBinding([root], ["session-y"]))?.round).toBe(1);
  expect((await sessionBinding([root], ["session-z"]))?.round).toBe(1);
});

test("a record written before sessions named their pass still binds by time", async () => {
  const pr = { repo: "acme/app", number: 9464, url: "https://github.com/acme/app/pull/9464" };
  const open = (head: string, sessionId: string, at: string) => {
    setSystemTime(new Date(at));
    return openReviewRound(root, { pr, viewer: "alice", baseSha: sha("a"), headSha: sha(head), sessionId });
  };
  await open("b", "session-a", "2026-12-01T12:00:00.000Z");
  await open("c", "session-y", "2026-12-01T12:01:00.000Z");
  const { review } = await open("c", "session-z", "2026-12-01T12:02:00.000Z");
  const file = reviewStatePath(root, review.id);
  const record = JSON.parse(await readFile(file, "utf8"));
  for (const session of record.rounds[0].sessions) delete session.pass;
  await writeFile(file, JSON.stringify(record));
  expect(await sessionBinding([root], ["session-a"])).toBeUndefined();
  expect((await sessionBinding([root], ["session-y"]))?.round).toBe(1);
  expect((await sessionBinding([root], ["session-z"]))?.round).toBe(1);
});

test("a review whose current round is abandoned binds no session; the fresh round binds its own", async () => {
  const pkg = await writePackage("2026-r05");
  await desktopReview(9464, "session-a", pkg);
  const pr = { repo: "acme/app", number: 9464, url: "https://github.com/acme/app/pull/9464" };
  const id = "acme-app-9464-alice";
  // The current round marked abandoned (as `state open --fresh` marks the replaced one) binds nothing.
  const file = reviewStatePath(root, id);
  const record = JSON.parse(await readFile(file, "utf8"));
  record.rounds[0].state = "abandoned";
  await writeFile(file, JSON.stringify(record));
  expect(await sessionBinding([root], ["session-a"])).toBeUndefined();
  expect(await findReviewGateState(root, 0, {}, { sessionIds: ["session-a"] })).toMatchObject({ packageDir: "" });
  // A fresh round on the same head replaces it: only that one binds.
  await openReviewRound(root, { pr, viewer: "alice", baseSha: sha("a"), headSha: sha("b"), sessionId: "session-b", fresh: true });
  expect((await sessionBinding([root], ["session-b"]))?.round).toBe(2);
  expect(await sessionBinding([root], ["session-a"])).toBeUndefined();
});

test("the round's package closing AFTER the round opened releases the gate; one closed before it does not", async () => {
  const pkg = await writePackage("2026-r05");
  await desktopReview(9464, "session-a", pkg);
  const later = new Date(Date.now() + 5_000);
  await writeFile(path.join(pkg, "manifest.json"), JSON.stringify({ reviewId: "2026-r05", mode: "review-flow", status: "closed" }));
  await utimes(path.join(pkg, "manifest.json"), later, later);
  expect(await findReviewGateState(root, 0, {}, { sessionIds: ["session-a"] })).toBeNull();

  const old = await writePackage("2026-r04", "closed");
  const past = new Date(Date.now() - 3_600_000);
  await utimes(path.join(old, "manifest.json"), past, past);
  await desktopReview(9471, "session-q", old);
  const found = await findReviewGateState(root, 0, {}, { sessionIds: ["session-q"] });
  expect(found).not.toBeNull();
  expect(found?.blockers[0]).toContain("closed before this round opened");
});

test("a closed Desktop binding does not release a different open package named by the same session", async () => {
  const previous = await writePackage("previous");
  const current = await writePackage("current");
  await desktopReview(9464, "session-a", previous);
  const later = new Date(Date.now() + 5_000);
  const manifest = path.join(previous, "manifest.json");
  await writeFile(manifest, JSON.stringify({ mode: "review-flow", status: "closed" }));
  await utimes(manifest, later, later);
  const state = await findReviewGateState(root, 0, { reviewIds: ["current"] }, { sessionIds: ["session-a"] });
  expect(state?.packageDir).toBe(current);
});

test("a round with no package lets a package this session named itself win, never another session's", async () => {
  const mine = await writePackage("2026-r05");
  await writePackage("2026-r06");
  await desktopReview(9464, "session-a");
  const found = await findReviewGateState(root, 0, { reviewIds: ["2026-r05"] }, { sessionIds: ["session-a"] });
  expect(found?.packageDir).toBe(mine);
});

test("a bound session's signature does not move with another session's writes under data/review", async () => {
  const pkg = await writePackage("2026-r05");
  await desktopReview(9464, "session-a", pkg);
  const before = await findReviewGateState(root, 0, {}, { sessionIds: ["session-a"] });
  await mkdir(path.join(root, ".metaproject", "data", "review"), { recursive: true });
  await writeFile(path.join(root, ".metaproject", "data", "review", "other-session.json"), "{}");
  const after = await findReviewGateState(root, 0, {}, { sessionIds: ["session-a"] });
  expect(after?.signature).toBe(before?.signature);
});

test("heredoc reading: a body fed to a shell, a quoted or arithmetic << and an unterminated body keep their commands", () => {
  expect(stripHeredocBodies("bash <<EOF\nkeryx review start\nEOF")).toContain("keryx review start");
  expect(stripHeredocBodies("echo $((1<<n))\nkeryx review status x")).toContain("keryx review status x");
  expect(stripHeredocBodies("grep -n '<<EOF' f\nkeryx review status x")).toContain("keryx review status x");
  expect(stripHeredocBodies("cat <<EOF\nkeryx review status x")).toContain("keryx review status x");
  expect(stripHeredocBodies("cat <<'END-OF-X'\nkeryx review start\nEND-OF-X\nkeryx review status y")).toBe("cat <<'END-OF-X'\nkeryx review status y");
});

test("a package named through a shell variable names the package", () => {
  const found = keryxReviewInvocations("P=.metaproject/reviews/2026-r05; keryx review ledger build --package $P 2>&1", root);
  expect(found).toHaveLength(1);
  expect(found[0]?.args).toContain(".metaproject/reviews/2026-r05");
  const braced = keryxReviewInvocations('PKG=".metaproject/reviews/2026-r05" keryx review status ${PKG}', root);
  expect(braced[0]?.args).toContain(".metaproject/reviews/2026-r05");
});

test("a line that starts `keryx review` inside a heredoc body is data, not a review the session ran", () => {
  const command = "python3 - <<'EOF'\nbody = 1\nkeryx review ledger build --package $P\nEOF";
  expect(stripHeredocBodies(command)).toBe("python3 - <<'EOF'");
  const history = [{ toolCalls: [{ name: "shell_exec", arguments: JSON.stringify({ command: "cat > t.sh <<EOF\nkeryx review start --pr 1\nEOF" }) }] }];
  expect(reviewRunSeenInHistory(history)).toBe(false);
  // Commands around the heredoc still count, and a here-string is not a heredoc.
  expect(reviewRunSeenInHistory([{ toolCalls: [{ name: "shell_exec", arguments: JSON.stringify({ command: "keryx review status pr-1 <<< x\nkeryx review start" }) }] }])).toBe(true);
});

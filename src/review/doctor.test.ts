import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DeskRunStore, deskRunRoot } from "./desk-run-store";
import { DESK_RUN_SCOPE, type DeskRun, type DeskRunKey } from "./desk-run-types";
import { actionable, actionableAll, diagnoseAllReviews, diagnoseReview, renderDoctor, renderDoctorAll, repairAllReviews, repairReview, severityCounts, type DoctorInput } from "./doctor";
import { openReviewRound, reviewStatePath, updateReviewRound } from "./review-state";

const sha = (c: string) => c.repeat(40);
const URL = "https://github.com/Org/Repo/pull/9409";
const PR = { repo: "Org/Repo", number: 9409, url: URL };
const ID = "org-repo-9409-alice";
const S1 = "11111111-1111-4111-8111-111111111111";
const S2 = "22222222-2222-4222-8222-222222222222";
const ATTEMPT_PAUSED = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ATTEMPT_CANCELLING = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ATTEMPT_DONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const S3 = "33333333-3333-4333-8333-333333333333";
const PR2 = { repo: "Org/Repo", number: 9500, url: "https://github.com/Org/Repo/pull/9500" };
const key: DeskRunKey = { repo: "Org/Repo", repositoryId: "gid", viewer: "alice", number: 9409 };

let project: string;
let dataDir: string;
let previousData: string | undefined;
let input: DoctorInput;

const file = (...parts: string[]) => path.join(project, ...parts);
const writeJson = (target: string, value: unknown) => {
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(value)}\n`);
};

function attempt(id: string, state: DeskRun["state"], createdAt: string, extra: Partial<DeskRun> = {}): DeskRun {
  return {
    id, source: "session", sessionId: S1, scope: DESK_RUN_SCOPE, baseSha: sha("a"), headSha: sha("b"), state,
    phase: "Session review in progress", reason: "x", createdAt, startedAt: createdAt, finishedAt: null, result: null, ...extra,
  } as DeskRun;
}

/** The pull request #9409 as the operator found it: five stores, five stories. */
async function seed9409() {
  const opts = { now: () => new Date("2026-12-01T00:00:00.000Z") };
  // review.json: round 1, planning, first session S1, then S2 joins (restart).
  await openReviewRound(project, { pr: { ...PR, repositoryId: "gid" }, viewer: "alice", baseSha: sha("a"), headSha: sha("b"), sessionId: S1 }, opts);
  await openReviewRound(project, { pr: { ...PR, repositoryId: "gid" }, viewer: "alice", baseSha: sha("a"), headSha: sha("b"), sessionId: S2 }, opts);
  await updateReviewRound(project, ID, { package: ".metaproject/reviews/pkg-r6" }, opts);
  // The package: round 6 in round.json, closed.
  writeJson(file(".metaproject/reviews/pkg-r6/manifest.json"), { reviewId: "pkg-r6", status: "closed", target: { ref: URL, head: sha("b") } });
  writeJson(file(".metaproject/reviews/pkg-r6/round.json"), { v: 1, round: 6 });
  // Session S1 still holds a binding to that closed package; S2 released the review and holds none.
  writeJson(file(".metaproject/data/review-active/sessions", `${S1}.json`), { id: "pkg-r6", dir: file(".metaproject/reviews/pkg-r6"), startedAt: "2026-12-01T00:00:00.000Z", sessionId: S1 });
  writeJson(file(".metaproject/data/review-active/sessions", `${S2}.released.json`), { ids: [ID, "pkg-r6"], releasedAt: "2026-12-01T01:00:00.000Z" });
  // A `--review-id` given as a path made a nested .metaproject.
  mkdirSync(file(".metaproject/reviews/.metaproject/reviews/x"), { recursive: true });
  // Desktop: round 7 "partial / Session review paused", and an older session attempt stuck cancelling.
  const store = new DeskRunStore(deskRunRoot());
  store.recordSession(project, key, attempt(ATTEMPT_CANCELLING, "cancelling", "2026-11-30T00:00:00.000Z", { headSha: sha("c") }));
  store.recordSession(project, key, attempt(ATTEMPT_PAUSED, "partial", "2026-12-01T00:30:00.000Z", { phase: "Session review paused" }));
  store.close();
  const db = new Database(path.join(deskRunRoot(), "runs.sqlite"));
  db.run("UPDATE runs SET round=7 WHERE id=?", [ATTEMPT_PAUSED]);
  db.close();
}

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "keryx-doctor-project-"));
  dataDir = mkdtempSync(path.join(tmpdir(), "keryx-doctor-data-"));
  mkdirSync(file(".metaproject"));
  previousData = process.env.KERYX_DATA_DIR;
  process.env.KERYX_DATA_DIR = dataDir;
  input = { projectRoot: project, pr: PR, viewer: "alice", now: () => new Date("2026-12-16T09:00:00.000Z") };
});
afterEach(() => {
  if (previousData === undefined) delete process.env.KERYX_DATA_DIR;
  else process.env.KERYX_DATA_DIR = previousData;
  rmSync(project, { recursive: true, force: true });
  rmSync(dataDir, { recursive: true, force: true });
});

describe("review doctor", () => {
  test("names every discrepancy of the #9409 situation", async () => {
    await seed9409();
    const report = await diagnoseReview(input);

    expect(report.reviews).toHaveLength(1);
    expect(report.reviews[0]?.rounds[0]).toMatchObject({ number: 1, state: "planning", package: ".metaproject/reviews/pkg-r6" });
    expect(report.attempts.map((a) => [a.id, a.state, a.round])).toEqual([[ATTEMPT_PAUSED, "partial", 7], [ATTEMPT_CANCELLING, "cancelling", expect.any(Number)]]);
    expect(report.packages).toMatchObject([{ name: "pkg-r6", status: "closed", round: 6 }]);
    expect(report.bindings.map((b) => [b.sessionId, b.package])).toEqual([[S1, "closed"]]);
    expect(report.releases.map((r) => r.sessionId)).toEqual([S2]);
    expect(report.strayDirs).toEqual([".metaproject/reviews/.metaproject"]);

    const codes = report.findings.map((f) => f.code).sort();
    expect(codes).toEqual([
      "attempt-stuck-cancelling", "binding-dangling", "round-number-drift", "round-package-unusable",
      "session-released-unbound", "state-disagree", "stray-metaproject",
    ]);
    const drift = report.findings.find((f) => f.code === "round-number-drift");
    expect(drift?.message).toContain("review.json round 1");
    expect(drift?.message).toContain("package round.json 6");
    expect(drift?.message).toContain("Desktop row round 7");
    expect(report.findings.find((f) => f.code === "state-disagree")?.message).toContain("\"planning\"");
    expect(report.findings.find((f) => f.code === "session-released-unbound")?.fix).toContain("review.json");
    for (const finding of report.findings) expect(finding.fix.length).toBeGreaterThan(0);
    expect(actionable(report).length).toBeGreaterThan(0);

    const text = renderDoctor(report);
    expect(text).toContain("Session review paused");
    expect(text).toContain("findings (7)");
  });

  test("prRound, when review.json carries one, is the number it shows", async () => {
    await seed9409();
    const record = JSON.parse(readFileSync(reviewStatePath(project, ID), "utf8"));
    record.rounds[0].prRound = 7;
    writeFileSync(reviewStatePath(project, ID), JSON.stringify(record));
    writeJson(file(".metaproject/reviews/pkg-r6/round.json"), { v: 1, round: 7 });
    const report = await diagnoseReview(input);
    expect(report.findings.map((f) => f.code)).not.toContain("round-number-drift");
  });

  test("a PR with agreeing stores has no finding", async () => {
    await openReviewRound(project, { pr: PR, viewer: "alice", baseSha: sha("a"), headSha: sha("b"), sessionId: S1 });
    const report = await diagnoseReview(input);
    expect(report.findings).toEqual([]);
    expect(actionable(report)).toEqual([]);
  });

  test("--repair applies the safe fixes and leaves review.json and packages alone", async () => {
    await seed9409();
    const reviewJson = readFileSync(reviewStatePath(project, ID), "utf8");
    const manifest = readFileSync(file(".metaproject/reviews/pkg-r6/manifest.json"), "utf8");
    const round = readFileSync(file(".metaproject/reviews/pkg-r6/round.json"), "utf8");

    const before = await diagnoseReview(input);
    const repairs = await repairReview(input, before);
    expect(repairs.map((r) => r.kind).sort()).toEqual(["move-stray", "remove-binding", "settle-attempt"]);
    for (const repair of repairs) expect(repair.result).not.toContain("failed");

    expect(existsSync(file(".metaproject/reviews/.metaproject"))).toBe(false);
    expect(existsSync(file(".metaproject/reviews-stray-2026-12-16/reviews/x"))).toBe(true);
    expect(existsSync(file(".metaproject/data/review-active/sessions", `${S1}.json`))).toBe(false);
    expect(existsSync(file(".metaproject/data/review-active/sessions", `${S2}.released.json`))).toBe(true);
    expect(readFileSync(reviewStatePath(project, ID), "utf8")).toBe(reviewJson);
    expect(readFileSync(file(".metaproject/reviews/pkg-r6/manifest.json"), "utf8")).toBe(manifest);
    expect(readFileSync(file(".metaproject/reviews/pkg-r6/round.json"), "utf8")).toBe(round);
    // `pr/` holds the review.json records (reviewStatePath), not a package: no package was added or removed.
    expect(readdirSync(file(".metaproject/reviews")).filter((name) => name !== "pr").sort()).toEqual(["pkg-r6"]);

    const after = await diagnoseReview(input);
    expect(after.attempts.find((a) => a.id === ATTEMPT_CANCELLING)).toMatchObject({ state: "partial", phase: "Session review paused" });
    expect(after.attempts.find((a) => a.id === ATTEMPT_PAUSED)).toMatchObject({ state: "partial", round: 7 });
    expect(after.findings.map((f) => f.code).sort()).toEqual(["round-number-drift", "round-package-unusable", "session-released-unbound", "state-disagree"]);
  });

  test("without --repair nothing is written", async () => {
    await seed9409();
    const database = path.join(deskRunRoot(), "runs.sqlite");
    const bytes = readFileSync(database);
    await diagnoseReview(input);
    expect(readFileSync(database).equals(bytes)).toBe(true);
    expect(existsSync(file(".metaproject/reviews/.metaproject"))).toBe(true);
    expect(existsSync(file(".metaproject/data/review-active/sessions", `${S1}.json`))).toBe(true);
  });

  test("a second stray directory does not overwrite the first aside", async () => {
    await seed9409();
    mkdirSync(file(".metaproject/flows/f1/reviews/.metaproject"), { recursive: true });
    const repairs = await repairReview(input, await diagnoseReview(input));
    expect(repairs.filter((r) => r.kind === "move-stray")).toHaveLength(2);
    expect(existsSync(file(".metaproject/reviews-stray-2026-12-16"))).toBe(true);
    expect(existsSync(file(".metaproject/reviews-stray-2026-12-16-2"))).toBe(true);
  });

  test("the Desktop row is compared by its details.prRound, not by the store's own round column", async () => {
    // The package exists before the round binds it, so review.json records its round.json number as prRound.
    writeJson(file(".metaproject/reviews/pkg-r6/manifest.json"), { reviewId: "pkg-r6", status: "open", target: { ref: URL, head: sha("b") } });
    writeJson(file(".metaproject/reviews/pkg-r6/round.json"), { v: 1, round: 6 });
    await openReviewRound(project, { pr: { ...PR, repositoryId: "gid" }, viewer: "alice", baseSha: sha("a"), headSha: sha("b"), sessionId: S1 });
    await updateReviewRound(project, ID, { package: ".metaproject/reviews/pkg-r6" });
    const store = new DeskRunStore(deskRunRoot());
    store.recordSession(project, key, attempt(ATTEMPT_DONE, "running", "2026-12-01T00:00:00.000Z"), undefined, undefined, 6);
    store.close();
    const db = new Database(path.join(deskRunRoot(), "runs.sqlite"));
    db.run("UPDATE runs SET round=2 WHERE id=?", [ATTEMPT_DONE]);
    db.close();

    const report = await diagnoseReview(input);
    expect(report.reviews[0]?.rounds[0]?.prRound).toBe(6);
    expect(report.attempts).toMatchObject([{ id: ATTEMPT_DONE, round: 2, prRound: 6 }]);
    expect(report.findings.map((f) => f.code)).not.toContain("round-number-drift");
    expect(renderDoctor(report)).toContain("round 2 (PR round 6)");

    // A row whose prRound disagrees is drift, named by its prRound.
    const again = new Database(path.join(deskRunRoot(), "runs.sqlite"));
    again.run("UPDATE runs SET details=json_set(details, '$.prRound', 7) WHERE id=?", [ATTEMPT_DONE]);
    again.close();
    const drift = (await diagnoseReview(input)).findings.find((f) => f.code === "round-number-drift");
    expect(drift?.message).toContain("Desktop row prRound 7");
    expect(drift?.message).toContain("package round.json 6");
  });

  test("a ready round's closed package is its normal end, not a finding", async () => {
    const manifest = file(".metaproject/reviews/pkg-r1/manifest.json");
    writeJson(manifest, { reviewId: "pkg-r1", status: "open", target: { ref: URL, head: sha("b") } });
    writeJson(file(".metaproject/reviews/pkg-r1/round.json"), { v: 1, round: 1 });
    await openReviewRound(project, { pr: PR, viewer: "alice", baseSha: sha("a"), headSha: sha("b"), sessionId: S1 });
    await updateReviewRound(project, ID, { package: ".metaproject/reviews/pkg-r1" });
    await updateReviewRound(project, ID, { state: "ready" });
    // The round finished and the package closed behind it.
    writeJson(manifest, { reviewId: "pkg-r1", status: "closed", target: { ref: URL, head: sha("b") } });
    const report = await diagnoseReview(input);
    expect(report.findings.map((f) => f.code)).not.toContain("round-package-unusable");
  });
});

describe("review doctor over every reviewed pull request", () => {
  const all = () => ({ projectRoot: project, now: () => new Date("2026-12-16T09:00:00.000Z") });

  test("one report per pull request with a review.json; the stray directory is the project's, listed once", async () => {
    await seed9409();
    await openReviewRound(project, { pr: PR2, viewer: "alice", baseSha: sha("d"), headSha: sha("e"), sessionId: S3 });
    mkdirSync(file(".metaproject/flows/f1/reviews/.metaproject"), { recursive: true });

    const report = await diagnoseAllReviews(all());
    expect(report.scope).toBe("all");
    expect(report.reports.map((r) => r.pr.number)).toEqual([9409, 9500]);
    expect(report.reports[0]?.findings.map((f) => f.code).sort()).toEqual([
      "attempt-stuck-cancelling", "binding-dangling", "round-number-drift", "round-package-unusable", "session-released-unbound", "state-disagree",
    ]);
    expect(report.reports[1]?.findings).toEqual([]);
    expect(report.findings.map((f) => f.code)).toEqual(["stray-metaproject", "stray-metaproject"]);
    expect(report.findings.map((f) => f.repair?.target).sort()).toEqual([".metaproject/flows/f1/reviews/.metaproject", ".metaproject/reviews/.metaproject"]);
    for (const finding of report.findings) expect(finding.fix).toStartWith("keryx review doctor --repair");
    expect(actionableAll(report).length).toBeGreaterThan(0);

    const text = renderDoctorAll(report);
    expect(text).toContain("pull requests (2)");
    expect(text).toMatch(/Org\/Repo#9409\s+round 1 planning\s+4 error · 1 warning · 1 info/);
    expect(text).toMatch(/Org\/Repo#9500\s+round 1 planning\s+no findings/);
    expect(text).toContain("  project");
    expect(text).toContain("2 pull requests, 1 with findings: 6 error · 1 warning · 1 info");
    expect(text.match(/stray-metaproject/g)).toHaveLength(2);
  });

  test("--repair across every pull request moves each stray once and settles what each report offers", async () => {
    await seed9409();
    await openReviewRound(project, { pr: PR2, viewer: "alice", baseSha: sha("d"), headSha: sha("e"), sessionId: S3 });
    const before = await diagnoseAllReviews(all());
    const repairs = await repairAllReviews(all(), before);
    expect(repairs.map((r) => r.kind).sort()).toEqual(["move-stray", "remove-binding", "settle-attempt"]);
    for (const repair of repairs) expect(repair.result).not.toContain("failed");
    expect(existsSync(file(".metaproject/reviews/.metaproject"))).toBe(false);
    const after = await diagnoseAllReviews(all());
    expect(after.findings).toEqual([]);
    expect(after.reports[0]?.findings.map((f) => f.code).sort()).toEqual(["round-number-drift", "round-package-unusable", "session-released-unbound", "state-disagree"]);
  });

  test("an unreadable review.json is a project finding; a project with no review.json has nothing to report", async () => {
    expect((await diagnoseAllReviews(all())).reports).toEqual([]);
    expect(renderDoctorAll(await diagnoseAllReviews(all()))).toContain("(no review.json in this project)");
    expect(actionableAll(await diagnoseAllReviews(all()))).toEqual([]);
    mkdirSync(file(".metaproject/reviews/pr/broken"), { recursive: true });
    writeFileSync(file(".metaproject/reviews/pr/broken/review.json"), "{not json");
    const report = await diagnoseAllReviews(all());
    expect(report.findings.map((f) => [f.code, f.severity])).toEqual([["review-json-unreadable", "warning"]]);
  });

  test("severity counts read as a short line", () => {
    expect(severityCounts([])).toBe("no findings");
    expect(severityCounts([
      { code: "a", severity: "info", message: "", fix: "" },
      { code: "b", severity: "error", message: "", fix: "" },
      { code: "c", severity: "error", message: "", fix: "" },
    ])).toBe("2 error · 1 info");
  });
});

// Flow 204 — the review gate (AC5, AC6, AC7 / specification §2, AC-C1..AC-C6).
//
// Every one of the five conditions has a test that FAILS WITHOUT IT: each one is
// exercised from a package that satisfies the other four, so a passing assertion
// names exactly one mechanism. That matters more here than usual, because the
// property under test is "the gate does not pass on absence" — and a suite whose
// fixtures are absent in several ways at once cannot tell which absence was
// caught.
//
// The stale-SHA case is exercised twice: once as a mismatch (the round ran, at
// the wrong commit) and once as an unknown head (nothing said which commit the
// PR is at). They are different failures with different fixes and the gate must
// not collapse them.
import { afterEach, expect, mock, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runOperatorCommand } from "../commands/review-operator";
import { OPERATOR_DECISIONS_FILE, recordPremiseDecision } from "../review/operator-decisions";
import { downgradedPremise, heldFinding, heldPremise, premiseAnswer, premiseAnswerInput } from "../review/premise-fixtures";
import { createFlowService } from "./service";
import {
  EXTERNAL_COMMENT_COVERAGE_REVIEWERS,
  REVIEW_GATE_CONFIG_PATH,
  REVIEW_GATE_SEVERITY_FLOOR_DEFAULT,
  REVIEW_ROUND_CAP,
  blocksAtFloor,
  findingVerdict,
  latestFindingStates,
  parsePremiseStats,
  parseVerificationStats,
  prHeadResolutionRemedy,
  readReviewGateConfig,
  readReviewRounds,
  shaMatches,
  type GateFinding,
  type PrHeadResolution,
} from "./review-gate";
import {
  FIXTURE_PR_HEAD,
  writeCleanReviewPackage,
  writePrCommentFixtureState,
  writeReviewPackage,
  type ReviewFixtureFinding,
} from "./review-fixtures";
import type { FlowService, FlowServiceDeps, FlowState, GateOutcome, TrackerAdapter } from "./types";

const PR_URL = "https://github.com/acme/app/pull/7";
// Shared with the fixtures so the comment record's `collected_sha` and the PR
// head the fake tracker reports cannot drift: condition 4 compares them.
const HEAD = FIXTURE_PR_HEAD;
const STALE = "0f1e2d3c4b5a69788796a5b4c3d2e1f098765432";

// Real `node:fs/promises` exports, snapshotted once so a mock's restore hands
// back the genuine module rather than leaking the break into later tests —
// same discipline `service.test.ts` uses for `./store`/`./review-gate`
// (`realStoreExports`/`realReviewGateExports`), applied here because the two
// reads this file's leak-safety tests target (`readReviewGateConfig`'s
// config read, `readReviewRounds`'s `scope.md` read) both call `readFile`
// from this exact module. Every override below spreads this snapshot and
// replaces `readFile` alone, scoped to one exact path, so `pathExists`
// (which calls `access` from the same module) and every other file these
// tests touch keep using the real implementation.
const realFsExports = { ...(await import("node:fs/promises")) };

let ROOT = "";

/**
 * `detect: false` is the CI runner and the developer with no authenticated
 * `gh`: `githubAdapter.detect()` returns false when `gh` is off `PATH` or
 * `gh auth status` exits non-zero, and then the pull request is never asked
 * anything at all. A test below builds the OTHER shape by hand — the tracker ran and the
 * pull request is not visible (`flow implemented` refuses a PR it cannot see, so
 * that one needs a tracker whose answer changes). They are different facts, and
 * both differ again from a stale comment record. The gate must collapse none of
 * the three.
 */
function fakeTracker(over: { headSha?: string | null; detect?: boolean } = {}): TrackerAdapter {
  return {
    id: "fake",
    detect: async () => over.detect !== false,
    parseRef: () => null,
    fetchIssue: async () => ({ title: "Issue title", body: "body" }),
    prStatus: async () => ({
      exists: true,
      isDraft: true,
      checksGreen: true,
      headSha: over.headSha === undefined ? HEAD : over.headSha,
    }),
    comment: async () => true,
  };
}

function makeDeps(over: Partial<FlowServiceDeps> = {}): FlowServiceDeps {
  return {
    tracker: fakeTracker(),
    healthGate: async () => ({ status: "pass", reasons: [] }),
    now: () => new Date("2026-08-30T10:00:00Z"),
    ...over,
  };
}

async function fresh(): Promise<void> {
  if (ROOT) {
    await rm(ROOT, { recursive: true, force: true });
  }
  ROOT = await mkdtemp(path.join(tmpdir(), "keryx-review-gate-"));
  await mkdir(path.join(ROOT, ".metaproject"), { recursive: true });
}

afterEach(async () => {
  if (ROOT) {
    await rm(ROOT, { recursive: true, force: true });
    ROOT = "";
  }
});

async function writeAc(dir: string, criteria: string[]): Promise<void> {
  await writeFile(
    path.join(ROOT, ".metaproject", "flows", dir, "acceptance-criteria.md"),
    `# Acceptance Criteria\n\n## Criteria\n\n${criteria.map((c, i) => `- AC${i + 1}: ${c}`).join("\n")}\n`,
    "utf8",
  );
}

/**
 * A flow standing at the point where `complete()` runs its gates.
 *
 * The external-comment record is written by default because condition 4 reads
 * the DURABLE record (`.metaproject/reviews/pr-comments/…`) rather than a
 * reviewer name in `manifest.coverage`, which any `--reviewers` value produced.
 * `collectComments: false` is the case where nobody ran the collector at all.
 */
async function driveToGates(
  service: FlowService,
  options: { collectComments?: boolean } = {},
): Promise<{ id: string; dir: string }> {
  const { flow, dir: created } = await service.init({ cwd: ROOT, title: "Review gate subject", owner: "Test Owner" });
  const dir = path.basename(created);
  await writeAc(dir, ["Only criterion"]);
  await service.freeze({ cwd: ROOT, id: flow.id });
  await service.start({ cwd: ROOT, id: flow.id });
  await service.implemented({ cwd: ROOT, id: flow.id, prUrl: PR_URL });
  await service.acConfirm({ cwd: ROOT, id: flow.id, criterion: "AC1" });
  for (const taskId of ["T1", "T2", "T3", "T4"]) {
    await service.taskDone({ cwd: ROOT, id: flow.id, taskId });
  }
  if (options.collectComments !== false) {
    await writePrCommentFixtureState({ cwd: ROOT, prUrl: PR_URL });
  }
  return { id: flow.id, dir };
}

/**
 * One condition's slice of a failing gate detail.
 *
 * Needed because conditions 3 and 4 now describe the same tracker failure, so
 * `gate.detail.toContain(…)` can be satisfied by the wrong condition — which is
 * exactly the confusion these tests exist to pin.
 */
function conditionDetail(gate: GateOutcome, id: string): string {
  const part = gate.detail.split(" | ").find((entry) => entry.includes(`${id} (`));
  if (part === undefined) {
    throw new Error(`no \`${id}\` condition in: ${gate.detail}`);
  }
  return part;
}

function reviewOf(gates: GateOutcome[]): GateOutcome {
  const gate = gates.find((entry) => entry.name === "review");
  if (gate === undefined) {
    throw new Error(`no review gate in: ${gates.map((entry) => entry.name).join(", ")}`);
  }
  return gate;
}

/** A finding that is terminal in the `fixed` sense — SHA plus a matching refutation. */
function fixedFinding(id: string, sha = HEAD): ReviewFixtureFinding {
  return {
    id,
    severity: "major",
    disposition: { state: "acted-on", evidence: `fixed in ${sha}` },
    verification: {
      verdict: "refuted",
      method: "execution",
      evidence: `bun test src/x.test.ts at ${sha}: the assertion no longer fails`,
      verifier: "review-verifier",
    },
  };
}

// --- AC5 condition 1: an ingested round must exist --------------------------

test("AC5/1 — a flow with no review package at all fails the gate", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id } = await driveToGates(service);

  const result = await service.complete({ cwd: ROOT, id });

  expect(result.passed).toBe(false);
  expect(result.flow.status).toBe("in-progress");
  const gate = reviewOf(result.gates);
  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("ingested-round (unobserved)");
  expect(gate.detail).toContain("no managed review package exists");
});

test("AC5/1 — a package missing findings.json is not ingested and cannot be cited", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, omitFindings: true });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("ingested-round (unobserved)");
  expect(gate.detail).toContain("findings.json is missing");
  expect(gate.detail).toContain("cannot be cited");
});

test("AC5/1 — the same flow passes once a clean round is ingested", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });

  const result = await service.complete({ cwd: ROOT, id });

  expect(reviewOf(result.gates).status).toBe("pass");
  expect(result.passed).toBe(true);
  expect(result.flow.status).toBe("done");
});

// --- AC5 condition 2 / AC-C1: non-terminal findings at or above the floor ----

test("AC-C1 — a major finding with no disposition fails, and is named", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [{ id: "F-001", severity: "major", problem: "unchecked index" }],
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("terminal-dispositions (violated)");
  expect(gate.detail).toContain("F-001");
  expect(gate.detail).toContain("no disposition recorded");
  // Never a bare "review gate: fail".
  expect(gate.detail).toContain("of 5 conditions failed");
});

test("AC5/2 — an `info` finding never blocks, whatever its disposition", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [{ id: "F-001", severity: "info", problem: "a naming nit" }],
  });

  expect(reviewOf((await service.complete({ cwd: ROOT, id })).gates).status).toBe("pass");
});

test("AC5/2 — the floor is configurable: `major` lets an undispositioned minor through", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeFile(
    path.join(ROOT, REVIEW_GATE_CONFIG_PATH),
    `${JSON.stringify({ completion: { severity_floor: "major" } }, null, 2)}\n`,
    "utf8",
  );
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [{ id: "F-001", severity: "minor", problem: "a minor thing" }],
  });

  expect(reviewOf((await service.complete({ cwd: ROOT, id })).gates).status).toBe("pass");
});

// --- AC6: "clean" is positive, per finding ----------------------------------

test("AC6 — a finding vanishing from round 2 is NOT evidence it was fixed", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  // Round 1 raises a blocker. Round 2 is silent about it and is otherwise clean.
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    createdAt: "2026-08-29T10:00:00.000Z",
    head: HEAD,
    findings: [
      { id: "F-001", severity: "blocker", problem: "off-by-one in the cap", file: "src/a.ts", dedupe_key: "cap-off-by-one" },
    ],
  });
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-2",
    createdAt: "2026-08-29T12:00:00.000Z",
    head: HEAD,
    findings: [],
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("terminal-dispositions (violated)");
  expect(gate.detail).toContain("F-001");
});

test("AC6 — the same finding clears once round 2 records a disposition with its evidence", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    createdAt: "2026-08-29T10:00:00.000Z",
    head: HEAD,
    findings: [
      { id: "F-001", severity: "blocker", problem: "off-by-one in the cap", file: "src/a.ts", dedupe_key: "cap-off-by-one" },
    ],
  });
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-2",
    createdAt: "2026-08-29T12:00:00.000Z",
    head: HEAD,
    findings: [
      {
        ...fixedFinding("F-001"),
        severity: "blocker",
        problem: "off-by-one in the cap",
        file: "src/a.ts",
        dedupe_key: "cap-off-by-one",
      },
    ],
  });

  expect(reviewOf((await service.complete({ cwd: ROOT, id })).gates).status).toBe("pass");
});

test("AC-C3 — `fixed` without a verifier verdict against the fixing commit is rejected", () => {
  const noVerification: GateFinding = {
    id: "F-1",
    severity: "major",
    disposition: { state: "acted-on", evidence: `fixed in ${HEAD}` },
    round: "round-1",
  };
  expect(findingVerdict(noVerification)).toEqual({
    terminal: false,
    reason: expect.stringContaining("no verifier verdict of `refuted`") as unknown as string,
  });

  const noSha: GateFinding = {
    id: "F-2",
    severity: "major",
    disposition: { state: "acted-on", evidence: "fixed it" },
    verification: { verdict: "refuted", method: "execution", evidence: "test passes" },
    round: "round-1",
  };
  expect(findingVerdict(noSha).terminal).toBe(false);
  expect((findingVerdict(noSha) as { reason: string }).reason).toContain("names no commit SHA");

  // Verified — but against a DIFFERENT tree. The one the specification calls out.
  const wrongSha: GateFinding = {
    id: "F-3",
    severity: "major",
    disposition: { state: "acted-on", evidence: `fixed in ${HEAD}` },
    verification: { verdict: "refuted", method: "execution", evidence: `re-ran at ${STALE}` },
    round: "round-1",
  };
  expect(findingVerdict(wrongSha).terminal).toBe(false);
  expect((findingVerdict(wrongSha) as { reason: string }).reason).toContain("does not cite that commit");

  // The abbreviated form of the same commit is the same commit.
  const abbreviated: GateFinding = {
    id: "F-4",
    severity: "major",
    disposition: { state: "acted-on", evidence: `fixed in ${HEAD.slice(0, 8)}` },
    verification: { verdict: "refuted", method: "execution", evidence: `re-ran at ${HEAD}: gone` },
    round: "round-1",
  };
  expect(findingVerdict(abbreviated)).toEqual({ terminal: true, kind: "fixed" });
});

test("AC6 — `refuted` requires a verifier verdict with a method and evidence", () => {
  const asserted: GateFinding = {
    id: "F-1",
    severity: "major",
    disposition: { state: "dismissed-incorrect", evidence: "it was never real" },
    round: "round-1",
  };
  expect(findingVerdict(asserted).terminal).toBe(false);
  expect((findingVerdict(asserted) as { reason: string }).reason).toContain("no verifier `refuted` verdict");

  const verified: GateFinding = {
    ...asserted,
    verification: { verdict: "refuted", method: "site-check", evidence: "src/a.ts:41 does not exist" },
  };
  expect(findingVerdict(verified)).toEqual({ terminal: true, kind: "refuted" });
});

test("AC-C4 — the orchestrator cannot dismiss on its own authority", () => {
  const orchestratorDismissal: GateFinding = {
    id: "F-1",
    severity: "major",
    disposition: {
      state: "dismissed-out-of-scope",
      evidence: "this belongs to a later flow and was recorded there",
    },
    round: "round-1",
  };
  expect(findingVerdict(orchestratorDismissal).terminal).toBe(false);
  expect((findingVerdict(orchestratorDismissal) as { reason: string }).reason).toContain(
    "no recorded human decision",
  );

  const humanDismissal: GateFinding = {
    ...orchestratorDismissal,
    disposition: {
      state: "dismissed-out-of-scope",
      evidence: "human: aleks — deferred to flow 205, recorded in that package's description",
    },
  };
  expect(findingVerdict(humanDismissal)).toEqual({ terminal: true, kind: "dismissed" });

  // Deferring to a debt issue closes a minor, never a blocker or a major, whoever decided it.
  const deferred = { state: "dismissed-deprioritised", evidence: "human: alice, debt issue #12" };
  for (const severity of ["blocker", "major"]) {
    expect(findingVerdict({ ...humanDismissal, severity, disposition: deferred })).toMatchObject({ terminal: false, reason: expect.stringContaining("cannot be deferred") });
  }
  expect(findingVerdict({ ...humanDismissal, severity: "minor", disposition: deferred })).toEqual({ terminal: true, kind: "dismissed" });
});

test("AC10 — `answered-disagree` is terminal once a reply exists, and never before", () => {
  // The state AC10 REQUIRES: our verifier refuted somebody else's comment, and
  // we still owe them an answer. `findingVerdict` did not know the word, so it
  // fell through to "not a state this build recognises" — permanently
  // non-terminal, failing conditions 2 AND 4 forever. The pipeline writes this
  // state on exactly the path AC10 describes, so the gate refused every flow
  // whose review worked as designed.
  const noReply: GateFinding = {
    id: "F-1",
    severity: "major",
    source: "external",
    disposition: { state: "answered-disagree", evidence: "the verifier could not reproduce it" },
    externalRef: { id: "1", url: `${PR_URL}#discussion_r1` },
    round: "round-1",
  };
  expect(findingVerdict(noReply).terminal).toBe(false);
  expect((findingVerdict(noReply) as { reason: string }).reason).toContain("no reply on the record");

  const replied: GateFinding = {
    ...noReply,
    externalRef: { id: "1", url: `${PR_URL}#discussion_r1`, reply_url: `${PR_URL}#issuecomment-9` },
  };
  expect(findingVerdict(replied)).toEqual({ terminal: true, kind: "answered" });

  // A hand-written record whose evidence names the reply, for packages older
  // than `reply_url`.
  const describedReply: GateFinding = {
    ...noReply,
    disposition: {
      state: "answered-disagree",
      evidence: `replied at ${PR_URL}#issuecomment-9; the verifier could not reproduce it`,
    },
  };
  expect(findingVerdict(describedReply)).toEqual({ terminal: true, kind: "answered" });
});

test("AC10 — an `answered-disagree` external finding with a reply completes the flow", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [
      {
        id: "F-001",
        severity: "major",
        source: "external",
        disposition: {
          state: "answered-disagree",
          evidence: "our verifier could not reproduce it; said so on the thread",
        },
        verification: { verdict: "refuted", method: "execution", evidence: "the cited test passes" },
        external_ref: {
          id: "1",
          author: "someone",
          url: `${PR_URL}#discussion_r1`,
          reply_url: `${PR_URL}#issuecomment-9`,
        },
      },
    ],
  });

  expect(reviewOf((await service.complete({ cwd: ROOT, id })).gates).status).toBe("pass");
});

test("MINOR — an English word is not a commit SHA", () => {
  // `\b[0-9a-f]{7,40}\b` matches `effaced`, `defaced`, `facade`, `deadbeef`.
  // A disposition reading "the debug banner was effaced" and a verification
  // citing the same word therefore satisfied "a commit SHA AND a verifier
  // verdict citing that SHA".
  for (const word of ["effaced", "defaced", "deadbeef", "facade"]) {
    const wordAsSha: GateFinding = {
      id: "F-1",
      severity: "major",
      disposition: { state: "acted-on", evidence: `the debug banner was ${word}` },
      verification: { verdict: "refuted", method: "execution", evidence: `re-ran after it was ${word}` },
      round: "round-1",
    };
    expect(findingVerdict(wordAsSha).terminal).toBe(false);
    expect((findingVerdict(wordAsSha) as { reason: string }).reason).toContain("names no commit SHA");
  }

  // A real abbreviated SHA still works.
  const realSha: GateFinding = {
    id: "F-2",
    severity: "major",
    disposition: { state: "acted-on", evidence: `fixed in ${HEAD.slice(0, 8)}` },
    verification: { verdict: "refuted", method: "execution", evidence: `re-ran at ${HEAD}: gone` },
    round: "round-1",
  };
  expect(findingVerdict(realSha)).toEqual({ terminal: true, kind: "fixed" });
});

test("AC6 — an unrecognised disposition never passes, and neither does an unevidenced one", () => {
  expect(
    findingVerdict({ id: "F", severity: "major", disposition: { state: "resolved", evidence: "x" }, round: "r" })
      .terminal,
  ).toBe(false);
  expect(
    findingVerdict({ id: "F", severity: "major", disposition: { state: "acted-on" }, round: "r" }).terminal,
  ).toBe(false);
  expect(findingVerdict({ id: "F", severity: "major", disposition: { state: "unknown" }, round: "r" }).terminal).toBe(
    false,
  );
});

test("a round that stops being readable does not take its open findings with it", async () => {
  // MAJOR: this used to PASS, and the passing detail NAMED the round it had
  // lost — `1 of 2 round(s) ingested; latest is round-2 (not ingested: round-1)`.
  // `latestFindingStates` filtered to ingested rounds, so truncating round 1's
  // manifest deleted its blocker from the evaluation while `findings.json` sat
  // right there still saying it was open. Absence reading as clean, relocated
  // one level up from the rule this module was built to enforce.
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    createdAt: "2026-08-29T10:00:00.000Z",
    head: HEAD,
    findings: [{ id: "F-001", severity: "blocker", problem: "off-by-one", dedupe_key: "off-by-one" }],
  });
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-2",
    createdAt: "2026-08-29T12:00:00.000Z",
    head: HEAD,
    findings: [],
  });

  const intact = reviewOf((await service.complete({ cwd: ROOT, id })).gates);
  expect(intact.status).toBe("fail");
  expect(intact.detail).toContain("F-001");

  await rm(path.join(ROOT, ".metaproject", "flows", dir, "reviews", "round-1", "manifest.json"));

  // A failed completion returns the flow to `in-progress`, so it has to be
  // walked back up to `implemented` before the gates run again.
  await service.implemented({ cwd: ROOT, id, prUrl: PR_URL });
  const truncated = reviewOf((await service.complete({ cwd: ROOT, id })).gates);
  expect(truncated.status).toBe("fail");
  // Both: the lost round is reported as lost, AND its finding still blocks.
  expect(truncated.detail).toContain("ingested-round (unobserved)");
  expect(truncated.detail).toContain("cannot be read");
  expect(truncated.detail).toContain("F-001");
});

test("an unreadable round fails condition 1 even when everything readable is clean", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-0-abandoned",
    createdAt: "2026-08-29T08:00:00.000Z",
    head: HEAD,
    omitManifest: true,
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("ingested-round (unobserved)");
  expect(gate.detail).toContain("round-0-abandoned");
  expect(gate.detail).toContain("do not complete over it");
});

// T49: `readReviewRounds` reads `manifest.json` and `findings.json` through
// `readJson`, which already swallows every failure into `null` internally --
// but its `scope.md` read sat outside that pattern, guarded only by a
// preceding `pathExists` (a TOCTOU check, not a guarantee) and no `try` of
// its own. Two things pinned here: (1) at the unit level, a `scope.md` read
// failure must not throw out of `readReviewRounds` -- it must degrade to the
// same `verification: null` a genuinely absent `scope.md` already produces,
// never leaking the caught text anywhere in the returned records; (2) at the
// full `complete()` level, that degradation must actually BLOCK the gate
// (`verifier-stats` reads `unobserved` as a failure, per this module's own
// rule 2) rather than let it pass silently, and the gate's `detail` must not
// contain the caught text either.
test("a scope.md read failure (not just a missing file) degrades to no verification stats, and never throws", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { dir } = await driveToGates(service);
  const packageDir = await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });
  const scopePath = path.join(packageDir, "scope.md");
  const secretPath = "/Users/attacker/.ssh/id_rsa";

  mock.module("node:fs/promises", () => ({
    ...realFsExports,
    readFile: (file: unknown, ...rest: unknown[]) => {
      if (typeof file === "string" && path.resolve(file) === path.resolve(scopePath)) {
        return Promise.reject(new Error(`ENOENT: no such file or directory, open '${secretPath}'`));
      }
      return (realFsExports.readFile as (...args: unknown[]) => Promise<unknown>)(file, ...rest);
    },
  }));
  try {
    // Resolves rather than rejects -- the whole point of the fix.
    const rounds = await readReviewRounds(ROOT, dir);

    expect(rounds).toHaveLength(1);
    expect(rounds[0]?.verification).toBeNull();
    // Reading scope.md is orthogonal to manifest/findings readability, so
    // this round is still ingested -- exactly as it would be if scope.md
    // were simply absent (see `writeReviewPackage`'s `omitScope` option and
    // the "AC5/5 — a round with no verification stats is unobserved" test).
    expect(rounds[0]?.ingested).toBe(true);
    const serialized = JSON.stringify(rounds);
    expect(serialized).not.toContain(secretPath);
    expect(serialized).not.toContain("ENOENT");
  } finally {
    mock.module("node:fs/promises", () => realFsExports);
  }
});

test("a scope.md read failure blocks flow completion, and never echoes the caught text", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  const packageDir = await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });
  const scopePath = path.join(packageDir, "scope.md");
  const secretPath = "/Users/attacker/.ssh/id_rsa";

  mock.module("node:fs/promises", () => ({
    ...realFsExports,
    readFile: (file: unknown, ...rest: unknown[]) => {
      if (typeof file === "string" && path.resolve(file) === path.resolve(scopePath)) {
        return Promise.reject(new Error(`ENOENT: no such file or directory, open '${secretPath}'`));
      }
      return (realFsExports.readFile as (...args: unknown[]) => Promise<unknown>)(file, ...rest);
    },
  }));
  try {
    // Resolves rather than rejects -- an escaping exception here would be
    // exactly the "throw past the gate machinery" outcome this task closes.
    const result = await service.complete({ cwd: ROOT, id });
    const gate = reviewOf(result.gates);

    expect(gate.status).toBe("fail");
    expect(gate.detail).not.toContain(secretPath);
    expect(gate.detail).not.toContain("ENOENT");
    expect(gate.detail).toContain("verifier-stats (unobserved)");
    expect(result.passed).toBe(false);
    expect(result.flow.status).toBe("in-progress");
  } finally {
    mock.module("node:fs/promises", () => realFsExports);
  }
});

// --- AC5 condition 3 / AC-C2: the round ran against the PR head -------------

test("AC-C2 — a clean round against a stale SHA fails, and both SHAs are reported", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: STALE, prUrl: PR_URL });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("head-commit (violated)");
  expect(gate.detail).toContain(STALE);
  expect(gate.detail).toContain(HEAD);
  expect(gate.detail).toContain("stale SHA");
});

test("AC-C2 — a round that records NO head is unobserved, not a match", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: null,
    findings: [],
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("head-commit (unobserved)");
  expect(gate.detail).toContain("records no target head commit");
});

test("AC-C2 — a tracker that reports no head SHA is unobserved, not a pass", async () => {
  await fresh();
  const service = createFlowService(makeDeps({ tracker: fakeTracker({ headSha: null }) }));
  const { id, dir } = await driveToGates(service);
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("head-commit (unobserved)");
  expect(gate.detail).toContain("did not report a head SHA");
});

test("AC-C2 — with no tracker, condition 3 offers a remedy IT can act on", async () => {
  // The two conditions share `prHeadResolutionRemedy` so they cannot tell
  // different stories about the same `null`, and that is right for every
  // other state. `no-tracker` is the exception: condition 3 asks a question the
  // LOCAL object database answers, so `--merged <sha>` is its way out and it
  // never reads `FlowServiceDeps.externalCommentsGate`. Sending its reader to
  // that seam is advice about a mechanism this condition does not consult.
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });

  // Same flow on disk, same recorded PR — but nothing wired to ask about it.
  const untracked = createFlowService(makeDeps({ tracker: null }));
  const gate = reviewOf((await untracked.complete({ cwd: ROOT, id })).gates);

  const head = conditionDetail(gate, "head-commit");
  expect(head).toContain("head-commit (unobserved)");
  expect(head).toContain("no tracker is configured");
  expect(head).toContain("complete with `--merged <sha>`");
  expect(head).not.toContain("externalCommentsGate");
  // And condition 4 keeps the seam, because no local commit answers ITS question.
  expect(conditionDetail(gate, "external-comments")).toContain("externalCommentsGate");
});

// --- AC5 condition 4: external comments -------------------------------------

test("AC5/4 — a PR with nothing recorded about comments is unobserved, not clean", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service, { collectComments: false });
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [],
    coverage: [{ reviewer: "review-logic", status: "run", reason: "dispatched" }],
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("external-comments (unobserved)");
  expect(gate.detail).toContain("different facts");
  // The failure names both ways out, so the operator is not left guessing.
  expect(gate.detail).toContain("externalCommentsGate");
  expect(gate.detail).toContain("keryx review comments collect");
});

test("AC5/4 — naming a collector in `manifest.coverage` is NOT a collection", async () => {
  // MAJOR: this used to PASS. `manifest.coverage` is written by
  // `normalizeCoverage` straight from `keryx review ingest --reviewers …`, with
  // status `run` and the reason "selected for managed review package". So
  // `--reviewers pr-comments` completed a flow whose pull request could carry
  // thirty unanswered comments, and the gate said the collection "ran and found
  // nothing". Nothing had run.
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service, { collectComments: false });
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [],
    coverage: EXTERNAL_COMMENT_COVERAGE_REVIEWERS.map((reviewer) => ({
      reviewer,
      status: "run",
      reason: "selected for managed review package",
    })),
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("external-comments (unobserved)");
});

test("AC5/4 — the durable record is what answers the condition, and it can say `unanswered`", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service, { collectComments: false });
  await writePrCommentFixtureState({
    cwd: ROOT,
    prUrl: PR_URL,
    answered: [{ id: "1", author: "alice" }],
    unanswered: [{ id: "2", author: "coderabbitai" }],
  });
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [] });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("external-comments (violated)");
  expect(gate.detail).toContain("coderabbitai");
  // A bot's comment is a comment: the record does not distinguish, and neither
  // does this (AC8).
  expect(gate.detail).not.toContain("alice");
});

test("AC5/4 — a record that exists but collected nothing is unobserved, not clean", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service, { collectComments: false });
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: PR_URL, roundsCollected: 0 });
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [] });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("external-comments (unobserved)");
  expect(gate.detail).toContain("no collection round has run yet");
});

test("AC5/4 — a collection that ran before the comments arrived is stale, not clean", async () => {
  // MAJOR: `rounds_collected > 0` was read as proof the collection was CURRENT,
  // and nothing in the record could date it — `SeenComment` has no timestamp and
  // `comments collect` defaults `--round` to 1, so the counter sat at 1 however
  // many times collection ran. Collect at the start of round 1 against a PR
  // nobody had commented on, let five people comment, never re-collect, and the
  // gate passed with "0 comment(s) collected over 1 round(s), 0 outstanding".
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service, { collectComments: false });
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: PR_URL, collectedSha: STALE });
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [] });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  // `violated`, not `unobserved`: the head RESOLVED and the record is against a
  // different commit. That is a fact we went and got, and it is a different
  // state from "nobody could reach the tracker" — which reports `unobserved`
  // and gets different advice. See the tracker-unavailable tests below.
  expect(gate.detail).toContain("external-comments (violated)");
  expect(gate.detail).toContain("was last collected against");
  expect(gate.detail).toContain(STALE);
  expect(gate.detail).toContain(HEAD);
  expect(gate.detail).not.toContain("could not resolve");
});

test("AC5/4 — a record written before collections were dated is not read as fresh", async () => {
  // The compatibility decision, stated where it can be checked: a missing
  // `collected_sha` means "this cannot be shown to be current", which is exactly
  // what an absent file means. It cannot silently mean fresh.
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service, { collectComments: false });
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: PR_URL, collectedSha: null });
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [] });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  // `violated` for the same reason as the stale case, and established WITHOUT
  // the tracker: an undatable file is undatable however healthy your `gh` is, so
  // the advice must be "re-collect", never "fix your tracker".
  expect(gate.detail).toContain("external-comments (violated)");
  expect(gate.detail).toContain("does not say which commit it was collected against");
  expect(gate.detail).not.toContain("gh auth login");
});

test("AC5/4 — a collection at the PR head passes, and the detail says which commit", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service, { collectComments: false });
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: PR_URL, collectedSha: HEAD, roundsCollected: 2 });
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [] });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("pass");
  expect(gate.detail).toContain("all 5 conditions hold");
});

// --- The three states of condition 4 ----------------------------------------
//
// A fix round closed the freshness hole by refusing every unresolved head, and
// collapsed two facts doing it: "your comment record is stale" and "nobody could
// reach the tracker" came out as the same sentence and the same advice. The
// operator whose `gh` is logged out was told to re-run a collection that was
// already current, and could not tell from the message which of the two he was
// in. These tests pin all three apart.

test("AC5/4 — state 3: a tracker that cannot run is unobserved, and does NOT read as a stale record", async () => {
  await fresh();
  const service = createFlowService(makeDeps({ tracker: fakeTracker({ detect: false }) }));
  const { id, dir } = await driveToGates(service, { collectComments: false });
  // The record is CURRENT — collected at exactly the commit the round ran
  // against. Nothing about it is stale; the only thing missing is a tracker.
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: PR_URL, collectedSha: HEAD });
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [] });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  // Scoped to condition 4's OWN sentence. Condition 3 fails here too and now
  // says something similar, and an assertion the neighbour can satisfy proves
  // nothing about this one.
  const detail = conditionDetail(gate, "external-comments");
  expect(detail).toContain("external-comments (unobserved)");
  // It names the tracker as the thing that failed…
  expect(detail).toContain("could not be reached");
  expect(detail).toContain("gh auth status");
  // …the remedy for THAT, not for a stale collection…
  expect(detail).toContain("gh auth login");
  // …and the operator-level way past the gate, which is not "inject a dependency".
  expect(detail).toContain("require_clean_round");
  expect(detail).toContain("neither shown to be current nor shown to be stale");
  // …and it does not accuse the record of being stale, because it is not.
  expect(gate.detail).not.toContain("was last collected against");
  expect(gate.detail).not.toContain("no longer exists");
});

test("AC5/4 — state 3 vs state 2: the same record passes the moment the tracker answers", async () => {
  // The control for the test above. Identical fixture, identical record; the
  // ONLY difference is whether `detect()` succeeds. If the failure were about
  // the record, this would fail too.
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service, { collectComments: false });
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: PR_URL, collectedSha: HEAD });
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [] });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("pass");
});

test("AC-C2/AC5/4 — conditions 3 and 4 give the SAME reason for the missing head", async () => {
  // They read one resolution now. Before, condition 3 said "the tracker did not
  // report a head SHA — an older `gh`, or an inaccessible PR" about a tracker
  // `detect()` had refused to run, and condition 4 said the record was stale.
  // Two conditions, two wrong stories, one cause.
  await fresh();
  const service = createFlowService(makeDeps({ tracker: fakeTracker({ detect: false }) }));
  const { id, dir } = await driveToGates(service, { collectComments: false });
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: PR_URL, collectedSha: STALE });
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [] });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.detail).toContain("head-commit (unobserved)");
  expect(gate.detail).toContain("external-comments (unobserved)");
  // One phrase, twice — once per condition.
  expect(gate.detail.match(/the tracker could not be reached/g)?.length).toBe(2);
  expect(gate.detail).not.toContain("did not report a head SHA");
  // And with the head unresolved, the record's staleness is NOT asserted, even
  // though this record happens to be stale: nobody looked.
  expect(gate.detail).not.toContain("but the PR head is");
});

test("AC5/4 — a pull request the tracker cannot see is its own state, not a dead tracker", async () => {
  await fresh();
  // Visible when the flow recorded it — `flow implemented` refuses a PR it
  // cannot see — and gone by completion time: the branch was deleted, or this
  // account lost access to the repository.
  let visible = true;
  const service = createFlowService(
    makeDeps({
      tracker: {
        ...fakeTracker(),
        prStatus: async () => ({ exists: visible, isDraft: true, checksGreen: true, headSha: HEAD }),
      },
    }),
  );
  const { id, dir } = await driveToGates(service, { collectComments: false });
  visible = false;
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: PR_URL, collectedSha: HEAD });
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [] });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  const detail = conditionDetail(gate, "external-comments");
  expect(detail).toContain("external-comments (unobserved)");
  expect(detail).toContain("the pull request is not there");
  // The advice points at the PR, not at `gh auth login`.
  expect(detail).toContain(PR_URL);
  expect(gate.detail).not.toContain("gh auth login");
});

test("a pull request whose read failed is said to be unread, not absent, and still blocks", async () => {
  await fresh();
  const cause = "error connecting to api.github.com";
  let failed: { error?: string; missing?: boolean } | undefined;
  const service = createFlowService(
    makeDeps({
      tracker: {
        ...fakeTracker(),
        prStatus: async () =>
          failed === undefined
            ? { exists: true, isDraft: true, checksGreen: true, headSha: HEAD }
            : { exists: false, isDraft: false, checksGreen: null, headSha: null, ...failed },
      },
    }),
  );
  const { id, dir } = await driveToGates(service);
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });

  failed = { error: cause, missing: false };
  const gate = reviewOf((await service.checkComplete({ cwd: ROOT, id })).gates);
  expect(gate.status).toBe("fail");
  for (const condition of ["head-commit", "external-comments"]) {
    const detail = conditionDetail(gate, condition);
    expect(detail).toContain(`${condition} (unobserved)`);
    expect(detail).toContain("the pull request could not be read");
    expect(detail).not.toContain("is not there");
    expect(detail).not.toContain("still exists");
  }
  // The detail is stored in flow.json, so the reader's own words stay out of it.
  expect(gate.detail).not.toContain(cause);

  // With a cause that IS an answer, the pull request is not there.
  failed = { error: "Could not resolve to a PullRequest", missing: true };
  const absent = reviewOf((await service.checkComplete({ cwd: ROOT, id })).gates);
  expect(conditionDetail(absent, "head-commit")).toContain("the pull request is not there");
});

// --- Condition 4 over the pull requests of a flow's lanes --------------------

const LANE_PR = "https://github.com/acme/app/pull/11";
const LANE_HEAD = "c0ffee1234567890c0ffee1234567890c0ffee12";

/** A flow whose own pull request is clean and whose T2 landed through {@link LANE_PR}. `gate` may be asked again: it changes nothing. */
async function withLane(
  over: Partial<FlowServiceDeps> = {},
  delivery: "task-prs" | "single-pr" = "task-prs",
  { lanePr = LANE_PR, flowPr }: { lanePr?: string; flowPr?: null } = {},
) {
  await fresh();
  const asked: string[] = [];
  const service = createFlowService(
    makeDeps({
      tracker: {
        ...fakeTracker(),
        prStatus: async (url) => {
          asked.push(url);
          return { exists: true, isDraft: false, checksGreen: true, headSha: url === lanePr ? LANE_HEAD : HEAD };
        },
      },
      ...over,
    }),
  );
  const { id, dir } = await driveToGates(service);
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });
  const file = path.join(ROOT, ".metaproject", "flows", dir, "flow.json");
  const flow = JSON.parse(await readFile(file, "utf8")) as FlowState;
  flow.delivery = delivery;
  for (const task of flow.tasks) if (task.id === "T2") task.lane = { branch: "feat/x-t2", pr: lanePr };
  if (flowPr === null) flow.pr.url = null;
  await writeFile(file, JSON.stringify(flow), "utf8");
  asked.length = 0;
  return { dir, asked, gate: async () => reviewOf((await service.checkComplete({ cwd: ROOT, id })).gates) };
}

test("lanes — an unanswered comment on a landed lane's pull request fails, naming the task and the pull request", async () => {
  const { gate } = await withLane();
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: LANE_PR, collectedSha: LANE_HEAD, unanswered: [{ id: "5", author: "alice" }] });

  const outcome = await gate();
  expect(outcome.status).toBe("fail");
  const detail = conditionDetail(outcome, "external-comments");
  expect(detail).toContain("external-comments (violated)");
  expect(detail).toContain(`T2 (${LANE_PR}): 1 collected comment(s) have no reply: alice`);
});

test("lanes — a lane nobody collected comments for is unobserved, not clean", async () => {
  const { gate } = await withLane();

  const detail = conditionDetail(await gate(), "external-comments");
  expect(detail).toContain("external-comments (unobserved)");
  expect(detail).toContain(`T2 (${LANE_PR}): the external-comment collection did not run`);
  expect(detail).toContain("--repo acme/app --pr 11");
});

test("lanes — a lane's collection is held against the lane's own head", async () => {
  const { gate } = await withLane();
  // HEAD is the flow pull request's head, and stale for the lane.
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: LANE_PR, collectedSha: HEAD });
  const stale = conditionDetail(await gate(), "external-comments");
  expect(stale).toContain("external-comments (violated)");
  expect(stale).toContain(`but the PR head is ${LANE_HEAD}`);

  await writePrCommentFixtureState({ cwd: ROOT, prUrl: LANE_PR, collectedSha: LANE_HEAD, answered: [{ id: "5" }] });
  expect((await gate()).status).toBe("pass");
});

test("lanes — an injected collector is asked about the lane too", async () => {
  const urls: Array<string | null> = [];
  const { gate } = await withLane({
    externalCommentsGate: async ({ flow }) => {
      urls.push(flow.pr.url);
      return { collected: true, unanswered: flow.pr.url === LANE_PR ? ["c1"] : [] };
    },
  });
  expect(conditionDetail(await gate(), "external-comments")).toContain(`T2 (${LANE_PR})`);
  expect(urls).toEqual([PR_URL, LANE_PR]);
});

test("lanes — a lane's pull request on another host has a comment record of its own", async () => {
  const lanePr = "https://git.example.test/Acme/app/pull/11";
  const { gate } = await withLane({}, "task-prs", { lanePr });
  expect(conditionDetail(await gate(), "external-comments")).toContain("--repo Acme/app --pr 11");
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: lanePr, collectedSha: LANE_HEAD });
  expect((await gate()).status).toBe("pass");
});

test("lanes — a flow without a pull request of its own still answers for its lanes", async () => {
  const { gate } = await withLane({}, "task-prs", { flowPr: null });
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: LANE_PR, collectedSha: LANE_HEAD, unanswered: [{ id: "5", author: "alice" }] });
  expect(conditionDetail(await gate(), "external-comments")).toContain(`T2 (${LANE_PR}): 1 collected comment(s) have no reply: alice`);
});

test("lanes — a tracker that is not available leaves the lane unobserved, and nobody asks it", async () => {
  const asked: string[] = [];
  const tracker = {
    ...fakeTracker(),
    detect: async () => false,
    prStatus: async (url: string) => {
      asked.push(url);
      return { exists: true, isDraft: false, checksGreen: true, headSha: LANE_HEAD };
    },
  };
  const { gate } = await withLane({ tracker });
  asked.length = 0;
  await writePrCommentFixtureState({ cwd: ROOT, prUrl: LANE_PR, collectedSha: LANE_HEAD });
  const outcome = await gate();
  expect(outcome.status).toBe("fail");
  expect(asked).not.toContain(LANE_PR);
});

test("lanes — a collector with no answer for the lane is unobserved, not clean", async () => {
  const { gate } = await withLane({
    externalCommentsGate: async ({ flow }) => (flow.pr.url === LANE_PR ? null : { collected: true, unanswered: [] }),
  });
  const detail = conditionDetail(await gate(), "external-comments");
  expect(detail).toContain("external-comments (unobserved)");
  expect(detail).toContain(`T2 (${LANE_PR})`);
});

test("lanes — a single-pr flow never asks about a lane's pull request", async () => {
  const { gate, asked } = await withLane({}, "single-pr");
  expect((await gate()).status).toBe("pass");
  expect(asked).not.toContain(LANE_PR);
});

test("lanes — the round cap leaves the lanes' rounds out", async () => {
  const { gate, dir } = await withLane();
  const add = async (reviewId: string, ref: string): Promise<void> => {
    const file = path.join(await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId, head: HEAD }), "manifest.json");
    const manifest = JSON.parse(await readFile(file, "utf8"));
    await writeFile(file, JSON.stringify({ ...manifest, target: { ...manifest.target, ref } }), "utf8");
  };
  for (let round = 1; round <= REVIEW_ROUND_CAP; round += 1) await add(`lane-${round}`, LANE_PR);
  // The lane's comments were never collected, so the gate fails and would say the cap is reached.
  const lanesOnly = await gate();
  expect(lanesOnly.status).toBe("fail");
  expect(lanesOnly.detail).not.toContain("round cap");

  // `withLane` wrote one round of the flow's own; these make the cap.
  for (let round = 2; round <= REVIEW_ROUND_CAP; round += 1) await add(`own-${round}`, PR_URL);
  expect((await gate()).detail).toContain(`round cap (${REVIEW_ROUND_CAP}) is reached`);
});

test("AC5/4 — an injected collector reporting an unanswered comment fails the gate", async () => {
  await fresh();
  const service = createFlowService(
    makeDeps({
      externalCommentsGate: async () => ({
        collected: true,
        unanswered: ["https://github.com/acme/app/pull/7#discussion_r1"],
        detail: "3 collected, 1 unanswered",
      }),
    }),
  );
  const { id, dir } = await driveToGates(service);
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("external-comments (violated)");
  expect(gate.detail).toContain("discussion_r1");
});

test("AC5/4 — a collector that did not run is unobserved even when it reports nothing", async () => {
  await fresh();
  const service = createFlowService(
    makeDeps({
      externalCommentsGate: async () => ({ collected: false, unanswered: [], detail: "the PR was unreachable" }),
    }),
  );
  const { id, dir } = await driveToGates(service);
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("external-comments (unobserved)");
  expect(gate.detail).toContain("the PR was unreachable");
});

test("AC5/4 — an external finding that was dispositioned but never replied to fails", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [
      {
        ...fixedFinding("F-001"),
        source: "external",
        external_ref: { id: "1", author: "someone", url: `${PR_URL}#discussion_r1` },
      },
    ],
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("external-comments (violated)");
  expect(gate.detail).toContain("no reply was posted");
});

test("AC5/4 — the same external finding passes once a reply url is recorded", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [
      {
        ...fixedFinding("F-001"),
        source: "external",
        external_ref: { id: "1", author: "someone", url: `${PR_URL}#discussion_r1`, reply_url: `${PR_URL}#r2` },
      },
    ],
  });

  expect(reviewOf((await service.complete({ cwd: ROOT, id })).gates).status).toBe("pass");
});

// --- AC5 condition 5: the verifier ran, and its stats are recorded ----------

test("AC5/5 — a round with no verification stats is unobserved", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [],
    verificationMode: null,
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("verifier-stats (unobserved)");
  expect(gate.detail).toContain("Nothing says whether a verifier ran");
});

test("AC5/5 — `verification_mode: off` is a violation, not an absence", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [],
    verificationMode: "off",
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("verifier-stats (violated)");
  expect(gate.detail).toContain("no finding in it was independently checked");
});

/** Terminal on the strength of a recorded human decision — no verifier claim needed. */
function dismissedByHuman(id: string): ReviewFixtureFinding {
  return {
    id,
    severity: "major",
    disposition: {
      state: "dismissed-wont-fix",
      evidence: "human: aleks — accepted as a known limitation, recorded in the flow package",
    },
  };
}

test("AC5/5 — a round that received no claim while retaining a blocking finding is a violation", async () => {
  // MINOR: the condition refused only `verification_mode: off`, on the ground
  // that no verdict was read — and the identical fact holds for `annotate` with
  // zero claims. `annotate` is the DEFAULT and `--verifications` is optional, so
  // a plain `keryx review ingest --report r.md` produced
  // `verification_mode: annotate, claims_received: 0`, and the gate printed
  // "0 claim(s) received" INSIDE the sentence saying the condition held.
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    // Terminal, so condition 2 passes and this assertion names one mechanism.
    findings: [dismissedByHuman("F-001")],
    verificationMode: "annotate",
    claimsReceived: 0,
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("verifier-stats (violated)");
  expect(gate.detail).toContain("received 0 claims");
  expect(gate.detail).toContain("F-001");
  expect(gate.detail).not.toContain("terminal-dispositions (violated)");
});

test("AC5/5 — a round with nothing at or above the floor to verify still passes on 0 claims", async () => {
  // The bound on the rule: a round that retained nothing blocking has verified
  // everything there was, and failing it would refuse the honest clean round.
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [{ id: "F-001", severity: "info", problem: "a naming nit" }],
    verificationMode: "annotate",
    claimsReceived: 0,
  });

  expect(reviewOf((await service.complete({ cwd: ROOT, id })).gates).status).toBe("pass");
});

test("AC5/5 — a mode line with no claim count is unobserved, not a pass", async () => {
  // The same rule the `verification === null` branch already uses one level up:
  // a record that does not say how much the verifier was given cannot say
  // whether anything was verified.
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  const packageDir = await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [],
    verificationMode: "annotate",
  });
  const scopePath = path.join(packageDir, "scope.md");
  const scope = (await readFile(scopePath, "utf8")).replace(/^claims_received:.*$/m, "");
  await writeFile(scopePath, scope, "utf8");

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain("verifier-stats (unobserved)");
  expect(gate.detail).toContain("no `claims_received:` line");
});

test("AC5/5 — `annotate` satisfies the condition; the verifier ran and said so", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [],
    verificationMode: "annotate",
  });

  expect(reviewOf((await service.complete({ cwd: ROOT, id })).gates).status).toBe("pass");
});

// --- AC7: the round cap and the gate --------------------------------------

test("AC7 — reaching the round cap with the gate unsatisfied never completes", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  for (const round of Array.from({ length: REVIEW_ROUND_CAP }, (_, i) => i + 1)) {
    await writeReviewPackage({
      cwd: ROOT,
      flowDir: dir,
      reviewId: `round-${round}`,
      createdAt: `2026-08-29T1${round}:00:00.000Z`,
      head: HEAD,
        findings: [{ id: "F-001", severity: "blocker", problem: "still open", dedupe_key: "still-open" }],
    });
  }

  const result = await service.complete({ cwd: ROOT, id });

  expect(result.passed).toBe(false);
  expect(result.flow.status).toBe("in-progress");
  const gate = reviewOf(result.gates);
  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain(`round cap (${REVIEW_ROUND_CAP}) is reached with the gate unsatisfied`);
  expect(gate.detail).toContain("the decision is the operator's");
});

async function completeWithRounds(rounds: number) {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  for (const round of Array.from({ length: rounds }, (_, i) => i + 1)) {
    await writeReviewPackage({
      cwd: ROOT,
      flowDir: dir,
      reviewId: `round-${round}`,
      createdAt: `2026-08-29T1${round}:00:00.000Z`,
      head: HEAD,
      findings: [{ id: "F-001", severity: "blocker", problem: "still open", dedupe_key: "still-open" }],
    });
  }
  return reviewOf((await service.complete({ cwd: ROOT, id })).gates);
}

test("AC1 — one round short of the cap, the cap is not reached", async () => {
  const gate = await completeWithRounds(REVIEW_ROUND_CAP - 1);
  expect(gate.status).toBe("fail");
  expect(gate.detail).not.toContain("round cap");
});

test("AC1 — at exactly the cap, the cap is reached and named by the constant", async () => {
  const gate = await completeWithRounds(REVIEW_ROUND_CAP);
  expect(gate.status).toBe("fail");
  expect(gate.detail).toContain(`round cap (${REVIEW_ROUND_CAP}) is reached`);
});

test("AC7 — below the cap the failure is reported without the cap note", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [{ id: "F-001", severity: "blocker", problem: "still open" }],
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(gate.detail).not.toContain("round cap");
});

// --- AC-C6 / opt-in --------------------------------------------------------

test("the gate is opt-in: a package without `gates.review` reports skipped", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);

  const flowPath = path.join(ROOT, ".metaproject", "flows", dir, "flow.json");
  const flow = JSON.parse(await readFile(flowPath, "utf8")) as FlowState;
  delete flow.gates?.review;
  await writeFile(flowPath, `${JSON.stringify(flow, null, 2)}\n`, "utf8");

  const result = await service.complete({ cwd: ROOT, id });

  const gate = reviewOf(result.gates);
  expect(gate.status).toBe("skipped");
  expect(gate.detail).toContain("created before the gate");
  expect(result.passed).toBe(true);
});

test("`flow init` opts every new package into both the task and the review gate", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { flow } = await service.init({ cwd: ROOT, title: "Opt-in check" });
  expect(flow.gates).toEqual({ tasks: true, review: true, owner: true, folderCommitted: true });
});

test("the gate runs where the specification puts it: seventh, after owner", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });

  const result = await service.complete({ cwd: ROOT, id });

  const names = result.gates.map((gate) => gate.name);
  expect(names).toEqual([
    "acceptance-criteria",
    "pull-request",
    // Added by flow 214, between the merge evidence it consumes and the task
    // gate. The relationship this test is named for — review AFTER tasks — is
    // unchanged, and is asserted below rather than left to the reader to
    // recount when the list grows again.
    "base-branch",
    "tasks",
    "owner",
    "folder-committed",
    "review",
    "health",
    // Flow 299: evaluated when the attempt starts, reported last.
    "confirmation",
  ]);
  expect(names.indexOf("review")).toBeGreaterThan(names.indexOf("tasks"));
  expect(names.indexOf("review")).toBeGreaterThan(names.indexOf("owner"));
});

// --- configuration ---------------------------------------------------------

test("`require_clean_round: false` disables the gate VISIBLY, and says what stopped being checked", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id } = await driveToGates(service);
  await writeFile(
    path.join(ROOT, REVIEW_GATE_CONFIG_PATH),
    `${JSON.stringify({ completion: { require_clean_round: false } }, null, 2)}\n`,
    "utf8",
  );

  const result = await service.complete({ cwd: ROOT, id });

  const gate = reviewOf(result.gates);
  expect(gate.status).toBe("skipped");
  expect(gate.detail).toContain("Nothing checked that the last review round came back clean");
});

test("a severity floor of `info` is clamped to `minor` and the clamp is reported", async () => {
  await fresh();
  await writeFile(
    path.join(ROOT, REVIEW_GATE_CONFIG_PATH),
    `${JSON.stringify({ completion: { severity_floor: "info" } }, null, 2)}\n`,
    "utf8",
  );

  const config = await readReviewGateConfig(ROOT);

  expect(config.severityFloor).toBe("minor");
  expect(config.notes.join(" ")).toContain("never blocks");
});

test("a malformed config file falls back to the defaults WITH a note, never silently", async () => {
  await fresh();
  await writeFile(path.join(ROOT, REVIEW_GATE_CONFIG_PATH), "{ not json", "utf8");

  const config = await readReviewGateConfig(ROOT);

  expect(config.severityFloor).toBe("minor");
  expect(config.requireCleanRound).toBe(true);
  expect(config.notes).toHaveLength(1);
  expect(config.notes[0]).toContain("could not be parsed");
});

// T49: the `catch` above wraps BOTH the `readFile` and the `JSON.parse` --
// the malformed-JSON test above exercises only the second half. A `readFile`
// failure (the file vanishes or loses read permission between `pathExists`
// and the read -- `pathExists` is a TOCTOU check, not a guarantee, per this
// module's own header) used to fall into the identical `catch` and
// interpolate `error.message` verbatim, which for a real Node fs error
// embeds the resolved path. `evaluateReviewGate` renders `config.notes` into
// `verdict.detail` on BOTH its pass and fail branches (`[config: ...]`), so
// this reaches the durable, `flow.json`-persisted gate detail on every
// completion, not only a failing one.
test("a config file that fails to read (not just parse) never echoes the caught text into notes", async () => {
  await fresh();
  const configPath = path.join(ROOT, REVIEW_GATE_CONFIG_PATH);
  // Must exist and be valid JSON so `pathExists` reports true and the real
  // race this stands in for (removed, or permission lost, between the check
  // and the read) is isolated to the `readFile` step alone.
  await writeFile(configPath, "{}", "utf8");
  const secretPath = "/Users/attacker/.ssh/id_rsa";

  mock.module("node:fs/promises", () => ({
    ...realFsExports,
    readFile: (file: unknown, ...rest: unknown[]) => {
      if (typeof file === "string" && path.resolve(file) === path.resolve(configPath)) {
        return Promise.reject(new Error(`ENOENT: no such file or directory, open '${secretPath}'`));
      }
      return (realFsExports.readFile as (...args: unknown[]) => Promise<unknown>)(file, ...rest);
    },
  }));
  try {
    const config = await readReviewGateConfig(ROOT);

    expect(config.notes).toHaveLength(1);
    expect(config.notes[0]).not.toContain(secretPath);
    expect(config.notes[0]).not.toContain("ENOENT");
    expect(config.notes[0]).toContain("could not be read");
    // The safe fallback still applies -- a read failure does not silently
    // degrade to something other than the documented default.
    expect(config.severityFloor).toBe(REVIEW_GATE_SEVERITY_FLOOR_DEFAULT);
    expect(config.requireCleanRound).toBe(true);
  } finally {
    mock.module("node:fs/promises", () => realFsExports);
  }
});

// --- units -----------------------------------------------------------------

test("an unrecognised severity ranks as a blocker, so a typo cannot bypass the floor", () => {
  expect(blocksAtFloor("critical", "minor")).toBe(true);
  expect(blocksAtFloor("critical", "blocker")).toBe(true);
  expect(blocksAtFloor("info", "minor")).toBe(false);
  expect(blocksAtFloor("minor", "major")).toBe(false);
  expect(blocksAtFloor("major", "major")).toBe(true);
});

test("shaMatches accepts abbreviations and refuses anything shorter than git prints", () => {
  expect(shaMatches(HEAD, HEAD.slice(0, 7))).toBe(true);
  expect(shaMatches(HEAD.slice(0, 12), HEAD)).toBe(true);
  expect(shaMatches(HEAD, STALE)).toBe(false);
  expect(shaMatches(HEAD, "a1b2c3")).toBe(false);
});

test("parseVerificationStats returns null when no verifier line is present", () => {
  expect(parseVerificationStats("# Review Scope\n\nnothing here\n")).toBeNull();
  expect(parseVerificationStats("verification_mode: filter\nrefuted: 2\n")).toEqual({
    mode: "filter",
    claimsReceived: null,
    claimsApplied: null,
    refuted: 2,
    findingsIn: null,
    findingsRetained: null,
    findingsRemoved: null,
  });
});

test("latestFindingStates takes the newest record of each identity and drops nothing", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    createdAt: "2026-08-29T10:00:00.000Z",
    head: HEAD,
    findings: [
      { id: "F-001", dedupe_key: "shared", problem: "one" },
      { id: "F-002", dedupe_key: "only-in-round-1", problem: "two" },
    ],
  });
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-2",
    createdAt: "2026-08-29T12:00:00.000Z",
    head: HEAD,
    findings: [{ id: "F-009", dedupe_key: "shared", problem: "one, restated" }],
  });

  const rounds = await readReviewRounds(ROOT, dir);
  const states = latestFindingStates(rounds);

  expect(rounds.map((round) => round.reviewId)).toEqual(["round-1", "round-2"]);
  // Two identities: the shared one (latest record wins) and the round-1-only one
  // (carried forward, because vanishing is not a disposition).
  expect(states.map((finding) => finding.id).sort()).toEqual(["F-002", "F-009"]);
  expect(states.find((finding) => finding.id === "F-002")?.round).toBe("round-1");
});

test("only `no-tracker` may differ between the two callers of the remedy helper", () => {
  // The helper is SHARED so conditions 3 and 4 cannot tell different stories
  // about one cause — that was round 2's finding. Round 4 then gave it a `caller`
  // parameter, because for `no-tracker` alone the shared advice named a seam
  // condition 3 never reads. A caller parameter is exactly how a shared guarantee
  // gets eroded later: a mutation branching a SECOND arm left 567 tests green.
  //
  // So the guarantee is asserted directly, over every state, rather than being
  // left to the one asymmetry the fix happened to introduce.
  const url = "https://github.com/o/r/pull/7";
  const states: PrHeadResolution[] = [
    { state: "resolved", sha: "a".repeat(40) },
    { state: "no-pr" },
    { state: "tracker-unavailable" },
    { state: "pr-unreachable" },
    { state: "pr-unread" },
    { state: "head-unreported" },
  ];

  for (const state of states) {
    expect(prHeadResolutionRemedy(state, url, "head-commit")).toBe(
      prHeadResolutionRemedy(state, url, "external-comments"),
    );
  }

  // Non-vacuity: the one sanctioned asymmetry is still there, and is still
  // advice each condition can act on.
  const noTracker: PrHeadResolution = { state: "no-tracker" };
  const forHead = prHeadResolutionRemedy(noTracker, url, "head-commit");
  const forComments = prHeadResolutionRemedy(noTracker, url, "external-comments");
  expect(forHead).not.toBe(forComments);
  expect(forHead).toContain("--merged");
  expect(forComments).toContain("externalCommentsGate");
});

// A clean findings list must not mask outstanding research or lost raw observations.
test("research ledger blocks a clean round and rechecks tampering after closure", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { dir } = await driveToGates(service);
  const packageDir = await writeCleanReviewPackage({ cwd: ROOT, flowDir: dir, head: HEAD, prUrl: PR_URL });
  const manifestPath = path.join(packageDir, "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.artifacts = { ...manifest.artifacts, research: "research.json" };
  await writeFile(manifestPath, JSON.stringify(manifest));
  const researchPath = path.join(packageDir, "research.json");
  const ready = { version: 1, scopeReviewed: true, rawReconciled: true, obligations: [] };
  await writeFile(researchPath, JSON.stringify(ready));
  const clean = await readReviewRounds(ROOT, dir);
  expect(clean.some(round => round.problems.some(p => p.includes("research")))).toBe(false);
  await writeFile(researchPath, JSON.stringify({ ...ready, rawReconciled: false }));
  const dirty = await readReviewRounds(ROOT, dir);
  expect(dirty.some(round => !round.ingested && round.problems.some(p => p.includes("raw observations")))).toBe(true);
  await rm(researchPath);
  const missing = await readReviewRounds(ROOT, dir);
  expect(missing.some(round => !round.ingested && round.problems.some(p => p.includes("unreadable")))).toBe(true);
});

// --- Flow 459: a finding the premise judge held waits for the operator -----------

// The shared held premise (premise-fixtures.ts), on a finding of this suite's round: `round-1#LY-003`.
const HELD_PREMISE = heldPremise({ question: "Should the timeline mirror?" });
/** The shared held finding (premise-fixtures.ts `heldFinding`) under this round's key, typed for writeReviewPackage. */
const roundHeld = (over: Partial<ReviewFixtureFinding> = {}): ReviewFixtureFinding => heldFinding({ global_id: "round-1#LY-003", premise: HELD_PREMISE, ...over }) as ReviewFixtureFinding;

test("flow 459 — a held finding with no operator decision fails the gate, at any severity, and is named", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeFile(path.join(ROOT, REVIEW_GATE_CONFIG_PATH), `${JSON.stringify({ completion: { severity_floor: "major" } }, null, 2)}\n`, "utf8");
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [roundHeld({ severity: "minor" })] });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(conditionDetail(gate, "terminal-dispositions")).toContain("round-1#LY-003");
  expect(conditionDetail(gate, "terminal-dispositions")).toContain("awaiting an operator decision");
});

test("flow 459 — a dismiss decision in the package clears the hold and the gate passes", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  const packageDir = await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [roundHeld()] });
  expect(latestFindingStates(await readReviewRounds(ROOT, dir)).map((finding) => findingVerdict(finding).terminal)).toEqual([false]);

  await recordPremiseDecision(packageDir, premiseAnswerInput(roundHeld(), { finding: "round-1#LY-003" }));

  expect(reviewOf((await service.complete({ cwd: ROOT, id })).gates).status).toBe("pass");
});

test("flow 459 — the decision `keryx review decide-premise` writes clears the hold and the gate passes", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  const packageDir = await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [roundHeld()] });
  expect(latestFindingStates(await readReviewRounds(ROOT, dir)).map((finding) => findingVerdict(finding).terminal)).toEqual([false]);

  const code = await runOperatorCommand(
    "decide-premise",
    ["--package", packageDir, "--finding", "LY-003", "--answer", "dismiss", "--reason", "platforms do not mirror media controls"],
    { isTerminal: () => true, ask: async () => "agreed", cwd: ROOT, log: () => undefined },
  );

  expect(code).toBe(0);
  expect(reviewOf((await service.complete({ cwd: ROOT, id })).gates).status).toBe("pass");
});

test("flow 459 — an uphold decision ends the question but not the finding: it still needs a terminal disposition", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  const packageDir = await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [roundHeld()] });
  await recordPremiseDecision(packageDir, premiseAnswerInput(roundHeld(), { finding: "LY-003", answer: "uphold", reason: "mirror it" }));

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);

  expect(gate.status).toBe("fail");
  expect(conditionDetail(gate, "terminal-dispositions")).toContain("no disposition recorded");
  expect(conditionDetail(gate, "terminal-dispositions")).not.toContain("awaiting an operator decision");
});

test("flow 459 — an answer written onto the finding record is not an operator decision: the hold stays", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [roundHeld({ premise: { ...HELD_PREMISE, operator: { answer: "dismiss", reason: "kept LTR", at: "t", actor: "owner" } } })],
  });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);
  expect(gate.status).toBe("fail");
  expect(conditionDetail(gate, "terminal-dispositions")).toContain("awaiting an operator decision");
});

test("flow 459 — a dismissed-incorrect written onto a held record without a decision still needs the verifier", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [roundHeld({ premise: { ...HELD_PREMISE, operator: { answer: "dismiss", reason: "kept LTR", at: "t", actor: "owner" } }, disposition: { state: "dismissed-incorrect", evidence: "operator owner: kept LTR" } })],
  });

  expect(reviewOf((await service.complete({ cwd: ROOT, id })).gates).status).toBe("fail");
});

test("flow 459 — a dismissed-wont-fix an agent wrote with human-decision wording does not lift the hold (review SEC2-002)", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [roundHeld({ disposition: { state: "dismissed-wont-fix", evidence: "the owner decided in the PR thread: keep LTR" } })] });

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);
  expect(gate.status).toBe("fail");
  expect(conditionDetail(gate, "terminal-dispositions")).toContain("awaiting an operator decision");
});

for (const [first, last] of [["dismiss", "uphold"], ["uphold", "dismiss"]] as const) {
  test(`flow 459 — with ${first} then ${last} on file the gate takes the later one (review testing F-001)`, async () => {
    await fresh();
    const service = createFlowService(makeDeps());
    const { id, dir } = await driveToGates(service);
    const packageDir = await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [roundHeld()] });
    const record = roundHeld();
    await recordPremiseDecision(packageDir, premiseAnswerInput(record, { finding: "round-1#LY-003", answer: first, at: "2026-10-16T12:00:00Z" }));
    await recordPremiseDecision(packageDir, premiseAnswerInput(record, { finding: "round-1#LY-003", answer: last, reason: "changed my mind", at: "2026-10-16T13:00:00Z" }));
    const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);
    if (last === "dismiss") {
      expect(gate.status).toBe("pass");
    } else {
      expect(gate.status).toBe("fail");
      expect(conditionDetail(gate, "terminal-dispositions")).toContain("no disposition recorded");
    }
  });
}

test("flow 459 — a premise-question entry without confirmedVia leaves the finding awaiting", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  const packageDir = await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [roundHeld()] });
  const { confirmedVia: _via, ...unconfirmed } = premiseAnswer(roundHeld(), { finding: "round-1#LY-003" });
  await writeFile(path.join(packageDir, OPERATOR_DECISIONS_FILE), JSON.stringify({ schemaVersion: 1, decisions: [unconfirmed] }), "utf8");

  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);
  expect(gate.status).toBe("fail");
  expect(conditionDetail(gate, "terminal-dispositions")).toContain("awaiting an operator decision");
});

test("flow 459 — a look-alike of the decisions file is a named problem of its package, not an escaping exception (review LG4-002)", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  const packageDir = await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [roundHeld()] });
  await writeFile(path.join(packageDir, "operator-deciſions.json"), "{}", "utf8");

  const [round] = await readReviewRounds(ROOT, dir);
  expect(round?.ingested).toBe(false);
  expect(round?.problems.join("; ")).toContain("operator-deciſions.json");
  const gate = reviewOf((await service.complete({ cwd: ROOT, id })).gates);
  expect(gate.status).toBe("fail");
  expect(conditionDetail(gate, "ingested-round")).toContain("operator-deciſions.json");
});

test("flow 459 — a held finding below the floor is named as blocking, not as at or above the floor", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeFile(path.join(ROOT, REVIEW_GATE_CONFIG_PATH), `${JSON.stringify({ completion: { severity_floor: "major" } }, null, 2)}\n`, "utf8");
  await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [roundHeld({ severity: "minor" })] });

  const detail = conditionDetail(reviewOf((await service.complete({ cwd: ROOT, id })).gates), "terminal-dispositions");
  expect(detail).toContain("blocking finding(s) are not terminal");
  expect(detail).toContain("held by the premise judge at any severity");
});

test("flow 459 — a downgraded finding is not held: its lowered severity is the one the gate applies", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { id, dir } = await driveToGates(service);
  await writeFile(path.join(ROOT, REVIEW_GATE_CONFIG_PATH), `${JSON.stringify({ completion: { severity_floor: "major" } }, null, 2)}\n`, "utf8");
  await writeReviewPackage({
    cwd: ROOT,
    flowDir: dir,
    reviewId: "round-1",
    head: HEAD,
    findings: [roundHeld({ severity: "minor", premise: downgradedPremise("major", "minor") })],
  });

  expect(reviewOf((await service.complete({ cwd: ROOT, id })).gates).status).toBe("pass");
});

test("flow 459 — findingVerdict: awaiting is not terminal, dismissed is, an unheld premise changes nothing", () => {
  const base: GateFinding = { id: "F-1", severity: "major", round: "r1" };
  expect(findingVerdict({ ...base, premise: { verdict: "challenged" } })).toMatchObject({ terminal: false });
  expect(findingVerdict({ ...base, premise: { verdict: "owner-decision" } })).toMatchObject({ terminal: false });
  expect(findingVerdict({ ...base, premise: { verdict: "challenged", hold: "dismissed" } })).toEqual({ terminal: true, kind: "dismissed" });
  expect(findingVerdict({ ...base, premise: { verdict: "challenged", hold: "upheld" } })).toMatchObject({ terminal: false, reason: "no disposition recorded" });
  // A held finding acted on is not waiting for the operator: the ordinary rules apply.
  expect(findingVerdict({ ...base, premise: { verdict: "challenged" }, disposition: { state: "acted-on", evidence: "abc1234" } })).not.toMatchObject({ reason: expect.stringContaining("awaiting an operator decision") });
  // A dismissal in findings.json is agent-writable text, not the operator's answer (review SEC2-002): still awaiting.
  expect(findingVerdict({ ...base, premise: { verdict: "challenged" }, disposition: { state: "dismissed-out-of-scope", evidence: "the owner decided: not in this PR" } })).toMatchObject({ terminal: false, reason: expect.stringContaining("awaiting an operator decision") });
  expect(findingVerdict({ ...base, premise: { verdict: "upheld" } })).toMatchObject({ terminal: false, reason: "no disposition recorded" });
});

test("flow 459 — the premise stats are parsed out of scope.md, and absent when no judge ran", () => {
  const block = ["## Premise check", "", "premise_claims_received: 3", "premise_claims_applied: 2", "premise_claims_rejected: 1", "premise_held: 1"].join("\n");
  expect(parsePremiseStats(block)).toEqual({ claimsReceived: 3, claimsApplied: 2, claimsRejected: 1, held: 1 });
  expect(parsePremiseStats("# Review Scope\n\nverification_mode: annotate\n")).toBeNull();
});

test("flow 459 — a round's premise stats reach the round record", async () => {
  await fresh();
  const service = createFlowService(makeDeps());
  const { dir } = await driveToGates(service);
  const packageDir = await writeReviewPackage({ cwd: ROOT, flowDir: dir, reviewId: "round-1", head: HEAD, findings: [roundHeld()] });
  const scope = await readFile(path.join(packageDir, "scope.md"), "utf8");
  await writeFile(path.join(packageDir, "scope.md"), `${scope}\n## Premise check\n\npremise_claims_received: 1\npremise_claims_applied: 1\npremise_claims_rejected: 0\npremise_held: 1\n`, "utf8");

  const rounds = await readReviewRounds(ROOT, dir);

  expect(rounds[0]?.premise).toEqual({ claimsReceived: 1, claimsApplied: 1, claimsRejected: 0, held: 1 });
  expect(rounds[0]?.findings[0]?.premise?.verdict).toBe("challenged");
});

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CI_SHARDS } from "./ci-test-plan";
import { ARTIFACT_PREFIX, verifyTestedTree, WORKFLOW_PATH, type VerifiedTreeInput } from "./ci-verified-tree";

const SHA = "a".repeat(40);
const BASE = "b".repeat(40);
const HEAD = "c".repeat(40);
const TREE = "d".repeat(40);
const REPO = "owner/repo";
const RUN_ID = 7;

const input: VerifiedTreeInput = { event: "push", ref: "refs/heads/main", repo: REPO, sha: SHA };

const goodRun = {
  id: RUN_ID,
  path: WORKFLOW_PATH,
  event: "pull_request",
  status: "completed",
  conclusion: "success" as string | null,
  run_attempt: 1,
  head_sha: HEAD,
  repository: { id: 1, full_name: REPO },
  head_repository: { id: 1 } as { id: number } | null,
};
const goodArtifact = { name: `${ARTIFACT_PREFIX}${TREE}`, expired: false, workflow_run: { id: RUN_ID, head_sha: HEAD } as object | null };

interface World {
  head?: string;
  tree?: string;
  parents?: string[];
  runs?: unknown;
  artifacts?: unknown;
  gitFails?: boolean;
  apiFailsOn?: string;
}

function verify(world: World = {}, given: Partial<VerifiedTreeInput> = {}) {
  const calls: string[] = [];
  const verdict = verifyTestedTree({ ...input, ...given }, {
    git(args) {
      if (world.gitFails) throw new Error("not a git repository");
      if (args[0] === "rev-list") return [SHA, ...(world.parents ?? [BASE, HEAD])].join(" ");
      return args[1] === "HEAD" ? (world.head ?? SHA) : (world.tree ?? TREE);
    },
    ghApi(apiPath) {
      calls.push(apiPath);
      if (world.apiFailsOn && apiPath.includes(world.apiFailsOn)) throw new Error("HTTP 503");
      if (apiPath.includes("/artifacts?")) {
        // The real API filters by name, so a run that tested another tree returns nothing.
        const own = apiPath.includes(`name=${goodArtifact.name}&`);
        return world.artifacts ?? { total_count: own ? 1 : 0, artifacts: own ? [goodArtifact] : [] };
      }
      return world.runs ?? { total_count: 1, workflow_runs: [goodRun] };
    },
  });
  return { ...verdict, calls };
}

const runs = (...list: object[]) => ({ total_count: list.length, workflow_runs: list });
const artifacts = (...list: object[]) => ({ total_count: list.length, artifacts: list });

test("the one green pull request run of the merged head, with this tree, verifies the push", () => {
  const verdict = verify();
  expect(verdict.verified).toBe(true);
  expect(verdict.calls).toEqual([
    `repos/${REPO}/actions/workflows/ci.yml/runs?head_sha=${HEAD}&event=pull_request&per_page=10`,
    `repos/${REPO}/actions/runs/${RUN_ID}/artifacts?name=${ARTIFACT_PREFIX}${TREE}&per_page=10`,
  ]);
});

describe("everything short of a complete proof runs the suite", () => {
  const refused: Array<[string, World, string, Partial<VerifiedTreeInput>?]> = [
    ["a scheduled run", {}, "not a push to main", { event: "schedule" }],
    ["a manual run", {}, "not a push to main", { event: "workflow_dispatch" }],
    ["a push to another branch", {}, "not a push to main", { ref: "refs/heads/x" }],
    ["a checkout of another commit", { head: BASE }, "not the pushed commit"],
    ["an unreadable tree", { tree: "" }, "could not be read"],
    ["git failing", { gitFails: true }, "lookup failed"],
    ["a direct push or a squash merge", { parents: [BASE] }, "not a merge"],
    ["an octopus merge", { parents: [BASE, HEAD, TREE] }, "not a merge"],
    ["the runs API failing", { apiFailsOn: "/workflows/" }, "HTTP 503"],
    ["the artifacts API failing", { apiFailsOn: "/artifacts?" }, "HTTP 503"],
    ["a runs response of another shape", { runs: { message: "Not Found" } }, "lookup failed"],
    ["an artifacts response of another shape", { artifacts: {} }, "lookup failed"],
    ["no pull request run", { runs: runs() }, "0 pull request runs"],
    ["two runs of the same head", { runs: runs(goodRun, { ...goodRun, id: 8 }) }, "2 pull request runs"],
    ["a run list longer than its page", { runs: { total_count: 2, workflow_runs: [goodRun] } }, "2 pull request runs"],
    ["a run of another workflow", { runs: runs({ ...goodRun, path: ".github/workflows/x.yml" }) }, "not the ci.yml"],
    ["a run of another event", { runs: runs({ ...goodRun, event: "pull_request_target" }) }, "not the ci.yml"],
    ["a run of another head", { runs: runs({ ...goodRun, head_sha: BASE }) }, "not the ci.yml"],
    ["a fork", { runs: runs({ ...goodRun, head_repository: { id: 2 } }) }, "fork"],
    ["a deleted head repository", { runs: runs({ ...goodRun, head_repository: null }) }, "fork"],
    ["a run of another repository", { runs: runs({ ...goodRun, repository: { id: 1, full_name: "other/repo" } }) }, "fork"],
    ["a run still going", { runs: runs({ ...goodRun, status: "in_progress", conclusion: null }) }, "in_progress"],
    ["a failed run", { runs: runs({ ...goodRun, conclusion: "failure" }) }, "failure"],
    ["a cancelled run", { runs: runs({ ...goodRun, conclusion: "cancelled" }) }, "cancelled"],
    ["a re-run", { runs: runs({ ...goodRun, run_attempt: 2 }) }, "2 attempts"],
    ["a run that tested another tree, because main moved", { tree: "e".repeat(40) }, "did not test tree"],
    ["no artifact", { artifacts: artifacts() }, "did not test tree"],
    ["two artifacts", { artifacts: artifacts(goodArtifact, goodArtifact) }, "did not test tree"],
    ["an artifact of another name", { artifacts: artifacts({ ...goodArtifact, name: `${ARTIFACT_PREFIX}${BASE}` }) }, "not its own"],
    ["an expired artifact", { artifacts: artifacts({ ...goodArtifact, expired: true }) }, "expired"],
    ["an artifact of another run", { artifacts: artifacts({ ...goodArtifact, workflow_run: { id: 8, head_sha: HEAD } }) }, "not its own"],
    ["an artifact without a run", { artifacts: artifacts({ ...goodArtifact, workflow_run: null }) }, "not its own"],
  ];
  for (const [name, world, reason, given] of refused) {
    test(name, () => {
      const verdict = verify(world, given);
      expect(verdict.verified).toBe(false);
      expect(verdict.reason).toContain(reason);
    });
  }
});

interface Job {
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, string>;
  strategy?: { matrix?: { part?: string } };
  steps: Array<{ id?: string; if?: string; uses?: string; run?: string; env?: Record<string, string>; with?: Record<string, string>; "continue-on-error"?: boolean }>;
}
const jobs = (Bun.YAML.parse(readFileSync(path.join(import.meta.dir, "..", WORKFLOW_PATH), "utf8")) as { jobs: Record<string, Job> }).jobs;

/** Runs a gate step's own shell, the way Actions does, with the values its `env` would hold. */
function gatePasses(job: string, env: Record<string, string>): boolean {
  const step = jobs[job]!.steps[0]!;
  // Every variable is supplied here, so a renamed one fails instead of reading as empty.
  expect(Object.keys(step.env!).sort()).toEqual(Object.keys(env).sort());
  return Bun.spawnSync(["bash", "-e", "-c", step.run!], { env: { PATH: process.env.PATH ?? "", ...env } }).exitCode === 0;
}

describe("the workflow", () => {
  const others = { CHANGES_RESULT: "success", HUB_WEB_CHANGED: "true", STATIC_RESULT: "success", HUB_WEB_RESULT: "success" };
  const proven = { EVENT: "push", VERIFY_RESULT: "success", VERIFIED: "true" };
  const cases: Array<[string, Record<string, string>, boolean]> = [
    ["AC8 success on a pull request", { AC8_RESULT: "success", EVENT: "pull_request", VERIFY_RESULT: "skipped", VERIFIED: "" }, true],
    ["AC8 success on an unverified push", { AC8_RESULT: "success", EVENT: "push", VERIFY_RESULT: "success", VERIFIED: "false" }, true],
    ["AC8 success when the verify job broke", { AC8_RESULT: "success", EVENT: "push", VERIFY_RESULT: "failure", VERIFIED: "" }, true],
    ["AC8 skipped on a verified push", { AC8_RESULT: "skipped", ...proven }, true],
    ["AC8 skipped without a verdict", { AC8_RESULT: "skipped", ...proven, VERIFIED: "" }, false],
    ["AC8 skipped on an unverified push", { AC8_RESULT: "skipped", ...proven, VERIFIED: "false" }, false],
    ["AC8 skipped when the verify job broke", { AC8_RESULT: "skipped", ...proven, VERIFY_RESULT: "failure" }, false],
    ["AC8 skipped on a pull request", { AC8_RESULT: "skipped", ...proven, EVENT: "pull_request" }, false],
    ["AC8 skipped on the daily run", { AC8_RESULT: "skipped", ...proven, EVENT: "schedule" }, false],
    ["AC8 failed on a verified push", { AC8_RESULT: "failure", ...proven }, false],
    ["AC8 cancelled on a verified push", { AC8_RESULT: "cancelled", ...proven }, false],
  ];
  for (const [name, env, passes] of cases) {
    test(`${name} ${passes ? "passes" : "fails"} both gates`, () => {
      expect(gatePasses("ac8-result", env)).toBe(passes);
      expect(gatePasses("typecheck-and-tests", { ...others, ...env })).toBe(passes);
    });
  }

  test("a verified push still needs every other gate", () => {
    const skipped = { AC8_RESULT: "skipped", ...proven };
    expect(gatePasses("typecheck-and-tests", { ...others, ...skipped, STATIC_RESULT: "failure" })).toBe(false);
    expect(gatePasses("typecheck-and-tests", { ...others, ...skipped, HUB_WEB_RESULT: "failure" })).toBe(false);
  });

  test("AC8 is skipped by a verified push only, and both gates read the verify job", () => {
    expect(jobs["ac8-full-suite"]!.if).toBe(
      "${{ !cancelled() && !(github.event_name == 'push' && needs.verified-tree.result == 'success' && needs.verified-tree.outputs.verified == 'true') }}",
    );
    expect(jobs["verified-tree"]!.if).toBe("${{ github.event_name == 'push' }}");
    expect(jobs["verified-tree"]!.permissions).toEqual({ actions: "read", contents: "read" });
    for (const job of ["ac8-full-suite", "ac8-result", "typecheck-and-tests"]) {
      expect([jobs[job]!.needs].flat()).toContain("verified-tree");
    }
  });

  test("pull requests and pushes run every partition; daily and manual runs stay serial", () => {
    const parts = jobs["ac8-full-suite"]!.strategy!.matrix!.part!;
    const expected = JSON.stringify(Array.from({ length: CI_SHARDS }, (_, index) => String(index + 1)));
    expect(parts).toBe(
      `\${{ fromJSON((github.event_name == 'pull_request' || github.event_name == 'push') && '${expected}' || '["all"]') }}`,
    );
  });

  test("a pull request from this repository records its tree after the gate, under the name the push looks for", () => {
    const [gate, ...rest] = jobs["typecheck-and-tests"]!.steps;
    expect(gate!["continue-on-error"]).toBeUndefined();
    expect(rest.map((step) => step.uses ?? step.id)).toEqual(["tested-tree", "actions/upload-artifact@v4"]);
    expect(rest[1]!.with!.name).toBe(`${ARTIFACT_PREFIX}\${{ steps.tested-tree.outputs.tree }}`);
    expect(rest[0]!.if).toContain("github.event_name == 'pull_request'");
    expect(rest[0]!.if).toContain("github.event.pull_request.head.repo.full_name == github.repository");
    // A lost record costs main one more run; it must not cost the PR its required check.
    expect(rest.every((step) => step["continue-on-error"] === true)).toBe(true);
  });
});

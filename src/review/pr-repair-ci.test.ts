import { expect, test } from "bun:test";
import { readFailedActionsJobs } from "./pr-repair-ci";
import type { OwnedPullRequest } from "./watcher-rebase";

const key = { repo: "team/shop", repositoryId: "R_shop", viewer: "owner" };
const head = "1".repeat(40);
const subject: OwnedPullRequest = {
  checkout: "/fixture", auth: { login: "owner", env: {} }, pull: {
    id: "PR1", state: "OPEN", author: { login: "owner" }, headRefOid: head, baseRefOid: "2".repeat(40), headRefName: "fix",
    baseRefName: "main", mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", headRepository: null,
  },
};
const run = { id: 10, workflow_id: 5, run_number: 3, run_attempt: 2, head_sha: head, status: "queued", conclusion: null,
  repository: { full_name: key.repo, node_id: key.repositoryId } };
const job = { id: 20, run_id: 10, run_attempt: 2, head_sha: head, status: "completed", conclusion: "failure" };
const runsPage = `repos/team/shop/actions/runs?head_sha=${head}&per_page=30`;
const jobsPage = "repos/team/shop/actions/runs/10/attempts/2/jobs?per_page=100";

function transport(responses: Record<string, string>) {
  const calls: string[] = [];
  return { calls, read: async (_cwd: string, args: string[]) => {
    const route = args[0] === "api" ? args[3]! : args.join(" ");
    calls.push(route);
    if (!(route in responses)) throw new Error("Unexpected request: " + route);
    return responses[route]!;
  } };
}

test("only reads logs of completed failures in the newest attempt at this repo and head", async () => {
  const old = { ...run, run_attempt: 1, status: "completed", conclusion: "failure" };
  const gh = transport({
    [runsPage]: JSON.stringify({ workflow_runs: [old, run, { ...old, id: 9, run_number: 2 },
      { ...run, id: 13, workflow_id: 8, head_sha: "3".repeat(40) },
      { ...run, id: 14, workflow_id: 9, repository: { ...run.repository, node_id: "R_other" } }] }),
    [jobsPage]: JSON.stringify({ jobs: [{ ...job, id: 1, status: "queued", conclusion: null },
      { ...job, id: 2, run_attempt: 1 }, { ...job, id: 3, run_id: 6 }, { ...job, id: 4, head_sha: "3".repeat(40) },
      { ...job, id: -2 }, { ...job, id: 7, conclusion: "success" }, job] }),
    "repos/team/shop/actions/jobs/20/logs": "typecheck failed",
  });
  expect(await readFailedActionsJobs(subject, key, gh.read)).toEqual([{ run: 10, job: 20, logs: "typecheck failed" }]);
  expect(gh.calls).toEqual([runsPage, jobsPage, "repos/team/shop/actions/jobs/20/logs"]);
});

test("a successful rerun supersedes the earlier failure and a completed failed run keeps its failed-step logs", async () => {
  const done = { ...run, status: "completed", conclusion: "failure" };
  const route = "run view 15 --attempt 2 --repo team/shop --log-failed";
  const gh = transport({ [runsPage]: JSON.stringify({ workflow_runs: [done, { ...done, run_attempt: 3, conclusion: "success" },
    { ...done, id: 15, workflow_id: 8 }] }), [route]: "failed step\n" });
  expect(await readFailedActionsJobs(subject, key, gh.read)).toEqual([{ run: 15, logs: "failed step" }]);
  expect(gh.calls).toEqual([runsPage, route]);
});

test("caps requests and retained log text when several matrix jobs fail", async () => {
  const gh = transport({ [runsPage]: JSON.stringify({ workflow_runs: [run] }),
    [jobsPage]: JSON.stringify({ jobs: [20, 21, 22].map(id => ({ ...job, id })) }),
    "repos/team/shop/actions/jobs/20/logs": "a".repeat(20_000), "repos/team/shop/actions/jobs/21/logs": "b".repeat(20_000) });
  const evidence = await readFailedActionsJobs(subject, key, gh.read);
  expect(evidence?.map(item => item.logs.length)).toEqual([4_000, 4_000]);
  expect(gh.calls).toHaveLength(4);
});

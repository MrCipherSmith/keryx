import { redactSensitiveText } from "../security/service";
import { boardGh } from "./board-github";
import type { OwnedPullRequest } from "./watcher-rebase";
import type { WatcherKey } from "./watcher-types";

interface Run {
  id: number;
  workflow_id: number;
  run_number: number;
  run_attempt: number;
  head_sha: string;
  status: string;
  conclusion: string | null;
  repository?: { full_name?: string; node_id?: string };
}

interface Job {
  id: number;
  run_id: number;
  run_attempt: number;
  head_sha: string;
  status: string;
  conclusion: string | null;
}

type Evidence = { run: number; job?: number; logs: string };
const positiveId = (value: number) => Number.isSafeInteger(value) && value > 0;
const activeStatuses = new Set(["queued", "in_progress", "waiting", "pending", "requested"]);
const maxWorkflows = 4;
const maxJobs = 2;
const maxLogCharsPerWorkflow = 8_000;

export async function readFailedActionsJobs(subject: OwnedPullRequest, key: WatcherKey, read = boardGh) {
  const { checkout, auth, pull } = subject;
  const repo = key.repo;
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || [".", ".."].includes(repo.split("/")[1]!) ||
      !/^[a-f0-9]{40}$/.test(pull.headRefOid)) return null;
  const api = (resource: string) => read(checkout, ["api", "--hostname", "github.com", `repos/${repo}/actions/${resource}`], auth);
  // GitHub keeps a matrix workflow queued/in progress after one job has failed. Including
  // successful runs also prevents an earlier failure being mistaken for the current attempt.
  const raw = await api(`runs?head_sha=${pull.headRefOid}&per_page=30`);
  const runs = (JSON.parse(raw) as { workflow_runs?: Run[] }).workflow_runs ?? [];
  const latest = new Map<number, Run>();
  for (const run of runs.slice(0, 30)) {
    if (!positiveId(run.id) || !positiveId(run.workflow_id) || !positiveId(run.run_number) || !positiveId(run.run_attempt) ||
        run.repository?.node_id !== key.repositoryId || run.repository.full_name?.toLowerCase() !== repo.toLowerCase() ||
        run.head_sha !== pull.headRefOid) continue;
    const prior = latest.get(run.workflow_id);
    if (!prior || run.run_number > prior.run_number || (run.id === prior.id && run.run_attempt > prior.run_attempt))
      latest.set(run.workflow_id, run);
  }
  const workflows = [...latest.values()];
  // Reserve the first reads for known failures; still-running workflows may contain none.
  const candidates = [
    ...workflows.filter(run => run.status === "completed" && run.conclusion === "failure"),
    ...workflows.filter(run => activeStatuses.has(run.status)),
  ];
  const results = await Promise.allSettled(candidates.slice(0, maxWorkflows).map(async (run): Promise<Evidence[]> => {
    if (run.status === "completed") {
      const logs = await read(checkout, ["run", "view", String(run.id), "--attempt", String(run.run_attempt),
        "--repo", repo, "--log-failed"], auth, 30_000);
      return [{ run: run.id, logs: redactSensitiveText(logs.slice(-maxLogCharsPerWorkflow).trim()) }];
    }
    const listing = await api(`runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`);
    const jobs = (JSON.parse(listing) as { jobs?: Job[] }).jobs ?? [];
    const failed = jobs.slice(0, 100).filter(job => positiveId(job.id) && job.run_id === run.id &&
      job.run_attempt === run.run_attempt && job.head_sha === pull.headRefOid && job.status === "completed" && job.conclusion === "failure"
    ).slice(0, maxJobs);
    const logs = await Promise.allSettled(failed.map(async job => {
      const text = await api(`jobs/${job.id}/logs`);
      return { run: run.id, job: job.id, logs: redactSensitiveText(text.slice(-Math.floor(maxLogCharsPerWorkflow / failed.length)).trim()) };
    }));
    return logs.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
  }));
  const evidence = results.flatMap(result => result.status === "fulfilled" ? result.value.filter(item => item.logs) : []);
  return evidence.length ? evidence : null;
}

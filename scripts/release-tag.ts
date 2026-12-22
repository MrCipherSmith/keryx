#!/usr/bin/env bun
/**
 * Release tag helper (assistant-v2 AV-0.1).
 *
 * A release tag may only be created for a commit whose `main` CI run of
 * `.github/workflows/ci.yml` finished with the `typecheck-and-tests` job green.
 * v0.6.8 was tagged before that check, its release run failed on a flaky test
 * and the tag could not be reused. `release.yml` keeps a tag push as its only
 * trigger, so this helper is the gate in front of that push.
 *
 * A CLI version also needs the live check (AV-1.4, `docs/release/assistant-live-check.md`) recorded in its
 * CHANGELOG section, which `release.yml` publishes as the release notes: who ran it, on which build, the result.
 *
 *   bun scripts/release-tag.ts 0.6.10                 # CLI tag v0.6.10
 *   bun scripts/release-tag.ts 0.6.10 --desktop 0.4.9 # plus desktop-v0.4.9
 *   bun scripts/release-tag.ts --desktop 0.4.9        # desktop only
 *   add --push to push the tags; --sha <sha> to tag a commit other than origin/main
 */
import { spawnSync } from "node:child_process";

export const CI_JOB = "typecheck-and-tests";
export const DEFAULT_REPO = "MrCipherSmith/keryx";
const VERSION_RE = /^\d+\.\d+\.\d+$/;

export interface ReleaseTagOptions {
  version?: string;
  desktop?: string;
  sha?: string;
  push: boolean;
  repo: string;
}

export interface ReleaseTagDeps {
  /** Runs `git <args>` and returns trimmed stdout; throws on a non-zero exit. */
  git(args: string[]): string;
  /** Runs `gh api <path>` and returns the parsed JSON; throws on failure. */
  ghApi(path: string): unknown;
}

export type ReleaseTagResult =
  | { ok: true; sha: string; tags: string[]; message: string }
  | { ok: false; message: string };

interface WorkflowRun {
  id: number;
  html_url: string;
  status: string;
  conclusion: string | null;
  created_at?: string;
  run_attempt?: number;
}

interface WorkflowJob {
  name: string;
  status: string;
  conclusion: string | null;
}

function refuse(message: string): ReleaseTagResult {
  return { ok: false, message: `release-tag: refused. ${message}` };
}

function jsonVersionAt(deps: ReleaseTagDeps, sha: string, path: string): string | undefined {
  try {
    const parsed = JSON.parse(deps.git(["show", `${sha}:${path}`])) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

function checkVersions(deps: ReleaseTagDeps, sha: string, opts: ReleaseTagOptions): string | undefined {
  const wanted: Array<[string, string]> = [];
  if (opts.version) wanted.push(["package.json", opts.version]);
  if (opts.desktop) {
    wanted.push(["apps/desktop/package.json", opts.desktop]);
    wanted.push(["apps/desktop/src-tauri/tauri.conf.json", opts.desktop]);
  }
  for (const [path, expected] of wanted) {
    const actual = jsonVersionAt(deps, sha, path);
    if (actual !== expected) {
      return `${path} at ${sha.slice(0, 12)} has version ${actual ?? "(unreadable)"}, expected ${expected}. Bump it on main first.`;
    }
  }
  return undefined;
}

/** The `## [version]` section of a CHANGELOG, without its heading; undefined when there is none. */
export function changelogSection(changelog: string, version: string): string | undefined {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`## [${version}]`));
  if (start === -1) return undefined;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## ["));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/** A field of the live-check block (`- Run by: …`) with its value; undefined when the line is missing. */
function liveCheckField(block: string, name: string): string | undefined {
  const match = new RegExp(`^- ${name}:[ \\t]*(.*)$`, "m").exec(block);
  return match?.[1]?.trim();
}

/** A value still holding the template's placeholder, or nothing. */
function unfilled(value: string | undefined): boolean {
  return value === undefined || value === "" || /<[^>]*>/.test(value);
}

/**
 * Assistant v2 AV-1.4: the version's CHANGELOG section (the GitHub release notes) carries the live check
 * (`docs/release/assistant-live-check.md`) with who ran it, on which build, and the result. A failed check refuses;
 * a skip names its reason.
 */
export function checkLiveCheck(changelog: string, version: string): string | undefined {
  const where = "docs/release/assistant-live-check.md";
  const section = changelogSection(changelog, version);
  if (section === undefined) return `CHANGELOG.md has no section for [${version}]. Rename [Unreleased] to it on main first.`;
  const heading = section.split("\n").findIndex((line) => line.trim() === "### Live check");
  if (heading === -1) return `CHANGELOG.md [${version}] has no "### Live check" block. Run the checklist in ${where} and record it there.`;
  const block = section.split("\n").slice(heading + 1).join("\n").split(/^### /m)[0]!;
  const runBy = liveCheckField(block, "Run by");
  const build = liveCheckField(block, "Build");
  const result = liveCheckField(block, "Result");
  const missing = [["Run by", runBy], ["Build", build], ["Result", result]].filter(([, value]) => unfilled(value)).map(([name]) => name);
  if (missing.length > 0) return `The live check in CHANGELOG.md [${version}] has no ${missing.join(", ")}. Fill it in (${where}).`;
  if (/^fail/i.test(result!)) return `The live check in CHANGELOG.md [${version}] failed: "${result}". Fix it and run the checklist again.`;
  if (/^skipped/i.test(result!) && !/^skipped:\s*\S.{4,}/i.test(result!)) {
    return `The live check in CHANGELOG.md [${version}] is skipped without a reason. Write "Result: skipped: <why>".`;
  }
  if (!/^(pass|skipped)/i.test(result!)) return `The live check result in CHANGELOG.md [${version}] must start with pass, fail or skipped: "${result}".`;
  return undefined;
}

function latestRun(runs: WorkflowRun[]): WorkflowRun | undefined {
  return [...runs].sort((a, b) => (b.created_at ?? "").localeCompare(a.created_at ?? "") || b.id - a.id)[0];
}

function checkCi(deps: ReleaseTagDeps, sha: string, repo: string): string | undefined {
  const short = sha.slice(0, 12);
  const runsPath = `repos/${repo}/actions/workflows/ci.yml/runs?head_sha=${sha}&event=push&branch=main&per_page=30`;
  const runs = ((deps.ghApi(runsPath) as { workflow_runs?: WorkflowRun[] }).workflow_runs ?? []).filter(Boolean);
  const run = latestRun(runs);
  if (!run) {
    return `No ci.yml run on main exists for ${short}. Wait for the push CI to start, or check that the commit reached main.`;
  }
  const jobsPath = `repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`;
  const jobs = (deps.ghApi(jobsPath) as { jobs?: WorkflowJob[] }).jobs ?? [];
  const job = jobs.find((j) => j.name === CI_JOB);
  if (!job) {
    return `ci.yml run ${run.html_url} for ${short} has no ${CI_JOB} job yet (run status: ${run.status}).`;
  }
  if (job.status !== "completed") {
    return `${CI_JOB} is still ${job.status} for ${short}: ${run.html_url}. Wait for it to finish.`;
  }
  if (job.conclusion !== "success") {
    return `${CI_JOB} concluded ${job.conclusion ?? "unknown"} for ${short}: ${run.html_url}. Fix or rerun it until it is green.`;
  }
  return undefined;
}

export function releaseTag(opts: ReleaseTagOptions, deps: ReleaseTagDeps): ReleaseTagResult {
  if (!opts.version && !opts.desktop) return refuse("Give a version, e.g. 0.6.10, and/or --desktop <x.y.z>.");
  for (const v of [opts.version, opts.desktop]) {
    if (v !== undefined && !VERSION_RE.test(v)) return refuse(`"${v}" is not a x.y.z version.`);
  }

  const mainSha = deps.git(["rev-parse", "origin/main"]);
  const sha = opts.sha ? deps.git(["rev-parse", "--verify", `${opts.sha}^{commit}`]) : mainSha;
  if (opts.sha && sha !== mainSha) {
    try {
      deps.git(["merge-base", "--is-ancestor", sha, "origin/main"]);
    } catch {
      return refuse(`${opts.sha} is not on origin/main.`);
    }
  }
  if (!opts.sha) {
    const head = deps.git(["rev-parse", "HEAD"]);
    if (head !== mainSha) {
      return refuse(`HEAD ${head.slice(0, 12)} is not origin/main ${mainSha.slice(0, 12)}. Check out the current main, or pass --sha.`);
    }
  }

  const versionProblem = checkVersions(deps, sha, opts);
  if (versionProblem) return refuse(versionProblem);
  if (opts.version) {
    let changelog: string;
    try {
      changelog = deps.git(["show", `${sha}:CHANGELOG.md`]);
    } catch {
      return refuse(`CHANGELOG.md is unreadable at ${sha.slice(0, 12)}.`);
    }
    const liveProblem = checkLiveCheck(changelog, opts.version);
    if (liveProblem) return refuse(liveProblem);
  }

  const tags = [
    ...(opts.version ? [`v${opts.version}`] : []),
    ...(opts.desktop ? [`desktop-v${opts.desktop}`] : []),
  ];
  for (const tag of tags) {
    if (deps.git(["tag", "--list", tag])) return refuse(`Tag ${tag} already exists locally.`);
    if (deps.git(["ls-remote", "--tags", "origin", `refs/tags/${tag}`])) {
      return refuse(`Tag ${tag} already exists on origin; a published tag cannot be reused.`);
    }
  }

  const ciProblem = checkCi(deps, sha, opts.repo);
  if (ciProblem) return refuse(ciProblem);

  for (const tag of tags) deps.git(["tag", "-a", tag, "-m", `Release ${tag}`, sha]);
  const pushCmd = `git push origin ${tags.join(" ")}`;
  if (opts.push) deps.git(["push", "origin", ...tags]);
  const message = [
    `release-tag: ${CI_JOB} is green for ${sha.slice(0, 12)}; created ${tags.join(", ")}.`,
    opts.push ? "Pushed." : `Not pushed. To push:\n  ${pushCmd}`,
  ].join("\n");
  return { ok: true, sha, tags, message };
}

export function parseArgs(argv: string[]): ReleaseTagOptions {
  const opts: ReleaseTagOptions = { push: false, repo: DEFAULT_REPO };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--push") opts.push = true;
    else if (arg === "--desktop" || arg === "--sha") {
      const value = argv[++i];
      if (value === undefined) throw new Error(`${arg} needs a value`);
      if (arg === "--desktop") opts.desktop = value;
      else opts.sha = value;
    }
    else if (arg === "--repo") opts.repo = argv[++i] ?? DEFAULT_REPO;
    else if (!arg.startsWith("--") && !opts.version) opts.version = arg;
    else throw new Error(`Unknown argument ${arg}`);
  }
  return opts;
}

function run(cmd: string, args: string[]): string {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")} failed: ${(r.stderr || r.stdout).trim()}`);
  return r.stdout.trim();
}

export function realDeps(): ReleaseTagDeps {
  run("git", ["fetch", "--quiet", "origin", "main"]);
  return {
    git: (args) => run("git", args),
    ghApi: (path) => JSON.parse(run("gh", ["api", path])),
  };
}

if (import.meta.main) {
  try {
    const result = releaseTag(parseArgs(process.argv.slice(2)), realDeps());
    console.log(result.message);
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    console.error(`release-tag: ${(err as Error).message}`);
    process.exit(1);
  }
}

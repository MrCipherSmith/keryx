import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { openReviewRound } from "../review/review-state";
import { doctorPullRequest, reviewDoctorForShell, runDoctor, runReviewDoctor } from "./review-doctor";

const sha = (c: string) => c.repeat(40);
const remote = async () => ["Org/Repo"];

let project: string;
let deskRoot: string;

beforeEach(() => {
  project = mkdtempSync(path.join(tmpdir(), "keryx-review-doctor-cmd-"));
  deskRoot = mkdtempSync(path.join(tmpdir(), "keryx-review-doctor-desk-"));
  mkdirSync(path.join(project, ".metaproject"));
});
afterEach(() => {
  rmSync(project, { recursive: true, force: true });
  rmSync(deskRoot, { recursive: true, force: true });
});

describe("doctorPullRequest", () => {
  test("a URL is taken as it is; a bare number or #number takes the repository from the project's GitHub remote", async () => {
    expect(await doctorPullRequest(project, "https://github.com/Org/Repo/pull/12", remote)).toEqual({ repo: "Org/Repo", number: 12, url: "https://github.com/Org/Repo/pull/12" });
    expect(await doctorPullRequest(project, "9409", remote)).toEqual({ repo: "Org/Repo", number: 9409, url: "https://github.com/Org/Repo/pull/9409" });
    expect(await doctorPullRequest(project, "#9409", remote)).toMatchObject({ number: 9409 });
  });

  test("anything else is refused, and a project with no GitHub remote says so", async () => {
    await expect(doctorPullRequest(project, "not-a-pr", remote)).rejects.toThrow("is not a pull request URL or number");
    await expect(doctorPullRequest(project, "12", async () => [])).rejects.toThrow("no GitHub.com fetch remote");
  });
});

describe("runDoctor", () => {
  test("without a pull request it diagnoses every review.json of the project; with one, that pull request alone", async () => {
    await openReviewRound(project, { pr: { repo: "Org/Repo", number: 7, url: "https://github.com/Org/Repo/pull/7" }, viewer: "alice", baseSha: sha("a"), headSha: sha("b") });
    const all = await runDoctor({ cwd: project, deskRoot });
    expect(all.text).toContain("review doctor: every reviewed pull request");
    expect(all.text).toMatch(/Org\/Repo#7\s+round 1 planning\s+no findings/);
    expect(all.failing).toBe(false);
    const json = JSON.parse((await runDoctor({ cwd: project, deskRoot, json: true })).text) as { scope: string; reports: unknown[] };
    expect(json.scope).toBe("all");
    expect(json.reports).toHaveLength(1);

    const one = await runDoctor({ cwd: project, deskRoot, pr: "7", repositories: remote });
    expect(one.text).toContain("review doctor: Org/Repo#7");
    const missing = await runDoctor({ cwd: project, deskRoot, pr: "8", repositories: remote });
    expect(missing.failing).toBe(true);
    expect(missing.text).toContain("nothing-found");
  });
});

describe("runReviewDoctor exit code", () => {
  test("findings exit 1; --exit-zero keeps the report and exits 0, for runners that read 1 as a failed command", async () => {
    const previousData = process.env.KERYX_DATA_DIR;
    const previousExit = process.exitCode;
    const write = process.stdout.write.bind(process.stdout);
    let printed = "";
    process.env.KERYX_DATA_DIR = deskRoot;
    process.stdout.write = ((chunk: string | Uint8Array) => { printed += String(chunk); return true; }) as typeof process.stdout.write;
    try {
      const args = ["--pr", "https://github.com/Org/Repo/pull/8", "--cwd", project];
      process.exitCode = 0;
      await runReviewDoctor(args);
      expect(process.exitCode).toBe(1);
      expect(printed).toContain("nothing-found");
      printed = "";
      process.exitCode = 0;
      await runReviewDoctor([...args, "--exit-zero"]);
      expect(process.exitCode).toBe(0);
      expect(printed).toContain("nothing-found");
    } finally {
      process.stdout.write = write;
      process.exitCode = previousExit;
      if (previousData === undefined) delete process.env.KERYX_DATA_DIR;
      else process.env.KERYX_DATA_DIR = previousData;
    }
  });
});

describe("/review doctor in the shells", () => {
  test("no argument runs the all-reviews form; a bare number names the pull request", async () => {
    const all = await reviewDoctorForShell(project, "", { deskRoot });
    expect(all).toMatchObject({ ok: true, changed: false });
    expect(all.text).toContain("(no review.json in this project)");
    const one = await reviewDoctorForShell(project, "9409", { deskRoot, repositories: remote });
    expect(one.ok).toBe(true);
    expect(one.text).toContain("review doctor: Org/Repo#9409  (https://github.com/Org/Repo/pull/9409)");
  });

  test("flags pass through; --viewer takes a value that is not the pull request", async () => {
    const result = await reviewDoctorForShell(project, "--viewer alice 9409 --json", { deskRoot, repositories: remote });
    expect(result.ok).toBe(true);
    expect(JSON.parse(result.text)).toMatchObject({ pr: { number: 9409 } });
  });

  test("an unknown flag, two pull requests or a bad target answer the usage, never throw", async () => {
    for (const args of ["--bogus", "1 2", "--pr 1 2"]) {
      const result = await reviewDoctorForShell(project, args, { deskRoot, repositories: remote });
      expect(result.ok, args).toBe(false);
      expect(result.text, args).toContain("/review doctor");
    }
    expect((await reviewDoctorForShell(project, "banana", { deskRoot })).text).toContain("is not a pull request URL or number");
  });
});

// Flow 460 (G, AC6): one quote the locator cannot place used to refuse the whole round, so no round was recorded and the
// next `review plan` found no previous round. Real steps end to end, in a real git repository (hence the e2e tier, apart
// from review-plan.test.ts, whose steps are faked): plan → ingest with an unplaceable quote → fix commit → plan. The
// ambiguous-quote branch is pinned at the ingest level (src/review/ingest-locator-sha.test.ts).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PLAN_FILE, type ReviewPlan } from "./review-plan";
import { reviewCommand } from "./review";
import { DEFAULT_MAX_DISPATCHES } from "../review/estimate";
import { commitFiles, git, initRepo } from "../review/git-fixture.test-helpers";
import { computeReadiness } from "../review/readiness";
import { requiredReviewers } from "../review/coverage";
import { sessionReviewNames } from "../review/completion-gate";
import { renderNext, reviewNext } from "../review/review-next";

/** A child dispatch of `review plan` runs real git in a real repository: a minute is the ceiling, not the expectation. */
const E2E_TIMEOUT_MS = 60_000;

describe("plan → ingest with an unplaceable quote → fix commit → plan", () => {
  const ORIGINAL_CWD = process.cwd();
  const realLog = console.log;
  const realError = console.error;
  const realXdg = process.env.XDG_DATA_HOME;
  let repo = "";

  const source = (fixed: boolean): string =>
    [
      ...Array.from({ length: 12 }, (_, i) => `export const base${i} = ${i};`),
      "export function total(items: number[]): number {",
      fixed ? "  return items.reduce((sum, item) => sum + item, 0);" : "  return items.reduce((sum, item) => sum + item);",
      "}",
      "",
    ].join("\n");
  const finding = (id: string, quote: string) => ({ id, reviewer: "review-logic", severity: "minor", file: "src/a.ts", line: 14, quote, problem: `problem ${id}`, impact: "wrong total", suggested_fix: "seed the reduce", evidence: "read the function", confidence: "high" });

  beforeEach(async () => {
    repo = await mkdtemp(path.join(tmpdir(), "keryx-plan-e2e-"));
    process.env.XDG_DATA_HOME = path.join(repo, ".xdg");
    await mkdir(path.join(repo, ".metaproject"), { recursive: true });
    initRepo(repo);
    commitFiles(repo, { "src/a.ts": Array.from({ length: 12 }, (_, i) => `export const base${i} = ${i};`).join("\n") + "\n" }, "base");
    git(repo, "checkout", "-q", "-b", "feature");
    commitFiles(repo, { "src/a.ts": source(false) }, "add total");
    process.chdir(repo);
    console.log = () => {};
    console.error = () => {};
    process.exitCode = 0;
  });
  afterEach(async () => {
    console.log = realLog;
    console.error = realError;
    process.exitCode = 0;
    process.chdir(ORIGINAL_CWD);
    if (realXdg === undefined) delete process.env.XDG_DATA_HOME;
    else process.env.XDG_DATA_HOME = realXdg;
    await rm(repo, { recursive: true, force: true });
  });

  /** Runs `review plan` and returns the plan of the newest round (the highest round number among packages with a plan). */
  const plan = async (): Promise<ReviewPlan> => {
    await reviewCommand(["plan", "--target", "feature", "--ref", "main", "--json"]);
    expect(process.exitCode ?? 0).toBe(0);
    const reviewsDir = path.join(repo, ".metaproject", "reviews");
    const planned = (await readdir(reviewsDir)).filter((name) => existsSync(path.join(reviewsDir, name, PLAN_FILE)));
    const plans = await Promise.all(planned.map(async (name) => JSON.parse(await readFile(path.join(reviewsDir, name, PLAN_FILE), "utf8")) as ReviewPlan));
    return plans.reduce((newest, candidate) => (candidate.round.number > newest.round.number ? candidate : newest));
  };

  test("a diverged target tip keeps its identity but scopes and slices from the merge base", async () => {
    const head = git(repo, "rev-parse", "HEAD").trim();
    git(repo, "checkout", "-q", "main");
    commitFiles(repo, { "src/base-only.ts": "export const baseOnly = true;\n" }, "advance base");
    const base = git(repo, "rev-parse", "HEAD").trim();
    git(repo, "checkout", "-q", "feature");
    await reviewCommand(["plan", "--target", "feature", "--ref", base, "--head", head, "--json"]);
    expect(process.exitCode ?? 0).toBe(0);
    const reviews = path.join(repo, ".metaproject", "reviews");
    const name = (await readdir(reviews)).find(entry => existsSync(path.join(reviews, entry, PLAN_FILE)))!;
    const dir = path.join(reviews, name);
    expect(JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8")).target.base).toBe(base);
    expect(JSON.parse(await readFile(path.join(dir, PLAN_FILE), "utf8")).target.base).toBe(base);
    const scope = JSON.parse(await readFile(path.join(dir, "scope.json"), "utf8"));
    expect(scope.files).toContain("src/a.ts");
    expect(scope.files).not.toContain("src/base-only.ts");
    const slices = await readdir(path.join(dir, "slices"));
    const diffs = await Promise.all(slices.filter(file => file.endsWith(".diff")).map(file => readFile(path.join(dir, "slices", file), "utf8")));
    expect(diffs.join("\n")).toContain("src/a.ts");
    expect(diffs.join("\n")).not.toContain("src/base-only.ts");
  }, E2E_TIMEOUT_MS);

  // Marks a directory name can hold that the terminal escape shows as text: an emoji's variation selector, the joiners.
  test.each(["\ufe0f", "\u200d", "\u200c"])("under a directory named with %j every printed path and command works when copied", async (mark) => {
    const marked = path.join(path.dirname(repo), `${path.basename(repo)} a${mark}b`);
    await rename(repo, marked);
    repo = marked;
    process.chdir(repo);
    const printed: string[] = [];
    console.log = (...parts: unknown[]) => void printed.push(parts.join(" "));
    const run = async (...args: string[]): Promise<string> => {
      printed.length = 0;
      await reviewCommand(args);
      expect(process.exitCode ?? 0).toBe(0);
      return printed.join("\n");
    };
    const lineOf = (text: string, label: string): string => new RegExp(`^${label}: (.+)$`, "m").exec(text)![1]!;

    const text = await run("plan", "--target", "feature", "--ref", "main");
    const pkg = lineOf(text, "plan");
    expect(existsSync(path.join(pkg, PLAN_FILE))).toBe(true);
    const named = sessionReviewNames(
      [
        { role: "assistant", toolCalls: [{ id: "p", name: "shell_exec", arguments: JSON.stringify({ command: "keryx review plan --target feature --ref main" }) }] },
        { role: "tool", toolCallId: "p", content: text },
      ],
      process.cwd(),
    );
    expect(named.packageDirs).toEqual([path.resolve(pkg)]);

    const next = await run("next", "--package", pkg);
    expect(next).toContain(`keryx review next --package ${pkg}`);
    // A driver is named from the package, the package from here.
    expect(existsSync(path.join(pkg, / driver: (\S+)$/m.exec(next)![1]!))).toBe(true);
    expect(next).toContain(`review_wave: {"package":"${pkg}"`);
    expect(next).not.toContain("\\u");

    const sliced = await run("slice", "--package", pkg, "--ref", "main");
    expect(sliced).not.toContain("\\u");

    await mkdir(path.join(pkg, "raw"), { recursive: true });
    await writeFile(path.join(pkg, "raw/review-logic-w1.txt"), `\`\`\`REVIEW_RESULT\n${JSON.stringify({ status: "DONE", reviewer: "review-logic", slices: ["slice-01"], findings: [] })}\n\`\`\`\n`);
    const consolidated = await run("consolidate", "--package", pkg);
    expect(existsSync(lineOf(consolidated, "findings"))).toBe(true);
    expect(existsSync(lineOf(consolidated, "dispositions"))).toBe(true);
    expect(lineOf(consolidated, "next")).toContain(`ledger build --package ${pkg} --findings ${lineOf(consolidated, "findings")}`);

    const verified = await run("verify-run", "--package", pkg, "--finding", "F-1", "--", "true");
    expect(existsSync(/; saved to (.+)$/m.exec(verified)![1]!)).toBe(true);
    printed.length = 0;
    await reviewCommand(["estimate", "--package", pkg, "--confirm", "--quote", "go ahead"], { isTerminal: () => true });
    expect(existsSync(/ recorded in (.+)$/m.exec(printed.join("\n"))![1]!)).toBe(true);
    expect(existsSync(lineOf(await run("release", path.basename(pkg)), "path"))).toBe(true);
  }, E2E_TIMEOUT_MS);

  test("the printed plan binds the session to its package whatever the shell line changed directory with", async () => {
    const printed: string[] = [];
    console.log = (...parts: unknown[]) => void printed.push(parts.join(" "));
    await reviewCommand(["plan", "--target", "feature", "--ref", "main"]);
    const text = printed.join("\n");
    const pkg = /^plan: (.+)$/m.exec(text)![1]!;
    expect(path.isAbsolute(pkg)).toBe(true);
    for (const cd of ["", "cd ~/x && ", 'cd "$HOME/x" && ', 'cd "$(git rev-parse --show-toplevel)" && ']) {
      const named = sessionReviewNames(
        [
          { role: "assistant", toolCalls: [{ id: "p", name: "shell_exec", arguments: JSON.stringify({ command: `${cd}keryx review plan --target feature --ref main` }) }] },
          { role: "tool", toolCallId: "p", content: text },
        ],
        process.cwd(),
      );
      expect(named.packageDirs).toEqual([pkg]);
    }
  }, E2E_TIMEOUT_MS);

  test("a printed command quotes a package path a shell would split", async () => {
    const recorded = await plan();
    const away = path.join(repo, "my dir;x");
    await mkdir(away);
    const result = await reviewNext({ packageDir: recorded.package });
    expect(renderNext({ ...result, package: path.join(away, "p") }, process.cwd())).toContain("--package 'my dir;x/p'");
    await expect(reviewNext({ packageDir: path.join(away, "p") })).rejects.toThrow(`keryx review slice --package '${path.join(away, "p")}'`);
  }, E2E_TIMEOUT_MS);

  test("a light code-only change dispatches its testing reviewer on the actual diff", async () => {
    for (const role of ["review-logic", "review-testing-practices"]) {
      const installed = path.join(repo, ".metaproject/skills/gdskills/review", role);
      await mkdir(installed, { recursive: true });
      await writeFile(path.join(installed, "SKILL.md"), `# ${role}\n`);
    }
    const recorded = await plan();
    expect(recorded.roster).toContain("review-testing-practices");
    const driver = JSON.parse(await readFile(path.join(recorded.package, "drivers/review-testing-practices-w1.json"), "utf8"));
    expect(driver.slices).toContain("slice-01");
    expect((await readFile(driver.slicePaths[0].path, "utf8"))).toContain("src/a.ts");
    const actualDrivers = (await readdir(path.join(recorded.package, "drivers"))).filter(name => name.endsWith(".json"));
    expect(recorded.dispatches).toBe(actualDrivers.length);
    expect(recorded.slices.new[0]?.roles).toContain("review-testing-practices");
  }, E2E_TIMEOUT_MS);

  test("an external host plans path-gated project reviewers", async () => {
    const matched = "review-project-match";
    const unmatched = "review-project-unmatched";
    for (const [name, gate] of [[matched, "src/**/*.ts"], [unmatched, "unrelated/**"]] as const) {
      const skill = path.join(repo, ".metaproject/project-skills/review", name, "SKILL.md");
      await mkdir(path.dirname(skill), { recursive: true });
      await writeFile(skill, `---\nname: ${name}\ndescription: Review fixture code.\nmetadata:\n  paths: [${gate}]\n---\nReview.`);
    }
    const light = await requiredReviewers(repo, "all", ["src/a.ts"], { depth: "light" });
    expect(light.required).toContain(matched);
    expect(light.required).not.toContain(unmatched);
    await reviewCommand(["plan", "--target", "feature", "--ref", "main", "--host", "other", "--json"]);
    expect(process.exitCode ?? 0).toBe(0);
    const reviews = path.join(repo, ".metaproject", "reviews");
    const name = (await readdir(reviews)).find(entry => existsSync(path.join(reviews, entry, PLAN_FILE)));
    expect(name).toBeDefined();
    const out = path.join(reviews, name!);
    const recorded = JSON.parse(await readFile(path.join(out, PLAN_FILE), "utf8")) as ReviewPlan;
    expect(recorded.roster).toContain(matched);
    expect(recorded.roster).not.toContain(unmatched);
    const driver = JSON.parse(await readFile(path.join(out, "drivers", matched + "-w1.json"), "utf8"));
    expect(driver.definition).toBe(`.metaproject/project-skills/review/${matched}/SKILL.md`);
    expect(driver.slices).toEqual(["slice-01"]);
  }, E2E_TIMEOUT_MS);

  test("the round with the unplaced quote is recorded, and the plan after the fix is a delta round with a fix slice for the finding", async () => {
    const first = await plan();
    expect(first.round.mode).toBe("first");
    // `plan --ref main` starts the round with `--base main`, which the target records: the coverage gate's light recheck
    // diffs against it before any default branch.
    expect(JSON.parse(await readFile(path.join(first.package, "manifest.json"), "utf8")).target.base).toBe("main");
    const firstId = path.basename(first.package);

    const report = ["# Round 1", "", "```json keryx:findings", JSON.stringify([finding("F-1", "  return items.reduce((sum, item) => sum + item);"), finding("F-2", "  return items.total();")]), "```", ""].join("\n");
    await writeFile(path.join(repo, "report.md"), report);
    await writeFile(path.join(repo, "research.json"), JSON.stringify({ version: 1, scopeReviewed: true, rawReconciled: true, obligations: [] }));
    await reviewCommand(["ingest", "--target", "branch", "--ref", "feature", "--review-id", firstId, "--report", "report.md", "--research", "research.json"]);
    expect(process.exitCode ?? 0).toBe(0);
    const recorded = JSON.parse(await readFile(path.join(first.package, "findings.json"), "utf8")) as Array<Record<string, unknown>>;
    const byId = Object.fromEntries(recorded.map((entry) => [entry.id, entry]));
    expect(byId["F-1"]).toMatchObject({ line: 14, locator: { state: "derived" } });
    expect(byId["F-2"]).toMatchObject({ line: null, quote_unlocated: { reason: "absent" } });
    expect(await readFile(path.join(first.package, "scope.md"), "utf8")).toContain("## Quotes not located at the reviewed head");
    expect((await computeReadiness(first.package)).items.find((item) => item.id === "quotes-located")).toMatchObject({ status: "fail" });

    commitFiles(repo, { "src/a.ts": source(true) }, "fix F-1: seed the reduce");

    const second = await plan();
    expect(second.package).not.toBe(first.package);
    expect(second.round).toMatchObject({ number: 2, mode: "delta", previous: firstId });
    const prior = JSON.parse(await readFile(path.join(second.package, "prior_findings.json"), "utf8")) as Array<{ id: string; finding: unknown }>;
    expect(prior.find(entry => entry.id === "F-1")?.finding).toEqual(byId["F-1"]);
    expect(second.round.fixHunks).toBeGreaterThan(0);
    expect(second.slices.fix.length).toBeGreaterThan(0);
    const fix = second.slices.fix.find((slice) => slice.findingIds?.includes("F-1"));
    expect(fix?.files).toContain("src/a.ts");
    expect(fix?.roles).toEqual(expect.arrayContaining(["review-logic", "review-regression"]));
  }, E2E_TIMEOUT_MS);

  /** Round 1 over `source(false)` + 40 unchanged lines, F-1 recorded on the reduce; returns once the round is ingested. */
  const PADDING = `${Array.from({ length: 40 }, (_, i) => `export const pad${i} = ${i};`).join("\n")}\n`;
  const recordRoundOne = async (): Promise<ReviewPlan> => {
    commitFiles(repo, { "src/a.ts": `${source(false)}${PADDING}` }, "pad the module");
    const first = await plan();
    const report = ["# Round 1", "", "```json keryx:findings", JSON.stringify([finding("F-1", "  return items.reduce((sum, item) => sum + item);")]), "```", ""].join("\n");
    await writeFile(path.join(repo, "report.md"), report);
    await writeFile(path.join(repo, "research.json"), JSON.stringify({ version: 1, scopeReviewed: true, rawReconciled: true, obligations: [] }));
    await reviewCommand(["ingest", "--target", "branch", "--ref", "feature", "--review-id", path.basename(first.package), "--report", "report.md", "--research", "research.json"]);
    expect(process.exitCode ?? 0).toBe(0);
    return first;
  };
  /** The driver files `review slice --package` wrote, by role. */
  const driverRolesOf = async (packageDir: string): Promise<{ files: string[]; roles: Set<string> }> => {
    const files = (await readdir(path.join(packageDir, "drivers"))).filter((name) => /-w\d+\.json$/.test(name));
    return { files, roles: new Set(files.map((name) => name.replace(/-w\d+\.json$/, ""))) };
  };

  test("flow 460 L6: a fix of F-1 and an unrelated new function in the same file plan as one fix slice with the fix roster and one new slice with round-1 roles", async () => {
    await recordRoundOne();
    commitFiles(repo, { "src/a.ts": `${source(true)}${PADDING}` }, "fix F-1: seed the reduce");
    // Forty unchanged lines below the fix, in its own commit that names no finding: new code.
    commitFiles(repo, { "src/a.ts": `${source(true)}${PADDING}export function run(cmd: string[]) { return Bun.spawn(cmd); }\n` }, "add a runner");

    const second = await plan();
    expect(second.round).toMatchObject({ number: 2, mode: "delta" });
    expect(second.slices.fix).toHaveLength(1);
    // The fix roster: logic and regression (F-1's author is review-logic) plus the degradation reviewer, which any
    // source-code fix region owes (flow 479); the deep round-1 roster of the file is not owed.
    expect(second.slices.fix[0]).toMatchObject({ files: ["src/a.ts"], findingIds: ["F-1"], roles: ["review-degradation", "review-logic", "review-regression"] });
    // The runner, in the same file, is a new slice routed as in round 1: spawning a process brings security-code.
    const fresh = second.slices.new.filter((slice) => slice.files.includes("src/a.ts"));
    expect(fresh).toHaveLength(1);
    expect(fresh[0]!.roles).toEqual(expect.arrayContaining(["review-logic", "review-security-code"]));
    // The fix slice's roster joins the round; the deep round-1 roster of its file does not.
    expect(second.split?.fix).toMatchObject({ slices: 1, dispatches: 3 });
    expect(second.dispatches).toBeLessThanOrEqual(DEFAULT_MAX_DISPATCHES);
    // The drivers `review slice --package` wrote are exactly the dispatches the plan counts, all for roster roles: the new
    // slice's deep routing names review-backend and review-frontend, which this roster never runs.
    const drivers = await driverRolesOf(second.package);
    expect(drivers.files).toHaveLength(second.dispatches);
    const rosterRoles = new Set([...second.roster, ...second.slices.fix.flatMap((slice) => slice.roles ?? [])]);
    expect([...drivers.roles].filter((role) => !rosterRoles.has(role))).toEqual([]);
  }, E2E_TIMEOUT_MS);

  test("flow 458 M3: a fix whose own line spawns a process keeps review-security-code on the fix slice and in the drivers", async () => {
    await recordRoundOne();
    const spawning = source(true).replace("  return items.reduce((sum, item) => sum + item, 0);", "  return Bun.spawnSync([\"true\"]).exitCode + items.reduce((sum, item) => sum + item, 0);");
    commitFiles(repo, { "src/a.ts": `${spawning}${PADDING}` }, "fix F-1: seed the reduce");

    const second = await plan();
    expect(second.slices.fix).toHaveLength(1);
    // F-1 is a logic finding: the security reviewer is there only because the fix line spawns a process.
    expect(second.slices.fix[0]!.roles).toEqual(expect.arrayContaining(["review-logic", "review-regression", "review-security-code"]));
    const drivers = await driverRolesOf(second.package);
    expect(drivers.roles.has("review-security-code")).toBe(true);
    expect(drivers.files).toHaveLength(second.dispatches);
  }, E2E_TIMEOUT_MS);
});

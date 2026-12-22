import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { assistant, bash, loadSkill, prompt, result, writeTranscript } from "../metrics/skill-runs/test-fixtures";
import { skillsCommand } from "./skills";
import { skillsCostCommand, type SkillsCostDeps } from "./skills-cost";

const SKILL = "review-orchestrator";

let base = "";
let config = "";
let project = "";
let exitCode: typeof process.exitCode;

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "skills-cost-"));
  config = path.join(base, "config");
  project = await mkdtemp(path.join(base, "project-"));
  exitCode = process.exitCode;
  process.exitCode = 0;
});
afterEach(async () => {
  process.exitCode = exitCode ?? 0;
  await rm(base, { recursive: true, force: true });
});

/** Runs `command` and returns what it printed and the exit code it set. */
async function captured(command: () => Promise<void>): Promise<{ out: string; err: string; code: number }> {
  const out: string[] = [];
  const err: string[] = [];
  const log = spyOn(console, "log").mockImplementation((...parts) => void out.push(parts.join(" ")));
  const error = spyOn(console, "error").mockImplementation((...parts) => void err.push(parts.join(" ")));
  try {
    await command();
  } finally {
    log.mockRestore();
    error.mockRestore();
  }
  const code = Number(process.exitCode ?? 0);
  process.exitCode = 0;
  return { out: out.join("\n"), err: err.join("\n"), code };
}

function run(args: string[], deps: SkillsCostDeps = {}): Promise<{ out: string; err: string; code: number }> {
  return captured(() => skillsCostCommand(args, { cwd: project, configDir: config, ...deps }));
}

async function seed(): Promise<void> {
  await writeTranscript(config, project, "s.jsonl", [
    assistant("m1", { write: 1000, output: 10 }, [loadSkill("a", SKILL)]),
    assistant("m2", { read: 2000, output: 10 }, [bash("b", "git status")]),
  ]);
  await writeTranscript(config, project, "s/subagents/agent-1.jsonl", [
    prompt("You are review-logic."),
    assistant("w1", { read: 100, output: 5 }, [{ id: "c", name: "Read" }]),
  ]);
}

async function snapshot(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true });
  return Promise.all(entries.sort().map(async (entry) => `${entry}:${(await stat(path.join(dir, entry))).mtimeMs}`));
}

describe("keryx skills cost", () => {
  test("prints the main table, and one per subagent role with --subagents", async () => {
    await seed();
    const main = await run([SKILL]);
    expect(main.code).toBe(0);
    expect(main.out).toContain("Main session");
    expect(main.out).toContain("runs: 1");
    expect(main.out).toMatch(/git status\s+1\.0\s+[\d.]+%\s+code/);
    expect(main.out).not.toContain("Subagent role");

    const all = await run([SKILL, "--subagents"]);
    expect(all.out).toContain("Subagent role: review-logic");
  });

  test("--json has a versioned shape", async () => {
    await seed();
    const report = JSON.parse((await run([SKILL, "--subagents", "--json"])).out);
    expect(Object.keys(report)).toEqual(["schemaVersion", "outcome", "skill", "days", "main", "subagents", "skipped", "caveats"]);
    expect(report).toMatchObject({ schemaVersion: 1, outcome: "ok", skill: SKILL, days: 21 });
    const group = ["runs", "medianTurns", "medianContext", "spend", "carried", "removableTurnsPerRun", "steps"];
    expect(Object.keys(report.main)).toEqual(group);
    expect(Object.keys(report.subagents[0])).toEqual(["role", ...group]);
    expect(Object.keys(report.main.steps[0])).toEqual([
      "step",
      "verdict",
      "turnsPerRun",
      "share",
      "removableTurnsPerRun",
      "resultCarryCostPerRun",
    ]);
    expect(Object.keys(report.skipped)).toEqual([
      "damagedLines",
      "unreadableFiles",
      "unreadableFolders",
      "runsWithDamagedLines",
      "runsWithoutUsage",
      "runsStillActive",
    ]);
  });

  test("a skill with no runs says so and shows no cost", async () => {
    const text = await run(["flow-orchestrator"]);
    expect(text.out).toContain("No runs of this skill were found");
    expect(text.out).not.toContain("spend:");
    expect(text.code).toBe(0);
    const report = JSON.parse((await run(["flow-orchestrator", "--json"])).out);
    expect(report).toMatchObject({ outcome: "no-runs", main: null });
  });

  test("runs that are all left out are not shown as zero cost, and exit 2", async () => {
    await writeTranscript(config, project, "s.jsonl", [assistant("m1", undefined, [loadSkill("a", SKILL)])]);
    const text = await run([SKILL]);
    expect(text.out).toContain("No usable main-session runs: 1 left out");
    expect(text.out).toContain("without usage 1");
    expect(text.out).not.toContain("spend:");
    expect(text.code).toBe(2);
  });

  test("damaged and unreadable data with no usable run is not reported as no runs", async () => {
    const file = await writeTranscript(config, project, "bad.jsonl", ["{broken"]);
    await symlink(path.join(base, "gone"), path.join(path.dirname(file), "gone.jsonl"));
    // A file where the subagent folder should be cannot be listed.
    await mkdir(path.join(path.dirname(file), "bad"));
    await writeFile(path.join(path.dirname(file), "bad", "subagents"), "x");

    const text = await run([SKILL]);
    expect(text.out).toContain("some transcripts could not be read");
    expect(text.out).toContain("damaged lines 1, unreadable files 1, unreadable folders 1");
    expect(text.out).not.toContain("No runs of this skill were found");
    expect(text.code).toBe(2);

    const json = await run([SKILL, "--json"]);
    expect(JSON.parse(json.out)).toMatchObject({ outcome: "no-usable-runs", main: null });
    expect(json.code).toBe(2);
  });

  test("a running session is named in the output", async () => {
    const file = await writeTranscript(config, project, "s.jsonl", [assistant("m1", { read: 1 }, [loadSkill("a", SKILL)])]);
    const now = new Date();
    await utimes(file, now, now);
    const text = await run([SKILL]);
    expect(text.out).toContain("still running 1");
    expect(text.out).toContain("left out as still running");
    expect(text.code).toBe(2);
  });

  test("--days takes the sessions changed in that many days, in either spelling", async () => {
    const now = Date.now();
    const file = await writeTranscript(config, project, "s.jsonl", [assistant("m1", { read: 1 }, [loadSkill("a", SKILL)])]);
    const changed = new Date(now - 6 * 86_400_000);
    await utimes(file, changed, changed);
    for (const args of [["--days", "7"], ["--days=7"]]) {
      const report = JSON.parse((await run([SKILL, "--json", ...args], { now })).out);
      expect(report).toMatchObject({ days: 7, outcome: "ok" });
    }
    const later = JSON.parse((await run([SKILL, "--json", "--days", "7"], { now: now + 2 * 86_400_000 })).out);
    expect(later).toMatchObject({ outcome: "no-runs" });
  });

  test("a scan that fails prints the kind of failure only, and exits 2", async () => {
    const deps: SkillsCostDeps = {
      get now(): number {
        throw Object.assign(new Error("/private/path"), { code: "EACCES" });
      },
    };
    const { err, out, code } = await captured(() => skillsCostCommand([SKILL], deps));
    expect(err).toContain("could not be scanned (EACCES)");
    expect(err).not.toContain("/private/path");
    expect(out).toBe("");
    expect(code).toBe(2);
  });

  test("writes nothing", async () => {
    await seed();
    const before = await snapshot(base);
    await run([SKILL, "--subagents"]);
    await run([SKILL, "--json"]);
    expect(await snapshot(base)).toEqual(before);
  });

  test.each([
    [[SKILL, "--dayz", "3"], "Unknown option"],
    [[SKILL, "--days"], "--days requires a value"],
    [[SKILL, "--days", "0"], "whole number"],
    [[SKILL, "--days=soon"], "whole number"],
    [[SKILL, "--json=1"], "does not take a value"],
    [["no-such-skill"], "not a bundled skill"],
    [[], "Usage:"],
    [[SKILL, "extra"], "Usage:"],
  ])("refuses %p", async (args, message) => {
    const { err, out, code } = await run(args);
    expect(err).toContain(message);
    expect(out).toBe("");
    expect(code).toBe(1);
  });

  test("is reached through `keryx skills`, which hands on the arguments", async () => {
    const { err, code } = await captured(() => skillsCommand(["cost", "no-such-skill"]));
    expect(err).toContain("not a bundled skill");
    expect(code).toBe(1);
  });
});

describe("nothing from a transcript reaches the output", () => {
  test("prompts, file contents, command arguments, paths and private names stay out", async () => {
    const marker = (where: string) => `ZZMARK${where}`;
    const lines = [
      prompt(`${marker("PROMPT")} please`),
      assistant("m1", { write: 1000, output: 10 }, [
        { id: "s", name: "Skill", input: { skill: SKILL, args: marker("SKILLARG") } },
        { id: "r", name: "Read", input: { file_path: `/home/${marker("PATH")}/notes.md` } },
        bash("b1", `git ${marker("GITSUB")} --x ${marker("ARG")}`),
        bash("b2", `${marker("PROGRAM")} run`),
        bash("b3", `keryx review ${marker("REVIEWSUB")}`),
        bash("b4", `keryx ${marker("GROUP")} x`),
        bash("b5", `gh pr ${marker("GHACTION")}`),
        bash("b6", `/opt/${marker("BINPATH")}/tool`),
        bash("b7", `keryx ctx run -- ${marker("INNER")}`),
        { id: "t", name: marker("TOOL"), input: {} },
        { id: "u", name: `mcp__${marker("MCP")}__go`, input: {} },
        { id: "k", name: "Skill", input: { skill: marker("SKILLNAME") } },
      ]),
      result("r", `${marker("CONTENT")} in a file`),
      `${marker("DAMAGED")} {`,
    ];
    await writeTranscript(config, project, "ok.jsonl", lines.slice(0, -1));
    await writeTranscript(config, project, "bad.jsonl", lines);
    await writeTranscript(config, project, "ok/subagents/agent-1.jsonl", [
      prompt(`You are ${marker("ROLE")}-worker.`),
      assistant("w1", { read: 10 }, [bash("c", `cat ${marker("SUBARG")}`)]),
    ]);
    await writeTranscript(config, project, `ok/subagents/agent-2.jsonl`, [assistant("w2", { read: 10 })]);
    await Bun.write(
      path.join(config, "projects", path.basename(path.dirname(await writeTranscript(config, project, "z.jsonl", []))), "ok/subagents/agent-2.meta.json"),
      JSON.stringify({ agentType: marker("AGENTTYPE"), description: marker("DESCRIPTION") }),
    );

    for (const args of [[SKILL, "--subagents"], [SKILL, "--subagents", "--json"]]) {
      const { out, err } = await run(args);
      expect(out).toContain("sh: other");
      expect(out).toContain("mcp tool");
      expect(out).toContain("other role");
      const printed = `${out}\n${err}`;
      expect(printed).not.toContain("ZZMARK");
      expect(printed).not.toContain(base);
      expect(printed).not.toContain(path.basename(project));
    }
  });
});

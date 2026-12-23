import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, symlink, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClaudeAdapter } from "./claude-transcript";
import { collectSkillCost, type SkillCost } from "./report";
import { assistant, bash, loadSkill, prompt, writeTranscript } from "./test-fixtures";

const ROOT = "/work/proj";
const SKILL = "flow-orchestrator";
const KNOWN = new Set([SKILL, "task-implementer"]);

let config = "";
beforeEach(async () => {
  config = await mkdtemp(path.join(tmpdir(), "skill-runs-report-"));
});
afterEach(async () => {
  await rm(config, { recursive: true, force: true });
});

function cost(subagents = false): Promise<SkillCost> {
  return collectSkillCost({
    adapter: createClaudeAdapter(config),
    projectRoot: ROOT,
    skill: SKILL,
    knownSkills: KNOWN,
    sinceMs: 0,
    subagents,
    now: Date.now(),
  });
}

const GOOD = [
  assistant("m0", { write: 1000, output: 10 }),
  assistant("m1", { read: 5000, output: 10 }, [loadSkill("a", SKILL)]),
  assistant("m2", { input: 7, write: 100, read: 6000, output: 20 }, [bash("b", "git status")]),
];

describe("runs", () => {
  test("starts at the turn that loads the skill and reports exact tokens and carried context", async () => {
    await writeTranscript(config, ROOT, "s.jsonl", GOOD);
    const { main } = await cost();
    expect(main?.runs).toBe(1);
    expect(main?.medianTurns).toBe(2);
    expect(main?.medianContext).toBe((5000 + 6107) / 2);
    expect(main?.spend.input).toBe(7);
    expect(main?.spend.newContext).toBe(125);
    expect(main?.spend.rereadContext).toBeCloseTo(1100);
    expect(main?.spend.output).toBe(150);
    expect(main?.spend.total).toBeCloseTo(1382);
    // 5000 at the load against 1000 at the start of the session, re-read by both turns.
    expect(main?.carried).toEqual({ medianTokens: 4000, rereadCost: 800 });
  });

  test("1-hour cache writes are priced at 2 in the spend, 5-minute ones at 1.25", async () => {
    await writeTranscript(config, ROOT, "s.jsonl", [assistant("m1", { write: 100, write1h: 70 }, [loadSkill("a", SKILL)])]);
    const { main } = await cost();
    expect(main?.spend.newContext).toBeCloseTo(30 * 1.25 + 70 * 2);
    expect(main?.spend.total).toBeCloseTo(177.5);
    expect(main?.steps[0]?.share).toBeCloseTo(1);
  });

  test("a subagent started before the run is dropped even by a reader that returns it", async () => {
    await writeTranscript(config, ROOT, "s.jsonl", [assistant("m1", { read: 100 }, [loadSkill("a", SKILL)], "2026-01-01T10:00:00.000Z")]);
    await writeTranscript(config, ROOT, "s/subagents/old.jsonl", [assistant("w", { read: 900 }, [], "2026-01-01T09:00:00.000Z")]);
    const claude = createClaudeAdapter(config);
    const report = await collectSkillCost({
      adapter: {
        listSessions: claude.listSessions,
        // Ignores `notBefore`, as another host's reader may.
        read: (file, options) => claude.read(file, { ...options, ...(options.subagent && { subagent: {} }) }),
      },
      projectRoot: ROOT,
      skill: SKILL,
      knownSkills: KNOWN,
      sinceMs: 0,
      subagents: true,
      now: Date.now(),
    });
    expect(report.main?.runs).toBe(1);
    expect(report.subagents).toEqual([]);
  });

  test("a subagent still writing keeps its main session out", async () => {
    await writeTranscript(config, ROOT, "s.jsonl", GOOD);
    const busy = await writeTranscript(config, ROOT, "s/subagents/busy.jsonl", [assistant("w", { read: 10 })]);
    const soon = new Date(Date.now() - 59 * 60_000);
    await utimes(busy, soon, soon);
    const report = await cost();
    expect(report.main).toBeNull();
    expect(report.skipped.runsStillActive).toBe(1);
  });

  test("a compaction ends the re-reading of the carried context", async () => {
    await writeTranscript(config, ROOT, "s.jsonl", [...GOOD, assistant("m3", { read: 1000 })]);
    expect((await cost()).main?.carried.rereadCost).toBe(800);
  });

  test("a session that never loads the skill gives no group, not a zero one", async () => {
    await writeTranscript(config, ROOT, "s.jsonl", [assistant("m0", { read: 9 })]);
    expect((await cost()).main).toBeNull();
  });

  test("subagents of the run are grouped by role; those started before it are not", async () => {
    await writeTranscript(config, ROOT, "s.jsonl", [
      assistant("m1", { read: 100 }, [loadSkill("a", SKILL)], "2026-01-01T10:00:00.000Z"),
    ]);
    const worker = (file: string, text: string, at: string, read: number) =>
      writeTranscript(config, ROOT, `s/subagents/${file}.jsonl`, [prompt(text, at), assistant(file, { read }, [], at)]);
    const after = "2026-01-01T11:00:00.000Z";
    await worker("a", "You are `task-implementer`.", after, 500);
    await worker("b", "You are `task-implementer`.", after, 700);
    const explorer = await worker("c", "Look around.", after, 100);
    await Bun.write(explorer.replace(/\.jsonl$/, ".meta.json"), JSON.stringify({ agentType: "Explore" }));
    await worker("old", "You are `task-implementer`.", "2026-01-01T09:00:00.000Z", 900);

    const { subagents } = await cost(true);
    expect(subagents.map((group) => [group.role, group.runs, Math.round(group.spend.total)])).toEqual([
      ["task-implementer", 2, 120],
      ["Explore", 1, 10],
    ]);
    expect((await cost(false)).subagents).toEqual([]);
  });

  test("medians and sums over several runs", async () => {
    const session = (file: string, turns: number, start: number, read: number) =>
      writeTranscript(config, ROOT, `${file}.jsonl`, [
        assistant(`${file}0`, { read: start }),
        assistant(`${file}1`, { read }, [loadSkill(`${file}a`, SKILL)]),
        ...Array.from({ length: turns - 1 }, (_, at) => assistant(`${file}${at + 2}`, { read })),
      ]);
    // Listed by name, so the lengths and contexts arrive unsorted.
    await session("a", 5, 100, 5000);
    await session("b", 1, 100, 1000);
    await session("c", 3, 100, 3000);
    const { main } = await cost();
    expect(main?.runs).toBe(3);
    expect(main?.medianTurns).toBe(3);
    expect(main?.medianContext).toBe(5000);
    expect(main?.spend.total).toBeCloseTo(0.1 * (5 * 5000 + 1000 + 3 * 3000));
    expect(main?.carried.medianTokens).toBe(2900);
    expect(main?.carried.rereadCost).toBeCloseTo(0.1 * (4900 * 5 + 900 + 2900 * 3));
  });

  test("a run where only some turns have usage is left out", async () => {
    await writeTranscript(config, ROOT, "s.jsonl", [...GOOD, assistant("m3", undefined)]);
    const report = await cost();
    expect(report.skipped.runsWithoutUsage).toBe(1);
    expect(report.outcome).toBe("no-usable-runs");
  });

  test("a session changed within the last hour is still running: left out and counted", async () => {
    await writeTranscript(config, ROOT, "finished.jsonl", GOOD);
    const live = await writeTranscript(config, ROOT, "live.jsonl", [assistant("l1", { read: 1 }, [loadSkill("l", SKILL)])]);
    const soon = new Date(Date.now() - 59 * 60_000);
    await utimes(live, soon, soon);
    // A finished subagent of the running session still counts; a running one does not.
    await writeTranscript(config, ROOT, "live/subagents/done.jsonl", [assistant("w1", { read: 10 })]);
    const busy = await writeTranscript(config, ROOT, "live/subagents/busy.jsonl", [assistant("w2", { read: 10 })]);
    await utimes(busy, soon, soon);

    const report = await cost(true);
    expect(report.main?.runs).toBe(1);
    expect(report.main?.medianTurns).toBe(2);
    expect(report.subagents.map((group) => group.runs)).toEqual([1]);
    expect(report.skipped.runsStillActive).toBe(2);
  });
});

describe("failures are counted, named and left out of the averages", () => {
  test("a damaged line, an unreadable file and a run without usage", async () => {
    await writeTranscript(config, ROOT, "good.jsonl", GOOD);
    await writeTranscript(config, ROOT, "damaged.jsonl", ["{broken", assistant("d1", { read: 999_999 }, [loadSkill("d", SKILL)])]);
    const bare = await writeTranscript(config, ROOT, "bare.jsonl", [assistant("n1", undefined, [loadSkill("n", SKILL)])]);
    // A link to nothing: listed like a transcript, impossible to read, on every platform.
    await symlink(path.join(config, "gone"), path.join(path.dirname(bare), "unreadable.jsonl"));

    const { main, skipped } = await cost();
    expect(skipped).toEqual({
      damagedLines: 1,
      unreadableFiles: 1,
      unreadableFolders: 0,
      runsWithDamagedLines: 1,
      runsWithoutUsage: 1,
      runsStillActive: 0,
    });
    expect(main?.runs).toBe(1);
    expect(main?.medianContext).toBe((5000 + 6107) / 2);
  });
});

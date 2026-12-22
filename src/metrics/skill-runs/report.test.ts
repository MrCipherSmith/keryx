import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, symlink } from "node:fs/promises";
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
    const worker = (id: string, at: string) => [prompt("You are `task-implementer`."), assistant(id, { read: 50 }, [], at)];
    await writeTranscript(config, ROOT, "s/subagents/agent-new.jsonl", worker("w1", "2026-01-01T11:00:00.000Z").slice(1));
    await writeTranscript(config, ROOT, "s/subagents/agent-old.jsonl", [
      assistant("w0", { read: 50 }, [], "2026-01-01T09:00:00.000Z"),
    ]);
    expect((await cost(true)).subagents.map((group) => [group.role, group.runs])).toEqual([["other role", 1]]);
    expect((await cost(false)).subagents).toEqual([]);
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
    });
    expect(main?.runs).toBe(1);
    expect(main?.medianContext).toBe((5000 + 6107) / 2);
  });
});

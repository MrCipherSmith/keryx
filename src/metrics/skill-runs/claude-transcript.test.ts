import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClaudeAdapter, readTranscript } from "./claude-transcript";
import { assistant, bash, prompt, result, writeTranscript } from "./test-fixtures";
import type { ReadOptions, Trace } from "./types";

const OPTIONS: ReadOptions = {
  stepName: (tool) => `step ${tool}`,
  knownSkills: new Set(["review-orchestrator", "review-logic", "task-implementer"]),
};
const ROOT = "/work/proj";

let config = "";
beforeEach(async () => {
  config = await mkdtemp(path.join(tmpdir(), "skill-runs-reader-"));
});
afterEach(async () => {
  await rm(config, { recursive: true, force: true });
});

async function traceOf(lines: string[], relative = "s.jsonl"): Promise<Trace> {
  const read = await readTranscript(await writeTranscript(config, ROOT, relative, lines), OPTIONS);
  if (!read.ok) throw new Error("unreadable fixture");
  return read.trace;
}

describe("usage and turns", () => {
  test("a message written in several lines counts once, last usage wins, calls of all lines are kept", async () => {
    const trace = await traceOf([
      assistant("m1", { input: 1, write: 2, read: 3, output: 4 }, [{ id: "a", name: "Read" }]),
      assistant("m1", { input: 10, write: 20, read: 30, output: 40 }, [{ id: "b", name: "Grep" }]),
      assistant("m2", { input: 5, write: 6, read: 70, output: 8 }),
    ]);
    expect(trace.turns.map((turn) => turn.usage)).toEqual([
      { input: 10, cacheWrite: 20, cacheRead: 30, output: 40 },
      { input: 5, cacheWrite: 6, cacheRead: 70, output: 8 },
    ]);
    expect(trace.turns[0]?.calls.map((call) => call.step)).toEqual(["step Read", "step Grep"]);
  });

  test("an image counts as a fixed figure, not by the length of its data", async () => {
    const trace = await traceOf([
      assistant("m1", { read: 100 }, [{ id: "a", name: "Read" }]),
      result("a", [
        { type: "text", text: "x".repeat(400) },
        { type: "image", source: { data: "A".repeat(1_000_000) } },
      ]),
      assistant("m2", { read: 100 }),
    ]);
    expect(trace.turns[0]?.calls[0]?.resultTokens).toBe(100 + 1600);
  });

  test("a result is carried while the context lasts", async () => {
    const trace = await traceOf([
      assistant("m1", { read: 1000 }, [{ id: "a", name: "Read" }]),
      result("a", "x".repeat(4000)),
      assistant("m2", { read: 1100 }),
      assistant("m3", { read: 1200 }),
      assistant("m4", { read: 1300 }),
    ]);
    // Written once into the cache, then read by the two turns after that.
    expect(trace.turns[0]?.calls[0]?.resultCarryCost).toBeCloseTo(1000 * (1.25 + 0.1 * 2));
  });

  test("a compaction ends the carrying cost of earlier results", async () => {
    const trace = await traceOf([
      assistant("m1", { read: 1000 }, [{ id: "a", name: "Read" }]),
      result("a", "x".repeat(4000)),
      assistant("m2", { read: 1100 }),
      assistant("m3", { read: 500 }),
      assistant("m4", { read: 600 }),
    ]);
    expect(trace.turns.map((turn) => turn.compacted)).toEqual([false, false, true, false]);
    expect(trace.turns[0]?.calls[0]?.resultCarryCost).toBeCloseTo(1000 * 1.25);
  });

  test("damaged lines are counted and the rest is still read", async () => {
    const trace = await traceOf([assistant("m1", { read: 1 }), "{not json", "[1]", assistant("m2", { read: 1 })]);
    expect(trace.damagedLines).toBe(2);
    expect(trace.turns).toHaveLength(2);
  });

  test("a message without usage is kept as a turn with unknown usage", async () => {
    const trace = await traceOf([assistant("m1", undefined, [{ id: "a", name: "Read" }])]);
    expect(trace.turns[0]?.usage).toBeUndefined();
  });
});

describe("skill loads", () => {
  async function loads(call: { id: string; name: string; input?: Record<string, unknown> }): Promise<string | undefined> {
    const trace = await traceOf([assistant("m1", { read: 1 }, [call])]);
    return trace.turns[0]?.calls[0]?.skillLoad;
  }
  const file = ".metaproject/skills/gdskills/review/review-orchestrator/SKILL.md";

  test("a Skill call, a Read and a shell read of SKILL.md load the skill", async () => {
    expect(await loads({ id: "a", name: "Skill", input: { skill: "gdskills:review-orchestrator" } })).toBe("review-orchestrator");
    expect(await loads({ id: "a", name: "Read", input: { file_path: `/x/${file}` } })).toBe("review-orchestrator");
    expect(await loads(bash("a", `keryx ctx read ${file} --mode full`))).toBe("review-orchestrator");
  });

  test("editing or searching a skill file does not", async () => {
    expect(await loads({ id: "a", name: "Edit", input: { file_path: `/x/${file}` } })).toBeUndefined();
    expect(await loads(bash("a", `grep -n gate ${file}`))).toBeUndefined();
    expect(await loads(bash("a", `sed -i s/a/b/ ${file}`))).toBeUndefined();
  });
});

describe("roles and discovery", () => {
  test("a role comes from the known names only", async () => {
    const named = await traceOf([prompt("Dispatched by review-orchestrator. You are `review-logic`.")], "a.jsonl");
    const unknown = await traceOf([prompt("You are the secret-acme-worker.")], "b.jsonl");
    expect(named.role).toBe("review-logic");
    expect(unknown.role).toBe("other role");
  });

  test("lists the project and its worktrees, not a project whose name only starts the same", async () => {
    const lines = [assistant("m1", { read: 1 })];
    await writeTranscript(config, ROOT, "a.jsonl", lines);
    await writeTranscript(config, ROOT, "b.jsonl", lines, "--claude-worktrees-lane");
    await writeTranscript(config, ROOT, "c.jsonl", lines, "-other");
    await writeTranscript(config, ROOT, "a/subagents/x/agent-1.jsonl", lines);
    const listing = await createClaudeAdapter(config).listSessions(ROOT, 0);
    expect(listing.sessions.map((session) => path.basename(session.main)).sort()).toEqual(["a.jsonl", "b.jsonl"]);
    expect(listing.sessions.flatMap((session) => session.subagents).map((file) => path.basename(file))).toEqual(["agent-1.jsonl"]);
  });

  test("a session older than the period is left out", async () => {
    await writeTranscript(config, ROOT, "a.jsonl", [assistant("m1", { read: 1 })]);
    const listing = await createClaudeAdapter(config).listSessions(ROOT, Date.now() + 60_000);
    expect(listing.sessions).toEqual([]);
  });
});

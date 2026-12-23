import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createClaudeAdapter, readTranscript } from "./claude-transcript";
import { carryCosts } from "./pricing";
import { assistant, bash, loadSkill, prompt, result, writeTranscript } from "./test-fixtures";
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

async function traceOf(lines: string[], relative = "s.jsonl", options: ReadOptions = OPTIONS): Promise<Trace> {
  const read = await readTranscript(await writeTranscript(config, ROOT, relative, lines), options);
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
      { input: 10, cacheWrite: 20, cacheWrite1h: 0, cacheRead: 30, output: 40 },
      { input: 5, cacheWrite: 6, cacheWrite1h: 0, cacheRead: 70, output: 8 },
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

  test("the cache-write lifetime split is read, and is 0 when not recorded", async () => {
    const trace = await traceOf([assistant("m1", { write: 100, write1h: 70 }), assistant("m2", { write: 100 })]);
    expect(trace.turns.map((turn) => [turn.usage?.cacheWrite, turn.usage?.cacheWrite1h])).toEqual([
      [100, 70],
      [100, 0],
    ]);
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
    expect(carryCosts(trace.turns)[0]?.calls[0]?.resultCarryCost).toBeCloseTo(1000 * (1.25 + 0.1 * 2));
  });

  test("a carried result is written at the lifetime of the turn that wrote it", async () => {
    const trace = await traceOf([
      assistant("m1", { read: 1000 }, [{ id: "a", name: "Read" }]),
      result("a", "x".repeat(4000)),
      assistant("m2", { read: 1100, write: 500, write1h: 500 }),
    ]);
    expect(carryCosts(trace.turns)[0]?.calls[0]?.resultCarryCost).toBeCloseTo(1000 * 2);
  });

  test("a result on the last turn costs nothing to carry", async () => {
    const trace = await traceOf([assistant("m1", { read: 1000 }, [{ id: "a", name: "Read" }]), result("a", "x".repeat(4000))]);
    expect(carryCosts(trace.turns)[0]?.calls[0]?.resultCarryCost).toBe(0);
  });

  test("a compaction ends the carrying cost of earlier results", async () => {
    const trace = await traceOf([
      assistant("m1", { read: 1000 }, [{ id: "a", name: "Read" }]),
      result("a", "x".repeat(4000)),
      assistant("m2", { read: 1100 }),
      assistant("m3", { read: 500 }),
      assistant("m4", { read: 600 }),
    ]);
    const turns = carryCosts(trace.turns);
    expect(turns.map((turn) => turn.compacted)).toEqual([false, false, true, false]);
    expect(turns[0]?.calls[0]?.resultCarryCost).toBeCloseTo(1000 * 1.25);
  });

  test("a drop to 0.7 of the context is not a compaction, one to 0.55 is", async () => {
    const small = await traceOf([assistant("m1", { read: 1000 }), assistant("m2", { read: 700 })], "a.jsonl");
    const large = await traceOf([assistant("m1", { read: 1000 }), assistant("m2", { read: 550 })], "b.jsonl");
    expect(carryCosts(small.turns)[1]?.compacted).toBe(false);
    expect(carryCosts(large.turns)[1]?.compacted).toBe(true);
  });

  test("a message the host wrote itself is not a turn", async () => {
    const synthetic = JSON.stringify({ type: "assistant", message: { id: "h", model: "<synthetic>", content: [] } });
    const trace = await traceOf([assistant("m1", { read: 1 }), synthetic, assistant("m2", { read: 1 })]);
    expect(trace.turns).toHaveLength(2);
  });

  test("a result block that is neither text nor image is sized by its JSON", async () => {
    const block = { type: "tool_reference", tool_name: "x".repeat(100) };
    const trace = await traceOf([assistant("m1", { read: 1 }, [{ id: "a", name: "ToolSearch" }]), result("a", [block])]);
    expect(trace.turns[0]?.calls[0]?.resultTokens).toBe(JSON.stringify(block).length / 4);
  });

  test("a line longer than two read chunks is joined, and the next turn is read", async () => {
    const trace = await traceOf([
      assistant("m1", { read: 1 }, [{ id: "a", name: "Read" }]),
      result("a", "x".repeat(2_500_000)),
      assistant("m2", { read: 1 }),
    ]);
    expect(trace.damagedLines).toBe(0);
    expect(trace.turns).toHaveLength(2);
    expect(trace.turns[0]?.calls[0]?.resultTokens).toBe(625_000);
  });

  test("a last line without a line end is still read", async () => {
    const file = await writeTranscript(config, ROOT, "s.jsonl", []);
    await Bun.write(file, `${assistant("m1", { read: 1 })}\n${assistant("m2", { read: 1 })}`);
    const read = await readTranscript(file, OPTIONS);
    expect(read.ok && read.trace.turns.length).toBe(2);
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
  async function loads(call: { id: string; name: string; input?: Record<string, unknown> }): Promise<readonly string[]> {
    const trace = await traceOf([assistant("m1", { read: 1 }, [call])]);
    return trace.turns[0]?.calls[0]?.skillLoads ?? [];
  }
  const file = ".metaproject/skills/gdskills/review/review-orchestrator/SKILL.md";
  const source = "src/gdskills/bundled/skills/review/review-orchestrator/SKILL.md";
  const loaded = ["review-orchestrator"];

  test("a Skill call and a Read of SKILL.md load the skill", async () => {
    expect(await loads({ id: "a", name: "Skill", input: { skill: "gdskills:review-orchestrator" } })).toEqual(loaded);
    expect(await loads({ id: "a", name: "Read", input: { file_path: `/x/${file}` } })).toEqual(loaded);
  });

  test.each([
    `cat ${file}`,
    `head -50 ${file} | grep gate`,
    `sed -n 1,200p ${file}`,
    `(cd /a && cat ${file})`,
    `cat ${file} > /dev/null 2>&1`,
    `keryx ctx read ${file} --mode full`,
    `keryx ctx run -- cat ${file}`,
    `keryx ctx run -- sed -n 1,200p ${file}`,
    `bun src/cli.ts ctx read ${file}`,
    `bash -lc "cd /repo && cat ${file}"`,
    `sh -c 'cat ${file}'`,
    `TEXT=$(cd /repo && cat ${file})`,
    `echo "$(cat ${file})"`,
    `cd .metaproject/skills/gdskills && cat review/review-orchestrator/SKILL.md`,
    `(cd src/gdskills/bundled && ls); cat ${file}`,
    `env -u X cat ${file}`,
    `timeout -k 5 60 cat ${file}`,
    `cat ${file} | tee copy.md`,
    `echo $((1 << 20))\ncat ${file}`,
    `grep -n '<<EOF' notes.md\ncat ${file}`,
  ])("a shell read loads it: %s", async (command) => {
    expect(await loads(bash("a", command))).toEqual(loaded);
  });

  test.each([
    `grep -n gate ${file}`,
    `sed -i s/a/b/ ${file}`,
    `sed -E -i s/a/b/ ${file}`,
    `sed --in-place s/a/b/ ${file}`,
    `cat > ${file} <<'EOF'\nx\nEOF`,
    `cat notes.md >>${file}`,
    `cat > notes.md <<'EOF'\ncat ${file}\nEOF`,
    `echo ${file}`,
    `cat ${source}`,
    `cd src/gdskills/bundled && cat skills/review/review-orchestrator/SKILL.md`,
    `cat ${file} > copy.md`,
    `cat ${file} | sed s/a/b/ > copy.md`,
    `bash -c "cat ${file}" > copy.md`,
    `git commit -m "a; cat ${file}"`,
    `command -v cat ${file}`,
  ])("editing, searching, writing or reading the source does not: %s", async (command) => {
    expect(await loads(bash("a", command))).toEqual([]);
  });

  test("the Edit tool and a Read of the skill's source do not load it", async () => {
    expect(await loads({ id: "a", name: "Edit", input: { file_path: `/x/${file}` } })).toEqual([]);
    expect(await loads({ id: "a", name: "Read", input: { file_path: `/x/${source}` } })).toEqual([]);
  });

  test("one command can load several skills", async () => {
    const other = ".metaproject/skills/gdskills/x/review-logic/SKILL.md";
    expect(await loads(bash("a", `cat ${other} ${file}`))).toEqual(["review-logic", "review-orchestrator"]);
    expect(await loads(bash("a", `cat ${other} && cat ${file}`))).toEqual(["review-logic", "review-orchestrator"]);
  });
});

describe("roles and discovery", () => {
  const AS_SUBAGENT: ReadOptions = { ...OPTIONS, subagent: {} };
  const roleOf = async (lines: string[], relative: string) => (await traceOf(lines, relative, AS_SUBAGENT)).role;

  test("a role comes from the known names only", async () => {
    expect(await roleOf([prompt("Dispatched by review-orchestrator. You are `review-logic`.")], "a.jsonl")).toBe("review-logic");
    expect(await roleOf([prompt("You are the secret-acme-worker.")], "b.jsonl")).toBe("other role");
  });

  test("an orchestrator's SKILL.md cited in the prompt does not name the role", async () => {
    const text = "You are the `review-logic` reviewer. Severity: skills/gdskills/review/review-orchestrator/SKILL.md";
    expect(await roleOf([prompt(text)], "a.jsonl")).toBe("review-logic");
  });

  test("an orchestrator's SKILL.md read by the subagent does not name the role; the next skill it loads does", async () => {
    const rubric = assistant("m1", { read: 1 }, [loadSkill("a", "review-orchestrator")]);
    const own = assistant("m2", { read: 1 }, [loadSkill("b", "review-logic")]);
    expect(await roleOf([prompt("Do the work."), rubric], "a.jsonl")).toBe("other role");
    expect(await roleOf([prompt("Do the work."), rubric, own], "b.jsonl")).toBe("review-logic");
  });

  test("the host's agent type names the role: a bundled name first, a built-in type when nothing else does", async () => {
    const withType = async (relative: string, agentType: string, text: string) => {
      const file = await writeTranscript(config, ROOT, relative, [prompt(text)]);
      await Bun.write(file.replace(/\.jsonl$/, ".meta.json"), JSON.stringify({ agentType }));
      const read = await readTranscript(file, AS_SUBAGENT);
      return read.ok ? read.trace.role : undefined;
    };
    expect(await withType("a.jsonl", "review-logic", "Do task-implementer work.")).toBe("review-logic");
    expect(await withType("b.jsonl", "Explore", "Look around.")).toBe("Explore");
    expect(await withType("c.jsonl", "Explore", "You are review-logic.")).toBe("review-logic");
    expect(await withType("d.jsonl", "private-agent", "Look around.")).toBe("other role");
  });

  test("a subagent started before the run is not read to its end", async () => {
    const file = await writeTranscript(config, ROOT, "a.jsonl", [prompt("Work."), assistant("m1", { read: 1 }, [{ id: "a", name: "Read" }])]);
    const notBefore = Date.parse("2026-06-01T00:00:00.000Z");
    const named: string[] = [];
    const stepName = (tool: string) => (named.push(tool), tool);
    expect(await readTranscript(file, { ...OPTIONS, stepName, subagent: { notBefore } })).toEqual({ ok: false, kind: "before-run" });
    expect(named).toEqual([]);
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

  test("the period is decided once per session: one recent file takes them all", async () => {
    const lines = [assistant("m1", { read: 1 })];
    const long = new Date(Date.now() - 10 * 86_400_000);
    for (const [main, sub] of [["recent-main", "old-sub"], ["old-main", "recent-sub"]] as const) {
      const files = [
        await writeTranscript(config, ROOT, `${main}.jsonl`, lines),
        await writeTranscript(config, ROOT, `${main}/subagents/${sub}.jsonl`, lines),
      ];
      await utimes(files[main === "recent-main" ? 1 : 0] as string, long, long);
    }
    const listing = await createClaudeAdapter(config).listSessions(ROOT, Date.now() - 7 * 86_400_000);
    expect(listing.sessions.map((session) => session.subagents.length)).toEqual([1, 1]);
  });
});

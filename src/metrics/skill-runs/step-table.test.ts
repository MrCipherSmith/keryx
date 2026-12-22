import { describe, expect, test } from "bun:test";
import { shellStep, stepName } from "./signatures";
import { buildStepTable, type PricedTurn } from "./step-table";
import { verdictFor, VERDICT_RULES } from "./verdicts";

function turn(steps: string[], output = 2): PricedTurn {
  return {
    usage: { input: 0, cacheWrite: 0, cacheRead: 0, output },
    compacted: false,
    at: undefined,
    calls: steps.map((step) => ({ step, skillLoad: undefined, resultTokens: 0, resultCarryCost: 0 })),
  };
}

describe("step table", () => {
  test("splits a turn over its calls; shares add up to the whole with text-only turns as a row", () => {
    // Costs: 10, 30 and 60.
    const { rows } = buildStepTable([[turn(["Read", "git status"]), turn([], 6), turn(["Agent"], 12)]]);
    expect(rows.map((row) => [row.step, row.share, row.turnsPerRun])).toEqual([
      ["Agent", 0.6, 1],
      ["text only", 0.3, 1],
      ["git status", 0.05, 0.5],
      ["Read", 0.05, 0.5],
    ]);
    expect(rows.reduce((total, row) => total + row.share, 0)).toBeCloseTo(1);
  });

  test("turns per run are averaged over the runs", () => {
    const { rows } = buildStepTable([[turn(["Read"]), turn(["Read"])], [turn(["Agent"])]]);
    expect(rows.find((row) => row.step === "Read")?.turnsPerRun).toBe(1);
    expect(rows.find((row) => row.step === "Agent")?.turnsPerRun).toBe(0.5);
  });

  test("removable turns are those after the first of a chain with one mergeable verdict", () => {
    const run = [
      turn(["git status"]),
      turn(["git diff"]), // removable
      turn(["Read"]), // another verdict starts a new chain
      turn(["Grep", "Read"]), // removable
      turn([]),
      turn(["Read"]), // the text turn broke the chain
      turn(["Agent"]),
      turn(["Agent"]), // `ai` never merges
      turn(["git log", "Read"]), // mixed verdicts
      turn(["git log", "Read"]),
    ];
    const { rows, removableTurnsPerRun } = buildStepTable([run]);
    expect(removableTurnsPerRun).toBe(2);
    expect(Object.fromEntries(rows.filter((row) => row.removableTurnsPerRun > 0).map((row) => [row.step, row.removableTurnsPerRun]))).toEqual({
      "git diff": 1,
      Grep: 0.5,
      Read: 0.5,
    });
  });

  test("a chain does not cross runs", () => {
    expect(buildStepTable([[turn(["Read"])], [turn(["Read"])]]).removableTurnsPerRun).toBe(0);
  });

  test("the same input gives the same output", () => {
    const runs = [[turn(["Read", "git status"]), turn(["Agent"])]];
    expect(JSON.stringify(buildStepTable(runs))).toBe(JSON.stringify(buildStepTable(runs)));
  });
});

describe("step names and verdicts", () => {
  test("the host's task-list call is a batch step with its own name", () => {
    expect(stepName("mcp__ccd_turn__update_plan", {})).toBe("task list update");
    expect(verdictFor("task list update")).toBe("batch");
    expect(stepName("mcp__ccd_turn__wrap_up", {})).toBe("turn wrap-up");
  });

  test.each([
    ["keryx review next --json", "keryx review next", "code"],
    ["cd /a/b && keryx flow task done 1 T1 | tail -3", "keryx flow task", "code"],
    ["bun src/cli.ts review ledger add", "keryx review ledger", "code"],
    ["git -C /some/dir status --short", "git status", "code"],
    ["GH_TOKEN=$(gh auth token -u someone) gh pr view 12", "gh pr view", "code"],
    ["git commit -m \"$(cat <<'EOF'\nfix: a && b; python3 x\nEOF\n)\"", "git commit", "code"],
    ["keryx ctx rg \"a|b\" src", "keryx ctx rg", "batch"],
    ["keryx ctx run -- git log -3", "git log", "code"],
    ["keryx review next --json > /tmp/n.json && python3 - <<'PY'\nprint(1)\nPY", "keryx review + script", "ai"],
    ["python3 x.py; gh pr checks 12", "gh + script", "ai"],
    ["T=$(gh auth token); python3 x.py", "sh: python3", "ai"],
    ["keryx ctx run -- bun test src", "sh: bun", "ai"],
    ["ls -la && sed -n 1,5p file", "sh: ls", "batch"],
    ["sed -i s/a/b/ file", "sh: sed -i", "ai"],
    ["cat > file <<'EOF'\ngit status\nEOF", "sh: write file", "ai"],
    ["git status && python3 script.py", "sh: python3", "ai"],
    ["keryx review run --live", "keryx review run", "ai"],
    ["keryx mystery thing", "keryx (other)", "ai"],
    ["./scripts/private-tool.sh --x", "sh: other", "ai"],
    ["git private-alias", "git (other)", "code"],
    ["keryx review decide-premise --answer uphold", "keryx review decide-premise", "code"],
    ["keryx review ingest --report r.md; ls -la", "keryx review ingest", "code"],
    ["mkdir -p out && keryx review start", "keryx review start", "code"],
    ["mkdir -p out", "sh: mkdir", "ai"],
    ["RID=$(keryx review next --json)", "keryx review next", "code"],
    ["ROOT=$(git rev-parse --show-toplevel); keryx review ledger", "keryx review ledger", "code"],
    ["keryx worktree create lane", "keryx worktree create", "ai"],
  ])("%s", (command, step, verdict) => {
    expect(shellStep(command)).toBe(step);
    expect(verdictFor(step)).toBe(verdict as "ai");
  });

  test("an unknown tool, MCP tool or subcommand gets a fixed name, and is `ai`", () => {
    expect(stepName("mcp__private_server__read", {})).toBe("mcp tool");
    expect(stepName("PrivateTool", {})).toBe("other tool");
    expect(stepName("Task", {})).toBe("Agent");
    expect(shellStep("keryx review private-thing")).toBe("keryx review (other)");
    for (const step of ["mcp tool", "other tool", "Agent", "text only", "keryx review (other)"]) {
      expect(verdictFor(step)).toBe("ai");
    }
  });

  test("tool verdicts", () => {
    for (const step of ["Read", "Grep", "TaskUpdate", "ToolSearch"]) expect(verdictFor(step)).toBe("batch");
    for (const step of ["Edit", "Write", "Skill"]) expect(verdictFor(step)).toBe("ai");
  });

  test("no step is covered by two rules with different verdicts", () => {
    for (const step of ["git status", "gh pr view", "Read", "keryx ctx rg", "keryx review next", "keryx flow status"]) {
      expect(new Set(VERDICT_RULES.filter((rule) => rule.match.test(step)).map((rule) => rule.verdict)).size).toBe(1);
    }
  });
});

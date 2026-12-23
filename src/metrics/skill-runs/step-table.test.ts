import { describe, expect, test } from "bun:test";
import { CLI_ROUTES } from "../../cli-registry";
import { GROUP_SUBCOMMANDS } from "../../lib/group-subcommands";
import { KERYX_PLAIN, shellStep, stepName } from "./signatures";
import { buildStepTable, type PricedTurn } from "./step-table";
import { KERYX_VERDICTS, verdictFor, VERDICT_RULES } from "./verdicts";

function turn(steps: string[], output = 2, carry = 0): PricedTurn {
  return {
    usage: { input: 0, cacheWrite: 0, cacheWrite1h: 0, cacheRead: 0, output },
    compacted: false,
    at: undefined,
    calls: steps.map((step) => ({ step, skillLoads: [], resultTokens: 0, resultCarryCost: carry })),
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

  test("the carrying cost of a step's results is averaged over the runs", () => {
    const { rows } = buildStepTable([[turn(["Read"], 2, 30)], [turn(["Read"], 2, 10)]]);
    expect(rows[0]?.resultCarryCostPerRun).toBe(20);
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
    ["echo '{}' | keryx review ledger build", "keryx review ledger", "code"],
    ["cat data.json | python3 build.py", "sh: python3", "ai"],
    ["cat log | grep x | head -3", "sh: cat", "batch"],
    ["printf '%s' x | sed s/a/b/ | gh pr comment 1 -F -", "gh pr comment", "code"],
    ["git status | tail -3", "git status", "code"],
    ["sleep 60; gh pr checks 12", "gh pr checks", "code"],
    ["sleep 60", "sh: sleep", "ai"],
    ["(git status)", "git status", "code"],
    ["(cd /a && git status)", "git status", "code"],
    ["cat <<'END-X'\ntext\nEND-X\nkeryx flow list", "keryx flow list", "code"],
    ["diff <(git log) <(git show)", "sh: diff", "ai"],
    ["keryx review ci-triage --pr 1", "keryx review ci-triage", "ai"],
    ["keryx review comments collect", "keryx review comments", "code"],
    ["keryx review severity-audit --package p", "keryx review severity-audit", "code"],
    ["keryx flow check-ac 1", "keryx flow check-ac", "ai"],
    ["keryx flow plan 1", "keryx flow plan", "ai"],
    ["keryx wiki search x", "keryx wiki (other)", "ai"],
    ["keryx wiki ask 'why'", "keryx wiki ask", "batch"],
    // Substitutions are read with their own quotes, however they are nested.
    ["HEAD=$(git log -1 --format='%h (%s)'); keryx review ledger build", "keryx review ledger", "code"],
    ["X=$(git log --format='%h; %s')", "git log", "code"],
    ["gh pr comment 5 --body \"$(printf '%s' \"done (see CI)\")\"", "gh pr comment", "code"],
    ["echo \"$(jq -r \".[] | .name\" data.json)\"; keryx review next --json", "keryx review next", "code"],
    ["T=\"$(gh pr view 12 --json title --jq \".title | length\")\"", "gh pr view", "code"],
    ["id=${f%%|*}; keryx review decide-premise --finding \"$id\"", "keryx review decide-premise", "code"],
    ["BASE=`git merge-base HEAD main`; git diff $BASE", "git diff", "code"],
    ["D=`pwd`; git diff $D", "git diff", "code"],
    // Redirects.
    ["git status >& out.txt", "git status", "code"],
    ["keryx review ledger build >&/tmp/out.log", "keryx review ledger", "code"],
    ["git status >&$FD", "git status", "code"],
    ["git status 2>&1 | tail -3", "git status", "code"],
    ["cat a >& out", "sh: write file", "ai"],
    ["cat a &> out", "sh: write file", "ai"],
    ["echo x >| out", "sh: write file", "ai"],
    ["cat log > /dev/null", "sh: cat", "batch"],
    ["cat log 2> err", "sh: cat", "batch"],
    // Only a real heredoc drops lines.
    ["echo $((1 << 20))\nkeryx review next --json", "keryx review next", "code"],
    ["echo $((1<<n))\nkeryx review status x", "keryx review status", "code"],
    ["grep -n '<<EOF' notes.md\nkeryx review status x", "keryx review status", "code"],
    ["cat <<EOF\nkeryx flow list", "keryx flow list", "code"],
    ["git commit -m \"$(cat <<'EOF'\nit's (a fix\nEOF\n)\"", "git commit", "code"],
    // Arithmetic, tests, case labels and comments carry no command.
    ["n=$((n+1)); git status", "git status", "code"],
    ["((n++)); git status", "git status", "code"],
    ["while [ $n -lt 5 ]; do gh pr checks 12; n=$((n+1)); sleep 60; done", "gh pr checks", "code"],
    ["[[ $x =~ (a|b) ]] && git status", "git status", "code"],
    ["case \"$s\" in\nok) gh pr view 1;;\nesac", "gh pr view", "code"],
    ["case $s in a|b) git status;; *) git diff;; esac", "git status", "code"],
    ["case $a in x) echo 1;; esac; git status", "git status", "code"],
    ["X=$(case $a in x) echo 1;; esac); git status", "git status", "code"],
    ["# python3 x\ngit status", "git status", "code"],
    ["git \\\n status", "git status", "code"],
    // Every separator.
    ["git status & python3 x.py", "sh: python3", "ai"],
    ["git status || python3 x.py", "sh: python3", "ai"],
    ["cat log |& python3 x.py", "sh: python3", "ai"],
    // Every stage of a pipeline can name it; a filter after the first one never does.
    ["keryx review next --json | python3 -c 'x'", "keryx review + script", "ai"],
    ["gh api x | python3 y.py", "gh + script", "ai"],
    ["git log | python3 x.py", "sh: python3", "ai"],
    ["{ echo a; echo b; } | keryx review ledger build", "keryx review ledger", "code"],
    ["(git log; git diff) | head -3", "git log", "code"],
    ["cat list.txt | while read f; do git log -1 \"$f\"; done", "git log", "code"],
    ["cat f | column -t", "sh: cat", "batch"],
    ["cat f | nl | shasum", "sh: cat", "batch"],
    ["cat f | xargs", "sh: cat", "batch"],
    ["cat f | xargs -n1 git log", "git log", "code"],
    ["git log | keryx ctx run -- true", "git log", "code"],
    ["cat a.json | jq .x > b.json", "sh: write file", "ai"],
    ["cat a.json | tee b.json", "sh: write file", "ai"],
    ["jq . a.json > b.json", "sh: jq", "ai"],
    // Wrappers are stepped over with their options.
    ["env -u GH_TOKEN gh pr view 1", "gh pr view", "code"],
    ["timeout -k 5 60 gh pr checks 12", "gh pr checks", "code"],
    ["timeout 60 gh pr checks 1", "gh pr checks", "code"],
    ["time -p gh pr view 1", "gh pr view", "code"],
    ["command -v rg && git status", "git status", "code"],
    // Verdicts: `ai` when the model or an agent is what the command is for.
    ["keryx review advance --json", "keryx review advance", "ai"],
    ["keryx review catch-up --json", "keryx review catch-up", "ai"],
    ["keryx review next --package p --run", "keryx review next --run", "ai"],
    ["keryx review next --package p", "keryx review next", "code"],
    ["keryx review tier --json", "keryx review tier", "code"],
    ["keryx flow implemented 1", "keryx flow implemented", "code"],
    ["keryx flow complete 1", "keryx flow complete", "code"],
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

  test("every keryx name in the tables exists in the CLI's own subcommand table", () => {
    for (const [group, decisions] of Object.entries(KERYX_VERDICTS)) {
      const listed = GROUP_SUBCOMMANDS.get(group) ?? [];
      expect(Object.keys(decisions).filter((sub) => !listed.includes(sub))).toEqual([]);
    }
    for (const name of KERYX_PLAIN) expect(Object.keys(CLI_ROUTES)).toContain(name);
  });

  test.each(["review", "flow"])("every `keryx %s` subcommand has its own decision", (group) => {
    expect(Object.keys(KERYX_VERDICTS[group] ?? {}).sort()).toEqual([...(GROUP_SUBCOMMANDS.get(group) ?? [])].sort());
  });

  test("no step is covered by two rules with different verdicts", () => {
    const tools = ["Read", "Grep", "Glob", "Agent", "Edit", "Write", "TaskUpdate", "ToolSearch", "task list update", "turn wrap-up"];
    const programs = ["awk", "cat", "find", "grep", "head", "ls", "rg", "sed", "tail", "wc", "python3", "write file", "other"];
    const steps = [
      ...tools,
      ...programs.map((program) => `sh: ${program}`),
      "git status", "git (other)", "gh pr view", "gh (other)", "gh + script",
      ...[...GROUP_SUBCOMMANDS].flatMap(([group, subs]) => subs.map((sub) => `keryx ${group} ${sub}`)),
    ];
    const conflicting = steps.filter((step) => {
      const verdicts = new Set(VERDICT_RULES.filter((rule) => rule.match.test(step)).map((rule) => rule.verdict));
      const [, group = "", sub = ""] = /^keryx (\S+) (\S+)$/.exec(step) ?? [];
      const decided = KERYX_VERDICTS[group]?.[sub];
      if (decided !== undefined) verdicts.add(decided);
      return verdicts.size > 1;
    });
    expect(conflicting).toEqual([]);
  });
});

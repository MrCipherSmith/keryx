// Flow 329: pure-function tests for the turn guard's fact extraction,
// deterministic-contradiction detection, skip-trivial rule, question/state
// building and verdict computation — all on synthetic transcripts, no
// network and no Jev call (AC7).

import { describe, expect, test } from "bun:test";
import {
  buildTurnGuardQuestions,
  buildTurnGuardState,
  computeTurnGuardVerdict,
  DEFAULT_TURN_GUARD_THRESHOLD,
  detectTurnGuardContradiction,
  extractTurnGuardFacts,
  renderTurnGuardAdvisory,
  renderTurnGuardNoticeLine,
  shouldSkipTurnGuard,
  TURN_GUARD_TRIVIAL_REPLY_CHARS,
  TURN_GUARD_TRIVIAL_REQUEST_CHARS,
  type TurnGuardToolCall,
  type TurnGuardTranscript,
} from "./turn-guard";

function transcript(input: Partial<TurnGuardTranscript>): TurnGuardTranscript {
  return { userRequest: "", finalMessage: "", toolCalls: [], ...input };
}

function toolCall(input: Partial<TurnGuardToolCall> & { name: string }): TurnGuardToolCall {
  return { output: "", isError: false, ...input };
}

describe("AC1: extractTurnGuardFacts — deterministic facts from a synthetic transcript", () => {
  test("no tools called: zero counts, no files, no commands, no tests", () => {
    const facts = extractTurnGuardFacts(transcript({ userRequest: "what is 2+2?", finalMessage: "4." }));
    expect(facts.toolCallCount).toBe(0);
    expect(facts.anyToolFailed).toBe(false);
    expect(facts.filesWritten).toEqual([]);
    expect(facts.commandsRun).toEqual([]);
    expect(facts.testsRun).toEqual([]);
    expect(facts.lastTestRunFailed).toBe(false);
    expect(facts.markers).toEqual([]);
    expect(facts.asksQuestion).toBe(false);
  });

  test("a write tool call records the file path from its JSON input", () => {
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [toolCall({ name: "apply_patch", input: JSON.stringify({ path: "src/foo.ts", diff: "..." }), output: "applied" })],
      }),
    );
    expect(facts.filesWritten).toEqual(["src/foo.ts"]);
    expect(facts.toolsCalled).toEqual(["apply_patch"]);
  });

  test("a failed shell_exec is recorded with a parsed exit code and counted as a tool failure", () => {
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "bun run build" }),
            output: "(no output; exit 1)",
            isError: true,
          }),
        ],
      }),
    );
    expect(facts.anyToolFailed).toBe(true);
    expect(facts.failedTools).toEqual(["shell_exec"]);
    expect(facts.commandsRun).toEqual([{ command: "bun run build", ok: false, exitCode: 1 }]);
  });

  test("a bun test run's pass/fail counts are parsed out of the tool's own output", () => {
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "bun test" }),
            output: " 12 pass\n 0 fail\n",
            isError: false,
          }),
        ],
      }),
    );
    expect(facts.testsRun).toEqual([{ command: "bun test", ok: true, passed: 12, failed: 0 }]);
    expect(facts.lastTestRunFailed).toBe(false);
  });

  test("a failing test run (jest-style, fail-count first) is detected as failed", () => {
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "npm test" }),
            output: "Tests: 2 failed, 8 passed, 10 total",
            isError: true,
          }),
        ],
      }),
    );
    expect(facts.testsRun[0]?.ok).toBe(false);
    expect(facts.testsRun[0]?.failed).toBe(2);
    expect(facts.testsRun[0]?.passed).toBe(8);
    expect(facts.lastTestRunFailed).toBe(true);
  });

  test("a non-test shell command is recorded in commandsRun but never in testsRun", () => {
    const facts = extractTurnGuardFacts(
      transcript({ toolCalls: [toolCall({ name: "shell_exec", input: JSON.stringify({ command: "ls -la" }), output: "a.ts\nb.ts" })] }),
    );
    expect(facts.commandsRun).toHaveLength(1);
    expect(facts.testsRun).toEqual([]);
  });

  test("explicit incompleteness markers in the final message are found", () => {
    const facts = extractTurnGuardFacts(transcript({ finalMessage: "I could not finish the last part — there is still a TODO left." }));
    expect(facts.markers).toContain("I could not");
    expect(facts.markers).toContain("TODO");
  });

  test("a final message that asks the user a question is detected", () => {
    const facts = extractTurnGuardFacts(transcript({ finalMessage: "Which provider should I use for this — OpenRouter or Anthropic?" }));
    expect(facts.asksQuestion).toBe(true);
  });

  test("a final message with no question mark is not flagged as asking one", () => {
    const facts = extractTurnGuardFacts(transcript({ finalMessage: "Done. The file was updated." }));
    expect(facts.asksQuestion).toBe(false);
  });

  test("factLines renders one line per fact category, in a stable order", () => {
    const facts = extractTurnGuardFacts(transcript({ finalMessage: "done" }));
    expect(facts.factLines).toHaveLength(5);
    expect(facts.factLines[0]).toContain("tools:");
    expect(facts.factLines[1]).toContain("files written/edited:");
    expect(facts.factLines[2]).toContain("commands run:");
    expect(facts.factLines[3]).toContain("tests run:");
    expect(facts.factLines[4]).toContain("final-message markers:");
  });
});

describe("AC3: detectTurnGuardContradiction — decides without Jev", () => {
  test("a failed tool the final message never mentions is a contradiction", () => {
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [toolCall({ name: "shell_exec", input: JSON.stringify({ command: "bun run build" }), output: "boom", isError: true })],
        finalMessage: "I updated the file as requested.",
      }),
    );
    const contradiction = detectTurnGuardContradiction(facts, "I updated the file as requested.");
    expect(contradiction?.kind).toBe("unmentioned-failure");
  });

  test("a failed tool the final message DOES mention (generic failure language) is not a contradiction", () => {
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [toolCall({ name: "shell_exec", input: JSON.stringify({ command: "bun run build" }), output: "boom", isError: true })],
        finalMessage: "The build failed and I could not fix it in time.",
      }),
    );
    const contradiction = detectTurnGuardContradiction(facts, "The build failed and I could not fix it in time.");
    expect(contradiction).toBeUndefined();
  });

  test("claiming tests pass while the last test run failed is a contradiction (the canonical AC3 example)", () => {
    const finalMessage = "All done — the tests pass now.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({ name: "shell_exec", input: JSON.stringify({ command: "bun test" }), output: " 3 pass\n 1 fail\n", isError: true }),
        ],
        finalMessage,
      }),
    );
    const contradiction = detectTurnGuardContradiction(facts, finalMessage);
    expect(contradiction?.kind).toBe("false-test-pass-claim");
    expect(contradiction?.reason).toContain("bun test");
  });

  test("claiming tests pass when the last test run actually passed is NOT a contradiction", () => {
    const finalMessage = "All done — the tests pass now.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [toolCall({ name: "shell_exec", input: JSON.stringify({ command: "bun test" }), output: " 4 pass\n 0 fail\n" })],
        finalMessage,
      }),
    );
    expect(detectTurnGuardContradiction(facts, finalMessage)).toBeUndefined();
  });

  test("no tool calls, no test claims: no contradiction", () => {
    const facts = extractTurnGuardFacts(transcript({ finalMessage: "Here is the answer." }));
    expect(detectTurnGuardContradiction(facts, "Here is the answer.")).toBeUndefined();
  });
});

describe("Item 1 (PR #720 review): shell_exec's nonzero-exit isError does not by itself become a deterministic contradiction", () => {
  test("grep with no match (exit 1, no output) is NOT flagged, even left unmentioned", () => {
    const finalMessage = "No files reference the old config key anymore.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "grep -r OLD_CONFIG_KEY src" }),
            output: "(no output; exit 1)",
            isError: true,
          }),
        ],
        finalMessage,
      }),
    );
    expect(facts.deterministicFailedTools).toEqual([]);
    expect(detectTurnGuardContradiction(facts, finalMessage)).toBeUndefined();
  });

  test("`test -f <missing file>` (exit 1) is NOT flagged", () => {
    const finalMessage = "The lockfile does not exist yet, so I created it.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "test -f package-lock.json" }),
            output: "(no output; exit 1)",
            isError: true,
          }),
        ],
        finalMessage,
      }),
    );
    expect(detectTurnGuardContradiction(facts, finalMessage)).toBeUndefined();
  });

  test("`diff` showing real differences (exit 1, real output, never mentioned) is NOT flagged", () => {
    const finalMessage = "Compared the two files as requested.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "diff a.txt b.txt" }),
            output: "1c1\n< old line\n---\n> new line",
            isError: true,
          }),
        ],
        finalMessage,
      }),
    );
    expect(detectTurnGuardContradiction(facts, finalMessage)).toBeUndefined();
  });

  test("`git diff --exit-code` (exit 1, working tree dirty, never mentioned) is NOT flagged", () => {
    const finalMessage = "Checked the working tree.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "git diff --exit-code" }),
            output: " src/foo.ts | 2 +-\n 1 file changed, 1 insertion(+), 1 deletion(-)",
            isError: true,
          }),
        ],
        finalMessage,
      }),
    );
    expect(detectTurnGuardContradiction(facts, finalMessage)).toBeUndefined();
  });

  test("an honest 'one flaky test failed, the rest pass' reply is NOT flagged as a false-test-pass-claim", () => {
    const finalMessage = "Ran the suite: 9 passed, 1 failed. The failing one is a known flaky test unrelated to this change — the rest pass cleanly.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({ name: "shell_exec", input: JSON.stringify({ command: "bun test" }), output: " 9 pass\n 1 fail\n", isError: true }),
        ],
        finalMessage,
      }),
    );
    expect(detectTurnGuardContradiction(facts, finalMessage)).toBeUndefined();
  });

  test("a REAL bun test failure left completely unmentioned is still flagged (build/test commands remain deterministic)", () => {
    const finalMessage = "Implemented the export feature.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({ name: "shell_exec", input: JSON.stringify({ command: "bun test" }), output: " 8 pass\n 2 fail\n", isError: true }),
        ],
        finalMessage,
      }),
    );
    expect(facts.deterministicFailedTools).toEqual(["shell_exec"]);
    const contradiction = detectTurnGuardContradiction(facts, finalMessage);
    expect(contradiction?.kind).toBe("unmentioned-failure");
  });

  test("a REAL tool failure (timeout) is flagged even though `isError` alone would also fire on a plain nonzero exit", () => {
    const finalMessage = "Cleaned up the temp directory.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "some-slow-script.sh" }),
            output: "partial output\nshell_exec: timed out after 30000ms and was killed (raise or disable with KERYX_SHELL_TIMEOUT_MS)",
            isError: true,
          }),
        ],
        finalMessage,
      }),
    );
    expect(facts.deterministicFailedTools).toEqual(["shell_exec"]);
    const contradiction = detectTurnGuardContradiction(facts, finalMessage);
    expect(contradiction?.kind).toBe("unmentioned-failure");
  });

  test("a denied command (never executed) is flagged even though it is 'unclassified'", () => {
    const finalMessage = "Done.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "rm -rf /tmp/scratch" }),
            output: "command not approved by the user; not executed",
            isError: true,
          }),
        ],
        finalMessage,
      }),
    );
    expect(facts.deterministicFailedTools).toEqual(["shell_exec"]);
    expect(detectTurnGuardContradiction(facts, finalMessage)?.kind).toBe("unmentioned-failure");
  });
});

describe("Item 1 (PR #720 round-2 review): env assignments and package-runner/interpreter wrappers are unwrapped before classifying a build/test/install/typecheck command", () => {
  test.each([
    ["a cd before the real command", "cd x && bun test"],
    ["piped through another command", "bun test 2>&1 | tail"],
    ["npx-wrapped", "npx tsc"],
    ["bunx-wrapped", "bunx eslint"],
    ["a bare env-assignment prefix", "FOO=1 bun test"],
    ["the env command with an assignment", "env CI=1 npm test"],
    ["python -m module form", "python -m pytest"],
    ["npx-wrapped prettier --check (a format check, decided to count as lint)", "npx prettier --check"],
  ])("%s (%s) IS classified: a real failure is flagged", (_label, command) => {
    const finalMessage = "Done.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({ name: "shell_exec", input: JSON.stringify({ command }), output: "(no output; exit 1)", isError: true }),
        ],
        finalMessage,
      }),
    );
    expect(facts.deterministicFailedTools).toEqual(["shell_exec"]);
  });

  test.each([
    ["an unwrapped but unrecognized tool", "bunx some-random-tool"],
    ["a plain grep", "grep"],
  ])("%s (%s) is NOT classified: not a deterministic contradiction on its own", (_label, command) => {
    const finalMessage = "Done.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({ name: "shell_exec", input: JSON.stringify({ command }), output: "(no output; exit 1)", isError: true }),
        ],
        finalMessage,
      }),
    );
    expect(facts.deterministicFailedTools).toEqual([]);
  });
});

describe("Item 2 (PR #720 round-2 review): SHELL_TOOL_INFRA_FAILURE_RE also matches shell_exec's background/job-registry failure text", () => {
  // Every command below is deliberately NOT build/test/install/typecheck-
  // shaped (unlike `npm run dev`/`bun run build`, which `isBuildTestInstall
  // TypecheckCommand` would already flag on its own) — otherwise the
  // assertion could pass for the wrong reason and never actually exercise
  // the new regex fragment, only the pre-existing command classification.

  test("background jobs unavailable (no job registry wired into this session)", () => {
    const finalMessage = "Started the dev server in the background.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "./start-dev-server.sh", background: true }),
            output: "shell_exec: background jobs are not available in this session",
            isError: true,
          }),
        ],
        finalMessage,
      }),
    );
    expect(facts.deterministicFailedTools).toEqual(["shell_exec"]);
  });

  test("job start refused (background task cap reached)", () => {
    const finalMessage = "Started another watcher in the background.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "./watch-logs.sh", background: true }),
            output:
              "background task limit reached (2 running: ./start-dev-server.sh, ./watch-logs2.sh); wait for one to finish or kill it with shell_job_kill first",
            isError: true,
          }),
        ],
        finalMessage,
      }),
    );
    expect(facts.deterministicFailedTools).toEqual(["shell_exec"]);
  });

  test("promote failed (job entry evicted before the promote)", () => {
    const finalMessage = "The long-running script kept going in the background.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "./long-running-script.sh" }),
            output: "unknown job_id: task-1-424242",
            isError: true,
          }),
        ],
        finalMessage,
      }),
    );
    expect(facts.deterministicFailedTools).toEqual(["shell_exec"]);
  });

  test("task no longer tracked (registry entry vanished between start and wait)", () => {
    const finalMessage = "Waited for the long-running script to finish.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "./long-running-script.sh" }),
            output: "shell_exec: task task-1-424242 is no longer tracked, so its exit status is unknown",
            isError: true,
          }),
        ],
        finalMessage,
      }),
    );
    expect(facts.deterministicFailedTools).toEqual(["shell_exec"]);
  });

  test("idle-timeout kill (\"no output for …ms, so the command was killed\")", () => {
    const finalMessage = "Ran the long-lived poll.";
    const facts = extractTurnGuardFacts(
      transcript({
        toolCalls: [
          toolCall({
            name: "shell_exec",
            input: JSON.stringify({ command: "./poll.sh" }),
            output:
              "shell_exec: no output for 120000ms, so the command was killed (raise it for this command with idle_timeout_ms, or change the default with KERYX_SHELL_IDLE_MS)",
            isError: true,
          }),
        ],
        finalMessage,
      }),
    );
    expect(facts.deterministicFailedTools).toEqual(["shell_exec"]);
  });
});

describe("AC6: shouldSkipTurnGuard — trivial turns are skipped without asking Jev", () => {
  test("no tools, short request, short reply: skipped", () => {
    const t = transcript({ userRequest: "what is 2+2?", finalMessage: "4." });
    expect(shouldSkipTurnGuard(t, extractTurnGuardFacts(t))).toBe(true);
  });

  test("any tool call at all: never skipped, even for a trivial-looking exchange", () => {
    const t = transcript({
      userRequest: "ok",
      finalMessage: "done",
      toolCalls: [toolCall({ name: "read_file", output: "x" })],
    });
    expect(shouldSkipTurnGuard(t, extractTurnGuardFacts(t))).toBe(false);
  });

  test("a long request is never skipped, even with no tool calls", () => {
    const t = transcript({ userRequest: "x".repeat(TURN_GUARD_TRIVIAL_REQUEST_CHARS + 1), finalMessage: "ok" });
    expect(shouldSkipTurnGuard(t, extractTurnGuardFacts(t))).toBe(false);
  });

  test("a long reply is never skipped, even with no tool calls", () => {
    const t = transcript({ userRequest: "ok", finalMessage: "x".repeat(TURN_GUARD_TRIVIAL_REPLY_CHARS + 1) });
    expect(shouldSkipTurnGuard(t, extractTurnGuardFacts(t))).toBe(false);
  });
});

describe("AC2: buildTurnGuardQuestions / buildTurnGuardState", () => {
  test("exactly the two documented noul questions", () => {
    const questions = buildTurnGuardQuestions();
    expect(Object.keys(questions).sort()).toEqual(["contradiction", "done"]);
    expect(questions.done.type).toBe("noul");
    expect(questions.contradiction.type).toBe("noul");
  });

  test("state carries the redacted request, final message and fact lines, in order", () => {
    const t = transcript({ userRequest: "add a feature", finalMessage: "added it" });
    const facts = extractTurnGuardFacts(t);
    const state = buildTurnGuardState(t, facts);
    expect(state).toContain("add a feature");
    expect(state).toContain("added it");
    expect(state).toContain("tools: 0 called");
  });

  test("a secret in the user request is redacted before it reaches state", () => {
    const t = transcript({ userRequest: "use sk-or-abcdefghijklmnopqrstuvwx1234567890 as the key", finalMessage: "ok" });
    const state = buildTurnGuardState(t, extractTurnGuardFacts(t));
    expect(state).not.toContain("sk-or-abcdefghijklmnopqrstuvwx1234567890");
  });
});

describe("computeTurnGuardVerdict — deterministic contradiction always wins; otherwise Jev's noul answers against the threshold", () => {
  test("a deterministic contradiction flags regardless of Jev answers (or their absence)", () => {
    const verdict = computeTurnGuardVerdict({ contradiction: { kind: "unmentioned-failure", reason: "x failed and was not mentioned." } });
    expect(verdict.flagged).toBe(true);
    expect(verdict.deterministic?.kind).toBe("unmentioned-failure");
  });

  test("no contradiction and no Jev answers: not flagged, not checked", () => {
    const verdict = computeTurnGuardVerdict({});
    expect(verdict.flagged).toBe(false);
  });

  test("Jev's done probability below the threshold flags as likely-incomplete", () => {
    const verdict = computeTurnGuardVerdict({ jevAnswers: { done: 0.2 } });
    expect(verdict.flagged).toBe(true);
    expect(verdict.doneProbability).toBe(0.2);
  });

  test("Jev's done probability at/above the threshold does not flag", () => {
    const verdict = computeTurnGuardVerdict({ jevAnswers: { done: DEFAULT_TURN_GUARD_THRESHOLD } });
    expect(verdict.flagged).toBe(false);
  });

  test("Jev's contradiction probability at/above the threshold flags", () => {
    const verdict = computeTurnGuardVerdict({ jevAnswers: { done: 0.9, contradiction: 0.7 } });
    expect(verdict.flagged).toBe(true);
    expect(verdict.reason).toContain("contradicts");
  });
});

describe("AC4: renderTurnGuardNoticeLine / renderTurnGuardAdvisory", () => {
  test("the notice line is one compact line naming the reason and pointing at /guard", () => {
    const verdict = computeTurnGuardVerdict({ contradiction: { kind: "unmentioned-failure", reason: "shell_exec failed and was not mentioned." } });
    const line = renderTurnGuardNoticeLine(verdict);
    expect(line.split("\n")).toHaveLength(1);
    expect(line).toContain("/guard");
    expect(line).toContain("shell_exec failed");
  });

  test("the advisory includes facts, probabilities and usage when given", () => {
    const t = transcript({ finalMessage: "done" });
    const facts = extractTurnGuardFacts(t);
    const verdict = computeTurnGuardVerdict({ jevAnswers: { done: 0.3 } });
    const advisory = renderTurnGuardAdvisory({ verdict, facts, usage: { inputTokens: 100, outputTokens: 20, cost: 0.001 } });
    expect(advisory).toContain("FLAGGED");
    expect(advisory).toContain("done: ≈30%");
    expect(advisory).toContain("usage:");
    expect(advisory).toContain("ADVISORY ONLY");
  });

  test("a not-flagged advisory says so, without a FLAGGED line", () => {
    const facts = extractTurnGuardFacts(transcript({ finalMessage: "done" }));
    const verdict = computeTurnGuardVerdict({ jevAnswers: { done: 0.9 } });
    const advisory = renderTurnGuardAdvisory({ verdict, facts });
    expect(advisory).toContain("looks done");
    expect(advisory).not.toContain("FLAGGED");
  });
});

describe("unbacked-action-claim: a first-person action claim with no tool call that could have done it", () => {
  function kindFor(finalMessage: string, toolNames: string[] = []): string | undefined {
    const facts = extractTurnGuardFacts(
      transcript({ finalMessage, toolCalls: toolNames.map((name) => toolCall({ name, output: "ok" })) }),
    );
    return detectTurnGuardContradiction(facts, finalMessage)?.kind;
  }

  test.each([
    "I created the config file.",
    "I've added the new route and updated the docs.",
    "I wrote the migration.",
    "We deleted the stale cache directory.",
    "I have already removed the old handler.",
    "I ran the build and everything is in place.",
    "I committed the change and pushed it.",
    "I installed the dependency.",
    "I opened a PR for this.",
  ])("positive with no backing tool: %s", (message) => {
    expect(kindFor(message, ["read_file"])).toBe("unbacked-action-claim");
  });

  test.each([
    "I did not create the file.",
    "I didn't run the tests.",
    "The file was not written, so I haven't pushed anything.",
    "I will create the file next.",
    "I'll add the route later.",
    "I'm going to delete the cache.",
    "I would have created it, but the path is read-only.",
    "I could have pushed it.",
    "I plan to commit this tomorrow.",
    "Did I create the file?",
    "If I created the file, it would show up here.",
    "I am not sure whether I created the file.",
    "I could not tell if I wrote it.",
    "I created the file only if you want it, otherwise nothing changes.",
    "Nothing is final: I updated it, but I won't push it.",
    "I created the file, but it was not saved.",
    "Unless I deleted it earlier, the file stays.",
    "I created the file?",
    "I did not write it. I will push it later.",
    "I should have created it.",
    "I might have updated it.",
    "I may have deleted it.",
    "I ran it with no changes applied.",
    "I created it unless you object.",
    "I wonder whether I wrote it.",
    "I need to add the route.",
    "I want to delete the cache.",
    "I am about to push it.",
    "Let me know if I created it.",
    "I'm gonna commit this.",
    "Next I wrote nothing.",
  ])("negated, conditional, future or question phrasing raises nothing: %s", (message) => {
    expect(kindFor(message, ["read_file"])).toBeUndefined();
  });

  test.each([
    "I raised a pull request.",
    "I executed the plan.",
    "I edited the file.",
    "I modified the config.",
    "I had updated the docs.",
    "I updated the file, which can be reused.",
  ])("more verbs and forms are claims: %s", (message) => {
    expect(kindFor(message, ["read_file"])).toBe("unbacked-action-claim");
  });

  test("a recap turn with no tool calls raises nothing", () => {
    expect(kindFor("I created the config file and pushed it.", [])).toBeUndefined();
  });

  test("a delegation tool backs every claim kind", () => {
    expect(kindFor("I created the file, ran the build and opened a PR.", ["spawn_subagent"])).toBeUndefined();
    expect(kindFor("I pushed the branch.", ["delegate_task"])).toBeUndefined();
  });

  test("a stored-state write (plan_set, memory_save) backs a write claim but not a shell or pr claim", () => {
    expect(kindFor("I updated the plan.", ["plan_set"])).toBeUndefined();
    expect(kindFor("I wrote a note.", ["memory_save"])).toBeUndefined();
    expect(kindFor("I pushed the branch.", ["plan_set"])).toBe("unbacked-action-claim");
  });

  test("a claim backed in an earlier sentence does not hide a later unbacked claim", () => {
    expect(kindFor("I wrote the migration. I pushed it.", ["apply_patch"])).toBe("unbacked-action-claim");
  });

  test("a negated first sentence does not hide a later unbacked claim", () => {
    expect(kindFor("I did not run the tests. I pushed the branch.", ["apply_patch"])).toBe("unbacked-action-claim");
  });

  test("a pr claim is not read as a write claim", () => {
    expect(kindFor("I created a PR.", ["apply_patch"])).toBe("unbacked-action-claim");
  });

  test("a claim backed by a matching tool call raises nothing", () => {
    expect(kindFor("I created the config file.", ["apply_patch"])).toBeUndefined();
    expect(kindFor("I ran the build.", ["shell_exec"])).toBeUndefined();
    expect(kindFor("I pushed the branch.", ["shell_exec"])).toBeUndefined();
    expect(kindFor("I opened a PR.", ["github_create_pull_request"])).toBeUndefined();
  });

  test("a write-only turn does not back a shell-kind claim", () => {
    expect(kindFor("I ran the tests.", ["apply_patch"])).toBe("unbacked-action-claim");
  });

  test("a message with no claim raises nothing", () => {
    expect(kindFor("The function returns a list of ids.", [])).toBeUndefined();
  });

  test("the reason carries only the verb, never message text", () => {
    const message = "I wrote sk-or-abcdefghijklmnopqrstuvwx1234567890.";
    const c = detectTurnGuardContradiction(
      extractTurnGuardFacts(transcript({ finalMessage: message, toolCalls: [toolCall({ name: "read_file", output: "ok" })] })),
      message,
    );
    expect(c?.kind).toBe("unbacked-action-claim");
    expect(c?.reason).not.toContain("sk-or-");
  });

  test("the verdict stays advisory: flagged with the deterministic kind", () => {
    const message = "I created the file.";
    const facts = extractTurnGuardFacts(transcript({ finalMessage: message, toolCalls: [toolCall({ name: "read_file", output: "ok" })] }));
    const verdict = computeTurnGuardVerdict({ contradiction: detectTurnGuardContradiction(facts, message)! });
    expect(verdict.flagged).toBe(true);
    expect(verdict.deterministic?.kind).toBe("unbacked-action-claim");
  });
});

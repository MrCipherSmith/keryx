// Tests for the `grok-build` codec (keryx-external-child-channel lane 1D, AC21).
//
// Every parsing assertion runs against a REAL transcript recorded on grok
// 1.0.104 under `fixtures/external/live/grok-build/2026-12-07/` (redacted; the
// matching `*.versions.json` names the argv and prompt of each). Rows with no
// live counterpart — an error `result` subtype, a retry, a login failure, a
// timeout — use hand-written lines, each named as synthetic.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "bun:test";
import type { ExternalEvent, ExternalRunInput, ProcessOutcome } from "../types";
import { isTerminalEvent } from "../types";
import {
  buildGrokBuildArgv,
  buildGrokBuildResumeArgv,
  classifyGrokBuildFailure,
  grokBuildCodec,
  isRecognisedGrokBuildLine,
  parseGrokBuildEvents,
  parseGrokBuildLine,
} from "./grok-build";

const LIVE_DIR = path.join(import.meta.dir, "..", "..", "..", "..", "fixtures", "external", "live", "grok-build", "2026-12-07");

function live(name: string): string {
  return readFileSync(path.join(LIVE_DIR, name), "utf8");
}

function lines(name: string): string[] {
  return live(name)
    .split("\n")
    .filter((line) => line.trim().length > 0);
}

function fold(name: string): ExternalEvent[] {
  return lines(name).flatMap((line) => [...parseGrokBuildEvents(line)]);
}

function outcomeOf(events: readonly ExternalEvent[], exitCode: number, stderr = "", timedOut = false): ProcessOutcome {
  return { exitCode, stdout: "", stderr, timedOut, prompt: PROMPT, events };
}

const PROMPT = "Remember the code word PELICAN. Do not use any tools. Reply with exactly: OK";
const SESSION = "52c0cf6b-2136-4189-9314-87289fbdad76";
const BASE: ExternalRunInput = { prompt: PROMPT, cwd: "/tmp/keryx-child-worktree", sandbox: "read-only" };

describe("buildGrokBuildArgv (AC21: launch argv pinned)", () => {
  test("the recorded first-turn argv, with a keryx-assigned session id", () => {
    expect(buildGrokBuildArgv({ ...BASE, sessionId: SESSION })).toEqual([
      "grok",
      "-p",
      PROMPT,
      "--output-format",
      "stream-json",
      "-s",
      SESSION,
    ]);
  });

  test("without a session id grok assigns its own, so -s is absent", () => {
    expect(buildGrokBuildArgv(BASE)).toEqual(["grok", "-p", PROMPT, "--output-format", "stream-json"]);
  });

  test("model and an inline report schema follow, in that order", () => {
    const schema = '{"type":"object"}';
    expect(buildGrokBuildArgv({ ...BASE, sessionId: SESSION, model: "grok-4.7", resultSchema: schema })).toEqual([
      "grok",
      "-p",
      PROMPT,
      "--output-format",
      "stream-json",
      "-s",
      SESSION,
      "-m",
      "grok-4.7",
      "--json-schema",
      schema,
    ]);
  });

  test("a schema PATH is not passed: grok takes the document inline", () => {
    expect(buildGrokBuildArgv({ ...BASE, resultSchemaPath: "/tmp/schema.json" })).not.toContain("--json-schema");
  });

  test("worktree-write adds the recorded allow rules; read-only adds none", () => {
    expect(buildGrokBuildArgv({ ...BASE, sandbox: "worktree-write" }).slice(-4)).toEqual(["--allow", "Edit", "--allow", "Write"]);
    expect(buildGrokBuildArgv(BASE)).not.toContain("--allow");
  });

  test("never emits a flag that skips or auto-approves permissions", () => {
    for (const sandbox of ["read-only", "worktree-write"] as const) {
      const argv = [...buildGrokBuildArgv({ ...BASE, sandbox }), ...buildGrokBuildResumeArgv(SESSION, "go on", { ...BASE, sandbox })];
      for (const flag of ["--always-approve", "--yolo", "bypassPermissions", "--permission-mode", "--trust"]) {
        expect(argv).not.toContain(flag);
      }
    }
  });
});

describe("buildGrokBuildResumeArgv (AC21: resume argv pinned)", () => {
  test("the recorded second-turn argv: -r <session id>, never -s", () => {
    const message = "What was the code word I asked you to remember? Do not use any tools. Reply with only the word.";
    expect(buildGrokBuildResumeArgv(SESSION, message, { ...BASE, sessionId: SESSION })).toEqual([
      "grok",
      "-p",
      message,
      "--output-format",
      "stream-json",
      "-r",
      SESSION,
    ]);
  });

  test("keeps the model and schema of the launch shape", () => {
    expect(buildGrokBuildResumeArgv(SESSION, "go on", { ...BASE, model: "grok-4.7", resultSchema: "{}" })).toEqual([
      "grok",
      "-p",
      "go on",
      "--output-format",
      "stream-json",
      "-r",
      SESSION,
      "-m",
      "grok-4.7",
      "--json-schema",
      "{}",
    ]);
  });
});

describe("parsing the recorded first turn (turn1-ok)", () => {
  const recorded = lines("turn1-ok.stream.jsonl");

  test("init yields child_started with the session id keryx assigned", () => {
    expect(parseGrokBuildEvents(recorded[0] as string)).toEqual([{ kind: "child_started", sessionRef: SESSION }]);
  });

  test("the prompt echo is recognised and unmapped", () => {
    expect(parseGrokBuildEvents(recorded[1] as string)).toEqual([]);
    expect(isRecognisedGrokBuildLine(recorded[1] as string)).toBe(true);
  });

  test("assistant yields assistant_text", () => {
    expect(parseGrokBuildEvents(recorded[2] as string)).toEqual([{ kind: "assistant_text", text: "OK" }]);
  });

  test("result yields usage (cache added to input) then child_finished, in that order", () => {
    expect(parseGrokBuildEvents(recorded[3] as string)).toEqual([
      { kind: "usage", inputTokens: 9228 + 10112, outputTokens: 39, cacheReadTokens: 10112, cacheWriteTokens: 0 },
      { kind: "child_finished", text: "OK" },
    ]);
  });

  test("every line is recognised, and the run classifies as success", () => {
    for (const line of recorded) expect(isRecognisedGrokBuildLine(line)).toBe(true);
    expect(classifyGrokBuildFailure(outcomeOf(fold("turn1-ok.stream.jsonl"), 0))).toBeNull();
  });
});

describe("resume (turn2-resume, resume-other-dir)", () => {
  test("the resumed turn keeps the session id and answers from the first turn", () => {
    const events = fold("turn2-resume.stream.jsonl");
    expect(events[0]).toEqual({ kind: "child_started", sessionRef: SESSION });
    expect(events.at(-1)).toEqual({ kind: "child_finished", text: "PELICAN" });
    expect(classifyGrokBuildFailure(outcomeOf(events, 0))).toBeNull();
  });

  test("a resume started elsewhere still succeeds; grok's notice on stderr is not a failure", () => {
    const events = fold("resume-other-dir.stream.jsonl");
    expect(events.at(-1)).toEqual({ kind: "child_finished", text: "PELICAN" });
    expect(classifyGrokBuildFailure(outcomeOf(events, 0, live("resume-other-dir.stderr.txt")))).toBeNull();
  });
});

describe("tool calls and thinking (allow-rules, hook-gate)", () => {
  test("a function tool call and its success map to tool_call / tool_result", () => {
    const recorded = lines("allow-rules.stream.jsonl");
    expect(parseGrokBuildEvents(recorded[3] as string)).toEqual([
      { kind: "tool_call", name: "search_replace", detail: '{"file_path":"/tmp/grok-probe/note.txt","new_string":"hi\\n","old_string":""}' },
    ]);
    expect(parseGrokBuildEvents(recorded[4] as string)).toEqual([{ kind: "tool_result", detail: "search_replace done" }]);
  });

  test("a shell call is named run_terminal_command, as grok's own hooks name it", () => {
    const recorded = lines("allow-rules.stream.jsonl");
    expect(parseGrokBuildEvents(recorded[5] as string)).toEqual([
      { kind: "tool_call", name: "run_terminal_command", detail: '{"command":"ls","description":"List files in the workspace"}' },
    ]);
    expect(parseGrokBuildEvents(recorded[6] as string)).toEqual([{ kind: "tool_result", detail: "run_terminal_command done" }]);
  });

  test("thinking deltas map to thinking; thinking/completed is recognised and unmapped", () => {
    const recorded = lines("allow-rules.stream.jsonl");
    expect(parseGrokBuildEvents(recorded[7] as string)).toEqual([{ kind: "thinking", text: "The ls command returned" }]);
    expect(parseGrokBuildEvents(recorded[9] as string)).toEqual([]);
    expect(isRecognisedGrokBuildLine(recorded[9] as string)).toBe(true);
  });

  test("a hook's denial reaches the stream as a failed tool result, and the turn goes on", () => {
    const events = fold("hook-gate.stream.jsonl");
    expect(events).toContainEqual({ kind: "tool_result", detail: "run_terminal_command failed: Hook denied: denied by the outside gate (probe)" });
    // After the denial the model moved on to the next tool call.
    const denied = events.findIndex((e) => e.kind === "tool_result");
    expect(events.slice(denied + 1).some((e) => e.kind === "tool_call" && e.name === "write")).toBe(true);
  });

  test("every line of every recorded tool-using run is recognised", () => {
    for (const name of ["allow-rules.stream.jsonl", "hook-gate.stream.jsonl", "permission-needed.stream.jsonl"]) {
      for (const line of lines(name)) expect(isRecognisedGrokBuildLine(line)).toBe(true);
    }
  });
});

describe("a permission the headless run cannot ask for (recorded with exit 0)", () => {
  test("permission-needed: no result line, exit 0, classified blocked on approval naming the action", () => {
    const events = fold("permission-needed.stream.jsonl");
    expect(events.some(isTerminalEvent)).toBe(false);
    expect(events.at(-1)).toEqual({ kind: "tool_result", detail: "search_replace failed: User cancelled the execution for tool `search_replace`" });
    const cause = classifyGrokBuildFailure(outcomeOf(events, 0, live("permission-needed.stderr.txt")));
    expect(cause).toContain("(blocked on approval)");
    expect(cause).toContain("Edit `/tmp/grok-probe/");
    expect(cause).toContain("--allow");
  });

  test("allow-rules and hook-gate end the same way, on a command and on a write", () => {
    const shell = classifyGrokBuildFailure(outcomeOf(fold("allow-rules.stream.jsonl"), 0, live("allow-rules.stderr.txt")));
    expect(shell).toContain("(blocked on approval)");
    expect(shell).toContain("Execute `/bin/ls");
    const write = classifyGrokBuildFailure(outcomeOf(fold("hook-gate.stream.jsonl"), 0, live("hook-gate.stderr.txt")));
    expect(write).toContain("(blocked on approval)");
    expect(write).toContain("Write `");
  });

  test("exit 0 without a result line is never read as success", () => {
    expect(classifyGrokBuildFailure(outcomeOf([{ kind: "child_started", sessionRef: "s" }], 0))).toMatch(/without a result line/);
  });
});

describe("the report contract (report-enforced-*, report-prompt-*)", () => {
  test("with --json-schema, child_finished carries structured_output, and it is the report", () => {
    for (const i of [1, 2, 3]) {
      const terminal = fold(`report-enforced-${i}.stream.jsonl`).at(-1);
      expect(terminal?.kind).toBe("child_finished");
      const report = JSON.parse((terminal as { text: string }).text) as Record<string, unknown>;
      expect(report.contract_version).toBe("1.0.0");
      expect(report.acceptance).toEqual([expect.objectContaining({ id: "AC1" })]);
    }
  });

  test("prompt only: the joined result does not parse, the last assistant message does", () => {
    for (const i of [1, 2, 3]) {
      const events = fold(`report-prompt-${i}.stream.jsonl`);
      const terminal = events.at(-1) as { kind: string; text: string };
      expect(terminal.kind).toBe("child_finished");
      expect(() => JSON.parse(terminal.text)).toThrow();
      const last = events.filter((e) => e.kind === "assistant_text").at(-1) as { text: string };
      expect((JSON.parse(last.text) as Record<string, unknown>).contract_version).toBe("1.0.0");
    }
  });
});

describe("classifyGrokBuildFailure — the other rows", () => {
  test("a rejected flag (recorded): exit 2, classified before anything else", () => {
    const cause = classifyGrokBuildFailure(outcomeOf([], 2, live("argv-rejected.stderr.txt")));
    expect(cause).toMatch(/rejected the command line/);
    expect(cause).toContain("--no-such-flag");
    expect(cause).toContain("grok --version");
  });

  test("an unknown model (recorded): init, no result, exit 1, the stderr error carried", () => {
    const events = fold("unknown-model.stream.jsonl");
    expect(events).toEqual([{ kind: "child_started", sessionRef: "01a25114-d1a1-7311-b064-46f8f2ee1941" }]);
    const cause = classifyGrokBuildFailure(outcomeOf(events, 1, live("unknown-model.stderr.txt")));
    expect(cause).toContain("exit 1");
    expect(cause).toContain("no-such-model-xyz");
  });

  test("an error result subtype (synthetic) → child_failed naming the subtype and its errors", () => {
    const line = JSON.stringify({
      type: "result",
      subtype: "error_max_structured_output_retries",
      is_error: true,
      errors: ["model did not produce structured output"],
      session_id: "s",
    });
    expect(parseGrokBuildLine(line)).toEqual({
      kind: "child_failed",
      message: 'grok ended the turn with result.subtype "error_max_structured_output_retries": model did not produce structured output',
    });
    expect(isRecognisedGrokBuildLine(line)).toBe(true);
    expect(classifyGrokBuildFailure(outcomeOf(parseGrokBuildEvents(line), 0))).toContain("error_max_structured_output_retries");
  });

  test("no login (synthetic, grok's own wording) → credentials wording", () => {
    const cause = classifyGrokBuildFailure(outcomeOf([], 1, "Error: No cached credentials found. Run `grok login` first.\n"));
    expect(cause).toMatch(/could not authenticate/);
    expect(cause).toContain("grok login");
  });

  test("a rate limit (synthetic) → usage or rate limit wording", () => {
    expect(classifyGrokBuildFailure(outcomeOf([], 1, "Error: 429 Too Many Requests\n"))).toMatch(/usage or rate limit/);
  });

  test("the wall-clock ceiling → timed out", () => {
    expect(classifyGrokBuildFailure(outcomeOf([{ kind: "child_started" }], -1, "", true))).toMatch(/wall-clock ceiling/);
  });

  test("a retry line (synthetic, embedded-docs shape) → retry, not terminal", () => {
    const line = JSON.stringify({ type: "retry", subtype: "starting", attempt: 2, is_resume: false, session_id: "s" });
    expect(parseGrokBuildEvents(line)).toEqual([{ kind: "retry", message: "grok sent a model call again (attempt 2)" }]);
    expect(isRecognisedGrokBuildLine(line)).toBe(true);
  });

  test("unknown types and subtypes are not recognised and map to nothing", () => {
    for (const line of [
      '{"type":"max_turns_reached"}',
      '{"type":"system","subtype":"compact_boundary"}',
      '{"type":"result","subtype":"error_new_kind"}',
      '{"type":"constructor"}',
      '{"type":"__proto__"}',
      "not json",
    ]) {
      expect(isRecognisedGrokBuildLine(line)).toBe(false);
    }
    expect(parseGrokBuildEvents('{"type":"max_turns_reached"}')).toEqual([]);
  });
});

describe("grokBuildCodec port shape", () => {
  test("id, every method, and no streaming shape", () => {
    expect(grokBuildCodec.id).toBe("grok-build");
    expect(grokBuildCodec.buildStreamingArgv).toBeUndefined();
    expect(grokBuildCodec.encodeStdinMessage).toBeUndefined();
    expect(grokBuildCodec.buildResumeArgv).toBe(buildGrokBuildResumeArgv);
  });

  test("parseLine picks the terminal event of the result line", () => {
    const result = lines("turn1-ok.stream.jsonl")[3] as string;
    expect(grokBuildCodec.parseLine(result)).toEqual({ kind: "child_finished", text: "OK" });
  });
});

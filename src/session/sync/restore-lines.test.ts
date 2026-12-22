import { describe, expect, test } from "bun:test";
import { type RestoreLineResult, restoreUploadedLine, restoreUploadedLines } from "./restore-lines";
import type { UploadLine } from "./upload-serializer";

/** One uploaded line carrying every field the upload form allows. */
const FULL: UploadLine = {
  role: "user",
  content: "typed on the origin machine",
  ts: "2026-12-06T10:00:00.000Z",
  kind: "message",
  source: "telegram",
  provenance: "harness",
  injected: true,
  toolCalls: [{ id: "call_1", name: "shell_exec", arguments: '{"command":"ls"}' }],
  toolCallId: "call_0",
  isError: true,
  collapsed: true,
  trailStep: 3,
  packed: true,
  terminalContinuation: true,
  outputWithheld: true,
};

const reasonOf = (line: unknown, index = 0): string | undefined => {
  const result = restoreUploadedLine(line, index);
  return result.ok ? undefined : result.error.reason;
};

describe("an uploaded line becomes a history line", () => {
  test("every allowed field is carried, the line is marked restored, and the write-time kind is left to the store", () => {
    const result = restoreUploadedLine(FULL, 0);

    expect(result).toEqual({
      ok: true,
      message: {
        role: "user",
        content: "typed on the origin machine",
        ts: "2026-12-06T10:00:00.000Z",
        source: "telegram",
        provenance: "harness",
        injected: true,
        toolCalls: [{ id: "call_1", name: "shell_exec", arguments: '{"command":"ls"}' }],
        toolCallId: "call_0",
        isError: true,
        collapsed: true,
        trailStep: 3,
        packed: true,
        terminalContinuation: true,
        outputWithheld: true,
        restored: true,
      },
    });
  });

  test("a minimal line gets only its role, its text and the restored mark", () => {
    for (const role of ["system", "user", "assistant", "tool"] as const) {
      expect(restoreUploadedLine({ role, content: "" }, 4)).toEqual({ ok: true, message: { role, content: "", restored: true } });
    }
  });

  test("a key outside the allowlist is left behind, and so is a value of the wrong kind for an optional field", () => {
    const result = restoreUploadedLine(
      {
        role: "assistant", content: "text", futureField: "x", slateFrame: true, restored: false,
        ts: 12, source: "email", provenance: "root", injected: "yes", toolCallId: "", isError: 1, collapsed: "true",
        trailStep: 0, packed: null, terminalContinuation: {}, outputWithheld: "true",
        toolCalls: [{ id: "c", name: "n", arguments: "{}", futureCallField: "y" }],
      },
      0,
    );

    expect(result).toEqual({
      ok: true,
      message: { role: "assistant", content: "text", toolCalls: [{ id: "c", name: "n", arguments: "{}" }], restored: true },
    });
  });

  test("an optional field of the right kind with a value the upload form does not write is left behind too", () => {
    const bare: RestoreLineResult = { ok: true, message: { role: "tool", content: "out", restored: true } };
    // A step is a whole number above zero; a time and a call identifier are text that is not empty.
    for (const trailStep of [1.5, -1, 0, Number.NaN, Number.POSITIVE_INFINITY, "3", true]) {
      expect(restoreUploadedLine({ role: "tool", content: "out", trailStep }, 0)).toEqual(bare);
    }
    expect(restoreUploadedLine({ role: "tool", content: "out", ts: "" }, 0)).toEqual(bare);
    expect(restoreUploadedLine({ role: "tool", content: "out", toolCallId: "" }, 0)).toEqual(bare);
    // The smallest values that are kept.
    expect(restoreUploadedLine({ role: "tool", content: "out", trailStep: 1, ts: "t", toolCallId: "c" }, 0)).toEqual({
      ok: true,
      message: { role: "tool", content: "out", ts: "t", toolCallId: "c", trailStep: 1, restored: true },
    });
  });

  test("the message is a new object: changing it does not change the downloaded line", () => {
    const line = { role: "assistant", content: "x", toolCalls: [{ id: "c", name: "n", arguments: "{}" }] };
    const result = restoreUploadedLine(line, 0);
    if (!result.ok) throw new Error("expected the line to be accepted");
    result.message.toolCalls?.push({ id: "d", name: "m", arguments: "" });
    expect(line.toolCalls).toHaveLength(1);
  });
});

describe("a line that is not a valid uploaded line is refused, never skipped", () => {
  const refusals: ReadonlyArray<readonly [string, unknown, RegExp]> = [
    ["a string", "role: user", /not a JSON object/],
    ["null", null, /not a JSON object/],
    ["an array", [{ role: "user", content: "x" }], /not a JSON object/],
    ["an unknown role", { role: "wizard", content: "x" }, /unknown role/],
    ["no role", { content: "x" }, /unknown role/],
    ["a text that is not a string", { role: "user", content: 7 }, /content is not text/],
    ["no text", { role: "user" }, /content is not text/],
    ["tool calls that are not a list", { role: "assistant", content: "", toolCalls: { id: "c" } }, /tool calls/],
    ["an empty list of tool calls", { role: "assistant", content: "", toolCalls: [] }, /tool calls/],
    ["a tool call that is not an object", { role: "assistant", content: "", toolCalls: ["c"] }, /tool call 0/],
    ["a tool call without an id", { role: "assistant", content: "", toolCalls: [{ name: "n", arguments: "{}" }] }, /tool call 0/],
    ["a tool call with an empty name", { role: "assistant", content: "", toolCalls: [{ id: "c", name: "n", arguments: "{}" }, { id: "d", name: "", arguments: "{}" }] }, /tool call 1/],
    ["tool-call arguments that are not text", { role: "assistant", content: "", toolCalls: [{ id: "c", name: "n", arguments: { command: "ls" } }] }, /tool call 0/],
    ["a reasoning key", { role: "assistant", content: "x", reasoning: { text: "why" } }, /reasoning/],
    ["a reasoning key with no value", { role: "assistant", content: "x", reasoning: null }, /reasoning/],
    ["a spill path key", { role: "tool", content: "x", spillPath: "/somewhere/out.txt" }, /spillPath/],
  ];

  for (const [name, line, pattern] of refusals) {
    test(name, () => {
      const result = restoreUploadedLine(line, 5);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.index).toBe(5);
      expect(result.error.reason).toMatch(pattern);
    });
  }

  test("the reason never repeats the line's text or a key's value", () => {
    const secret = "SECRET-LINE-TEXT-MARKER";
    for (const line of [
      { role: secret, content: secret },
      { role: "user", content: { secret } },
      { role: "tool", content: "x", spillPath: secret },
      { role: "assistant", content: "x", reasoning: { text: secret } },
      { role: "assistant", content: "", toolCalls: [{ id: secret, name: 4, arguments: secret }] },
    ]) {
      const reason = reasonOf(line);
      expect(reason).toBeDefined();
      expect(reason).not.toContain(secret);
    }
  });
});

describe("a list of uploaded lines", () => {
  test("all lines convert in order and the lines whose output was withheld are counted", () => {
    const result = restoreUploadedLines([
      { role: "user", content: "a" },
      { role: "tool", content: "b", toolCallId: "c1", outputWithheld: true },
      { role: "tool", content: "c", toolCallId: "c2", outputWithheld: true },
      { role: "assistant", content: "d" },
    ]);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.messages.map((message) => message.content)).toEqual(["a", "b", "c", "d"]);
    expect(result.messages.every((message) => message.restored === true)).toBe(true);
    expect(result.messages.every((message) => !("spillPath" in message) && !("reasoning" in message) && !("slateFrame" in message))).toBe(true);
    expect(result.withheldOutputs).toBe(2);
  });

  test("no lines give no messages", () => {
    expect(restoreUploadedLines([])).toEqual({ ok: true, messages: [], withheldOutputs: 0 });
  });

  test("the first invalid line refuses the whole list and names its index", () => {
    const result = restoreUploadedLines([{ role: "user", content: "a" }, { role: "user", content: "b" }, { role: "wizard", content: "c" }, { role: "user" }]);

    expect(result).toEqual({ ok: false, error: { index: 2, reason: expect.stringMatching(/unknown role/) as unknown as string } });
  });
});

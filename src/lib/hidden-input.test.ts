// One hidden-line reader for the commands that ask for a secret on a terminal
// (review finding ARC-R3-W5-F-001). A fake terminal records raw mode and the
// listener; no real stdin is touched.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { readHiddenLine, type HiddenInputStream } from "./hidden-input";

function fakeTerminal(): { input: HiddenInputStream; output: string[]; type: (text: string) => void; state: () => { raw: boolean; listeners: number; paused: boolean } } {
  let listener: ((chunk: Buffer) => void) | undefined;
  let raw = false;
  let paused = true;
  const output: string[] = [];
  const input: HiddenInputStream = {
    setRawMode: (mode) => {
      raw = mode;
    },
    resume: () => {
      paused = false;
    },
    pause: () => {
      paused = true;
    },
    on: (_event, fn) => {
      listener = fn;
    },
    off: (_event, fn) => {
      if (listener === fn) listener = undefined;
    },
  };
  return {
    input,
    output,
    type: (text) => listener?.(Buffer.from(text, "utf8")),
    state: () => ({ raw, listeners: listener === undefined ? 0 : 1, paused }),
  };
}

describe("readHiddenLine", () => {
  test("reads a line without echoing it and puts the terminal back", async () => {
    const terminal = fakeTerminal();
    const pending = readHiddenLine({ question: "Key: ", input: terminal.input, output: { write: (text) => terminal.output.push(text) } });
    expect(terminal.state()).toEqual({ raw: true, listeners: 1, paused: false });

    terminal.type("sk-test-only-");
    terminal.type("secret\r");

    expect(await pending).toBe("sk-test-only-secret");
    expect(terminal.state()).toEqual({ raw: false, listeners: 0, paused: true });
    // Only the prompt and the closing newline are written: the typed text is never echoed.
    expect(terminal.output).toEqual(["Key: ", "\n"]);
  });

  test("Backspace edits, and Enter, a newline and Ctrl+D each submit", async () => {
    for (const end of ["\r", "\n", "\u0004"]) {
      const terminal = fakeTerminal();
      const pending = readHiddenLine({ question: "", input: terminal.input, output: { write: () => {} } });
      terminal.type(`abcd\u007f\b${end}ignored`);
      expect(await pending).toBe("ab");
    }
  });

  test("Ctrl+C rejects with `cancelled`, carries nothing typed, and restores the terminal", async () => {
    const terminal = fakeTerminal();
    const pending = readHiddenLine({ question: "", input: terminal.input, output: { write: () => {} } });
    terminal.type("sk-test-only-typed");
    terminal.type("\u0003");

    const error = await pending.then(() => undefined, (rejected: unknown) => rejected as Error);
    expect(error?.message).toBe("cancelled");
    expect(String(error?.stack)).not.toContain("sk-test-only-typed");
    expect(terminal.state()).toEqual({ raw: false, listeners: 0, paused: true });
  });

  test("input after the line ended is ignored", async () => {
    const terminal = fakeTerminal();
    const pending = readHiddenLine({ question: "", input: terminal.input, output: { write: () => {} } });
    terminal.type("one\r");
    terminal.type("two\r");
    expect(await pending).toBe("one");
  });
});

describe("the two secret prompts share the reader (ARC-R3-W5-F-001)", () => {
  const code = (file: string): string => readFileSync(path.join(import.meta.dir, "..", "commands", file), "utf8");

  test("neither providers nor assistant carries a raw-mode loop of its own", () => {
    for (const file of ["providers.ts", "assistant.ts"]) {
      const text = code(file);
      expect(text).toContain("readHiddenLine(");
      expect(text).not.toContain("setRawMode");
    }
  });
});

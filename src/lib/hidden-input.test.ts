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

  test("a chunk after the line ended is not appended (the terminal is already detached)", async () => {
    const terminal = fakeTerminal();
    const pending = readHiddenLine({ question: "", input: terminal.input, output: { write: () => {} } });
    terminal.type("one\r");
    terminal.type("two\r");
    expect(await pending).toBe("one");
  });

  test("late input reaching a listener that is still attached is ignored (done guard)", async () => {
    // A terminal whose `off` is a no-op: the listener keeps receiving chunks after finish.
    let listener: ((chunk: Buffer) => void) | undefined;
    const input: HiddenInputStream = {
      setRawMode: () => {},
      resume: () => {},
      pause: () => {},
      on: (_event, fn) => {
        listener = fn;
      },
      off: () => {},
    };
    const writes: string[] = [];
    const pending = readHiddenLine({ question: "", input, output: { write: (text) => writes.push(text) } });
    listener?.(Buffer.from("one\r", "utf8"));
    listener?.(Buffer.from("two\r\u0003", "utf8"));
    expect(await pending).toBe("one");
    // The second Enter and the Ctrl+C must not run the teardown (or the closing newline) again.
    expect(writes).toEqual(["", "\n"]);
  });

  test("terminal escape sequences (arrows, Home/End, SS3, Delete) are dropped, also when split across chunks", async () => {
    const terminal = fakeTerminal();
    const pending = readHiddenLine({ question: "", input: terminal.input, output: { write: () => {} } });
    terminal.type("ab\u001b[A\u001b[1;5C");
    terminal.type("c\u001bOH\u001b[3~d");
    terminal.type("\u001b");
    terminal.type("[");
    terminal.type("2");
    terminal.type("0~e\u001bOF");
    terminal.type("\u001b");
    terminal.type("O");
    terminal.type("Af\r");
    expect(await pending).toBe("abcdef");
  });

  test("a lone Esc does not swallow Enter, a newline or Ctrl+D: each still submits", async () => {
    for (const end of ["\r", "\n", "\u0004"]) {
      const terminal = fakeTerminal();
      const pending = readHiddenLine({ question: "", input: terminal.input, output: { write: () => {} } });
      terminal.type(`ab\u001b${end}`);
      expect(await pending).toBe("ab");
    }
  });

  test("a lone Esc does not swallow Ctrl+C: it still cancels", async () => {
    const terminal = fakeTerminal();
    const pending = readHiddenLine({ question: "", input: terminal.input, output: { write: () => {} } });
    terminal.type("ab\u001b");
    terminal.type("\u0003");
    const error = await pending.then(() => undefined, (rejected: unknown) => rejected as Error);
    expect(error?.message).toBe("cancelled");
    expect(terminal.state()).toEqual({ raw: false, listeners: 0, paused: true });
  });

  test("a lone Esc does not swallow Backspace: it still edits", async () => {
    for (const key of ["\u007f", "\b"]) {
      const terminal = fakeTerminal();
      const pending = readHiddenLine({ question: "", input: terminal.input, output: { write: () => {} } });
      terminal.type(`abc\u001b${key}\r`);
      expect(await pending).toBe("ab");
    }
  });

  test("Alt+key (Esc then an ordinary character) drops the pair, so the character is not part of the secret", async () => {
    const terminal = fakeTerminal();
    const pending = readHiddenLine({ question: "", input: terminal.input, output: { write: () => {} } });
    terminal.type("a\u001bxb\u001b");
    terminal.type("yc\r");
    expect(await pending).toBe("abc");
  });

  test("Backspace removes one whole code point, not half of a surrogate pair", async () => {
    const terminal = fakeTerminal();
    const pending = readHiddenLine({ question: "", input: terminal.input, output: { write: () => {} } });
    terminal.type("a\u{1F600}\u007fb\u{1F600}\u{1D11E}\u007f\r");
    expect(await pending).toBe("ab\u{1F600}");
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

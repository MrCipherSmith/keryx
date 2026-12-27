import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PassThrough } from "node:stream";
import { askInTerminal, printError, printErrorText, printJson, printLine, printLines, printRow, printText } from "./terminal-print";

/** What `step` printed, one entry per call. */
function printedBy(step: () => void): string[] {
  const printed: string[] = [];
  const spies = [spyOn(console, "log"), spyOn(console, "error")].map((spy) => spy.mockImplementation((line: string) => void printed.push(line)));
  try {
    step();
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
  return printed;
}

test("printError keeps the lines of a message, but not a line break in the name of a file that could not be read", () => {
  const printed: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((line: string) => void printed.push(line));
  try {
    printError(new Error("two\nlines\u001b[2K"));
    try {
      readFileSync("/no/such\nFORGED");
    } catch (error) {
      printError(error);
    }
  } finally {
    spy.mockRestore();
  }
  expect(printed[0]).toBe("two\nlines\\x1b[2K");
  expect(printed[1]).toContain("such\\x0aFORGED");
});

test("printError puts what stands around the message on its line, escaped", () => {
  const paint = (text: string): string => `<${text}>`;
  expect(printedBy(() => printError(new Error("gone"), { before: [[paint, "x\u001b[2K"], " a\nb: "], after: " (c\nd)" }))).toEqual(["<x\\x1b[2K> a\\x0ab: gone (c\\x0ad)"]);
});

test("printText keeps the lines of a text, reads CRLF as a line end, and says whether it shows an escape", () => {
  const answers: boolean[] = [];
  const printed = printedBy(() => {
    answers.push(printText("one\r\ntwo\n"), printText("one\rtwo\u001b[2K"));
    printErrorText("one\r\ntwo\u202e");
  });
  expect(printed).toEqual(["one\ntwo\n", "one\\x0dtwo\\x1b[2K", "one\ntwo\\u202e"]);
  expect(answers).toEqual([false, true]);
});

test("a line break in a value starts no line in printLine, printRow and printLines", () => {
  const printed = printedBy(() => {
    printLine("a\nb");
    printRow("a\nb", [(text) => `<${text}>`, "c\u001b[2K"]);
    printLines(["a\nb", "c"]);
  });
  expect(printed).toEqual(["a\\x0ab", "a\\x0ab<c\\x1b[2K>", "a\\x0ab\nc"]);
});

test("askInTerminal escapes the question and returns the typed line", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const answer = askInTerminal("Post to a\nb\u202e? ", output, input);
  input.write("yes\n");
  expect(await answer).toBe("yes");
  expect(String(output.read())).toContain("Post to a\\x0ab\\u202e? ");
});

test("askInTerminal answers ifClosed when the terminal closes before a line is typed", async () => {
  const input = new PassThrough();
  const answer = askInTerminal("Publish? ", new PassThrough(), input, "closed");
  input.end();
  expect(await answer).toBe("closed");
});

test("printJson writes the value as it is, on one line or indented, and fails when stdout does", async () => {
  const written: string[] = [];
  let failure: Error | undefined;
  const spy = spyOn(process.stdout, "write").mockImplementation(((text: string, done: (error?: Error) => void) => {
    written.push(text);
    done(failure);
    return true;
  }) as typeof process.stdout.write);
  const value = { name: "a\u202e\nb" };
  try {
    await printJson(value);
    await printJson(value, 2);
    failure = new Error("EPIPE");
    await expect(printJson(value)).rejects.toThrow("EPIPE");
  } finally {
    spy.mockRestore();
  }
  expect(written.slice(0, 2)).toEqual([`${JSON.stringify(value)}\n`, `${JSON.stringify(value, null, 2)}\n`]);
});

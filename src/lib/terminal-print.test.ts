import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { printError } from "./terminal-print";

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

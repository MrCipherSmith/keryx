/**
 * Text output on its way to the terminal. A command that prints a value somebody
 * else wrote (a skill, a rule, a manifest, a source address) prints through here,
 * so no site has to know which of its values are foreign. `--json` is data and
 * goes to `console.log` as it is.
 */
import { terminalSafe, terminalSafeBlock } from "./terminal-safe";

/** One line: a line break in it came with a value, and is shown. */
export function printLine(line: string): void {
  console.log(terminalSafe(line).text);
}

/** Text with line breaks of its own. A value in it that may hold one goes through `terminalSafe` or `terminalSafeLines` first. */
export function printText(text: string): void {
  console.log(terminalSafeBlock(text).text);
}

/** {@link printLine} on stderr. */
export function printErrorLine(line: string): void {
  console.error(terminalSafe(line).text);
}

/** {@link printText} on stderr. */
export function printErrorText(text: string): void {
  console.error(terminalSafeBlock(text).text);
}

/**
 * The message of a failure, which may have lines of its own. That of a file operation has none: a line break in it is
 * part of a file name.
 */
export function printError(error: unknown): void {
  const print = error instanceof Error && "syscall" in error ? printErrorLine : printErrorText;
  print(error instanceof Error ? error.message : String(error));
}

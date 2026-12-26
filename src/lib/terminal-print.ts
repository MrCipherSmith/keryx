/**
 * Text output on its way to the terminal. A command that prints a value somebody
 * else wrote (a skill, a rule, a manifest, a source address) prints through here,
 * so no site has to know which of its values are foreign. `--json` is data and
 * goes to `console.log`, or through {@link printJson}, as it is.
 *
 * This is the only module that joins escaping and printing;
 * src/commands/terminal-output-source-guard.test.ts reads the sources and refuses another.
 */
import { createInterface } from "node:readline/promises";
import { ContainedWriteError } from "./contained-write";
import { terminalSafe, terminalSafeBlock, terminalSafeLines } from "./terminal-safe";
import { banner, heading, note, style, symbols } from "./ui";

/** A piece of a coloured line: plain, or with the colour it is shown in. The value is escaped, then coloured. */
export type RowPart = string | readonly [paint: (text: string) => string, value: string];

function renderRow(parts: readonly RowPart[]): string {
  return parts
    .map((part) => (typeof part === "string" ? terminalSafe(part).text : part[0](terminalSafe(part[1]).text)))
    .join("");
}

/** `\r\n` ends a line of text; only a `\r` that stands alone can overwrite one. */
function renderText(text: string): { text: string; escaped: boolean } {
  return terminalSafeBlock(text.replaceAll("\r\n", "\n"));
}

/** One line: a line break in it came with a value, and is shown. */
export function printLine(line: string): void {
  console.log(terminalSafe(line).text);
}

/** One line in keryx's own colours, which {@link printLine} would escape. */
export function printRow(...parts: readonly RowPart[]): void {
  console.log(renderRow(parts));
}

/** Lines composed from single values: a line break inside a value is shown and starts no line. */
export function printLines(lines: readonly string[]): void {
  console.log(terminalSafeLines(lines));
}

/**
 * Text with line breaks of its own. A value in it that may hold one goes through `terminalSafe` or `terminalSafeLines`
 * first. Returns whether something in it is shown as an escape.
 */
export function printText(text: string): boolean {
  const shown = renderText(text);
  console.log(shown.text);
  return shown.escaped;
}

/** {@link printLine} on stderr. */
export function printErrorLine(line: string): void {
  console.error(terminalSafe(line).text);
}

/** {@link printText} on stderr. */
export function printErrorText(text: string): void {
  console.error(renderText(text).text);
}

/**
 * The message of a failure, which may have lines of its own. That of a file operation, or of a refused write, has
 * none: a line break in it is part of a file name. `before` and `after` stand on the line with it.
 */
export function printError(error: unknown, around: { before?: readonly RowPart[]; after?: string } = {}): void {
  const message = error instanceof Error ? error.message : String(error);
  const oneLine = error instanceof ContainedWriteError || (error instanceof Error && "syscall" in error);
  const shown = oneLine ? terminalSafe(message).text : renderText(message).text;
  console.error(`${renderRow(around.before ?? [])}${shown}${terminalSafe(around.after ?? "").text}`);
}

/** The header of a command's text output. */
export function printBanner(title: string, subtitle: string): void {
  banner(terminalSafe(title).text, terminalSafe(subtitle).text);
}

/** One dim, indented line. */
export function printNote(message: string): void {
  note(terminalSafe(message).text);
}

/** The "Next steps" section, one row per step. */
export function printNextSteps(steps: readonly (readonly RowPart[])[]): void {
  heading("Next steps");
  for (const step of steps) printRow("  ", [style.cyan, symbols.arrow], " ", ...step);
}

/** A patch for a program to read, byte for byte: an escape in it would change the code. The one text output that is not escaped. */
export function printPatch(patch: string): void {
  console.log(patch);
}

/** JSON for a program to read, as it is. Resolves once stdout has taken all of it, so a large result is not cut when the process ends. */
export function printJson(value: unknown, indent?: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    process.stdout.write(`${JSON.stringify(value, null, indent)}\n`, (error) => (error ? reject(error) : resolve()));
  });
}

/**
 * Asks one question on the terminal and returns the typed line. The question is one line and is escaped here, so no
 * caller can forget it. `ifClosed` is the answer when the terminal closes (Ctrl-C, Ctrl-D) before a line is typed.
 */
export async function askInTerminal(
  question: string,
  output: NodeJS.WritableStream = process.stdout,
  input: NodeJS.ReadableStream = process.stdin,
  ifClosed?: string,
): Promise<string> {
  const terminal = createInterface({ input, output });
  const closed = new AbortController();
  if (ifClosed !== undefined) terminal.once("close", () => closed.abort());
  try {
    return await terminal.question(terminalSafe(question).text, { signal: closed.signal });
  } catch (error) {
    if (ifClosed === undefined || !closed.signal.aborted) throw error;
    return ifClosed;
  } finally {
    terminal.close();
  }
}

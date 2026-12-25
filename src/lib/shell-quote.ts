import path from "node:path";

/** One POSIX shell word: single-quoted, so a file name cannot add a second command. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** A shell word that stays readable when it needs no quoting (`/tmp/pkg`) and is single-quoted otherwise. */
export function shellWord(value: string): string {
  return SAFE_WORD.test(value) && !value.startsWith("-") ? value : shellQuote(value);
}

/**
 * `target` as it is printed for copying: relative to `cwd`, where the reader runs the command. An absolute path would
 * carry the names of the directories above the project, and one the terminal escape changes no longer names the file.
 */
export function pathFrom(cwd: string, target: string): string {
  return path.relative(cwd, target) || ".";
}

import path from "node:path";
import { terminalSafe } from "./terminal-safe";

/** One POSIX shell word: single-quoted, so a file name cannot add a second command. */
export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

const SAFE_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** A shell word that stays readable when it needs no quoting (`/tmp/pkg`) and is single-quoted otherwise. */
export function shellWord(value: string): string {
  return SAFE_WORD.test(value) && !value.startsWith("-") ? value : shellQuote(value);
}

/** `target` relative to `cwd`, and never `.`, which names another directory to whoever reads it elsewhere. */
export function pathFrom(cwd: string, target: string): string {
  return path.relative(cwd, target) || path.join("..", path.basename(target));
}

/**
 * `target` as it is printed for copying: absolute, so that it holds in whatever directory it is read. Relative to `cwd`
 * only when the terminal escape would change the absolute path, which then no longer names the file.
 */
export function printedPath(cwd: string, target: string): string {
  const absolute = path.resolve(cwd, target);
  return terminalSafe(absolute).escaped ? pathFrom(cwd, absolute) : absolute;
}

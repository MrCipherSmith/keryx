// Text another machine wrote and the Team Hub stored, as this machine keeps and states it.
//
// The Hub accepts a title, a machine label, a path or a branch name by length
// only. Such a value ends up in a session summary, in a line a shell prints and
// in a note the model reads, so it is reduced to one line of printable text
// before it goes anywhere.
//
// Pure: no I/O.

/** Control and format characters, and the line and paragraph separators: nothing a value may break a line or hide text with. */
const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

/**
 * A value as printable text on one line, of any length: no control or format
 * character, runs of white space as one space, none at either end.
 */
export function printableLine(value: string): string {
  return value.replace(UNPRINTABLE, " ").replace(/\s+/g, " ").trim();
}

/**
 * A value from outside as text on one line: no control or format character,
 * runs of white space as one space, at most `maxChars` characters (a longer
 * value ends in an ellipsis). Characters are code points, so no pair is cut.
 */
export function oneLineText(value: string, maxChars: number): string {
  const clean = printableLine(value);
  const characters = Array.from(clean);
  return characters.length > maxChars ? `${characters.slice(0, maxChars - 1).join("")}…` : clean;
}

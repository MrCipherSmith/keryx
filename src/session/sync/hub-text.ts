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

/** A character the cleaning leaves and a reader sees: not white space, and none of the ones `UNPRINTABLE` names. */
const VISIBLE = "[^\\s\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}]";
/**
 * What a title loses: every character `UNPRINTABLE` names (the capture), except a zero-width joiner or
 * non-joiner that stands between two visible characters, which is matched first and put back.
 */
const UNPRINTABLE_IN_TITLE = new RegExp(`(?<=${VISIBLE})[\\u200c\\u200d](?=${VISIBLE})|([\\p{Cc}\\p{Cf}\\p{Zl}\\p{Zp}])`, "gu");

/**
 * A line as the printable text of a session title, of any length: `printableLine`, except that a zero-width
 * joiner (U+200D) or non-joiner (U+200C) between two visible characters stays. Joined emoji and words of
 * Persian or an Indic script are written with one, and a title is mostly a person's own first line. Neither
 * character moves or hides the text around it; a joiner at either end, beside white space, beside another
 * joiner or beside a character that is taken out goes with the rest.
 *
 * For a title only. A Hub record value (`oneLineText`) keeps no joiner at all.
 */
export function printableTitleLine(value: string): string {
  return value
    .replace(UNPRINTABLE_IN_TITLE, (kept: string, removed: string | undefined) => (removed === undefined ? kept : " "))
    .replace(/\s+/g, " ")
    .trim();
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

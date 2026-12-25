// Numbers in a patch or in code that the phone and card rules read as personal data: the object names on git's `index`
// line, a time in milliseconds, a number that is assigned or passed to a function. The redactor of shown text, and with it
// the gate that decides whether a request may go to Telegram, leaves these alone; `keryx security scan` reports as before.
//
// A number with separators, one in ordinary text, and any number on a line that speaks of phones stay personal data. Pure.

import type { DetectorMatch } from "../types";

/** git's line in a patch. */
const GIT_INDEX = /^[ +-]?index [0-9a-f]{7,64}\.\.[0-9a-f]{7,64}(?![0-9a-f])/gm;
/** A card writes an argument on one line, with ` ⏎ ` for a line break; JSON writes `\n`. Read as line breaks, at the same length. */
const withLineBreaks = (text: string): string => (/\u23CE|\\n/.test(text) ? text.replace(/ \u23CE /g, "  \n").replace(/\\n/g, " \n") : text);
/** Milliseconds, microseconds or nanoseconds since 1970, from 2001 on: no phone number and no card number looks so. */
const EPOCH = /^1\d{12}(?:\d{3}(?:\d{3})?)?$/;
const HUNK = /^[ +-]?@@ -\d+(?:,\d+)? \+\d+/m;
const ABOUT_PHONES = /phone|(?<![a-z])(?:tel|mobile|cell|fax|sms|call|dial|contact|whatsapp|viber|msisdn)(?![a-z])|телефон|(?<!\p{L})тел\.|звон|мобил|номер/iu;
const CODE_LINE = /[{};]|=>|\b(?:const|let|var|return|def|function|func|case)\b|[\w$]\(/;
/** What stands before a number that is assigned or compared, or given to an option or a JSON key. */
const ASSIGNED = /(?:[\w$\])"'][ \t]{0,20}(?:[=!<>]=?=?|:=)|--[\w-]{1,60}[ \t=]|["'][ \t]{0,20}:)[ \t]{0,20}-?$/;
const OPERAND = /(?:[=<>+*%?&|!,[(:-]|\b(?:return|case))[ \t]{0,20}$/;
/** The name of a secret with its value next: such a number is masked, whatever else it looks like. */
const SECRET_NAMED =
  /(?:pass(?:word|wd|phrase|code)?|pwd|secret|token|api[-_ ]?key|access[-_ ]?key|private[-_ ]?key|credentials?|(?<![a-z])pin(?:[-_ ]?code)?|парол[ья]|секрет|токен|пин-?код)["'\]]{0,2}[ \t]{0,20}(?:[=:]=?|:=|[ \t])[ \t]{0,20}["']?[+-]?$/iu;
/** How much of a line is read on each side of a number. */
const LINE_MAX = 300;

function lineAround(text: string, start: number, end: number): { from: number; line: string } {
  const before = text.slice(Math.max(0, start - LINE_MAX), start);
  const from = start - before.length + before.lastIndexOf("\n") + 1;
  return { from, line: `${text.slice(from, end)}${/^[^\n]*/.exec(text.slice(end, end + LINE_MAX))![0]}` };
}

/** `matches` of `written` without the phone and card numbers that are plain numbers of a patch or of code. */
export function withoutPlainNumbers(written: string, matches: DetectorMatch[]): DetectorMatch[] {
  if (!matches.some((match) => match.policyId === "pii.phone" || match.policyId === "pii.credit-card")) return matches;
  const text = withLineBreaks(written);
  const index = [...text.matchAll(GIT_INDEX)].map((found) => ({ start: found.index, end: found.index + found[0].length }));
  const firstHunk = HUNK.exec(text)?.index ?? Infinity;
  let next = 0;
  // `matches` come rule by rule, each in the order of the text.
  const inIndexLine = (start: number, end: number): boolean => {
    if (index.length === 0) return false;
    if (next > 0 && start < index[next - 1]!.end) next = 0;
    while (next < index.length && index[next]!.end <= start) next += 1;
    const line = index[next];
    // A match may run on into the file mode behind the names.
    return line !== undefined && line.start < end;
  };
  return matches.filter((match) => {
    if (match.policyId !== "pii.phone" && match.policyId !== "pii.credit-card") return true;
    if (inIndexLine(match.start, match.end)) return false;
    const { from, line } = lineAround(text, match.start, match.end);
    const inHunk = match.start > firstHunk && /^[ +-]/.test(line);
    const value = text.slice(match.start, match.end);
    // A changed line starts with a mark of its own, so digits across two of them are two numbers.
    if (inHunk && match.policyId === "pii.phone" && /^[\d\s+-]*\n[\d\s+-]*$/.test(value)) return ABOUT_PHONES.test(line);
    const digits = value.replace(/^[+-]/, "");
    if (!/^\d+$/.test(digits)) return true;
    const before = line.slice(0, match.start - from);
    if (SECRET_NAMED.test(before)) return true;
    if (EPOCH.test(digits)) return false;
    if (match.policyId !== "pii.phone" || ABOUT_PHONES.test(line)) return true;
    // `+` is a country code, unless it is the mark of an added line.
    if (value.startsWith("+") && !(inHunk && match.start === from)) return true;
    if (inHunk) return false;
    return !(ASSIGNED.test(before) || (CODE_LINE.test(line) && OPERAND.test(before)));
  });
}

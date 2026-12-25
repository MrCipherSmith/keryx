// Numbers in a patch or in code that the phone and card rules read as personal data: the object names on git's `index`
// line, a time in milliseconds, a number that is assigned or passed to a function. The redactor of shown text, and with it
// the gate that decides whether a request may go to Telegram, leaves these alone; `keryx security scan` reports as before.
//
// A number with separators, one in ordinary text, and any number on a line that speaks of phones stay personal data. Pure.

import type { DetectorMatch } from "../types";
import { secretKindOf } from "./secret-names";

/** git's line in a patch; a merge names every parent (`index a,b..c`). */
const GIT_INDEX = /^[ +-]?index [0-9a-f]{7,64}(?:,[0-9a-f]{7,64}){0,8}\.\.[0-9a-f]{7,64}(?![0-9a-f])/gm;
/** A card writes an argument on one line, with ` ⏎ ` for a line break; JSON writes `\n`. Read as line breaks, at the same length. */
const withLineBreaks = (text: string): string => (/\u23CE|\\n/.test(text) ? text.replace(/ \u23CE /g, "  \n").replace(/\\n/g, " \n") : text);
/** How much of a line is read on each side of a number. */
const LINE_MAX = 300;
/** Milliseconds, microseconds or nanoseconds since 1970, from 2001 on: no phone number and no card number looks so. */
const EPOCH = /^1\d{12}(?:\d{3}(?:\d{3})?)?$/;
const HUNK = /^[ +-]?@@ -\d+(?:,\d+)? \+\d+/m;
const ABOUT_PHONES = /phone|(?<![a-z])(?:tel|mobile|cell|fax|sms|call|dial|contact|whatsapp|viber|msisdn)(?![a-z])|телефон|(?<!\p{L})тел\.|звон|мобил|номер/iu;
const CODE_LINE = /[{};]|=>|\b(?:const|let|var|return|def|function|func|case)\b|[\w$]\(/;
/** What stands before a number that is assigned or compared, or given to an option or a JSON key. */
const ASSIGNED = /(?:[\w$\])"'][ \t]{0,20}(?:[=!<>]=?=?|:=)|--[\w-]{1,60}[ \t=]|["'][ \t]{0,20}:)[ \t]{0,20}-?$/;
const OPERAND = /(?:[=<>+*%?&|!,[(:-]|\b(?:return|case))[ \t]{0,20}$/;
/** What may stand between a secret's name and its number: signs, a type, a conversion, a word like `is`, a tag. */
const BETWEEN = /(?:[^\p{L}\p{N};}]|(?<![\p{L}\p{N}])(?:number|string|str|int|integer|bigint|text|value|val|is|was|equals|to|as|be|should|set|changed|new|const|r|f|b|br|code|strong|td|dd|\d)(?![\p{L}\p{N}])){0,60}$/u;
/** A name with its number next to it: it says what the number is, whatever else the line speaks of. */
const OWN_NAME = /([\p{L}\p{N}_$][\p{L}\p{N}_$.-]*)(?:\[[^\]\n]{0,30}\])?["'\]]{0,2}[ \t]{0,20}(?:[=!:<>]=?=?|:=)[ \t]{0,20}["'`]?[+-]?$/u;
/** Words of a line on which a number may be a password though none of them is its name. */
const SIGNS_IN = /(?<!\p{L})(?:login|signin|passwd|chpasswd|sudo|bearer|auth|pgpass|smbclient)(?!\p{L})|:\/\/[^\s/]*:\d+@/iu;
/** `name: DB_PASSWORD` above or before `value:`. */
const NAMED_ABOVE = /(?<![\p{L}\p{N}])(?:name|key)["']?[ \t]{0,20}[:=][ \t]{0,20}["']?([\p{L}\p{N}_.-]{1,80})["']?[\s,+-]{0,60}["']?value["']?[ \t]{0,20}[:=][ \t]{0,20}["']?[+-]?$/iu;

/** A part of every secret's name and of every sign of one: text without it needs no closer look. */
const HINT = /pass|pwd|pw|secret|token|credential|creds|key|kenn|contras|senha|парол|секрет|токен|ключ|код|пин|pin|otp|code|login|signin|sudo|bearer|auth|smbclient|:\/\//giu;

/** Whether some name in `text` is the name of a secret. */
const holdsSecretName = (text: string): boolean =>
  (text.match(/[\p{L}\p{N}_$.-]+(?:[ \t](?:key|codes?|доступа)(?![\p{L}\p{N}_]))?/giu) ?? []).some((name) => secretKindOf(name) !== undefined);

/** Whether the number at `start` stands under a secret's name; `before` is its line up to it. Such a number stays masked. */
function isSecretNumber(text: string, start: number, before: string, line: string): boolean {
  if (SIGNS_IN.test(line)) return true;
  const near = text.slice(Math.max(0, start - 240), start);
  // `Passwords:` or `user,password` on the line above, whatever name stands on this one.
  const heading = /([\p{L}\p{N}_-]+(?:[ \t]\p{L}{3,6})?)[ \t]*[:：]?[ \t\r]*\n[^\n]*$/u.exec(near)?.[1];
  if (heading !== undefined && near.length > before.length && secretKindOf(heading) !== undefined) return true;
  const above = NAMED_ABOVE.exec(near)?.[1];
  if (above !== undefined) return secretKindOf(above) !== undefined;
  const own = OWN_NAME.exec(before)?.[1];
  if (own !== undefined && !/^(?:value|val|number|string|int|to|is|x|v)$/i.test(own)) {
    if (secretKindOf(own) !== undefined) return true;
    // `API key: 1` and `password for the server: 1` name it with the words before, a line of code does not.
    if (!/^[\s>*+-]*[\p{L}\p{N} \t*()'-]+[:：]/u.test(before)) return false;
    return holdsSecretName(before.slice(-120));
  }
  // Alone on its line, with marks at most: the line above says what it is, less a removed line of a patch.
  if (/^[\s>*+\-|"'`#\d.)]*$/.test(before)) {
    const lines = near.slice(0, near.length - Math.min(near.length, before.length)).split("\n").filter((one) => /\p{L}/u.test(one));
    const last = lines.at(-1) ?? "";
    return holdsSecretName(last.startsWith("-") && before.startsWith("+") ? (lines.at(-2) ?? "") : last);
  }
  const gap = BETWEEN.exec(before)!;
  return holdsSecretName(before.slice(Math.max(0, gap.index - 80), gap.index)) || holdsSecretName(line);
}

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
  const hints = [...text.matchAll(HINT)].map((found) => found.index);
  let hint = 0;
  /** Whether a name that may be a secret's stands near `start`. The matches of each rule come in order. */
  const hintNear = (start: number): boolean => {
    if (hint > 0 && hints[hint - 1]! >= start - LINE_MAX) hint = 0;
    while (hint < hints.length && hints[hint]! < start - LINE_MAX) hint += 1;
    return hint < hints.length && hints[hint]! < start + 2 * LINE_MAX;
  };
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
    if (hintNear(match.start) && isSecretNumber(text, match.start, before, line)) return true;
    if (EPOCH.test(digits)) return false;
    if (match.policyId !== "pii.phone" || ABOUT_PHONES.test(line)) return true;
    // `+` is a country code, unless it is the mark of an added line.
    if (value.startsWith("+") && !(inHunk && match.start === from)) return true;
    if (inHunk) return false;
    return !(ASSIGNED.test(before) || (CODE_LINE.test(line) && OPERAND.test(before)));
  });
}

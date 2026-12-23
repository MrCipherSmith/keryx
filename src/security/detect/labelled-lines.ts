// A secret that stands under its label, or beside it in Markdown: `password:` and the value on the next line,
// `**Password:**` and the value in backticks, a code block under `API key:`. The other detectors read one line at a time,
// as it is written.
//
// This only finds the places: each comes back as the line the author would have written without the break and the marks
// (`password: <value>`), for the detectors to judge. So a value is masked here when it would be masked there, less what
// stands under such a word in ordinary text: names made of words, file names, and commits listed under a heading. Pure.

import { FILLER_WORDS, isAllowShapedValue, LABEL_CONTINUATION_MAX, SENSITIVE_LABEL_WORDS } from "./entropy";

/** One value under its label: `line` is what to judge; the value starts at `offset` in it and at `start` in the text. */
export interface LabelledValue {
  readonly line: string;
  readonly offset: number;
  readonly start: number;
}

const LABEL = new RegExp(`(?<![A-Za-z0-9])(?:${SENSITIVE_LABEL_WORDS})[A-Za-z0-9_-]{0,${LABEL_CONTINUATION_MAX}}(?:[ \\t](?:${FILLER_WORDS})\\b){0,2}`, "gi");
/** A label that names a secret and little else. The others (`API`, `Auth`, `key`) also head lists and sections. */
const NAMES_A_SECRET = /(?:passw(?:or)?d|secret|token|bearer|(?:api|access|private|secret|auth)[ _-]?key)s?_*(?:[ \t]\w+){0,2}$/i;
/** Under these, a value with words in it is a passphrase rather than a name. */
const NAMES_A_PASSWORD = /(?:passw(?:or)?d|secret|bearer)s?_*(?:[ \t]\w+){0,2}$/i;
const VALUE = /[^\s`*"'<>|]+/y;
const FENCE = /(?:`{3,}|~{3,})(?:[\w+#.-]*(?=[ \t]*[\r\n]))?/y;
const LINE_MARK = /[->+](?=\s)/y;
/** The words between a label and its colon: `password for the staging database is:`, `Password (new):`. */
const LABEL_TAIL = /[ \t]+(?:[\w'()-]{1,30}[ \t]+){0,5}[\w'()-]{1,30}(?=[*]{0,3}:)/y;
/** The most white space and marks between a label and its value. */
const GAP_MAX = 200;

const matchAt = (pattern: RegExp, text: string, at: number): string | undefined => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0];
};

/** Where the white space, quotes and Markdown marks from `from` on end. */
function skipGap(text: string, from: number): number {
  const limit = Math.min(text.length, from + GAP_MAX);
  let lineStart = false;
  let at = from;
  while (at < limit) {
    const char = text[at]!;
    const mark = matchAt(FENCE, text, at) ?? (lineStart ? matchAt(LINE_MARK, text, at) : undefined) ?? (text.startsWith("__", at) ? "__" : undefined);
    if (mark !== undefined) at += mark.length;
    else if (/[\s`*"'|]/.test(char)) at += 1;
    else break;
    lineStart = char === "\n" || (lineStart && /[ \t]/.test(char));
  }
  return at;
}

/** Whether only white space and marks stand before `at` on its line. */
const startsLine = (text: string, at: number): boolean => /(?:^|[\r\n])[\s>*`+-]{0,20}$/.test(text.slice(Math.max(0, at - 24), at));

/** Whether `value` is made of words, as an identifier, a path or a file name is, with a number or two among them. */
function readsAsWords(value: string): boolean {
  const pieces = value.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g) ?? [];
  const words = pieces.filter((piece) => !/\d/.test(piece));
  const letters = words.reduce((sum, word) => sum + word.length, 0);
  return (
    words.length > 0 &&
    letters >= 3 * words.length &&
    words.every((word) => word.length <= 16) &&
    pieces.length - words.length <= words.length &&
    !/\d{5}/.test(value)
  );
}

/** `value` without the punctuation at its end. A loop: a pattern anchored at the end is quadratic on a long run of dots. */
function withoutEndMarks(value: string): string {
  let end = value.length;
  while (end > 0 && ".,;:!?)]}".includes(value[end - 1]!)) end -= 1;
  return value.slice(0, end);
}

const isFileName = (value: string): boolean => /\.[A-Za-z]\w{0,5}$/.test(value) || value.includes("/");

/**
 * A check whether `text[start, end)` is the name of a function called in a code block (`const token = readTokenV2(…)`),
 * which is no secret. The fences are read once, when first needed.
 */
export function callsInCode(text: string): (start: number, end: number) => boolean {
  let fences: number[] | undefined;
  return (start, end) => {
    if (text[end] !== "(" || !/^[A-Za-z_$][\w$]*$/.test(text.slice(start, end))) return false;
    fences ??= [...text.matchAll(/^[ \t>]{0,20}(?:`{3,}|~{3,})/gm)].map((match) => match.index);
    // How many fences stand before `start`, by halves: an odd number means one is open.
    let [low, high] = [0, fences.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (fences[middle]! < start) low = middle + 1;
      else high = middle;
    }
    return low % 2 === 1;
  };
}

/** Every value of `text` that a line break or a Markdown mark parts from its label. */
export function labelledValues(text: string): LabelledValue[] {
  const found: LabelledValue[] = [];
  for (const match of text.matchAll(LABEL)) {
    const end = match.index + match[0].length;
    const label = text.slice(Math.max(0, match.index - 8), end);
    const named = NAMES_A_SECRET.test(label);
    const tail = named ? matchAt(LABEL_TAIL, text, end) : undefined;
    let at = skipGap(text, end + (tail?.length ?? 0));
    const connected = text[at] === ":" || text[at] === "=";
    if (connected) at = skipGap(text, at + 1);
    // Parted by spaces and a colon alone: the other detectors have read it.
    if (!/[\r\n`*_|]/.test(text.slice(end + (tail?.length ?? 0), at)) && !match[0].endsWith("_")) continue;
    const value = matchAt(VALUE, text, at);
    if (value === undefined) continue;
    const bare = withoutEndMarks(value);
    if (!named && !connected) continue;
    // A commit or an id under a heading or a sentence, unless the label says outright that it is the secret.
    if (isAllowShapedValue(bare) && !(named && tail === undefined && (connected || startsLine(text, match.index)))) continue;
    if (readsAsWords(bare) && (!NAMES_A_PASSWORD.test(label) || isFileName(bare) || /^[A-Za-z]+$/.test(bare))) continue;
    const before = `${match[0].replace(/_+$/, "")}${connected ? ":" : ""} `;
    found.push({ line: before + value, offset: before.length, start: at });
  }
  return found;
}

// A password, key or token that stands after its label in ordinary text and is too short or too plain for the detectors of
// random text: `password: <value>`, the same on the next line, in a code block or in backticks, `**Password** — <value>`,
// a table, `пароль: <value>`.
//
// The label says what the value is, so a short value is enough; what keeps ordinary text readable is the value's own form.
// It counts when it looks random, or, for a password, when it is a word with digits. It does not when it is a word, a type,
// a name in code, a variable, a placeholder, a path, a date, a version or the name of an algorithm.
//
// For text shown to a person (`redactDisplayLines`), not for tool output or `keryx security scan`. Pure.

import type { DetectorMatch } from "../types";
import { PASS_OF_WORK, secretKindOf, type SecretKind } from "./secret-names";

/** `password`: any chosen word may be one. `key`: made by a program. `token`: also a word of parsers and counters. */
type Kind = SecretKind;

const LABEL = new RegExp(
  [
    String.raw`(?<password>pass[ _-]?(?:word|phrase|code)s?|passwd|pwd|passwort|passwörter|kennwort|contraseñas?|mot de passe|senha|密码|口令|identified[ \t]+by|(?:кодов|парольн)(?:ая|ой|ую)[ \t]фраз[аыу]|парол(?:ь|я|ем|ю|и|ей))`,
    String.raw`(?<key>(?:api|access|private|secret|auth|encryption|signing|master|recovery|jwt)[ _-]?key|(?:(?:client|app|shared)[ _-]?)?secret|секретный[ \t]ключ|ключ[ \t](?:api|шифрования|подписи|доступа)|api[ -]ключ|секрет)`,
    String.raw`(?<short>pass|pw)`,
    String.raw`(?<code>pin(?:[ _-]?code)?|(?<!ro)t?otp|(?:access|verification|backup|recovery|security)[ _-]?codes?|пин(?:-?код)?|код[ \t]доступа)`,
    String.raw`(?<token>token|токен)`,
  ].join("|"),
  "giu",
);

/** What closes a label: `**`, `__`, quotes, a backtick. */
const CLOSING = /(?:\\?["'`]|\*{1,3}|__){0,3}/y;
/** `Password for the staging database:`, `Password (new):`, `Password 2:`, `пароль от базы:`. */
const TAIL =
  /[ \t]+(?:\([^()\n]{1,40}\)|\d{1,2}|(?:is|was|now)(?:[ \t]+(?:now|set[ \t]+to|as[ \t]+follows|this|below))?|(?:for|on|of|to|in|at|from|от|для|к|на|в|из)(?![\p{L}\p{N}])(?:[ \t]+[\p{L}\p{N}_.'()-]{1,30}){0,6}|\p{Script=Cyrillic}{3,20}(?:[ \t]+\p{Script=Cyrillic}{2,20}){0,3})[ \t]*(?:\*{1,3}|__|["'`])?(?=[ \t]*[:：—–])/uy;
const COLON = /[ \t]*(?::=|[:：](?!:)|=(?![=>~]))/y;
const VERB = /[ \t]+(?:(?:is|was|equals|это|теперь)(?:[ \t]+(?:now|(?:set|changed|reset)[ \t]+to|теперь))?|(?:should[ \t]+be|(?:set|changed|reset)[ \t]+to))(?=[ \t\r\n])/iy;
/** The rest of a name that goes on behind the label: `DB_PASSWORD_PROD`, `password1`, `passwordValue`. */
const NAME_REST = /(?:[_.-]?[\p{L}\p{N}]{1,30}){1,6}/uy;
/** `<password>value</password>`, and the space between an option and its value: `--db-pass value`. */
const TAG_END = />(?=[^\s<])/y;
/** `setPassword("value")`. */
const CALL_START = /\((?=["'`])/y;
const OPTION_GAP = /[ \t]+(?=[^\s-])/y;
/** In front of a value in YAML: a block that starts on the next line, an anchor, a type; and the start of a list. */
const VALUE_MARK = /[|>][+-]?\d?(?=[ \t]*(?:[\r\n]|\\n|\u23CE))|&[\w-]{1,40}(?=[ \t])|!!\w{1,10}(?=[ \t])|\[(?=[ \t\r\n]*["'])/y;
/** Tags of a page between a label and its value. */
const PAGE_TAG = /<\/?(?:b|i|em|strong|code|pre|br|p|span|td|dt|dd|li|div)(?:[ \t][^<>\n]{0,40})?\/?>/iy;
const DASH = /[ \t]*(?:—|–|→|->|=>|(?<=[ \t])--?(?=[ \t]))/y;
const CELL = /[ \t]*\|/y;
const FENCE = /(?:`{3,}|~{3,})[\w+#.-]*(?=[ \t]*[\r\n])/y;
/** `**Password:** — value`, `**Password:**: value`. */
const SECOND_CONNECTOR = /[:—–-](?=[ \t])/y;
const LINE_MARK = /(?:>|[-+*•](?=[ \t])|\d{1,2}[.)](?=[ \t]))/y;
const BOLD = /\*{2,3}|\*(?=[^\s*][^*\n]{0,130}\*)|__/y;
/** A line break as JSON writes it, and as a card does that shows an argument on one line. */
const ESCAPED_BREAK = /\\[nrt]|\u23CE ?/y;
const QUOTE = /\\?["'`]/y;
/** The most characters between a label and its value, and of a value that are read. */
const GAP_MAX = 120;
const VALUE_MAX = 200;
/** How much of a line is read on each side of a label. */
const LINE_MAX = 200;

const matchAt = (pattern: RegExp, text: string, at: number): string | undefined => {
  pattern.lastIndex = at;
  return pattern.exec(text)?.[0];
};

interface Gap {
  readonly at: number;
  /** The quote or backtick the value stands in. */
  readonly quote: string;
  readonly newLine: boolean;
}

/** From behind the connector to the value: white space, line breaks and marks. Undefined where a quoted text ends first. */
function gapAt(text: string, from: number, patch: boolean): Gap | undefined {
  const limit = Math.min(text.length, from + GAP_MAX);
  let at = from;
  let quote = "";
  let newLine = false;
  let lineStart = false;
  while (at < limit) {
    const lineBreak = /[\r\n]/.test(text[at]!) ? text[at]! : matchAt(ESCAPED_BREAK, text, at);
    if (lineBreak !== undefined) {
      [newLine, lineStart, quote] = [true, true, ""];
      at += lineBreak.length;
      if (patch && /[-+]/.test(text[at] ?? "")) at += 1;
      continue;
    }
    const passed = matchAt(/[ \t]+/y, text, at) ?? matchAt(FENCE, text, at) ?? matchAt(VALUE_MARK, text, at) ?? matchAt(PAGE_TAG, text, at) ?? (lineStart ? matchAt(LINE_MARK, text, at) : undefined) ?? matchAt(BOLD, text, at) ?? (newLine ? undefined : matchAt(SECOND_CONNECTOR, text, at));
    if (passed !== undefined) {
      at += passed.length;
      continue;
    }
    const opening = matchAt(QUOTE, text, at);
    if (opening === undefined) return { at, quote, newLine };
    const next = text[at + opening.length];
    if (opening !== "`" && (next === undefined || /\s/.test(next))) return undefined;
    [quote, lineStart] = [opening, false];
    at += opening.length;
  }
  return undefined;
}

/** The value at `at`: to the end of its quotes, or the run up to the next space without the marks that close it. */
function valueAt(text: string, at: number, quote: string): string {
  const rest = text.slice(at, at + VALUE_MAX);
  if (quote !== "") {
    const inside = rest.slice(0, Math.max(0, rest.indexOf(quote)));
    if (inside !== "" && !/[\r\n]/.test(inside)) return inside;
  }
  const run = /^\S*/.exec(rest)![0];
  // The next field of a query, a form or an argument list ends it, and so does a line break written `\n`.
  let value = run.slice(0, /[&,;]["']?[A-Za-z_][\w.-]*["']?[=:]|\\[nrt]|<\//.exec(run)?.index ?? run.length);
  while (value !== "" && "\"'`*|.,;:)]}\\".includes(value[value.length - 1]!)) value = value.slice(0, -1);
  return value;
}

/** Names of algorithms, encodings and formats hold digits and are no secrets. */
const TECHNICAL = /pbkdf2|hmac|sha-?\d|md5|bcrypt|scrypt|argon2|blake2|ripemd|base-?\d\d|utf-?\d|oauth-?\d|aes-?\d|rsa-?\d|ed25519|x25519|secp\d|x509|pkcs|iso-?\d|rfc-?\d|int\d|char\d|bytes?\d|array/i;
const TECHNICAL_PIECE = /^(?:[A-Z]{1,6}\d{0,3}|\d{1,5}|\d[A-Z]{2,4}|v\d+(?:[a-z]+\d*)?|x\d{2}|\p{Lu}?\p{Ll}{2,16}|\p{Ll}{1,3}\d{1,3}\p{Ll}?)$/u;
/** Words a name in code is made of: with one of them a value names something else than the secret. */
const NAME = /^(?:pass|password|passwd|passphrase|passcode|pwd|secret|token|key|user|username|input|output|value|field|param|arg|prop|name|text|string|str|hash|salt|new|old|current|confirm|repeat|config|env|option|default|example|sample|step|phase|level|version|line|page|part|item|test|type|form|column|row|table|case|rule|note|group|index|section|chapter|figure|schema|model|class|my|your|the)s?$/i;
/** In a phrase joined with hyphens these say something about the secret. */
const SAYS_SOMETHING = /(?:^|[-_])(?:not?|non|only|per|min|max|based|encoded|encrypted|hashed|protected|reset|less|free|required|optional|read|write|see|same|as|is|with|without|of|by|to|in|on|at|and|or)(?:$|[-_])/i;

const piecesOf = (value: string): string[] => value.match(/\p{Lu}?\p{Ll}+|\p{Lu}+(?!\p{Ll})|\d+/gu) ?? [];
const holdsName = (value: string): boolean => piecesOf(value).some((piece) => NAME.test(piece));

/** Whether `value` is made of words, as an identifier or a file name is, with a number or two among them. */
function readsAsWords(value: string): boolean {
  const pieces = piecesOf(value);
  const words = pieces.filter((piece) => !/\d/.test(piece));
  const letters = words.reduce((sum, word) => sum + word.length, 0);
  return words.length > 0 && letters >= 3 * words.length && words.every((word) => word.length <= 16) && pieces.length - words.length <= words.length && !/\d{5}/.test(value);
}

/** Forms that stand for a value and are none, whatever quotes they stand in. */
const STANDS_FOR_ANOTHER: readonly RegExp[] = [
  /REDACTED|[=!]==|\$\{|\{\{|:\/\/|\.\.\.|…|\(\)/,
  /^(.)\1+$/u,
  /^(?:[<{[(\\?]|\$\(|%\(|[\^~<>=]|--?[a-z]|\+\+)/,
  // A variable: `$NAME`, `%NAME%`, `:name`, `@name`, a tag or an anchor of YAML.
  /^(?:\$[A-Za-z_]\w*|[:@%&*][A-Za-z_]\w*%?|!{1,2}[A-Za-z_][\w.]*)$/,
  /^[\w.-]+=[^=]/,
  /^\/.*\/[a-z]*(?:\.(?:test|exec|source))?$/,
  // `src/token.ts#readToken`, `match[1]!`, `.repeat(40)` behind the quotes that hold the label.
  /^[\w@.-]+\/[\w@./-]*\.[a-z]{1,4}#/,
  /^[A-Za-z_$][\w$]*!?\[\d+\]!?$/,
  /^\.[a-z]{2,20}\(/i,
  // `name@1.2.3`, a mail address, a colour, a hexadecimal number.
  /@[\^~]?v?\d+(?:\.\d+)*$/,
  /^[\w.+-]+@[\w-]+(?:\.[A-Za-z]{2,})+$/,
  /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i,
  /^0x[0-9a-f]+$/i,
  // A date, a version, an address, a range, a number with its unit.
  /^v\d+(?:alpha|beta|rc)\d*$/i,
  /^\d{4}-\d{2}-\d{2}(?:[T_ ].*)?$/,
  /^[vV]?\d+(?:[.,:/xX+-]\d+)+(?:[-.]?\p{Ll}{1,6}\.?\d{0,3})?$/u,
  /^\d{1,5}(?:[-–]\d{1,5}|\+)?-?(?:\p{L}{1,2}|\p{Ll}{3,12}|%)$/u,
];

/** Whether `value` is a variable, a placeholder, an expression, a path, a date or a technical name. */
function standsForAnother(value: string, quoted: boolean): boolean {
  if (STANDS_FOR_ANOTHER.some((form) => form.test(value))) return true;
  if (!quoted && /^[A-Za-z_$][\w$.?]*[([<]/.test(value)) return true;
  const plain = /^[\w$./\\?@~-]+$/.test(value);
  const parts = value.split(/[./\\]+|\?\./).filter((part) => part !== "");
  // `process.env.DB_PASSWORD`, `config/app2.yml`: a name among the parts.
  if (plain && (/^(?:\.{0,2}|~)[/\\]/.test(value) || (parts.length > 1 && parts.some((part) => part.length >= 3 && readsAsWords(part))))) return true;
  if (/[^\p{L}\p{N}_./-]/u.test(value)) return false;
  if (TECHNICAL.test(value)) return true;
  const joined = value.split(/[-_/.]/);
  return joined.length > 1 && /[\p{Lu}\d]/u.test(value) && joined.every((piece) => TECHNICAL_PIECE.test(piece)) && !CHOSEN_PHRASE.test(value);
}

/** Letters and digits that make no words, or signs beside letters and digits. */
function looksRandom(value: string): boolean {
  if (/^\d+$/.test(value) || !/\p{L}/u.test(value)) return false;
  if (/^\p{L}+$/u.test(value)) {
    if (!/^[A-Za-z]{8,}$/.test(value)) return false;
    return /[b-df-hj-np-tv-xz]{7}/i.test(value) || (/[a-z]/.test(value) && /[A-Z]/.test(value) && !readsAsWords(value));
  }
  const mixed = /\d/.test(value) || (/\p{Ll}/u.test(value) && /\p{Lu}/u.test(value));
  return (mixed && /[!@#$%^&*+~?=]/.test(value)) || (/\d/.test(value) && !readsAsWords(value));
}

/** `blue-sky-42`, `Winter.Garden_2024`. */
const CHOSEN_PHRASE = /^\p{L}+(?:[-_.]\p{L}+)*[-_.]?\d{2,4}$/u;
const JOINED_WORDS = /^\p{Ll}+(?:-\p{Ll}+){2,}$/u;

/** A password a person chose: a word with digits, a number, or several words joined. */
function looksChosen(value: string, kind: Kind): boolean {
  if (kind === "token") return false;
  const single = /^(\p{Lu}?\p{Ll}{2,}|\p{Lu}{3,})(\d{1,4})\p{L}{0,3}$/u.exec(value);
  if (single !== null) return single[2]!.length >= 3 || !NAME.test(single[1]!);
  if (kind === "code") return /^\d{6,18}$/.test(value);
  if (kind !== "password" || SAYS_SOMETHING.test(value)) return false;
  if (/^\d{6,18}$/.test(value)) return true;
  return (JOINED_WORDS.test(value) || CHOSEN_PHRASE.test(value)) && !holdsName(value);
}

/** Nothing but the end of the sentence, the quotes or the cell follows. */
const ENDS = /^(?:\\?["'`]|\*{1,3}|__)*[ \t]*(?:$|[\r\n\u23CE]|\\[nrt]|[.,;:!?)\]}|(]|<\/)/;
const CODE = /[{};]|=>|\b(?:const|let|var|def|function|return|interface|class|public|readonly|func|fn)\b|[\w$]\(/;

/** The name of a commit or a checksum. */
const HASH = /^(?=\d*[a-f])[0-9a-f]{7,64}$/;
/** The name of a source file or a document: in a list of checksums it stands where a label does. */
const FILE_NAME = /\.(?:[cm]?[jt]sx?|mdx?|mdc|json|ya?ml|toml|py|rb|go|rs|java|kt|swift|sh|sql|s?css|html?|vue|svelte|snap)$/i;
/** `GPIO13b`, `E1042x`, `SEC-12a`, `codes2x`: the name of a contact, an error or a constant. */
const NUMBERED = /^(?:[A-Z]{1,5}-?\d{1,5}[a-z]|codes?\d{1,2}[a-z]?)$/;

interface Place {
  readonly kind: Kind;
  readonly quoted: boolean;
  /** Only a value that looks random counts here. */
  readonly strict: boolean;
}

function isSecret(value: string, after: string, { kind, quoted, strict }: Place): boolean {
  const bare = value.replace(/[!?]+$/, "");
  if (bare.length < 6 || value.length > 128) return false;
  if (/\s/.test(value)) {
    // Quoted, with spaces: a phrase that holds a random word.
    return kind !== "token" && kind !== "code" && value.split(/\s+/).some((word) => word.length >= 8 && !standsForAnother(word, true) && looksRandom(word));
  }
  // The name of a function that is called, or a key of the next level.
  if (!quoted && /^(?:[([]|:(?:\s|$))/.test(after)) return false;
  if (standsForAnother(bare, quoted)) return false;
  return looksRandom(value) || (!strict && ENDS.test(after) && looksChosen(bare, kind));
}

/** A changed line of a patch: the mark in front of it is no part of its text. */
const PATCH_LINE = /(?:^|\u23CE )@@ -\d/m;

const matchOf = (start: number, value: string): DetectorMatch => ({
  category: "secret",
  policyId: "secrets.labelled-value",
  severity: "high",
  confidence: 0.75,
  start,
  end: start + value.length,
  value,
  mask: "secret",
  remediation: "Do not write a password or a key into text; keep it in a secrets store.",
});

/** `pass` and `pw` are words of tests and commands too: alone, only a value that looks random counts. */
const isShort = (label: RegExpMatchArray): boolean => label.groups?.["short"] !== undefined;
const kindOf = ({ groups }: RegExpMatchArray): Kind =>
  groups?.["password"] !== undefined || groups?.["short"] !== undefined ? "password" : groups?.["key"] !== undefined ? "key" : groups?.["code"] !== undefined ? "code" : "token";

/** Whether a word starts at `start`, also in `dbPassword` and `db_password`. */
function startsWord(text: string, start: number): boolean {
  const before = text[start - 1] ?? "";
  return !/[\p{L}\p{N}]/u.test(before) || (/[\p{Ll}\p{N}]/u.test(before) && /\p{Lu}/u.test(text[start]!));
}

/** Whether a word ends at `end`. */
function endsWord(text: string, end: number): boolean {
  const after = text.slice(end, end + 2);
  return !/^(?:[\p{L}\p{N}]|[-.][\p{L}\p{N}])/u.test(after) && (!after.startsWith("_") || after === "__");
}

const TABLE_LINE = /^[ \t>]*\|.*\|[ \t]*\r?$/;
/** The rows below a table's header are read this far. */
const ROWS_MAX = 50;

/** The values of the table column whose header is the label at `start`; the header line starts at `lineAt`. */
function columnValues(text: string, lineAt: number, start: number, kind: Kind): DetectorMatch[] {
  let next = text.indexOf("\n", start);
  if (next < 0 || !TABLE_LINE.test(text.slice(lineAt, next))) return [];
  const column = text.slice(lineAt, start).split("|").length - 1;
  const values: DetectorMatch[] = [];
  for (let row = 0; row <= ROWS_MAX && next >= 0; row += 1) {
    const from = next + 1;
    next = text.indexOf("\n", from);
    const line = text.slice(from, next < 0 ? text.length : next);
    if (!TABLE_LINE.test(line) || (row === 0 && !/^[ \t>|:-]+\r?$/.test(line))) break;
    const cells = line.split("|");
    const cell = cells[column] ?? "";
    const value = cell.trim().replace(/^(?:[*`"']|__){1,4}/, "").replace(/(?:[*`"']|__){1,4}$/, "");
    if (row === 0 || value === "" || !isSecret(value, "", { kind, quoted: true, strict: false })) continue;
    values.push(matchOf(from + cells.slice(0, column).join("|").length + 1 + cell.indexOf(value), value));
  }
  return values;
}

/** Whether only marks and a word like `your` stand before a label on its line. */
const HEADS_LINE = /^[\s>#*_`+-]*(?:\d{1,2}[.)][\s*_`]*)?(?:(?:the|your|my|new|admin|root|user|db|database|ваш|новый|твой)[ \t]+)?$/i;

/** Spaces that are none of ASCII's, as plain ones at the same length: `password:` can have one before its value. */
const withPlainSpaces = (text: string): string => text.replace(/[\u00a0\u2000-\u200b\u202f\u205f\u2060\u3000\ufeff]/g, " ").replace(/[\u0085\u2028\u2029]/g, "\n");

/** `name: DB_PASSWORD` with its `value:`, in YAML, JSON or as attributes of a tag. */
const NAMED_VALUE =
  /(?<![\p{L}\p{N}_])(?:name|key)\\?["']?[ \t]{0,20}[:=][ \t]{0,20}\\?["']?([\p{L}\p{N}_.-]{1,80})\\?["']?[\s,+\u23CE-]{0,60}\\?["']?value\\?["']?[ \t]{0,20}[:=]/giu;
/** From an old value on a removed line to the new one on the added line below it. */
const ADDED_VALUE = /^["']?[ \t\r]{0,20}(?:\n|\u23CE )\+[ \t]*value[ \t]*:/;

/** The values of `name`/`value` pairs whose name is the name of a secret. */
function namedValues(text: string): DetectorMatch[] {
  const matches: DetectorMatch[] = [];
  for (const pair of text.matchAll(NAMED_VALUE)) {
    const kind = secretKindOf(pair[1]!);
    if (kind === undefined) continue;
    let from: number | undefined = pair.index + pair[0].length;
    while (from !== undefined) {
      const gap = gapAt(text, from, false);
      from = undefined;
      if (gap === undefined) break;
      const value = valueAt(text, gap.at, gap.quote);
      const stop = gap.at + value.length;
      if (isSecret(value, "", { kind, quoted: true, strict: false })) matches.push(matchOf(gap.at, value));
      const added = ADDED_VALUE.exec(text.slice(stop, stop + GAP_MAX))?.[0];
      if (added !== undefined) from = stop + added.length;
    }
  }
  return matches;
}

/** Every password, key or token of `text` that its label names. */
export function detectLabelledPasswords(written: string): DetectorMatch[] {
  const text = withPlainSpaces(written);
  const matches: DetectorMatch[] = namedValues(text);
  const isPatch = PATCH_LINE.test(text);
  for (const label of text.matchAll(LABEL)) {
    const start = label.index;
    let end = start + label[0].length;
    // `dbpass`, `accesstoken`: the label ends a word that is a secret's name.
    const joined = startsWord(text, start) ? "" : /\p{L}{0,40}$/u.exec(text.slice(Math.max(0, start - 40), start))![0];
    if (!startsWord(text, start) && secretKindOf(joined + label[0]) === undefined) continue;
    const near = text.slice(Math.max(0, start - LINE_MAX), start);
    const lineAt = start - near.length + near.lastIndexOf("\n") + 1;
    const before = text.slice(lineAt, start).replace(/^.*\u23CE ?/, "");
    const front = /[\p{L}\p{N}_-]{0,40}$/u.exec(before)![0];
    let kind = kindOf(label);
    const long = !endsWord(text, end);
    if (long) {
      // The name goes on: it counts when it is still the name of a secret and the value follows directly.
      end += matchAt(NAME_REST, text, end)?.length ?? 0;
      const named = endsWord(text, end) ? secretKindOf(text.slice(start - front.length, end)) : undefined;
      if (named === undefined) continue;
      kind = named;
    }
    const isOption = /(?:^|[\s"'`])--?(?:[\p{L}\p{N}]+[-_])*$/u.test(before.slice(0, before.length - joined.length));

    const closing = matchAt(CLOSING, text, end) ?? "";
    const tail = long ? "" : (matchAt(TAIL, text, end + closing.length) ?? "");
    const from = end + closing.length + tail.length;
    const sure =
      matchAt(COLON, text, from) ??
      (/<[\w:.-]*$/.test(before) ? matchAt(TAG_END, text, from) : undefined) ??
      (/(?:set|change|update|with)_?$/i.test(front) ? matchAt(CALL_START, text, from) : undefined) ??
      (isOption && closing === "" ? matchAt(OPTION_GAP, text, from) : undefined) ??
      (long ? undefined : (matchAt(VERB, text, from) ?? (/^[ \t>]*\|(?:.*\|)?[\s*_`]*$/.test(before) ? matchAt(CELL, text, from) : undefined)));
    if (long && sure === undefined) continue;
    if (sure?.endsWith("|")) matches.push(...columnValues(text, lineAt, start, kind));
    const connector = sure ?? matchAt(DASH, text, from);
    const patch = isPatch || /^[-+]/.test(before);
    const gap = gapAt(text, from + (connector?.length ?? 0), patch);
    if (gap === undefined) continue;
    const heads = HEADS_LINE.test(before);
    // Without a connector: in quotes or backticks beside the label, or on the line below a label that is a line of its own.
    const beside = connector === undefined && !gap.newLine && gap.quote !== "" && (gap.quote === "`" || (closing === "" && tail === ""));
    if (connector === undefined && !(gap.newLine ? heads : beside)) continue;

    const value = valueAt(text, gap.at, gap.quote);
    const quoted = gap.quote !== "";
    const stop = gap.at + value.length;
    const line = `${before}${/^[^\n]*/.exec(text.slice(start, start + LINE_MAX))![0]}`;
    const code = !quoted && !isOption && CODE.test(line.replace(value, ""));
    // `ALTER ROLE a PASSWORD 'value'`, `IDENTIFIED BY 'value'`.
    const sql = beside && gap.quote !== "`" && (/^(?:PASSWORD|identified)/.test(label[0]) || /\b(?:with|role|user)\b/i.test(before));
    if (!long && isShort(label) && front !== "" && secretKindOf(front + label[0]) === undefined) continue; // `renderPass: "buffer2x"`
    const bareShort = isShort(label) && front === "" && !isOption;
    if (bareShort && NAME.test(piecesOf(value)[0] ?? "")) continue; // `pass: step2x`
    if (bareShort && PASS_OF_WORK.test(/(\p{L}+)[ \t]+$/u.exec(before)?.[1]?.toLowerCase() ?? "")) continue; // `render pass: rgba16f`
    if (bareShort && connector === undefined && !/^(?=.*\d)\S+$/.test(value)) continue; // Must pass `isTrustedRequest`.
    if (kind === "code" && NUMBERED.test(value)) continue;
    // `pin: <commit>`, `"src/refresh-token.ts": "<checksum>"`, `review-security-code:<id>`.
    const name = text.slice(start - front.length, end);
    if (HASH.test(value) && /^pin$/i.test(label[0])) continue;
    if (FILE_NAME.test(name) && (HASH.test(value) || /\s/.test(value))) continue;
    if (kind === "code" && front.endsWith("-") && !isOption && sure === ":" && gap.at === from + 1 && !/^\d{6,}$|\p{Lu}.*\p{Ll}|\p{Ll}.*\p{Lu}/u.test(value)) continue;
    const strict = code || bareShort || (sure === undefined && !sql && (gap.newLine || !(heads || closing.startsWith("**"))));
    const place = { kind, quoted, strict };
    // On a command line a word follows the value; so it does not say that the value is a word of a sentence.
    const after = isOption || (sure === "=" && !code) ? "" : text.slice(stop, stop + 12);
    if (isSecret(value, after, place)) matches.push(matchOf(gap.at, value));
    // The old value on a removed line, and the new one on the added line below it.
    const added = patch && gap.newLine ? /^[^\r\n\u23CE]{0,20}(?:\r?\n|\u23CE )\+[ \t]*(?:[-*][ \t]+)?["'`]?/.exec(text.slice(stop, stop + GAP_MAX))?.[0] : undefined;
    if (added === undefined || !/(?:\n|\u23CE )-[^\n\u23CE]*$/.test(text.slice(Math.max(0, gap.at - LINE_MAX), gap.at))) continue;
    const next = valueAt(text, stop + added.length, /["'`]$/.exec(added)?.[0] ?? "");
    if (isSecret(next, text.slice(stop + added.length + next.length, stop + added.length + next.length + 12), place)) matches.push(matchOf(stop + added.length, next));
  }
  return matches;
}

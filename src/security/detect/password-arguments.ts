// A password or token given to a program on its command line (`mysql -pX`, `docker login --password X`, `curl -u me:X`).
// Such a value has no shape of its own, so only the option in front of it says what it is.
//
// Used by the redactor of shown and sent text (`display-redaction.ts`), not by `keryx security scan`: there a sample line of
// documentation would be a finding. It knows common programs and option names, and nothing else. Pure.

import type { DetectorMatch } from "../types";

/** The value: quoted, or up to the next space or quote (one behind a backslash belongs to it). A variable or a `<placeholder>` is no secret by itself. */
const VALUE = String.raw`(?:"((?:[^"\n\\]|\\[^\n])+)"|'([^'\n]+)'|(?![$<\[-])((?:[^\s"'\\;|&)]|\\[ !$&;|()#*?])+))`;
/** Words that follow an option's name in prose and in a help text, where no value stands. */
const PROSE = /^(string|str|value|text|password|passwd|passphrase|token|secret|key|flag|flags|option|options|argument|arguments|parameter|is|are|was|and|or|to|for|from|of|with|without|the|a|an|in|on|as|if|when|must|should|can|cannot|not|instead|here|there|stdin|file|env|true|false|null|none|undefined)[.,:]?$/i;
/** The rest of one simple command, up to the option; bounded, so a long line costs little. */
const REST = String.raw`(?:[^\n|;&]{0,400}?\s)??`;

/** A word of a command that is no option, and one of htpasswd's options (`-C` takes a number). */
const WORD = String.raw`(?!-)(?:"[^"\n]*"|'[^'\n]*'|[^\s"';|&]+)`;
const FLAG = String.raw`(?:[ \t]+-[A-Za-z0-9]+(?:[ \t]+\d+)?)`;
const flagged = (letter: string): string => String.raw`(?=${FLAG}*?[ \t]+-[A-Za-z]*${letter})`;
/** A program name that is not the end of a file name (`a.zip`). */
const PROGRAM = String.raw`(?<![\w.-])`;
/**
 * The same for a program whose name is also an everyday word (`mongo`, `zip`; `zip` also behind `xargs`, `timeout N`, `nice`): only where a command starts (a line,
 * after `| ; & (`, a `-c` or JSON string), written as a path (`/`, `./`, `~/`), or behind `docker … exec <name>`.
 */
const PREFIX = String.raw`(?:(?:sudo|env|nohup|time|exec)[ \t]+|[A-Za-z_]\w*=[^\s"']*[ \t]+)*`;
const command = (prefix: string): string => String.raw`(?<=(?:(?:^|[\n|;&(\x60]|(?:-l?c|:)[ \t]*["'])[ \t]*${prefix}(?:[^\s"'|;&]*\/)?|(?<![^\s"'])(?:~|\.{1,2})?\/(?:[^\s"'|;&]*\/)?|\b(?:docker|podman|kubectl)(?:-compose|[ \t]+compose)?[ \t]+exec[ \t]+(?:-[^\s]+[ \t]+)*[\w.-]+[ \t]+(?:--[ \t]+)?))`;
const COMMAND = command(PREFIX);
/** What also runs `zip` from in front of it, with its own options. */
const RUNNERS = String.raw`(?:(?:xargs|nice|timeout)(?:[ \t]+(?:-[^\s"'|;&]+(?:[ \t]+(?:\d+[smhd]?|\{\}))?|\d+(?:\.\d+)?[smhd]?|\{\}))*[ \t]+)?`;
const ZIP_COMMAND = command(`${PREFIX}${RUNNERS}`);

/** curl's short options that take no value: they may stand before `u` or `d` in one word (`-sSu`, `-fsSLd`). */
const CURL_FLAGS = "[#0-46aBfGgIijJklLMNnOpqRSsVvZ]*";
const USER_OPTION = String.raw`\b(?:curl|https?)\s${REST}(?:-${CURL_FLAGS}[uU]|-a|--user|--proxy-user|--auth)(?:=|[ \t]*)`;

const PATTERNS: readonly RegExp[] = [
  // Any program: an option whose name says it.
  String.raw`(?:^|[\s"'])--?(?:password|passwd|passphrase|passcode|auth-token|access-token|api-?key|client-secret|secret-key|token|secret)(?:=|[ \t]+)${VALUE}`,
  // The short options that mean it for one program only.
  String.raw`\b(?:mysql|mysqldump|mysqladmin|mysqlimport|mariadb|mariadb-dump)\s${REST}-p${VALUE}`,
  String.raw`\bsshpass\s${REST}-p[ \t]*${VALUE}`,
  String.raw`\b(?:docker|podman|helm)\s${REST}login\s${REST}-p[ \t]*${VALUE}`,
  String.raw`\bredis-cli\s${REST}-a[ \t]+${VALUE}`,
  String.raw`\bsecurity\s+add-\S+\s${REST}-[wp][ \t]*${VALUE}`,
  String.raw`-pass(?:in|out)?[ \t]+pass:${VALUE}`,
  String.raw`-pass(?:in|out)?[ \t]+"pass:([^"\n]+)"`,
  String.raw`-pass(?:in|out)?[ \t]+'pass:([^'\n]+)'`,
  String.raw`(?=mongo\s)${COMMAND}mongo\s${REST}-p[ \t]*${VALUE}`,
  String.raw`${PROGRAM}(?:mongosh|mongodump|mongorestore|mongoexport|mongoimport)\s${REST}-p[ \t]*${VALUE}`,
  String.raw`${PROGRAM}ldap(?:search|modify|add|delete|whoami|passwd|compare|modrdn)\s${REST}-[A-Za-z]*w[ \t]*${VALUE}`,
  String.raw`(?=zip\s)${ZIP_COMMAND}zip\s${REST}-[A-Za-z]*P[ \t]*${VALUE}`,
  String.raw`${PROGRAM}unzip\s${REST}-[A-Za-z]*P[ \t]*${VALUE}`,
  String.raw`${PROGRAM}7z[azr]?\s${REST}-p${VALUE}`,
  String.raw`${PROGRAM}openssl\s+(?:enc|aes[\w-]*|des[\w-]*|bf[\w-]*|camellia[\w-]*|chacha20)\s${REST}-k[ \t]+${VALUE}`,
  String.raw`${PROGRAM}gh\s${REST}secret\s+set\s${REST}(?:-b|--body)(?:=|[ \t]*)${VALUE}`,
  // `echo password | docker login --password-stdin`, and `echo value | gh secret set NAME`.
  String.raw`${PROGRAM}(?:echo|printf)[ \t]+(?:-[neE]+[ \t]+|--[ \t]+)*(?:(?:"%s(?:\\n)?"|'%s(?:\\n)?'|%s)[ \t]+)?${VALUE}[ \t]*\|[^\n|;&]{0,400}?(?:\s--password-stdin(?![\w-])|\bgh\s[^\n|;&]{0,400}\bsecret\s+set\s)`,
  // `htpasswd -nb user password`, and `htpasswd -b file user password`.
  String.raw`\bhtpasswd${flagged("n")}${flagged("b")}${FLAG}+[ \t]+${WORD}[ \t]+${VALUE}`,
  String.raw`\bhtpasswd(?!${FLAG}*?[ \t]+-[A-Za-z]*n)${flagged("b")}${FLAG}+[ \t]+${WORD}[ \t]+${WORD}[ \t]+${VALUE}`,
  // `user:password`: the name stays readable.
  // In quotes the password may hold spaces, so those forms come first.
  String.raw`${USER_OPTION}"[^"\n:]*:((?![$<\[])(?:[^"\n\\]|\\[^\n])+)"`,
  String.raw`${USER_OPTION}'[^'\n:]*:((?![$<\[])[^'\n]+)'`,
  String.raw`${USER_OPTION}["']?[^\s"':]*:${VALUE}`,
].map((source, i) => new RegExp(source, i === 0 ? "dgi" : "dg")); // a short option's case matters: mysql's -P is a port

/**
 * The credential of an `Authorization` header, whatever it looks like: to the end of its quotes, or to the next space
 * where there are none. A variable or a placeholder is left alone, as above.
 */
const AUTHORIZATION: readonly RegExp[] = [
  /"(?:Proxy-)?Authorization:\s*(?:(?:Bearer|Basic|token)\s+)?((?!(?:Bearer|Basic|token)\s|[\s$<[])[^"\n]+)/dgi,
  /'(?:Proxy-)?Authorization:\s*(?:(?:Bearer|Basic|token)\s+)?((?!(?:Bearer|Basic|token)\s|[\s$<[])[^'\n]+)/dgi,
  /\bAuthorization\\?["']?(?:\s|\\ )*:(?:\s|\\ )*\\?["']?(?:Bearer|Basic|token)(?:\s|\\ )+((?![$<[])[^\s"'\\]+)/dgi,
];

/** One argument, quoted parts and all, of curl's or wget's options that hold a request body. */
const BODY_ARGUMENT = new RegExp(
  String.raw`(?<=\s)(?:-${CURL_FLAGS}[dF]|--data[\w-]*|--form[\w-]*|--json|--post-data|--body-data)(?:=|[ \t]*)((?:"(?:\\[\s\S]|[^"\\]){0,4000}"|'[^']{0,4000}'|[^\s"'|;]+)+)`,
  "dg",
);
/** A field of a form or JSON body whose name says it holds a password, and its value. */
const BODY_FIELD = /(?:^|[&?{,"'\s[])[\w.[\]-]{0,80}?(?:password|passwd|(?<![A-Za-z])pass|pwd|passphrase|secret|token|api[_-]?key)(?:_?confirmation)?\]?\\?["']?\s*[=:]\s*(?:\\"((?:[^"\\\n]|\\(?!"))+)\\"|"((?:\\.|[^"\\\n])+)"|'([^'\n]+)'|(?<==\s*)(?![$<[@{])([^"'&\\\n]+)|(?![$<[@{])([^\s"'&,}\\]+))/dgi;

/** Where `curl -d password=...` and its like hold a password. */
function bodyFields(content: string): { start: number; end: number; value: string }[] {
  if (!/\b(?:curl|wget)\b/.test(content)) return [];
  const found: { start: number; end: number; value: string }[] = [];
  for (const argument of content.matchAll(BODY_ARGUMENT)) {
    const from = argument.indices?.[1]?.[0] ?? 0;
    for (const field of argument[1]!.matchAll(BODY_FIELD)) {
      const group = field.findIndex((value, i) => i > 0 && value !== undefined);
      const [start, end] = field.indices?.[group] ?? [];
      const value = field[group];
      if (start !== undefined && end !== undefined && value !== undefined) found.push({ start: from + start, end: from + end, value });
    }
  }
  return found;
}

const isValue = (value: string): boolean => !PROSE.test(value) && !value.startsWith("[REDACTED") && !/^\$/.test(value);

const finding = (start: number, end: number, value: string): DetectorMatch => ({ category: "secret", policyId: "secrets.password-argument", severity: "high", confidence: 0.8, start, end, value, mask: "secret", remediation: "Pass the password through a prompt, a file or the environment, not on the command line." });

/** `content` with `; & |` inside quotes blanked, at the same length: a quoted URL or name does not end its command. */
const quotedSeparatorsBlanked = (content: string): string => content.replace(/"(?:\\.|[^"\\\n])*"|'[^'\n]*'/g, (quoted) => quoted.replace(/[;&|]/g, "_"));

/** `text` with each line that ends in `\` joined to the next one, at the same length: it is one command. */
const linesJoined = (text: string): string => text.replace(/\\\r?\n/g, (mark) => " ".repeat(mark.length));

export function detectPasswordArguments(written: string): DetectorMatch[] {
  const matches: DetectorMatch[] = [];
  const content = linesJoined(written);
  // Every pattern needs one of these; most text has none.
  if (!/pass|pwd|token|secret|key|mysql|mariadb|curl|wget|https?\s|redis-cli|security\s|login|authorization|mongo|ldap|zip|\b7z|openssl/i.test(content)) return matches;
  const blanked = quotedSeparatorsBlanked(content);
  // As written first; then with quoted separators out of the way, for what that reading could not reach.
  for (const text of blanked === content ? [content] : [content, blanked]) {
    for (const pattern of [...PATTERNS, ...AUTHORIZATION]) {
      for (const match of text.matchAll(pattern)) {
        const group = match.findIndex((value, i) => i > 0 && value !== undefined);
        const [start, end] = match.indices?.[group] ?? [];
        if (start === undefined || end === undefined) continue;
        const value = content.slice(start, end);
        if (!isValue(value) || (text !== content && matches.some((found) => start < found.end && found.start < end))) continue;
        matches.push(finding(start, end, value));
      }
    }
  }
  for (const { start, end, value } of bodyFields(content)) {
    // Another pattern may name the same place.
    if (isValue(value) && !matches.some((match) => start < match.end && match.start < end)) matches.push(finding(start, end, value));
  }
  return matches;
}

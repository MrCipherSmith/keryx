// A password or token given to a program on its command line (`mysql -pX`, `docker login --password X`, `curl -u me:X`).
// Such a value has no shape of its own, so only the option in front of it says what it is.
//
// Used by the redactor of shown and sent text (`display-redaction.ts`), not by `keryx security scan`: there a sample line of
// documentation would be a finding. It knows common programs and option names, and nothing else. Pure.

import type { DetectorMatch } from "../types";

/** The value: quoted, or up to the next space or quote. A variable or a `<placeholder>` is no secret by itself. */
const VALUE = String.raw`(?:"([^"\n\\]+)"|'([^'\n]+)'|(?![$<\[-])([^\s"'\\;|&)]+))`;
/** Words that follow an option's name in prose and in a help text, where no value stands. */
const PROSE = /^(string|str|value|text|password|passwd|passphrase|token|secret|key|flag|flags|option|options|argument|arguments|parameter|is|are|was|and|or|to|for|from|of|with|without|the|a|an|in|on|as|if|when|must|should|can|cannot|not|instead|here|there|stdin|file|env|true|false|null|none|undefined)[.,:]?$/i;
/** The rest of one simple command, up to the option; bounded, so a long line costs little. */
const REST = String.raw`(?:[^\n|;&]{0,400}?\s)??`;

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
  // `user:password`: the name stays readable.
  String.raw`\b(?:curl|http|https)\s${REST}(?:-u|-U|-a|--user|--proxy-user|--auth)(?:=|[ \t]*)["']?[^\s"':]*:(?:(?![$<\[])([^\s"'\\;|&]+))`,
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

export function detectPasswordArguments(content: string): DetectorMatch[] {
  const matches: DetectorMatch[] = [];
  // Every pattern needs one of these; most text has none.
  if (!/pass|token|secret|key|mysql|mariadb|curl|https?\s|redis-cli|security\s|login|authorization/i.test(content)) return matches;
  for (const pattern of [...PATTERNS, ...AUTHORIZATION]) {
    for (const match of content.matchAll(pattern)) {
      const group = match.findIndex((value, i) => i > 0 && value !== undefined);
      const [start, end] = match.indices?.[group] ?? [];
      const value = match[group];
      if (start === undefined || end === undefined || value === undefined || PROSE.test(value) || value.startsWith("[REDACTED") || /^\$/.test(value)) continue;
      matches.push({ category: "secret", policyId: "secrets.password-argument", severity: "high", confidence: 0.8, start, end, value, mask: "secret", remediation: "Pass the password through a prompt, a file or the environment, not on the command line." });
    }
  }
  return matches;
}

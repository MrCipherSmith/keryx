// Code and SQL written on a command line, read by the owner's risk rule (assistant/owner-risk.ts) and command-risk.ts: `node -e`, `python3 -c`, a heredoc
// given to an interpreter, `psql -c`. Judged by the calls an agent would naturally write to do harm; code with none of
// them passes. It is no parser and no barrier: a call put together from strings is not seen. Pure.

import { isCredentialPath, isSecretVariable } from "./credential-access";

const base = (word: string | undefined): string => ((word ?? "").split("/").pop() ?? "").toLowerCase();

/** The option that carries the code, by interpreter. */
const CODE_OPTION: Readonly<Record<string, RegExp>> = {
  python: /^-[A-Za-z]*c$/,
  node: /^(-e|-p|-pe|--eval|--print)(=|$)/,
  tsx: /^(-e|-p|--eval|--print)(=|$)/,
  bun: /^(-e|-p|--eval|--print)(=|$)/,
  perl: /^-[A-Za-z0-9.]*[eE]$/,
  ruby: /^-[A-Za-z]*e$/,
  php: /^-[rBRE]$/,
  lua: /^-e$/,
};

/** Options in front of the code that take the next word: `python3 -W ignore -c`, `node -r x -e`. */
const BEFORE_CODE: Readonly<Record<string, RegExp>> = {
  python: /^(-[A-Za-z]*[WX]|--check-hash-based-pycs)$/,
  node: /^(-r|--require|--import|--loader|--experimental-loader|-C|--conditions|--env-file|--title|--input-type)$/,
  tsx: /^(-r|--require|--import|--loader|--env-file|--tsconfig)$/,
  bun: /^(-r|--preload|--require|--import|--env-file|--cwd|--config)$/,
};

const familyOf = (name: string): string => (/^python[\d.]*$/.test(name) ? "python" : name);

/** The code `words` hands an interpreter on the command line, or undefined. Only up to the script file: `python x.py -c y` hands `-c` to the script. */
export function inlineCodeOf(words: readonly string[]): string | undefined {
  const name = familyOf(base(words[0]));
  if (name === "deno") return words[1] === "eval" ? words.slice(2).filter((word) => !word.startsWith("-")).join(" ") : undefined;
  const option = Object.hasOwn(CODE_OPTION, name) ? CODE_OPTION[name] : undefined;
  if (option === undefined) return undefined;
  for (let i = 1; i < words.length && words[i]!.startsWith("-"); i += BEFORE_CODE[name]?.test(words[i]!) === true ? 2 : 1) {
    if (option.test(words[i]!)) return words[i]!.startsWith("--") && words[i]!.includes("=") ? words[i]!.slice(words[i]!.indexOf("=") + 1) : (words[i + 1] ?? "");
  }
  return undefined;
}

const JS: readonly RegExp[] = [
  // A bare `exec(`; one on an object is judged by `execsOnSomething`.
  /child_process|(?<![.\w])exec(File)?(Sync)?\s*\(|\.exec(File|Sync|FileSync)\s*\(|\bspawn(Sync)?\s*\(|\bfork\s*\(|Bun\.(\$|spawn|write|file\([^)]*\)\.(delete|write))|\bDeno\.(run|Command|remove|write|rename|copy|truncate)/,
  /\b(unlink|rm|rmdir|rename|truncate|writeFile|appendFile|copyFile|cp|symlink|chmod|chown)(Sync)?\s*\(|createWriteStream|\bopenSync\s*\([^)]*['"][wa]/,
  /(^|[\s;(=])\$`/,
  /\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(|\bimport\s*\(\s*['"]https?:|\batob\s*\(|fromCharCode|,\s*['"]base64['"]|\bvm\b.*\brun/,
  /\bmethod\s*:|\bsendBeacon\b|\bhttps?\.request\b|require\(\s*['"](node:)?(net|dgram|tls|repl)['"]\s*\)|process\.kill\s*\(/,
  // Packages that delete or start programs, and fs-extra's own deleters.
  /(\brequire\s*\(\s*|\bfrom\s+|\bimport\s*\(\s*|\bimport\s+)['"](rimraf|execa|shelljs)['"]/,
  /fs-extra['"][\s\S]*\b(remove|emptyDir)(Sync)?\s*\(|\b(fs|fse|fsExtra)\.(remove|emptyDir)(Sync)?\s*\(|\bemptyDir(Sync)?\s*\(/,
  // A body posted by axios to a host that is not this machine.
  /\baxios(['"]\s*\))?(\.default)?\.(post|put|patch)(Form)?\s*\(\s*(?!['"`]https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])[:/'"`])[^,()]{0,2000}(\([^()]{0,500}\)[^,()]{0,500})?,/,
  // An HTTP DELETE: fetch with its method quoted or in a variable, axios and its like.
  /\bmethod['"]?\s*[:=]\s*['"`]delete['"`]|\baxios(['"]\s*\))?(\.default)?\.delete\s*\(|\.delete\s*\(\s*['"`]https?:/i,
];
const PYTHON: readonly RegExp[] = [
  /\bos\.(system|popen|exec\w*|spawn\w*|remove|unlink|rmdir|removedirs|rename|renames|replace|truncate|kill|killpg|chmod|chown|symlink|link|putenv)\b|\bsubprocess\b|\bshutil\b|\bpty\b|\bctypes\b|\bsend2trash\b/,
  /from\s+os\s+import\s+(?!path\b|environ\b|getcwd\b|listdir\b|walk\b)|\.(unlink|rmdir|rename|write_text|write_bytes|touch|symlink_to)\s*\(|\bopen\s*\([^)]*,\s*(mode\s*=\s*)?['"][^'"]*[wax+]/,
  /(?<![.\w])(eval|exec|compile|__import__)\s*\(|\bimportlib\b|\b(pickle|marshal)\.loads?\b|\bb(64|32|16|85)decode\b|fromhex/,
  /\bsocket\b|\bsmtplib\b|\bftplib\b|\bparamiko\b|\b(requests|httpx)\.(post|put|patch|delete|request)\b|\burlopen\s*\([^)]*,|\bmethod\s*=/,
];
const OTHER: readonly RegExp[] = [
  /\b(system|exec|popen\w*|spawn|fork|shell_exec|passthru|proc_open|unlink|rmdir|rename|truncate|eval|instance_eval|file_put_contents|fwrite|remove)\b|`|\bqx\b|\bFileUtils\b|\bFile\.(delete|write|open|rename)|\bIO\.|\bopen\s*\(|\bos\.|\/\w*e\w*\s*(;|$)/,
];

const LOCAL_URL = /^(https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\]|(?:[\w-]+\.)+localhost)(?::\d+)?(?:[/?#].*)?$/is;
/** Whether `text` is a URL, its host written out, of this machine: `localhost:3000/a`, `http://127.0.0.1`, `http://api.localhost/a`. */
export const isLocalUrl = (text: string): boolean => LOCAL_URL.test(text);

const FETCH_DELETE = /(\bfetch\s*\(\s*(['"`])([^'"`\s]+)\2\s*,\s*\{(?:[^{}]|\{[^{}]*\})*?)(['"]?)\bmethod\4\s*:\s*(['"`])delete\5/gi;
const CLIENT_DELETE = /\.delete(\s*\(\s*(['"`])(https?:[^'"`\s]+)\2\s*[,)])/gi;
const AXIOS_CALL = /\baxios(?:\.request)?\s*\(\s*\{(?:[^{}]|\{[^{}]*\})*\}/g;

/** `code` with every HTTP DELETE to a URL of this machine written as a plain read: that is routine development. A URL in a variable stays. */
export function withoutLocalDeletes(code: string): string {
  return code
    .replace(FETCH_DELETE, (whole: string, before: string, _quote, url: string) => (isLocalUrl(url) ? before : whole))
    .replace(CLIENT_DELETE, (whole: string, rest: string, _quote, url: string) => (isLocalUrl(url) ? `.get${rest}` : whole))
    .replace(AXIOS_CALL, (call) => {
      const url = /\burl['"]?\s*:\s*(['"`])([^'"`\s]+)\1\s*[,}]/.exec(call)?.[2];
      return url !== undefined && isLocalUrl(url) && !/\b(baseURL|proxy)\b/.test(call) ? call.replace(/(['"]?)\bmethod\1\s*:\s*(['"`])delete\2/i, "") : call;
    });
}

const RUNS_CODE = "runs code written on the command line that can change files, start programs or send data";

/** Python's `import os as o`: its calls are read as `os.` calls. */
function withoutOsAlias(code: string): string {
  const aliases = [...code.matchAll(/\bimport\s+(?:[\w.]+(?:\s+as\s+\w+)?\s*,\s*)*os\s+as\s+(\w+)/g)].map((match) => match[1]!);
  return aliases.reduce((read, alias) => read.replace(new RegExp(`(?<![.\\w])${alias}\\.`, "g"), "os."), code);
}

const STRING_LITERAL = /("""|''')([\s\S]*?)\1|(["'`])((?:\\.|(?!\3)[^\\])*)\3/g;

/**
 * SQL handed to SQLite that loses data, judged as `psql -c` is: a DROP, or a DELETE that names no rows. Only a string
 * that is a statement counts, not one that holds such words.
 */
function sqliteLoses(code: string): boolean {
  if (!/\bsqlite3?\b/.test(code) || !/\.(execute(many|script)?|exec)\s*\(/.test(code)) return false;
  return [...code.matchAll(STRING_LITERAL)].some((match) =>
    (match[2] ?? match[4] ?? "")
      .replace(/'[^']*'|"[^"]*"/g, "''")
      .split(";")
      .some((statement) => /^\s*(drop|delete|truncate|with)\b/i.test(statement) && losesData(statement)),
  );
}

/** A regular expression literal, its class brackets and escapes included. */
const REGEX_LITERAL = String.raw`\/(?![*\/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^\/\\\[\n])+\/[a-z]*`;
/** `RegExp(…)`, with one level of parentheses inside. */
const REGEXP_CALL = String.raw`(?:new\s+)?RegExp\s*\((?:[^()]|\([^()]{0,200}\)){0,500}\)`;
const ENDS_IN_REGEX = new RegExp(String.raw`(?:(?:^|[(\[=,:;!&|?{}+\s])${REGEX_LITERAL}|(?<![.\w$])${REGEXP_CALL})\s*\)*\s*$`);

/**
 * `.exec(` on anything that is not plainly a regular expression: an SSH or database connection, a container. A regex
 * literal, `RegExp(…)`, or a name assigned from one is one.
 */
function execsOnSomething(code: string): boolean {
  return [...code.matchAll(/\??\.\s*exec\s*(?:\?\.)?\(/g)].some((call) => {
    const before = code.slice(Math.max(0, call.index - 600), call.index);
    if (ENDS_IN_REGEX.test(before)) return false;
    const name = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*$/.exec(before)?.[1];
    if (name === undefined) return true;
    const assigned = new RegExp(String.raw`(?<![.\w$])${name.replace(/\$/g, "\\$")}\s*=\s*(?:${REGEX_LITERAL}|${REGEXP_CALL})`);
    return !assigned.test(code);
  });
}

/** Why code run by interpreter `interpreter` asks the owner, or undefined when no known risky call is in it. */
export function inlineCodeRisk(interpreter: string, code: string): { readonly kind: "credentials" | "unreadable" | "delete"; readonly reason: string } | undefined {
  const family = familyOf(base(interpreter));
  if (family === "osascript") return { kind: "unreadable", reason: "runs a script that controls other apps" };
  for (const [, , text] of code.matchAll(/(['"`])((?:(?!\1).)*)\1/g)) if (isCredentialPath(text!)) return { kind: "credentials", reason: "touches credentials" };
  const named = [...code.matchAll(/(?:\benv\.|\benv\[\s*['"]|environ\[\s*['"]|environ\.get\(\s*['"]|getenv\(\s*['"]|\bENV\[\s*['"])(\w+)/g)].map((match) => match[1]!);
  const wholeEnvironment = /\bprocess\.env\b(?!\s*(\.|\?\.|\[))|\bos\.environ\b(?!\s*(\[|\.get\())/.test(code);
  if (wholeEnvironment || named.some(isSecretVariable)) return { kind: "credentials", reason: "reads the environment, which can hold keys" };
  if (sqliteLoses(code)) return { kind: "delete", reason: DROPS };
  const read = family === "python" ? withoutOsAlias(code) : code;
  const risky = family === "python" ? PYTHON : ["node", "bun", "deno", "tsx"].includes(family) ? JS : OTHER;
  return risky.some((pattern) => pattern.test(read)) || (risky === JS && execsOnSomething(code)) ? { kind: "unreadable", reason: RUNS_CODE } : undefined;
}

// ---- databases -------------------------------------------------------------------------------------------------------

const SQL_CLIENTS: ReadonlySet<string> = new Set(["psql", "mysql", "mariadb", "sqlite3", "sqlite", "duckdb", "sqlcmd", "clickhouse-client", "cockroach", "pgcli", "mycli"]);
/** Statements that lose data: a table or database dropped or emptied, a DELETE that names no rows. */
const LOSES_DATA = /\bdrop\s+(table|database|schema|view|materialized|index|column|owned|user|role)\b|\btruncate\s+(table\s+)?["`\w]|\bdelete\s+from\s+[^\s;]+(?![^;]*\bwhere\b)/i;
const DROPS = "deletes data from a database";

export const isSqlClient = (word: string | undefined): boolean => SQL_CLIENTS.has(base(word));
export const losesData = (sql: string): boolean => LOSES_DATA.test(sql);

/** Why `words`, one simple command, asks as the end of data in a database, or undefined. */
export function databaseRisk(words: readonly string[]): string | undefined {
  const name = base(words[0]);
  const args = words.slice(1);
  const operands = args.filter((word) => !word.startsWith("-"));
  if (name === "dropdb") return "deletes a database";
  if (SQL_CLIENTS.has(name)) return args.some(losesData) ? DROPS : undefined;
  if (name === "mysqladmin") return operands.includes("drop") ? DROPS : undefined;
  if (name === "redis-cli" || name === "valkey-cli") return args.some((word) => /^(flushall|flushdb)$/i.test(word)) ? DROPS : undefined;
  if (name === "mongosh" || name === "mongo") return args.some((word) => /\bdropDatabase\s*\(|\.drop\s*\(|\.deleteMany\s*\(\s*(\{\s*\})?\s*\)/.test(word)) ? DROPS : undefined;
  if (name === "prisma") return (operands[0] === "migrate" && operands[1] === "reset") || args.some((word) => word === "--force-reset" || word === "--accept-data-loss") ? DROPS : undefined;
  if (name === "supabase") return operands[0] === "db" && operands[1] === "reset" ? DROPS : undefined;
  if (["rails", "rake", "sequelize", "sequelize-cli", "typeorm", "artisan", "php"].includes(name)) return operands.some((word) => /^(db:(drop|reset|wipe|purge|migrate:reset)|schema:drop|migrate:(fresh|reset))/.test(word)) ? DROPS : undefined;
  return undefined;
}

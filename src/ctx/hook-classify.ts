// Harness-agnostic command classifier for the gdctx routing guard. This is the
// reusable core shared by every runtime (Claude, Codex, Cursor, …): given a
// shell command string, decide whether it should be routed through `keryx ctx`.
// It knows nothing about how any particular harness delivers the command or
// signals a block — that lives in the per-runtime adapters (runtimes.ts).
//
// The guard is deliberately NARROW (routing-only): it flags only the commands
// whose output floods context and where `keryx ctx` adds structural value
// (rg/grep, cat/head/tail, sed/awk file reads, find, recursive ls, git
// diff/log/show) and passes everything else through, so a generic output-
// compressing proxy can coexist. An explicit escape marker
// (`# keryx:raw <reason>`) always allows a raw command and self-documents why.
//
// A small set of read-only `git` subcommands is allowed WITHOUT routing —
// never blocked, no escape marker needed — because their output is already
// bounded and there is no compaction/redaction value to add: `git status`,
// `git blame`, `git branch`, `git tag`, bounded `git log --oneline -N`, and
// `git diff|log|show` with a file-summary flag (`--stat`, `--shortstat`,
// `--numstat`, `--name-status`, `--name-only`; `log` also needs a commit bound),
// and `git rev-parse` (see `isGitReadonlyAllowed`, checked before
// `GIT_ROUTABLE`, W7-AC9). Plain `git diff`/`git log`/`git show` (unbounded, or
// with a patch modifier like `-p`) and `git show <rev>:<path>` still route
// through `GIT_ROUTABLE`.

export interface HookClassification {
  block: boolean;
  // The raw command family that matched (e.g. "rg", "cat", "git log").
  matched?: string;
  // The `keryx ctx` form the agent should use instead.
  suggestion?: string;
  // Present (possibly empty string) when an escape marker allowed a raw command.
  escapeReason?: string;
}

// `# keryx:raw <reason>` opts out of the guard — but only where a shell would
// read it as a comment. Matched against the raw string, a command that merely
// CONTAINS the marker inside a quoted argument opted itself out:
// `grep -rn '#keryx:raw' src/` and `git log --grep='# keryx:raw'` both passed.
// The asymmetry is what gave it away — `splitPipeline` in this same file was
// taught that a `|` inside quotes is not a pipe, and this was left quote-blind.
const ESCAPE_MARKER = /#\s*keryx:raw\b[ \t]*([^\n]*)/i;

/**
 * The escape reason, or null when the command carries no unquoted marker.
 *
 * Scans for a `#` that is outside quotes, which is the only position a shell
 * treats as starting a comment.
 */
function escapeReasonOf(command: string): string | null {
  let quote: string | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const char = command[i]!;
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char !== "#") continue;
    const match = ESCAPE_MARKER.exec(command.slice(i));
    if (match && match.index === 0) {
      return (match[1] ?? "").trim();
    }
  }
  return null;
}

// Leading wrappers we skip past to find the real command in a segment.
const LEADING_SKIP = new Set(["sudo", "command", "time", "nice", "env", "builtin"]);

// Prefixes that mean the command is already routed / another tool's concern.
const ALREADY_ROUTED = new Set(["keryx", "rtk"]);

interface Route {
  readonly names: RegExp;
  readonly suggestion: string;
}

const ROUTES: readonly Route[] = [
  { names: /^(rg|grep|egrep|fgrep|ripgrep)$/, suggestion: 'keryx ctx rg "<pattern>" [path]' },
  { names: /^(cat|head|tail)$/, suggestion: "keryx ctx read <file> --mode compact" },
];

// `git <sub>` sub-commands whose output is long enough to route through ctx.
const GIT_ROUTABLE = /^(diff|log|show)$/;

// `git` global options that appear BEFORE the subcommand and take a value as
// a separate token (unless already `=`-attached, e.g. `--git-dir=/x`).
// `git -C <path> status` and friends are otherwise misread as subcommand
// `-C` — a real gap this fixes as a side effect of AC9, not a new promise
// about full `git` global-option coverage.
const GIT_GLOBAL_VALUE_OPTS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);

/** The `git` subcommand and its remaining args, skipping global options. */
function gitSubcommand(tokens: readonly string[]): { sub: string; args: string[] } | null {
  let i = 1; // tokens[0] === "git"
  while (i < tokens.length) {
    const token = tokens[i] ?? "";
    if (!token.startsWith("-")) {
      return { sub: token, args: tokens.slice(i + 1) };
    }
    const [flag] = splitFlagValue(token);
    if (GIT_GLOBAL_VALUE_OPTS.has(flag) && !token.includes("=")) {
      i += 2; // value-taking global opt: skip the flag AND its value token
      continue;
    }
    i += 1; // boolean global opt (--no-pager, -p, …) or an already `=`-attached one
  }
  return null;
}

// W7-AC9: bounded `git log --oneline -N` — both `--oneline` AND a numeric
// bound are required. `-N` (`-5`), `-n N`/`-nN`, and `--max-count[= ]N` all
// count as a bound; anything else (plain `git log`, `git log --oneline` with
// no bound) stays routed via GIT_ROUTABLE below.
const GIT_LOG_BOUND_SHORT = /^-\d+$/;
const GIT_LOG_BOUND_ATTACHED = /^-n\d+$/;
const GIT_LOG_BOUND_MAX_COUNT_EQ = /^--max-count=\d+$/;

// `git diff` forms whose output is a bounded summary rather than a patch.
// The W7 spec requires `--stat`; `--shortstat`/`--numstat` are the same
// bounded-summary family (one line, or one line per file with no hunk
// bodies) so they are allowed on the same rationale — documented here since
// the spec only named `--stat` explicitly.
//
// Exact tokens only — no `--stat=200` (a width argument, still a distinct
// token shape from the bare flag and not spelled out by the spec) and no
// other modifier riding alongside it. This is an explicit SAFE-flag
// allowlist, not a denylist of known-unsafe modifiers: a denylist admits
// anything it forgot to name (`-p`, `--dirstat`, `--word-diff`, `--cc`, …),
// which is exactly how `git diff --stat -p` (a 4297-line patch) got through
// the previous, modifier-based check.
//
// `--name-status` / `--name-only` are the same family: one line per changed file,
// no hunk bodies. `--no-renames`, `--no-color` and `--diff-filter=<letters>` only
// change how those lines are computed or drawn, never how many bodies print.
const GIT_SUMMARY_FLAGS = new Set(["--stat", "--shortstat", "--numstat", "--name-status", "--name-only"]);
const GIT_COSMETIC_FLAGS = new Set(["--no-renames", "--no-color"]);
const GIT_DIFF_FILTER = /^--diff-filter=[A-Za-z]+$/;
const GIT_DIFF_SAFE_FLAGS = new Set([...GIT_SUMMARY_FLAGS, ...GIT_COSMETIC_FLAGS, "--cached", "--staged"]);

/**
 * `git diff` is read-only-allowed only when every token is either one of
 * `GIT_DIFF_SAFE_FLAGS`, a `--` separator, or a non-flag operand (a revision
 * or a path — a diff is bounded by which paths/revisions it covers, never by
 * which flags name them). Any other flag falls through unclassified, which
 * routes it. At least one summary flag (`GIT_SUMMARY_FLAGS`) must be
 * present — `git diff --cached` or `git diff HEAD~1` alone still emit a full
 * patch and must stay routed.
 */
function isGitDiffReadonlyAllowed(args: readonly string[]): boolean {
  let hasSummaryFlag = false;
  let sawDashDash = false;
  for (const arg of args) {
    if (sawDashDash) continue; // path operand after `--`: always fine
    if (arg === "--") {
      sawDashDash = true;
      continue;
    }
    if (GIT_DIFF_SAFE_FLAGS.has(arg) || GIT_DIFF_FILTER.test(arg)) {
      if (GIT_SUMMARY_FLAGS.has(arg)) {
        hasSummaryFlag = true;
      }
      continue;
    }
    if (arg.startsWith("-")) {
      return false; // any other flag (`-p`, `--dirstat`, `--stat=200`, …): not allowlisted
    }
    // revision or path operand (does not start with `-`): fine
  }
  return hasSummaryFlag;
}

// `git log` flags that are safe alongside a bounded `--oneline` summary:
// cosmetic/filtering options that do not turn one line-per-commit into
// unbounded per-commit output. Exact tokens only, same rationale as the diff
// allowlist above.
const GIT_LOG_SAFE_FLAGS = new Set([
  ...GIT_SUMMARY_FLAGS,
  ...GIT_COSMETIC_FLAGS,
  "--oneline",
  "--decorate",
  "--graph",
  "--no-merges",
  "--first-parent",
  "--reverse",
]);

// W7-AC9 bound was previously accepted with no upper limit, so
// `git log --oneline -100000` slipped through as "bounded". A bound only
// counts as safe when it is capped at a size the guard's own rationale
// (bounded, no compaction value to add) actually holds for.
const GIT_LOG_MAX_BOUND = 200;

/**
 * `git log --oneline` is read-only-allowed only when every token is
 * `--oneline`, one of `GIT_LOG_SAFE_FLAGS`, a commit-count bound (`-N`,
 * `-n N`/`-nN`, `--max-count=N`/`--max-count N`) capped at
 * `GIT_LOG_MAX_BOUND`, a `--` separator, or a non-flag operand (a revision
 * range). Any other flag — `-p`, `--stat`, `--word-diff`, `--cc`, `-L…`,
 * `--remerge-diff`, `--format=…`, `--pretty=…`, an uncapped bound, and so on
 * — falls through unclassified, which routes it, rather than being
 * individually named as unsafe.
 */
function isGitLogReadonlyAllowed(args: readonly string[]): boolean {
  // One line per commit (`--oneline`) or a per-commit file summary: either is
  // bounded by the commit-count cap below, a patch never is.
  if (!args.includes("--oneline") && !args.some((a) => GIT_SUMMARY_FLAGS.has(a))) {
    return false;
  }
  let sawDashDash = false;
  let bound: number | null = null;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i] ?? "";
    if (sawDashDash) continue; // path/range operand after `--`: always fine
    if (token === "--") {
      sawDashDash = true;
      continue;
    }
    if (GIT_LOG_SAFE_FLAGS.has(token) || GIT_DIFF_FILTER.test(token)) continue;
    if (GIT_LOG_BOUND_SHORT.test(token)) {
      bound = Number(token.slice(1));
      continue;
    }
    if (GIT_LOG_BOUND_ATTACHED.test(token)) {
      bound = Number(token.slice(2));
      continue;
    }
    if (GIT_LOG_BOUND_MAX_COUNT_EQ.test(token)) {
      bound = Number(token.slice("--max-count=".length));
      continue;
    }
    if (token === "-n" || token === "--max-count") {
      const next = args[i + 1];
      if (!next || !/^\d+$/.test(next)) {
        return false; // malformed: no numeric value follows
      }
      bound = Number(next);
      i += 1;
      continue;
    }
    if (token.startsWith("-")) {
      return false; // any other flag: not allowlisted
    }
    // revision range operand (does not start with `-`): fine
  }
  return bound !== null && bound <= GIT_LOG_MAX_BOUND;
}

/**
 * `git show` is read-only-allowed only as a file summary of a commit: at least
 * one summary flag, nothing else from outside the safe lists, and no `<rev>:<path>`
 * operand. That names a blob or tree and prints its whole content whatever the
 * flags say, so it stays routed (`keryx ctx run -- git show <rev>:<path>`).
 */
function isGitShowReadonlyAllowed(args: readonly string[]): boolean {
  let hasSummaryFlag = false;
  let sawDashDash = false;
  for (const arg of args) {
    if (sawDashDash) continue;
    if (arg === "--") {
      sawDashDash = true;
      continue;
    }
    if (GIT_SUMMARY_FLAGS.has(arg)) {
      hasSummaryFlag = true;
      continue;
    }
    if (arg === "--oneline" || GIT_COSMETIC_FLAGS.has(arg) || GIT_DIFF_FILTER.test(arg)) continue;
    if (arg.startsWith("-")) return false;
    if (arg.includes(":")) return false; // <rev>:<path> blob/tree
    if (arg.includes("..")) return false; // a range shows every commit in it: no bound
  }
  return hasSummaryFlag;
}

/**
 * W7-AC9 read-only allowlist, checked BEFORE `GIT_ROUTABLE`: these pass
 * through exactly like `git status` already does today — never blocked,
 * never routed, no `# keryx:raw` needed — because their output is already
 * bounded and there is no compaction/redaction value `keryx ctx` would add.
 *
 * `branch`/`tag` are allowed unconditionally, including a mutating-looking
 * form like `git branch -D x` — this hook is a ROUTING guard, not a safety
 * gate, so a delete flag on a bounded-output subcommand is not this hook's
 * concern (see module header: it flags only commands whose output floods
 * context).
 *
 * `log`/`diff` are each checked against an explicit SAFE-flag allowlist
 * (`isGitLogReadonlyAllowed`/`isGitDiffReadonlyAllowed`) rather than a
 * denylist of known-unsafe modifiers — a denylist is only as complete as the
 * modifiers someone thought to name, which is how `--stat -p`, `--word-diff`,
 * `--cc`, `-L…`, `--remerge-diff`, `--dirstat`, `--format=…`, `--pretty=…`
 * and an uncapped `-100000` bound all got through the previous check.
 */
function isGitReadonlyAllowed(sub: string, args: readonly string[]): boolean {
  switch (sub) {
    case "status":
    case "blame":
    case "branch":
    case "tag":
      return true;
    case "log":
      return isGitLogReadonlyAllowed(args);
    case "diff":
      return isGitDiffReadonlyAllowed(args);
    case "show":
      return isGitShowReadonlyAllowed(args);
    case "rev-parse":
      return true; // prints a SHA, a path or a flag value: one short line per argument
    default:
      return false;
  }
}

// Commands that EXECUTE their here-document, so its body stays classified.
const SHELL_READING_STDIN = /(^|[\s;&|(/])(ba|z|da|k)?sh\b[^;&|\n]*$/;

/** Walks `text`, telling the callback which characters are outside quotes and escapes. Returns the open quote, if any. */
function scanUnquoted(text: string, onUnquoted: (index: number) => number): string | null {
  let quote: string | null = null;
  let i = 0;
  while (i < text.length) {
    const char = text[i]!;
    if (char === "\\" && quote !== "'") {
      i += 2;
    } else if (quote) {
      if (char === quote) quote = null;
      i += 1;
    } else if (char === "'" || char === '"') {
      quote = char;
      i += 1;
    } else {
      i = onUnquoted(i);
    }
  }
  return quote;
}

/**
 * The command text a shell would parse as commands: here-document bodies and
 * comments are left out.
 *
 * A here-document body is data on some command's stdin. Read as commands, any
 * script or note written with `cat > file <<'EOF'` was refused for a line it
 * merely contained. A body fed to a shell is the exception and is kept.
 */
function commandText(command: string): string {
  let out = "";
  let copied = 0;
  const skipTo = (from: number, to: number): number => {
    out += command.slice(copied, from);
    copied = to;
    return to;
  };
  let pending: { delimiter: string; stripTabs: boolean; keep: boolean }[] = [];
  scanUnquoted(command, (i) => {
    if (command[i] === "#" && (i === 0 || /[\s;&|(]/.test(command[i - 1]!))) {
      const end = command.indexOf("\n", i);
      return skipTo(i, end === -1 ? command.length : end);
    }
    if (command.startsWith("<<<", i)) return i + 3; // here-string: one word, no body
    if (command.startsWith("<<", i)) {
      const match = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([A-Za-z0-9_.-]+))/.exec(command.slice(i));
      if (!match) return i + 2;
      const before = out + command.slice(copied, i);
      pending.push({
        delimiter: match[2] ?? match[3] ?? match[4]!,
        stripTabs: match[1] === "-",
        keep: SHELL_READING_STDIN.test(before),
      });
      return skipTo(i, i + match[0].length);
    }
    if (command[i] !== "\n" || pending.length === 0) return i + 1;
    let at = i + 1;
    for (const doc of pending) {
      const bodyStart = at;
      let bodyEnd = at;
      while (at < command.length) {
        const newline = command.indexOf("\n", at);
        const lineEnd = newline === -1 ? command.length : newline;
        const line = command.slice(at, lineEnd);
        bodyEnd = at;
        at = Math.min(lineEnd + 1, command.length);
        if ((doc.stripTabs ? line.replace(/^\t+/, "") : line) === doc.delimiter) break;
        bodyEnd = at;
      }
      skipTo(bodyStart, at);
      if (doc.keep) out += command.slice(bodyStart, bodyEnd);
    }
    pending = [];
    return at;
  });
  return out + command.slice(copied);
}

// Split a command line into independently-executed STATEMENTS. A split on
// sequencing connectors is enough to catch `cd x && rg y` without a full
// shell parser. A connector inside quotes separates nothing: a commit message
// or a `python -c` script is one argument, whatever lines it holds. `|` is
// deliberately NOT a separator here — see `stages`.
function statements(command: string): string[] {
  const text = commandText(command);
  const parts: string[] = [];
  let start = 0;
  const openQuote = scanUnquoted(text, (i) => {
    const pair = text.slice(i, i + 2);
    const width = pair === "&&" || pair === "||" ? 2 : text[i] === ";" || text[i] === "\n" ? 1 : 0;
    if (width === 0) return i + 1;
    parts.push(text.slice(start, i));
    start = i + width;
    return start;
  });
  parts.push(text.slice(start));
  // An unbalanced quote means this reading went wrong somewhere. The plain
  // split of the whole command sees every line, so nothing hides behind it.
  const chosen = openQuote === null ? parts : command.split(/\|\||&&|;|\n/);
  return chosen.map((s) => s.trim()).filter(Boolean);
}

/** One stage's tokens without its output redirections, and whether stdout goes to a file. */
function withoutRedirections(tokens: readonly string[]): { tokens: string[]; stdoutToFile: boolean } {
  const kept: string[] = [];
  let stdoutToFile = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const match = /^(\d*|&)(>>|>\||>)(.*)$/.exec(tokens[i]!);
    if (!match) {
      kept.push(tokens[i]!);
      continue;
    }
    let target = match[3]!;
    if (target === "") {
      i += 1;
      target = tokens[i] ?? "";
    }
    // `2>` moves only stderr: what the command prints still arrives.
    if (match[1] === "" || match[1] === "1" || match[1] === "&") {
      stdoutToFile = target !== "" && !target.startsWith("&") && !/^["']?\/dev\/(stdout|stderr|tty|fd\/)/.test(target);
    }
  }
  return { tokens: kept, stdoutToFile };
}

/**
 * Every pipeline stage of every statement, in order.
 *
 * The first version of this kept only the first stage, on the premise that
 * "everything downstream of a `|` reads STDIN". That premise is FALSE, and the
 * recorded lesson `allowlist-not-a-boundary.md` predicted exactly this: a
 * pattern matches text and the shell re-interprets that text. `grep -rn P DIR`,
 * `cat FILE`, `find`, `sed -n … FILE` and `git log` all take operands and never
 * read stdin, so a one-token prefix disabled the guard for its entire target
 * set — `true | grep -rn foo src/` ran a full tree search and was recorded as
 * compliant, which is the false-clean defect the native-tool half of this same
 * change was written to close.
 *
 * Position was the wrong discriminator; whether the stage NAMES A FILE is a
 * better one — see `readsStdin`. It is not a complete one, and the difference
 * matters: the block decision still requires `tokens[0]` to be a member of a
 * fixed name list, so `sh -c 'grep -rn foo src/'`, `$(…)`, backticks, `eval`
 * and `xargs` pass unclassified, exactly as they did before this rule existed.
 * The accepted lesson `allowlist-not-a-boundary.md` says why that ceiling is
 * structural: a list of command names is incomplete by construction, and the
 * shell re-interprets text the pattern already matched.
 *
 * So this is a better nudge, not a boundary. The honest next step is not a
 * larger parser — it is for the routing audit to distinguish
 * classified-and-allowed from could-not-classify, so `ctx_used` stops asserting
 * compliance it never observed.
 */
interface Stage {
  readonly text: string;
  /** First in its pipeline: nothing upstream, so nothing to read from stdin. */
  readonly isFirst: boolean;
}

function stages(command: string): Stage[] {
  const out: Stage[] = [];
  for (const statement of statements(command)) {
    const parts = splitPipeline(statement);
    parts.forEach((text, index) => {
      const trimmed = text.trim();
      if (trimmed) out.push({ text: trimmed, isFirst: index === 0 });
    });
  }
  return out;
}

/**
 * Split on `|`, ignoring pipes inside quotes.
 *
 * `grep -E 'Test Files|Tests '` is ONE stage; splitting inside the quoted
 * pattern invented a second one and blocked a command the guard is meant to
 * allow. Still a shallow parser — it does not handle escapes or here-docs — but
 * the quoted-pipe case is the one that occurs in real commands.
 */
function splitPipeline(statement: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (const char of statement) {
    if (quote) {
      if (char === quote) quote = null;
      current += char;
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      current += char;
      continue;
    }
    if (char === "|") {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}

/** Tokens of a stage, treating a quoted run as a single token. */
function stageTokens(stage: string): string[] {
  return (stage.match(/'[^']*'|"[^"]*"|\S+/g) ?? []).filter(Boolean);
}

/**
 * Flags that take a value, so the token after them is NOT a path operand.
 *
 * Per command, not one shared set: `-f` means "read patterns from a file" to
 * grep and "follow" to tail, so a shared list swallowed `app.log` in
 * `tail -f app.log` and let a file read through. Getting this wrong is silent in
 * exactly one direction — it under-blocks — which is why it is spelled out.
 */
const VALUE_FLAGS: Record<string, ReadonlySet<string>> = {
  search: new Set(["-e", "--regexp", "-f", "--file", "-m", "--max-count", "-A", "-B", "-C", "--context"]),
  head: new Set(["-n", "--lines", "-c", "--bytes"]),
  tail: new Set(["-n", "--lines", "-c", "--bytes"]),
  sed: new Set(["-e", "--expression", "-f", "--file"]),
  awk: new Set(["-f", "-v"]),
};

function valueFlagsFor(command: string, searchLike: boolean): ReadonlySet<string> {
  return searchLike ? VALUE_FLAGS.search! : (VALUE_FLAGS[command] ?? new Set<string>());
}

/**
 * True when this stage is filtering a stream rather than reading the tree.
 *
 * The distinction the change was actually reaching for: `grep -E 'Tests'` has a
 * pattern and no path, so it can only be reading stdin; `grep -rn foo src/`
 * names a directory. A recursive flag settles it on its own — `-r` with no path
 * still walks the working directory.
 *
 * `find`, `ls` and `git log|diff|show` never read stdin in any useful sense and
 * are therefore never filters, whatever their position.
 */
function readsStdin(tokens: readonly string[], isFirst: boolean): boolean {
  const [command, ...rest] = tokens;
  if (!command) {
    return true;
  }
  if (/^(find|ls|git)$/.test(command)) {
    return false;
  }
  // `rg` defaults to a RECURSIVE search of the working directory, so `rg y` with
  // no path is a tree search — unlike `grep y`, which reads stdin. It is a
  // filter only when something upstream is feeding it. This is the one place
  // position legitimately matters, and getting it wrong let `cd x && rg y`
  // through, which is the case the statement split exists to catch.
  if (/^(rg|ripgrep)$/.test(command) && isFirst) {
    return false;
  }
  const searchLike = /^(rg|grep|egrep|fgrep|ripgrep)$/.test(command);
  const valueFlags = valueFlagsFor(command, searchLike);
  // The first operand of a search is its PATTERN, and of sed/awk its SCRIPT —
  // neither is a path. Giving the allowance only to search-like commands refused
  // `bun test | sed -n '1,5p'` and `bun test | awk '{print $1}'`: exactly the
  // false-block class this whole rule exists to prevent, moved one command over.
  let operandsAllowed = searchLike || /^(sed|awk)$/.test(command) ? 1 : 0;
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i] ?? "";
    const [flag, attached] = splitFlagValue(token);
    // Scoped to commands that HAVE a pattern or script. Applying it to every
    // command reintroduced the `tail -f app.log` bug one layer up: `-f` is
    // "follow" to tail and the check ate the filename as its value. The same
    // mistake the per-command VALUE_FLAGS table exists to prevent.
    if (operandsAllowed > 0 && PATTERN_FLAGS.has(flag)) {
      // The pattern came from the flag, so the operand allowance was never
      // spent on it — and every remaining operand is a path. Without this,
      // `grep -e foo file.ts` passed: the allowance absorbed the FILE.
      operandsAllowed = 0;
      if (attached === null) i += 1;
      continue;
    }
    if (valueFlags.has(flag)) {
      if (attached === null) i += 1; // the value is the next token, not an operand
      continue;
    }
    if (token.startsWith("-")) {
      if (searchLike && isRecursiveFlag(token)) {
        return false; // recursive: walks the tree with or without a path
      }
      continue;
    }
    if (operandsAllowed > 0) {
      operandsAllowed -= 1;
      continue;
    }
    return false; // a path operand: this stage reads files
  }
  return true;
}

/**
 * Flags that SUPPLY the pattern or script, so no operand is spent on it.
 *
 * Only consulted while an operand allowance is still outstanding, which is the
 * same thing as "this command takes a pattern or a script".
 */
const PATTERN_FLAGS = new Set(["-e", "--regexp", "-f", "--file", "--expression"]);

/** `--flag=value` and `-fvalue` split into the flag and its attached value. */
function splitFlagValue(token: string): [string, string | null] {
  if (token.startsWith("--")) {
    const eq = token.indexOf("=");
    return eq === -1 ? [token, null] : [token.slice(0, eq), token.slice(eq + 1)];
  }
  if (token.startsWith("-") && token.length > 2) {
    return [token.slice(0, 2), token.slice(2)];
  }
  return [token, null];
}

/**
 * Recursive in any spelling.
 *
 * The short-only `/^-[a-zA-Z]*[rR]/` could never match a long option — after
 * `^-` the next character is `-`, which `[a-zA-Z]*` cannot consume — so
 * `grep --recursive foo` walked the tree unguarded while `grep -r foo` blocked.
 */
function isRecursiveFlag(token: string): boolean {
  return (
    token === "--recursive" ||
    token === "--dereference-recursive" ||
    /^-[a-zA-Z]*[rR]/.test(token)
  );
}

// The meaningful leading tokens of a segment: skip env assignments (`FOO=bar`)
// and benign wrappers (`sudo`, `env`, …).
function leadingTokens(segment: string): string[] {
  const tokens = stageTokens(segment);
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i] ?? "";
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token) || LEADING_SKIP.has(token)) {
      i += 1;
      continue;
    }
    break;
  }
  return tokens.slice(i);
}

// Pure classifier — returns the first blocking match, or a non-blocking result.
export function classifyCommand(command: string): HookClassification {
  if (!command.trim()) {
    return { block: false };
  }

  const escapeReason = escapeReasonOf(command);
  if (escapeReason !== null) {
    return { block: false, escapeReason };
  }

  for (const stage of stages(command)) {
    const { tokens, stdoutToFile } = withoutRedirections(leadingTokens(stage.text));
    if (stdoutToFile) {
      continue; // written to a file: nothing reaches the context
    }
    if (readsStdin(tokens, stage.isFirst)) {
      continue;
    }
    const first = tokens[0];
    if (!first || ALREADY_ROUTED.has(first)) {
      continue;
    }

    for (const route of ROUTES) {
      if (route.names.test(first)) {
        return { block: true, matched: first, suggestion: route.suggestion };
      }
    }

    // sed/awk that PRINT file content flood context; route them through the
    // generic compaction wrapper. Skip `sed -i` (in-place edit, no stdout).
    if (first === "sed" || first === "awk") {
      const inPlace =
        first === "sed" &&
        tokens.slice(1).some((t) => t === "-i" || t.startsWith("-i") || t === "--in-place");
      if (!inPlace) {
        return { block: true, matched: first, suggestion: "keryx ctx run -- <command>" };
      }
    }

    // Large listings: `find` (any) and recursive `ls` (`-R`/`--recursive`).
    if (first === "find") {
      return { block: true, matched: "find", suggestion: "keryx ctx run -- <command>" };
    }
    if (
      first === "ls" &&
      tokens.slice(1).some((t) => t === "--recursive" || /^-[A-Za-z]*R/.test(t))
    ) {
      return { block: true, matched: "ls -R", suggestion: "keryx ctx run -- <command>" };
    }

    if (first === "git") {
      const gitCmd = gitSubcommand(tokens);
      if (gitCmd && isGitReadonlyAllowed(gitCmd.sub, gitCmd.args)) {
        continue; // W7-AC9: allowed without routing, never blocked, no escape marker needed
      }
      if (gitCmd && GIT_ROUTABLE.test(gitCmd.sub)) {
        const suggestion =
          gitCmd.sub === "diff"
            ? "keryx ctx diff [--staged|--stat|<revision>]"
            : `keryx ctx run -- git ${gitCmd.sub} …`;
        return { block: true, matched: `git ${gitCmd.sub}`, suggestion };
      }
    }
  }

  return { block: false };
}

// The guidance shown to the agent when a command is blocked.
export function buildBlockMessage(command: string, result: HookClassification): string {
  return [
    `[keryx ctx] Raw \`${result.matched}\` bypasses the gdctx routing layer (raw output floods context).`,
    `Use instead:  ${result.suggestion}`,
    `The routed form is compressed and recorded in the routing audit (ctx_used).`,
    `If raw output is genuinely required, append an escape marker with a reason:`,
    `  ${command.trim()}   # keryx:raw <why raw is needed>`,
  ].join("\n");
}

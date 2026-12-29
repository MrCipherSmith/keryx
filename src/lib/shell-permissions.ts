// Shell command allowlist for the interactive agent.
//
// - A rule is literal text, optionally ending in one `*` (a prefix grant); a
//   literal `*` / `?` inside it is escaped as `\*` / `\?`. The ask UI offers
//   once / always / reject, and "always" stores the exact command (escaped) or a
//   command-prefix pattern for the session (or config).
// - Precedence is deny > ask > allow.
//
// keryx stores shell allow patterns in `~/.local/share/keryx/permissions.json`
// (same XDG base as auth.json). Default is ask (prompt). Never throws.

import { existsSync } from "node:fs";
import path from "node:path";
import { ensureKeryxConfigDir, readConfigFile, type ConfigReadResult } from "./config-dir";
import { updateConfigFile } from "./config-update";
import { shellConfigPath } from "./shell-config";
import { hcAgentLaunchOf, isDestructiveCommand, touchesAgentCredentials, touchesHumanConfirmation, touchesSchedulerControl } from "./command-risk";
import { losesWork } from "./work-loss";
import { createHash } from "node:crypto";
import { commandWord, hasUnquotedMetacharacter, splitWords, stripAssignments } from "./shell-syntax";

export { hasUnquotedMetacharacter };

/** On-disk shell permission file shape. */
export interface ShellPermissions {
  /**
   * Patterns that auto-allow `shell_exec` without prompting. Case-sensitive
   * literal text; a single trailing `*` makes it a prefix grant, and `\*` / `\?`
   * are a literal `*` / `?`. Any other `*` or `?` makes the pattern invalid.
   * Examples: `keryx wiki index`, `keryx *`, `git status*`, `rm \*.log`.
   */
  allow: string[];
}

/**
 * Command words whose first token says nothing about what will actually run:
 * interpreters, generic wrappers, package/build runners, remote-exec and
 * download tools, container runtimes. A `<word> *` grant for any of them is a
 * grant of arbitrary code execution.
 *
 * The ban applies ONLY to the "everything after this word" form (`bash *`).
 * A narrower pattern that constrains the arguments (`bun test*`) is still
 * offerable, because it no longer covers arbitrary invocations.
 *
 * This list is an EXPEDIENT, not a boundary: it is inevitably incomplete. The
 * boundaries are the metacharacter rule and the destructive classifier below,
 * both of which apply to every pattern regardless of its first word.
 */
const PREFIX_BANNED: ReadonlySet<string> = new Set([
  // interpreters / runtimes
  "sh", "bash", "zsh", "ksh", "dash", "fish",
  "python", "python2", "python3", "node", "bun", "deno", "perl", "ruby", "php", "lua",
  "java", "dotnet", "rscript", "tclsh",
  // generic wrappers that execute their argument
  "env", "eval", "exec", "xargs", "nice", "nohup", "time", "watch", "script",
  "timeout", "stdbuf", "command", "builtin", "ionice", "taskset", "flock", "caffeinate", "chroot",
  "busybox", "strace", "ltrace", "unbuffer", "setsid", "chrt", "nsenter", "unshare", "fakeroot",
  "sudo", "doas", "su", "pkexec", "runas", "runuser",
  // remote execution and transfer
  "ssh", "scp", "rsync", "nc", "ncat", "socat", "telnet",
  // download tools (a fetched script is arbitrary code)
  "curl", "wget", "fetch", "aria2c", "httpie", "http",
  // container / cluster runtimes (equivalent to root on the host)
  "docker", "podman", "nerdctl", "kubectl", "helm", "systemd-run",
  // build/package runners that execute project-defined scripts
  "make", "npm", "npx", "yarn", "pnpm", "cargo", "go", "gradle", "mvn", "ant",
  "bunx", "pnpx", "uv", "uvx", "pipx", "poetry", "tsx", "ts-node", "pwsh", "powershell", "just", "rake",
  // tools whose flags execute arbitrary commands
  "git", "find", "awk", "gawk", "sed", "vim", "vi", "ex", "emacs", "gdb", "lldb",
  "at", "batch", "crontab", "tmux", "screen", "osascript", "open", "tee", "cd",
  // herdr's terminal CLI: `hc run` and `hc exec` start any program outside the sandbox
  "hc",
  // keryx itself (and any renamed/forked binary) — if the binary can run
  // arbitrary subcommands, a bare `<binary> *` grant is arbitrary execution
  "keryx",
]);

/**
 * Broad file readers. A bare `<reader> *` grant auto-approves reading ANY path,
 * so once remembered, `cat ~/.ssh/id_rsa` / `grep -r . /etc` would never prompt —
 * an arbitrary-secret-read channel into the model transcript (findings F2/F4). A
 * NARROWER pattern (`cat package.json*`, `grep foo *`) still constrains the target
 * and stays offerable; only the "everything after this word" form is refused.
 */
const PREFIX_BANNED_READERS: ReadonlySet<string> = new Set([
  "cat", "tac", "nl", "head", "tail", "less", "more", "grep", "egrep", "fgrep",
  "zgrep", "rg", "ag", "sort", "uniq", "cut", "strings", "od", "xxd", "hexdump", "dd",
]);

/**
 * Destructive-capable file mutators that the destructive classifier does NOT
 * escalate for a non-catastrophic target (e.g. `rm somefile`, `mv a b`). A bare
 * `<mutator> *` grant would then auto-approve `rm <glob>` / `mv <glob>` anywhere
 * in the cwd — silent workspace data loss (finding F5). Only the bare
 * "everything after this word" form is refused; a narrower pattern is offerable.
 */
const PREFIX_BANNED_MUTATORS: ReadonlySet<string> = new Set([
  "rm", "rmdir", "unlink", "mv", "cp", "shred", "truncate", "ln",
]);

/** Reason a pattern was refused (never silently dropped). */
export interface PatternRejection {
  pattern: string;
  reason: string;
}

/** Result of {@link validateShellPattern}. */
export type PatternValidation = { ok: true } | { ok: false; reason: string };

/**
 * Decide whether `pattern` may EVER auto-approve a command without prompting.
 *
 * Refuses, in order:
 *  1. empty / whitespace-only — matches nothing meaningful;
 *  2. a comment (`#` …) — `# *` matches `"# note\nrm -rf /"`;
 *  3. an unquoted shell metacharacter — the pattern would be matched against raw
 *     text that `/bin/sh -c` re-interprets;
 *  4. a destructive command (see `command-risk.ts`) — this is what a stored
 *     exact `rm -rf /` defeats;
 *  5. a bare `<interpreter> *` grant, or a `*` / `VAR=value *` grant that names
 *     no command at all;
 *
 * and, before all of those, a pattern whose `*` / `?` is not a single trailing
 * `*` (see {@link matchShellPattern}).
 *
 * Pure.
 */
export function validateShellPattern(pattern: string): PatternValidation {
  const trimmed = pattern.trim();
  if (trimmed.length === 0) {
    return { ok: false, reason: "empty pattern" };
  }
  const firstToken = trimmed.split(/\s+/)[0] ?? "";
  if (firstToken.startsWith("#")) {
    return { ok: false, reason: "a comment is not a command: `# *` matches any text followed by any command" };
  }
  if (parseShellPattern(trimmed) === undefined) {
    return {
      ok: false,
      reason:
        "a wildcard may only end the pattern (`git status*`); a `*` or `?` anywhere else is read as a glob, so an exact grant would cover other commands. Approve the command again to store it exactly",
    };
  }
  if (hasUnquotedMetacharacter(trimmed)) {
    return {
      ok: false,
      reason:
        "contains an unquoted shell metacharacter (; && || | ` $( < > &, or a newline); such a command can only be approved once, never remembered",
    };
  }
  if (isDestructiveCommand(trimmed)) {
    return { ok: false, reason: "destructive commands always require explicit confirmation and are never remembered" };
  }
  if (touchesAgentCredentials(trimmed)) {
    return {
      ok: false,
      reason:
        "touches the agent's own permission/credential files; remembering it would let one approved command disable the approval gate for every future session",
    };
  }
  // A wildcard pattern such as `systemctl *` or `keryx schedule *` has no control verb
  // in its text, yet it would cover one. So the pattern is refused by the command
  // family it can reach, not only by the verb it happens to spell out.
  if (touchesSchedulerControl(trimmed) || /\b(?:schedule|crontab|systemctl|launchctl|loginctl)\b|\btrigger\s+(?:\*|schedule|install|run)/i.test(trimmed.replace(/['"\\]/g, ""))) {
    return {
      ok: false,
      reason:
        "creates, changes or runs a scheduled background task, or drives the OS scheduler; a schedule exists only after the operator confirms its card, so this is never remembered",
    };
  }
  if (touchesHumanConfirmation(trimmed)) {
    return {
      ok: false,
      reason:
        "touches a human-confirmation command (SAC's confirm-review family, or `flow confirm`); that guarantee depends on a human answering a real approval prompt, so it is never remembered",
    };
  }
  const banned = bannedPrefixGrant(trimmed);
  if (banned !== undefined) {
    return { ok: false, reason: banned.reason };
  }
  return { ok: true };
}

/**
 * Get the running binary name from process.argv0, which may be a full path.
 * Examples:
 *   - `/usr/local/bin/keryx` → `keryx`
 *   - `bun` → `bun`
 *   - `/path/to/renamed-binary` → `renamed-binary`
 */
function getRunningBinaryName(): string {
  try {
    const argv0 = process.argv0;
    if (!argv0) return "";
    // Extract the final path component and remove any extension.
    const name = argv0.split(/[\\/]/).pop() ?? "";
    return name.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * When `pattern` is a bare "everything after this word" grant of a word we refuse
 * to remember, the word and a category-specific reason; else undefined. A pattern
 * that narrows the arguments (`bun test*`, `cat package.json*`) is not a bare
 * grant and is allowed.
 */
function bannedPrefixGrant(pattern: string): { word: string; reason: string } | undefined {
  if (parseShellPattern(pattern)?.prefix !== true) return undefined;
  // The words before the trailing `*`, judged by the command word: leading
  // `VAR=value` assignments cannot hide it, nor can `\bash` or a `(` opener.
  const words = stripAssignments(splitWords(pattern.slice(0, -1)));
  if (words.length === 0) {
    return {
      word: "",
      reason:
        "a `*` or `VAR=value *` grant names no command, so it would auto-approve every command; such a command can be approved once, never remembered",
    };
  }
  if (words.length > 1) return undefined;
  const word = commandWord(words);
  if (PREFIX_BANNED.has(word)) {
    return {
      word,
      reason: `\`${word} *\` grants arbitrary execution: ${word} is an interpreter or wrapper, so its first token does not constrain what runs`,
    };
  }
  // Also check if this pattern matches the running binary name dynamically.
  const runningBinary = getRunningBinaryName();
  if (runningBinary && word === runningBinary) {
    return {
      word,
      reason: `\`${word} *\` grants arbitrary execution: ${word} can run arbitrary subcommands, so remembering this grant would silently approve mutating/destructive operations forever`,
    };
  }
  if (PREFIX_BANNED_READERS.has(word)) {
    return {
      word,
      reason: `\`${word} *\` would auto-approve reading any file (including secrets outside the project); such a broad reader can be approved once, never remembered`,
    };
  }
  if (PREFIX_BANNED_MUTATORS.has(word)) {
    return {
      word,
      reason: `\`${word} *\` would auto-approve modifying/deleting any path in the working directory; such a broad mutator can be approved once, never remembered`,
    };
  }
  return undefined;
}

/** Empty permissions (prompt everything). */
export function emptyShellPermissions(): ShellPermissions {
  return { allow: [] };
}

/** Absolute path to `permissions.json` next to `auth.json`. */
export function shellPermissionsPath(dir?: string): string {
  return path.join(path.dirname(shellConfigPath(dir)), "permissions.json");
}

/** A load that also reports which stored patterns were refused, and why. */
export interface ShellPermissionsAudit {
  permissions: ShellPermissions;
  rejected: PatternRejection[];
}

/**
 * Load permissions and partition them through {@link validateShellPattern}.
 *
 * Refused patterns are reported, NOT deleted: the file on disk is left untouched
 * so the user can see and edit it, and so a load can never silently destroy a
 * grant the user might still want in a narrower form. The UI surfaces
 * `rejected` before the first auto-approve of a session.
 *
 * Never throws.
 */
export function loadShellPermissionsWithAudit(dir?: string): ShellPermissionsAudit {
  try {
    const file = shellPermissionsPath(dir);
    if (!existsSync(file)) {
      return { permissions: emptyShellPermissions(), rejected: [] };
    }
    // `readConfigFile`, not `readFileSync`: an oversized file aborts the process
    // with SIGABRT, which the `catch` below cannot see, and this module's header
    // promises it never throws. A file that cannot be read grants nothing, which
    // is the fail-closed answer for an allowlist.
    const read = readConfigFile(file);
    if (!read.ok) {
      return { permissions: emptyShellPermissions(), rejected: [] };
    }
    const raw: unknown = JSON.parse(read.text);
    if (raw === null || typeof raw !== "object") {
      return { permissions: emptyShellPermissions(), rejected: [] };
    }
    const allowRaw = (raw as { allow?: unknown }).allow;
    const stored = Array.isArray(allowRaw)
      ? allowRaw.filter((p): p is string => typeof p === "string" && p.trim().length > 0).map((p) => p.trim())
      : [];

    const allow: string[] = [];
    const rejected: PatternRejection[] = [];
    for (const pattern of stored) {
      const verdict = validateShellPattern(pattern);
      if (verdict.ok) allow.push(pattern);
      else rejected.push({ pattern, reason: verdict.reason });
    }
    return { permissions: { allow }, rejected };
  } catch {
    return { permissions: emptyShellPermissions(), rejected: [] };
  }
}

/**
 * Load the ACTIVE permissions. Patterns that fail validation are excluded — a
 * caller cannot opt out of the migration, only observe it via
 * {@link loadShellPermissionsWithAudit}. Never throws.
 */
export function loadShellPermissions(dir?: string): ShellPermissions {
  return loadShellPermissionsWithAudit(dir).permissions;
}

/** Options for {@link saveShellPermissions}. */
export interface SaveShellPermissionsOptions {
  /**
   * Write patterns verbatim without validating them. ONLY for tests that need to
   * reproduce a file written by an older keryx; never set on a user path.
   */
  skipValidation?: boolean;
}

/** Persist permissions (0600). Invalid patterns are dropped. Never throws. */
export function saveShellPermissions(
  perms: ShellPermissions,
  dir?: string,
  options: SaveShellPermissionsOptions = {},
): void {
  try {
    const file = shellPermissionsPath(dir);
    // Through the shared helpers, not `mkdirSync` + `writeFileSync(..., mode)`.
    // Both of those apply their mode at CREATION only, and this writer sits in
    // the same directory as `auth.json` — under `umask 002` it CREATED that
    // directory at 0775, which is the precondition for replacing the credential
    // store. This file is the worse half: it decides which shell commands are
    // auto-approved, so a group member who appends `*` to the allowlist gets
    // silent approval of arbitrary commands in the operator's shell.
    ensureKeryxConfigDir(path.dirname(file));
    const cleaned = Array.from(new Set(perms.allow.map((p) => p.trim()).filter((p) => p.length > 0)));
    const body: ShellPermissions = {
      allow: options.skipValidation === true ? cleaned : cleaned.filter((p) => validateShellPattern(p).ok),
    };
    // Under the store lock and atomic (temp + rename): a truncate-then-write
    // let a concurrent reader parse half a file, fail closed to an empty list
    // and report a spurious fingerprint change.
    updateConfigFile(file, () => `${JSON.stringify(body, null, 2)}\n`);
  } catch {
    // best-effort
  }
}

/** The stored object, or `undefined` when the file is absent, unreadable or not a JSON object. */
function parsePermissionsFile(read: ConfigReadResult): Record<string, unknown> | undefined {
  if (!read.ok) return undefined;
  try {
    const raw: unknown = JSON.parse(read.text);
    return raw !== null && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Append one allow pattern (deduped) and save. Best-effort; never throws.
 * Returns the pattern that was stored, or `""` when it was REFUSED — the caller
 * must treat `""` as "this command can be approved once, but not remembered".
 */
export function allowShellPattern(pattern: string, dir?: string): string {
  const trimmed = pattern.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (!validateShellPattern(trimmed).ok) {
    return "";
  }
  // Appended to the RAW list as it is on disk at write time, under the store
  // lock — never to a list loaded earlier, which put back a pattern another
  // process had just removed. Entries that no longer validate stay in the file
  // (see `loadShellPermissionsWithAudit`); they are refused on load.
  try {
    const file = shellPermissionsPath(dir);
    ensureKeryxConfigDir(path.dirname(file));
    const outcome = updateConfigFile(file, (read) => {
      const raw = parsePermissionsFile(read) ?? {};
      const allowRaw: unknown[] = Array.isArray(raw.allow) ? raw.allow : [];
      if (allowRaw.some((entry) => typeof entry === "string" && entry.trim() === trimmed)) return undefined;
      return `${JSON.stringify({ ...raw, allow: [...allowRaw, trimmed] }, null, 2)}\n`;
    });
    // Not stored means not remembered: telling the operator otherwise is the
    // grant they will rely on next time and not find.
    if (outcome === "failed") return "";
  } catch {
    return "";
  }
  return trimmed;
}

/**
 * Remove one allow pattern (exact text, trimmed) from the stored file. Flow 396: the way a saved
 * "Always" grant is taken back, from the CLI, the shell's `/permissions` and its modal.
 *
 * It edits the RAW list and writes every other entry back untouched, including an entry that no
 * longer passes validation: {@link saveShellPermissions} would drop those, and removing one rule
 * must never silently delete another one the operator can still see (and fix) in the file.
 *
 * Returns whether the pattern was in the file. A file that cannot be read or parsed is left alone
 * and reports `false`. Never throws.
 */
export function removeShellPattern(pattern: string, dir?: string): boolean {
  const wanted = pattern.trim();
  if (wanted.length === 0) return false;
  try {
    const file = shellPermissionsPath(dir);
    if (!existsSync(file)) return false;
    ensureKeryxConfigDir(path.dirname(file));
    // Filtered from the file as it is at write time, under the store lock, so
    // a grant another process is writing at the same moment cannot carry the
    // removed pattern back in.
    let removed = false;
    const outcome = updateConfigFile(file, (read) => {
      removed = false;
      const raw = parsePermissionsFile(read);
      if (raw === undefined || !Array.isArray(raw.allow)) return undefined;
      const kept = raw.allow.filter((entry) => !(typeof entry === "string" && entry.trim() === wanted));
      if (kept.length === raw.allow.length) return undefined;
      removed = true;
      return `${JSON.stringify({ ...raw, allow: kept }, null, 2)}\n`;
    });
    return outcome === "written" && removed;
  } catch {
    return false;
  }
}

/**
 * Parse a stored pattern: the literal text it stands for, and whether it ends in
 * the one wildcard a pattern may carry (a trailing `*`, a prefix grant). `\*` and
 * `\?` are a literal `*` / `?`; every other backslash is literal. `undefined`
 * when any other unescaped `*` or `?` appears: such a pattern is a glob, and an
 * exact grant stored by an older keryx (`rm *.log`) would then approve
 * `rm -rf src x.log`. Pure.
 */
function parseShellPattern(pattern: string): { literal: string; prefix: boolean } | undefined {
  let literal = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    const next = pattern[i + 1];
    if (ch === "\\" && (next === "*" || next === "?")) {
      literal += next;
      i++;
      continue;
    }
    if (ch === "*" && i === pattern.length - 1) return { literal, prefix: true };
    if (ch === "*" || ch === "?") return undefined;
    literal += ch;
  }
  return { literal, prefix: false };
}

/** Escape `text` so a stored pattern matches exactly it: `rm *.log` → `rm \*.log`. Pure. */
export function escapeShellPatternLiteral(text: string): string {
  return text.replace(/[*?]/g, "\\$&");
}

/**
 * Match a stored pattern against a command (both trimmed). A pattern ending in
 * an unescaped `*` matches any command that starts with the text before it
 * (newlines included, so `cat *` covers `cat > file <<'EOF'\n…\nEOF`); any
 * other pattern must equal the command. A pattern with a `*` / `?` elsewhere is
 * invalid and matches nothing. Linear time: no glob engine, no backtracking.
 * Pure.
 */
export function matchShellPattern(pattern: string, command: string): boolean {
  const p = pattern.trim();
  const c = command.trim();
  if (p.length === 0) {
    return false;
  }
  const parsed = parseShellPattern(p);
  if (parsed === undefined) return false;
  return parsed.prefix ? c.startsWith(parsed.literal) : c === parsed.literal;
}

/**
 * True when `command` may be auto-approved from the allowlist.
 *
 * Barriers apply to the COMMAND before any pattern is consulted, and they
 * are independent of how the pattern was created — that is the point, because a
 * pattern saved by an older keryx (or hand-edited into the file) has not passed
 * {@link validateShellPattern}:
 *
 *  - an unquoted metacharacter means the string will be re-interpreted by
 *    `/bin/sh -c`, so a pattern match says nothing about what will run;
 *  - a destructive command always requires explicit confirmation;
 *  - a command touching the agent's own credentials, or SAC's confirm-review
 *    family or `flow confirm` (`touchesHumanConfirmation`), is never auto-approved from a stored
 *    pattern, no matter how that pattern got into the file.
 *
 * A command that loses work (`losesWork`) is approved by an exact pattern only, never by a prefix.
 *
 * Pure.
 */
export function isShellCommandAllowed(command: string, allow: readonly string[]): boolean {
  const cmd = command.trim();
  if (cmd.length === 0) {
    return false;
  }
  if (hasUnquotedMetacharacter(cmd)) {
    return false;
  }
  if (isDestructiveCommand(cmd)) {
    return false;
  }
  if (touchesAgentCredentials(cmd)) {
    return false;
  }
  if (touchesHumanConfirmation(cmd)) {
    return false;
  }
  // A command that loses work is approved only by a grant of exactly that command: `rm *` or `git *`, saved for something
  // harmless, must not answer for `rm -rf ../other` or `git reset --hard`.
  const exactOnly = losesWork(cmd);
  // A `*` / `VAR=value *` grant names no command: never honoured, however it got into the list.
  return allow.some(
    (pat) =>
      bannedPrefixGrant(pat.trim())?.word !== "" &&
      !(exactOnly && parseShellPattern(pat.trim())?.prefix === true) &&
      matchShellPattern(pat, cmd),
  );
}

/**
 * Content fingerprint of the stored permission file (`""` when it does not
 * exist). A session captures this once and compares before each auto-approve:
 * a change mid-session means the allowlist was rewritten by something other
 * than the approval UI, which is exactly the self-grant path this flow closes.
 *
 * Never throws.
 */
export function shellPermissionsFingerprint(dir?: string): string {
  try {
    const file = shellPermissionsPath(dir);
    if (!existsSync(file)) {
      return "";
    }
    const read = readConfigFile(file);
    if (!read.ok) {
      return "";
    }
    return createHash("sha256").update(read.text, "utf8").digest("hex");
  } catch {
    return "";
  }
}

/** What the approval UI may offer for one command. */
export interface ShellPatternSuggestion {
  exact: string;
  prefix: string;
  /** The UI may offer "always allow this exact command". */
  offerExact: boolean;
  /** The UI may offer "always allow anything starting with this word". */
  offerPrefix: boolean;
}

/**
 * Suggested patterns for the approval UI ("always" grants), each
 * with a flag saying whether it may be OFFERED at all.
 *
 * - exact: the full command, verbatim apart from trimming (whitespace inside
 *   quoted arguments and heredoc newlines must survive, or the grant never
 *   matches again), with `*` / `?` escaped so it matches only itself
 * - prefix: first token of the first line (escaped) + ` *`
 *
 * A destructive command offers neither grant, whatever its shape: "always" on a
 * destructive command is the exact path that put a literal `rm -rf /` into a
 * live allowlist (flow 115). Same reasoning extends to SAC's proposal-review/
 * confirm-token family or `flow confirm` (`touchesHumanConfirmation`): "always" there is the
 * exact path that would let a *later*, unrelated turn's `shell_exec` silently
 * satisfy the human-presence proof `keryx workspace confirm-review` exists to
 * require.
 */
export function suggestShellPatterns(command: string): ShellPatternSuggestion {
  const trimmed = command.trim();
  const exact = escapeShellPatternLiteral(trimmed);
  // First token from the first non-empty line only (ignore heredoc body).
  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? trimmed;
  const collapsed = firstLine.replace(/\s+/g, " ").trim();
  const first = collapsed.split(" ")[0] ?? collapsed;
  const prefix = first.length > 0 ? `${escapeShellPatternLiteral(first)} *` : exact;
  const neverRemember =
    trimmed.length > 0 && (isDestructiveCommand(trimmed) || touchesHumanConfirmation(trimmed) || hcAgentLaunchOf(trimmed) !== undefined);
  return {
    exact,
    prefix,
    offerExact: !neverRemember && validateShellPattern(exact).ok && isShellCommandAllowed(trimmed, [exact]),
    // `prefix` is a DERIVED pattern (`echo *`), not the command. Validating it
    // alone only proves the pattern's own text is clean and says nothing about
    // the command on screen, so the menu could offer an "always" grant that a
    // stored grant would then refuse to honour. `isShellCommandAllowed` is the
    // predicate a stored grant is actually run through, so ask IT whether a
    // grant of `prefix` would approve `trimmed` — the check `offerExact` gets
    // for free, because there the pattern IS the command.
    //
    // Kept in conjunction with `neverRemember` rather than replacing it: the
    // two overlap today, but a conjunction can only ever refuse more, and this
    // is not the place to bet on that overlap staying total.
    offerPrefix:
      !neverRemember && validateShellPattern(prefix).ok && isShellCommandAllowed(trimmed, [prefix]),
  };
}

/** Parse `shell_exec` tool input JSON (or a raw command string) → command text. */
export function parseShellExecCommand(inputJson: string): string {
  try {
    const parsed: unknown = JSON.parse(inputJson);
    if (parsed !== null && typeof parsed === "object" && typeof (parsed as { command?: unknown }).command === "string") {
      return (parsed as { command: string }).command.trim();
    }
  } catch {
    // raw string
  }
  return inputJson.trim();
}

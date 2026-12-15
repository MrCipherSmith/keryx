// "Automatic review": a review run the operator asked the shell to drive on its
// own. It is a property of one turn, not a permission mode — the mode still
// decides every approval the review does not cover (see AutomaticReviewRun).
// What it changes: the round limit (./round-limit.ts: 200, no question at the
// limit), the approval of the review's OWN commands and files, and which
// questions reach the operator.

import { existsSync, lstatSync, realpathSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { isNotFound, withFileLock, writeFileAtomic } from "../lib/fs";
import path from "node:path";
import { ASK_USER_EMERGENCIES } from "../harness/tool/builtin/ask-user-tool";
import type { InteractiveToolResult } from "../harness/tool/builtin/interactive-tools";
import { AUTOMATIC_REVIEW_DISCLOSURE_FILE } from "../review/chunks-estimate";
import { OPERATOR_DECISIONS_FILE, OPERATOR_DECISIONS_LOCK, foldFileName } from "../review/operator-decisions";
import { isReviewPackageDir, reviewsRoot } from "../review/package-location";
import { describeAutomaticReviewLimit } from "./round-limit";

/** The flag that records the mode on a review package's manifest. */
export const AUTOMATIC_REVIEW_FLAG = "--automatic";

/**
 * The `keryx review` subcommands an automatic review runs without asking, as
 * listed by `keryx review --help`. `gate refusal` handling stays in
 * `review complete` itself: nothing here is a way around it.
 *
 * - create: `start`, `attach`, `ingest` (only with `--automatic`, once per run)
 * - positional package ref: `status`, `report-parity`, `complete`
 * - `--package <dir>`: `ledger build`, `severity-audit`, `mutate`, `compare-reference`, `context-collect`
 * - files inside the package: `retry-plan --manifest`; `next --package` (writes only inside it)
 * - read-only analysis, output only inside the package: `scope`, `blast-radius`
 * Everything else under `review` (the other subcommands) keeps its normal approval.
 */
export const AUTOMATIC_REVIEW_CREATE_SUBCOMMANDS = ["start", "attach", "ingest"] as const;
export const AUTOMATIC_REVIEW_POSITIONAL_SUBCOMMANDS = ["status", "report-parity", "complete"] as const;
export const AUTOMATIC_REVIEW_PACKAGE_FLAG_SUBCOMMANDS = [
  "ledger",
  "severity-audit",
  "mutate",
  "compare-reference",
  "context-collect",
] as const;
export const AUTOMATIC_REVIEW_ANALYSIS_SUBCOMMANDS = ["scope", "blast-radius"] as const;
export const AUTOMATIC_REVIEW_PACKAGE_SUBCOMMANDS = [
  ...AUTOMATIC_REVIEW_POSITIONAL_SUBCOMMANDS,
  ...AUTOMATIC_REVIEW_PACKAGE_FLAG_SUBCOMMANDS,
  "retry-plan",
  "next",
  ...AUTOMATIC_REVIEW_ANALYSIS_SUBCOMMANDS,
] as const;

/** Where the run's manual-vs-automatic input counts and defaulted answers are written, inside the package. */
export { AUTOMATIC_REVIEW_DISCLOSURE_FILE };

const PHRASES: readonly RegExp[] = [
  /\bautomatic(?:ally)?[\s-]+(?:code[\s-]+|pr[\s-]+)?review\b/i,
  /\bauto[\s-]?review\b/i,
  /автоматическ\p{L}*\s+(?:код[\s-]?)?ревью/iu,
  /авто[\s-]?ревью/iu,
];

/** True when the operator's own line asks for an automatic review. */
export function isAutomaticReviewRequest(line: string): boolean {
  return PHRASES.some((phrase) => phrase.test(line));
}

/**
 * Appended to the operator's line for an automatic-review turn so the review
 * package the model creates records the mode, and so the model knows how its
 * questions are handled.
 */
export const AUTOMATIC_REVIEW_NOTE =
  `[automatic review] The operator asked for an automatic review. When you run ` +
  `\`keryx review start\`, \`attach\` or \`ingest\`, pass ${AUTOMATIC_REVIEW_FLAG} so the package records it; ` +
  "the review commands for that package then run without a prompt. " +
  "Questions via ask_user are answered with the recommended option and are not shown to the operator; " +
  `only a gate refusal that needs the operator's quote ("gate-waiver") or a reduced reviewer set ("reduced-reviewer-set") ` +
  "may be asked, with the matching `emergency` value, after the gate has refused. " +
  "Commands outside the review package and the review commands still ask, as always.";

/** The closed list of reasons an automatic review still stops to ask the operator. */
export const AUTOMATIC_REVIEW_EMERGENCIES: readonly string[] = [
  "a command outside the review's package or the review commands",
  "a destructive action",
  "provider authentication failure",
  "a gate refusal that needs the operator's quote (waiver)",
  "a reduced reviewer set",
  "a provider error after retries",
];

/** What `/mode` and the mode picker say about automatic review. */
export function describeAutomaticReviewMode(env: Record<string, string | undefined> = process.env): string {
  return (
    `Automatic review (name it in a request): ${describeAutomaticReviewLimit(env)}; ` +
    "its own review commands run without a prompt; every other question is answered with its default and counted; " +
    `it stops to ask only for: ${AUTOMATIC_REVIEW_EMERGENCIES.join("; ")}.`
  );
}

/** The line a turn announces when it belongs to an automatic review. */
export function describeAutomaticReviewTurn(env: Record<string, string | undefined> = process.env): string {
  return `[automatic review] this turn: ${describeAutomaticReviewLimit(env)}; the review's own commands run without a prompt; emergencies only.`;
}

export type ReviewInputKind = "manual" | "automatic";

export interface DisclosureEntry {
  kind: ReviewInputKind;
  what: string;
  detail: string;
}

export interface AutomaticReviewDisclosure {
  manual: number;
  automatic: number;
  entries: DisclosureEntry[];
}

const BARE_CHARACTER = /[A-Za-z0-9_@%+=,.:/-]/;

/**
 * A command made only of literal words — nothing a shell would expand, chain or
 * redirect. Quotes are accepted only around text the shell leaves alone: no
 * `$`, backtick or backslash inside double quotes, no newline anywhere.
 */
function literalWords(command: string): string[] | undefined {
  const words: string[] = [];
  let current: string | undefined;
  let i = 0;
  const text = command.trim();
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === " ") {
      if (current !== undefined) {
        words.push(current);
        current = undefined;
      }
      i += 1;
    } else if (ch === '"' || ch === "'") {
      const end = text.indexOf(ch, i + 1);
      if (end === -1) {
        return undefined;
      }
      const inner = text.slice(i + 1, end);
      if (inner.includes("\n") || inner.includes("\r") || (ch === '"' && /[$`\\]/.test(inner))) {
        return undefined;
      }
      current = (current ?? "") + inner;
      i = end + 1;
    } else if (BARE_CHARACTER.test(ch)) {
      current = (current ?? "") + ch;
      i += 1;
    } else {
      return undefined;
    }
  }
  if (current !== undefined) {
    words.push(current);
  }
  return words.length === 0 || words.some((word) => word.split("/").includes("..")) ? undefined : words;
}

/**
 * `--name value` and `--name=value` pairs of a literal argument list. A flag
 * with no value, or a bare flag followed by another flag, maps to an empty list.
 * Undefined when the same flag is given twice (the value would be ambiguous).
 */
function flagValues(args: readonly string[]): Map<string, string[]> | undefined {
  const flags = new Map<string, string[]>();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (!arg.startsWith("--")) {
      continue;
    }
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg : arg.slice(0, eq);
    if (flags.has(name)) {
      return undefined;
    }
    const next = args[i + 1];
    if (eq !== -1) {
      flags.set(name, [arg.slice(eq + 1)]);
    } else if (next !== undefined && (!next.startsWith("--") || next === "-")) {
      flags.set(name, [next]);
      i += 1;
    } else {
      flags.set(name, []);
    }
  }
  return flags;
}

/** `review mutate --test` runs a command: only the repository's own `bun test`, as the routine table allows. */
function isBunTest(command: string): boolean {
  const words = command.trim().split(/\s+/);
  const args = words.slice(2);
  return (
    words[0] === "bun" &&
    words[1] === "test" &&
    words.every((word) => /^[A-Za-z0-9_@%+=,.:/-]+$/.test(word)) &&
    !words.some((word) => word.split("/").includes("..")) &&
    args.every((word) => !word.startsWith("-") || /^--(?:bail|timeout=\d+)$/.test(word))
  );
}

/** Flags of `review start|attach|ingest` that read a file the model names. */
const CREATE_PATH_FLAGS = ["--research", "--report", "--refuted", "--verifications", "--premises"] as const;

/** What an approved `apply_patch` may write inside the package: data, never anything runnable. */
const PACKAGE_DATA_EXTENSIONS: ReadonlySet<string> = new Set([".md", ".json", ".jsonl", ".txt"]);
/**
 * Package data only the operator's own commands and cards write (flow 459 review): the operator's decisions, and the
 * lock directory beside them. A patch naming either is never approved without asking, so an agent cannot write an
 * answer the operator did not give. Folded ({@link foldFileName}): on a case-insensitive filesystem (APFS, NTFS
 * defaults) `Operator-Decisions.JSON` is the same file.
 */
const OPERATOR_ONLY_NAMES: ReadonlySet<string> = new Set([foldFileName(OPERATOR_DECISIONS_FILE), foldFileName(OPERATOR_DECISIONS_LOCK)]);
/**
 * The only path segments an approved patch may name (review SEC3-001). Package data names are keryx's own, all plain
 * ASCII; a JS case mapping is narrower than a filesystem's name match (U+017F long s folds to `s` on APFS, and
 * `toLowerCase` leaves it as it is), so a segment with anything else in it could alias an operator-only file and is
 * left to the operator.
 */
const SCOPED_BINDING_FILES = new Set([
  "manifest.json", "desk-attempt.json", "round.json", "publication-receipt.json", "session-publication-source.json",
  "publication-rejection", "plan-confirmation.json",
]);
const PLAIN_SEGMENT = /^[A-Za-z0-9._-]+$/;

/** Whether `file` exists as an entry, a dangling symlink included (existsSync follows the link). */
function entryExists(file: string): boolean {
  try {
    lstatSync(file);
    return true;
  } catch {
    return false;
  }
}

/**
 * `target` with every symlink in its existing part resolved; the part that does not exist yet is appended as written.
 * A dangling symlink resolves to "" (no package contains it), so a patch through one is never approved.
 */
function realTarget(target: string): string {
  let existing = target;
  const rest: string[] = [];
  while (!entryExists(existing)) {
    const parent = path.dirname(existing);
    if (parent === existing) return target;
    rest.unshift(path.basename(existing));
    existing = parent;
  }
  try {
    return path.join(realpathSync(existing), ...rest);
  } catch {
    return "";
  }
}

/** The segments of `target` below `base`. */
function segmentsBelow(base: string, target: string): string[] {
  return path.relative(base, target).split(/[\\/]/);
}

/** Whether every segment of `target` below `base` is plain ASCII ({@link PLAIN_SEGMENT}). */
function hasOnlyPlainSegments(base: string, target: string): boolean {
  return segmentsBelow(base, target).every((segment) => PLAIN_SEGMENT.test(segment));
}

/** Whether any segment of `target` below `base`, at any depth, folds to an operator-only name ({@link OPERATOR_ONLY_NAMES}). */
function touchesOperatorOnlyName(base: string, target: string): boolean {
  return segmentsBelow(base, target).some((segment) => OPERATOR_ONLY_NAMES.has(foldFileName(segment)));
}

/** Whether the real path `real` of a patch target lies outside the real package directory `realDir`. */
function escapesPackage(realDir: string, real: string): boolean {
  return !real.startsWith(`${realDir}${path.sep}`);
}

/**
 * The state of one automatic-review turn: which package it is bound to, whether
 * the completion gate has refused, and the count of inputs the operator gave
 * versus ones the shell supplied.
 *
 * It lowers exactly two prompts and nothing else. A shell command is approved
 * without asking only when it is a literal `keryx review <subcommand>` of the
 * closed set above aimed at THIS run's package; an `apply_patch` only when every
 * target lies inside that package. Every hard floor (credentials, destructive,
 * human confirmation, publish lease, read-only, untrusted content, a hook's ask)
 * is checked by the caller before this is consulted.
 */
export interface ScopedAutomaticReview {
  readonly url: string;
  readonly baseSha: string;
  readonly headSha: string;
  readonly verifyCreatedPackage: (id: string, dir: string) => Promise<boolean>;
}

export class AutomaticReviewRun {
  private binding: { id: string; dir: string; realDir?: string } | undefined;
  private scopedPackageCreated = false;
  private gateRefused = false;
  private readonly entries: DisclosureEntry[] = [];
  private disclosedEntries = 0;

  constructor(private readonly cwd: string, private readonly scope?: ScopedAutomaticReview) {}

  /** The ACP host has verified the existing package. A continuation never creates one. */
  bindContinuation(packageRef: { id: string; dir: string }): void {
    if (!this.scope || this.binding) return;
    this.scopedPackageCreated = true;
    const realDir = realTarget(packageRef.dir);
    if (realDir) this.binding = { ...packageRef, realDir };
  }

  private approvesScopedCreate(sub: string, args: string[], flags: Map<string, string[]>): boolean {
    const scope = this.scope;
    if (!scope) return false;
    // No named package, alternate target, or model-selected input file on the initial scoped grant.
    const allowed = new Set([AUTOMATIC_REVIEW_FLAG, "--target", "--target-ref", "--ref", "--base", "--head", "--host", "--memory-query"]);
    const ref = flags.get("--target-ref") ?? flags.get("--ref");
    return args.every(arg => !arg.startsWith("-") || allowed.has(arg.split("=", 1)[0] ?? ""))
      && !(flags.has("--target-ref") && flags.has("--ref"))
      && (sub === "plan"
        ? !flags.has("--target-ref") && !flags.has("--base") && flags.get("--target")?.[0]?.toLowerCase() === scope.url.toLowerCase() && ref?.[0] === scope.baseSha
        : ref?.[0]?.toLowerCase() === scope.url.toLowerCase() && flags.get("--target")?.[0] === "pr" && flags.get("--base")?.[0] === scope.baseSha)
      && flags.get("--head")?.[0] === scope.headSha && flags.get(AUTOMATIC_REVIEW_FLAG)?.length === 0;
  }

  get scoped(): boolean { return this.scope !== undefined; }

  promptNote(): string {
    const scope = this.scope;
    return scope ? `[automatic review] Desktop opted in for ${scope.url} at ${scope.baseSha}...${scope.headSha} only. ` +
      (this.binding ? `Continue the existing package ${path.relative(this.cwd, this.binding.dir)}; do not start a new package. ` :
        `After recording the Desktop round, plan with keryx review plan --target ${scope.url} --ref ${scope.baseSha} --head ${scope.headSha} --host keryx-shell --automatic. `) +
      `Keep --automatic on review start, attach and ingest for this package. The session permission mode, approvals, gates and publication policy still apply. ` +
      `If the revision changed, stop and report it; do not open a different revision in this turn.` : AUTOMATIC_REVIEW_NOTE;
  }

  /** The bound package directory, once the run has created it. */
  get packageDir(): string | undefined {
    return this.binding?.dir;
  }

  approvesShell(command: string): boolean {
    const words = literalWords(command);
    if (words === undefined || words[0] !== "keryx" || words[1] !== "review") {
      return false;
    }
    const sub = words[2];
    if (sub === undefined) {
      return false;
    }
    if ((AUTOMATIC_REVIEW_CREATE_SUBCOMMANDS as readonly string[]).includes(sub) || (this.scope && sub === "plan")) {
      if (this.binding !== undefined || this.scopedPackageCreated || !words.includes(AUTOMATIC_REVIEW_FLAG)) {
        return false;
      }
      const args = words.slice(3);
      const flags = flagValues(args);
      if (this.scope) return (sub === "start" || sub === "plan") && flags !== undefined && this.approvesScopedCreate(sub, args, flags);
      return (
        flags !== undefined &&
        CREATE_PATH_FLAGS.every((name) => !flags.has(name) || this.insideCwd(flags.get(name)?.[0] ?? "")) &&
        (!flags.has("--prior") || this.namesReviewPackage(flags.get("--prior")?.[0] ?? ""))
      );
    }
    if (this.scope && !this.binding) return false;
    // The legacy mutate grant runs tests from the checkout; a Desktop review's grant is for package data only.
    if (this.scope && sub === "mutate") return false;
    return this.approvesPackageCommand(sub, words.slice(3));
  }

  /**
   * Only data files: a test or script written into the package could later be run by an approved command. Each target is
   * read both as written and with symlinks resolved (a link named `notes.json` that points at the decisions file is the
   * decisions file, and one that points out of the package leaves it).
   */
  approvesPatchTargets(targets: readonly string[]): boolean {
    const dir = this.binding?.dir;
    if (dir === undefined || targets.length === 0 || (this.scope && !this.hasPinnedDirectory())) {
      return false;
    }
    const realDir = realTarget(dir);
    const isData = (file: string): boolean => PACKAGE_DATA_EXTENSIONS.has(path.extname(file).toLowerCase());
    return targets.every((target) => {
      const resolved = path.resolve(this.cwd, target);
      const real = realTarget(resolved);
      return (
        resolved.startsWith(`${dir}${path.sep}`) &&
        !escapesPackage(realDir, real) &&
        hasOnlyPlainSegments(dir, resolved) &&
        hasOnlyPlainSegments(realDir, real) &&
        isData(resolved) &&
        isData(real) &&
        !touchesOperatorOnlyName(dir, resolved) &&
        !touchesOperatorOnlyName(realDir, real) &&
        (!this.scope || [resolved, real].every(file => !SCOPED_BINDING_FILES.has(foldFileName(path.basename(file)))))
      );
    });
  }

  /** Reads what a finished `keryx review …` command did: binds the package it created, notes a refused gate. */
  observe(command: string, result: Pick<InteractiveToolResult, "isError" | "output">): void | Promise<void> {
    const words = literalWords(command);
    if (words === undefined || words[0] !== "keryx" || words[1] !== "review") {
      return;
    }
    const sub = words[2];
    if (sub === "complete" && result.isError === true) {
      this.gateRefused = true;
      return;
    }
    if (
      this.binding === undefined &&
      result.isError !== true &&
      sub !== undefined &&
      ((AUTOMATIC_REVIEW_CREATE_SUBCOMMANDS as readonly string[]).includes(sub) || (this.scope && sub === "plan")) &&
      words.includes(AUTOMATIC_REVIEW_FLAG)
    ) {
      const printed = (sub === "plan" ? /^plan: (.+)$/m : /^path: (.+)$/m).exec(result.output)?.[1]?.trim();
      const id = sub === "plan" && printed ? path.basename(printed) : /^# managed review: (\S+)/m.exec(result.output)?.[1];
      if (id === undefined || printed === undefined) {
        return;
      }
      const dir = path.resolve(this.cwd, printed);
      const metaproject = path.join(path.resolve(this.cwd), ".metaproject") + path.sep;
      if (!dir.startsWith(metaproject)) return;
      if (this.scope) {
        if (!this.approvesShell(command) || !isReviewPackageDir(dir, this.cwd)) return;
        this.scopedPackageCreated = true;
        const realDir = realTarget(dir);
        return this.scope.verifyCreatedPackage(id, dir).then(ok => {
          if (ok && this.binding === undefined && realDir === realTarget(dir)) this.binding = { id, dir, realDir };
        });
      }
      this.binding = { id, dir };
    }
  }

  /**
   * An `ask_user` call during the run. Returns the host's answer, or `undefined`
   * when the question goes on to the host: one of the two emergencies (accepted
   * only after the completion gate has refused), an irreversible/action question,
   * or a policy-tagged review question the arbiter or a person decides. Anything
   * else is defaulted here and counted as automatic.
   */
  answerAskUser(input: Record<string, unknown>): InteractiveToolResult | undefined {
    if (this.scope && !this.hasPinnedDirectory()) return undefined;
    const claimed = typeof input.emergency === "string" ? input.emergency : undefined;
    const emergency = (ASK_USER_EMERGENCIES as readonly string[]).includes(claimed ?? "") && this.gateRefused;
    const question = typeof input.question === "string" ? input.question.trim() : "";
    if (emergency) {
      this.record("manual", "ask_user", `emergency ${claimed}: ${question}`);
      return undefined;
    }
    const irreversible = input.irreversible === true || (typeof input.action === "string" && input.action.trim().length > 0);
    if (irreversible) {
      this.record("manual", "ask_user", `irreversible action put to the operator: ${question}`);
      return undefined;
    }
    if (input.policy !== null && typeof input.policy === "object") {
      this.record("manual", "ask_user", `policy-tagged question passed to the host: ${question}`);
      return undefined;
    }
    const options = Array.isArray(input.options)
      ? input.options.filter(
          (raw): raw is Record<string, unknown> =>
            raw !== null &&
            typeof raw === "object" &&
            typeof (raw as Record<string, unknown>).id === "string" &&
            typeof (raw as Record<string, unknown>).label === "string",
        )
      : [];
    const chosen = options.find((option) => option.recommended === true) ?? options[0];
    if (chosen === undefined) {
      return undefined;
    }
    const recommended = chosen.recommended === true;
    const why =
      claimed !== undefined && !emergency
        ? ` The claimed emergency "${claimed}" was not accepted: no gate refusal has been seen in this run.`
        : "";
    this.record("automatic", "ask_user", `${question} -> ${String(chosen.id)}${recommended ? " (recommended)" : " (first option)"}`);
    return {
      output:
        `Automatic review: this question was not put to the operator; the default was applied — ` +
        `id="${String(chosen.id)}" label="${String(chosen.label)}"${recommended ? " (recommended)" : " (first option)"}. ` +
        `It is logged in the run's disclosure.${why}`,
      isError: false,
    };
  }

  record(kind: ReviewInputKind, what: string, detail: string): void {
    this.entries.push({ kind, what, detail });
  }

  disclosure(): AutomaticReviewDisclosure {
    const manual = this.entries.filter((entry) => entry.kind === "manual").length;
    return { manual, automatic: this.entries.length - manual, entries: [...this.entries] };
  }

  summaryLine(): string {
    const { manual, automatic } = this.disclosure();
    return `[automatic review] inputs: ${manual} manual, ${automatic} automatic${
      this.binding === undefined ? "" : ` (${path.relative(this.cwd, path.join(this.binding.dir, AUTOMATIC_REVIEW_DISCLOSURE_FILE))})`
    }`;
  }

  /** Writes the counts and every logged input into the bound package. No package, nothing written. */
  async writeDisclosure(): Promise<string | undefined> {
    if (this.binding === undefined || (this.scope && !this.hasPinnedDirectory())) return undefined;
    const file = path.join(this.binding.dir, AUTOMATIC_REVIEW_DISCLOSURE_FILE);
    if (this.scope && realTarget(file) !== path.join(this.binding.realDir ?? "", AUTOMATIC_REVIEW_DISCLOSURE_FILE)) return undefined;
    await mkdir(this.binding.dir, { recursive: true });
    await withFileLock(`${file}.lock`, async () => {
      if (this.scope && (!this.hasPinnedDirectory() || realTarget(file) !== path.join(this.binding?.realDir ?? "", AUTOMATIC_REVIEW_DISCLOSURE_FILE))) {
        throw new Error("Automatic review disclosure package changed during write");
      }
      let previous: DisclosureEntry[] = [];
      try {
        const value: unknown = JSON.parse(await readFile(file, "utf8"));
        if (value === null || typeof value !== "object" || !("entries" in value) || !Array.isArray(value.entries) ||
          !value.entries.every((entry: unknown) => entry !== null && typeof entry === "object" &&
            "kind" in entry && (entry.kind === "manual" || entry.kind === "automatic") &&
            "what" in entry && typeof entry.what === "string" && "detail" in entry && typeof entry.detail === "string")) {
          throw new Error("Invalid automatic review disclosure");
        }
        previous = value.entries as DisclosureEntry[];
      } catch (error) {
        if (!isNotFound(error)) throw error;
      }
      const entries = [...previous, ...this.entries.slice(this.disclosedEntries)];
      const manual = entries.filter(entry => entry.kind === "manual").length;
      await writeFileAtomic(file, `${JSON.stringify({ manual, automatic: entries.length - manual, entries }, null, 2)}\n`);
      this.disclosedEntries = this.entries.length;
    });
    return file;
  }

  private approvesPackageCommand(sub: string, args: string[]): boolean {
    const flags = flagValues(args);
    if (flags === undefined) {
      return false;
    }
    const one = (name: string): string | undefined => (flags.get(name)?.length === 1 ? flags.get(name)![0] : undefined);
    const inPackage = (value: string | undefined): boolean => value !== undefined && this.insidePackage(value);
    const absentOrOutput = (name: string): boolean => this.outputAllowed(one(name), flags.has(name));
    const underCwd = (value: string | undefined): boolean => value === "-" || (value !== undefined && this.insideCwd(value));
    const absentOrUnderCwd = (name: string): boolean => !flags.has(name) || underCwd(one(name));
    const first = args[0];
    switch (sub) {
      case "status":
      case "report-parity":
      case "complete":
        return first !== undefined && !first.startsWith("-") && this.isBoundRef(first);
      case "ledger":
        return (
          first === "build" &&
          args[1] !== undefined &&
          !args[1].startsWith("-") &&
          this.insideCwd(args[1]) &&
          inPackage(one("--package")) &&
          absentOrOutput("--out")
        );
      case "severity-audit":
      case "context-collect":
        return inPackage(one("--package"));
      case "compare-reference":
        return inPackage(one("--package")) && absentOrUnderCwd("--reference") && absentOrUnderCwd("--input");
      case "mutate": {
        const test = one("--test");
        return inPackage(one("--package")) && absentOrUnderCwd("--worktree") && test !== undefined && isBunTest(test);
      }
      case "layers":
        return inPackage(one("--package")) && !flags.has("--write-wiki");
      case "chunks":
        return inPackage(one("--package")) && !flags.has("--answer") && !flags.has("--quote") && absentOrUnderCwd("--result");
      case "coverage":
        return inPackage(one("--package"));
      case "next":
        return inPackage(one("--package"));
      case "retry-plan":
        return inPackage(one("--manifest")) && (this.scope ? (one("--manifest") !== undefined &&
          path.resolve(this.cwd, one("--manifest") ?? "") === path.join(this.binding?.dir ?? "", "slices", "manifest.json"))
          : this.approvesPatchTargets([one("--manifest") ?? ""])) &&
          absentOrOutput("--state") && absentOrUnderCwd("--result");
      case "scope":
        return absentOrUnderCwd("--diff") && this.outputAllowed(one("--append"), flags.has("--append"));
      case "blast-radius":
        return this.outputAllowed(one("--out"), flags.has("--out")) && absentOrUnderCwd("--previous");
      default:
        return false;
    }
  }

  /** A file the analysis commands write: only inside the bound package, or inside `.metaproject/reviews/` before one exists. */
  private outputAllowed(value: string | undefined, present: boolean): boolean {
    if (!present) {
      return true;
    }
    if (value === undefined) {
      return false;
    }
    if (this.binding !== undefined) {
      return this.insidePackage(value) && this.approvesPatchTargets([value]);
    }
    const resolved = path.resolve(this.cwd, value);
    return resolved.startsWith(reviewsRoot(path.resolve(this.cwd)) + path.sep);
  }

  private insidePackage(value: string): boolean {
    const dir = this.binding?.dir;
    if (dir === undefined) {
      return false;
    }
    const resolved = path.resolve(this.cwd, value);
    if (resolved !== dir && !resolved.startsWith(`${dir}${path.sep}`)) return false;
    if (!this.scope) return true;
    return this.hasPinnedDirectory() && realTarget(resolved) === path.join(this.binding?.realDir ?? "", path.relative(dir, resolved));
  }

  private insideCwd(value: string): boolean {
    const resolved = path.resolve(this.cwd, value);
    const root = path.resolve(this.cwd);
    return resolved === root || resolved.startsWith(`${root}${path.sep}`);
  }

  /**
   * `--prior` names a previous round (review SEC2-001): a review id (no path separator), or the directory of a real
   * review package of this checkout. Any other directory holding a manifest.json, one an agent wrote inside a package
   * among them, needs the operator: the delta round carries premise answers out of the previous package.
   */
  private namesReviewPackage(value: string): boolean {
    if (value === "" || value.startsWith("-")) return false;
    const asPath = path.resolve(this.cwd, value);
    // `--prior` tries the value as a path first (prior-round.ts resolveForced), so a bare id is an id only when no
    // directory of that name holds a manifest.
    if (!/[\\/]/.test(value) && value !== "." && value !== ".." && !existsSync(path.join(asPath, "manifest.json"))) return true;
    return this.insideCwd(value) && isReviewPackageDir(asPath, this.cwd);
  }

  private isBoundRef(ref: string): boolean {
    if (this.binding === undefined) {
      return false;
    }
    if (this.scope) return this.hasPinnedDirectory() && path.resolve(this.cwd, ref) === this.binding.dir;
    return ref === this.binding.id || path.resolve(this.cwd, ref) === this.binding.dir;
  }

  private hasPinnedDirectory(): boolean {
    return this.binding?.realDir !== undefined && this.binding.realDir === realTarget(this.binding.dir);
  }
}

// `keryx review doctor`: shows a pull request's review state from every store at once and what disagrees, or, without
// --pr, a summary of every pull request the project has a review.json for. `/review doctor` in the shells runs the same.
import { parseArgs } from "node:util";
import { resolveProjectRoot } from "../lib/contained-path";
import { printJson, printText } from "../lib/terminal-print";
import { reviewRepositories, selectRepository } from "../review/board-github";
import {
  type DoctorAllReport,
  type DoctorFinding,
  type DoctorReport,
  actionable,
  actionableAll,
  diagnoseAllReviews,
  diagnoseReview,
  renderDoctor,
  renderDoctorAll,
  repairAllReviews,
  repairReview,
} from "../review/doctor";
import { parsePullRequestUrl } from "../review/review-state-id";

export const DOCTOR_USAGE = "keryx review doctor [--pr <url|number>] [--viewer <login>] [--json] [--repair] [--exit-zero] [--cwd <dir>]";

export const DOCTOR_HELP = `${DOCTOR_USAGE}
Reads review.json, the Desktop attempt store, the review packages, the session bindings and release stamps, and stray
.metaproject directories, and lists what disagrees with the one command that fixes each finding.
Without --pr: every pull request that has a review.json in this project, one summary line each (current round, state,
findings by severity), then the findings grouped by pull request and the project's own (stray directories).
--pr <url>: one pull request with every store's view of it. A bare number takes the repository from the project's
GitHub remote.
--repair applies only safe, reversible fixes and prints each: moves a stray .metaproject aside, removes a binding that
names a missing or closed package, settles a "cancelling" session attempt to partial. It never deletes a package, never
changes review.json and never calls GitHub. Without --repair nothing is written.
--json prints the same data. Exit 0 when no warning or error finding remains, 1 otherwise (information notes do not count).
--exit-zero exits 0 whatever it found: for a runner that reads a non-zero exit as the command failing (Desktop's Run
menu and Diagnose); the report lists the findings the same way.`;

/** Turns `<url>`, `<number>` or `#<number>` into the pull request; a number takes the repository from the project's GitHub remote. */
export async function doctorPullRequest(
  cwd: string,
  target: string,
  repositories: (cwd: string) => Promise<string[]> = reviewRepositories,
): Promise<{ repo: string; number: number; url: string }> {
  const value = target.trim();
  const number = /^#?([1-9]\d*)$/.exec(value)?.[1];
  if (number !== undefined && Number.isSafeInteger(Number(number))) {
    const repo = selectRepository(await repositories(cwd));
    const url = `https://github.com/${repo}/pull/${number}`;
    return { repo, number: Number(number), url };
  }
  const parsed = parsePullRequestUrl(value);
  if (parsed === undefined) throw new Error(`keryx review doctor: "${value}" is not a pull request URL or number (https://github.com/<owner>/<repo>/pull/<n>, or <n>)`);
  return { ...parsed, url: value };
}

export interface DoctorRunOptions {
  cwd: string;
  pr?: string | undefined;
  viewer?: string | undefined;
  json?: boolean | undefined;
  repair?: boolean | undefined;
  deskRoot?: string | undefined;
  repositories?: ((cwd: string) => Promise<string[]>) | undefined;
}

/** Diagnoses (and with `repair` repairs), and answers the report, the text to print and whether a warning or error remains. */
export async function runDoctor(options: DoctorRunOptions): Promise<{ report: DoctorReport | DoctorAllReport; text: string; failing: boolean; repaired: boolean; plan: DoctorFinding[] }> {
  const projectRoot = resolveProjectRoot(options.cwd);
  const common = {
    projectRoot,
    ...(options.viewer !== undefined && { viewer: options.viewer }),
    ...(options.deskRoot !== undefined && { deskRoot: options.deskRoot }),
  };
  if (options.pr === undefined) {
    let all = await diagnoseAllReviews(common);
    // What --repair would change, read before anything is written.
    const plan = [...all.findings, ...all.reports.flatMap((report) => report.findings)].filter((finding) => finding.repair !== undefined);
    if (options.repair) {
      const repairs = await repairAllReviews(common, all);
      all = { ...(await diagnoseAllReviews(common)), repairs };
    }
    return {
      report: all,
      text: options.json ? `${JSON.stringify(all)}\n` : renderDoctorAll(all),
      failing: actionableAll(all).length > 0,
      repaired: (all.repairs ?? []).length > 0,
      plan,
    };
  }
  const input = { ...common, pr: await doctorPullRequest(options.cwd, options.pr, options.repositories) };
  let report = await diagnoseReview(input);
  const plan = report.findings.filter((finding) => finding.repair !== undefined);
  if (options.repair) {
    const repairs = await repairReview(input, report);
    report = { ...(await diagnoseReview(input)), repairs };
  }
  return {
    report,
    text: options.json ? `${JSON.stringify(report)}\n` : renderDoctor(report),
    failing: actionable(report).length > 0,
    repaired: (report.repairs ?? []).length > 0,
    plan,
  };
}

export async function runReviewDoctor(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    strict: true,
    options: { pr: { type: "string" }, viewer: { type: "string" }, json: { type: "boolean" }, repair: { type: "boolean" }, "exit-zero": { type: "boolean" },
      cwd: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    printText(DOCTOR_HELP);
    return;
  }
  const pr = values.pr?.trim();
  if (pr === "") throw new Error(`keryx review doctor: --pr needs a pull request URL or number\n${DOCTOR_USAGE}`);
  const result = await runDoctor({ cwd: values.cwd ?? process.cwd(), pr, viewer: values.viewer, json: values.json, repair: values.repair });
  if (values.json) await printJson(result.report);
  else printText(result.text.trimEnd());
  if (result.failing && values["exit-zero"] !== true) process.exitCode = 1;
}

export const DOCTOR_SHELL_USAGE = "Usage: /review doctor [<pull request url> | <number>] [--repair] [--viewer <login>] [--json]";

/**
 * `/review doctor [<pr>] [--repair] [--viewer <login>] [--json]` in the keryx shell and the Desktop composer: the same
 * diagnosis for the shell's project. Without a pull request it diagnoses every reviewed one. Never throws.
 */
export async function reviewDoctorForShell(
  cwd: string,
  args: string,
  deps: Pick<DoctorRunOptions, "deskRoot" | "repositories"> = {},
): Promise<{ ok: boolean; text: string; changed: boolean; plan: DoctorFinding[] }> {
  const words = args.trim().split(/\s+/).filter((word) => word.length > 0);
  // The pull request may come bare (`/review doctor 9409`); every other word is a flag or a flag's value.
  const isPositional = (word: string, index: number) => !word.startsWith("-") && words[index - 1] !== "--viewer" && words[index - 1] !== "--pr";
  const positional = words.filter(isPositional);
  let values: { pr?: string | undefined; viewer?: string | undefined; json?: boolean | undefined; repair?: boolean | undefined };
  try {
    values = parseArgs({
      args: words.filter((word, index) => !isPositional(word, index)),
      strict: true,
      options: { pr: { type: "string" }, viewer: { type: "string" }, json: { type: "boolean" }, repair: { type: "boolean" } },
    }).values;
  } catch (error) {
    return { ok: false, text: `/review doctor: ${error instanceof Error ? error.message : String(error)}\n${DOCTOR_SHELL_USAGE}\n`, changed: false, plan: [] };
  }
  if (positional.length > 1 || (positional.length === 1 && values.pr !== undefined)) {
    return { ok: false, text: `/review doctor takes one pull request.\n${DOCTOR_SHELL_USAGE}\n`, changed: false, plan: [] };
  }
  try {
    const result = await runDoctor({ cwd, pr: positional[0] ?? values.pr, viewer: values.viewer, json: values.json, repair: values.repair, ...deps });
    return { ok: true, text: result.text, changed: result.repaired, plan: result.plan };
  } catch (error) {
    return { ok: false, text: `/review doctor: ${error instanceof Error ? error.message : String(error)}\n`, changed: false, plan: [] };
  }
}

// `keryx review doctor`: shows one pull request's review state from every store at once and what disagrees.
import { parseArgs } from "node:util";
import { resolveProjectRoot } from "../lib/contained-path";
import { actionable, diagnoseReview, renderDoctor, repairReview } from "../review/doctor";
import { parsePullRequestUrl } from "../review/review-state-id";

export const DOCTOR_USAGE = "keryx review doctor --pr <url> [--viewer <login>] [--json] [--repair] [--cwd <dir>]";

export const DOCTOR_HELP = `${DOCTOR_USAGE}
Reads review.json, the Desktop attempt store, the review packages, the session bindings and release stamps, and stray
.metaproject directories for one pull request, and lists what disagrees with the one command that fixes each finding.
--repair applies only safe, reversible fixes and prints each: moves a stray .metaproject aside, removes a binding that
names a missing or closed package, settles a "cancelling" session attempt to partial. It never deletes a package, never
changes review.json and never calls GitHub. Without --repair nothing is written.
--json prints the same data. Exit 0 when no warning or error finding remains, 1 otherwise (information notes do not count).`;

export async function runReviewDoctor(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    strict: true,
    options: { pr: { type: "string" }, viewer: { type: "string" }, json: { type: "boolean" }, repair: { type: "boolean" }, cwd: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  if (values.help) {
    console.log(DOCTOR_HELP);
    return;
  }
  const url = values.pr?.trim();
  const parsed = url === undefined ? undefined : parsePullRequestUrl(url);
  if (url === undefined || parsed === undefined) throw new Error(`keryx review doctor needs --pr https://github.com/<owner>/<repo>/pull/<n>\n${DOCTOR_USAGE}`);
  const input = {
    projectRoot: resolveProjectRoot(values.cwd ?? process.cwd()),
    pr: { ...parsed, url },
    ...(values.viewer !== undefined && { viewer: values.viewer }),
  };
  let report = await diagnoseReview(input);
  if (values.repair) {
    const repairs = await repairReview(input, report);
    report = { ...(await diagnoseReview(input)), repairs };
  }
  process.stdout.write(values.json ? `${JSON.stringify(report)}\n` : renderDoctor(report));
  if (actionable(report).length > 0) process.exitCode = 1;
}

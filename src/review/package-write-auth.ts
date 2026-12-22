// PAI-FKQQ3KWL96: whether this process may mutate a managed review package.
//
// Notification delivery, checkout path, PR number, or knowing the package directory alone must not authorize a
// write. A session (or CLI) that carries the package's caller token, or whose session-scoped active-review
// binding points at this package, may continue. Hosts with no session id keep the legacy path-based CLI rule.

import path from "node:path";
import { resolveProjectRoot } from "../lib/contained-path";
import { resolveActiveReview } from "./active-review";
import { projectRootOfPackage } from "./coverage";
import { ENV_REVIEW_CALLER_TOKEN, ENV_REVIEW_SESSION_ID } from "./orchestrator-log";
import { readManifestHead } from "./package-location";
import { listReviewStates } from "./review-state";
import { readRunProfile } from "./run-profile";

export type PackageWriteDecision = { allowed: true } | { allowed: false; reason: string };

function sessionIdFrom(env: NodeJS.ProcessEnv): string | undefined {
  const value = env[ENV_REVIEW_SESSION_ID]?.trim();
  return value !== undefined && value !== "" ? value : undefined;
}

function callerTokenFrom(env: NodeJS.ProcessEnv): string | undefined {
  const value = env[ENV_REVIEW_CALLER_TOKEN]?.trim();
  return value !== undefined && value !== "" ? value : undefined;
}

/**
 * The checkouts whose session bindings may name `packageDir`, most specific first: the one the package's own path
 * names (the directory above its `.metaproject`), the caller's, and the nearest ancestor holding `.metaproject` or
 * `.git`. A binding is written under the checkout `review start|plan` ran in, and the package under that same
 * checkout's reviews root, so the first one answers for every package keryx made. The walk-up alone answered wrong
 * once a stray `.metaproject` directory sat inside the reviews root, and refused the session that opened the review.
 */
export function bindingRoots(packageDir: string, cwd?: string): string[] {
  const abs = path.resolve(packageDir);
  return [...new Set([projectRootOfPackage(abs), ...(cwd === undefined ? [] : [resolveProjectRoot(cwd)]), resolveProjectRoot(abs)])];
}

/**
 * The package the CURRENT round of an open (not closed) review in `root` names, for the first such review whose round
 * lists `sessionId`; `abs` itself when one of them names `abs`. Undefined when none lists the session. A review.json
 * that cannot be read grants nothing: this never throws.
 */
async function sessionRoundPackage(root: string, sessionId: string, abs: string): Promise<string | undefined> {
  let named: string | undefined;
  try {
    for (const review of (await listReviewStates(root)).reviews) {
      if (review.state === "closed") continue;
      const round = review.rounds.at(-1);
      if (round === undefined || typeof round.package !== "string" || round.package === "") continue;
      if (round.sessionId !== sessionId && !round.sessions?.some((entry) => entry.id === sessionId)) continue;
      const resolved = path.resolve(root, round.package);
      if (resolved === abs) return abs;
      named ??= resolved;
    }
  } catch {
    return undefined;
  }
  return named;
}

/**
 * Whether `env` may mutate `packageDir`.
 *
 * - No session id → allowed (single-operator CLI / tests; path remains the operand).
 * - Matching `KERYX_REVIEW_CALLER_TOKEN` → allowed (authorized continue / attach).
 * - This session's active-review binding names this package → allowed.
 * - A review of the project that is not closed names this package in its current round and lists this session →
 *   allowed. review.json outlives the binding, which a release or a crash drops.
 * - Otherwise refused before any write.
 */
export async function authorizePackageWrite(
  packageDir: string,
  env: NodeJS.ProcessEnv = process.env,
  options: { cwd?: string | undefined } = {},
): Promise<PackageWriteDecision> {
  const sessionId = sessionIdFrom(env);
  if (sessionId === undefined) return { allowed: true };

  const abs = path.resolve(packageDir);
  const token = callerTokenFrom(env);
  const profile = readRunProfile(abs);
  if (token !== undefined && profile?.callerToken !== undefined && profile.callerToken !== "" && token === profile.callerToken) {
    return { allowed: true };
  }

  let boundElsewhere: string | undefined;
  for (const root of bindingRoots(abs, options.cwd)) {
    const active = await resolveActiveReview(root, sessionId);
    if (active === undefined) continue;
    if (path.resolve(active.dir) === abs) return { allowed: true };
    boundElsewhere ??= active.dir;
  }

  let namedElsewhere: string | undefined;
  let closed = false;
  for (const root of bindingRoots(abs, options.cwd)) {
    const found = await sessionRoundPackage(root, sessionId, abs);
    if (found === abs) {
      // A closed package is finished: the pointer path never grants one (resolveActiveReview), and neither does this.
      if ((await readManifestHead(abs))?.status !== "closed") return { allowed: true };
      closed = true;
      break;
    }
    if (found !== undefined) namedElsewhere ??= found;
  }

  const binding = closed
    ? "This session's review round names this package, but the package is closed."
    : namedElsewhere !== undefined
    ? `This session's current review round names another package: ${namedElsewhere}.`
    : boundElsewhere === undefined
    ? "This session holds no open review binding (it was released, its package was closed, or another session opened this review)."
    : `This session is bound to another package: ${boundElsewhere}.`;
  return {
    allowed: false,
    reason:
      `refused: session ${sessionId} is not authorized to mutate ${abs}. ${binding} ` +
      "Only the session that opened this review (or a caller that exports its caller token) may write. " +
      "A notification, checkout path, or PR number alone does not authorize a write. " +
      "Retrying the command does not change this answer.",
  };
}

/** Throws when {@link authorizePackageWrite} refuses. */
export async function assertPackageWriteAuthorized(
  packageDir: string,
  env: NodeJS.ProcessEnv = process.env,
  options: { cwd?: string | undefined } = {},
): Promise<void> {
  const decision = await authorizePackageWrite(packageDir, env, options);
  if (!decision.allowed) throw new Error(decision.reason);
}

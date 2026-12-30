// Tell the operator that a scheduled run failed: once per kind of failure, until the schedule works
// again (`../trigger/schedule-failures.ts` decides, this file sends).
//
// Two ways out, both tried:
//   - a desktop notification on this machine (`osascript` on macOS, `notify-send` on Linux). The
//     timer runs in the operator's own login session, so it needs nothing set up;
//   - Telegram, when the operator has connected it: the message is queued for `keryx serve`, the same
//     queue a run report's notification uses. A run never sends by itself.
//
// The text is keryx's own sentence around the failure's reason. The reason can quote a provider, so
// it is redacted, stripped of control characters and cut, and links are defanged for Telegram.

import { execFile } from "node:child_process";
import { loadActiveRemoteConfig } from "../remote/channel-record";
import { enqueueDelivery } from "../scheduler/digest-delivery";
import { redactSensitiveText } from "../security/service";
import type { TriggerEntry } from "../trigger/config";
import { DIGEST_DEFAULT_TOPIC } from "../trigger/digest-config";
import type { FailureNoticeRecord, TriggerRunOutcomeKind } from "../trigger/record";
import { sanitiseNotifyText } from "../trigger/run-report";
import { decideFailureNotice, readFailureEpisode, withTold, writeFailureEpisode, type ScheduleProblem } from "../trigger/schedule-failures";

const REASON_MAX = 300;
const DESKTOP_TIMEOUT_MS = 10_000;

export interface FailureNoticeDeps {
  /** Show a desktop notification; resolves false when this machine cannot. Test seam. */
  readonly desktop?: (title: string, body: string) => Promise<boolean>;
  /** Is Telegram connected? Test seam. */
  readonly telegramConfigured?: () => boolean;
  readonly enqueue?: typeof enqueueDelivery;
  readonly now?: () => Date;
}

export interface FinishedRun {
  readonly runId: string;
  readonly outcome: TriggerRunOutcomeKind;
  readonly problem: ScheduleProblem | undefined;
}

/** The program and arguments that show one notification. The texts are arguments, never code. */
export function desktopNotificationCommand(platform: NodeJS.Platform, title: string, body: string): readonly [string, readonly string[]] | undefined {
  if (platform === "darwin") {
    const script = ["on run argv", "display notification (item 2 of argv) with title (item 1 of argv)", "end run"];
    return ["/usr/bin/osascript", [...script.flatMap((line) => ["-e", line]), title, body]];
  }
  if (platform === "linux") {
    // The body may be read as markup.
    const plain = body.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return ["notify-send", ["--app-name=keryx", "--", title, plain]];
  }
  return undefined;
}

function showOnDesktop(title: string, body: string): Promise<boolean> {
  // A test never pops a window on the developer's screen.
  if (process.env["NODE_ENV"] === "test") return Promise.resolve(false);
  const command = desktopNotificationCommand(process.platform, title, body);
  if (command === undefined) return Promise.resolve(false);
  return new Promise((resolve) => {
    execFile(command[0], [...command[1]], { timeout: DESKTOP_TIMEOUT_MS }, (error) => resolve(error === null));
  });
}

function telegramIsConfigured(): boolean {
  try {
    return loadActiveRemoteConfig().ok;
  } catch {
    return false;
  }
}

function sentence(run: FinishedRun, once: boolean, reason: string): string {
  if (run.outcome === "ok") return `${reason} You will not be told again until its own model works.`;
  const after = once ? "It was a one-time run, so it will not start again by itself." : "You will not be told again about this until a run succeeds.";
  return `${/[.!?…]$/.test(reason) ? reason : `${reason}.`} ${after}`;
}

/**
 * Settle one finished run: update the schedule's failure episode and tell the operator when it is
 * due. Never throws. Returns what was done, for the run's record, or `undefined` when there was
 * nothing to tell.
 */
export async function settleFailureNotice(projectRoot: string, entry: TriggerEntry, run: FinishedRun, deps: FailureNoticeDeps = {}): Promise<FailureNoticeRecord | undefined> {
  try {
    const at = (deps.now ?? (() => new Date()))();
    const once = entry.fire.kind === "schedule" && entry.fire.once !== undefined;
    const previous = await readFailureEpisode(projectRoot, entry.name);
    const { episode, tell } = decideFailureNotice(previous, { outcome: run.outcome, problem: run.problem, once }, entry.confirmedHash ?? "", at);
    if (!tell || run.problem === undefined || episode === undefined) {
      if (episode !== previous) await writeFailureEpisode(projectRoot, entry.name, episode);
      return run.problem === undefined ? undefined : { status: "already-told", kind: run.problem.kind };
    }
    const title = run.outcome === "ok" ? `Schedule "${entry.name}" used its fallback model` : `Schedule "${entry.name}" failed`;
    const { text } = run.problem;
    const plain = sentence(run, once, sanitiseNotifyText(text, REASON_MAX, redactSensitiveText, (t) => t));
    const forTelegram = sentence(run, once, sanitiseNotifyText(text, REASON_MAX, redactSensitiveText));
    const via: ("desktop" | "telegram")[] = [];
    if (await (deps.desktop ?? showOnDesktop)(title, plain).catch(() => false)) via.push("desktop");
    if ((deps.telegramConfigured ?? telegramIsConfigured)()) {
      // Its own id: the run's report may queue a message under the run's.
      const queued = await (deps.enqueue ?? enqueueDelivery)(projectRoot, entry.name, { runId: `${run.runId}-failure`, text: `${title}: ${forTelegram}`, topic: DIGEST_DEFAULT_TOPIC }, at).catch(() => false);
      if (queued) via.push("telegram");
    }
    await writeFailureEpisode(projectRoot, entry.name, via.length > 0 ? withTold(episode, run.problem.kind) : episode);
    return { status: via.length > 0 ? "told" : "undelivered", kind: run.problem.kind, ...(via.length > 0 ? { via } : {}) };
  } catch {
    // The run's own outcome is recorded either way; a notice must never turn into a second failure.
    return run.problem === undefined ? undefined : { status: "undelivered", kind: run.problem.kind };
  }
}

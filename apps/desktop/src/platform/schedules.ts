// Scheduled tasks of every local project, through `keryx schedule desktop` (the Rust command `schedules_request`).
import type { ScheduleDesktopAction, ScheduleDesktopAnswer, ScheduleDesktopAnswers, ScheduleDesktopRequest } from "../../../../src/commands/schedule-desktop-contract";
import { errMessage } from "../lib/format";
import { invoke } from "./backend";

export type * from "../../../../src/commands/schedule-desktop-contract";

const unsupported = "The selected Keryx CLI does not support the Schedules screen. In Settings → Desktop, choose Bundled keryx or select a newer CLI.";

/** What keryx refused, one reason per entry. */
export class ScheduleRefusal extends Error {
  constructor(readonly problems: readonly string[]) {
    super(problems.join("\n"));
  }
}

type RequestOf<A extends ScheduleDesktopAction> = Extract<ScheduleDesktopRequest, { action: A }> | Extract<ScheduleDesktopRequest, { action: "pause" | "resume" | "remove" | "run" }> & { action: A };

export async function scheduleRequest<A extends ScheduleDesktopAction>(request: RequestOf<A>): Promise<ScheduleDesktopAnswers[A]> {
  let answer: ScheduleDesktopAnswer<A>;
  try {
    answer = await invoke<ScheduleDesktopAnswer<A>>("schedules_request", { request });
  } catch (failure) {
    const message = errMessage(failure);
    throw new Error(message.startsWith("unsupported:") || /unknown (schedule )?command/i.test(message) ? unsupported : message);
  }
  if (answer === null || typeof answer !== "object" || answer.version !== 1) throw new Error(unsupported);
  if (!answer.ok) throw new ScheduleRefusal(answer.problems);
  return answer;
}

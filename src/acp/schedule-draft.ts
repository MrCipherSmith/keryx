// Shared by the ACP host and Desktop: a scheduled task the agent agreed with the user in a chat, for Desktop's task
// editor. It travels as a proposal only: keryx stores a task when the user saves it in the editor and confirms its card.
import type { ScheduleDraftInput } from "../commands/schedule-desktop-contract";

export const PREPARE_SCHEDULE_METHOD = "_keryx/prepare_schedule";

/** The proposal in `params` of a {@link PREPARE_SCHEDULE_METHOD} request, or undefined when it is not one. The editor checks the fields again. */
export function parseScheduleDraft(params: unknown): ScheduleDraftInput | undefined {
  const { project, request, replaces } = (params ?? {}) as Partial<Record<keyof ScheduleDraftInput, unknown>>;
  if (typeof project !== "string" || !project || typeof request !== "object" || request === null) return undefined;
  if (replaces !== undefined && typeof replaces !== "string") return undefined;
  const fields = request as Record<string, unknown>;
  if (["name", "cadence", "prompt", "provider", "model"].some((field) => typeof fields[field] !== "string")) return undefined;
  return { project, request: request as ScheduleDraftInput["request"], ...(replaces !== undefined ? { replaces } : {}) };
}

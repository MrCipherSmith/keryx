/**
 * What Hub still holds of a session, as it answers the session's own machine (GET /hub/v2/machines/:id/sessions/:id/hold): the command its
 * slot waits for, and why Hub would refuse a local release of the session now. Not one of the frozen protocol types, so both sides use this.
 */
const LOCAL_RELEASE = ["accepted", "session-busy", "controller-live", "recovery-required"] as const;
export type SessionHold = { commandId: string | null; localRelease: (typeof LOCAL_RELEASE)[number] };
export function readSessionHold(value: unknown): SessionHold | undefined {
  if (typeof value !== "object" || value === null || !("commandId" in value) || !("localRelease" in value)) return undefined;
  const { commandId } = value, localRelease = LOCAL_RELEASE.find((answer) => answer === value.localRelease);
  return localRelease === undefined || (commandId !== null && typeof commandId !== "string") ? undefined : { commandId, localRelease };
}

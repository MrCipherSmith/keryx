// The wall-clock cap on one Desktop permission request (flow 567, T7). A turn typed in the app used to wait for its
// operator with no bound at all: one `shell_exec` approval sat open for 20.9 hours. Past the cap the request is
// withdrawn (the app's card closes) and the call is denied, exactly as an unanswered unwatched ask already is.

import { permissionWaitText } from "./assistant-leg";

/** Env override for the cap, in milliseconds. Unset, blank, non-numeric or `<= 0` keeps the default. */
export const ENV_ACP_PERMISSION_TIMEOUT_MS = "KERYX_ACP_PERMISSION_TIMEOUT_MS";
/**
 * 30 minutes: long enough for an operator who stepped away for a meeting to come back to the card, short enough that
 * a forgotten card does not park a turn (and the child deadlines paused on it) for hours.
 */
export const DEFAULT_ACP_PERMISSION_TIMEOUT_MS = 30 * 60_000;
/** The bounds the env value is held to: under a second denies before anyone can look; over a day is no bound. */
export const ACP_PERMISSION_TIMEOUT_MIN_MS = 1_000;
export const ACP_PERMISSION_TIMEOUT_MAX_MS = 24 * 60 * 60_000;

/**
 * The cap for this connection: the server option (a test seam, used as given when it is a positive finite number),
 * else the env variable held to [1 s, 24 h], else 30 minutes.
 */
export function resolveAcpPermissionTimeoutMs(
  override?: number,
  env: Record<string, string | undefined> = process.env,
): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) return override;
  const raw = env[ENV_ACP_PERMISSION_TIMEOUT_MS]?.trim();
  const ms = raw === undefined || raw === "" ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(ms) || ms <= 0) return DEFAULT_ACP_PERMISSION_TIMEOUT_MS;
  return Math.min(ACP_PERMISSION_TIMEOUT_MAX_MS, Math.max(ACP_PERMISSION_TIMEOUT_MIN_MS, ms));
}

/** What the operator is told when a Desktop permission request ran out its cap. */
export function permissionTimeoutNote(subject: string, ms: number): string {
  return `Permission for ${subject} was not answered within ${permissionWaitText(ms)}, so the approval timed out and the call was denied. ` +
    `Raise the limit with ${ENV_ACP_PERMISSION_TIMEOUT_MS}.`;
}

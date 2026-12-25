// The wall-clock cap on one Desktop permission request (flow 567, T7). A turn typed in the app used to wait for its
// operator with no bound at all: one `shell_exec` approval sat open for 20.9 hours. Past the cap the request is
// withdrawn (the app's card closes) and the call is denied, exactly as an unanswered unwatched ask already is.

import { envDurationIgnored, parseEnvDurationMs } from "../lib/env-duration";
import { permissionWaitText } from "./assistant-leg";

/**
 * Env override for the cap: milliseconds, or a time with a unit (`90s`, `30m`, `2h`). Unset or blank keeps the default;
 * so does a value that is no time or is under a second, with a warning.
 */
export const ENV_ACP_PERMISSION_TIMEOUT_MS = "KERYX_ACP_PERMISSION_TIMEOUT_MS";
/**
 * 30 minutes: long enough for an operator who stepped away for a meeting to come back to the card, short enough that
 * a forgotten card does not park a turn (and the child deadlines paused on it) for hours.
 */
export const DEFAULT_ACP_PERMISSION_TIMEOUT_MS = 30 * 60_000;
/** The bounds of the env value: under a second would deny before anyone can look, so it is not used; over a day is no bound, so it is held to one. */
export const ACP_PERMISSION_TIMEOUT_MIN_MS = 1_000;
export const ACP_PERMISSION_TIMEOUT_MAX_MS = 24 * 60 * 60_000;

/**
 * The cap for this connection: the server option (a test seam, used as given when it is a positive finite number),
 * else the env variable (at least 1 s, held to 24 h), else 30 minutes. `warn` hears of a value that is not used.
 */
export function resolveAcpPermissionTimeoutMs(
  override?: number,
  env: Record<string, string | undefined> = process.env,
  warn?: (message: string) => void,
): number {
  if (override !== undefined && Number.isFinite(override) && override > 0) return override;
  const raw = env[ENV_ACP_PERMISSION_TIMEOUT_MS] ?? "";
  if (raw.trim() === "") return DEFAULT_ACP_PERMISSION_TIMEOUT_MS;
  const ms = parseEnvDurationMs(raw);
  if (ms === undefined || ms < ACP_PERMISSION_TIMEOUT_MIN_MS) {
    warn?.(envDurationIgnored(ENV_ACP_PERMISSION_TIMEOUT_MS, raw, "at least one second", "30 minutes"));
    return DEFAULT_ACP_PERMISSION_TIMEOUT_MS;
  }
  return Math.min(ACP_PERMISSION_TIMEOUT_MAX_MS, ms);
}

/** What the operator is told when a Desktop permission request ran out its cap. */
export function permissionTimeoutNote(subject: string, ms: number): string {
  return `Permission for ${subject} was not answered within ${permissionWaitText(ms)}, so the approval timed out and the call was denied. ` +
    `Raise the limit with ${ENV_ACP_PERMISSION_TIMEOUT_MS} (for example 2h).`;
}

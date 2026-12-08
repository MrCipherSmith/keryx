/**
 * Which addresses the Hub may call as a push endpoint. The endpoint comes from
 * a browser, so it is an address the Hub is asked to call: only the known push
 * services and what the administrator adds are accepted.
 */

/** A push endpoint is accepted on one of these hosts or on any host under one of them. */
export const BUILT_IN_PUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com", "notify.windows.com", "push.apple.com"] as const;

export const PUSH_ENDPOINT_MAX_LENGTH = 2048;

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST_ENTRY = new RegExp(`^(?:\\*\\.)?${LABEL}(?:\\.${LABEL})*$`);

/** An administrator entry: a host name (that host only) or `*.suffix` (any host under the suffix). */
export function isEndpointHostEntry(value: unknown): boolean {
  return typeof value === "string" && value.length <= 255 && HOST_ENTRY.test(value);
}

/** Parses the comma-separated administrator list; entries are lower-cased and empty ones skipped. */
export function parseEndpointHosts(raw: string): string[] {
  const hosts = raw.split(",").map((entry) => entry.trim().toLowerCase()).filter((entry) => entry !== "");
  const malformed = hosts.find((entry) => !isEndpointHostEntry(entry));
  if (malformed !== undefined) throw new TypeError(`push endpoint hosts must be host names or *.suffix entries; "${malformed.slice(0, 80)}" is neither`);
  return hosts;
}

function hostAllowed(host: string, additions: readonly string[]): boolean {
  if (BUILT_IN_PUSH_HOSTS.some((allowed) => host === allowed || host.endsWith(`.${allowed}`))) return true;
  return additions.some((entry) => (entry.startsWith("*.") ? host.endsWith(entry.slice(1)) : host === entry));
}

/** True only for an `https:` URL on the default port, with no user info, whose host is allowed. */
export function endpointAllowed(endpoint: string, additions: readonly string[]): boolean {
  if (endpoint.length === 0 || endpoint.length > PUSH_ENDPOINT_MAX_LENGTH) return false;
  let url: URL;
  try { url = new URL(endpoint); } catch { return false; } // Not a URL: refused like any other address outside the policy.
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return false;
  return hostAllowed(url.hostname.toLowerCase(), additions);
}

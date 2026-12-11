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

/**
 * The one spelling of an endpoint the policy accepts, or `undefined` for one it
 * refuses. Accepted: an `https:` URL on the default port, with no user info,
 * whose host is allowed. A URL has many spellings (letter case of the host, an
 * explicit `:443`, a fragment, white space around it); the Hub stores, digests
 * and calls this one, so one address is one subscription.
 */
export function canonicalEndpoint(endpoint: string, additions: readonly string[]): string | undefined {
  if (endpoint.length === 0 || endpoint.length > PUSH_ENDPOINT_MAX_LENGTH) return undefined;
  let url: URL;
  try { url = new URL(endpoint); } catch { return undefined; } // Not a URL: refused like any other address outside the policy.
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return undefined;
  if (!hostAllowed(url.hostname.toLowerCase(), additions)) return undefined;
  // A fragment is never sent to the push service: with or without it the address is the same.
  url.hash = "";
  return url.href;
}

/** True only for an endpoint the policy accepts, in any spelling. */
export function endpointAllowed(endpoint: string, additions: readonly string[]): boolean {
  return canonicalEndpoint(endpoint, additions) !== undefined;
}

// The address of a session's stored copy in the Hub web application: the library view of that
// session. Built for surfaces that point a reader from somewhere else (a Telegram topic) to the
// Hub. The address holds no token or secret: reading the session still needs sign-in on the Hub.
// No network code.

import { type StoredCopy, storedCopyOf } from "./stored-copy";

/**
 * `<hub base>/?project=<hubProjectId>&view=library&synced=<hubSessionId>`, or `undefined` when
 * there is no stored copy or its Hub address cannot be linked safely: not http(s), with user
 * info, or already carrying a query or a fragment. A Hub served under a path prefix keeps its
 * path. The result holds the Hub address and those three keys, nothing else.
 */
export function hubSessionLink(copy: StoredCopy | undefined): string | undefined {
  if (copy === undefined || copy.hubProjectId.length === 0 || copy.hubSessionId.length === 0) return undefined;
  // `URL` reads a bare `?` or `#` as an empty query or fragment, so the text is checked as well.
  if (copy.hubUrl.includes("?") || copy.hubUrl.includes("#")) return undefined;
  let url: URL;
  try {
    url = new URL(copy.hubUrl);
  } catch {
    // Not an address: nothing to link to.
    return undefined;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (url.username !== "" || url.password !== "") return undefined;
  if (!url.pathname.endsWith("/")) url.pathname = `${url.pathname}/`;
  url.search = new URLSearchParams([
    ["project", copy.hubProjectId],
    ["view", "library"],
    ["synced", copy.hubSessionId],
  ]).toString();
  return url.href;
}

/** The link for the session in `sessionDir`; `undefined` when it has no stored copy. Never throws. */
export function hubSessionLinkOf(sessionDir: string): string | undefined {
  return hubSessionLink(storedCopyOf(sessionDir));
}

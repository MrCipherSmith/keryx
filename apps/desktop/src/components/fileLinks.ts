// Links in a session's messages to files of its project: which hrefs name one, and how such a link is kept in the
// sanitized HTML. Lexical only: the host confines the read itself (`project_file_read` resolves symlinks).

import { isFolioPath } from "../panels/folioBus";

/** A file of the project: its path relative to the project folder, and the line the link points at. */
export interface ProjectFileLink {
  path: string;
  line?: number;
}

export const FILE_LINK_CLASS = "file-link";

/** `file.ts:42`, `file.ts:42:7` and `file.ts:42-50`. */
const LINE_SUFFIX = /:(\d{1,7})(?:[:-]\d{1,7})?$/;
/** `file.ts#L42`, `#L42C7` and `#L42-L50`; any other fragment is ignored. */
const LINE_FRAGMENT = /^L(\d{1,7})(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i;
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;
/** Control and invisible formatting characters: a path that would not read as what it is. */
const HIDDEN = /[\p{Cc}\p{Cf}]/u;

/** `path` with `.` and `..` resolved, without a leading slash; null when it climbs above its start. */
function normalize(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") out.push(part);
    else if (out.pop() === undefined) return null;
  }
  return out.join("/");
}

/**
 * The project file `href` names, or null. Accepted: a path relative to the project folder `root`, an absolute path
 * inside it, and `file:///` with such a path. Refused: any other scheme, a host, a query, a folder (trailing slash)
 * and every path that leaves the project.
 */
export function projectFileLink(href: string, root: string): ProjectFileLink | null {
  let rest = href.trim();
  if (/^file:\/\/\//i.test(rest)) rest = rest.slice("file://".length);
  const hash = rest.indexOf("#");
  const fragment = hash < 0 ? "" : rest.slice(hash + 1);
  if (hash >= 0) rest = rest.slice(0, hash);
  if (rest.includes("?")) return null;

  const suffix = LINE_SUFFIX.exec(rest);
  if (suffix) rest = rest.slice(0, suffix.index);
  // `file.ts:42` reads as a scheme until its line is taken off; `tel:42` and `localhost:3000` name no file.
  if (SCHEME.test(rest) || (suffix && !/[./]/.test(rest))) return null;

  let path: string;
  try {
    path = decodeURIComponent(rest);
  } catch {
    return null;
  }
  if (path === "" || path.startsWith("//") || path.startsWith("~") || path.endsWith("/") || path.includes("\\") || HIDDEN.test(path)) return null;

  let relative = normalize(path);
  if (relative !== null && path.startsWith("/")) {
    const base = normalize(root);
    relative = base && relative.startsWith(`${base}/`) ? relative.slice(base.length + 1) : null;
  }
  if (!relative) return null;
  const line = Number(suffix?.[1] ?? LINE_FRAGMENT.exec(fragment)?.[1] ?? 0);
  return line > 0 ? { path: relative, line } : { path: relative };
}

/** The one form a project file link has in the DOM: always relative, never readable as a scheme, a host or a query. */
export function fileLinkHref({ path, line }: ProjectFileLink): string {
  return `./${path.split("/").map(encodeURIComponent).join("/")}${line ? `#L${line}` : ""}`;
}

export function fileLinkTitle({ path, line }: ProjectFileLink): string {
  if (line === undefined && isFolioPath(path)) return `Open ${path} in Folios`;
  return `Open ${path}${line ? `, line ${line}` : ""} in Files`;
}

/**
 * Narrows sanitized HTML whose hrefs were let through loosely: a link `allowed` accepts is left as it is, a link to a
 * project file gets its one form and class, and any other loses its href.
 */
export function keepFileLinks(html: string, root: string, allowed: RegExp): string {
  if (!/\s(?:href|class)=/i.test(html)) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  // Only this function gives the class out: markup that brings its own never passes for a checked link.
  for (const el of Array.from(template.content.querySelectorAll(`.${FILE_LINK_CLASS}`))) el.classList.remove(FILE_LINK_CLASS);
  for (const el of Array.from(template.content.querySelectorAll("[href]"))) {
    const href = el.getAttribute("href") ?? "";
    if (allowed.test(href)) continue;
    const link = projectFileLink(href, root);
    if (!link) {
      el.removeAttribute("href");
      continue;
    }
    el.setAttribute("href", fileLinkHref(link));
    el.classList.add(FILE_LINK_CLASS);
    el.setAttribute("title", fileLinkTitle(link));
  }
  return template.innerHTML;
}

/** The project file a click on `target` asks for: only a link `keepFileLinks` marked, read again against `root`. */
export function clickedFileLink(target: EventTarget | null, root: string): ProjectFileLink | null {
  const link = target instanceof Element ? target.closest(`a.${FILE_LINK_CLASS}`) : null;
  return link ? projectFileLink(link.getAttribute("href") ?? "", root) : null;
}

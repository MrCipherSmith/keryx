// How a request is named for the operator (flow 540 follow-up): the project by its folder name, and the
// request's arguments as an operator reads them. Pure; shared by the Telegram message and the history view.

const WORKTREE = /^(.*?)[/\\]\.(?:claude|keryx)[/\\]worktrees[/\\]([^/\\]+)/;

function lastSegment(value: string): string {
  return value.split(/[/\\]+/).filter((part) => part.length > 0).at(-1) ?? "";
}

/** The folder name of a project path; an agent worktree reads `repo (worktree)`. */
export function projectName(project: string): string {
  const worktree = WORKTREE.exec(project);
  if (worktree !== null) return `${lastSegment(worktree[1] ?? "")} (${worktree[2]})`;
  return lastSegment(project) || "no project";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The arguments as an object when they are one. A permission row carries the tool call's arguments as
 * JSON text; anything that is not a JSON object stays the string it is.
 */
function argsRecord(args: unknown): Record<string, unknown> | undefined {
  if (isRecord(args)) return args;
  if (typeof args !== "string" || !args.trimStart().startsWith("{")) return undefined;
  try {
    const parsed: unknown = JSON.parse(args);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

const PRIMARY_KEYS = ["command", "question", "path", "file_path", "url", "text"] as const;

export interface ReadableArgs {
  /** The command, path, question or text itself, unquoted. */
  main: string;
  /** Every other argument, one `key: value` line each, or "" when there are none. */
  rest: string;
}

/** Every argument of a request, the one the operator reads first apart from the others. */
export function readableArgs(args: unknown): ReadableArgs {
  const record = argsRecord(args);
  if (record === undefined) {
    return { main: args === undefined || args === null ? "" : String(args), rest: "" };
  }
  const primary = PRIMARY_KEYS.find((key) => typeof record[key] === "string" && (record[key] as string).length > 0);
  const rest = Object.entries(record)
    .filter(([key]) => key !== primary)
    // Only real line breaks are folded, so U+2028 and the like stay for the hidden-character check.
    .map(([key, value]) => `${key}: ${(typeof value === "string" ? value : (JSON.stringify(value) ?? "")).replace(/\r\n|\r|\n/g, " ⏎ ")}`)
    .join("\n");
  return { main: primary === undefined ? "" : (record[primary] as string), rest };
}

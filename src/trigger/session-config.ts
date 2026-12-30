// The configuration block of a schedule that runs in the project's own session: `action.session` on an
// `agent-task` entry (owner decision 2026-12-30).
//
// Such a run is an ordinary keryx session of the project in auto mode: the project's rules, skills, hooks, MCP
// servers and selected GitHub account, its files and folios, subagents, and the network. It is NOT the sandbox a
// schedule without this block runs in. The block is covered by `confirmedHash`, so an entry confirmed as a
// read-only sandboxed task never becomes one of these without a new confirmation.
//
// `allow` names what THIS schedule may send to GitHub without asking (owner decision 2026-12-30: allowed
// separately for each task). The default is nothing. There is no permission for merging, releasing, publishing
// a package, or pushing to the default branch.
//
// Pure: no I/O.

export const SESSION_PERMISSIONS = ["push-branches", "post-comments"] as const;
export type SessionPermission = (typeof SESSION_PERMISSIONS)[number];

/** A session works with tools and subagents, so it gets longer than a sandboxed report. */
export const SESSION_DEFAULT_MAX_SECONDS = 1800;

export interface SessionConfig {
  /** Empty: nothing is sent to GitHub. */
  readonly allow: readonly SessionPermission[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every problem with a raw `action.session` block; empty means valid. `undefined` (no block) is valid. */
export function sessionConfigProblems(raw: unknown, action: Readonly<Record<string, unknown>>): string[] {
  if (raw === undefined) return [];
  if (!isRecord(raw)) return ["action.session: must be an object { allow? }"];
  const problems: string[] = [];
  for (const key of Object.keys(raw)) if (key !== "allow") problems.push(`action.session.${key}: unknown field (known: allow)`);
  const allow = raw["allow"];
  if (allow !== undefined && (!Array.isArray(allow) || new Set(allow).size !== allow.length || allow.some((entry) => !(SESSION_PERMISSIONS as readonly unknown[]).includes(entry)))) {
    problems.push(`action.session.allow: may list ${SESSION_PERMISSIONS.join(" and ")}, each once; nothing else can be allowed`);
  }
  for (const other of ["digest", "review", "work"]) {
    if (action[other] !== undefined) problems.push(`action.session: cannot be combined with action.${other}`);
  }
  const dispatch = action["dispatch"];
  if (isRecord(dispatch) && dispatch["permissionMode"] !== "auto") problems.push('action.session: a project session runs in permission mode "auto"');
  const grants = action["grants"];
  if (isRecord(grants)) {
    if (grants["network"] !== "full") problems.push('action.session: a project session has the network of this computer, so action.grants.network must be "full"');
    for (const list of ["tools", "repos", "domains"]) {
      if (Array.isArray(grants[list]) && grants[list].length > 0) problems.push(`action.grants.${list}: belongs to a sandboxed task; a project session uses the project's own tools and GitHub account`);
    }
  }
  return problems;
}

/** Fill the defaults of a (validated) block. */
export function normalizeSessionConfig(raw: Partial<SessionConfig>): SessionConfig {
  return { allow: [...(raw.allow ?? [])] };
}

/** The card's lines for what kind of run this is. */
export function sessionCardLines(): string[] {
  return [
    "runs in: a new session of this project, in auto mode — like your own session with nobody at the keyboard",
    "  it has the project's settings, rules, skills, hooks, MCP servers and folios; it can change the project's files, run any command as you, use the network and start subagents",
    "  no sandbox: what a question would hold back in your own session (credentials, confirmations, destructive MCP tools, commands after text from the web) is denied, because nobody answers",
  ];
}

/** The card's lines for what this schedule may send by itself. Always shown, also when it is nothing. */
export function sessionPermissionLines(allow: readonly SessionPermission[]): string[] {
  const meaning: Record<SessionPermission, string> = {
    "push-branches": "PUSH to branches other than the default one, and open and edit pull requests",
    "post-comments": "POST comments, and reviews as comments, on pull requests and issues",
  };
  return [
    allow.length === 0
      ? "sends to GitHub without asking you: nothing"
      : `sends to GitHub WITHOUT asking you, in your name: ${allow.map((entry) => meaning[entry]).join("; ")}`,
    "  never, whatever is allowed: merge, push to the default branch, approve a pull request, release, deploy, publish a package or share a folio",
    "  keryx checks this by reading the commands; a script or a connected MCP server that sends by itself is not seen",
  ];
}

// Repository state recorded with a synced session: which repository, which
// branch and commit, and whether the working copy had uncommitted changes.
//
// The remote is uploaded as host and path only. A remote URL can carry a user
// name, a password or a token, and the scheme says how this machine reaches
// the repository rather than which repository it is.

import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

/** Longest a single git query may take; the collector gives up rather than hold a caller. */
const GIT_QUERY_TIMEOUT_MS = 5_000;
/** Largest output read from one git query (`status` of a very dirty tree stays below it or fails). */
const GIT_QUERY_MAX_BYTES = 8 * 1024 * 1024;

/** Port a scheme uses when the URL names none; such a port is dropped as noise. */
const DEFAULT_PORTS: Readonly<Record<string, string>> = {
  http: "80",
  https: "443",
  ssh: "22",
  "git+ssh": "22",
  "ssh+git": "22",
  git: "9418",
};

const URL_REMOTE = /^([a-z][a-z0-9+.-]*):\/\/(?:[^/]*@)?(\[[0-9a-f:.]+\]|[^/:@]+)(?::(\d{1,5}))?(\/.*)?$/i;
// The user part is greedy up to the last `@` before the first `/`, so a `user:password@` prefix
// lands in it whole. A path that still holds an `@` is refused below: `a:b@c` reads as host `a`
// with path `b@c`, and it may as well be a password.
const SCP_REMOTE = /^(?:[^/]*@)?(\[[0-9a-f:.]+\]|[^@/:]{2,}):(?!\/\/)([^@]+)$/i;
const HOST_NAME = /^(?:\[[0-9a-f:.]+\]|[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?)$/;
// What the path of a well-formed URL remote never holds. A URL written wrongly parses with part
// of its user info as the path (`https://user:123/secret@host/repo` reads as host `user`, port
// 123), and `;` starts path parameters, which a server may read a credential from.
const URL_PATH_REFUSED = /[@\\;:]/;

/** Path of a remote without query, fragment, surrounding slashes or the `.git` suffix; `undefined` when nothing is left. */
function normalizeRemotePath(raw: string): string | undefined {
  const withoutQuery = raw.split(/[?#]/, 1)[0] ?? "";
  const trimmed = withoutQuery
    .replace(/^\/+/, "")
    .replace(/\/+$/, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed : undefined;
}

function joinHostAndPath(host: string, port: string | undefined, rawPath: string): string | undefined {
  const lowered = host.toLowerCase();
  const remotePath = normalizeRemotePath(rawPath);
  if (!HOST_NAME.test(lowered) || remotePath === undefined) {
    return undefined;
  }
  return `${lowered}${port === undefined ? "" : `:${port}`}/${remotePath}`;
}

/**
 * A git remote reduced to `host/path`: no scheme, no user name, password or
 * token, no query or fragment, no `.git` suffix, no trailing slash, host in
 * lower case. The path keeps its case.
 *
 * Handles `https://user:secret@host/org/repo.git`, `ssh://git@host:2222/org/repo.git`,
 * the scp-like `git@host:org/repo.git` and `git://host/org/repo`.
 *
 * A port is kept as `host:port/path` only when it is not the scheme's default:
 * two servers on one host are different repositories, while `:443` on an
 * `https` remote names the same one as no port at all. The scp-like form has
 * no port syntax.
 *
 * `undefined` for a local path, a `file:` remote, a scheme git does not use
 * for network remotes, a URL whose path holds an `@`, a backslash, a `;` or a
 * `:`, an scp-like remote whose path holds an `@` or whose
 * host is a single letter (a drive), and anything that does not parse. The raw input is
 * never returned: an unrecognized string may be the one carrying a credential.
 */
export function normalizeGitRemote(url: string): string | undefined {
  const text = url.trim();
  if (text.length === 0 || /\s/.test(text)) {
    return undefined;
  }
  const withScheme = URL_REMOTE.exec(text);
  if (withScheme !== null) {
    const [, rawScheme = "", host = "", port, rawPath = ""] = withScheme;
    const scheme = rawScheme.toLowerCase();
    const defaultPort = DEFAULT_PORTS[scheme];
    if (defaultPort === undefined) {
      return undefined; // `file:` and every scheme that is not a network git remote
    }
    // Checked on the path as written: the query and fragment are dropped later, and what stands before them is not.
    if (URL_PATH_REFUSED.test(rawPath)) {
      return undefined;
    }
    return joinHostAndPath(host, port === undefined || port === defaultPort ? undefined : port, rawPath);
  }
  if (text.includes("://") || /^[/.~\\]/.test(text) || /^[a-z]:[\\/]/i.test(text)) {
    return undefined; // an unparsed URL, a relative or absolute path, a drive-letter path
  }
  const scpLike = SCP_REMOTE.exec(text);
  if (scpLike !== null) {
    const [, host = "", rawPath = ""] = scpLike;
    return joinHostAndPath(host, undefined, rawPath);
  }
  return undefined;
}

/** What is recorded about the checkout a session ran in. `remote` is already normalized. */
export interface CheckoutGitState {
  /** `host/path` of `origin`, or of the first remote when there is no `origin`. */
  remote?: string;
  /** Current branch; absent on a detached `HEAD`. */
  branch?: string;
  /** Full commit id of `HEAD`; absent in a repository with no commit yet. */
  head?: string;
  /** Whether the working copy has staged, unstaged or untracked (not ignored) changes. */
  dirty: boolean;
}

/**
 * Environment for the git queries: the caller's, minus the variables that
 * point git at another repository (set while a hook runs), and without
 * optional locks so a status query never writes to the index of a checkout
 * something else is working in.
 */
function gitEnvironment(): NodeJS.ProcessEnv {
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, GIT_PREFIX: _prefix, ...rest } = process.env;
  return { ...rest, GIT_OPTIONAL_LOCKS: "0" };
}

/**
 * Options before every query: the checkout's own configuration may name a file-system monitor
 * or a hooks directory, and either is a command git would run. A query only reads.
 */
const GIT_QUERY_OPTIONS: readonly string[] = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

/** Standard output of one git query in `cwd`, or `undefined` when git failed, timed out, was stopped by `signal` or is not installed. */
async function gitQuery(cwd: string, args: readonly string[], signal?: AbortSignal): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync("git", [...GIT_QUERY_OPTIONS, ...args], {
      cwd,
      env: gitEnvironment(),
      timeout: GIT_QUERY_TIMEOUT_MS,
      maxBuffer: GIT_QUERY_MAX_BYTES,
      windowsHide: true,
      // An aborted signal ends the child process, not only the wait for it.
      ...(signal !== undefined ? { signal } : {}),
    });
    return stdout;
  } catch {
    // A non-zero exit is how git answers "no" (not a work tree); each caller reads `undefined` as that answer.
    return undefined;
  }
}

async function readRemote(cwd: string, signal?: AbortSignal): Promise<string | undefined> {
  const listed = await gitQuery(cwd, ["remote"], signal);
  const names = (listed ?? "").split("\n").map((name) => name.trim()).filter((name) => name.length > 0);
  const name = names.includes("origin") ? "origin" : names[0];
  if (name === undefined) {
    return undefined;
  }
  // `--`: a remote's name comes from the checkout's configuration and may start with a dash.
  const url = await gitQuery(cwd, ["remote", "get-url", "--", name], signal);
  return url === undefined ? undefined : normalizeGitRemote(url);
}

/** What git prints in place of a branch name on a detached `HEAD`. A branch of exactly this name reads as detached. */
const DETACHED_HEAD = "(detached)";

/**
 * Branch, commit and the uncommitted-changes flag out of `git status --porcelain=v2 --branch`.
 * The header lines start with `# `: `# branch.oid` holds the commit id, or `(initial)` before
 * the first commit; `# branch.head` holds the branch, or `(detached)`. Every other line is one
 * changed or untracked path.
 */
function parseStatus(output: string): Pick<CheckoutGitState, "branch" | "head" | "dirty"> {
  let branch: string | undefined;
  let head: string | undefined;
  let dirty = false;
  for (const line of output.split("\n")) {
    if (line.length === 0) continue;
    if (!line.startsWith("# ")) {
      dirty = true;
    } else if (line.startsWith("# branch.oid ")) {
      const id = line.slice("# branch.oid ".length).trim();
      if (/^[0-9a-f]{40,64}$/.test(id)) head = id;
    } else if (line.startsWith("# branch.head ")) {
      const name = line.slice("# branch.head ".length).trim();
      if (name.length > 0 && name !== DETACHED_HEAD) branch = name;
    }
  }
  return { ...(branch !== undefined ? { branch } : {}), ...(head !== undefined ? { head } : {}), dirty };
}

/**
 * The git state of the checkout at `cwd`, or `undefined` when `cwd` is not
 * inside a git work tree, git is not available, the working-copy status
 * could not be read, or `signal` was aborted. Never throws.
 *
 * One status query answers the work tree, the branch, the commit and the
 * changes; the remote is read only after it answered. `signal` ends the
 * running git process: a caller that is stopping waits for none of them.
 *
 * A failed status is `undefined` for the whole state rather than
 * `dirty: false`: "no uncommitted changes" would be a statement nobody
 * observed. Untracked files that are not ignored count as changes.
 */
function stopped(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

export async function collectCheckoutGitState(cwd: string, signal?: AbortSignal): Promise<CheckoutGitState | undefined> {
  if (stopped(signal)) {
    return undefined;
  }
  // `--no-ahead-behind`: the distance to the upstream branch is not recorded, and counting it walks history.
  const status = await gitQuery(cwd, ["status", "--porcelain=v2", "--branch", "--no-ahead-behind"], signal);
  if (status === undefined) {
    return undefined;
  }
  const remote = await readRemote(cwd, signal);
  // A stop between the queries leaves a state read in part: it is not answered as the whole one.
  if (stopped(signal)) {
    return undefined;
  }
  return { ...(remote !== undefined ? { remote } : {}), ...parseStatus(status) };
}

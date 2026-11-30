import { reviewGitCommonDir } from "./board-github";
import { projectGithubBinding } from "./github-account-store";
import { namedGithubEnvironment } from "./github-cli";

/**
 * The environment a GitHub call in `cwd` must run with.
 *
 * A project that selected a GitHub account in Settings → Integrations gets that account's token in
 * `GH_TOKEN`, so the call goes through it whichever account `gh` has active globally. A project
 * without a selection keeps `env` unchanged. A selected account whose token cannot be read is an
 * error, never a silent fallback to another account.
 */
export async function projectGithubEnvironment(cwd: string, env: NodeJS.ProcessEnv = process.env): Promise<NodeJS.ProcessEnv> {
  const login = await projectGithubLogin(cwd);
  return login ? namedGithubEnvironment(cwd, login, env) : env;
}

export async function projectGithubLogin(cwd: string): Promise<string | null> {
  const commonDir = await reviewGitCommonDir(cwd);
  return (commonDir && projectGithubBinding(commonDir)?.login) || null;
}

/** Command groups that call `gh` for the project in the working directory. */
const GITHUB_COMMANDS = new Set(["review", "flow", "ci", "conform"]);

/**
 * Make this process's `gh` calls use the selected account, overriding ambient credentials.
 * A selected account that cannot be read is an error, not permission to use a different one.
 */
export async function applyProjectGithubAccount(args: string[], cwd = process.cwd(), env: NodeJS.ProcessEnv = process.env): Promise<void> {
  const [command, sub] = args;
  // `review accounts` manages the binding itself, and `review state` only reads and writes the local review record:
  // neither calls gh, so neither waits on the account store or `gh auth token`.
  if (!command || !GITHUB_COMMANDS.has(command) || (command === "review" && (sub === "accounts" || sub === "state"))) return;
  const bound = await projectGithubEnvironment(cwd, env);
  if (bound === env) return;
  for (const name of Object.keys(env)) {
    if (!Object.hasOwn(bound, name)) delete env[name];
  }
  Object.assign(env, bound);
}

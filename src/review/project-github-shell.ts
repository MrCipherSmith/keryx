import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import { namedGithubEnvironment, reviewCommandOptions, withoutGithubCredentials } from "./github-cli";
import { projectGithubLogin } from "./project-github-env";

const exec = promisify(execFile);
const quote = (s: string): string => "'" + s.replaceAll("'", "'\\''") + "'";
// A verified token identifies the same account for this process's lifetime.
const noreplyByCredential = new Map<string, string>();

async function verifiedNoreply(cwd: string, login: string, env: NodeJS.ProcessEnv): Promise<string> {
  const token = env.GH_TOKEN;
  if (!token) throw new Error(`access: Reconnect @${login} in Settings → Integrations.`);
  const key = createHash("sha256").update(login.toLowerCase()).update("\0").update(token).digest("hex");
  const cached = noreplyByCredential.get(key);
  if (cached !== undefined) return cached;
  try {
    const { stdout } = await exec("gh", ["api", "--hostname", "github.com", "user"], reviewCommandOptions(cwd, env));
    const row = JSON.parse(stdout) as { login?: unknown; id?: unknown };
    if (typeof row.login === "string" && row.login.toLowerCase() === login.toLowerCase() &&
      typeof row.id === "number" && Number.isSafeInteger(row.id) && row.id > 0) {
      const email = `${row.id}+${row.login}@users.noreply.github.com`;
      if (noreplyByCredential.size >= 64) noreplyByCredential.clear();
      noreplyByCredential.set(key, email);
      return email;
    }
  } catch {
    // Never expose the authentication subprocess's output on failure.
  }
  throw new Error(`access: Cannot verify @${login}. Reconnect in Settings → Integrations.`);
}

export async function projectGithubGitIdentity(cwd: string, login: string, env: NodeJS.ProcessEnv) {
  const email = await verifiedNoreply(cwd, login, env);
  return { GIT_AUTHOR_NAME: login, GIT_COMMITTER_NAME: login, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_EMAIL: email };
}

/** Scope ordinary shell commands to the project without exporting the token to the shell itself. */
export async function prepareProjectGithubShell(cwd: string, base: Record<string, string>): Promise<{
  env: Record<string, string>; close: () => Promise<void>;
}> {
  const login = await projectGithubLogin(cwd);
  if (!login) return { env: { ...base }, close: async () => {} };
  const gh = Bun.which("gh", { PATH: base.PATH ?? "", cwd });
  if (!gh || !path.isAbsolute(gh)) throw new Error("configuration: Install GitHub CLI (gh) and sign in.");
  const named = await namedGithubEnvironment(cwd, login, base);
  const identity = await projectGithubGitIdentity(cwd, login, named);
  const env = Object.fromEntries(Object.keys(withoutGithubCredentials(base)).map(key => [key, base[key] ?? ""]));
  const dir = await mkdtemp(path.join(tmpdir(), "keryx-project-gh-"));
  const close = () => rm(dir, { recursive: true, force: true });
  try {
    await writeFile(path.join(dir, "gh"), `#!/bin/sh
set -eu
unset GH_TOKEN GITHUB_TOKEN GH_ENTERPRISE_TOKEN GITHUB_ENTERPRISE_TOKEN GH_DEBUG
gh_bin=${quote(gh)}
login=${quote(login)}
case "\${1:-}:\${2:-}" in
  auth:token) if [ "$#" = 6 ] && [ "$3 $4 $5 $6" = "--hostname github.com --user $login" ]; then exec "$gh_bin" "$@"; fi; exit 1 ;;
  auth:status|auth:git-credential) ;;
  auth:*) printf '%s\\n' 'Change GitHub accounts in Settings → Integrations.' >&2; exit 1 ;;
esac
GH_TOKEN=$("$gh_bin" auth token --hostname github.com --user "$login")
test -n "$GH_TOKEN"
export GH_TOKEN
export GH_HOST=github.com GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1
export GH_CONFIG_DIR=${quote(path.join(dir, "config"))}
exec "$gh_bin" "$@"
`, { mode: 0o700, flag: "wx" });
  } catch (error) {
    await close();
    throw error;
  }
  const count = Number(base.GIT_CONFIG_COUNT ?? 0);
  const at = Number.isSafeInteger(count) && count >= 0 && count < 10_000 ? count : 0;
  return { close, env: { ...env, PATH: dir + path.delimiter + (base.PATH ?? ""),
    ...identity,
    GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_COUNT: String(at + 2),
    [`GIT_CONFIG_KEY_${at}`]: "credential.https://github.com.helper", [`GIT_CONFIG_VALUE_${at}`]: "",
    [`GIT_CONFIG_KEY_${at + 1}`]: "credential.https://github.com.helper", [`GIT_CONFIG_VALUE_${at + 1}`]: "!gh auth git-credential",
  } };
}

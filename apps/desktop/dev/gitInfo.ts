import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitObjectId } from "../src/lib/gitObjectId";
import type { GitInfo } from "../src/platform/commands";

const exec = promisify(execFile);
let active = 0;

/** Parse the same porcelain v2 headers as the native and SSH backends. */
export function parseGitInfo(status: string): GitInfo {
  const info: GitInfo = { branch: null, commit: null, upstream: null, ahead: 0, behind: 0, changed: 0, service: 0, worktree: null };
  for (const line of status.split("\n")) {
    if (line.startsWith("# branch.head ")) info.branch = line.slice(14) === "(detached)" ? null : line.slice(14);
    else if (line.startsWith("# branch.oid ")) info.commit = gitObjectId(line.slice(13));
    else if (line.startsWith("# branch.upstream ")) info.upstream = line.slice(18);
    else if (line.startsWith("# branch.ab ")) {
      const [a, b] = line.slice(12).split(" ");
      info.ahead = Number(a?.slice(1)) || 0;
      info.behind = Number(b?.slice(1)) || 0;
    } else if (line && !line.startsWith("#")) {
      info.changed += 1;
      const fields = line[0] === "1" ? 8 : line[0] === "2" ? 9 : line[0] === "u" ? 10 : 1;
      if (/^"?\.metaproject\//.test(line.split(" ").slice(fields).join(" "))) info.service = (info.service ?? 0) + 1;
    }
  }
  return info;
}

export async function readGitInfo(cwd: string): Promise<GitInfo | null> {
  if (active >= 4) throw new Error("busy: too many git status reads");
  active++;
  const options = { cwd, timeout: 3000, killSignal: "SIGKILL" as const, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } };
  try {
    const { stdout } = await exec("git", ["status", "--porcelain=v2", "--branch", "--untracked-files=all"], { ...options, maxBuffer: 8 * 1024 * 1024 });
    const info = parseGitInfo(stdout);
    const dirs = await exec("git", ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"],
      { ...options, maxBuffer: 16 * 1024 }).catch(() => null);
    const [dir, common, top] = dirs?.stdout.trimEnd().split("\n") ?? [];
    if (dir && common && top && dir !== common) info.worktree = top.split("/").pop() ?? null;
    return info;
  } catch {
    return null;
  } finally {
    active--;
  }
}

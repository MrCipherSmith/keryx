import { expect, test } from "bun:test";
import type { AgentIO, ApprovalMeta } from "./agent";
import { bindScheduledSession, scheduledRefusal, scheduledSessionFromEnv, scheduledSessionPrompt, scheduledShellRefusal, writesOnlyFolios, ENV_SCHEDULED_SESSION, type ScheduledSession } from "./scheduled-session";
import { accessDenied, sessionArgv } from "./trigger-session";

const NOTHING: ScheduledSession = { schedule: "s", allow: [] };
const PUSH: ScheduledSession = { schedule: "s", allow: ["push-branches"], defaultBranch: "develop" };
const COMMENT: ScheduledSession = { schedule: "s", allow: ["post-comments"] };
const ALL: ScheduledSession = { schedule: "s", allow: ["push-branches", "post-comments"], defaultBranch: "develop" };

const refused = (session: ScheduledSession, commands: readonly string[]): string[] => commands.filter((command) => scheduledShellRefusal(command, session) !== undefined);

const READS = [
  "git status", "git fetch origin", "git commit -m x", "git worktree add ../w -b fix", "git log | head", "bun test", "echo git push",
  "gh pr list --json number", "gh -R me/app pr view 3", "gh run view 5 --log-failed", "gh api repos/me/app/pulls", "gh api -X GET search/issues -f q=x",
  "gh api graphql -f query='query { viewer { login } }'", "gh search prs --review-requested=@me", "gh auth status", "curl https://api.github.com/repos/me/app",
  "curl -X POST http://localhost:3000/x -d a=b", "gh pr merge --help", "gh pr merge 5 --help",
  // Variables, launchers and settings that hide nothing.
  '"$HOME/bin/tool" run', "B=fix; git checkout -b $B", "$(git rev-parse --show-toplevel)/scripts/count.sh", "gh pr view $N --json title", "gh api repos/me/app/pulls/$N --jq \"$F\"",
  "gh api graphql -F owner=\"$OWNER\" -f query='query($owner: String!) { user(login: $owner) { id } }'", "for f in $(ls); do cat \"$f\"; done", "find . -name '*.ts' -exec grep -l git {} +",
  "find . -name gh -type f", "find . -maxdepth 1 -type d -exec git -C {} status \\;", "git config --get remote.origin.url", "git config get remote.origin.url", "git config remote.origin.url", "git config user.name",
  "git remote -v", "git lfs pull", "command -v gh git rg", "command -V gh",
];
const PUSHES = ["git push origin HEAD:fix", "git push -u origin fix", "git -C ../w push origin fix", "gh pr create --draft --title x --body y", "gh pr edit 3 --title x"];
const COMMENTS = ["gh pr comment 3 --body hi", "gh issue comment 4 -b hi", "gh pr review 3 --comment -b hi"];
const NEVER = [
  "gh pr merge 3", "gh pr review 3 --approve", "gh pr review 3 -a", "gh pr review 3 --request-changes -b x", "gh pr close 3", "gh release create v1", "gh workflow run ci",
  "gh repo delete me/app", "gh api -X POST repos/me/app/issues", "gh api repos/me/app/issues -f title=x", "gh api -XDELETE repos/me/app", "gh api graphql -f query='mutation { x }'",
  "gh api graphql -F query=@q.graphql", "gh secret set X", "gh auth token",
  "git push", "git push origin", "git push origin main", "git push origin HEAD:develop", "git push origin HEAD:refs/heads/main", "git push --force origin fix", "git push -f origin fix", "git push origin +fix",
  "git push origin :fix", "git push --delete origin fix", "git push --all origin", "git push --tags origin fix", "git push https://github.com/me/app fix", "git push origin $BRANCH", "git push origin HEAD",
  "git -c remote.origin.url=https://x push origin fix", "npm publish", "curl -X POST https://api.github.com/repos/me/app/issues -d '{}'",
  "bash -c 'gh pr merge 3'", "true && gh pr merge 3", "echo $(gh pr merge 3)", "command gh pr merge 3", "command -p gh pr merge 3", "time -p git push origin main", "command -v $(gh pr merge 3)", "command -v gh; gh pr merge 3", "env GH_TOKEN=x gh pr merge 3",
  // The program or the query is only known at run time.
  "G=git; $G push origin main", "$(echo git) push origin main", '"$(echo git)" push origin main', "`echo git` push origin main", "{git,push,origin,main}", 'sh -c "$CMD"', "$HOME/bin/gh pr merge 3",
  'gh api graphql -f query="$Q"', 'gh api graphql -f query="$(cat q.graphql)"', 'gh api graphql --raw-field "query=$Q"', "gh api graphql $ARGS", "gh api $ARGS", "gh api repos/me/app -X $M",
  "U=https://api.github.com; curl -X POST $U/repos/me/app/issues",
  // Another program runs it.
  "find . -exec git push origin main \\;", "find . -execdir gh pr merge 3 {} +", "find . -exec sh -c 'gh pr merge 3' \\;", "find . -exec $G push origin main \\;", "fd x -x gh pr merge 3", "ls | xargs gh pr merge",
  "parallel gh pr merge ::: 1 2", "parallel -j2 'gh pr merge {}' ::: 1 2", "watch 'git push origin main'",
  "env -S 'git push origin main'", "env -iS'gh pr merge 3'", "/usr/bin/env --split-string='gh pr merge 3'",
  // Settings that rename a command or move a remote.
  "git config alias.p push && git p origin main", "git p origin main", "git config set alias.p push", "git config --global --add alias.p push", "git config remote.origin.pushurl https://x", "git config --edit",
  "git remote set-url origin https://x", "git remote add other https://x",
  // Words that only look like a read.
  "gh pr merge 5 --squash -b --help", "gh api -X GET repos/me/app/x -X DELETE", "gh api --method GET repos/me/app/x --method=DELETE", "gh api -iXDELETE repos/me/app/x", "gh api -if title=x repos/me/app/issues",
];

test("a session that was allowed nothing reads GitHub and works locally, and sends nothing", () => {
  expect(refused(NOTHING, READS)).toEqual([]);
  expect(refused(NOTHING, [...PUSHES, ...COMMENTS, ...NEVER])).toEqual([...PUSHES, ...COMMENTS, ...NEVER]);
});

test("each permission opens its own commands and no other; nothing opens merging, the default branch or approving", () => {
  expect(refused(PUSH, [...READS, ...PUSHES, ...COMMENTS])).toEqual(COMMENTS);
  expect(refused(COMMENT, [...READS, ...PUSHES, ...COMMENTS])).toEqual(PUSHES);
  expect(refused(ALL, [...READS, ...PUSHES, ...COMMENTS])).toEqual([]);
  expect(refused(ALL, NEVER)).toEqual(NEVER);
});

test("the floor covers MCP tools of a GitHub server and keryx's protected files, and leaves other tools alone", () => {
  expect(scheduledRefusal("use_tool", { tool_name: "mcp__github__create_issue" }, ALL)).toContain("changes something on GitHub");
  expect(scheduledRefusal("use_tool", { tool_name: "mcp__github__list_issues" }, NOTHING)).toBeUndefined();
  expect(scheduledRefusal("use_tool", { tool_name: "mcp__notes__create_note" }, NOTHING)).toBeUndefined();
  expect(scheduledRefusal("spawn_subagent", { task: "look" }, NOTHING)).toBeUndefined();
  expect(scheduledRefusal("apply_patch", { patch: "--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-a\n+b\n" }, NOTHING)).toBeUndefined();
});

test("what the process is told about its schedule is read back; a broken value allows nothing, and no value is an ordinary session", () => {
  expect(scheduledSessionFromEnv({})).toBeUndefined();
  expect(scheduledSessionFromEnv({ [ENV_SCHEDULED_SESSION]: JSON.stringify(PUSH) })).toEqual(PUSH);
  expect(scheduledSessionFromEnv({ [ENV_SCHEDULED_SESSION]: "{" })).toEqual({ schedule: "", allow: [] });
  expect(scheduledSessionFromEnv({ [ENV_SCHEDULED_SESSION]: JSON.stringify({ schedule: "s", allow: ["merge", "post-comments"] }) })?.allow).toEqual(["post-comments"]);
});

const patch = (...files: string[]): string => JSON.stringify({ patch: files.map((file) => `--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+x\n`).join("") });

test("every question is answered no at once and recorded, except a folio written after reading the web", async () => {
  const denied: string[] = [];
  const io: AgentIO = { write: () => {}, requestApproval: async () => true };
  bindScheduledSession(io, NOTHING, (tool, reason) => void denied.push(`${tool}: ${reason}`));
  const asks = (tool: string, input: string, meta: ApprovalMeta) => io.requestApproval!(tool, input, meta);
  const web = { untrustedOrigin: true } as ApprovalMeta;
  expect(await asks("apply_patch", patch(".keryx/folios/status.html"), web)).toBe(true);
  expect(denied).toEqual([]);
  expect(await asks("apply_patch", patch(".keryx/folios/status.html", "src/a.ts"), web)).toBe(false);
  expect(await asks("apply_patch", patch(".keryx/folios/status.html"), { ...web, hookAsk: true })).toBe(false);
  expect(await asks("shell_exec", "{}", web)).toBe(false);
  expect(await asks("shell_exec", "{}", { credentials: true } as ApprovalMeta)).toBe(false);
  expect(denied).toHaveLength(4);
  expect(denied[3]).toContain("credentials");
  expect(io.ownerRisk?.("shell_exec", { command: "gh pr merge 3" }, undefined)).toBeDefined();
  expect(writesOnlyFolios("apply_patch", patch(".keryx/folios/../../src/a.html"))).toBe(false);
});

test("the agent is told where keryx keeps its own data, that folios are files, and whose GitHub access it has", () => {
  const ok = scheduledSessionPrompt("nightly", "Count the reviews.", NOTHING, { state: "ok", repo: "me/app", login: "me" });
  for (const text of ["Count the reviews.", "keryx review", "not in GitHub Actions", ".keryx/folios/<name>.html", "@me and can see me/app", "may not send anything"]) expect(ok).toContain(text);
  const denied = scheduledSessionPrompt("nightly", "Count.", ALL, { state: "denied", repo: "me/app", login: "me", reason: "HTTP 404" });
  for (const text of ["CANNOT see me/app", "set blocked to true", "allowed this task to send"]) expect(denied).toContain(text);
});

test("GitHub's refusals are told apart from an outage", () => {
  expect(accessDenied("gh: Not Found (HTTP 404)")).toContain("404");
  expect(accessDenied("gh: Bad credentials (HTTP 401)")).toContain("sign-in");
  expect(accessDenied("HTTP 403: API rate limit exceeded")).toBeUndefined();
  expect(accessDenied("dial tcp: no such host")).toBeUndefined();
});

test("the session is started in auto mode, without the tool that asks", () => {
  const argv = sessionArgv({ provider: "p", model: "m", maxSeconds: 60 } as Parameters<typeof sessionArgv>[0], "do it", "/tmp/e");
  expect(argv.join(" ")).toContain("--permission-mode auto --provider p --model m --deny-tools ask_user");
  expect(argv.slice(-2)).toEqual(["--print", "do it"]);
});

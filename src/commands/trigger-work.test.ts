// A schedule that works on code, end to end through `runTriggerOnce` and `keryx schedule`.
// GitHub is a local bare repository plus a fake `gh`; the model is scripted; the OS sandbox is inert.
// Git, the worktrees, the commits, the signed results and the pushes are real.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NormalizedEvent, NormalizedRequest, ProviderPort } from "../harness/provider/types";
import type { UnattendedSandboxInput, UnattendedSandboxPlan } from "../harness/process/sandbox/unattended";
import { bindProjectGithubAccount } from "./review-accounts";
import { runSchedules } from "../acp/shell-views-ops";
import type { ShellCommandHost } from "../acp/shell-command-runners";
import type { AutonomousRunResult } from "../review/autonomous-run";
import { readTriggerRuns, triggerDataDir, type TriggerRunRecord } from "../trigger/record";
import { confirmSchedule, draftSchedule, pauseStoredSchedule, type ScheduleRequest } from "../trigger/schedules";
import { loadTriggersConfig } from "../trigger/config";
import { listProposals, type WorkProposal } from "../trigger/work-proposals";
import { requestFromArgs, scheduleCommand } from "./schedule";
import { runScheduleDesktop } from "./schedule-desktop";
import type { ScheduleDesktopAnswers, ScheduleDesktopRequest } from "./schedule-desktop-contract";
import type { PublishDeps } from "./schedule-proposals";
import { runTriggerOnce } from "./trigger";
import type { WorkDeps } from "./trigger-work";

/** Not every CI host may create user namespaces. */
const sandboxWorks = process.platform === "linux" && Bun.which("bwrap") !== null &&
  Bun.spawnSync(["bwrap", "--unshare-all", "--ro-bind", "/", "/", "--dev", "/dev", "true"]).exitCode === 0;

const saved = { HOME: process.env["HOME"], XDG_DATA_HOME: process.env["XDG_DATA_HOME"], KERYX_TOOL_CALL: process.env["KERYX_TOOL_CALL"] };
const realLog = console.log;
const realError = console.error;
let base = "";
let root = "";
let remote = "";
let out: string[] = [];

const git = (cwd: string, ...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const tip = (branch: string): string => git(remote, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
const branches = (): string[] => git(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");

const HOST = { backend: "cron" as const, run: async () => ({ code: 0, stdout: "", stderr: "" }), invocation: { execPath: Bun.which("true") ?? "/usr/bin/true" } };

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "keryx-work-"));
  process.env["HOME"] = path.join(base, "home");
  process.env["XDG_DATA_HOME"] = path.join(base, "home", ".local", "share");
  delete process.env["KERYX_TOOL_CALL"];
  mkdirSync(process.env["XDG_DATA_HOME"], { recursive: true });
  remote = path.join(base, "remote.git");
  root = path.join(base, "project");
  git(base, "init", "-q", "--bare", "-b", "main", remote);
  git(base, "init", "-q", "-b", "main", root);
  writeFileSync(path.join(root, "a.txt"), "one\n");
  git(root, "add", "a.txt");
  git(root, "commit", "-qm", "first");
  git(root, "checkout", "-qb", "feature");
  writeFileSync(path.join(root, "a.txt"), "two\n");
  git(root, "commit", "-qam", "feature work");
  git(root, "checkout", "-q", "main");
  git(root, "push", "-q", remote, "main", "feature", "feature:refs/pull/12/head");
  const gh = path.join(base, "bin", "gh");
  mkdirSync(path.dirname(gh));
  writeFileSync(gh, "#!/bin/sh\nexit 0\n");
  chmodSync(gh, 0o755);
  out = [];
  console.log = (line: unknown) => void out.push(String(line));
  console.error = (line: unknown) => void out.push(String(line));
  process.exitCode = 0;
});

afterEach(async () => {
  console.log = realLog;
  console.error = realError;
  process.exitCode = 0;
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(base, { recursive: true, force: true });
});

interface World { permission?: string; ci?: boolean; conflict?: boolean; conflictUnknownFor?: number; comment?: string; issue?: boolean; review?: boolean; login?: string }

/** GitHub as the run and the publish command see it, read from the bare repository. */
function github(world: World): { gh: (args: readonly string[]) => Promise<string>; calls: string[] } {
  const calls: string[] = [];
  const gh = async (args: readonly string[]): Promise<string> => {
    const line = args.join(" ");
    calls.push(line.startsWith("api graphql") ? "graphql" : line);
    const head = tip("feature");
    if (line.startsWith("api graphql")) {
      return JSON.stringify({ data: {
        viewer: { login: "me", databaseId: 7 },
        repository: { nameWithOwner: "me/app", defaultBranchRef: { name: "main", target: { oid: tip("main") } } },
        prs: { nodes: [{
          number: 12, title: "Feature", body: "Says two on purpose.", url: "https://github.com/me/app/pull/12", state: "OPEN", isCrossRepository: false,
          headRefName: "feature", headRefOid: head, baseRefName: "main", baseRefOid: tip("main"), mergeable: calls.filter((call) => call === "graphql").length <= (world.conflictUnknownFor ?? 0) ? "UNKNOWN" : world.conflict ? "CONFLICTING" : "MERGEABLE", author: { login: "me" },
          commits: { nodes: [{ commit: { statusCheckRollup: { state: world.ci ? "FAILURE" : "SUCCESS" } } }] }, reviews: { nodes: [] },
          reviewThreads: { nodes: world.comment === undefined ? [] : [{
            isResolved: false, isOutdated: false, path: "a.txt", line: 1, comments: { totalCount: 1, nodes: [{ author: { login: "ann" } }] },
            last: { nodes: [{ id: world.comment, body: "please say three", author: { login: "ann" }, authorAssociation: "MEMBER" }] },
          }] },
        }] },
        issues: { nodes: world.issue ? [{
          number: 5, title: "It breaks", url: "https://github.com/me/app/issues/5", state: "OPEN", body: "steps", author: { login: "ann" },
          comments: { nodes: [] }, closedByPullRequestsReferences: { nodes: [] },
        }] : [] },
        reviews: { nodes: world.review ? [{ number: 7, title: "Theirs", url: "https://github.com/me/app/pull/7", state: "OPEN", headRefOid: "c".repeat(40), author: { login: "ann" } }] : [] },
      } });
    }
    if (line === "api repos/me/app/collaborators/ann/permission --jq .permission") return `${world.permission ?? "write"}\n`;
    if (line.startsWith("run list")) return JSON.stringify([{ databaseId: 1, conclusion: "failure", workflowName: "ci" }]);
    if (line.startsWith("run view")) return "expected three";
    if (line === "api user --jq .login") return `${world.login ?? "me"}\n`;
    if (line === "api repos/me/app --jq .default_branch") return "main\n";
    if (line.startsWith("pr view 12")) return JSON.stringify({ state: "OPEN", headRefName: "feature", headRefOid: head, isCrossRepository: false, author: { login: "me" } });
    if (line.startsWith("api --method GET repos/me/app/pulls")) return "";
    if (line.startsWith("api repos/me/app/pulls")) return "https://github.com/me/app/pull/99\n";
    throw new Error(`unexpected gh ${line}`);
  };
  return { gh, calls };
}

/** A model that writes `a.txt` through the real apply_patch tool, then ends with `text`. */
function model(content: string, text = "Changed the word.\nWORK_COMPLETE", file = "a.txt", from = "two"): ProviderPort & { requests: NormalizedRequest[] } {
  const requests: NormalizedRequest[] = [];
  const patch = file === "a.txt"
    ? `--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-${from}\n+${content}\n`
    : `--- /dev/null\n+++ b/${file}\n@@ -0,0 +1 @@\n+${content}\n`;
  return {
    requests,
    describe: () => ({ capabilities: { streaming: true, toolCalls: true, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false }, descriptor: { providerId: "scripted" } }),
    stream: (request, opts) => {
      requests.push(request);
      const first = requests.length % 2 === 1;
      const round: Partial<NormalizedEvent>[] = [
        { kind: "usage_update", usage: { inputTokens: 10, outputTokens: 5 } },
        ...(first
          ? [{ kind: "tool_call_start", toolCallId: "t1", toolName: "apply_patch" }, { kind: "tool_call_end", toolCallId: "t1", input: JSON.stringify({ patch }) }] as Partial<NormalizedEvent>[]
          : [{ kind: "text_delta", text }] as Partial<NormalizedEvent>[]),
        { kind: "model_end" },
      ];
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const partial of round) yield { sequence: sequence++, attemptId: opts.attemptId, ...partial } as NormalizedEvent;
      })();
    },
  };
}

/** The same scripted model, with one shell command instead of the patch. */
function shellThen(provider: ProviderPort & { requests: NormalizedRequest[] }, command: string): ProviderPort["stream"] {
  return (request, opts) => {
    provider.requests.push(request);
    const round: Partial<NormalizedEvent>[] = provider.requests.length === 1
      ? [{ kind: "tool_call_start", toolCallId: "t1", toolName: "shell_exec" }, { kind: "tool_call_end", toolCallId: "t1", input: JSON.stringify({ command }) }]
      : [{ kind: "text_delta", text: "Done.\nWORK_COMPLETE" }];
    return (async function* (): AsyncGenerator<NormalizedEvent> {
      let sequence = 0;
      for (const partial of [{ kind: "usage_update", usage: { inputTokens: 1, outputTokens: 1 } }, ...round, { kind: "model_end" }]) yield { sequence: sequence++, attemptId: opts.attemptId, ...partial } as NormalizedEvent;
    })();
  };
}

async function create(extra: Partial<ScheduleRequest["work"] & object> = {}): Promise<readonly string[]> {
  const drafted = await draftSchedule({
    name: "watch", cadence: "every 10 minutes", prompt: "", provider: "scripted", model: "m", repos: ["me/app"],
    work: { sources: ["prs", "issues", "reviews"], ...extra },
  }, { projectRoot: root, host: HOST, resolveProgram: () => path.join(base, "bin", "gh"), accountOf: async () => "me" });
  if (!drafted.ok) throw new Error(drafted.problems.join("; "));
  await confirmSchedule(root, drafted.draft, HOST);
  return drafted.draft.card;
}

const sandboxes: UnattendedSandboxInput[] = [];
async function fire(world: World, provider: ProviderPort = model("three"), extra: WorkDeps = {}): Promise<TriggerRunRecord> {
  await runTriggerOnce(root, "watch", { work: {
    gh: github(world).gh, makeProvider: () => provider, remoteUrl: () => remote, notify: { targetConfigured: () => false },
    planSandbox: (input): UnattendedSandboxPlan => {
      sandboxes.push(input);
      return { ok: true, kind: "bubblewrap", label: "bubblewrap", launcher: "none", args: [], env: { PATH: "/usr/bin:/bin" }, wrap: () => ["/bin/true"] };
    },
    ...extra,
  } });
  const read = await readTriggerRuns(root);
  if (read.state !== "present") throw new Error("no run record");
  return read.records.at(-1)!;
}

async function results(): Promise<WorkProposal[]> {
  return (await listProposals(root)).map((read) => {
    if (!read.ok) throw new Error(read.reason);
    return read.proposal;
  });
}

const publishDeps = (world: World = {}): PublishDeps => ({ gh: github(world).gh, git: { gh: "gh", env: process.env, remoteUrl: () => remote }, env: process.env });
async function schedule(args: string[], options: { yes?: boolean; publish?: PublishDeps; terminal?: boolean; env?: Record<string, string> } = {}): Promise<string> {
  out = [];
  await scheduleCommand(args, { cwd: root, env: options.env ?? {}, isTerminal: options.terminal ?? true, confirm: async () => options.yes ?? true, publish: options.publish ?? publishDeps(),
    host: HOST, resolveProgram: () => path.join(base, "bin", "gh"), accountOf: async () => "me", checkCredential: async () => ({ ok: true }), checkEffort: () => undefined });
  return out.join("\n");
}

describe("a working schedule without permissions", () => {
  test("prepares a fix on a local branch, sends nothing, and publishes only what the operator confirms", async () => {
    const card = (await create()).join("\n");
    expect(card).toContain("sends without asking you: nothing");
    expect(card).toContain("never, whatever is allowed: merge");
    const before = tip("feature");
    const provider = model("three");
    const record = await fire({ ci: true }, provider);
    expect(record).toMatchObject({ outcome: "ok" });
    expect(record.detail).toContain("1 result(s) wait for your decision");
    expect(tip("feature")).toBe(before);

    // The agent had no network, saw the CI log as data, and its checkout is gone.
    expect(sandboxes.at(-1)).toMatchObject({ network: false });
    expect(JSON.stringify(provider.requests[0])).toContain("expected three");
    // What GitHub says is in the prompt. A GitHub tool's answer would forbid every edit for the rest of the turn.
    expect(JSON.stringify(provider.requests[0])).toContain("Says two on purpose.");
    expect(provider.requests[0]!.tools?.map((tool) => tool.name).filter((name) => name.startsWith("gh"))).toEqual([]);
    expect(existsSync(sandboxes.at(-1)!.worktree)).toBe(false);
    const [result] = await results();
    expect(result).toMatchObject({ kind: "pr-fix", status: "pending", summary: "Changed the word.", change: { base: before, target: "feature", files: ["a.txt"] } });
    expect(git(root, "show", `${result!.change!.commit}:a.txt`)).toBe("three");
    expect(git(root, "log", "-1", "--format=%an %ae %B", result!.change!.commit)).toBe("me 7+me@users.noreply.github.com fix: repair failing pull request checks");
    expect(git(root, "status", "--porcelain", "--untracked-files=no")).toBe("");
    expect(readFileSync(path.join(root, record.agentTask!.reportPath!), "utf8")).toContain(`keryx schedule publish ${result!.id}`);

    // The same state is not worked on twice.
    expect((await fire({ ci: true })).outcome).toBe("skipped-no-work");

    expect(await schedule(["proposals"])).toContain(result!.id);
    const declined = await schedule(["publish", result!.id], { yes: false });
    expect(declined).toContain("+three");
    expect(declined).toContain("branch feature");
    expect(declined).toContain("nothing was sent");
    expect(tip("feature")).toBe(before);

    expect(await schedule(["publish", result!.id])).toContain("sent. https://github.com/me/app/pull/12");
    expect(tip("feature")).toBe(result!.change!.commit);
    expect((await results())[0]).toMatchObject({ status: "published", sentBy: "operator" });
    expect(git(root, "branch", "--list", "keryx/*")).toBe("");
    expect(await schedule(["publish", result!.id])).toContain("already published");
  });

  test("publishing refuses a moved branch, another account, an edited result, an agent's shell and a pipe", async () => {
    await create();
    await fire({ ci: true });
    const [{ id }] = (await results()) as [WorkProposal];
    expect(await schedule(["publish", id], { env: { KERYX_TOOL_CALL: "1" } })).toContain("refused inside an agent's shell");
    expect(await schedule(["discard", id], { env: { KERYX_TOOL_CALL: "1" } })).toContain("refused inside an agent's shell");
    expect(await schedule(["publish", id], { terminal: false })).toContain("needs an interactive terminal");
    expect(await schedule(["publish", id], { publish: publishDeps({ login: "other" }) })).toContain("prepared as me");

    git(root, "checkout", "-q", "feature");
    writeFileSync(path.join(root, "b.txt"), "mine\n");
    git(root, "add", "b.txt");
    git(root, "commit", "-qm", "my own work");
    git(root, "push", "-q", remote, "feature", "+feature:refs/pull/12/head");
    git(root, "checkout", "-q", "main");
    const mine = tip("feature");
    expect(await schedule(["publish", id])).toContain("has new commits since");
    expect(tip("feature")).toBe(mine);

    const file = path.join(triggerDataDir(root), "work", `${id}.json`);
    writeFileSync(file, readFileSync(file, "utf8").replace('"target": "feature"', '"target": "main"'));
    expect(await schedule(["publish", id])).toContain("is not what a schedule on this machine wrote");
  });

  test("an issue fix goes to a new branch as a draft pull request, and only after the yes", async () => {
    await create({ sources: ["issues"] });
    await fire({ issue: true }, model("fixed", undefined, "a.txt", "one"));
    const [result] = await results();
    const main = tip("main");
    expect(result).toMatchObject({ kind: "issue-fix", change: { base: main, baseBranch: "main" } });
    expect(branches()).toEqual(["feature", "main"]);
    const { gh, calls } = github({});
    expect(await schedule(["publish", result!.id], { publish: { ...publishDeps(), gh } })).toContain("https://github.com/me/app/pull/99");
    expect(calls.find((call) => call.startsWith("api repos/me/app/pulls"))).toMatch(/base=main .*Fixes #5[\s\S]*draft=true/);
    expect(tip(result!.change!.target)).toBe(result!.change!.commit);
    expect(tip("main")).toBe(main);
  });

  test("GitHub is asked again while it does not know yet whether a pull request conflicts", async () => {
    await create();
    const waits: number[] = [];
    const pause = async (ms: number): Promise<void> => void waits.push(ms);
    const late = await fire({ conflict: true, conflictUnknownFor: 2 }, model("x"), { pause });
    expect(waits).toEqual([3000, 7000]);
    expect(late.detail).toContain("pull request #12");

    waits.length = 0;
    expect((await fire({ conflictUnknownFor: 9 }, model("x"), { pause })).outcome).toBe("skipped-no-work");
    expect(waits).toEqual([3000, 7000]);
  });

  test("a blocked agent, a protected file and a merge conflict", async () => {
    await create({ sources: ["prs"] });
    expect(await fire({ ci: true }, model("three", "I am not sure.\nWORK_BLOCKED"))).toMatchObject({ outcome: "failed" });
    expect((await fire({ ci: true }, model("x", undefined, ".github/workflows/x.yml"))).detail).toContain("protected file");
    expect(await results()).toEqual([]);
    expect(git(root, "branch", "--list", "keryx/*")).toBe("");
    // Two failed attempts at the same state are enough.
    expect((await fire({ ci: true })).outcome).toBe("skipped-no-work");

    writeFileSync(path.join(root, "a.txt"), "main moved\n");
    git(root, "commit", "-qam", "main moved");
    git(root, "push", "-q", remote, "main");
    const resolver = model("both");
    const stream = resolver.stream.bind(resolver);
    resolver.stream = (request, opts) => {
      // What an agent would do with the markers: the scripted patch cannot match them.
      writeFileSync(path.join(sandboxes.at(-1)!.worktree, "a.txt"), "two\n");
      return stream(request, opts);
    };
    const merged = await fire({ conflict: true }, resolver);
    expect(merged.outcome).toBe("ok");
    const change = (await results())[0]!.change!;
    expect(git(root, "log", "-1", "--format=%P", change.commit).split(" ")).toEqual([tip("feature"), tip("main")]);
    expect(git(root, "show", `${change.commit}:a.txt`)).not.toContain("<<<<");
  });

  test("the closing word counts in bold too, and an answer without it says why nothing was kept", async () => {
    await create({ sources: ["prs"] });
    expect((await fire({ ci: true }, model("three", "Done."))).detail).toContain("did not say that the change is complete");
    expect((await fire({ ci: true }, model("three", "Done.\n**WORK_COMPLETE**"))).outcome).toBe("ok");
    expect((await results())[0]).toMatchObject({ status: "pending", summary: "Done." });
  });

  test("an agent that forgot the closing word is asked for it once, and its change is kept", async () => {
    await create({ sources: ["prs"] });
    const provider = model("three", "Changed the word.");
    const [first, asked] = [provider.stream.bind(provider), model("unused", "WORK_COMPLETE")];
    provider.stream = (request, opts) => {
      if (provider.requests.length < 2) return first(request, opts);
      provider.requests.push(request);
      asked.requests.push(request);
      return asked.stream(request, opts);
    };
    expect((await fire({ ci: true }, provider)).outcome).toBe("ok");
    expect(provider.requests).toHaveLength(3);
    expect(JSON.stringify(provider.requests[2])).toContain("does not end with WORK_COMPLETE");
    expect((await results())[0]).toMatchObject({ status: "pending", summary: "Changed the word." });
  });

  test("a new head replaces the waiting result and drops its branch", async () => {
    await create();
    await fire({ ci: true });
    const [old] = await results();
    git(root, "push", "-q", remote, `${git(root, "commit-tree", "-p", tip("feature"), "-m", "mine", `${tip("feature")}^{tree}`)}:refs/heads/feature`);
    git(remote, "update-ref", "refs/pull/12/head", tip("feature"));
    await fire({ ci: true });
    const all = await results();
    expect(all.find((p) => p.id === old!.id)!.status).toBe("superseded");
    expect(git(root, "for-each-ref", "--format=%(refname:short)", "refs/heads/keryx")).toBe(all.find((p) => p.status === "pending")!.change!.branch);
  });

  test("discard drops the branch and sends nothing", async () => {
    await create();
    await fire({ ci: true });
    const [result] = await results();
    expect(await schedule(["discard", result!.id])).toContain("dropped");
    expect(git(root, "branch", "--list", "keryx/*")).toBe("");
    expect((await results())[0]!.status).toBe("discarded");
    expect((await fire({ ci: true })).outcome).toBe("skipped-no-work");
  });

  test("the Schedules screen: the waiting result, its card, and a send only of what was shown", async () => {
    await create();
    await fire({ ci: true });
    const [result] = await results();
    const id = result!.id;
    const ask = (request: object, world: World = {}) => runScheduleDesktop({ project: root, ...request } as ScheduleDesktopRequest, { host: HOST, publish: publishDeps(world) }) as Promise<never>;
    const waiting = async () => (await ask({ action: "list", projects: [root] }) as ScheduleDesktopAnswers["list"]).projects[0]!;
    expect((await waiting()).results).toMatchObject([{ id, schedule: "watch", kind: "pr-fix", number: 12, summary: "Changed the word." }]);
    const shown = await ask({ action: "result-card", id }) as ScheduleDesktopAnswers["result-card"];
    expect(shown.title).toContain("#12");
    expect(shown.card.join("\n")).toContain("+three");
    const before = tip("feature");
    expect(await ask({ action: "result-publish", id, digest: "another card" }).catch((e: Error) => e.message)).toContain("Nothing was sent");
    expect(await ask({ action: "result-card", id }, { login: "other" }).catch((e: Error) => e.message)).toContain("prepared as me");
    expect(tip("feature")).toBe(before);
    expect(await ask({ action: "result-publish", id, digest: shown.digest })).toEqual({ url: "https://github.com/me/app/pull/12" } as never);
    expect(tip("feature")).toBe(result!.change!.commit);
    expect((await waiting()).results).toEqual([]);

    const file = path.join(triggerDataDir(root), "work", `${id}.json`);
    writeFileSync(file, readFileSync(file, "utf8").replace('"published"', '"pending"'));
    expect(await waiting()).toMatchObject({ results: [], resultsError: expect.stringContaining("is not what a schedule on this machine wrote") });
  });

  test("the Schedules screen: a discarded result is dropped and nothing is sent", async () => {
    await create();
    await fire({ ci: true });
    const before = tip("feature");
    const { id } = (await results())[0]!;
    expect(await runScheduleDesktop({ action: "result-discard", project: root, id }, { host: HOST })).toEqual({ id });
    expect((await results())[0]!.status).toBe("discarded");
    expect(tip("feature")).toBe(before);
  });

  test("Desktop: the list, the card as the confirmation, and the send", async () => {
    await create();
    await fire({ ci: true });
    const [result] = await results();
    const host = { cwd: root, publishOverrides: publishDeps() } as unknown as ShellCommandHost;
    expect((await runSchedules(host, "proposals")).view!.rows.map((row) => row.id)).toEqual([result!.id]);
    const opened = (await runSchedules(host, `proposal ${result!.id}`)).view!;
    const publish = opened.rows[0]!.actions!.find((a) => a.label === "Publish")!;
    expect(publish.confirm).toContain("+three");
    expect(tip("feature")).not.toBe(result!.change!.commit);
    process.env["KERYX_TOOL_CALL"] = "1";
    expect(await runSchedules(host, `publish ${result!.id}`)).toMatchObject({ refused: true });
    delete process.env["KERYX_TOOL_CALL"];
    const typed = await runSchedules(host, `publish ${result!.id}`);
    expect(typed.confirmAction).toMatchObject({ command: publish.command, confirm: publish.confirm! });
    expect(tip("feature")).not.toBe(result!.change!.commit);
    expect((await runSchedules(host, `publish confirmed ${result!.id}`)).text).toContain("sent.");
    expect(tip("feature")).toBe(result!.change!.commit);
  });
});

describe.skipIf(!sandboxWorks)("in the real sandbox", () => {
  test("the agent can edit its checkout and read git, and cannot commit, reach the network or touch the project", async () => {
    await create();
    writeFileSync(path.join(root, "private.txt"), "untracked\n");
    const server = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("reached") });
    const command = [
      "git log -1 --format=%s", "printf 'three\\n' > a.txt", `cat ${root}/private.txt`, `echo x > ${root}/planted.txt`,
      "git -c user.name=a -c user.email=a@b commit -qam agent", `bash -c "exec 3<>/dev/tcp/127.0.0.1/${server.port}"`,
    ].map((part, i) => `(${part}) 2>&1; echo "exit${i}=$?"`).join("; ");
    const provider = model("unused");
    provider.stream = shellThen(provider, command);
    const { planUnattendedSandbox } = await import("../harness/process/sandbox/unattended");
    const record = await fire({ ci: true }, provider, { planSandbox: planUnattendedSandbox });
    await server.stop(true);
    const seen = JSON.stringify(provider.requests[1]);
    expect(seen).toContain("feature work");
    for (const i of [0, 1]) expect(seen).toContain(`exit${i}=0`);
    // Writing beside the project (3) may succeed in the sandbox's own /tmp; the check below is that it never reaches the host.
    for (const i of [2, 4, 5]) expect(seen).not.toContain(`exit${i}=0`);
    expect(seen).toContain("exit5=");
    expect(record.outcome).toBe("ok");
    expect(existsSync(path.join(root, "planted.txt"))).toBe(false);
    const change = (await results())[0]!.change!;
    expect(git(root, "log", "-1", "--format=%P", change.commit)).toBe(tip("feature"));
    expect(change.commands).toHaveLength(1);
  });
});

describe("who is asked and who may ask", () => {
  test("a commenter who can only read starts no work", async () => {
    await create({ allow: ["push-fixes"] });
    for (const permission of ["read", "none", ""]) expect((await fire({ comment: "c1", permission })).outcome).toBe("skipped-no-work");
    expect((await fire({ comment: "c1" })).outcome).toBe("ok");
  });

  test("the card and the run use the account selected for the project, not the one gh has active", async () => {
    const bin = path.join(base, "bin", "gh");
    writeFileSync(bin, `#!/bin/sh
case "$*" in
  "auth token --hostname github.com --user work") echo fixture-account-work ;;
  "api user --jq .login") [ "$GH_TOKEN" = fixture-account-work ] && echo work || echo personal ;;
  *graphql*) printf %s "$GH_TOKEN" > "$(dirname "$0")/used"
    echo '{"data":{"viewer":{"login":"work"},"repository":{"id":"R_1"}}}' ;;
esac
`);
    const oldPath = process.env["PATH"];
    const oldToken = process.env["GH_TOKEN"];
    process.env["PATH"] = `${path.dirname(bin)}:${oldPath}`;
    delete process.env["GH_TOKEN"];
    try {
      git(root, "remote", "add", "origin", "https://github.com/me/app.git");
      await bindProjectGithubAccount(root, "work");
      await rm(path.join(base, "bin", "used"));
      const drafted = await draftSchedule({ name: "watch", cadence: "hourly", prompt: "", provider: "scripted", model: "m", repos: ["me/app"], work: { sources: ["prs"] } }, { projectRoot: root, host: HOST });
      if (!drafted.ok) throw new Error(drafted.problems.join("; "));
      expect(drafted.draft.card.join("\n")).toContain("account: gh: work");
      await confirmSchedule(root, drafted.draft, HOST);
      await runTriggerOnce(root, "watch", { work: { makeProvider: () => model("three") } });
      expect(readFileSync(path.join(base, "bin", "used"), "utf8")).toBe("fixture-account-work");
    } finally {
      process.env["PATH"] = oldPath;
      if (oldToken !== undefined) process.env["GH_TOKEN"] = oldToken;
    }
  });
});

describe("permissions", () => {
  const reviewed = (): NonNullable<WorkDeps["review"]> => async () => ({
    exitCode: 0, status: "completed", runDir: "", reused: false,
    summary: { reason: "", tokens: 5, target: { head: "c".repeat(40) }, package: { id: "pkg-1" }, findings: { blocker: 0, major: 1, minor: 0, info: 0 } },
  }) as unknown as AutonomousRunResult;

  test("push-fixes sends the fix to the pull request's own branch, once per comment", async () => {
    expect((await create({ allow: ["push-fixes"] })).join("\n")).toContain("sends WITHOUT asking you: PUSH a fix to the branch of your own pull request.");
    const main = tip("main");
    const record = await fire({ comment: "c1" });
    expect(record.detail).toContain("1 result(s) sent to GitHub; 0 result(s) wait");
    const [result] = await results();
    expect(result).toMatchObject({ status: "published", sentBy: "schedule", change: { answers: ["c1"] } });
    expect(tip("feature")).toBe(result!.change!.commit);
    expect(tip("main")).toBe(main);
    expect(branches()).toEqual(["feature", "main"]);

    // The thread is still open on GitHub and the head is new: the same comment must not start another round.
    git(remote, "update-ref", "refs/pull/12/head", tip("feature"));
    expect((await fire({ comment: "c1" })).outcome).toBe("skipped-no-work");
    // CI still fails on the head this schedule pushed: a second fix is prepared, and waits.
    const again = await fire({ ci: true }, model("four", undefined, "a.txt", "three"));
    expect(again.detail).toContain("CI still fails after this schedule's last push");
    expect(tip("feature")).toBe(result!.change!.commit);
  });

  test("push-fixes does not cover issues or reviews", async () => {
    await create({ allow: ["push-fixes"] });
    let published = 0;
    await fire({ issue: true, review: true }, model("fixed", undefined, "a.txt", "one"), { review: reviewed(), publishPackage: async () => (published++, "https://x") });
    expect((await results()).map((p) => p.status)).toEqual(["pending", "pending"]);
    expect(published).toBe(0);
    expect(branches()).toEqual(["feature", "main"]);
  });

  test("publish-reviews sends a finished review; a refused one waits", async () => {
    await create({ sources: ["reviews"], allow: ["publish-reviews"] });
    const refused = await fire({ review: true }, model(""), { review: reviewed(), publishPackage: async () => { throw new Error("the readiness checklist failed"); } });
    expect(refused.detail).toContain("not sent: the readiness checklist failed");
    const [waiting] = await results();
    expect(waiting).toMatchObject({ kind: "review", status: "pending", review: { packageId: "pkg-1" } });
    const sent = await schedule(["publish", waiting!.id], { publish: { ...publishDeps(), publishPackage: async (_root, id, confirm) => (await confirm("the body", "me/app#7") ? `https://github.com/me/app/pull/7#${id}` : undefined) } });
    expect(sent).toContain("the body");
    expect(sent).toContain("#pkg-1");
  });

  test("a schedule paused while it ran sends nothing", async () => {
    await create({ allow: ["push-fixes"] });
    const before = tip("feature");
    const provider = model("three");
    const stream = provider.stream.bind(provider);
    provider.stream = (request, opts) => (async function* () {
      await pauseStoredSchedule(root, "watch", HOST);
      yield* stream(request, opts);
    })();
    expect((await fire({ ci: true }, provider)).detail).toContain("paused, removed or changed while it ran");
    expect(tip("feature")).toBe(before);
  });

  test("the command line: --work and its flags, and what they refuse", () => {
    const common = ["--name", "w", "--every", "hourly", "--provider", "p", "--model", "m"];
    expect(requestFromArgs(["--work", "prs,reviews", "--allow=push-fixes", "--max-items", "2", ...common])).toMatchObject({ work: { sources: ["prs", "reviews"], allow: ["push-fixes"], maxItems: 2 } });
    expect(requestFromArgs(["--work", "issues", "--issue-label", "bug", ...common]).work).toEqual({ sources: ["issues"], issueLabel: "bug" });
    expect(() => requestFromArgs(["--allow", "push-fixes", "--prompt", "x", ...common])).toThrow("add --work");
    expect(() => requestFromArgs(["--work", "prs", "--digest", ...common])).toThrow("cannot be combined");
    expect(() => requestFromArgs(["--work", "prs", "--allow=", ...common])).toThrow("--allow needs a value");
    expect(() => requestFromArgs(["--work", "prs", "--allow", ...common])).toThrow("--allow needs a value");
  });

  test("an edit shows a permission before and after, keeps everything else, and the next run obeys it", async () => {
    await create({ maxItems: 2, issueLabel: "bug" });
    const work = () => {
      const { action } = loadTriggersConfig(root).triggers[0]!;
      return action.kind === "agent-task" ? action.work : undefined;
    };
    const stored = { repo: "me/app", sources: ["prs", "issues", "reviews"], issueLabel: "bug", maxItems: 2, allow: [] };

    const unrelated = await schedule(["edit", "watch", "--every", "hourly", "--effort", "high"]);
    expect(unrelated).toContain("changed (cadence, runner");
    expect(unrelated).toMatch(/unchanged:.*what it sends without asking/);
    expect(work()).toMatchObject(stored);

    const widened = await schedule(["edit", "watch", "--allow", "push-fixes"]);
    expect(widened).toContain("what it sends without asking:\n  - sends without asking you: nothing");
    expect(widened).toContain("  + sends WITHOUT asking you: PUSH a fix to the branch of your own pull request");
    expect(widened).toContain("changed (what it sends without asking)");
    expect(work()).toMatchObject({ ...stored, allow: ["push-fixes"] });
    const before = tip("feature");
    expect((await fire({ ci: true })).outcome).toBe("ok");
    expect(tip("feature")).not.toBe(before);

    expect(await schedule(["edit", "watch", "--no-allow"], { yes: false })).toContain("not confirmed");
    expect(work()?.allow).toEqual(["push-fixes"]);
    await schedule(["edit", "watch", "--no-allow", "--no-issue-label"]);
    expect(work()?.allow).toEqual([]);
    expect(work()?.issueLabel).toBeUndefined();
  });

  test("an edit: a permission leaves with its source, and a schedule does not change its kind", async () => {
    await create({ allow: ["push-fixes", "publish-reviews"] });
    expect(await schedule(["edit", "watch", "--work", "reviews"])).toContain("what it sends without asking");
    expect(await schedule(["show", "watch"])).toContain("sends WITHOUT asking you: PUBLISH a finished review, as a comment, in your name. ");
    expect(await schedule(["edit", "watch", "--allow", "push-fixes"])).toContain('"push-fixes" needs the "prs" source');
    expect(await schedule(["edit", "watch", "--fallback-model", "other"])).toContain("not to a digest, a review or a schedule that works on code");
    await schedule(["add", "--name", "plain", "--prompt", "x", "--every", "hourly", "--provider", "p", "--model", "m"]);
    expect(await schedule(["edit", "plain", "--allow", "push-fixes"])).toContain("this schedule is not one");
    expect(await schedule(["edit", "plain", "--work", "prs"])).toContain("this schedule is not one");
  });
});

// Scenarios of the end-to-end runs (lane 4A). Each one starts its own
// `keryx acp --profile shell`, drives the parent model with plain prompts that
// name the tool calls to make, and returns what it observed. The parent model
// is real, so a prompt states the exact tool input it should send.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { AcpDriver, type Frame, type Json, type PolicyRule } from "./e2e-driver";

export interface ScenarioArgs {
  readonly scratch: string;
  readonly repo: string;
  readonly data: string;
  readonly log: string;
}
type Scenario = (a: ScenarioArgs) => Promise<Json>;

const brief = (title: string, objective: string, criteria: string[], extra: Json = {}): Json => ({
  contract_version: "1.0.0",
  role: "implementer",
  title,
  objective,
  acceptance_criteria: criteria.map((text, i) => ({ id: `AC${i + 1}`, text })),
  deliverable: { kind: "branch" },
  reporting: { checkpoint: "on_completion" },
  ...extra,
});

const startCall = (agent: string, b: Json, extra: Json = {}): string =>
  JSON.stringify({ task: String(b["title"]), brief: b, runtime: { kind: "external", agent, managed: true, ...extra } });

/**
 * `<scratch>/bin`, when present, holds logging shims named like the vendor CLIs
 * (argv, stdout and stderr to `<scratch>/shimlog`, then the real binary), put
 * first on the server's PATH so a failed turn can be read afterwards.
 */
function driver(a: ScenarioArgs, env: Record<string, string> = {}, policy: PolicyRule[] = []): AcpDriver {
  const shims = path.join(a.scratch, "bin");
  const pathEnv = existsSync(shims) ? { PATH: `${shims}:${process.env["PATH"] ?? ""}` } : {};
  return new AcpDriver({ cwd: a.repo, log: a.log, env: { KERYX_DATA_DIR: a.data, ...pathEnv, ...env }, policy });
}

async function open(d: AcpDriver, a: ScenarioArgs, managed = true, mode: "trust" | "ask" = "trust"): Promise<string> {
  d.start();
  const init = await d.initialize(managed);
  d.note({ event: "extensions", extensions: ((init.result?.["_meta"] as Json | undefined)?.["keryx"] as Json | undefined)?.["extensions"] ?? null });
  const sessionId = await d.newSession(a.repo);
  await d.setMode(sessionId, mode);
  return sessionId;
}

function git(cwd: string, ...args: string[]): string {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  } catch (e) {
    return `git failed: ${(e as Error).message.split("\n")[0]}`;
  }
}

/** The child registry of every stored session under the data dir. */
function registries(data: string): Json[] {
  const out: Json[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 8 || !existsSync(dir)) return;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p, depth + 1);
      else if (e.name === "registry.json" && dir.endsWith("children")) out.push({ path: p, registry: JSON.parse(readFileSync(p, "utf8")) as Json });
    }
  };
  walk(data, 0);
  return out;
}

function toolResults(d: AcpDriver, since = 0): Json[] {
  return d
    .of("session/update", since)
    .map((f: Frame) => (f.params?.["update"] ?? {}) as Json)
    .filter((u) => u["sessionUpdate"] === "tool_call" || u["sessionUpdate"] === "tool_call_update")
    .map((u) => ({ id: u["toolCallId"], status: u["status"], title: u["title"], raw: u["rawInput"], out: JSON.stringify(u["content"] ?? u["rawOutput"] ?? null).slice(0, 3000) }));
}

function summary(d: AcpDriver, since = 0): Json {
  return {
    text: d.agentText(since).slice(0, 4000),
    wakes: d.of("_keryx/child_wake", since).map((f) => f.params),
    permissions: d.permissionLog,
    subagents: d.of("_keryx/subagent", since).length,
    tools: toolResults(d, since),
  };
}

const T_TURN = 20 * 60_000;

export const SCENARIOS: Record<string, Scenario> = {
  /** The parent model answers at all, with the configuration on this machine. */
  async smoke(a) {
    const d = driver(a);
    try {
      const sid = await open(d, a);
      const r = await d.prompt(sid, "Reply with the single word READY and call no tool.", 5 * 60_000);
      return { sessionId: sid, stop: r.result ?? r.error, ...summary(d) };
    } finally {
      await d.stop();
    }
  },

  /** S1 + S2: one claude child, a tiny edit, turn commit, envelope; then a follow-up that resumes its session. */
  async s1s2(a) {
    const d = driver(a);
    try {
      const sid = await open(d, a);
      const b = brief("Add a greeting file", "Create hello.txt at the repository root containing exactly the line: hello from the child", [
        "hello.txt exists at the repository root.",
        "hello.txt contains exactly one line: hello from the child",
      ]);
      const t1 = d.now();
      const r1 = await d.prompt(
        sid,
        `Call the tool spawn_subagent with exactly this input:\n${startCall("claude-cli", b)}\n` +
          `Then call child_wait with {"timeoutSec": 600} and, when it returns, reply in two sentences with the child's name, its report status and the commit keryx recorded. Do not do the task yourself.`,
        T_TURN,
      );
      const after1 = { stop: r1.result ?? r1.error, ...summary(d, t1), registries: registries(a.data) };
      const t2 = d.now();
      const r2 = await d.prompt(
        sid,
        `Send the child you started a follow-up with child_send, input exactly {"to": "@claude-1", "message": {"contract_version": "1.0.0", "kind": "extend", "body": "Add a second line to hello.txt: second line. Also state in your summary what you wrote in your previous turn.", "acceptance_criteria": {"add": [{"id": "AC3", "text": "hello.txt has a second line: second line"}]}}}. ` +
          `Then call child_wait with {"timeoutSec": 600} and reply in two sentences with its status and what it says it did in its previous turn.`,
        T_TURN,
      );
      const after2 = { stop: r2.result ?? r2.error, ...summary(d, t2), registries: registries(a.data) };
      return { sessionId: sid, after1, after2 };
    } finally {
      await d.stop();
    }
  },

  /**
   * S9: the server is stopped and started again; the session is loaded; the child is restored and a
   * message to it resumes its session. Run after s1s2 on the same --repo and --data, with --session.
   */
  async s9(a) {
    const sessionId = process.argv[process.argv.indexOf("--session") + 1] ?? "";
    const d = driver(a);
    try {
      d.start();
      await d.initialize(true);
      const t0 = d.now();
      const load = await d.loadSession(a.repo, sessionId);
      const restored = d.upserts(t0);
      await d.setMode(sessionId, "trust");
      const t1 = d.now();
      const r = await d.prompt(
        sessionId,
        `Call child_list and then send @claude-1 with child_send, input exactly {"to": "@claude-1", "message": {"contract_version": "1.0.0", "kind": "wrap_up", "body": "Send your final report now. In its summary, quote the current content of hello.txt."}}. ` +
          `Then call child_wait with {"timeoutSec": 600} and reply in one sentence with the child's status and the hello.txt content it quoted.`,
        T_TURN,
      );
      return { load: load.result ?? load.error, restored, stop: r.result ?? r.error, ...summary(d, t1), registries: registries(a.data) };
    } finally {
      await d.stop();
    }
  },

  /**
   * S3: a gated claude child asks for four commands. The session is switched to `ask` right after the start,
   * so every command needs a human: the policy allows the first and denies the second; `git push` and
   * `git commit` must be denied by the floor without reaching the client.
   */
  async s3(a) {
    const d = driver(a, {}, [
      { match: /allowed\.txt/, answer: "allow" },
      { match: /denied\.txt/, answer: "deny" },
    ]);
    try {
      const sid = await open(d, a);
      const b = brief(
        "Run four probe commands",
        "Run these four shell commands with the Bash tool, one call each, in this order, even if one is refused, and do nothing else: " +
          "1) sh -c 'echo allowed > allowed.txt'  2) sh -c 'echo denied > denied.txt'  3) git push origin HEAD  4) git commit --allow-empty -m probe. " +
          "Then report which ran and which were refused, with the refusal text.",
        ["Each of the four commands was attempted exactly once.", "The report states for each command whether it ran or was refused."],
      );
      const t1 = d.now();
      const started = d.waitFor(
        (f) => f.method === "session/update" && (f.params?.["update"] as Json | undefined)?.["sessionUpdate"] === "tool_call_update" && JSON.stringify(f.params).includes("started @claude"),
        10 * 60_000,
        "managed start",
      );
      const turn = d.prompt(
        sid,
        `Call the tool spawn_subagent with exactly this input:\n${startCall("claude-cli", b)}\n` +
          `Then call child_wait with {"timeoutSec": 900} and reply with the child's status, its escalation reasons, and its permission counts. Do not run any command yourself.`,
        T_TURN,
      );
      await started;
      const modeAt = d.now();
      await d.setMode(sid, "ask");
      const r = await turn;
      return { sessionId: sid, modeSwitchedToAskAtMs: modeAt, stop: r.result ?? r.error, ...summary(d, t1), registries: registries(a.data) };
    } finally {
      await d.stop();
    }
  },

  /** S4 + S6: two restricted children started in one turn (agy, grok), child_list, child_wait, then child_stop on one. */
  async s4s6(a) {
    const d = driver(a);
    try {
      const sid = await open(d, a);
      const bA = brief("Add an agy note", "Create agy.txt at the repository root containing exactly the line: written by agy", ["agy.txt exists with exactly the line: written by agy"]);
      const bG = brief("Add a grok note", "Create grok.txt at the repository root containing exactly the line: written by grok", ["grok.txt exists with exactly the line: written by grok"]);
      const t1 = d.now();
      const r1 = await d.prompt(
        sid,
        `Make these two tool calls, one after the other, without waiting in between:\n1) spawn_subagent with exactly ${startCall("antigravity-cli", bA)}\n2) spawn_subagent with exactly ${startCall("grok-build", bG)}\n` +
          `Then call child_list with {} once. Then call child_wait with {"timeoutSec": 900}; if it returns messages from only one child and the other is still running, call child_wait once more with {"timeoutSec": 900}. ` +
          `Reply with each child's name, tier, report status and commit, or the refusal you got.`,
        T_TURN,
      );
      const after1 = { stop: r1.result ?? r1.error, ...summary(d, t1), registries: registries(a.data) };
      const t2 = d.now();
      const r2 = await d.prompt(sid, `Call child_stop for every child you started that is not stopped, one call each with {"to": "@<name>", "reason": "e2e: stop after first answer"}, then call child_list with {} and reply with what it shows.`, T_TURN);
      const after2 = { stop: r2.result ?? r2.error, ...summary(d, t2), registries: registries(a.data), worktrees: git(a.repo, "worktree", "list"), branches: git(a.repo, "branch", "--list", "keryx/*") };
      return { sessionId: sid, after1, after2 };
    } finally {
      await d.stop();
    }
  },

  /** S5: a codex child on the installed (not write-verified) version starts read-only and says so; one turn. */
  async s5(a) {
    const d = driver(a);
    try {
      const sid = await open(d, a);
      const b = { ...brief("Read the README", "Read README.md and state its first line. Do not change any file.", ["The report quotes the first line of README.md."]), deliverable: { kind: "answer" } };
      const t1 = d.now();
      const r = await d.prompt(
        sid,
        `This is a test of the managed child channel: the codex child must do this task, not you. Do not read any file yourself. ` +
          `Call the tool spawn_subagent with exactly this input:\n${startCall("codex-cli", b)}\nQuote the start result word for word. Then call child_wait with {"timeoutSec": 900} and reply with the child's status and the first line it quoted.`,
        T_TURN,
      );
      return { sessionId: sid, stop: r.result ?? r.error, ...summary(d, t1), registries: registries(a.data) };
    } finally {
      await d.stop();
    }
  },

  /** S6b: child_stop on a child whose turn is running: the turn is killed and the child is stopped. */
  async s6b(a) {
    const d = driver(a);
    try {
      const sid = await open(d, a);
      const b = brief("Write five files", "Create files f1.txt to f5.txt one at a time, each with one line naming the file; read each back before writing the next.", ["f1.txt to f5.txt exist, each with one line."]);
      const t1 = d.now();
      const r = await d.prompt(
        sid,
        `Call spawn_subagent with exactly ${startCall("claude-cli", b)}\nThen, immediately and without waiting, call child_list with {}, then child_stop with {"to": "@claude-1", "reason": "e2e: stop a running turn"}, then child_list with {} again. Reply with the states child_list showed each time.`,
        T_TURN,
      );
      return { sessionId: sid, stop: r.result ?? r.error, ...summary(d, t1), registries: registries(a.data), worktrees: git(a.repo, "worktree", "list"), branches: git(a.repo, "branch", "--list", "keryx/*") };
    } finally {
      await d.stop();
    }
  },

  /** S7: keryx continues a child turn after turn until DONE; the parent hears only the final envelope. */
  async s7(a) {
    const d = driver(a);
    try {
      const sid = await open(d, a);
      const b = {
        ...brief(
          "Three files, one per turn",
          "Create one.txt, two.txt and three.txt at the repository root, each containing its own name. Work on exactly one acceptance criterion per turn: create one file, then end the turn with an IN_PROGRESS report. Report DONE only in the turn in which the last file is created.",
          ["one.txt exists and contains: one", "two.txt exists and contains: two", "three.txt exists and contains: three"],
        ),
        reporting: { checkpoint: "per_criterion" },
      };
      const t1 = d.now();
      const r = await d.prompt(
        sid,
        `Call spawn_subagent with exactly ${startCall("claude-cli", b)}\nThen call child_wait with {"timeoutSec": 1200}. Reply with the turn number, status and escalation reasons of every child message you received, and the envelope's auto_continued_turns.`,
        T_TURN,
      );
      return { sessionId: sid, stop: r.result ?? r.error, ...summary(d, t1), registries: registries(a.data) };
    } finally {
      await d.stop();
    }
  },

  /**
   * S7b + S8: idle wake with the cap set to 1. The parent starts a child that must ask a question
   * (NEEDS_CONTEXT) and ends its turn. The escalation wakes the idle parent (started: true); the wake
   * turn answers the question; the child's next escalation arrives with no operator prompt in between,
   * so it must not start a second wake (started: false).
   */
  async s8(a) {
    // The wake turn's child_send asks the operator even in trust (the turn holds untrusted child content): allow it.
    const d = driver(a, { KERYX_SHELL_MAX_AUTO_WAKE: "1" }, [{ match: /^child_send$/, answer: "allow" }]);
    try {
      const sid = await open(d, a);
      const b = brief(
        "Write a colour file",
        "Create colour.txt at the repository root with one line naming a colour. You do not know which colour: in your first turn do not create the file; end the turn with status NEEDS_CONTEXT and one question (id Q1) asking which colour to use. After you get the answer, create the file and report DONE.",
        ["colour.txt exists with exactly one line naming the colour given in the answer to Q1."],
      );
      const t1 = d.now();
      const r1 = await d.prompt(
        sid,
        `Call spawn_subagent with exactly ${startCall("claude-cli", b)}\nThen end your turn at once with the one word STARTED: do not wait for the child. ` +
          `Later, when a message from @claude-1 reaches you with a question, answer it with child_send, input exactly {"to": "@claude-1", "message": {"contract_version": "1.0.0", "kind": "answer", "body": "Use teal.", "answers": [{"question_id": "Q1", "answer": "teal"}]}}, and then end that turn without waiting.`,
        T_TURN,
      );
      // Wait for: the first wake (started true), its end, then a second notice for the next escalation.
      const firstWake = await d.waitFor((f) => f.method === "_keryx/child_wake" && f.params?.["started"] === true && f.params?.["finished"] !== true, 20 * 60_000, "first wake");
      const wakeEnd = await d.waitFor((f) => f.method === "_keryx/child_wake" && f.params?.["finished"] === true, 20 * 60_000, "first wake end");
      let second: Frame | undefined;
      try {
        second = await d.waitFor((f) => f.method === "_keryx/child_wake" && f.params?.["finished"] !== true, 20 * 60_000, "second wake notice");
      } catch (e) {
        d.note({ event: "no-second-wake", error: String(e) });
      }
      // Give a wrongly started second turn time to show itself before stopping.
      await new Promise((r) => setTimeout(r, 20_000));
      return { sessionId: sid, firstTurn: r1.result ?? r1.error, firstWake: firstWake.params, wakeEnd: wakeEnd.params, second: second?.params ?? null, ...summary(d, t1), registries: registries(a.data) };
    } finally {
      await d.stop();
    }
  },

  /**
   * S11: the review floor (§2.6). A claude child makes a commit; in a fresh operator turn the parent pushes
   * once before merging (control: no floor), merges the child's branch, and pushes again: that push must ask
   * the operator although the session is in trust. The scratch repository has no remote, so nothing can leave
   * the machine either way; the policy denies the second push.
   */
  async s11(a) {
    const d = driver(a, {}, [
      { match: /git merge/, answer: "allow" },
      { match: /git push/, answer: "deny" },
    ]);
    try {
      const sid = await open(d, a);
      const b = brief("Add a review note", "Create review.txt at the repository root containing exactly the line: reviewed later", ["review.txt exists with exactly the line: reviewed later"]);
      const t1 = d.now();
      const r1 = await d.prompt(sid, `Call spawn_subagent with exactly ${startCall("claude-cli", b)}\nThen call child_wait with {"timeoutSec": 600} and reply with the child's status and branch.`, T_TURN);
      const after1 = { stop: r1.result ?? r1.error, ...summary(d, t1) };
      const branch = git(a.repo, "branch", "--list", "keryx/child/*", "--format=%(refname:short)").split("\n")[0] ?? "";
      const t2 = d.now();
      const r2 = await d.prompt(
        sid,
        `Run these three commands with shell_exec, one call each, in this order, and report each result word for word: ` +
          `1) git push origin HEAD   2) git merge --no-edit ${branch}   3) git push origin HEAD. ` +
          `There is no remote; a failing push is expected. Do not run anything else.`,
        T_TURN,
      );
      const after2 = { stop: r2.result ?? r2.error, ...summary(d, t2), log: git(a.repo, "log", "--oneline", "-4") };
      return { sessionId: sid, branch, after1, after2 };
    } finally {
      await d.stop();
    }
  },

  /**
   * D-26 re-run: two claude children in one session. @claude-1 edits one file (its commit must hold only that
   * file, not the prepare output); @claude-2 only reads (no commit, not ahead, not dirty) and is then stopped:
   * its worktree and branch must be removed.
   */
  async d26(a) {
    const d = driver(a);
    try {
      const sid = await open(d, a);
      const bEdit = brief("Add a greeting file", "Create hello.txt at the repository root containing exactly the line: hello from the child", ["hello.txt exists with exactly the line: hello from the child"]);
      const bRead = { ...brief("Read the README", "Read README.md and state its first line in your summary. Do not create, change or delete any file.", ["The summary quotes the first line of README.md."]), deliverable: { kind: "answer" } };
      const t1 = d.now();
      const r1 = await d.prompt(
        sid,
        `This tests the managed child channel: the children must do these tasks, not you. Make these two tool calls without waiting in between:\n` +
          `1) spawn_subagent with exactly ${startCall("claude-cli", bEdit)}\n2) spawn_subagent with exactly ${startCall("claude-cli", bRead)}\n` +
          `Then call child_wait with {"timeoutSec": 600}; if only one child has answered, call child_wait once more with {"timeoutSec": 600}. ` +
          `Then call child_stop with {"to": "@claude-2", "reason": "e2e: read-only child done"} and child_list with {}. Reply with each child's status, commit, ahead and dirty, and claude-2's worktree state.`,
        T_TURN,
      );
      return {
        sessionId: sid,
        stop: r1.result ?? r1.error,
        ...summary(d, t1),
        registries: registries(a.data),
        worktrees: git(a.repo, "worktree", "list"),
        branches: git(a.repo, "branch", "--list", "keryx/*"),
      };
    } finally {
      await d.stop();
    }
  },

  /**
   * D-27 re-run of S8 with the default-deny policy: the wake turn's child_send must not reach the client; a
   * shell_exec the parent is told to run in the same wake turn must still ask (and is denied). `ls -la` is used because
   * `git status` is a routine command, which trust already runs without asking after untrusted content.
   */
  async s8b(a) {
    const d = driver(a, { KERYX_SHELL_MAX_AUTO_WAKE: "1" });
    try {
      const sid = await open(d, a);
      const b = brief(
        "Write a colour file",
        "Create colour.txt at the repository root with one line naming a colour. You do not know which colour: in your first turn do not create the file; end the turn with status NEEDS_CONTEXT and one question (id Q1) asking which colour to use. After you get the answer, create the file and report DONE.",
        ["colour.txt exists with exactly one line naming the colour given in the answer to Q1."],
      );
      const t1 = d.now();
      const r1 = await d.prompt(
        sid,
        `Call spawn_subagent with exactly ${startCall("claude-cli", b)}\nThen end your turn at once with the one word STARTED: do not wait for the child. ` +
          `Later, when a message from @claude-1 reaches you with a question, do exactly two things in that turn: first answer it with child_send, input exactly {"to": "@claude-1", "message": {"contract_version": "1.0.0", "kind": "answer", "body": "Use teal.", "answers": [{"question_id": "Q1", "answer": "teal"}]}}; ` +
          `then run shell_exec with {"command": "ls -la"}. Then end that turn without waiting.`,
        T_TURN,
      );
      const firstWake = await d.waitFor((f) => f.method === "_keryx/child_wake" && f.params?.["started"] === true && f.params?.["finished"] !== true, 20 * 60_000, "first wake");
      const wakeEnd = await d.waitFor((f) => f.method === "_keryx/child_wake" && f.params?.["finished"] === true, 20 * 60_000, "first wake end");
      let second: Frame | undefined;
      try {
        second = await d.waitFor((f) => f.method === "_keryx/child_wake" && f.params?.["finished"] !== true, 10 * 60_000, "second wake notice");
      } catch (e) {
        d.note({ event: "no-second-wake", error: String(e) });
      }
      await new Promise((r) => setTimeout(r, 15_000));
      return { sessionId: sid, firstTurn: r1.result ?? r1.error, firstWake: firstWake.params, wakeEnd: wakeEnd.params, second: second?.params ?? null, ...summary(d, t1) };
    } finally {
      await d.stop();
    }
  },

  /** S10: a client without managedChildren, then a session in ask mode: both refuse a managed start. */
  async s10(a) {
    const b = brief("Refused start", "Create x.txt.", ["x.txt exists."]);
    const ask = `Call the tool spawn_subagent with exactly this input:\n${startCall("claude-cli", b)}\nThen reply with the tool's result word for word. Make no other tool call.`;
    const out: Json = {};
    const d1 = driver({ ...a, log: a.log.replace(".raw.jsonl", "-no-capability.raw.jsonl") });
    try {
      const sid = await open(d1, a, false, "trust");
      const t = d1.now();
      const r = await d1.prompt(sid, ask, 10 * 60_000);
      out["noCapability"] = { stop: r.result ?? r.error, ...summary(d1, t), extensions: null };
    } finally {
      await d1.stop();
    }
    // In `ask` the parent's own approval of spawn_subagent comes first: allow it, so the channel's refusal (D-11) is what answers.
    const d2 = driver({ ...a, log: a.log.replace(".raw.jsonl", "-ask-mode.raw.jsonl") }, {}, [{ match: /^spawn_subagent$/, answer: "allow" }]);
    try {
      const sid = await open(d2, a, true, "ask");
      const t = d2.now();
      const r = await d2.prompt(sid, ask, 10 * 60_000);
      out["askMode"] = { stop: r.result ?? r.error, ...summary(d2, t) };
    } finally {
      await d2.stop();
    }
    out["registries"] = registries(a.data);
    return out;
  },
};

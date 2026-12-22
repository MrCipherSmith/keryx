import { describe, expect, test } from "bun:test";
import { applySubagentEvent, isActiveSubagent, runningSubagents, statusLabel, type Subagent } from "./activity";
import {
  branchState,
  childHandle,
  childPermission,
  criteriaRows,
  formatCost,
  isChildPermissionParams,
  isMessageableChild,
  isStoppedChild,
  liveLogStart,
  prependChildLog,
  readBrief,
  readChildLog,
  readChildWake,
  readEnvelope,
  readResumeCommand,
  resumeRefusal,
  sendOutcome,
  signalLines,
  stopOutcome,
} from "./children";
import { BRIEF, CHILD_PERMISSION, childLog, childRecord, childUpserts, envelope, fakeChildServer, refusal, REPORT, stoppedUpsert, wake } from "./childChannel.fixture";
import { initialState, pendingQueueSend, reducer, sessionMarks, type Action, type WindowState } from "./reducer";

const fold = (...events: unknown[]) => events.reduce<readonly Subagent[]>((l, e) => applySubagentEvent(l, e), []);

describe("a managed child in the subagent model (§7.2)", () => {
  test("the upserts carry name, tier, parent, branch, ahead, dirty, turns, queued, cost, brief and envelope", () => {
    const [child] = fold(...childUpserts());
    expect(child).toMatchObject({
      id: "run-1", managed: true, name: "claude-1", tier: "gated", parent: "session", branch: "keryx/child/ab12/claude-1",
      ahead: 2, dirty: false, turns: 2, queued: 0, cost: 0.42, status: "idle", runtime: "external", agentId: "claude-cli",
    });
    expect(child!.brief?.title).toBe(BRIEF.title);
    expect(child!.envelope?.turn).toBe(2);
    expect(child!.envelope?.report?.status).toBe("IN_PROGRESS");
  });

  test("an upsert that leaves a field out keeps it; ill-typed fields are dropped", () => {
    const [child] = fold(childUpserts()[0], { kind: "upsert", id: "run-1", tier: "admin", ahead: -1, turns: 1.5, dirty: "yes", cost: -3, name: 7, brief: { title: "x" } });
    expect(child).toMatchObject({ tier: "gated", ahead: 0, turns: 0, dirty: false, cost: null, name: "claude-1" });
    expect(child!.brief?.title).toBe(BRIEF.title);
  });

  test("a subagent that is not managed gets none of the child fields", () => {
    const [run] = fold({ kind: "upsert", id: "ext:1", label: "Claude", status: "running", runtime: "external" });
    expect(run!.managed).toBeUndefined();
    expect(run!.tier).toBeUndefined();
    expect(isMessageableChild(run!)).toBe(false);
  });

  test("approval: a status of its own, active but not running", () => {
    const list = fold(...childUpserts().slice(0, 3));
    expect(list[0]!.status).toBe("approval");
    expect(statusLabel("approval")).toBe("waiting for approval");
    expect(isActiveSubagent(list[0]!)).toBe(true);
    expect(runningSubagents(list)).toBe(0);
  });

  test("a late envelope of an earlier turn never replaces the newer one", () => {
    const list = fold(...childUpserts(), { kind: "upsert", id: "run-1", envelope: envelope({ turn: 1 }) });
    expect(list[0]!.envelope?.turn).toBe(2);
  });

  test("stopped is `done` with detail `stopped`; it cannot take a message any more", () => {
    const live = fold(...childUpserts());
    expect(isMessageableChild(live[0]!)).toBe(true);
    expect(isStoppedChild(live[0]!)).toBe(false);
    const stopped = applySubagentEvent(live, stoppedUpsert());
    expect(isStoppedChild(stopped[0]!)).toBe(true);
    expect(isMessageableChild(stopped[0]!)).toBe(false);
    expect(isMessageableChild({ ...live[0]!, status: "failed" })).toBe(false);
  });
});

describe("readers of the schemas' shapes", () => {
  test("readBrief needs a title, an objective and at least one criterion", () => {
    expect(readBrief(BRIEF)?.acceptance_criteria.map((c) => c.id)).toEqual(["AC1", "AC2", "AC3"]);
    expect(readBrief({ ...BRIEF, acceptance_criteria: [] })).toBeUndefined();
    expect(readBrief({ ...BRIEF, title: "" })).toBeUndefined();
    expect(readBrief("brief")).toBeUndefined();
  });

  test("readEnvelope keeps the report only when it is valid, and its errors otherwise", () => {
    expect(readEnvelope(envelope())?.report?.acceptance).toHaveLength(3);
    const invalid = readEnvelope(envelope({ report: null }))!;
    expect(invalid.report_valid).toBe(false);
    expect(invalid.report).toBeNull();
    expect(invalid.report_errors).toHaveLength(1);
    // report_valid false wins over a report the envelope still carries.
    expect(readEnvelope({ ...envelope(), report_valid: false })?.report).toBeNull();
    expect(readEnvelope({ turn: 1 })).toBeUndefined();
  });

  test("criteria rows follow the brief, mark what the report leaves out, and keep an added criterion", () => {
    const report = { ...readEnvelope(envelope())!.report!, acceptance: [{ id: "AC3", status: "met" }, { id: "AC9", status: "partial" }] };
    expect(criteriaRows(readBrief(BRIEF), report).map((r) => `${r.id}:${r.status}`)).toEqual(["AC1:not reported", "AC2:not reported", "AC3:met", "AC9:partial"]);
    expect(criteriaRows(undefined, null)).toEqual([]);
  });

  test("signals become sentences; a quiet turn has none", () => {
    expect(signalLines(readEnvelope(envelope())!)).toEqual([]);
    const loud = readEnvelope(envelope({
      signals: { no_change: true, consecutive_no_change: 2, repeated_report: true, acceptance_regressed: ["AC1"], claims_mismatch: ["names src/x.ts, which does not exist"], out_of_scope_paths: ["src/acp/a.ts"] },
      measured: { permission_denials: 2, dirty: true },
    }))!;
    expect(signalLines(loud)).toEqual([
      "No file changed for 2 turns in a row.",
      "The report repeats the previous one.",
      "Criteria worse than before: AC1.",
      "Claim does not match: names src/x.ts, which does not exist",
      "Changed out of scope: src/acp/a.ts",
      "2 permission requests denied.",
      "Uncommitted changes: keryx could not commit this turn.",
    ]);
  });

  test("branch state, cost and handle", () => {
    expect(branchState({ branch: "b", ahead: 3, dirty: true })).toBe("3 ahead · uncommitted");
    expect(branchState({ branch: "b", ahead: 0, dirty: false })).toBe("nothing ahead");
    expect(branchState({ branch: null })).toBe("no branch");
    expect(branchState({})).toBe("");
    expect(formatCost(null)).toBe("cost not reported");
    expect(formatCost(1.5)).toBe("$1.50");
    expect(formatCost(0.001)).toBe("< $0.01");
    expect(childHandle(fold(...childUpserts())[0]!)).toBe("@claude-1");
  });
});

describe("the client requests (§7.3)", () => {
  test("child_send answers: started, queued, refused by name", () => {
    expect(sendOutcome({ started: true, turn: 3 })).toEqual({ ok: true, text: "Sent: turn 3 started." });
    expect(sendOutcome({ queued: true, position: 2 })).toEqual({ ok: true, text: "Queued at position 2." });
    expect(sendOutcome({ refused: "queue-full" })).toEqual({ ok: false, text: "Refused: too many messages already wait for this child." });
    expect(sendOutcome({ refused: { reason: "something-new" } })).toEqual({ ok: false, text: "Refused: something-new" });
    expect(sendOutcome(null).ok).toBe(false);
  });

  test("child_log pages the record from its end, and a join never repeats an entry", () => {
    const server = fakeChildServer(childRecord(250));
    const first = readChildLog(server("_keryx/child_log", { limit: 100 }));
    expect(first.entries[0]!.seq).toBe(150);
    expect(first.more).toBe(true);
    const second = readChildLog(server("_keryx/child_log", { before: 150, limit: 100 }));
    let held = prependChildLog([], first.entries);
    held = prependChildLog(held, second.entries);
    held = prependChildLog(held, second.entries);
    expect(held.map((e) => e.seq)).toEqual(Array.from({ length: 200 }, (_, i) => i + 50));
  });

  test("the first page drops its tail that the live feed already shows", () => {
    const page = childRecord(5);
    const live = [{ kind: "tool", text: "event 3" }, { kind: "tool", text: "event 4" }, { kind: "tool", text: "newer" }];
    expect(prependChildLog([], page, live).map((e) => e.seq)).toEqual([0, 1, 2]);
    expect(prependChildLog([], page, [{ kind: "tool", text: "other" }]).map((e) => e.seq)).toEqual([0, 1, 2, 3, 4]);
  });

  test("readChildLog drops malformed entries and sorts by seq", () => {
    expect(readChildLog({ entries: [{ seq: 2, kind: "tool", text: "b" }, { seq: "1", kind: "tool", text: "a" }, { seq: 1, kind: "text", text: "a" }], more: false }).entries.map((e) => e.seq)).toEqual([1, 2]);
    expect(readChildLog(undefined)).toEqual({ entries: [], more: false });
  });

  test("child_resume_command needs an argv of strings and a cwd", () => {
    expect(readResumeCommand(fakeChildServer([])("_keryx/child_resume_command", {}))?.argv[0]).toBe("claude");
    expect(readResumeCommand({ argv: ["claude", 1], cwd: "/x" })).toBeUndefined();
    expect(readResumeCommand({ argv: [], cwd: "/x" })).toBeUndefined();
    expect(readResumeCommand({ argv: ["claude"] })).toBeUndefined();
  });
});

test("a child's permission request names the child; any other request does not", () => {
  expect(childPermission(CHILD_PERMISSION)).toEqual({ child: "claude-1", agent: "claude-cli", request: { command: "bun test src/lib/fetch.test.ts", description: "run the tests" } });
  expect(childPermission({ toolCall: { toolCallId: "t", rawInput: { command: "ls" } } })).toBeNull();
  expect(childPermission({ toolCall: { toolCallId: "t", rawInput: { child: " " } } })).toBeNull();
});

test("a tool call whose model-chosen rawInput carries `child` is not a child's request", () => {
  const spoof = { toolCall: { toolCallId: "t", rawInput: { child: "claude-1", agent: "claude-cli", request: { command: "ls" } } } };
  expect(childPermission(spoof)).toBeNull();
  expect(isChildPermissionParams({ sessionId: "s1", ...spoof })).toBe(false);
  expect(isChildPermissionParams(CHILD_PERMISSION)).toBe(true);
});

describe("_keryx/child_wake (§6.3)", () => {
  const run = (s: WindowState, ...a: Action[]) => a.reduce(reducer, s);
  const one = run({ ...initialState, phase: "ready" }, { t: "created", sessionId: "s1", show: true });
  const w = (p: unknown): Action => ({ t: "childWake", ...readChildWake(p)! });

  test("readChildWake needs a session id and `started`", () => {
    expect(readChildWake(wake(true, 3))).toEqual({ sessionId: "s1", pending: 3, started: true });
    expect(readChildWake({ sessionId: "s1", pending: 1 })).toBeUndefined();
    expect(readChildWake({ ...wake(false), finished: true })?.finished).toBe(true);
  });

  test("a started wake turn marks the session busy and says so; its end clears the mark", () => {
    let s = run(one, w(wake(true, 2)));
    expect(sessionMarks(s, new Map()).s1!.busy).toBe(true);
    expect(s.convs.s1!.items.at(-1)).toMatchObject({ kind: "notice", level: "info", text: "keryx started a turn for 2 messages from child agents." });
    s = run(s, w({ ...wake(false, 0), finished: true }));
    expect(sessionMarks(s, new Map()).s1!.busy).toBe(false);
  });

  test("a turn of this client also ends the mark", () => {
    const s = run(one, w(wake(true, 1)), { t: "busy", sessionId: "s1", busy: true }, { t: "busy", sessionId: "s1", busy: false });
    expect(s.convs.s1!.childWake).toBeNull();
  });

  test("a wake turn is a running turn: a queued prompt waits, and a refused send does not clear the mark", () => {
    let s = run(one, w(wake(true, 1)), { t: "queueAdd", sessionId: "s1", text: "next" });
    expect(pendingQueueSend(s.convs.s1!, false)).toBeNull();
    s = run(s, { t: "busy", sessionId: "s1", busy: true }, { t: "busy", sessionId: "s1", busy: false });
    // the send keryx refused as busy ended; the wake turn still runs until its `finished`
    s = run(one, w(wake(true, 1)), { t: "queueAdd", sessionId: "s1", text: "next" });
    expect(sessionMarks(s, new Map()).s1!.busy).toBe(true);
    s = run(s, w({ ...wake(false, 0), finished: true }));
    expect(pendingQueueSend(s.convs.s1!, false)?.text).toBe("next");
  });

  test("a refused send's busy round trip leaves the wake mark on", () => {
    // childWake is cleared only when a client turn starts: here the `busy:false` that ends a refused send keeps it.
    const s = run(one, { t: "busy", sessionId: "s1", busy: true }, w(wake(true, 1)), { t: "busy", sessionId: "s1", busy: false });
    expect(s.convs.s1!.childWake).not.toBeNull();
    expect(sessionMarks(s, new Map()).s1!.busy).toBe(true);
  });

  test("at the cap: no busy mark, a notice that the messages wait", () => {
    const s = run(one, w(wake(false, 1)));
    expect(sessionMarks(s, new Map()).s1!.busy).toBe(false);
    const last = s.convs.s1!.items.at(-1);
    expect(last?.kind).toBe("notice");
    expect(last?.kind === "notice" && last.text.startsWith("A message from a child agent waits")).toBe(true);
  });

  test("a released session drops the mark; a wake for a session the window does not hold is ignored", () => {
    const s = run(one, w(wake(true)), { t: "released", sessionId: "s1" });
    expect(sessionMarks(s, new Map()).s1!.busy).toBe(false);
    expect(run(one, { t: "childWake", sessionId: "nope", pending: 1, started: true })).toBe(one);
  });
});

test("the fixture's report is the one the envelope carries", () => {
  expect(readEnvelope(envelope())!.report!.summary).toBe(REPORT.summary);
});

describe("the server's real shapes (fixes after the first server/client comparison)", () => {
  test("a managed child's detail goes when an upsert leaves it out: \"preparing worktree\" does not stick", () => {
    const [starting] = fold(childUpserts()[0]);
    expect(starting!.detail).toBe("preparing worktree");
    const [working] = fold(...childUpserts().slice(0, 2));
    expect(working!.detail).toBeUndefined();
    const [stopped] = fold(...childUpserts(), stoppedUpsert());
    expect(stopped!.detail).toBe("stopped");
  });

  test("a subagent that is not managed keeps its last detail, as before", () => {
    const [run] = fold(
      { kind: "upsert", id: "ext:1", label: "Claude", status: "running", runtime: "external", detail: "terminal" },
      { kind: "upsert", id: "ext:1", status: "idle" },
    );
    expect(run!.detail).toBe("terminal");
  });

  test("a refusal shows keryx's message; a bare name falls back to the client's sentence", () => {
    expect(sendOutcome(refusal("child-ended", "@claude-1 is stopped"))).toEqual({ ok: false, text: "Refused: child-ended: @claude-1 is stopped" });
    expect(sendOutcome({ refused: "child-ended" })).toEqual({ ok: false, text: "Refused: the child has ended." });
  });

  test("child_stop: a state is a stop, a refusal says why, and nothing usable is not called a stop", () => {
    expect(stopOutcome({ state: "stopped" })).toEqual({ ok: true, text: "Stopped (stopped)." });
    expect(stopOutcome(refusal("unknown-child", "no child run-9 in this session"))).toEqual({ ok: false, text: "Refused: unknown-child: no child run-9 in this session" });
    expect(stopOutcome({})).toEqual({ ok: false, text: "keryx gave no usable answer." });
  });

  test("child_resume_command: a refusal is not a command, and its reason is kept", () => {
    const answer = refusal("worktree-removed", "@claude-1's worktree was removed when it stopped");
    expect(readResumeCommand(answer)).toBeUndefined();
    expect(resumeRefusal(answer)).toBe("Refused: worktree-removed: @claude-1's worktree was removed when it stopped");
    expect(resumeRefusal({ refused: "worktree-removed" })).toBe("Refused: the child's worktree was removed when it ended.");
    expect(resumeRefusal({ argv: ["claude"], cwd: "/x" })).toBeUndefined();
  });

  test("a live entry keeps its seq; the first page stops where the live feed starts, whatever the texts", () => {
    const [child] = fold(...childUpserts(), childLog("run-1", "event 3", 3), childLog("run-1", "event 4", 4));
    expect(child!.entries.map((e) => e.seq)).toEqual([3, 4]);
    expect(liveLogStart(child!.entries)).toBe(3);
    expect(liveLogStart([{ kind: "tool", text: "x" }])).toBeUndefined();
    // The page overlaps the live feed by seq (texts differ, as a replaced text entry's would): the overlap goes.
    const page = childRecord(5);
    expect(prependChildLog([], page, child!.entries).map((e) => e.seq)).toEqual([0, 1, 2]);
  });
});

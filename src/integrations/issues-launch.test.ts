import { afterEach, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createFlowService, flowsRoot, githubAdapter, readFlow } from "../flow/service";
import { shellHarness, textRound, toolRound } from "../acp/shell-profile.test-helpers";
import { AcpProcessClient } from "../acp/process-client.test-helpers";
import { ACP_PROTOCOL_VERSION } from "../acp/protocol";
import { SESSION_TURN_MARK_FILE, clearSessionTurnOpen, markSessionTurnOpen } from "../lib/session-turn-mark";
import { listSessions, openSession, persistHistory, sessionDir } from "../session";
import { readSessionFlags } from "../session/organize";
import { issueWorkspace, issueWorkspaceStages, type IssueWorkAction, type IssueWorkPorts, type IssueWorkRequest } from "../session/issues/issues-launch";
import { issueBindingFile, issueContextForSession } from "../session/issues/issue-session";
import { acceptIssueTurn, answerIssueQuestion, issueQuestion, issueQuestionsToRestore, issueTurnReceipt, rememberIssueQuestion, settleIssueTurn } from "../session/issues/issue-turn";
import { issueKey, type IssueDetail, type IssueProjectRef, type IssueViewer } from "./issues-contract";

const viewer: IssueViewer = { host: "github.com", login: "reader", nodeId: "user-reader" };
const issue: IssueDetail = {
  ref: { host: "github.com", nodeId: "issue-B", repositoryId: "repo-B", owner: "owner", repo: "B", number: 42,
    url: "https://github.com/owner/B/issues/42" },
  title: "Prepare this issue", body: "Observed behavior of the fixture.", author: "writer", state: "open",
  assignees: [], labels: [], updatedAt: "2026-03-01", createdAt: "2026-03-01",
};
let root: string;
let dataDir: string;
let project: IssueProjectRef;
let ports: IssueWorkPorts;
const run = (action: IssueWorkAction, extra: Partial<IssueWorkRequest> = {}, cwd = project.cwd, custom = ports) =>
  issueWorkspace(action, cwd, viewer.login, { ref: issue.ref, ...extra }, custom);

function service() {
  return createFlowService({ now: () => new Date("2026-03-01T12:00:00Z"),
    tracker: { ...githubAdapter, detect: async () => true, fetchIssue: async () => ({ title: issue.title, body: issue.body }) },
    healthGate: async () => ({ status: "pass", reasons: [] }) });
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-issues-")));
  dataDir = path.join(root, "profile");
  const cwd = path.join(root, "checkout");
  await mkdir(cwd);
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd });
  await mkdir(path.join(cwd, ".metaproject/skills/gdskills/orchestration/flow-orchestrator"), {recursive:true});
  await writeFile(path.join(cwd, ".metaproject/skills/gdskills/orchestration/flow-orchestrator/SKILL.md"), "# Flow coordinator");
  await writeFile(path.join(cwd, ".metaproject/metaproject.json"), JSON.stringify({modules:{tasks:{enabled:true}}}));
  project = { cwd, cloneId: "clone-B", projectId: "project-B", baseBranch: "main" };
  ports = { dataDir, projects: async () => [project], authorized: async () => true, read: async () => ({ viewer, issue }),
    init: async (target, detail) => {
      const { flow, dir, existingCwd } = await service().init({ cwd: target.cwd, title: detail.title,
        issue: detail.ref.url, baseBranch: target.baseBranch });
      return { cloneId: target.cloneId, cwd: existingCwd ?? target.cwd, id: flow.id, flowDir: path.basename(dir),
        status: flow.status, baseBranch: target.baseBranch };
    } };
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

test("AC7 foreign checkout, absent target, explicit choice and same issue number in two repositories", async () => {
  expect((await run("open-session", {}, root)).problem?.code).toBe("project_required");
  expect(listSessions(root, dataDir)).toHaveLength(0);
  const other = { ...project, projectId: "second", cwd: root, cloneId: "clone-A" };
  expect((await run("workspace", {}, root, { ...ports, projects: async () => [] })).projects).toEqual([]);
  expect((await run("open-session", {}, root, { ...ports, projects: async () => [other, project] })).problem?.code).toBe("project_ambiguous");
  expect((await run("open-session", {selectedCwd:project.cwd}, root)).session).toBeUndefined();
  expect((await run("open-session", {selectedCwd:project.cwd})).session?.project).toEqual(project);
  const ref = { ...issue.ref, nodeId:"issue-A", repositoryId:"repo-A", repo:"A", url:"https://github.com/owner/A/issues/42" };
  expect(issueKey(ref)).not.toBe(issueKey(issue.ref));
  expect(issueBindingFile(viewer, other, ref, dataDir)).not.toBe(issueBindingFile(viewer, project, issue.ref, dataDir));
});

test("AC8 requesting preparation from an existing discussion preserves its session, transcript and recorded model", async () => {
  const opened = await run("open-session");
  const id = opened.session!.sessionId;
  const { handle } = openSession({ cwd: project.cwd, resumeId:id, dataDir });
  persistHistory(handle, [{ role:"user", content:"Keep the imported assets available offline." }], {provider:"fake",model:"chosen-model"});
  const prepared = await run("prepare-flow");
  expect(prepared.session?.sessionId).toBe(id);
  expect((await run("open-session")).session?.sessionId).toBe(id);
  expect(listSessions(project.cwd,dataDir)).toHaveLength(1);
  const resumed = openSession({cwd:project.cwd, dataDir, resumeId:id});
  expect(resumed.handle.summary.model).toBe("chosen-model");
  expect(resumed.history.some(m => m.content === "Keep the imported assets available offline.")).toBe(true);
  expect(readSessionFlags(handle.dir).flow).toBe(prepared.launch!.flow!.flowDir);
  const mismatch = await run("workspace", {}, project.cwd, { ...ports, authorized: async () => false });
  expect(mismatch.problem?.code).toBe("account_mismatch");
  expect(mismatch.session).toBeUndefined();
});

test("AC9 one action initializes verified issue source and base and supplies a prepare-only ordinary session turn", async () => {
  const result = await run("prepare-flow", {baseBranch:"release/1"});
  const ref = result.launch!.flow!;
  const stored = await readFlow(ref.cwd, ref.flowDir);
  expect(stored.source.ref).toBe(issue.ref.url);
  expect(stored.baseBranch).toBe("release/1");
  expect(stored.status).toBe("initializing");
  expect(await readFile(path.join(flowsRoot(ref.cwd), ref.flowDir, "context.md"), "utf8")).toContain(issue.body);
  expect(result.initialTurn?.text).toContain("prepare-only");
  const issueRequest = JSON.stringify({ ref: issue.ref });
  expect(result.initialTurn?.text).toContain(`keryx issues detail --login 'reader' --request '${issueRequest}' --json`);
  expect(result.initialTurn?.text).toContain(`keryx issues comments --login 'reader' --request '${issueRequest}' --json`);
  const dir = sessionDir(project.cwd, result.session!.sessionId, dataDir);
  expect(acceptIssueTurn(dir, issueContextForSession(dir,dataDir), result.initialTurn!.launchId, result.initialTurn!.text)).toBe(true);
  expect(issueTurnReceipt(dir, issueContextForSession(dir, dataDir)!)?.prompt).toBe(result.initialTurn!.text);
});

test("AC10 a durable coordinator question survives reconnect and its answer is reusable until its source changes", async () => {
  const result = await run("prepare-flow");
  const dir = sessionDir(project.cwd, result.session!.sessionId, dataDir);
  const bound = issueContextForSession(dir,dataDir)!;
  acceptIssueTurn(dir, bound, result.initialTurn!.launchId, result.initialTurn!.text);
  const ask = { question:"Should offline data be kept?", options:[{ id:"yes",label:"Yes",description:"Retain data" }], allowFreeform:true };
  const q = rememberIssueQuestion(dir, bound, ask);
  expect((await run("workspace")).question).toEqual({id:q.id, sessionId:result.session!.sessionId});
  answerIssueQuestion(dir, q, "yes");
  const other = rememberIssueQuestion(dir, bound, { ...ask, question: "Should an unrelated artifact be kept?" });
  answerIssueQuestion(dir, other, "no");
  expect(rememberIssueQuestion(dir, bound, ask).answer).toBe("yes");
  expect((await run("workspace")).question).toBeUndefined();
  expect(rememberIssueQuestion(dir, { ...bound,updatedAt:"2026-03-02" }, ask).answer).toBeUndefined();
});

test("AC10 cold ACP restores outstanding questions through an admitted prompt and continues the same conversation once", async () => {
  const work = await run("prepare-flow");
  const { launchId, text } = work.initialTurn!;
  const id = work.session!.sessionId;
  const dir = sessionDir(project.cwd, id, dataDir);
  const opts = { clientCapabilities:{ _meta:{keryx:{askUser:true}} }, serverOptions:{dataDir} };
  const options = [{ id:"yes",label:"Yes",description:"Include it" },{ id:"no",label:"No",description:"Leave it out" }];
  const askDate = {question:"Should dates be UTC?", options};
  const askAudience = {question:"Should contractors see the preview?", options};
  const old = shellHarness({ ...opts, rounds:[toolRound("q-date","ask_user",askDate),textRound("waiting")] });
  try {
    await old.initialize();
    const load = old.request("session/load",{cwd:project.cwd, sessionId:id, mcpServers:[]});
    await old.waitFor(f => f.id === load);
    old.request("session/prompt",{sessionId:id,prompt:[{type:"text",text}],_meta:{keryx:{issueLaunchId:launchId}}});
    await old.waitFor(f => f.method === "_keryx/ask_user");
    // A second worker asks while the coordinator's first dialog is still outstanding.
    rememberIssueQuestion(dir, issueContextForSession(dir,dataDir)!, askAudience);
  } finally { await old.end(); }
  settleIssueTurn(dir);
  const resumed = shellHarness({ ...opts, storedMode:"ask",
    rounds:[toolRound("work","shell_exec",{command:"touch coordinator-fixture"}),textRound("I will apply both decisions.")] });
  try {
    await resumed.initialize();
    const load = () => resumed.request("session/load",{cwd:project.cwd, sessionId:id, mcpServers:[]});
    const firstLoad = load();
    expect((await resumed.waitFor(f => f.id === firstLoad)).result?.["_meta"]).toEqual({keryx:{pendingIssueQuestions:true}});
    expect(resumed.frames.filter(f => f.method === "_keryx/ask_user")).toHaveLength(0);
    const params = {sessionId:id,prompt:[{type:"text",text:"Resume the pending issue questions."}],_meta:{keryx:{resumeIssueQuestions:true}}};
    const turn = resumed.request("session/prompt",params);
    const first = await resumed.waitFor(f => f.method === "_keryx/ask_user");
    expect(first.params).toMatchObject({question:askDate.question});
    resumed.respond(first.id,{result:{outcome:"answered",answers:["Yes"]}});
    const next = await resumed.waitFor(f => f.method === "_keryx/ask_user" && f.id !== first.id);
    expect(next.params).toMatchObject({question:askAudience.question});
    resumed.respond(next.id,{result:{outcome:"answered",answers:["No"]}});
    const working = await resumed.waitFor(f => f.method === "session/request_permission");
    expect((await run("workspace")).launch?.stage).toBe("preparing");
    resumed.respond(working.id,{result:{outcome:{outcome:"selected",optionId:"allow_once"}}});
    expect((await resumed.waitFor(f => f.id === turn)).result?.["stopReason"]).toBe("end_turn");
    // The connection continues holding its lease after the model turn finished.
    expect((await run("workspace")).launch?.stage).toBe("resume_required");
    const replay = resumed.request("session/prompt",params);
    await resumed.waitFor(f => f.id === replay);
    const reopened = load();
    expect((await resumed.waitFor(f => f.id === reopened)).result?.["_meta"]).toEqual({keryx:{pendingIssuePreparation:true}});
    const handoffs = openSession({cwd:project.cwd,dataDir,resumeId:id}).history.filter(m => m.role === "user" && m.content.includes("keryx:issue-questions/"));
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0]?.content).toContain(askAudience.question);
    expect(handoffs[0]?.content).toContain(askDate.question);
    expect((await run("workspace")).question).toBeUndefined();
  } finally { await resumed.end(); }
}, 15_000);

test("interrupted issue preparation offers an explicit resume and asks for fresh approval", async () => {
  const work = await run("prepare-flow");
  const first = work.initialTurn!;
  const sessionId = work.session!.sessionId;
  const opts = { storedMode: "ask" as const, clientCapabilities:{ _meta:{keryx:{askUser:true}} }, serverOptions:{dataDir} };
  const old = shellHarness({ ...opts, rounds:[toolRound("old", "shell_exec", {command:"touch interrupted-fixture"}), textRound("Prepared.")] });
  const prompt = [{type:"text", text:first.text}];
  const load = {cwd:project.cwd, sessionId, mcpServers:[]};
  try {
    await old.initialize();
    const opened = old.request("session/load", load);
    expect((await old.waitFor(f => f.id === opened)).result?.["_meta"]).toBeUndefined();
    old.request("session/prompt", {sessionId, prompt, _meta:{keryx:{issueLaunchId:first.launchId}}});
    await old.waitFor(f => f.method === "session/request_permission");
  } finally { await old.end(); }
  await expect(readFile(path.join(project.cwd, "interrupted-fixture"))).rejects.toThrow("ENOENT");

  const resumed = shellHarness({ ...opts, rounds:[
    toolRound("fresh", "shell_exec", {command:"touch interrupted-fixture"}), textRound("Rejected."),
    toolRound("retry", "shell_exec", {command:"touch interrupted-fixture"}), textRound("Prepared."),
  ] });
  try {
    await resumed.initialize();
    const opened = resumed.request("session/load", load);
    expect((await resumed.waitFor(f => f.id === opened)).result?.["_meta"]).toEqual({keryx:{pendingIssuePreparation:true}});
    expect(resumed.frames.some(f => f.method === "session/request_permission")).toBe(false);
    const continuation = {sessionId, prompt: [{type:"text", text:"Resume Flow preparation."}], _meta:{keryx:{resumeIssuePreparation:true}}};
    const turn = resumed.request("session/prompt", continuation);
    const permission = await resumed.waitFor(f => f.method === "session/request_permission");
    expect(permission.params).toMatchObject({sessionId});
    const duplicate = resumed.request("session/prompt", continuation);
    expect((await resumed.waitFor(f => f.id === duplicate)).error).toBeDefined();

    const fixture = path.join(root, "contending-acp-fixture.json");
    await writeFile(fixture, JSON.stringify({ turns: [textRound("No turn should start.")] }));
    const other = new AcpProcessClient({ fixture, cwd: project.cwd, dataDir, homeRoot: root, extraArgs: ["--profile", "shell"] });
    try {
      const initialized = other.request("initialize", {
        protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: opts.clientCapabilities, clientInfo: { name: "fixture", version: "1" },
      });
      expect((await other.waitFor(f => f.id === initialized, "initialize", 5_000)).error).toBeUndefined();
      const contending = other.request("session/load", load);
      expect((await other.waitFor(f => f.id === contending, "a leased session refusal", 5_000)).error?.message).toContain("is open in");
    } finally { await other.end(); }

    resumed.respond(permission.id, {result:{outcome:{outcome:"selected",optionId:"reject_once"}}});
    expect((await resumed.waitFor(f => f.id === turn)).result).toMatchObject({ stopReason: "end_turn", _meta: { keryx: { pendingIssuePreparation: true } } });
    await expect(readFile(path.join(project.cwd, "interrupted-fixture"))).rejects.toThrow("ENOENT");
    expect(resumed.frames.filter(f => f.method === "session/request_permission")).toHaveLength(1);

    const retry = resumed.request("session/prompt", continuation);
    const nextPermission = await resumed.waitFor(f => f.method === "session/request_permission" && f.id !== permission.id);
    const flow = work.launch!.flow!;
    const dir = path.join(flowsRoot(flow.cwd), flow.flowDir);
    await writeFile(path.join(dir, "plan.md"), "# Plan\nImplement the confirmed change.\n");
    await writeFile(path.join(dir, "acceptance-criteria.md"), "- AC1: Verify the confirmed change.\n");
    await service().taskAdd({ cwd: flow.cwd, id: flow.id, title: "Implement the confirmed change." });
    resumed.respond(nextPermission.id, {result:{outcome:{outcome:"selected",optionId:"allow_once"}}});
    expect((await resumed.waitFor(f => f.id === retry)).result).toMatchObject({ stopReason: "end_turn", _meta: { keryx: { pendingIssuePreparation: false } } });
    expect((await run("workspace")).launch?.stage).toBe("prepared");
    const reopened = resumed.request("session/load", load);
    expect((await resumed.waitFor(f => f.id === reopened)).result?.["_meta"]).toBeUndefined();
    const stale = resumed.request("session/prompt", continuation);
    expect((await resumed.waitFor(f => f.id === stale)).error?.message).toContain("no interrupted Flow preparation");
  } finally { await resumed.end(); }
}, 15_000);

test("AC11 concurrent callers and lost package/turn replies recover the same real session, Flow and first turn", async () => {
  const failAfterInit: IssueWorkPorts = { ...ports, init: async (target, detail) => {
    await ports.init(target, detail); throw new Error("lost reply");
  } };
  await expect(run("prepare-flow", {}, project.cwd, failAfterInit)).rejects.toThrow("lost reply");
  const results = await Promise.all([run("prepare-flow"),run("prepare-flow"),run("open-session")]);
  expect(new Set(results.map(r => r.session?.sessionId)).size).toBe(1);
  const workspace = await run("workspace");
  expect(workspace.flows).toHaveLength(1);
  const dir = sessionDir(project.cwd, workspace.session!.sessionId, dataDir);
  const bound = issueContextForSession(dir,dataDir);
  const first = workspace.initialTurn!;
  const stages = async () => (await issueWorkspaceStages(project.cwd, viewer, [issue.ref], {
    catalog: async () => new Map([[issue.ref.repositoryId, [project]]]), authorized: async () => true, dataDir,
  }))[issueKey(issue.ref)];
  expect((await stages())?.canResumePreparation).toBe(true);
  expect((await run("open-session")).initialTurn).toBeUndefined();
  expect((await run("prepare-flow")).initialTurn).toEqual(first);
  expect(acceptIssueTurn(dir,bound,first.launchId,first.text)).toBe(true);
  expect(acceptIssueTurn(dir,bound,first.launchId,first.text)).toBe(false);
  expect((await run("prepare-flow")).initialTurn).toBeUndefined();
  expect((await run("workspace")).launch?.initialTurn.state).toBe("accepted");
  settleIssueTurn(dir);
  expect((await run("workspace")).problem?.code).toBe("resume_required");
  const receiptFile = path.join(dir, `issue-preparation-turn-${first.launchId}.json`);
  await writeFile(receiptFile,"{");
  expect((await run("workspace")).problem?.code).toBe("launch_outcome_unknown");
  expect((await stages())?.canResumePreparation).toBeUndefined();
  await writeFile(receiptFile,"null");
  expect((await run("prepare-flow")).initialTurn).toBeUndefined();
});

test("flow 565: a closed Flow keeps its number but does not make the issue active", async () => {
  const work = await run("prepare-flow");
  const flow = work.launch!.flow!;
  const file = path.join(flowsRoot(flow.cwd), flow.flowDir, "flow.json");
  const stage = async () => (await issueWorkspaceStages(project.cwd, viewer, [issue.ref], {
    catalog: async () => new Map([[issue.ref.repositoryId, [project]]]), authorized: async () => true, dataDir,
  }))[issueKey(issue.ref)]?.stage;
  expect(await stage()).not.toBe("none");
  const record = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  await writeFile(file, JSON.stringify({ ...record, status: "closed" }));
  expect(await stage()).toBe("none");
  // The package still occupies its number: it is still listed for the issue.
  expect((await run("workspace")).flows.map(f => f.id)).toContain(flow.id);
});

async function closeFlow(flow: { cwd: string; flowDir: string }): Promise<void> {
  const file = path.join(flowsRoot(flow.cwd), flow.flowDir, "flow.json");
  await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, "utf8")), status: "closed" }));
}

test("flow 565: Create Flow on an issue whose only Flow is closed makes a new one in the same discussion", async () => {
  const stage = async () => (await issueWorkspaceStages(project.cwd, viewer, [issue.ref], {
    catalog: async () => new Map([[issue.ref.repositoryId, [project]]]), authorized: async () => true, dataDir,
  }))[issueKey(issue.ref)]?.stage;
  const first = await run("prepare-flow");
  const old = first.launch!.flow!;
  const dir = sessionDir(project.cwd, first.session!.sessionId, dataDir);
  // The first preparation ran and left a question open: neither may hold back the new Flow.
  expect(acceptIssueTurn(dir, issueContextForSession(dir, dataDir), first.initialTurn!.launchId, first.initialTurn!.text)).toBe(true);
  rememberIssueQuestion(dir, issueContextForSession(dir, dataDir)!, { question: "Still wanted?", options: [{ id: "yes", label: "Yes", description: "Keep" }], allowFreeform: true });
  expect(await stage()).toBe("needs_answer");
  await closeFlow(old);
  expect(await stage()).toBe("none");

  // Desktop names the session's own Flow when it opens from that session.
  const second = await run("prepare-flow", { flowDir: old.flowDir });
  const fresh = second.launch!.flow!;
  expect(second.problem).toBeUndefined();
  expect(fresh.flowDir).not.toBe(old.flowDir);
  expect((await readFlow(fresh.cwd, fresh.flowDir)).status).toBe("initializing");
  expect((await readFlow(old.cwd, old.flowDir)).status).toBe("closed");
  expect(second.session?.sessionId).toBe(first.session!.sessionId);
  expect(readSessionFlags(dir).flow).toBe(fresh.flowDir);
  // The new preparation turn is unsent, names the new Flow and is accepted once.
  expect(second.question).toBeUndefined();
  expect(second.initialTurn?.launchId).not.toBe(first.initialTurn!.launchId);
  expect(second.initialTurn?.text).toContain(fresh.flowDir);
  expect(acceptIssueTurn(dir, issueContextForSession(dir, dataDir), second.initialTurn!.launchId, second.initialTurn!.text)).toBe(true);
  expect(await stage()).not.toBe("none");
  // Pressing it again keeps the live Flow.
  expect((await run("prepare-flow")).launch?.flow?.flowDir).toBe(fresh.flowDir);

  await closeFlow(fresh);
  expect(await stage()).toBe("none");
  const third = await run("prepare-flow");
  expect([old.flowDir, fresh.flowDir]).not.toContain(third.launch!.flow!.flowDir);
});

/** An issue whose first Flow is bound to a discussion, ready for its first preparation turn. */
async function firstLaunch() {
  const work = await run("prepare-flow");
  const sessionId = work.session!.sessionId;
  const dir = sessionDir(project.cwd, sessionId, dataDir);
  return { flow: work.launch!.flow!, turn: work.initialTurn!, sessionId, dir, bound: () => issueContextForSession(dir, dataDir)! };
}

const yesNo = [{ id: "yes", label: "Yes", description: "Do it" }, { id: "no", label: "No", description: "Leave it" }];
const acpOptions = () => ({ clientCapabilities: { _meta: { keryx: { askUser: true } } }, serverOptions: { dataDir } });
const preparationTurn = (sessionId: string, turn: { launchId: string; text: string }) =>
  ({ sessionId, prompt: [{ type: "text", text: turn.text }], _meta: { keryx: { issueLaunchId: turn.launchId } } });
const resumeQuestions = (sessionId: string) =>
  ({ sessionId, prompt: [{ type: "text", text: "Resume the pending issue questions." }], _meta: { keryx: { resumeIssueQuestions: true } } });

async function loadIssueSession(h: ReturnType<typeof shellHarness>, sessionId: string) {
  await h.initialize();
  const load = h.request("session/load", { cwd: project.cwd, sessionId, mcpServers: [] });
  const reply = await h.waitFor(f => f.id === load);
  expect(reply.error).toBeUndefined();
  return reply.result?.["_meta"];
}

test("flow 565: Create Flow while the closed Flow's turn still runs is refused with nothing changed, and works once the turn ends", async () => {
  const { flow, turn, sessionId, bound } = await firstLaunch();
  const h = shellHarness({ ...acpOptions(), storedMode: "ask",
    rounds: [toolRound("old", "shell_exec", { command: "touch old-turn" }), textRound("Old turn done."), textRound("New Flow prepared.")] });
  try {
    await loadIssueSession(h, sessionId);
    const old = h.request("session/prompt", preparationTurn(sessionId, turn));
    const permission = await h.waitFor(f => f.method === "session/request_permission");
    await closeFlow(flow);
    const refused = await run("prepare-flow", { flowDir: flow.flowDir });
    expect(refused.problem).toEqual({ code: "session_leased",
      message: "A turn is still running in this issue's discussion. Wait for it to finish or stop it, then create the Flow again." });
    expect(refused.initialTurn).toBeUndefined();
    expect(bound().launch).toMatchObject({ launchId: turn.launchId, flow: { flowDir: flow.flowDir } });
    expect((await run("workspace")).flows.map(f => f.flowDir)).toEqual([flow.flowDir]);

    h.respond(permission.id, { result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
    await h.waitFor(f => f.id === old);
    const second = await run("prepare-flow", { flowDir: flow.flowDir });
    expect(second.problem).toBeUndefined();
    const next = h.request("session/prompt", preparationTurn(sessionId, second.initialTurn!));
    expect((await h.waitFor(f => f.id === next)).result?.["stopReason"]).toBe("end_turn");
    expect((await run("workspace")).launch?.initialTurn.state).toBe("accepted");
  } finally { await h.end(); }
}, 15_000);

test("flow 565: a turn that starts while the new Flow is being made leaves the discussion on the old launch, and a retry reuses that Flow", async () => {
  const { flow, turn, dir, bound } = await firstLaunch();
  await closeFlow(flow);
  const refused = await run("prepare-flow", {}, project.cwd, { ...ports, init: async (target, detail) => {
    const made = await ports.init(target, detail);
    markSessionTurnOpen(dir);
    return made;
  } });
  expect(refused.problem?.code).toBe("session_leased");
  expect(bound().launch.launchId).toBe(turn.launchId);
  clearSessionTurnOpen(dir);
  const second = await run("prepare-flow");
  expect(second.problem).toBeUndefined();
  expect(second.flows).toHaveLength(2);
  expect(second.launch?.flow?.flowDir).not.toBe(flow.flowDir);
});

test("flow 565: what the old turn writes after the hand-over (question, answer, settle) neither blocks nor changes the new launch", async () => {
  const { flow, turn, sessionId, dir, bound } = await firstLaunch();
  const h = shellHarness({ ...acpOptions(), storedMode: "ask", rounds: [
    toolRound("old", "shell_exec", { command: "touch old-turn" }),
    toolRound("late", "ask_user", { question: "Question of the closed Flow?", options: yesNo }),
    textRound("Old turn done."), textRound("New Flow prepared.")] });
  try {
    await loadIssueSession(h, sessionId);
    const old = h.request("session/prompt", preparationTurn(sessionId, turn));
    const permission = await h.waitFor(f => f.method === "session/request_permission");
    await closeFlow(flow);
    // The mark is best-effort: without it the hand-over is not held back, and the records alone must keep the launches apart.
    await rm(path.join(dir, SESSION_TURN_MARK_FILE));
    const second = await run("prepare-flow", { flowDir: flow.flowDir });
    expect(second.initialTurn?.launchId).not.toBe(turn.launchId);

    h.respond(permission.id, { result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
    const asked = await h.waitFor(f => f.method === "_keryx/ask_user");
    expect(issueQuestionsToRestore(dir)).toEqual([]);
    expect(issueQuestion(dir, bound())).toBeUndefined();
    h.respond(asked.id, { result: { outcome: "answered", answers: ["Yes"] } });
    expect((await h.waitFor(f => f.id === old)).result?.["stopReason"]).toBe("end_turn");
    expect(issueQuestionsToRestore(dir)).toEqual([]);
    expect(issueTurnReceipt(dir, bound())).toBeUndefined();
    const again = await run("prepare-flow");
    expect(again.problem).toBeUndefined();
    expect(again.initialTurn).toEqual(second.initialTurn);

    const next = h.request("session/prompt", preparationTurn(sessionId, second.initialTurn!));
    expect((await h.waitFor(f => f.id === next)).error).toBeUndefined();
    expect(issueTurnReceipt(dir, bound())).toMatchObject({ launchId: second.initialTurn!.launchId, settled: true });
  } finally { await h.end(); }
}, 15_000);

for (const acceptedBefore of [true, false]) {
  test(`flow 565: the old launch's turn, ${acceptedBefore ? "accepted before" : "unsent at"} the hand-over, is refused after it and its receipt leaves the new launch alone`, async () => {
    const { flow, turn, dir, bound } = await firstLaunch();
    // The server reads the binding, then waits for its MCP servers, then accepts with what it read.
    const stale = bound();
    if (acceptedBefore) expect(acceptIssueTurn(dir, stale, turn.launchId, turn.text)).toBe(true);
    await closeFlow(flow);
    const second = await run("prepare-flow");
    const fresh = second.initialTurn!;
    expect(second.problem).toBeUndefined();
    expect(() => acceptIssueTurn(dir, stale, turn.launchId, turn.text)).toThrow("Refresh the issue");
    // One that passed that check a moment before the hand-over and writes after it.
    await writeFile(path.join(dir, `issue-preparation-turn-${turn.launchId}.json`), JSON.stringify({ launchId: turn.launchId, turnId: "late", prompt: turn.text }));
    expect((await run("prepare-flow")).initialTurn).toEqual(fresh);
    expect(acceptIssueTurn(dir, bound(), fresh.launchId, fresh.text)).toBe(true);
    expect(acceptIssueTurn(dir, bound(), fresh.launchId, fresh.text)).toBe(false);
    // The activity still names the old launch: its turn settles late.
    await writeFile(path.join(dir, "issue-activity.json"), JSON.stringify({ launchId: turn.launchId, generation: "old", leaseKey: "old", running: true }));
    settleIssueTurn(dir);
    expect(issueTurnReceipt(dir, bound())?.settled).toBeUndefined();
    expect(issueTurnReceipt(dir, stale)).toMatchObject({ launchId: turn.launchId, settled: true });
  });
}

test("flow 565: a delivered answer stays in the session record, an undelivered one is not sent into the new preparation", async () => {
  const { flow, turn, sessionId, dir, bound } = await firstLaunch();
  acceptIssueTurn(dir, bound(), turn.launchId, turn.text);
  const ask = (question: string) => rememberIssueQuestion(dir, bound(), { question, options: yesNo });
  const delivered = ask("Delivered?");
  const undelivered = ask("Undelivered?");
  ask("Unanswered?");
  answerIssueQuestion(dir, delivered, "yes");
  answerIssueQuestion(dir, undelivered, "no", true);
  expect(issueQuestionsToRestore(dir).map(q => q.request.question)).toEqual(["Undelivered?", "Unanswered?"]);
  await closeFlow(flow);
  const second = await run("prepare-flow");
  expect(second.question).toBeUndefined();
  expect(issueQuestionsToRestore(dir)).toEqual([]);
  const record = JSON.parse(await readFile(path.join(dir, "issue-questions.json"), "utf8")) as Array<{ id: string; answer?: string }>;
  expect(record.find(q => q.id === delivered.id)?.answer).toBe("yes");

  const h = shellHarness({ ...acpOptions(), rounds: [textRound("New Flow prepared.")] });
  try {
    expect(await loadIssueSession(h, sessionId)).toBeUndefined();
    const resume = h.request("session/prompt", resumeQuestions(sessionId));
    await h.waitFor(f => f.id === resume);
    const next = h.request("session/prompt", preparationTurn(sessionId, second.initialTurn!));
    expect((await h.waitFor(f => f.id === next)).error).toBeUndefined();
    const sent = openSession({ cwd: project.cwd, dataDir, resumeId: sessionId }).history.filter(m => m.role === "user");
    expect(sent.some(m => m.content.includes("Undelivered?"))).toBe(false);
    expect(sent.some(m => m.content.includes(second.launch!.flow!.flowDir))).toBe(true);
  } finally { await h.end(); }
}, 15_000);

test("flow 565: an answer given in a recovery dialog that outlived its Flow is refused, not sent into the new preparation", async () => {
  const { flow, turn, sessionId, dir, bound } = await firstLaunch();
  acceptIssueTurn(dir, bound(), turn.launchId, turn.text);
  rememberIssueQuestion(dir, bound(), { question: "Question of the closed Flow?", options: yesNo });
  const h = shellHarness({ ...acpOptions(), rounds: [textRound("Must not run.")] });
  try {
    expect(await loadIssueSession(h, sessionId)).toEqual({ keryx: { pendingIssueQuestions: true } });
    const resume = h.request("session/prompt", resumeQuestions(sessionId));
    const asked = await h.waitFor(f => f.method === "_keryx/ask_user");
    await closeFlow(flow);
    expect((await run("prepare-flow")).problem).toBeUndefined();
    h.respond(asked.id, { result: { outcome: "answered", answers: ["Yes"] } });
    expect((await h.waitFor(f => f.id === resume)).error?.message).toContain("The Flow this question belonged to was replaced");
    expect(openSession({ cwd: project.cwd, dataDir, resumeId: sessionId }).history.some(m => m.content.includes("saved answers"))).toBe(false);
    expect(issueQuestionsToRestore(dir)).toEqual([]);
  } finally { await h.end(); }
}, 15_000);

test("flow 565: records of an earlier version work for an open Flow and do not reach the one that replaces it", async () => {
  const { flow, turn, dir, bound } = await firstLaunch();
  const legacyReceipt = path.join(dir, "issue-preparation-turn.json");
  await writeFile(legacyReceipt, JSON.stringify({ launchId: turn.launchId, turnId: "earlier", prompt: turn.text }));
  const request = { question: "Asked by an earlier version?", options: yesNo };
  await writeFile(path.join(dir, "issue-questions.json"), JSON.stringify([{ id: "earlier-question", request }]));
  expect(acceptIssueTurn(dir, bound(), turn.launchId, turn.text)).toBe(false);
  const open = await run("workspace");
  expect(open.launch?.initialTurn).toMatchObject({ state: "accepted", turnId: "earlier" });
  expect(open.question?.id).toBe("earlier-question");
  answerIssueQuestion(dir, issueQuestionsToRestore(dir)[0]!, "yes", true);
  expect(issueQuestionsToRestore(dir)).toMatchObject([{ id: "earlier-question", answer: "yes" }]);

  // An unreadable receipt of the first launch leaves only that launch's outcome unknown.
  await writeFile(legacyReceipt, "{");
  expect((await run("workspace")).problem?.code).toBe("launch_outcome_unknown");
  await closeFlow(flow);
  const second = await run("prepare-flow");
  expect(second.problem).toBeUndefined();
  expect(issueQuestionsToRestore(dir)).toEqual([]);
  expect(acceptIssueTurn(dir, bound(), second.initialTurn!.launchId, second.initialTurn!.text)).toBe(true);
});

test("flow 565: the binding takes the source URL of the Flow it is bound to, also after the repository was renamed", async () => {
  const renamed: IssueDetail = { ...issue, ref: { ...issue.ref, repo: "Renamed", url: "https://github.com/owner/Renamed/issues/42" } };
  const { flow } = await firstLaunch();
  const other = await service().init({ cwd: project.cwd, issue: issue.ref.url, separateIssueFlow: true });
  await closeFlow(flow);
  const after = { ...ports, read: async () => ({ viewer, issue: renamed }) };
  const second = await run("prepare-flow", {}, project.cwd, after);
  expect(second.problem).toBeUndefined();
  expect(second.launch?.flow?.id).toBe(other.flow.id);
  expect(second.initialTurn).toBeDefined();
  expect((await run("workspace", {}, project.cwd, after)).problem).toBeUndefined();
  // A Flow made after the rename names the new URL.
  await closeFlow({ cwd: project.cwd, flowDir: path.basename(other.dir) });
  const third = await run("prepare-flow", {}, project.cwd, after);
  expect(third.problem).toBeUndefined();
  expect((await readFlow(project.cwd, third.launch!.flow!.flowDir)).source.ref).toBe(renamed.ref.url);
});

test("flow 565: a closed Flow is not picked while another is live, and is refused when named", async () => {
  const first = await service().init({ cwd: project.cwd, issue: issue.ref.url });
  const second = await service().init({ cwd: project.cwd, issue: issue.ref.url, separateIssueFlow: true });
  await closeFlow({ cwd: project.cwd, flowDir: path.basename(first.dir) });
  expect((await service().init({ cwd: project.cwd, issue: issue.ref.url })).flow.id).toBe(second.flow.id);
  const refused = await run("prepare-flow", { flowDir: path.basename(first.dir) });
  expect(refused.problem?.code).toBe("flow_choice_required");
  expect(refused.problem?.message).toContain("closed");
  expect((await run("prepare-flow")).launch?.flow?.id).toBe(second.flow.id);
});

test("AC11 Shell and Desktop race to initialize an issue in separate worktrees of one clone", async () => {
  const git = (args: string[]) => execFileSync("git", args, { cwd:project.cwd, stdio:"pipe" });
  git(["-c","user.name=fixture","-c","user.email=fixture@example.invalid","commit","-q","--allow-empty","-m","fixture"]);
  const sibling = path.join(root, "sibling");
  git(["worktree","add","--detach",sibling,"HEAD"]);
  const both = await Promise.all([project.cwd, sibling].map(cwd =>
    service().init({ cwd, issue:issue.ref.url, title:issue.title })));
  expect(new Set(both.map(entry => entry.flow.id)).size).toBe(1);
  expect(both.filter(entry => entry.existingCwd !== undefined)).toHaveLength(1);
});

test("AC11 shell-profile ACP accepts exactly one keyed preparation turn and replays its real session", async () => {
  const workspace = await run("prepare-flow");
  const first = workspace.initialTurn!;
  const sessionId = workspace.session!.sessionId;
  const h = shellHarness({ rounds: [textRound("Preparing the project.")],
    clientCapabilities: { _meta: { keryx: { askUser: true } } }, serverOptions: { dataDir } });
  try {
    await h.initialize();
    const load = h.request("session/load", { cwd:project.cwd, sessionId, mcpServers:[] });
    expect((await h.waitFor(frame => frame.id === load)).error).toBeUndefined();
    const params = { sessionId, prompt:[{type:"text",text:first.text}], _meta:{keryx:{issueLaunchId:first.launchId}} };
    for (let i = 0; i < 2; i++) {
      const id = h.request("session/prompt",params);
      expect((await h.waitFor(frame => frame.id === id)).result?.["stopReason"]).toBe("end_turn");
    }
    const reopened = openSession({cwd:project.cwd, dataDir, resumeId:sessionId});
    expect(reopened.history.filter(row => row.role === "user" && row.content.includes(first.text))).toHaveLength(1);
    expect(reopened.history.some(row => row.content.includes("external content") && row.content.includes(issue.body))).toBe(true);
  } finally { await h.end(); }
});

test("AC12 discover legacy CLI packages, require a choice for ambiguous packages, and diagnose missing capabilities", async () => {
  const first = await service().init({ cwd:project.cwd, issue:issue.ref.url });
  const second = await service().init({ cwd:project.cwd, issue:issue.ref.url, separateIssueFlow:true });
  expect(first.flow.id).not.toBe(second.flow.id);
  const choice = await run("prepare-flow");
  expect(choice.problem?.code).toBe("flow_choice_required");
  expect(choice.flows.map(f => f.flowDir)).toContain(path.basename(first.dir));
  expect(choice.flows.every(f => f.cwd===project.cwd && f.status==="initializing")).toBe(true);
  expect((await run("prepare-flow", {flowDir:path.basename(second.dir)})).launch?.flow?.id).toBe(second.flow.id);
  await rm(path.join(project.cwd,".metaproject/skills/gdskills/orchestration/flow-orchestrator/SKILL.md"));
  expect((await run("prepare-flow")).problem?.code).toBe("capability_missing");
  await writeFile(path.join(project.cwd,".metaproject/metaproject.json"),"{}");
  expect((await run("prepare-flow")).problem?.code).toBe("tasks_module_unavailable");
  expect((await run("open-session")).session).toBeDefined();
});

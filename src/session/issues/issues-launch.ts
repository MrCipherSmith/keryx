import { randomUUID } from "node:crypto";
import { canonicalPath } from "../../lib/clone-scope";
import { assertGitRevision } from "../../lib/git-revision";
import { sessionTurnOpen } from "../../lib/session-turn-mark";
import { findIssueFlows, issueSourceUrl, isTerminalFlowStatus, readFlow } from "../../flow/service";
import { sessionDir } from "../index";
import { setSessionFlags } from "../organize";
import { prepareAvailable, artifactsPrepared, projectIsAuthorized, issueCheckoutCatalog, issueCheckouts, selectIssueCheckout } from "../../integrations/issues/service";
import { issueBindingFile, privateJson, saveBinding, withIssueBinding, type BoundIssue } from "./issue-session";
import { issuePreparationPrompt, issueQuestion, issueTurnReceipt, issueTurnWorking } from "./issue-turn";
import { issueKey, type IssueWorkspace, type IssueRef, type IssueViewer, type IssueDetail, type IssueFlowRef,
  type IssueProjectRef, type IssueLocalStage } from "../../integrations/issue-context/service";

export type IssueWorkAction = "workspace" | "open-session" | "prepare-flow";
export interface IssueWorkRequest { ref: IssueRef; selectedCwd?: string; flowDir?: string; baseBranch?: string }
export interface IssueWorkPorts {
  read: (cwd: string, login: string, issue: IssueRef) => Promise<{ viewer: IssueViewer; issue: IssueDetail }>;
  init: (project: IssueProjectRef, issue: IssueDetail) => Promise<IssueFlowRef>;
  projects?: typeof issueCheckouts;
  authorized?: (project: IssueProjectRef, viewer: IssueViewer) => Promise<boolean>;
  dataDir?: string;
}

type Located = Awaited<ReturnType<typeof findIssueFlows>>[number];
function flowRef(project: IssueProjectRef, located: Located): IssueFlowRef {
  const { flow, dir, cwd } = located;
  return { id: flow.id, flowDir: dir, cwd, cloneId: project.cloneId, status: flow.status,
    ...(flow.baseBranch ? { baseBranch: flow.baseBranch } : {}) };
}

async function hydrate(result: IssueWorkspace, bound: BoundIssue, dataDir?: string): Promise<IssueWorkspace> {
  const launch = { ...bound.launch };
  result.launch = launch;
  if (!launch.sessionId || launch.stage === "registered") return result;
  result.session = { sessionId: launch.sessionId, profile: "shell", viewer: result.viewer, issue: result.issue, project: launch.project,
    ...(launch.flow ? { flow: launch.flow } : {}) };
  if (!launch.flow) return result;
  const dir = sessionDir(launch.project.cwd, launch.sessionId, dataDir);
  const packageState = await readFlow(launch.flow.cwd, launch.flow.flowDir).catch(() => undefined);
  const source = packageState?.source;
  if (packageState?.id !== launch.flow.id || source?.type !== "github-issue" ||
      issueSourceUrl(source.ref ?? "") !== issueSourceUrl(bound.flowSourceUrl ?? launch.issue.url)) {
    launch.stage = "resume_required";
    result.problem = { code: "resume_required", message: "Restore the linked Flow package before continuing preparation." };
    return result;
  }
  launch.flow = { ...launch.flow, status: packageState.status };
  result.session.flow = launch.flow;
  const question = issueQuestion(dir, bound);
  const receipt = issueTurnReceipt(dir, bound);
  if ((receipt && receipt.launchId !== launch.launchId) || (!receipt && launch.initialTurn.state !== "unsent")) {
    launch.stage = "launch_outcome_unknown";
    result.problem = { code: "launch_outcome_unknown", message: "Inspect the linked session before resuming preparation." };
  } else if (receipt) {
    launch.initialTurn = { state: "accepted", key: launch.launchId, turnId: receipt.turnId };
    if (question && question.answer === undefined) {
      launch.stage = "awaiting_answer";
      result.question = { id: question.id, sessionId: launch.sessionId };
    } else if (launch.flow.status !== "initializing" || await artifactsPrepared(launch.flow)) launch.stage = "prepared";
    else {
      launch.stage = issueTurnWorking(dir, bound, dataDir) ? "preparing" : "resume_required";
      if (launch.stage === "resume_required") result.problem = { code: "resume_required", message: "Open the linked session to continue from its saved work." };
    }
  } else if (launch.flow.status !== "initializing" || await artifactsPrepared(launch.flow)) launch.stage = "prepared";
  else result.initialTurn = { launchId: launch.launchId, text: issuePreparationPrompt(bound) };
  return result;
}

/** The read port must authenticate afresh before any viewer-private binding is consulted. */
export async function issueWorkspace(action: IssueWorkAction, cwd: string, login: string, request: IssueWorkRequest,
  ports: IssueWorkPorts): Promise<IssueWorkspace> {
  const { viewer, issue } = await ports.read(cwd, login, request.ref);
  if (viewer.login.toLowerCase() !== login.toLowerCase() || issueKey(issue.ref) !== issueKey(request.ref))
    throw new Error("access: The selected GitHub identity or issue changed. Refresh Issues.");
  const projects = await (ports.projects ?? issueCheckouts)(cwd, issue.ref);
  const root = await canonicalPath(cwd);
  const selected = request.selectedCwd && await canonicalPath(request.selectedCwd);
  const project = selectIssueCheckout(projects, selected);
  const result: IssueWorkspace = { viewer, issue: issue.ref, projects, flows: [] };
  if (!project || (selected && selected !== root) || (action !== "workspace" && project.cwd !== root))
    return { ...result, problem: { code: projects.length > 1 ? "project_ambiguous" : "project_required",
      message: projects.length ? "Open a matching checkout to work on this issue." : "Connect a checkout of this repository to work on this issue." } };
  if (!await (ports.authorized ?? projectIsAuthorized)(project, viewer))
    return { ...result, problem: { code: "account_mismatch", message: "Select the GitHub account connected to this checkout." } };
  result.checkout = project;
  const record = privateJson<BoundIssue>(issueBindingFile(viewer, project, issue.ref, ports.dataDir));
  const source = issueSourceUrl(issue.ref.url)!;
  const urls = new Set([source]);
  const previous = record && issueSourceUrl(record.flowSourceUrl ?? record.launch.issue.url);
  if (previous) urls.add(previous);
  const located = await findIssueFlows(project.cwd, urls);
  result.flows = located.map(f => flowRef(project, f));
  // Flow 565: a closed Flow stays listed but takes no more work, so preparation never binds one.
  const isClosed = (flowDir: string | undefined): boolean => result.flows.some(f => f.flowDir === flowDir && f.status === "closed");
  const live = result.flows.filter(f => f.status !== "closed");
  // A caller may name a closed Flow (Desktop does only for one the user chose); when every Flow of the issue is closed, that asks for a new one.
  const requested = live.length === 0 && isClosed(request.flowDir) ? undefined : request.flowDir;
  const linked = live.find(f => f.flowDir === (requested ?? record?.launch.flow?.flowDir));
  if (action === "workspace") return record ? hydrate(result, record, ports.dataDir) : result;
  if (action === "prepare-flow") {
    const problem = await prepareAvailable(project.cwd);
    if (problem) return { ...result, problem };
    if (isClosed(requested))
      return { ...result, problem: { code: "flow_choice_required", message: "That Flow is closed. Select an open Flow to prepare, or reopen it first." } };
    if ((!linked && requested) || (!linked && live.length > 1))
      return { ...result, problem: { code: "flow_choice_required", message: "Select the existing Flow to prepare." } };
    const target = linked ?? live[0];
    if (target && target.cwd !== project.cwd) return { ...result, problem: { code: "project_required", message: "Open the checkout containing the selected Flow." } };
  }
  return withIssueBinding(viewer, project, issue, ports.dataDir, async (bound, file) => {
    if (action === "prepare-flow") {
      if (bound.launch.project.cwd !== root)
        return { ...await hydrate(result, bound, ports.dataDir), problem: { code: "project_required", message: "Open the checkout containing the linked discussion." } };
      const baseBranch = assertGitRevision(request.baseBranch ?? project.baseBranch);
      if (!baseBranch.trim() || Array.from(baseBranch).some(char => char.charCodeAt(0) <= 32)) throw new Error("Select a valid base branch before preparing the Flow.");
      const boundFlow = isClosed(bound.launch.flow?.flowDir) ? undefined : bound.launch.flow;
      if (requested && boundFlow && boundFlow.flowDir !== requested)
        return { ...result, problem: { code: "flow_choice_required", message: "This discussion already belongs to a different Flow." } };
      // Flow 565: the bound Flow is closed, so the discussion goes on with another one, as a new launch.
      const relaunch = bound.launch.flow !== undefined && !boundFlow;
      const dir = sessionDir(bound.launch.project.cwd, bound.launch.sessionId!, ports.dataDir);
      const turnRunning: IssueWorkspace = { ...result, problem: { code: "session_leased",
        message: "A turn is still running in this issue's discussion. Wait for it to finish or stop it, then create the Flow again." } };
      if (relaunch && sessionTurnOpen(dir)) return turnRunning;
      const ref = linked ?? boundFlow ?? live[0] ?? await ports.init({ ...project, baseBranch }, issue);
      if (!result.flows.some(flow => flow.flowDir === ref.flowDir)) result.flows.push(ref);
      if (ref.cwd !== project.cwd) {
        return { ...result, problem: { code: "project_required", message: "Open the checkout containing the existing Flow." } };
      }
      // Again: a turn may have started while the Flow was made. That Flow is then found and bound by the next attempt.
      if (relaunch && sessionTurnOpen(dir)) return turnRunning;
      if (relaunch) {
        // The session's records name their launch, so saving this binding is what leaves the closed Flow's turn and questions behind.
        const launchId = randomUUID();
        bound.launch.launchId = launchId;
        bound.launch.initialTurn = { key: launchId, state: "unsent" };
        delete bound.flowSourceUrl;
        delete bound.preparationPrompt;
        bound.relaunched = true;
      }
      bound.launch.flow = ref;
      // A Flow found by the issue's URL from before a repository rename still names that URL.
      bound.flowSourceUrl ??= located.find(f => f.dir === ref.flowDir)?.flow.source.ref ?? issue.ref.url;
      bound.preparationPrompt ??= issuePreparationPrompt(bound);
      if (bound.launch.stage === "session_bound") bound.launch.stage = "flow_bound";
      setSessionFlags(bound.launch.project.cwd, bound.launch.sessionId!, { flow: ref.flowDir }, ports.dataDir);
      saveBinding(file, bound);
    }
    const hydrated = await hydrate(result, bound, ports.dataDir);
    if (action === "open-session") delete hydrated.initialTurn;
    return hydrated;
  });
}

export async function issueWorkspaceStages(cwd: string, viewer: IssueViewer, refs: IssueRef[],
  ports: { catalog?: typeof issueCheckoutCatalog; authorized?: IssueWorkPorts["authorized"]; dataDir?: string } = {},
): Promise<Record<string, IssueLocalStage>> {
  const stages: Record<string, IssueLocalStage> = {};
  const groups = new Map<string, IssueRef[]>();
  for (const ref of refs) { const group = groups.get(ref.repositoryId); if (group) group.push(ref); else groups.set(ref.repositoryId, [ref]); }
  const catalog = await (ports.catalog ?? issueCheckoutCatalog)(cwd, refs);
  await Promise.all(Array.from(groups.values(), async issues => {
    const first = issues[0]!;
    const urls = new Set(issues.map(ref => issueSourceUrl(ref.url)!));
    for (const project of catalog.get(first.repositoryId) ?? []) {
      if (!await (ports.authorized ?? projectIsAuthorized)(project, viewer)) continue;
      const flows = await findIssueFlows(project.cwd, urls);
      for (const ref of issues) {
        const binding = privateJson<BoundIssue>(issueBindingFile(viewer, project, ref, ports.dataDir));
        const matches = flows.filter(f => issueSourceUrl(f.flow.source.ref ?? "") === issueSourceUrl(ref.url));
        const existing = stages[issueKey(ref)];
        const hydrated = binding && await hydrate({ viewer, issue: ref, projects: [project], flows: [] }, binding, ports.dataDir);
        // Flow 565: a closed flow keeps its number but is not active; neither it nor what its preparation left open
        // makes the issue read as in progress.
        const workspace = hydrated?.launch?.flow?.status === "closed" ? undefined : hydrated;
        const stage = workspace?.launch?.stage;
        const reason = workspace?.problem?.message;
        if (stage === "awaiting_answer" || stage === "resume_required" || stage === "launch_outcome_unknown" || matches.some(f => f.flow.status === "blocked"))
          stages[issueKey(ref)] = { stage: "needs_answer", reason: reason ?? (workspace?.question ? "Answer the coordinator in Sessions." : "Inspect the blocked Flow.") };
        else if (!existing || existing.stage === "none") {
          const status = workspace?.launch?.flow?.status
            ?? matches.find(f => !isTerminalFlowStatus(f.flow.status))?.flow.status
            ?? matches.find(f => f.flow.status === "done")?.flow.status;
          stages[issueKey(ref)] = {
            stage: status === "done" ? "done" : status === "initializing" || stage === "preparing" ? "preparing" : status ? "active" : "none",
            ...(workspace?.initialTurn ? { canResumePreparation: true } : {}),
            ...(stage === "prepared" && status === "initializing" ? { reason: "Plan and criteria ready for Freeze." } : {}),
          };
        }
      }
    }
  }));
  return stages;
}

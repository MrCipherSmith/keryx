import { Button } from "../components/Button";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { IssueFlowRef, IssueRef, IssueWorkspace } from "../../../../src/integrations/issues-contract";
import { Dialog } from "../components/ui";
import { isTauri, invoke, listen } from "../platform/backend";
import { useProjectLocation } from "../project/ProjectLocation";
import { requestIssues } from "../platform/issues";
import { errMessage } from "../lib/format";
import type { IssueOriginRequest } from "./IssueOriginDetail";

export type WorkAction = "open-session" | "prepare-flow" | "open-flow";
interface Intent { action: WorkAction; login: string; ref: IssueRef; flowDir?: string; origin?: IssueOriginRequest }
interface Choice { signal: AbortSignal; intent: Intent; checkout?: string; projects?: string[]; flows?: IssueFlowRef[] }
interface Host {
  cwd: string;
  ready: boolean;
  canPrepare: boolean;
  blocked?: string | undefined;
  showSession: (id: string, turn?: {launchId: string; text: string}, pendingQuestions?: boolean, signal?: AbortSignal) => Promise<void>;
  showFlow: (dir: string) => void;
  notifyError: (error: string) => void;
}

export function useIssueWork(host: Host, request = requestIssues) {
  const { chooseFolder, checkoutTarget, host: sshHost } = useProjectLocation();
  const transfer = useCallback((target: string, intent: Intent) => invoke("issues_transfer", { target: checkoutTarget(target), intent }), [checkoutTarget]);
  const current = useRef(host);
  current.current = host;
  const [choice, setChoice] = useState<Choice | null>(null);
  const consumedChoice = useRef<Choice | null>(null);
  const scope = useRef({ login: undefined as string | undefined, controller: new AbortController() });
  const setViewer = useCallback((login?: string) => {
    scope.current.controller.abort();
    scope.current = {login, controller: new AbortController()};
    setChoice(null);
  }, []);
  useLayoutEffect(() => () => { scope.current.controller.abort(); }, [host.cwd]);
  useLayoutEffect(() => {
    if (scope.current.controller.signal.aborted) setViewer();
  }, [host.cwd, setViewer]);

  const run = useCallback(async (intent: Intent, selected = false) => {
    const {login, controller: {signal}} = scope.current;
    if (signal.aborted || (login !== undefined && login !== intent.login)) return;
    const {cwd, showSession, showFlow, canPrepare, blocked} = current.current;
    if (blocked) throw new Error(blocked);
    const origin = intent.origin;
    const sourceFlow = origin && "flowDir" in origin ? origin.flowDir : undefined;
    const selectedFlow = intent.flowDir ?? sourceFlow;
    const pinned = selected || origin !== undefined;
    const params = {ref: intent.ref, flowDir: selectedFlow, selectedCwd: cwd};
    const workspace = await request<IssueWorkspace>(cwd, intent.login, "workspace", params);
    if (signal.aborted) return;
    const projects = workspace.projects.map(p => p.cwd);
    const needsCheckout = workspace.problem?.code === "project_required" || workspace.problem?.code === "project_ambiguous";
    // Prefer the checkout the user is already in. The backend verifies the match and account.
    if (!pinned && (needsCheckout || (!workspace.checkout && !projects.includes(cwd) && !workspace.problem))) {
      if (projects.length === 1 && projects[0] !== cwd) await transfer(projects[0]!, intent);
      else setChoice({ signal, intent, projects });
      return;
    }
    if (workspace.problem && (needsCheckout || workspace.problem.code === "account_mismatch")) throw new Error(workspace.problem.message);
    const checkout = workspace.checkout?.cwd ?? cwd;
    const originSession = origin && "sessionId" in origin ? origin.sessionId : undefined;
    if (originSession && (workspace.session?.sessionId !== originSession || workspace.session.project.cwd !== checkout))
      throw new Error("The originating session is unavailable in this checkout. Reopen it from Sessions.");
    if (originSession && intent.action === "open-session") {
      await showSession(originSession, undefined, !!workspace.question, signal);
      return;
    }
    const originFlow = sourceFlow !== undefined && sourceFlow === selectedFlow;
    // Flow 565: a closed Flow takes no more work, so it is no candidate unless it was named (as in the core's prepare-flow).
    // It can still be opened to read when the issue has no other.
    const live = workspace.flows.filter(f => f.status !== "closed");
    const candidates = intent.action === "open-flow" && live.length === 0 ? workspace.flows : live;
    const launchDir = workspace.launch?.flow?.flowDir;
    const launchFlow = workspace.flows.some(f => f.flowDir === launchDir && !candidates.includes(f)) ? undefined : launchDir;
    const flowDir = selectedFlow ?? (originSession ? launchFlow : undefined);
    if (intent.action !== "open-session" && !flowDir && candidates.length > 1) {
      setChoice({signal, intent, checkout, flows:candidates});
      return;
    }
    const linked = workspace.flows.find(f => f.flowDir === (flowDir ?? launchFlow)
      && (!originFlow || f.cwd === checkout));
    if (originFlow && intent.action !== "open-session" && !linked)
      throw new Error("The originating Flow is unavailable in this checkout. Reopen it from Flows.");
    const flow = linked ?? (!flowDir && candidates.length === 1 ? candidates[0] : undefined);
    if (intent.action === "prepare-flow" && flow && flow.status !== "closed" && flow.cwd !== checkout) {
      await transfer(flow.cwd, {...intent, origin: undefined, flowDir: flow.flowDir});
      return;
    }
    if (intent.action === "open-flow") {
      if (!flow) throw new Error("The linked Flow is unavailable. Refresh the issue.");
      if (flow.cwd !== checkout) await transfer(flow.cwd, {...intent, origin: undefined, flowDir: flow.flowDir});
      else showFlow(flow.flowDir);
      return;
    }
    if (intent.action === "prepare-flow" && !canPrepare) throw new Error(sshHost ? `Update Keryx on ${sshHost} to prepare issue Flows.` : "This session provider cannot prepare issue Flows. Select the bundled Keryx CLI in Settings.");
    const result = await request<IssueWorkspace>(cwd, intent.login, intent.action, {...params, flowDir});
    if (signal.aborted) return;
    const inspecting = intent.action === "open-session" && result.session && result.problem && ["resume_required", "launch_outcome_unknown"].includes(result.problem.code);
    if (result.problem && !inspecting) throw new Error(result.problem.message);
    if (!result.session) throw new Error("Keryx could not open the linked session. Refresh the issue and try again.");
    if (result.session.project.cwd !== checkout) {
      await transfer(result.session.project.cwd, {...intent, origin: undefined});
      return;
    }
    await showSession(result.session.sessionId, intent.action === "prepare-flow" ? result.initialTurn : undefined, !!result.question, signal);
  }, [request, transfer, sshHost]);

  useEffect(() => {
    if (!host.ready || !isTauri()) return;
    let active = true;
    const receive = async () => {
      const signal = scope.current.controller.signal;
      try {
        const intent = await invoke<Intent | null>("issues_take_transfer");
        if (!active || signal.aborted || !intent) return;
        const {login} = scope.current;
        if (login !== undefined && login !== intent.login) {
          current.current.notifyError("The Issues account changed. Reopen the ticket with its original account.");
          return;
        }
        await run(intent, true);
      } catch (error) {
        if (active && !signal.aborted) current.current.notifyError(errMessage(error));
      }
    };
    const off = listen("issues://transfer", receive, "app");
    void off.then(receive).catch(error => { if (active) current.current.notifyError(errMessage(error)); });
    return () => {active = false; void off.then(remove => remove()).catch(() => {});};
  }, [host.ready, host.cwd, run]);

  const select = (target: string, intent: Intent, folder: boolean) => {
    if (!choice || choice.signal.aborted || consumedChoice.current === choice) return;
    consumedChoice.current = choice;
    setChoice(null);
    const promise = folder && target !== (choice.checkout ?? host.cwd) ? transfer(target, {...intent, origin: undefined}) : run(intent,true);
    void promise.catch(error => { if (!choice.signal.aborted) current.current.notifyError(errMessage(error)); });
  };
  const chooser = choice && <Dialog title={choice.projects ? "Choose the issue checkout" : "Choose the linked Flow"} icon="folderOpen" onClose={() => setChoice(null)}>
    {choice.projects?.map(path => <Button key={path} onClick={() => select(path,choice.intent,true)}>{path}</Button>)}
    {choice.projects?.length === 0 && <><p>Open a checkout of {choice.intent.ref.owner}/{choice.intent.ref.repo} to work on this issue.</p>
      <Button onClick={() => void chooseFolder("Choose the issue checkout").then(path => {if(path) select(path,choice.intent,true);})}>Choose folder…</Button></>}
    {choice.flows?.map(flow => <Button key={flow.cwd + "/" + flow.flowDir} onClick={() => select(flow.cwd,{...choice.intent,flowDir:flow.flowDir},true)}>{flow.flowDir} · {flow.status}</Button>)}
  </Dialog>;
  return {run, chooser, setViewer};
}

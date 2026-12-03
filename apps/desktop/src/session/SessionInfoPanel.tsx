import { memo, useEffect, useMemo, useState } from "react";
import type { ConfigOption } from "../acp/types";
import { absoluteTime, copyText, formatTokens, relativeTime } from "../lib/format";
import { desktopVersion, gitInfo, type GitInfo } from "../platform/commands";
import { projectTarget } from "../shell/projectConfig";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toasts";
import type { SessionState, TokenPair } from "./reducer";
import { modelOption } from "./useAcpSession";
import { modelChoices, providerOf } from "./Composer";
import { SessionAttention } from "./SessionAttention";
import type { PendingAsk, PendingPermission } from "./dialogQueue";
import { contextFill } from "./ContextMeter";

interface Props {
  state: SessionState;
  cwd: string;
  projectName: string;
  permissions: readonly PendingPermission[];
  asks: readonly PendingAsk[];
  onShowSubagent: (id: string) => void;
  host?: string;
}

function selectedChoice(option: ConfigOption | undefined) {
  return modelChoices(option).find(choice => choice.value === option?.currentValue);
}

function optionName(option: ConfigOption | undefined): string | undefined {
  return selectedChoice(option)?.name || option?.currentValue || undefined;
}

function Pair({ label, pair, title }: { label: string; pair: TokenPair | null; title?: string }) {
  return (
    <div className="info-row" title={title}>
      <span className="info-key">{label}</span>
      <span className="info-val">{pair ? `${formatTokens(pair.inputTokens)} in · ${formatTokens(pair.outputTokens)} out` : "—"}</span>
    </div>
  );
}

/** Puts the whole `value` on the clipboard (not the shortened text a row may show) and says so in a toast. */
function CopyButton({ value, what }: { value: string; what: string }) {
  const toast = useToast();
  const copy = async () => {
    if (await copyText(value)) toast({ level: "ok", title: `Copied ${what}`, body: value });
    else toast({ level: "error", title: `Could not copy the ${what}`, detail: value });
  };
  return (
    <button type="button" className="icon-btn info-copy" onClick={() => void copy()} aria-label={`Copy ${what}`} title={`Copy ${what}`}>
      <Icon name="copy" size={12} />
    </button>
  );
}

/** Read on mount, when the session changes, and when a turn starts or ends. */
function useGit(target: string, sessionId: string | null, busy: boolean): GitInfo | null | undefined {
  const [result, setResult] = useState<{ target: string; git: GitInfo | null }>();
  useEffect(() => {
    let live = true;
    void gitInfo(target).catch(() => null).then(git => {
      if (live) setResult({ target, git });
    });
    return () => { live = false; };
  }, [target, sessionId, busy]);
  return result?.target === target ? result.git : undefined;
}

/** What one session runs in and has used so far: project, branch, model, context and tokens. */
export const SessionInfoPanel = memo(function SessionInfoPanel({ state, permissions, asks, onShowSubagent, cwd, projectName, host }: Props) {
  const [appVersion, setAppVersion] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void desktopVersion().then(version => { if (live) setAppVersion(version); }).catch(() => {});
    return () => { live = false; };
  }, []);
  const git = useGit(projectTarget({ path: cwd, host }), state.sessionId, state.busy);
  const usage = state.usage;
  const fill = contextFill(usage);
  const ctx = fill ? fill.pct : null;
  const info = state.sessions.find((x) => x.sessionId === state.sessionId);
  const mode = state.modes?.availableModes.find(m => m.id === state.modes?.currentModeId)?.name ?? state.modes?.currentModeId
    ?? optionName(state.configOptions.find(option => option.category === "mode" || option.id === "mode"));
  const done = state.plan.filter((p) => p.status === "completed").length;
  const model = modelOption(state.configOptions);
  const modelId = model?.currentValue || null;
  const choice = useMemo(() => selectedChoice(model), [model]);
  const provider = choice && providerOf(choice);
  const thoughtLevel = state.configOptions.find(option => option.category === "thought_level" || option.id === "thought_level");
  const reportedEffort = model?._meta?.keryx?.reasoningEffort;
  const effort = optionName(thoughtLevel) ?? (typeof reportedEffort === "string" ? reportedEffort : undefined);

  return (
    <aside className="info-panel" aria-label="Session info">
      <div className="info-body">
        <SessionAttention state={state} permissions={permissions} asks={asks} onShowSubagent={onShowSubagent} />
        <section className="info-section" aria-label="Environment">
          <div className="info-line" title={cwd}>
            <Icon name="folder" size={14} />
            <span className="truncate">
              {projectName} <span className="info-dim">· {cwd.replace(/^\/Users\/[^/]+/, "~")}</span>
            </span>
            <CopyButton value={cwd} what="folder path" />
          </div>
          <div className="info-line">
            <Icon name="branch" size={14} />
            {git === undefined ? (
              <span className="info-dim">Reading git…</span>
            ) : git === null ? (
              <span className="info-dim">Not a git checkout</span>
            ) : (
              <span className="truncate" title={git.branch ?? undefined}>
                {git.branch ?? "Detached HEAD"}
                {git.ahead || git.behind ? (
                  <span className="info-dim">
                    {" "}
                    {git.ahead ? `↑${git.ahead}` : ""}
                    {git.behind ? ` ↓${git.behind}` : ""}
                  </span>
                ) : null}
              </span>
            )}
          </div>
          {git ? (
            <>
              {git.worktree ? (
                <div className="info-row">
                  <span className="info-key">Worktree</span>
                  <span className="info-val truncate" title={git.worktree}>{git.worktree}</span>
                </div>
              ) : null}
              {git.upstream ? (
                <div className="info-row">
                  <span className="info-key">Upstream</span>
                  <span className="info-val truncate" title={git.upstream}>{git.upstream}</span>
                </div>
              ) : null}
              {git.commit ? (
                <div className="info-row">
                  <span className="info-key">Commit</span>
                  <span className="info-val mono" title={git.commit}>{git.commit.slice(0, 9)}</span>
                  <CopyButton value={git.commit} what="commit SHA" />
                </div>
              ) : null}
              <div className="info-line">
                <Icon name="file" size={14} />
                <span>{git.changed === 0 ? "No changes" : `${git.changed} changed file${git.changed === 1 ? "" : "s"}`}</span>
              </div>
            </>
          ) : null}
        </section>

        <section className="info-section" aria-label="Runtime">
          <div className="info-row">
            <span className="info-key">Connection</span>
            <span className="info-val truncate" title={host}>{host ? `SSH · ${host}` : "Local"}</span>
          </div>
          <div className="info-row">
            <span className="info-key">Keryx Desktop</span>
            <span className="info-val">{appVersion ?? "—"}</span>
          </div>
          <div className="info-row">
            <span className="info-key">Keryx CLI</span>
            <span className="info-val">{state.agentVersion ?? "—"}</span>
          </div>
        </section>

        <section className="info-section" aria-label="Agent">
          <div className="info-row">
            <span className="info-key">Provider</span>
            <span className="info-val truncate" title={provider || undefined}>{provider || "—"}</span>
          </div>
          <div className="info-row">
            <span className="info-key">Model</span>
            <span className="info-val truncate" title={modelId ?? undefined}>
              {choice?.name || modelId || "—"}
            </span>
            {modelId ? <CopyButton value={modelId} what="model id" /> : null}
          </div>
          <div className="info-row">
            <span className="info-key">Reasoning effort</span>
            <span className="info-val">{effort || "—"}</span>
          </div>
          <div className="info-row">
            <span className="info-key">Permission mode</span>
            <span className="info-val">{mode ?? "—"}</span>
          </div>
          <div className="info-row">
            <span className="info-key">State</span>
            <span className="info-val">{!state.sessionId ? "No session" : asks.length || permissions.length ? "Waiting for input" : state.busy ? "Working" : state.held ? "Live" : "Closed"}</span>
          </div>
        </section>

        <section className="info-section" aria-label="Context">
          <div className="info-row">
            <span className="info-key">Context</span>
            <span className="info-val">{ctx !== null && usage ? `${formatTokens(usage.used)} / ${formatTokens(usage.size)} tokens · ${ctx}%` : "—"}</span>
          </div>
          {ctx !== null ? (
            <div className="info-meter" title={`Last model call used ${formatTokens(usage!.used)} of ${formatTokens(usage!.size)} tokens`}>
              <span style={{ width: `${ctx}%` }} className={fill?.tone === "high" ? "is-high" : undefined} />
            </div>
          ) : null}
        </section>

        <section className="info-section" aria-label="Tokens">
          <Pair label="Session" pair={usage?.session ?? null} title="Every model call in this session" />
          <Pair label="This turn" pair={usage?.turn ?? null} title="The latest turn, so far" />
          <Pair label="Last call" pair={usage?.call ?? null} />
          {usage?.cost ? (
            <div className="info-row">
              <span className="info-key">Cost</span>
              <span className="info-val">
                {usage.cost.amount.toFixed(4)} {usage.cost.currency}
              </span>
            </div>
          ) : null}
        </section>

        {state.plan.length > 0 ? (
          <section className="info-section" aria-label="Plan">
            <div className="info-row">
              <span className="info-key">Plan</span>
              <span className="info-val">
                {done} of {state.plan.length} done
              </span>
            </div>
          </section>
        ) : null}

        {state.sessionId ? (
          <section className="info-section" aria-label="Session">
            <div className="info-row">
              <span className="info-key">Id</span>
              <span className="info-val mono" title={state.sessionId}>
                {state.sessionId.replace(/-/g, "").slice(-8)}
              </span>
              <CopyButton value={state.sessionId} what="session id" />
            </div>
            {info?.updatedAt ? (
              <div className="info-row" title={absoluteTime(info.updatedAt)}>
                <span className="info-key">Updated</span>
                <span className="info-val">{relativeTime(info.updatedAt)}</span>
              </div>
            ) : null}
          </section>
        ) : null}
      </div>
    </aside>
  );
});

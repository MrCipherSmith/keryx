// Settings → Assistant (flow 541, T12, R24, R25, AC10, AC11). Every read and write is a bundled `keryx assistant`
// verb through the host, so the tab works from the welcome screen as well as from a project window: it needs no
// project connection and no project rpc.
import { useCallback, useEffect, useId, useState } from "react";
import { Button } from "../../components/Button";
import { Banner } from "../../components/Status";
import { Spinner } from "../../components/ui";
import { errMessage } from "../../lib/format";
import { platformAssistantSettingsApi, type AssistantConfigValues, type AssistantSettingsApi, type AssistantSettingsStatus } from "./api";
import type { ReviewLaunchModel } from "../../review/ReviewLaunchDialog";
import { ChatModelSection } from "./ChatModelSection";
import { ModelTimingSection } from "./ModelTimingSection";
import { RightsEditor, type KnownProjects } from "./RightsEditor";
import { fieldErrorText } from "./SettingsField";
import { AutostartSection } from "./AutostartSection";
import { RelaySection } from "./RelaySection";
import { SwitchesSection } from "./SwitchesSection";
import { TelegramSection } from "./TelegramSection";

function ProcessSection({ api, status, statusError, statusReading, onChanged }: {
  api: AssistantSettingsApi;
  status: AssistantSettingsStatus | null;
  /** Why the last status read failed, or "". The tab's only banner for it (review 2026-12-16 UX-102). */
  statusError: string;
  /** A status read runs: Retry says so. */
  statusReading: boolean;
  onChanged: () => Promise<void>;
}) {
  const heading = useId();
  const [busy, setBusy] = useState<"start" | "stop" | null>(null);
  const [error, setError] = useState("");

  const run = async (action: "start" | "stop") => {
    setBusy(action);
    setError("");
    try {
      await (action === "start" ? api.start() : api.stop());
    } catch (cause) {
      setError(fieldErrorText(action === "start" ? "Start failed" : "Stop failed", [action === "start" ? "start" : "stop"], cause));
    }
    // A refused start can still have changed the process (started but not ready), so the status is read either way.
    await onChanged();
    setBusy(null);
  };

  return (
    <section className="settings-group" aria-labelledby={heading}>
      <h2 id={heading}>Process</h2>
      {statusError ? (
        <Banner tone="danger" role="alert">
          The assistant status could not be read: {statusError}{" "}
          <Button size="sm" type="button" disabled={statusReading} aria-busy={statusReading || undefined} onClick={() => void onChanged()}>
            {statusReading ? "Retrying…" : "Retry"}
          </Button>
        </Banner>
      ) : null}
      {!status && !statusError ? (
        <div className="loading-row" role="status" aria-busy="true"><Spinner /> Reading the assistant status…</div>
      ) : null}
      {status ? (
        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-title">{status.running ? `Running (pid ${status.pid ?? "unknown"})` : "Stopped"}</div>
            <div className="settings-row-help">One background process per machine. Saving settings does not start it.</div>
          </div>
          {status.running ? (
            <Button type="button" disabled={busy !== null} onClick={() => void run("stop")}>{busy === "stop" ? "Stopping…" : "Stop"}</Button>
          ) : (
            <Button variant="primary" type="button" disabled={busy !== null} onClick={() => void run("start")}>{busy === "start" ? "Starting…" : "Start"}</Button>
          )}
        </div>
      ) : null}
      {error ? <p className="field-error" role="alert" data-process-error="">{error}</p> : null}
    </section>
  );
}

const NO_MODELS: readonly ReviewLaunchModel[] = [];

/**
 * The projects keryx knows, as the rights keys: `status --json` `projects` (raw, not the display copy in
 * `sessions[].project`, review 2026-12-16 security-code-w3 F-001). `failed` when the status, or the registry behind it,
 * could not be read, or keryx is too old to list them: no project is then called unknown (UX-101).
 */
function keryxProjectsOf(status: AssistantSettingsStatus | null, statusError: string): KnownProjects {
  if (status) return status.projects ?? "failed";
  return statusError ? "failed" : "loading";
}

/** The Assistant tab's content. `api` defaults to the bundled CLI; tests pass a fake. */
export function AssistantSettings({ api = platformAssistantSettingsApi, models = NO_MODELS, desktopProjects }: {
  api?: AssistantSettingsApi;
  /** The model choices the app's model picker offers (a project session's model list); empty on the welcome screen. */
  models?: readonly ReviewLaunchModel[];
  /** The projects Desktop knows, for the rights picker; the editor reads the app's own when absent. */
  desktopProjects?: KnownProjects;
}) {
  const [status, setStatus] = useState<AssistantSettingsStatus | null>(null);
  const [statusError, setStatusError] = useState("");
  const [statusReading, setStatusReading] = useState(false);
  const [config, setConfig] = useState<AssistantConfigValues | null>(null);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [configProblem, setConfigProblem] = useState("");

  const readStatus = useCallback(async () => {
    setStatusReading(true);
    try {
      setStatus(await api.status());
      setStatusError("");
    } catch (cause) {
      setStatusError(errMessage(cause));
    } finally {
      setStatusReading(false);
    }
  }, [api]);

  /** The saved settings, or null when config.json cannot be used (the reason is shown above the sections). */
  const readConfig = useCallback(async (): Promise<AssistantConfigValues | null> => {
    try {
      const view = await api.configShow();
      if (view.outcome === "ok") {
        setConfig(view.config);
        setConfigProblem("");
        return view.config;
      }
      setConfig(null);
      setConfigProblem(`The assistant's config.json cannot be used (${view.outcome}): ${view.detail}. keryx refuses changes until it is fixed.`);
      return null;
    } catch (cause) {
      // A failed read keeps the values already on screen: they are still the last ones keryx reported.
      setConfigProblem(`The assistant settings could not be read: ${errMessage(cause)}`);
      return null;
    } finally {
      setConfigLoaded(true);
    }
  }, [api]);

  useEffect(() => {
    void readStatus();
    void readConfig();
  }, [readStatus, readConfig]);

  return (
    <>
      {configProblem ? (
        <Banner tone="danger" role="alert">
          {configProblem} <Button size="sm" type="button" onClick={() => void readConfig()}>Retry</Button>
        </Banner>
      ) : null}
      <ProcessSection api={api} status={status} statusError={statusError} statusReading={statusReading} onChanged={readStatus} />
      <TelegramSection api={api} status={status} statusError={statusError} config={config} loaded={configLoaded} readConfig={readConfig} readStatus={readStatus} />
      <RelaySection api={api} config={config} readConfig={readConfig} />
      <AutostartSection api={api} />
      <SwitchesSection api={api} config={config} readConfig={readConfig} />
      <ModelTimingSection api={api} config={config} loaded={configLoaded} readConfig={readConfig} />
      <ChatModelSection api={api} config={config} loaded={configLoaded} readConfig={readConfig} models={models} />
      <RightsEditor api={api} desktopProjects={desktopProjects} keryxProjects={keryxProjectsOf(status, statusError)} />
    </>
  );
}

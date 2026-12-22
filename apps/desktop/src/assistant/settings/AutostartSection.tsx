import { useEffect, useId, useState } from "react";
import { errMessage } from "../../lib/format";
import type { AssistantLoginView } from "../../platform/assistant";
import type { AssistantSettingsApi } from "./api";

const LABEL = "Start the assistant when Keryx Desktop opens";
const LOGIN_LABEL = "Start the assistant when you log in";

/**
 * Desktop's own switch, kept in the app's settings (not keryx's config.json). On by default. The launch itself runs in
 * the host at start-up (`assistant::autostart`), once per launch, through the same bundled `assistant start`.
 */
export function AutostartSection({ api }: { api: AssistantSettingsApi }) {
  const heading = useId();
  const [on, setOn] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    api.autostart().then((value) => { if (alive) setOn(value); }, (cause) => { if (alive) setError(`${LABEL} could not be read: ${errMessage(cause)}`); });
    return () => { alive = false; };
  }, [api]);

  const save = async (next: boolean) => {
    setSaving(true);
    setError("");
    try {
      setOn(await api.setAutostart(next));
    } catch (cause) {
      setError(`${LABEL} could not be saved: ${errMessage(cause)}`);
    }
    setSaving(false);
  };

  return (
    <section className="settings-group" aria-labelledby={heading}>
      <h2 id={heading}>Launch</h2>
      <label className="settings-row">
        <div className="settings-row-text">
          <div className="settings-row-title">{LABEL}</div>
          <div className="settings-row-help">
            On by default. When on, opening the app runs the same start as the Start button; nothing happens when the assistant already runs.
          </div>
        </div>
        <input type="checkbox" checked={on === true} disabled={on === null || saving} onChange={(event) => void save(event.currentTarget.checked)} />
      </label>
      {error ? <p className="field-error" role="alert">{error}</p> : null}
      <LoginRow api={api} />
    </section>
  );
}

/**
 * The system's own start (`keryx assistant autostart`): a LaunchAgent on macOS, a systemd user unit on Linux. The state
 * is the system's, read through the CLI each time the tab opens, never kept in a setting that could drift from it.
 */
function LoginRow({ api }: { api: AssistantSettingsApi }) {
  const [view, setView] = useState<AssistantLoginView | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let alive = true;
    api.loginStatus().then((value) => { if (alive) setView(value); }, (cause) => { if (alive) setError(`${LOGIN_LABEL} could not be read: ${errMessage(cause)}`); });
    return () => { alive = false; };
  }, [api]);

  const save = async (next: boolean) => {
    setSaving(true);
    setError("");
    let failure = "";
    try {
      await api.setLogin(next);
    } catch (cause) {
      failure = `${LOGIN_LABEL} could not be ${next ? "turned on" : "turned off"}: ${errMessage(cause)}`;
    }
    // Read the system back after a failed change too: it may have changed half way, and the row must show what it holds.
    try {
      setView(await api.loginStatus());
    } catch (cause) {
      failure ||= `${LOGIN_LABEL} was ${next ? "turned on" : "turned off"}, but its state could not be read: ${errMessage(cause)}`;
    }
    setError(failure);
    setSaving(false);
  };

  const warning = view?.installed !== true ? "" : !view.loaded ? "The system has not loaded it. Turn it off and on again." : !view.programFound ? "The keryx it runs is gone. Turn it off and on again from the app you use now." : "";
  return (
    <>
      <label className="settings-row">
        <div className="settings-row-text">
          <div className="settings-row-title">{LOGIN_LABEL}</div>
          <div className="settings-row-help">
            {view === null ? "Checking the system." : view.installed ? `On: ${view.backend === "launchd" ? "a login item (LaunchAgent)" : "a systemd user service"} starts it, and starts it again after a failure. Turning it off also stops the assistant now; start it again with Start under Process.` : "Off. Turning it on restarts the assistant under the system, which keeps it running when the app is closed."}
          </div>
          {warning ? <div className="settings-row-help" role="status">{warning}</div> : null}
        </div>
        <input type="checkbox" checked={view?.installed === true} disabled={view === null || saving} onChange={(event) => void save(event.currentTarget.checked)} />
      </label>
      {error ? <p className="field-error" role="alert">{error}</p> : null}
    </>
  );
}

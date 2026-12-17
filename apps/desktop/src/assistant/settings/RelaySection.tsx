import { useId, useState } from "react";
import { isStaleRefusal } from "../../platform/assistant";
import type { AssistantConfigValues, AssistantSettingsApi } from "./api";
import { fieldErrorText } from "./SettingsField";

const LABEL = "Send requests from app sessions to Telegram";

/**
 * `relayDesktopSessions` (`keryx assistant config set`): saved on the click, only over the value this tab read. Hidden
 * with a keryx that has no such setting.
 */
export function RelaySection({ api, config, readConfig }: {
  api: AssistantSettingsApi;
  /** The saved settings; null while loading, or when config.json cannot be used. */
  config: AssistantConfigValues | null;
  readConfig: () => Promise<AssistantConfigValues | null>;
}) {
  const heading = useId();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const on = config?.relayDesktopSessions;
  if (on === undefined) return null;

  const save = async (next: boolean) => {
    setSaving(true);
    setError("");
    try {
      await api.configSet("relayDesktopSessions", String(next), String(on));
    } catch (cause) {
      setError(isStaleRefusal(cause) ? "This setting changed elsewhere and was reloaded. Nothing was overwritten." : fieldErrorText(LABEL, ["relayDesktopSessions"], cause));
    }
    await readConfig();
    setSaving(false);
  };

  return (
    <section className="settings-group" aria-labelledby={heading}>
      <h2 id={heading}>Requests from app sessions</h2>
      <label className="settings-row">
        <div className="settings-row-text">
          <div className="settings-row-title">{LABEL}</div>
          <div className="settings-row-help">
            Permission requests and questions, with their text, leave this machine for your Telegram topic while the assistant runs with
            Telegram set up. The card in the app stays, and the first answer wins.
          </div>
        </div>
        <input type="checkbox" checked={on} disabled={saving} onChange={(event) => void save(event.currentTarget.checked)} />
      </label>
      {error ? <p className="field-error" role="alert">{error}</p> : null}
    </section>
  );
}

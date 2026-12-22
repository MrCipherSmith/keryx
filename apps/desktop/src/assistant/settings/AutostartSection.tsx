import { useEffect, useId, useState } from "react";
import { errMessage } from "../../lib/format";
import type { AssistantSettingsApi } from "./api";

const LABEL = "Start the assistant when Keryx Desktop opens";

/**
 * Desktop's own switch, kept in the app's settings (not keryx's config.json). Off by default. The launch itself runs in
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
            Off by default. When on, opening the app runs the same start as the Start button; nothing happens when the assistant already runs.
          </div>
        </div>
        <input type="checkbox" checked={on === true} disabled={on === null || saving} onChange={(event) => void save(event.currentTarget.checked)} />
      </label>
      {error ? <p className="field-error" role="alert">{error}</p> : null}
    </section>
  );
}

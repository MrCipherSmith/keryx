import { useId, useState } from "react";
import { isStaleRefusal } from "../../platform/assistant";
import type { AssistantConfigValues, AssistantSettingsApi, SwitchName } from "./api";
import { fieldErrorText } from "./SettingsField";

const SWITCHES: ReadonlyArray<{ name: SwitchName; label: string; help: string }> = [
  {
    name: "addressBook",
    label: "Project address book",
    help: "The chat knows every keryx project on this machine. Type @ to name one, or one of its live sessions. It asks you before it opens a new session in a project.",
  },
  {
    name: "service",
    label: "Run the chat in the background",
    help: "The chat runs in the background assistant and keeps answering in Telegram when this app is closed. The assistant has to be running.",
  },
  {
    name: "capabilities",
    label: "Ask me for every shell command and edit",
    help: "Commands and edits in the project sessions the assistant drives always come to you. When off, it answers the safe ones itself.",
  },
  {
    name: "doneCard",
    label: "One Telegram card when a session finishes",
    help: "When a project session finishes what the chat asked, Telegram gets one card with the result and the buttons Continue and Dismiss, instead of the chat's own message about it.",
  },
  {
    name: "approvalCard",
    label: "Show what an edit changes in Telegram",
    help: "A Telegram card for an edit lists the files, the lines added and removed, and the diff. Approval cards get the buttons Approve, Reject and Ask; Ask has the assistant chat find out what the request does.",
  },
];

/**
 * `switches.*` (`keryx assistant config set`): saved on the click, only over the value this tab read, and read by keryx
 * at its next start. Hidden with a keryx that has no switches, and a switch this keryx does not know is left out.
 */
export function SwitchesSection({ api, config, readConfig }: {
  api: AssistantSettingsApi;
  /** The saved settings; null while loading, or when config.json cannot be used. */
  config: AssistantConfigValues | null;
  readConfig: () => Promise<AssistantConfigValues | null>;
}) {
  const heading = useId();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const values = config?.switches;
  if (values === undefined) return null;

  const save = async (name: SwitchName, label: string, next: boolean) => {
    const key = `switches.${name}` as const;
    setSaving(true);
    setError("");
    try {
      await api.configSet(key, String(next), String(values[name]));
      setSaved(true);
    } catch (cause) {
      setError(isStaleRefusal(cause) ? "This setting changed elsewhere and was reloaded. Nothing was overwritten." : fieldErrorText(label, [key], cause));
    }
    await readConfig();
    setSaving(false);
  };

  return (
    <section className="settings-group" aria-labelledby={heading}>
      <h2 id={heading}>Features</h2>
      {SWITCHES.filter(({ name }) => values[name] !== undefined).map(({ name, label, help }) => {
        const env = config?.switchesFromEnv?.[name];
        return (
          <label className="settings-row" key={name}>
            <div className="settings-row-text">
              <div className="settings-row-title">{label}</div>
              <div className="settings-row-help">
                {help}
                {env === undefined ? null : ` An environment variable keeps this ${env ? "on" : "off"}.`}
              </div>
            </div>
            <input type="checkbox" checked={env ?? values[name]} disabled={saving || env !== undefined} onChange={(event) => void save(name, label, event.currentTarget.checked)} />
          </label>
        );
      })}
      <p className="settings-row-help" role="status">
        {saved ? "Saved. To apply it, stop and start the assistant above if it is running, then quit and open Keryx Desktop." : "Changes apply after the assistant and Keryx Desktop restart."}
      </p>
      {error ? <p className="field-error" role="alert">{error}</p> : null}
    </section>
  );
}

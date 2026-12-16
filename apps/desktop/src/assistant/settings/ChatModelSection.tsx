// The assistant chat's own provider and model (flow 541, review r1 F-064): chosen here, saved in config.json as
// `chat.provider` and `chat.model`, read when the assistant chat starts a session. A choice made in the chat itself
// never changes the shell's or a project's saved model.
import { useEffect, useId, useState } from "react";
import { Button } from "../../components/Button";
import { Spinner } from "../../components/ui";
import type { ReviewLaunchModel } from "../../review/ReviewLaunchDialog";
import type { AssistantConfigValues, AssistantSettingsApi, ChatConfigKey } from "./api";
import { fieldErrorText, SettingsField } from "./SettingsField";

type Values = Record<ChatConfigKey, string>;

const EMPTY: Values = { "chat.provider": "", "chat.model": "" };
const FIELDS: ReadonlyArray<{ key: ChatConfigKey; label: string }> = [
  { key: "chat.provider", label: "Chat provider" },
  { key: "chat.model", label: "Chat model" },
];

function valuesOf(config: AssistantConfigValues): Values {
  return { "chat.provider": config.chat?.provider ?? "", "chat.model": config.chat?.model ?? "" };
}

/**
 * Provider and Model for the assistant's own chat. The choices are the ones the app's model picker offers (`models`,
 * the session's model list); with no list (the welcome screen has no session) both are typed. A blank field means
 * "not chosen" and is a real change: the CLI accepts an empty value for these two keys.
 */
export function ChatModelSection({ api, config, loaded, readConfig, models }: {
  api: AssistantSettingsApi;
  config: AssistantConfigValues | null;
  loaded: boolean;
  readConfig: () => Promise<AssistantConfigValues | null>;
  models: readonly ReviewLaunchModel[];
}) {
  const heading = useId();
  const [draft, setDraft] = useState<Values>(EMPTY);
  const [initialized, setInitialized] = useState(false);
  const [errors, setErrors] = useState<Partial<Values>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (config && !initialized) {
      setDraft(valuesOf(config));
      setInitialized(true);
    }
  }, [config, initialized]);

  const saved = config ? valuesOf(config) : EMPTY;
  const changed = (key: ChatConfigKey) => draft[key].trim() !== saved[key];
  const dirty = config !== null && FIELDS.some(({ key }) => changed(key));
  const picking = models.length > 0;
  const providers = [...new Set([...models.map((choice) => choice.provider), ...[saved["chat.provider"], draft["chat.provider"]].filter(Boolean)])];
  const ownModels = models.filter((choice) => choice.provider === draft["chat.provider"]);
  const edit = (key: ChatConfigKey, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const hint = (key: ChatConfigKey, help: string) => (config && changed(key) ? `Saved: ${saved[key] || "not chosen"}` : help);

  const save = async () => {
    const provider = draft["chat.provider"].trim();
    const model = draft["chat.model"].trim();
    if (model !== "" && provider === "") {
      setErrors({ "chat.model": "Chat model: choose a provider for the model first." });
      return;
    }
    setSaving(true);
    setErrors({});
    // Provider first: a model is never saved under a provider that was refused.
    const order: ChatConfigKey[] = provider === "" ? ["chat.model", "chat.provider"] : ["chat.provider", "chat.model"];
    const done: ChatConfigKey[] = [];
    try {
      for (const key of order.filter(changed)) {
        try {
          await api.configSet(key, draft[key].trim());
        } catch (error) {
          setErrors({ [key]: fieldErrorText(FIELDS.find((field) => field.key === key)!.label, [key], error) });
          break;
        }
        done.push(key);
      }
      if (done.length > 0) {
        const fresh = await readConfig();
        if (fresh) {
          const stored = valuesOf(fresh);
          setDraft((current) => ({ ...current, ...Object.fromEntries(done.map((key) => [key, stored[key]])) }));
        }
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-group" aria-labelledby={heading}>
      <h2 id={heading}>Assistant chat model</h2>
      <p className="settings-row-help">
        The provider and model of the assistant's own chat. Saving takes effect on the chat's next session. Choosing a model inside the chat does not change the model of the shell or of your projects.
      </p>
      {!loaded ? (
        <div className="loading-row" role="status" aria-busy="true"><Spinner /> Reading the assistant settings…</div>
      ) : (
        <>
          <SettingsField label="Chat provider" error={errors["chat.provider"]}
            hint={hint("chat.provider", picking ? "Not chosen: the chat starts on keryx's default model." : "Not chosen: the chat starts on keryx's default model. Start a project session to pick from the model list; here the name is typed.")}>
            {(control) => picking ? (
              <select {...control} className="select-compact" value={draft["chat.provider"]} disabled={saving}
                onChange={(event) => { edit("chat.provider", event.currentTarget.value); edit("chat.model", ""); }}>
                <option value="">Not chosen</option>
                {providers.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            ) : (
              <input {...control} className="mono" spellCheck={false} maxLength={200} placeholder="Not chosen" value={draft["chat.provider"]} disabled={saving}
                onChange={(event) => edit("chat.provider", event.currentTarget.value)} />
            )}
          </SettingsField>
          <SettingsField label="Chat model" error={errors["chat.model"]} hint={hint("chat.model", "The model the chat's sessions start on.")}>
            {(control) => picking ? (
              <select {...control} className="select-compact" value={draft["chat.model"]} disabled={saving || draft["chat.provider"] === ""}
                onChange={(event) => edit("chat.model", event.currentTarget.value)}>
                <option value="">Not chosen</option>
                {draft["chat.model"] !== "" && !ownModels.some((choice) => choice.model === draft["chat.model"])
                  ? <option value={draft["chat.model"]}>{draft["chat.model"]}</option> : null}
                {ownModels.map((choice) => <option key={choice.model} value={choice.model}>{choice.label}</option>)}
              </select>
            ) : (
              <input {...control} className="mono" spellCheck={false} maxLength={200} placeholder="Not chosen" value={draft["chat.model"]} disabled={saving}
                onChange={(event) => edit("chat.model", event.currentTarget.value)} />
            )}
          </SettingsField>
          <div className="settings-actions">
            <Button variant="primary" type="button" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save chat model"}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

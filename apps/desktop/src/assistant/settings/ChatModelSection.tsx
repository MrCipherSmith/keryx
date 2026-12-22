// The assistant chat's own provider and model (flow 541, review r1 F-064): chosen here, saved in config.json as
// `chat.provider` and `chat.model`, read again for every new chat session. A choice made in the chat itself never changes
// the shell's or a project's saved model. The two keys are one choice (review r2 F-001, F-018): a save is one
// `keryx assistant config set-chat-model` that writes both in one locked edit, and only over the pair this tab last
// read, a check keryx makes inside its write lock. A pair changed elsewhere since keeps the operator's choice on screen
// with the newly saved pair beside it (review r2 F-049), so a second Save replaces it on purpose.
import { useEffect, useId, useState } from "react";
import { Button } from "../../components/Button";
import { Spinner } from "../../components/ui";
import { errMessage } from "../../lib/format";
import { isStaleRefusal } from "../../platform/assistant";
import type { ReviewLaunchModel } from "../../review/ReviewLaunchDialog";
import type { AssistantConfigValues, AssistantSettingsApi, ChatConfigKey, ChatModelPair } from "./api";
import { fieldErrorText, SectionError, SettingsField } from "./SettingsField";

type Values = Record<ChatConfigKey, string>;

const EMPTY: Values = { "chat.provider": "", "chat.model": "" };
const LABEL: Readonly<Record<ChatConfigKey, string>> = { "chat.provider": "Chat provider", "chat.model": "Chat model" };
const FIELDS: ReadonlyArray<{ key: ChatConfigKey; label: string }> = [
  { key: "chat.provider", label: "Chat provider" },
  { key: "chat.model", label: "Chat model" },
];
const CHANGED_ELSEWHERE = "The chat model changed elsewhere (the assistant chat, another window or the CLI) since this tab loaded.";

function valuesOf(config: AssistantConfigValues): Values {
  return { "chat.provider": config.chat?.provider ?? "", "chat.model": config.chat?.model ?? "" };
}

function pairOf(values: Values): ChatModelPair {
  return { provider: values["chat.provider"], model: values["chat.model"] };
}

/** The field a CLI refusal names (`chat.provider must …`, `chat.model …`), or null for one about the whole save. */
function refusedField(message: string): ChatConfigKey | null {
  if (message.includes("chat.provider must")) return "chat.provider";
  return message.includes("chat.model") ? "chat.model" : null;
}

/**
 * Provider and Model for the assistant's own chat. The choices are the ones the app's model picker offers (`models`,
 * the session's model list); with no list (the welcome screen has no session) both are typed. Both blank
 * means "not chosen" and is a real change; one blank beside a filled one is a half pair, which is never saved.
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
  // The pair keryx held when this tab last read it (on load, after a save, after a conflict). A save writes only over
  // this pair: keryx refuses it when another pair is stored (the chat's own model switch, another window, the CLI).
  const [baseline, setBaseline] = useState<Values>(EMPTY);
  // The pair read before the last changed-elsewhere refusal: a field whose saved value moved since says so.
  const [before, setBefore] = useState<Values | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [errors, setErrors] = useState<Partial<Values>>({});
  // A condition of the whole pair (changed elsewhere, could not be re-read), said under its Save button rather than as
  // an error of the Chat provider field (review r2 F-049).
  const [sectionError, setSectionError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (config && !initialized) {
      setDraft(valuesOf(config));
      setBaseline(valuesOf(config));
      setInitialized(true);
    }
  }, [config, initialized]);

  const saved = config ? baseline : EMPTY;
  const changed = (key: ChatConfigKey) => draft[key].trim() !== saved[key];
  const dirty = config !== null && FIELDS.some(({ key }) => changed(key));
  const picking = models.length > 0;
  const providers = [...new Set([...models.map((choice) => choice.provider), ...[saved["chat.provider"], draft["chat.provider"]].filter(Boolean)])];
  const ownModels = models.filter((choice) => choice.provider === draft["chat.provider"]);
  const edit = (key: ChatConfigKey, value: string) => setDraft((current) => ({ ...current, [key]: value }));
  const hint = (key: ChatConfigKey, help: string) => {
    if (!config || !changed(key)) return help;
    return `${before !== null && before[key] !== saved[key] ? "Saved elsewhere" : "Saved"}: ${saved[key] || "not chosen"}`;
  };

  /** keryx refused the pair as stale: the newly saved pair is read and shown beside the operator's choice, which stays. */
  const conflict = async () => {
    const read = baseline;
    const current = await readConfig();
    if (!current) {
      setSectionError(`${CHANGED_ELSEWHERE} The saved pair could not be re-read; your choice is kept: retry the save. Nothing was overwritten.`);
      return;
    }
    setBefore(read);
    setBaseline(valuesOf(current));
    setSectionError(`${CHANGED_ELSEWHERE} The saved pair is reloaded and shown beside your choice, which is kept: check it and save again. Nothing was overwritten.`);
  };

  const save = async () => {
    const provider = draft["chat.provider"].trim();
    const model = draft["chat.model"].trim();
    if (model !== "" && provider === "") {
      setErrors({ "chat.model": "Chat model: choose a provider for the model first." });
      return;
    }
    // The two are one choice and never saved half (owner decision 2026-12-16, review r2 F-014/F-032): a provider with
    // no model would make the chat fall back to the shell's saved selection while this tab says "default model".
    if (provider !== "" && model === "") {
      setErrors({ "chat.model": "Chat model: choose a model for the provider, or clear the provider too." });
      return;
    }
    setSaving(true);
    setErrors({});
    setSectionError("");
    try {
      try {
        await api.setChatModel({ provider, model }, pairOf(baseline));
      } catch (error) {
        if (isStaleRefusal(error)) {
          await conflict();
          return;
        }
        // Refused whole: neither key was written, so the saved pair is still the one beside the fields.
        const key = refusedField(errMessage(error));
        if (key) setErrors({ [key]: fieldErrorText(LABEL[key], [key], error) });
        else setSectionError(`The chat model was not saved, so the saved pair is unchanged: ${errMessage(error)}`);
        return;
      }
      setBefore(null);
      const fresh = await readConfig();
      // Unread, the pair is taken as stored as sent, so the next save expects what this one wrote.
      const stored = fresh ? valuesOf(fresh) : { "chat.provider": provider, "chat.model": model };
      setBaseline(stored);
      setDraft(stored);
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
            hint={hint("chat.provider", picking ? "Not chosen: the chat starts on keryx's default model. A provider is saved together with a model." : "Not chosen: the chat starts on keryx's default model. A provider is saved together with a model. Start a project session to pick from the model list; here the name is typed.")}>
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
            <SectionError message={sectionError} />
            <Button variant="primary" type="button" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save chat model"}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

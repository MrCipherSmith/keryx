// The assistant chat's own provider and model (flow 541, review r1 F-064): chosen here, saved in config.json as
// `chat.provider` and `chat.model`, read when the assistant chat starts a session. A choice made in the chat itself
// never changes the shell's or a project's saved model. The two keys are one choice (review r2 F-001): the chat's own
// model switch writes them as a pair, so a save here writes both, and only over the pair this tab last read.
import { useEffect, useId, useState } from "react";
import { Button } from "../../components/Button";
import { Spinner } from "../../components/ui";
import type { ReviewLaunchModel } from "../../review/ReviewLaunchDialog";
import type { AssistantConfigValues, AssistantSettingsApi, ChatConfigKey } from "./api";
import { fieldErrorText, SectionError, SettingsField } from "./SettingsField";

type Values = Record<ChatConfigKey, string>;

const EMPTY: Values = { "chat.provider": "", "chat.model": "" };
const LABEL: Readonly<Record<ChatConfigKey, string>> = { "chat.provider": "Chat provider", "chat.model": "Chat model" };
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
  // The pair keryx held when this tab last read it (on load, after a save, after a conflict). A save that finds
  // another pair stored (the chat's own model switch, another window, the CLI) refuses instead of writing half of it.
  const [baseline, setBaseline] = useState<Values>(EMPTY);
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
  const hint = (key: ChatConfigKey, help: string) => (config && changed(key) ? `Saved: ${saved[key] || "not chosen"}` : help);

  /** Writes `next` key by key in `order` and returns the keys written; the first refusal stops it and names its field. */
  const writePair = async (next: Values, order: readonly ChatConfigKey[]): Promise<ChatConfigKey[]> => {
    const done: ChatConfigKey[] = [];
    for (const key of order) {
      try {
        await api.configSet(key, next[key]);
      } catch (error) {
        const refused = fieldErrorText(LABEL[key], [key], error);
        setErrors({ [key]: refused + await restore(done, key) });
        break;
      }
      done.push(key);
    }
    return done;
  };

  /**
   * The second key of the pair was refused after the first was written: the first is put back to the value this tab
   * read, so the stored pair stays one somebody chose. Returns what the error adds about it.
   */
  const restore = async (written: readonly ChatConfigKey[], refused: ChatConfigKey): Promise<string> => {
    const changedFirst = written.filter((key) => baseline[key] !== draft[key].trim());
    if (changedFirst.length === 0) return "";
    const stored = `${baseline["chat.provider"] || "not chosen"} / ${baseline["chat.model"] || "not chosen"}`;
    for (const key of changedFirst) {
      try {
        await api.configSet(key, baseline[key]);
      } catch (error) {
        return ` ${LABEL[key]} was saved without the ${LABEL[refused].toLowerCase()} and could not be put back (${fieldErrorText(LABEL[key], [key], error)}): save the pair again.`;
      }
    }
    return ` Nothing changed: the saved pair stays ${stored}.`;
  };

  const save = async () => {
    const provider = draft["chat.provider"].trim();
    const model = draft["chat.model"].trim();
    if (model !== "" && provider === "") {
      setErrors({ "chat.model": "Chat model: choose a provider for the model first." });
      return;
    }
    setSaving(true);
    setErrors({});
    setSectionError("");
    try {
      // Re-read first: the chat's own model switch writes the pair, and half of a stale pair must not land on it.
      const current = await readConfig();
      if (!current) {
        setSectionError("The saved chat model could not be re-read, so nothing was changed. Retry.");
        return;
      }
      const now = valuesOf(current);
      // Reloaded as the other sections reload on a conflict (Telegram, Rights), with the same wording.
      if (FIELDS.some(({ key }) => now[key] !== baseline[key])) {
        setDraft(now);
        setBaseline(now);
        setSectionError("The chat model changed elsewhere (the assistant chat, another window or the CLI) since this tab loaded. It is reloaded: check it and save again. Nothing was overwritten.");
        return;
      }
      // Both keys, provider first, so a model is never saved under a provider that was refused; clearing goes model
      // first, so a model never stays without its provider.
      const next: Values = { "chat.provider": provider, "chat.model": model };
      const order: ChatConfigKey[] = provider === "" ? ["chat.model", "chat.provider"] : ["chat.provider", "chat.model"];
      const done = await writePair(next, order);
      const fresh = await readConfig();
      if (fresh) {
        const stored = valuesOf(fresh);
        setBaseline(stored);
        // A saved pair shows what keryx holds now; a refused one stays on screen for correction.
        if (done.length === order.length) setDraft(stored);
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

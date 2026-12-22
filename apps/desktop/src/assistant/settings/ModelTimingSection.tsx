import { useEffect, useId, useState } from "react";
import { Button } from "../../components/Button";
import { Spinner } from "../../components/ui";
import { isStaleRefusal } from "../../platform/assistant";
import type { AssistantConfigValues, AssistantSettingsApi, TimingConfigKey as AssistantConfigKey } from "./api";
import { fieldErrorText, SectionError, SettingsField } from "./SettingsField";

const TIER_LABEL: Readonly<Record<string, string>> = { light: "Light", standard: "Standard" };

const FIELDS: ReadonlyArray<{ key: AssistantConfigKey; label: string; help: string }> = [
  { key: "tiers.triage", label: "Triage tier", help: "The routing tier that sorts each request. Default: Light." },
  { key: "tiers.judgement", label: "Judgement tier", help: "The routing tier that suggests an answer. Default: Standard." },
  { key: "deadlineSeconds", label: "Deadline (seconds)", help: "How long a session waits for the assistant. 0 (the default) is no deadline; at most 3600." },
];

type Values = Record<AssistantConfigKey, string>;

const EMPTY: Values = { "tiers.triage": "", "tiers.judgement": "", deadlineSeconds: "" };

function valuesOf(config: AssistantConfigValues): Values {
  return { "tiers.triage": config.tiers.triage, "tiers.judgement": config.tiers.judgement, deadlineSeconds: String(config.deadlineSeconds) };
}

function shown(key: AssistantConfigKey, value: string): string {
  return key === "deadlineSeconds" ? value : TIER_LABEL[value] ?? value;
}

const CHANGED_ELSEWHERE = "The model and timing changed elsewhere (another window or the CLI) since this tab loaded.";

/**
 * The model tiers and the deadline (`keryx assistant config set`). Every field shows the value this section last read
 * from `config show`. A save writes only the fields the operator changed from that value, each as one
 * `config set --expected <value read>`, in order: keryx compares the value read with the stored one inside its write
 * lock (review r1 F-011). When one moved, keryx refuses it as stale and writes nothing for it: the edits stay, with the
 * newly saved values beside them, and the untouched fields reload (review r2 F-049). The first refusal stops the save,
 * and the fields after it keep their edits for the retry. After a save the settings are read back: a saved field shows
 * what keryx stored, and a refused one keeps the edit with the saved value beside it.
 */
export function ModelTimingSection({ api, config, loaded, readConfig }: {
  api: AssistantSettingsApi;
  /** The saved settings; null while loading, or when config.json cannot be used. */
  config: AssistantConfigValues | null;
  loaded: boolean;
  readConfig: () => Promise<AssistantConfigValues | null>;
}) {
  const heading = useId();
  const [draft, setDraft] = useState<Values>(EMPTY);
  // What keryx held when this section last read it (on load, after a save, after a conflict). Another section's save
  // re-reads the shared settings; comparing with this instead of them keeps a value changed elsewhere from turning an
  // untouched field into a write (review F-175).
  const [baseline, setBaseline] = useState<Values>(EMPTY);
  // The values read before the last changed-elsewhere refusal: a field whose saved value moved since says so (review r2 F-049).
  const [before, setBefore] = useState<Values | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [errors, setErrors] = useState<Partial<Values>>({});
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
  // No verb clears a saved deadline, so a blank field keeps it, and the screen says so (review r1 F-010).
  const changed = (key: AssistantConfigKey) => draft[key].trim() !== "" && draft[key].trim() !== saved[key];
  const keeps = (key: AssistantConfigKey) => config !== null && draft[key].trim() === "" && saved[key] !== "";
  const dirty = FIELDS.some(({ key }) => changed(key));

  const save = async () => {
    setSaving(true);
    setErrors({});
    setSectionError("");
    const writes = FIELDS.filter(({ key }) => changed(key));
    const untouched = FIELDS.filter(({ key }) => !changed(key)).map(({ key }) => key);
    const read = baseline;
    const done: AssistantConfigKey[] = [];
    let stale = false;
    try {
      for (const { key, label } of writes) {
        try {
          // Over the value this section read for the key: keryx refuses it as stale when it moved (review r1 F-011).
          await api.configSet(key, draft[key].trim(), read[key]);
        } catch (error) {
          if (isStaleRefusal(error)) stale = true;
          else setErrors({ [key]: fieldErrorText(label, [key], error) });
          break;
        }
        done.push(key);
      }
      if (done.length === 0 && !stale) return;
      const fresh = await readConfig();
      // Unread, a written field is taken as stored as sent, so the next save does not count it as changed elsewhere.
      const stored = fresh ? valuesOf(fresh) : { ...read, ...Object.fromEntries(done.map((key) => [key, draft[key].trim()])) };
      // A saved field and any field the operator did not edit show what keryx holds now; a refused edit stays. After a
      // stale refusal (review r2 F-049) the edits stay beside the newly saved values, so a second Save replaces them on
      // purpose.
      setDraft((value) => ({ ...value, ...Object.fromEntries([...done, ...untouched].map((key) => [key, stored[key]])) }));
      setBaseline(stored);
      if (!stale) {
        setBefore(null);
        return;
      }
      if (fresh) {
        setBefore(read);
        setSectionError(`${CHANGED_ELSEWHERE} The saved values are reloaded and shown beside your edits, which are kept: check them and save again. Nothing was overwritten.`);
      } else {
        setSectionError(`${CHANGED_ELSEWHERE} The saved values could not be re-read; your edits are kept: retry the save. Nothing was overwritten.`);
      }
    } finally {
      setSaving(false);
    }
  };

  const hint = (key: AssistantConfigKey, help: string) => {
    if (config && changed(key)) return `${before !== null && before[key] !== saved[key] ? "Saved elsewhere" : "Saved"}: ${shown(key, saved[key])}`;
    return keeps(key) ? `Saved: ${shown(key, saved[key])}. A blank field keeps it.` : help;
  };
  const edit = (key: AssistantConfigKey, value: string) => setDraft((current) => ({ ...current, [key]: value }));

  return (
    <section className="settings-group" aria-labelledby={heading}>
      <h2 id={heading}>Model and timing</h2>
      <p className="settings-row-help">
        The assistant picks its models from the routing tiers. A running assistant reads some of these only when it starts: restart it to be sure.
      </p>
      {!loaded ? (
        <div className="loading-row" role="status" aria-busy="true"><Spinner /> Reading the assistant settings…</div>
      ) : (
        <>
          {FIELDS.map(({ key, label, help }) => (
            <SettingsField key={key} label={label} hint={hint(key, help)} error={errors[key]}>
              {(control) => key === "deadlineSeconds" ? (
                <input {...control} type="number" inputMode="numeric" min={0} max={3600} placeholder={keeps(key) ? saved[key] : undefined} value={draft[key]} disabled={saving}
                  onChange={(event) => edit(key, event.currentTarget.value)} />
              ) : (
                <select {...control} className="select-compact" value={draft[key]} disabled={saving} onChange={(event) => edit(key, event.currentTarget.value)}>
                  {draft[key] === "" ? <option value="">Not read</option> : null}
                  <option value="light">Light</option>
                  <option value="standard">Standard</option>
                </select>
              )}
            </SettingsField>
          ))}
          <div className="settings-actions">
            <SectionError message={sectionError} />
            <Button variant="primary" type="button" disabled={!dirty || saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save model and timing"}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

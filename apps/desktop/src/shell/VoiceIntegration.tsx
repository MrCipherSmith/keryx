// Settings → Integrations → Voice: what of Kesha Voice Kit is on this Mac, a button for each part that is missing,
// an update when npm has a newer Kesha, and how replies are read aloud and dictation hears a pause. The app runs the
// same commands the user would type (`bun add -g kesha-cli`, `kesha install …`) and shows their output; it bundles
// nothing and installs nothing on its own.

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Badge, Banner } from "../components/Status";
import { Spinner } from "../components/ui";
import { errMessage } from "../lib/format";
import { setPrefs, usePrefs } from "../lib/prefs";
import {
  isNewerVersion,
  onVoiceInstall,
  voiceInstall,
  voiceInstallCancel,
  voiceInstallStatus,
  voiceLatestVersion,
  VOICE_CHANGED,
  type KeshaInstall,
  type VoiceInstallStep,
} from "../platform/voice";

/** Every language Kesha has a voice for (`kesha install --tts`); the language you talk in need not be the app's. */
const LANGUAGES = [
  { code: "en", label: "English" },
  { code: "ru", label: "Russian" },
  { code: "es", label: "Spanish" },
  { code: "fr", label: "French" },
  { code: "it", label: "Italian" },
  { code: "pt", label: "Portuguese" },
  { code: "hi", label: "Hindi" },
  { code: "ja", label: "Japanese" },
  { code: "zh", label: "Chinese" },
] as const;

const LANGUAGE_NAME = new Map<string, string>(LANGUAGES.map(({ code, label }) => [code, label]));
const DEFAULT_LANGUAGES = ["en", "ru"];

/** Names for the voices Kesha ships that read better than their ids; any other voice shows its id. */
const VOICE_NAME: Record<string, string> = {
  "ru-giga-m01": "GigaEdge, male",
  "ru-giga-f01": "GigaEdge, female",
};

const RATES = [0.8, 0.9, 1, 1.1, 1.25, 1.5] as const;
const PAUSES = [
  { ms: 600, label: "Short (0.6 s)" },
  { ms: 1000, label: "Normal (1 s)" },
  { ms: 1500, label: "Long (1.5 s)" },
  { ms: 2500, label: "Very long (2.5 s)" },
] as const;

const LOG_LINES = 12;

export interface VoiceIntegrationApi {
  status: () => Promise<KeshaInstall>;
  install: (step: VoiceInstallStep, languages: string[]) => Promise<void>;
  cancel: () => Promise<void>;
  onOutput: (handler: (line: string) => void) => Promise<() => void>;
  /** The newest kesha on npm; null when it cannot be reached. */
  latest?: () => Promise<string | null>;
}

const hostApi: VoiceIntegrationApi = {
  status: voiceInstallStatus,
  install: voiceInstall,
  cancel: voiceInstallCancel,
  onOutput: onVoiceInstall,
  latest: voiceLatestVersion,
};

const STEP_LABEL: Record<VoiceInstallStep, string> = {
  cli: "Installing the kesha command…",
  update: "Updating Kesha, then the engine and the models already installed…",
  models: "Downloading the speech models…",
  vad: "Installing pause detection…",
  gigaam: "Downloading GigaAM…",
  cohere: "Downloading Cohere Transcribe…",
};

type PartState = "ready" | "missing" | "unsupported";

function Part({ title, help, state, detail, children }: { title: string; help: string; state: PartState; detail?: React.ReactNode; children?: React.ReactNode }) {
  const badge = state === "ready" ? "Installed" : state === "unsupported" ? "Not available here" : "Not installed";
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div className="settings-row-title">
          {title} <Badge tone={state === "ready" ? "ok" : "neutral"}>{badge}</Badge>
        </div>
        <p className="settings-row-help">{help}</p>
        {detail}
      </div>
      {children}
    </div>
  );
}

/** How the engine reported an optional model: null (an engine from before it) reads as "update Kesha first". */
function modelState(state: string | null): PartState {
  if (state === "installed") return "ready";
  return state === "unsupported" ? "unsupported" : "missing";
}

const voiceLabel = (id: string) => VOICE_NAME[id] ?? id;

export function VoiceIntegration({ api = hostApi }: { api?: VoiceIntegrationApi }) {
  const [status, setStatus] = useState<KeshaInstall | null>(null);
  const [latest, setLatest] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [running, setRunning] = useState<VoiceInstallStep | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [languages, setLanguages] = useState<string[]>(DEFAULT_LANGUAGES);
  const prefs = usePrefs();
  const alive = useRef(true);

  const reload = useCallback(() => api.status().then(
    (s) => {
      if (alive.current && s) {
        setStatus(s);
        setUnavailable(false);
        // A voice already on this Mac stays ticked, so it is never shown as missing.
        setLanguages((chosen) => [...chosen, ...s.ttsLanguages.filter((code) => !chosen.includes(code))]);
      } else if (alive.current) setUnavailable(true);
    },
    () => { if (alive.current) setUnavailable(true); },
  ), [api]);

  const checkLatest = useCallback(() => {
    if (!api.latest) return;
    api.latest().then((v) => { if (alive.current) setLatest(v ?? null); }, () => {});
  }, [api]);

  useEffect(() => {
    alive.current = true;
    void reload();
    checkLatest();
    const off = api.onOutput((line) => { if (alive.current) setLog((lines) => [...lines.slice(-(LOG_LINES - 1)), line]); }).catch(() => () => {});
    return () => {
      alive.current = false;
      void off.then((stop) => { if (typeof stop === "function") stop(); });
    };
  }, [api, reload, checkLatest]);

  const run = async (step: VoiceInstallStep) => {
    setRunning(step);
    setError(null);
    setLog([]);
    try {
      await api.install(step, step === "models" ? languages : []);
    } catch (e) {
      if (alive.current) setError(errMessage(e));
    } finally {
      await reload();
      if (alive.current) setRunning(null);
      // The composer's microphone and speaker follow what is installed, without a restart.
      window.dispatchEvent(new Event(VOICE_CHANGED));
    }
  };

  const cli = status?.cliVersion != null;
  const voices = status?.ttsLanguages ?? [];
  const missingVoices = languages.filter((code) => !voices.includes(code));
  const busy = running !== null;
  const blocked = busy || status?.macosTooOld === true;
  const updateTo = cli && status?.cliVersion && latest && isNewerVersion(latest, status.cliVersion) ? latest : null;
  const ruVoices = (status?.voices ?? []).filter((id) => id.startsWith("ru-"));
  const otherVoices = (status?.voices ?? []).filter((id) => !id.startsWith("ru-"));

  return (
    <section className="settings-group" aria-labelledby="voice-integration-title">
      <h2 id="voice-integration-title">Voice</h2>
      <p className="settings-row-help">
        Dictate a message and hear a spoken recap of the reply, through Kesha Voice Kit. Everything runs on this Mac; the audio is not sent anywhere.
        Keryx runs Kesha's own installer and shows what it prints.
      </p>
      {unavailable ? <Banner tone="neutral"><Icon name="info" size={14} /><span>Voice is set up from the Keryx app on this Mac.</span></Banner> : null}
      {status === null && !unavailable ? <div className="loading-row"><Spinner /> Checking what is installed…</div> : null}
      {status ? <>
        {!status.speechSupported ? <Banner tone="warn"><Icon name="alert" size={14} /><span>Voice needs macOS.</span></Banner> : null}
        {status.macosTooOld ? (
          <Banner tone="warn"><Icon name="alert" size={14} /><span>
            Kesha needs macOS 15 or later to install or update. What is installed already keeps working.
          </span></Banner>
        ) : null}
        {status.throughMirror ? (
          <Banner tone="info"><Icon name="info" size={14} /><span>
            This network inspects secure connections, which Kesha does not trust, so Keryx downloads the models through a mirror on this Mac
            that uses the system's certificates. Kesha still checks every file against its own hash.
          </span></Banner>
        ) : null}
        {status.speechSupported && !status.dictationSupported ? (
          <Banner tone="info"><Icon name="info" size={14} /><span>Dictation needs a Mac with Apple Silicon. Replies can still be read aloud here.</span></Banner>
        ) : null}
        {status.hint ? <Banner tone="warn" role="note"><Icon name="alert" size={14} /><span>Kesha says: {status.hint}</span></Banner> : null}

        <Part title="Kesha command" state={cli ? "ready" : "missing"}
          help={cli
            ? updateTo
              ? `kesha ${status.cliVersion}; kesha ${updateTo} is available. Updating also brings the engine and every model installed here up to date.`
              : `kesha ${status.cliVersion || "is installed"}${latest && status.cliVersion === latest ? ", the newest release" : ""}.`
            : status.bun ? "Installs the kesha command with Bun (bun add -g kesha-cli)." : "Needs Bun first: install it from bun.sh, then come back."}>
          {!cli
            ? <Button variant="primary" disabled={blocked || !status.bun} onClick={() => void run("cli")}>Install</Button>
            : updateTo
              ? <Button variant="primary" disabled={blocked || !status.bun} onClick={() => void run("update")}>Update to {updateTo}</Button>
              : null}
        </Part>

        <Part title="Speech models" state={status.engine && voices.length > 0 ? "ready" : "missing"}
          help={status.engine
            ? voices.length
              ? `Recognition is installed, with voices for: ${voices.map((code) => LANGUAGE_NAME.get(code) ?? code).join(", ")}. Tick another language to add its voice.`
              : "Recognition is installed. No voice is installed yet, so replies cannot be read aloud."
            : "The engine, speech recognition (about 0.6 GB) and a voice for each language you talk to the agent in (Russian adds about 280 MB)."}
          detail={
            <fieldset className="check-list" disabled={busy} aria-label="Voices to install">
              {LANGUAGES.map(({ code, label }) => (
                <label key={code} className="check-row">
                  <input type="checkbox" checked={languages.includes(code)}
                    onChange={(e) => setLanguages((l) => (e.target.checked ? [...l, code] : l.filter((x) => x !== code)))} />
                  {label}
                </label>
              ))}
            </fieldset>
          }>
          <Button variant={!status.engine || missingVoices.length > 0 ? "primary" : "default"}
            disabled={blocked || !cli || (status.engine && missingVoices.length === 0) || languages.length === 0}
            onClick={() => void run("models")}>
            {status.engine ? "Download voices" : "Download"}
          </Button>
        </Part>

        <Part title="Pause detection" state={status.vad ? "ready" : "missing"}
          help="A small model (2 MB) that hears where a phrase ends, so a dictation writes each phrase down as you go.">
          {status.vad ? null : <Button disabled={blocked || !cli || !status.engine} onClick={() => void run("vad")}>Install</Button>}
        </Part>

        {status.engine ? <>
          <Part title="Better Russian recognition (GigaAM)" state={modelState(status.gigaam)}
            help={status.gigaam === null
              ? "Needs Kesha 2.11 or later: update the kesha command first."
              : "GigaAM Multilingual v2 transcribes Russian with about 3% word errors instead of about 5%, and adds Belarusian, Kazakh, Uzbek and eight more languages. "
                + "Kesha sends speech in those languages to it on its own. It reads voice notes sent to the assistant; live dictation stays on the default model. About 790 MB, with pause detection."}>
            {status.gigaam === "missing"
              ? <Button disabled={blocked || !cli} onClick={() => void run("gigaam")}>Install</Button>
              : null}
          </Part>

          {status.dictationSupported ? (
            <Part title="Arabic, Chinese, Japanese, Korean, Vietnamese (Cohere)" state={modelState(status.cohere)}
              help={status.cohere === null
                ? "Needs a newer Kesha: update the kesha command first."
                : "Cohere Transcribe 2.0 Nano recognises speech in these five languages on Apple Silicon. About 530 MB."}>
              {status.cohere !== null && status.cohere !== "installed" && status.cohere !== "unsupported"
                ? <Button disabled={blocked || !cli} onClick={() => void run("cohere")}>Install</Button>
                : null}
            </Part>
          ) : null}
        </> : null}

        {status.engine && status.speechSupported ? (
          <div className="settings-row" aria-label="How replies are read">
            <div className="settings-row-text">
              <div className="settings-row-title">Reading aloud and dictation</div>
              <p className="settings-row-help">
                Text that is mostly Cyrillic is read with the Russian voice, anything else with the other one. Automatic lets Kesha choose by the text's language.
              </p>
              <div className="check-list">
                <label className="check-row">
                  Russian voice{" "}
                  <select aria-label="Russian voice" value={prefs.speechVoiceRu} onChange={(e) => setPrefs({ speechVoiceRu: e.target.value })}>
                    <option value="">Automatic</option>
                    {prefs.speechVoiceRu && !ruVoices.includes(prefs.speechVoiceRu) ? <option value={prefs.speechVoiceRu} disabled>{voiceLabel(prefs.speechVoiceRu)} — not installed</option> : null}
                    {ruVoices.map((id) => <option key={id} value={id}>{voiceLabel(id)}</option>)}
                  </select>
                </label>
                <label className="check-row">
                  Other languages{" "}
                  <select aria-label="Voice for other languages" value={prefs.speechVoiceOther} onChange={(e) => setPrefs({ speechVoiceOther: e.target.value })}>
                    <option value="">Automatic</option>
                    {prefs.speechVoiceOther && !otherVoices.includes(prefs.speechVoiceOther) ? <option value={prefs.speechVoiceOther} disabled>{voiceLabel(prefs.speechVoiceOther)} — not installed</option> : null}
                    {otherVoices.map((id) => <option key={id} value={id}>{voiceLabel(id)}</option>)}
                  </select>
                </label>
                <label className="check-row">
                  Speed{" "}
                  <select aria-label="Speaking rate" value={String(prefs.speechRate)} onChange={(e) => setPrefs({ speechRate: Number(e.target.value) })}>
                    {(RATES as readonly number[]).includes(prefs.speechRate) ? null : <option value={String(prefs.speechRate)}>{prefs.speechRate}×</option>}
                    {RATES.map((r) => <option key={r} value={String(r)}>{r === 1 ? "Normal" : `${r}×`}</option>)}
                  </select>
                </label>
                {status.dictationSupported ? (
                  <label className="check-row">
                    Pause that ends a phrase{" "}
                    <select aria-label="Dictation pause" value={String(prefs.dictationPauseMs)} disabled={!status.vad}
                      onChange={(e) => setPrefs({ dictationPauseMs: Number(e.target.value) })}>
                      {PAUSES.some((p) => p.ms === prefs.dictationPauseMs) ? null : <option value={String(prefs.dictationPauseMs)}>{prefs.dictationPauseMs} ms</option>}
                      {PAUSES.map((p) => <option key={p.ms} value={String(p.ms)}>{p.label}</option>)}
                    </select>
                  </label>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        {running ? (
          <div className="settings-row" role="status">
            <div className="settings-row-text">
              <div className="settings-row-title"><Spinner /> {STEP_LABEL[running]}</div>
              {log.length ? <pre className="out-pre" aria-label="Installer output">{log.join("\n")}</pre> : null}
            </div>
            <Button onClick={() => void api.cancel()}>Cancel</Button>
          </div>
        ) : null}
        {error ? <Banner tone="danger" role="alert"><Icon name="alert" size={14} /><span>{error}</span></Banner> : null}

        <div className="settings-actions">
          <Button disabled={busy} onClick={() => { void reload(); checkLatest(); }}><Icon name="refresh" /> Check again</Button>
        </div>
      </> : null}
    </section>
  );
}

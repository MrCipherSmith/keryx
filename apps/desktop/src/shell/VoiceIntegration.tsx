// Settings → Integrations → Voice: what of Kesha Voice Kit is on this Mac, and a button for each part
// that is missing. The app runs the same commands the user would type (`bun add -g kesha-cli`,
// `kesha install …`) and shows their output; it bundles nothing and installs nothing on its own.

import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Badge, Banner } from "../components/Status";
import { Spinner } from "../components/ui";
import { errMessage } from "../lib/format";
import { onVoiceInstall, voiceInstall, voiceInstallCancel, voiceInstallStatus, VOICE_CHANGED, type KeshaInstall, type VoiceInstallStep } from "../platform/voice";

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

const LOG_LINES = 12;

export interface VoiceIntegrationApi {
  status: () => Promise<KeshaInstall>;
  install: (step: VoiceInstallStep, languages: string[]) => Promise<void>;
  cancel: () => Promise<void>;
  onOutput: (handler: (line: string) => void) => Promise<() => void>;
}

const hostApi: VoiceIntegrationApi = { status: voiceInstallStatus, install: voiceInstall, cancel: voiceInstallCancel, onOutput: onVoiceInstall };

const STEP_LABEL: Record<VoiceInstallStep, string> = {
  cli: "Installing the kesha command…",
  models: "Downloading the speech models…",
  vad: "Installing pause detection…",
};

function Part({ title, help, state, detail, children }: { title: string; help: string; state: "ready" | "missing"; detail?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="settings-row">
      <div className="settings-row-text">
        <div className="settings-row-title">
          {title} <Badge tone={state === "ready" ? "ok" : "neutral"}>{state === "ready" ? "Installed" : "Not installed"}</Badge>
        </div>
        <p className="settings-row-help">{help}</p>
        {detail}
      </div>
      {children}
    </div>
  );
}

export function VoiceIntegration({ api = hostApi }: { api?: VoiceIntegrationApi }) {
  const [status, setStatus] = useState<KeshaInstall | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [running, setRunning] = useState<VoiceInstallStep | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [languages, setLanguages] = useState<string[]>(DEFAULT_LANGUAGES);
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

  useEffect(() => {
    alive.current = true;
    void reload();
    const off = api.onOutput((line) => { if (alive.current) setLog((lines) => [...lines.slice(-(LOG_LINES - 1)), line]); }).catch(() => () => {});
    return () => {
      alive.current = false;
      void off.then((stop) => { if (typeof stop === "function") stop(); });
    };
  }, [api, reload]);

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
        {status.throughMirror ? (
          <Banner tone="info"><Icon name="info" size={14} /><span>
            This network inspects secure connections, which Kesha does not trust, so Keryx downloads the models through a mirror on this Mac
            that uses the system's certificates. Kesha still checks every file against its own hash.
          </span></Banner>
        ) : null}
        {status.speechSupported && !status.dictationSupported ? (
          <Banner tone="info"><Icon name="info" size={14} /><span>Dictation needs a Mac with Apple Silicon. Replies can still be read aloud here.</span></Banner>
        ) : null}

        <Part title="Kesha command" state={cli ? "ready" : "missing"}
          help={cli ? `kesha ${status.cliVersion || "is installed"}.` : status.bun ? "Installs the kesha command with Bun (bun add -g kesha-cli)." : "Needs Bun first: install it from bun.sh, then come back."}>
          {cli ? null : <Button variant="primary" disabled={busy || !status.bun} onClick={() => void run("cli")}>Install</Button>}
        </Part>

        <Part title="Speech models" state={status.engine && voices.length > 0 ? "ready" : "missing"}
          help={status.engine
            ? voices.length
              ? `Recognition is installed, with voices for: ${voices.map((code) => LANGUAGE_NAME.get(code) ?? code).join(", ")}. Tick another language to add its voice.`
              : "Recognition is installed. No voice is installed yet, so replies cannot be read aloud."
            : "The engine, speech recognition (about 0.6 GB) and a voice for each language you talk to the agent in (Russian adds about 0.9 GB)."}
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
            disabled={busy || !cli || (status.engine && missingVoices.length === 0) || languages.length === 0}
            onClick={() => void run("models")}>
            {status.engine ? "Download voices" : "Download"}
          </Button>
        </Part>

        <Part title="Pause detection" state={status.vad ? "ready" : "missing"}
          help="A small model (2 MB) that hears where a phrase ends, so a dictation writes each phrase down as you go.">
          {status.vad ? null : <Button disabled={busy || !cli || !status.engine} onClick={() => void run("vad")}>Install</Button>}
        </Part>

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
          <Button disabled={busy} onClick={() => void reload()}><Icon name="refresh" /> Check again</Button>
        </div>
      </> : null}
    </section>
  );
}

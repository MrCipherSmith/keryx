// Voice through a `kesha` the user installed (Kesha Voice Kit): dictation into the composer and reading a reply aloud.
import { invoke, listen, type Unlisten } from "./backend";

export interface VoiceStatus {
  /** `kesha` is on the login-shell PATH. */
  kesha: boolean;
  /** The microphone can be transcribed here (a Mac with Apple Silicon). */
  dictation: boolean;
  /** Replies can be read aloud here (macOS). */
  speech: boolean;
}

export const voiceStatus = () => invoke<VoiceStatus>("voice_status");
/** What a running dictation reports: the recording's state, and the transcript of each phrase as it is ready. */
export type DictationEvent =
  | { kind: "preparing" }
  | { kind: "listening"; seconds: number }
  | { kind: "transcribing" }
  | { kind: "text"; text: string };

/**
 * Records phrase after phrase until `voiceDictateStop`; resolves when the dictation is over. Its text arrives through
 * `onDictation`. `silenceMs` is how long a pause ends a phrase (Kesha's own default when absent).
 */
export const voiceDictate = (silenceMs?: number) => invoke<void>("voice_dictate", { silenceMs: silenceMs ?? null });
export const onDictation = (handler: (event: DictationEvent) => void): Promise<Unlisten> => listen<DictationEvent>("voice://dictation", handler);
export const voiceDictateStop = () => invoke<void>("voice_dictate_stop");
/** How a reply is read: a voice for Russian and one for everything else (empty: Kesha picks), and the speaking rate. */
export interface SpeechOptions {
  voiceRu?: string;
  voiceOther?: string;
  rate?: number;
}

/** Reads the chunks aloud in order; resolves to false when it was stopped before the end. */
export const voiceSpeak = (chunks: string[], options: SpeechOptions = {}) =>
  invoke<boolean>("voice_speak", { chunks, voiceRu: options.voiceRu || null, voiceOther: options.voiceOther || null, rate: options.rate ?? null });
export const voiceSpeakStop = () => invoke<void>("voice_speak_stop");

/** What of Kesha Voice Kit is installed on this machine (Settings → Integrations → Voice). */
export interface KeshaInstall {
  /** Bun runs the kesha command; without it nothing can be installed from the app. */
  bun: boolean;
  /** The kesha command's version; null when it is not installed, empty when it did not say. */
  cliVersion: string | null;
  /** The engine and the speech-recognition models. */
  engine: boolean;
  /** Languages a voice is installed for. */
  ttsLanguages: string[];
  /** The voices Kesha downloaded (`ru-giga-m01`, `en-am_michael`…), not the system's own. */
  voices: string[];
  /** The pause-detection model. */
  vad: boolean;
  /** GigaAM, the better model for Russian and eleven more languages; null when the engine is too old to say. */
  gigaam: OptionalModelState | null;
  /** Cohere Transcribe for Arabic, Chinese, Japanese, Korean and Vietnamese (Apple Silicon); null as above. */
  cohere: OptionalModelState | null;
  /** What `kesha status` says needs doing, such as an engine that no longer matches the command. */
  hint: string | null;
  /** This Mac runs a macOS older than Kesha's installer accepts (it needs macOS 15). */
  macosTooOld: boolean;
  dictationSupported: boolean;
  speechSupported: boolean;
  /** This network refused Kesha's own downloads (it inspects secure connections), so they go through a mirror on this Mac. */
  throughMirror: boolean;
}

/** `installed`, `missing` or `unsupported` as the engine reports it; another word from a newer Kesha counts as not installed. */
export type OptionalModelState = string;

/**
 * `cli`: the kesha command. `update`: the command's newest release, then the engine and every part already installed.
 * `models`: the engine, recognition and the chosen voices. `vad`: pause detection. `gigaam`, `cohere`: an optional speech model.
 */
export type VoiceInstallStep = "cli" | "update" | "models" | "vad" | "gigaam" | "cohere";

export const voiceInstallStatus = () => invoke<KeshaInstall>("voice_install_status");
/** Runs one installation step to its end; its output arrives through `onVoiceInstall`. */
export const voiceInstall = (step: VoiceInstallStep, languages: string[]) => invoke<void>("voice_install", { step, languages });
export const voiceInstallCancel = () => invoke<void>("voice_install_cancel");
/** The newest release of the kesha command on npm; null when it cannot be reached. */
export const voiceLatestVersion = () => invoke<string | null>("voice_latest_version");

/** `a` is a newer release than `b` (`2.12.0` > `2.8.0`); a pre-release counts as older than its release. */
export function isNewerVersion(a: string, b: string): boolean {
  const parse = (v: string) => {
    const [core = "", pre] = v.trim().replace(/^v/, "").split("-", 2);
    return { parts: core.split(".").map((n) => Number.parseInt(n, 10) || 0), pre: pre !== undefined };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < Math.max(x.parts.length, y.parts.length); i++) {
    const d = (x.parts[i] ?? 0) - (y.parts[i] ?? 0);
    if (d !== 0) return d > 0;
  }
  return !x.pre && y.pre;
}
export const onVoiceInstall = (handler: (line: string) => void): Promise<Unlisten> => listen<string>("voice://install", handler);

/** A window event: what is installed changed, so whoever shows voice controls should ask again. */
export const VOICE_CHANGED = "keryx:voice-changed";

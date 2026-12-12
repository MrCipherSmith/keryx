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

/** Records phrase after phrase until `voiceDictateStop`; resolves when the dictation is over. Its text arrives through `onDictation`. */
export const voiceDictate = () => invoke<void>("voice_dictate");
export const onDictation = (handler: (event: DictationEvent) => void): Promise<Unlisten> => listen<DictationEvent>("voice://dictation", handler);
export const voiceDictateStop = () => invoke<void>("voice_dictate_stop");
/** Reads the chunks aloud in order; resolves to false when it was stopped before the end. */
export const voiceSpeak = (chunks: string[]) => invoke<boolean>("voice_speak", { chunks });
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
  /** The pause-detection model. */
  vad: boolean;
  dictationSupported: boolean;
  speechSupported: boolean;
  /** This network refused Kesha's own downloads (it inspects secure connections), so they go through a mirror on this Mac. */
  throughMirror: boolean;
}

/** `cli`: the kesha command. `models`: the engine, recognition and the chosen voices. `vad`: pause detection. */
export type VoiceInstallStep = "cli" | "models" | "vad";

export const voiceInstallStatus = () => invoke<KeshaInstall>("voice_install_status");
/** Runs one installation step to its end; its output arrives through `onVoiceInstall`. */
export const voiceInstall = (step: VoiceInstallStep, languages: string[]) => invoke<void>("voice_install", { step, languages });
export const voiceInstallCancel = () => invoke<void>("voice_install_cancel");
export const onVoiceInstall = (handler: (line: string) => void): Promise<Unlisten> => listen<string>("voice://install", handler);

/** A window event: what is installed changed, so whoever shows voice controls should ask again. */
export const VOICE_CHANGED = "keryx:voice-changed";

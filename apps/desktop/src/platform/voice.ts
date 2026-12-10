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

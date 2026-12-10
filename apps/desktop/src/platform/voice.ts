// Voice through a `kesha` the user installed (Kesha Voice Kit): dictation into the composer and reading a reply aloud.
import { invoke } from "./backend";

export interface VoiceStatus {
  /** `kesha` is on the login-shell PATH. */
  kesha: boolean;
  /** The microphone can be transcribed here (a Mac with Apple Silicon). */
  dictation: boolean;
  /** Replies can be read aloud here (macOS). */
  speech: boolean;
}

export const voiceStatus = () => invoke<VoiceStatus>("voice_status");
/** Records until `voiceDictateStop`; resolves to the transcript, empty when nothing was said. */
export const voiceDictate = () => invoke<string>("voice_dictate");
export const voiceDictateStop = () => invoke<void>("voice_dictate_stop");
/** Reads the chunks aloud in order; resolves to false when it was stopped before the end. */
export const voiceSpeak = (chunks: string[]) => invoke<boolean>("voice_speak", { chunks });
export const voiceSpeakStop = () => invoke<void>("voice_speak_stop");

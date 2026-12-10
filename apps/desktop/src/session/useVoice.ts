// Dictation and reading aloud for one project view; the microphone and the speakers themselves are app-wide.
import { useCallback, useEffect, useRef, useState } from "react";
import { voiceDictate, voiceDictateStop, voiceSpeak, voiceSpeakStop, voiceStatus, type VoiceStatus } from "../platform/voice";
import { speakableChunks } from "./speech";

/** `stopping`: the recording has ended and its transcript is on the way. */
export type DictationState = "idle" | "recording" | "stopping";

export interface Voice {
  /** Null until known, and when voice is not available at all. */
  status: VoiceStatus | null;
  dictation: DictationState;
  speaking: boolean;
  toggleDictation(): void;
  /** Read a reply (Markdown) aloud, replacing whatever is being read. */
  speak(markdown: string): void;
  stopSpeaking(): void;
}

interface Options {
  onText: (text: string) => void;
  /** Something the user should see: silence (`info`) or a failure (`error`). */
  onNotice: (level: "info" | "error", title: string, body?: string) => void;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useVoice({ onText, onNotice }: Options): Voice {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [dictation, setDictation] = useState<DictationState>("idle");
  const [speaking, setSpeaking] = useState(false);
  const callbacks = useRef({ onText, onNotice });
  callbacks.current = { onText, onNotice };
  const dictationRef = useRef<DictationState>("idle");
  // Only the newest reply's end clears `speaking`: an older one resolves when it is replaced.
  const utterance = useRef(0);

  useEffect(() => {
    let live = true;
    // A host without the commands (the browser dev bridge, a test double that answers null) simply has no voice.
    voiceStatus().then((s) => { if (live && s?.kesha) setStatus(s); }, () => {});
    return () => { live = false; };
  }, []);

  const stopSpeaking = useCallback(() => {
    utterance.current += 1;
    setSpeaking(false);
    void voiceSpeakStop().catch(() => {});
  }, []);

  const setDictating = (next: DictationState) => {
    dictationRef.current = next;
    setDictation(next);
  };

  const toggleDictation = useCallback(() => {
    if (dictationRef.current === "recording") {
      setDictating("stopping");
      void voiceDictateStop().catch(() => {});
      return;
    }
    if (dictationRef.current !== "idle") return;
    // The microphone would hear the reply being read.
    stopSpeaking();
    setDictating("recording");
    voiceDictate().then(
      (text) => {
        if (text.trim() === "") callbacks.current.onNotice("info", "No speech was heard");
        else callbacks.current.onText(text);
      },
      (e) => callbacks.current.onNotice("error", "Dictation failed", message(e)),
    ).finally(() => setDictating("idle"));
  }, [stopSpeaking]);

  const speak = useCallback((markdown: string) => {
    const chunks = speakableChunks(markdown);
    if (chunks.length === 0) return;
    const mine = ++utterance.current;
    setSpeaking(true);
    voiceSpeak(chunks).catch((e) => {
      if (utterance.current === mine) callbacks.current.onNotice("error", "Could not read the reply aloud", message(e));
    }).finally(() => {
      if (utterance.current === mine) setSpeaking(false);
    });
  }, []);

  return { status, dictation, speaking, toggleDictation, speak, stopSpeaking };
}

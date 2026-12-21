// Dictation and reading aloud for one project view; the microphone and the speakers themselves are app-wide.
import { useCallback, useEffect, useRef, useState } from "react";
import { onDictation, VOICE_CHANGED, voiceDictate, voiceDictateStop, voiceSpeak, voiceSpeakStop, voiceStatus, type DictationEvent, type VoiceStatus } from "../platform/voice";
import { getPrefs } from "../lib/prefs";
import { speakableChunks, wantsRecap } from "./speech";

/**
 * `preparing`: a recording is starting and hears nothing yet. `listening`: the microphone is open.
 * `transcribing`: a phrase ended at a pause; its text is on the way and nothing is heard meanwhile.
 * `stopping`: the user ended the dictation and the last text is on the way.
 */
export type DictationState = "idle" | "preparing" | "listening" | "transcribing" | "stopping";

export interface Voice {
  /** Null until known, and when voice is not available at all. */
  status: VoiceStatus | null;
  dictation: DictationState;
  /** Seconds the microphone has been open for the current phrase. */
  seconds: number;
  /** A reply is being read, or its recap is being written. */
  speaking: boolean;
  /** The recap of a reply is being written; nothing is audible yet. */
  recapping: boolean;
  /** The turn being read or recapped, when `speak` was given one; null otherwise. */
  speakingKey: number | null;
  toggleDictation(): void;
  /**
   * Read a reply (Markdown) aloud, replacing whatever is being read. With `recap`, a reply long enough to
   * be retold is first turned into a short spoken recap, and that is what is read; when the recap cannot
   * be made the reply's own prose is read instead.
   */
  speak(markdown: string, recap?: (markdown: string) => Promise<string>, key?: number): void;
  stopSpeaking(): void;
}

interface Options {
  /** The transcript of one phrase, as soon as it is ready. */
  onText: (text: string) => void;
  /** Something the user should see: silence (`info`) or a failure (`error`). */
  onNotice: (level: "info" | "error", title: string, body?: string) => void;
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function useVoice({ onText, onNotice }: Options): Voice {
  const [status, setStatus] = useState<VoiceStatus | null>(null);
  const [dictation, setDictation] = useState<DictationState>("idle");
  const [seconds, setSeconds] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [recapping, setRecapping] = useState(false);
  const [speakingKey, setSpeakingKey] = useState<number | null>(null);
  const callbacks = useRef({ onText, onNotice });
  callbacks.current = { onText, onNotice };
  const dictationRef = useRef<DictationState>("idle");
  /** Phrases heard in the running dictation; none at its end means nothing was said. */
  const heard = useRef(0);
  const listeningSince = useRef(0);
  useEffect(() => {
    if (dictation !== "listening") return;
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - listeningSince.current) / 1000)), 500);
    return () => clearInterval(timer);
  }, [dictation]);
  // Only the newest reply's end clears `speaking`: an older one resolves when it is replaced.
  const utterance = useRef(0);

  const setDictating = (next: DictationState) => {
    dictationRef.current = next;
    setDictation(next);
  };

  useEffect(() => {
    let live = true;
    // A host without the commands (the browser dev bridge, a test double that answers null) simply has no voice.
    const readStatus = () => voiceStatus().then((s) => { if (live) setStatus(s?.kesha ? s : null); }, () => {});
    void readStatus();
    // Kesha was installed or removed in Settings: the buttons follow without a restart.
    window.addEventListener(VOICE_CHANGED, readStatus);
    const onEvent = (event: DictationEvent) => {
      // Another view's dictation is not this one's, and neither is an event that outlives its dictation.
      if (!live || dictationRef.current === "idle") return;
      if (event.kind === "text") {
        heard.current += 1;
        callbacks.current.onText(event.text);
        return;
      }
      // Once the user has ended it, the recording's own states no longer say what happens next.
      if (dictationRef.current === "stopping") return;
      // kesha reports the seconds only to a terminal: here the clock runs from when the microphone opened.
      if (event.kind === "listening" && dictationRef.current !== "listening") listeningSince.current = Date.now() - event.seconds * 1000;
      setSeconds(event.kind === "listening" ? Math.floor((Date.now() - listeningSince.current) / 1000) : 0);
      setDictating(event.kind);
    };
    const unlisten = onDictation(onEvent).catch(() => () => {});
    return () => {
      live = false;
      window.removeEventListener(VOICE_CHANGED, readStatus);
      void unlisten.then((off) => { if (typeof off === "function") off(); });
    };
  }, []);

  const stopSpeaking = useCallback(() => {
    utterance.current += 1;
    setSpeaking(false);
    setRecapping(false);
    setSpeakingKey(null);
    void voiceSpeakStop().catch(() => {});
  }, []);

  const toggleDictation = useCallback(() => {
    if (dictationRef.current === "stopping") return;
    if (dictationRef.current !== "idle") {
      setDictating("stopping");
      void voiceDictateStop().catch(() => {});
      return;
    }
    // The microphone would hear the reply being read.
    stopSpeaking();
    heard.current = 0;
    setSeconds(0);
    setDictating("preparing");
    voiceDictate(getPrefs().dictationPauseMs).then(
      () => { if (heard.current === 0) callbacks.current.onNotice("info", "No speech was heard"); },
      (e) => callbacks.current.onNotice("error", "Dictation failed", message(e)),
    ).finally(() => setDictating("idle"));
  }, [stopSpeaking]);

  const speak = useCallback((markdown: string, recap?: (markdown: string) => Promise<string>, key?: number) => {
    if (speakableChunks(markdown).length === 0) return;
    const mine = ++utterance.current;
    const current = () => utterance.current === mine;
    const done = () => {
      setSpeaking(false);
      setSpeakingKey(null);
    };
    const read = (text: string) => {
      setRecapping(false);
      const chunks = speakableChunks(text);
      if (chunks.length === 0) {
        done();
        return;
      }
      const { speechVoiceRu, speechVoiceOther, speechRate } = getPrefs();
      voiceSpeak(chunks, { voiceRu: speechVoiceRu, voiceOther: speechVoiceOther, rate: speechRate }).catch((e) => {
        if (current()) callbacks.current.onNotice("error", "Could not read the reply aloud", message(e));
      }).finally(() => {
        if (current()) done();
      });
    };
    setSpeaking(true);
    setSpeakingKey(key ?? null);
    if (!recap || !wantsRecap(markdown)) {
      read(markdown);
      return;
    }
    setRecapping(true);
    recap(markdown).then(
      (text) => { if (current()) read(text.trim() === "" ? markdown : text); },
      (e) => {
        if (!current()) return;
        callbacks.current.onNotice("info", "No recap for this reply; reading it as written", message(e));
        read(markdown);
      },
    );
  }, []);

  return { status, dictation, seconds, speaking, recapping, speakingKey, toggleDictation, speak, stopSpeaking };
}

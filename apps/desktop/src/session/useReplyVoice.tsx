// Dictation and reading aloud of one conversation, for a project's session and for the assistant chat: the
// composer's two buttons, the reading of a finished reply, and the speaker button under each turn.
import { useEffect, useRef, useState } from "react";
import { useToast } from "../components/Toasts";
import { setPrefs, usePrefs } from "../lib/prefs";
import type { ComposerVoice } from "./Composer";
import { lastTurn, type TurnEnd } from "./Transcript";
import { TurnFooter } from "./TurnFooter";
import { useVoice } from "./useVoice";
import type { Item, TurnUsage } from "./reducer";

interface Options {
  sessionId: string | null;
  items: Item[];
  busy: boolean;
  replaying: boolean;
  turnUsage?: Record<number, TurnUsage> | undefined;
  /** A short spoken retelling the session's model writes; absent where this keryx cannot make one. */
  recap?: ((sessionId: string, text: string) => Promise<string>) | undefined;
  /** Put a dictated phrase into the composer's draft. */
  insertText: (text: string) => void;
}

export function useReplyVoice({ sessionId, items, busy, replaying, turnUsage, recap, insertText }: Options) {
  const prefs = usePrefs();
  const toast = useToast();
  const voice = useVoice({
    onText: insertText,
    onNotice: (level, title, body) => toast({ level, title, ...(body ? { body } : {}) }),
  });
  // Each turn's recap, once written: shown under the turn, and read again without asking the model twice.
  const [recaps, setRecaps] = useState<ReadonlyMap<string, string>>(() => new Map());
  const recapKey = (session: string, turnKey: number) => `${session}:${turnKey}`;
  const recapOf = (session: string | null, turnKey: number) => {
    if (!recap || !session) return undefined;
    const key = recapKey(session, turnKey);
    return (text: string) => {
      const known = recaps.get(key);
      if (known) return Promise.resolve(known);
      return recap(session, text).then((written) => {
        if (written.trim()) setRecaps((m) => new Map(m).set(key, written.trim()));
        return written;
      });
    };
  };
  const speakTurn = (t: TurnEnd) => {
    if (t.reply) voice.speak(t.reply, recapOf(sessionId, t.key), t.key);
  };
  // With "read replies aloud" on, a turn that ends in the conversation on screen is read at once; otherwise each
  // turn's row has a button. Switching sessions or replaying one is not a turn ending.
  const turn = useRef({ sessionId, busy });
  useEffect(() => {
    const before = turn.current;
    turn.current = { sessionId, busy };
    if (before.sessionId !== sessionId || !before.busy || busy || replaying) return;
    if (!prefs.speakReplies || !voice.status?.speech) return;
    const last = lastTurn(items);
    if (last) speakTurn(last);
  }, [sessionId, busy]);
  // Turning it on reads the reply already on screen: the button answers at once, not at the next turn's end.
  const toggleSpeakReplies = () => {
    const on = !prefs.speakReplies;
    setPrefs({ speakReplies: on });
    const last = on && !busy ? lastTurn(items) : null;
    if (last) speakTurn(last);
  };
  const renderTurnEnd = (t: TurnEnd) => {
    const playing = voice.speakingKey === t.key;
    const written = sessionId ? recaps.get(recapKey(sessionId, t.key)) : undefined;
    return (
      <TurnFooter
        key={`turn-end-${t.key}`}
        reply={t.reply}
        usage={t.openerId === null ? undefined : turnUsage?.[t.openerId]}
        recap={written}
        voice={voice.status?.speech ? {
          state: playing ? (voice.recapping ? "preparing" : "playing") : "idle",
          onPlay: () => speakTurn(t),
          onStop: voice.stopSpeaking,
        } : undefined}
      />
    );
  };
  const composerVoice: ComposerVoice | undefined = voice.status ? {
    ...(voice.status.dictation ? { dictation: { state: voice.dictation, seconds: voice.seconds, onToggle: voice.toggleDictation } } : {}),
    ...(voice.status.speech ? { speech: { enabled: prefs.speakReplies, speaking: voice.speaking, preparing: voice.recapping, onToggle: toggleSpeakReplies, onStop: voice.stopSpeaking } } : {}),
  } : undefined;
  return { voice, composerVoice, renderTurnEnd };
}

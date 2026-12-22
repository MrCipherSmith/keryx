// The rail's Assistant item shows the assistant chat's attention state (flow 541, review r1 F-005): a send to a
// project switches the window to that project, which hides the chat's own view, so an approval card or a running turn
// in it must still be seen. The host reports the state to every view (src-tauri assistant_chat.rs, `Attention`).

import { useEffect, useState } from "react";
import { assistantAttention, onAssistantAttention, type AssistantAttention } from "../platform/assistant";
import type { ProjectActivity } from "../shell/projectRail";

/** `action` while an approval or question waits for the operator, `busy` while a turn runs, else `idle`. */
export function railAttention(attention: AssistantAttention | null): ProjectActivity {
  if (!attention) return "idle";
  if (attention.pending > 0) return "action";
  return attention.turn ? "busy" : "idle";
}

/** The host calls the hook reads the state through; a test hands in its own. */
export interface AttentionChannel {
  current: () => Promise<AssistantAttention | null>;
  listen: (handler: (attention: AssistantAttention) => void) => Promise<() => void>;
}

const hostChannel: AttentionChannel = { current: assistantAttention, listen: onAssistantAttention };

/** The assistant chat's attention state as this view last heard it. */
export function useAssistantAttention(channel: AttentionChannel = hostChannel): ProjectActivity {
  const [attention, setAttention] = useState<AssistantAttention | null>(null);
  useEffect(() => {
    let alive = true;
    let off: (() => void) | null = null;
    let heard = false;
    void channel.listen((next) => {
      heard = true;
      if (alive) setAttention(next);
    }).then((unlisten) => {
      if (alive) off = unlisten;
      else unlisten();
    }, () => {});
    // The state before this view listened; a change heard meanwhile is newer and wins.
    channel.current().then((now) => {
      if (alive && !heard && now) setAttention(now);
    }, () => {});
    return () => {
      alive = false;
      off?.();
    };
  }, [channel]);
  return railAttention(attention);
}

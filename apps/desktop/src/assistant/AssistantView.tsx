import { useEffect, useRef, type ReactNode } from "react";
import { BrandMark } from "../components/BrandMark";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { AssistantChat } from "./AssistantChat";
import { AssistantStatus, type AssistantStatusProps } from "./AssistantStatus";
import { platformChatHost, useAssistantChat, type AssistantChatHost, type AssistantChatOptions } from "./useAssistantChat";

interface Props extends Omit<AssistantStatusProps, "visible"> {
  /** The chat's host; the platform unless a test gives its own. */
  chatHost?: AssistantChatHost;
  chatOptions?: AssistantChatOptions;
  /** The view is on screen. A hidden view keeps its chat (the window retains it) but raises no dialog and does not poll. */
  visible?: boolean;
  /** Beside the title: a way back (the welcome screen has no rail). */
  actions?: ReactNode;
}

/**
 * The global Assistant view (flow 541, R23): the operator assistant's chat, with the status section beside it
 * (process, sessions with the sources covered, pending requests). The chat is the app's one conversation with the
 * assistant: the view that opens last drives it, and a view that comes back finds the same session. Opening the view
 * again (the rail item, the palette) takes the chat back from another window; a view left open shows "Use here".
 */
export function AssistantView({ load, pollMs, chatHost = platformChatHost, chatOptions, visible = true, actions }: Props) {
  const chat = useAssistantChat(chatHost, chatOptions);
  const shown = useRef(visible);
  const { attach, status } = chat;
  useEffect(() => {
    const was = shown.current;
    shown.current = visible;
    if (visible && !was && status.kind === "detached") attach();
  }, [visible, status.kind, attach]);
  return (
    <div className="assistant-view">
      <div className="settings-head">
        <h1 className="assistant-title"><BrandMark className="agent-mark" /> Assistant</h1>
        <Button size="sm" onClick={() => void chat.newChat()} disabled={!chat.canStartNewChat}
          title="Start a new conversation with the assistant. The current one is kept by keryx but no longer opened.">
          <Icon name="plus" size={13} /> New chat
        </Button>
        {actions}
      </div>
      <div className="assistant-layout">
        <AssistantChat chat={chat} visible={visible} />
        <AssistantStatus load={load} pollMs={pollMs} visible={visible} />
      </div>
    </div>
  );
}

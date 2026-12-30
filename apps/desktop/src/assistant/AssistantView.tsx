import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BrandMark } from "../components/BrandMark";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Dialog } from "../components/ui";
import { AssistantChat } from "./AssistantChat";
import { AssistantStatus, type AssistantStatusProps } from "./AssistantStatus";
import { chatRequestIds } from "./pendingRequest";
import { platformChatHost, useAssistantChat, type AssistantChatHost, type AssistantChatOptions } from "./useAssistantChat";

interface Props extends Omit<AssistantStatusProps, "visible" | "chatRequests" | "chatSlot"> {
  /** The chat's host; the platform unless a test gives its own. */
  chatHost?: AssistantChatHost;
  chatOptions?: AssistantChatOptions;
  /** The view is on screen. A hidden view keeps its chat (the window retains it) but raises no dialog and does not poll. */
  visible?: boolean;
  /** Opens the task editor with a scheduled task agreed in the chat. Absent where there is no Schedules screen. */
  onSchedule?: AssistantChatOptions["onSchedule"];
  /** Beside the title: a way back (the welcome screen has no rail). */
  actions?: ReactNode;
}

/**
 * The global Assistant view (flow 541, R23): the operator assistant's chat, with the status section beside it
 * (process, sessions with the sources covered, pending requests). The chat is the app's one conversation with the
 * assistant: the view that opens last drives it, and a view that comes back finds the same session. Opening the view
 * again (the rail item, the palette) takes the chat back from another window; a view left open shows "Use here".
 * Mounted hidden (`useBackgroundAttach`), it attaches to the assistant service and shows nothing.
 */
export function AssistantView({ load, pollMs, loadPending, onOpenSettings, onOpenSession, chatHost = platformChatHost, chatOptions, visible = true, onSchedule, actions }: Props) {
  const chat = useAssistantChat(chatHost, { ...chatOptions, visible, onSchedule });
  const shown = useRef(visible);
  // A request picked in the chat's `@` popup: the status panel opens its detail (`n` makes a repeat pick a change).
  const [openRequest, setOpenRequest] = useState<{ id: string; n: number } | null>(null);
  const showRequest = useCallback((id: string) => setOpenRequest((prev) => ({ id, n: (prev?.n ?? 0) + 1 })), []);
  // The panel reads and answers the pending requests; the ones the chat was told of show above its message box as well.
  const [requestSlot, setRequestSlot] = useState<HTMLElement | null>(null);
  const { items, busy } = chat.state;
  const chatRequests = useMemo(() => chatRequestIds(items, busy), [items, busy]);
  const { attach, status } = chat;
  // What the chat hears (a message, a turn starting or ending) can change the sessions and requests the panel shows.
  const chatSignal = `${chat.state.items.length}:${chat.state.busy}`;
  // New chat on a chat that has messages asks first (review r2 F-044); an empty chat starts without asking.
  const [confirming, setConfirming] = useState(false);
  const startNewChat = () => {
    if (chat.state.items.length > 0) setConfirming(true);
    else void chat.newChat();
  };
  useEffect(() => {
    const was = shown.current;
    shown.current = visible;
    if (visible && !was && status.kind === "detached") attach();
    // A question left open in a view that is hidden would hold the Esc stack and overlayOpen() with nothing on screen.
    if (!visible) setConfirming(false);
  }, [visible, status.kind, attach]);
  // The window getting focus (coming back to the app while the Assistant view is selected) takes the chat back.
  // A project switch does not rely on it: the host tells the switched-to webview to leave the Assistant view.
  useEffect(() => {
    if (!visible || status.kind !== "detached") return;
    const takeBack = () => attach();
    window.addEventListener("focus", takeBack);
    return () => window.removeEventListener("focus", takeBack);
  }, [visible, status.kind, attach]);
  return (
    <div className="assistant-view">
      <div className="settings-head">
        <h1 className="assistant-title"><BrandMark className="agent-mark" /> Assistant</h1>
        <Button size="sm" onClick={startNewChat} disabled={!chat.canStartNewChat}
          title="Start a new conversation with the assistant. The current one is kept by keryx but no longer opened here.">
          <Icon name="plus" size={13} /> New chat
        </Button>
        {actions}
      </div>
      <div className="assistant-layout">
        <AssistantChat chat={chat} visible={visible} onOpenRequest={showRequest} requestSlot={setRequestSlot} {...(loadPending ? { loadPending } : {})} />
        <AssistantStatus load={load} pollMs={pollMs} {...(loadPending ? { loadPending } : {})} visible={visible} refreshSignal={chatSignal}
          focusRequest={openRequest} chatRequests={chatRequests} chatSlot={status.kind === "ready" ? requestSlot : null} onOpenSettings={onOpenSettings} {...(onOpenSession ? { onOpenSession } : {})} />
      </div>
      {confirming && visible ? (
        <Dialog
          title="Start a new chat?"
          icon="alert"
          tone="warn"
          onClose={() => setConfirming(false)}
          footer={
            <>
              <Button onClick={() => setConfirming(false)}>Cancel</Button>
              <Button variant="primary" data-autofocus onClick={() => { setConfirming(false); void chat.newChat(); }}>Start new chat</Button>
            </>
          }
        >
          <p>
            The current conversation is kept by keryx but is no longer opened here. Messages still waiting in its queue move
            to the new chat, paused.
          </p>
        </Dialog>
      ) : null}
    </div>
  );
}

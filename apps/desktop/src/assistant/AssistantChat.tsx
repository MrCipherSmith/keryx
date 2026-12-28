import { useEffect, useMemo, useRef } from "react";
import { Button, IconButton } from "../components/Button";
import { Icon } from "../components/Icon";
import { Banner } from "../components/Status";
import { Spinner } from "../components/ui";
import { MOD, usePrefs } from "../lib/prefs";
import { modelOption, thoughtLevelOption } from "../acp/types";
import { AskUserCard, AskUserDialog, PermissionCard } from "../session/Approvals";
import { Composer, type ComposerHandle } from "../session/Composer";
import { QueuePanel } from "../session/QueuePanel";
import { Transcript } from "../session/Transcript";
import { useReplyVoice } from "../session/useReplyVoice";
import { assistantPending, type PendingView } from "../platform/assistant";
import type { MentionData } from "./addressBook";
import { ASSISTANT_DRAFT_IDENTITY, ASSISTANT_REPLY_DRAFT_KEY, type ChatStatus } from "./assistantChatModel";
import type { AssistantChat as Chat } from "./useAssistantChat";

/** The banner each state of the chat panel shows above the transcript (plan.md, assistant chat panel matrix). */
function StatusBanner({ status, restarting, onRestart, onAttach }: {
  status: ChatStatus; restarting: boolean; onRestart: () => void; onAttach: () => void;
}) {
  switch (status.kind) {
    case "ready":
      return null;
    case "connecting":
      return (
        <Banner tone="neutral" role="status">
          <Spinner size={13} />
          <span>Starting the assistant chat…</span>
        </Banner>
      );
    case "tooOld":
      // AC16: the project window's noShell fatal never shows here; the chat says what to do instead.
      return (
        <Banner tone="warn" role="alert">
          <Icon name="alert" size={14} />
          <span>
            Update keryx to use the assistant chat. The keryx this app runs{status.found ? ` (${status.found})` : ""} does not
            know <code>--profile assistant</code>; update Keryx Desktop, which bundles a newer keryx, then check again.
          </span>
          <Button size="sm" onClick={onRestart} disabled={restarting}>Check again</Button>
        </Banner>
      );
    case "exited":
      return (
        <Banner tone="danger" role="alert">
          <Icon name="alert" size={14} />
          <span>
            The assistant chat stopped{status.code !== null ? ` (exit code ${status.code})` : ""}.{status.detail ? ` ${status.detail}` : ""}
          </span>
          <Button size="sm" variant="primary" onClick={onRestart} disabled={restarting}>
            <Icon name="refresh" size={13} /> Restart
          </Button>
        </Banner>
      );
    case "detached":
      return (
        <Banner tone="info" role="status">
          <Icon name="info" size={14} />
          <span>The assistant chat is open in another window. What you see is its last state here.</span>
          <Button size="sm" variant="primary" onClick={onAttach}>Use here</Button>
        </Banner>
      );
  }
}

/**
 * The assistant chat (flow 541, R23): the transcript, the composer and the approval cards of the app's one assistant
 * conversation. `visible`: the view is on screen; a hidden panel keeps its session but raises no dialog.
 */
export function AssistantChat({ chat, visible, loadPending = assistantPending, onOpenRequest, requestSlot }: {
  chat: Chat;
  visible: boolean;
  /** The requests waiting for the operator, for the `@` popup's "Waiting on you". */
  loadPending?: () => Promise<PendingView[]>;
  /** A request picked in the `@` popup: the panel beside the chat opens its detail. */
  onOpenRequest?: (requestId: string) => void;
  /** Takes the element above the message box where the panel beside the chat shows the project sessions' requests. */
  requestSlot?: (el: HTMLElement | null) => void;
}) {
  const prefs = usePrefs();
  const { state, status } = chat;
  const permission = visible && status.kind === "ready" ? chat.permissions[0] : undefined;
  const ask = visible && status.kind === "ready" && !permission ? chat.asks[0] : undefined;
  const inlineAsk = ask && ask.req._meta?.keryx?.irreversible !== true ? ask : undefined;
  const modalAsk = ask && !inlineAsk ? ask : undefined;
  const composer = useRef<ComposerHandle>(null);
  const { loadAddressBook } = chat;
  // The `@` popup opens only when keryx has the address book on; its requests come from the list the panel beside shows.
  const mentionSource = useMemo(() => ({
    load: async (onFirst: (data: MentionData) => void): Promise<MentionData | null> => {
      const book = await loadAddressBook();
      if (!book) return null;
      // The requests take a `keryx` process to read: the projects and sessions do not wait for them.
      onFirst({ book, pending: [] });
      return { book, pending: await loadPending().catch(() => []) };
    },
    onOpenRequest: (requestId: string) => onOpenRequest?.(requestId),
  }), [loadAddressBook, loadPending, onOpenRequest]);
  const { voice, composerVoice, renderTurnEnd } = useReplyVoice({
    sessionId: state.sessionId,
    items: state.items,
    busy: state.busy,
    replaying: state.replaying,
    turnUsage: state.turnUsage,
    recap: chat.recapReply,
    insertText: (text) => composer.current?.insertText(text),
  });
  // A hidden view's microphone would stay open with nothing on screen to show it.
  useEffect(() => {
    if (!visible && (voice.dictation === "preparing" || voice.dictation === "listening" || voice.dictation === "transcribing")) voice.toggleDictation();
  }, [visible, voice.dictation, voice.toggleDictation]);
  return (
    <section className="assistant-chat" aria-label="Assistant chat">
      <div className="session-banners">
        <StatusBanner status={status} restarting={chat.restarting} onRestart={() => void chat.restart()} onAttach={chat.attach} />
        {state.banners.map((b) => (
          <Banner key={b.id} tone={b.level === "error" ? "danger" : b.level === "warn" ? "warn" : "neutral"} role={b.level === "info" ? "status" : "alert"}>
            <Icon name={b.level === "info" ? "info" : "alert"} size={14} />
            <span>{b.text}</span>
            <IconButton size="sm" onClick={() => chat.dismissBanner(b.id)} label={`Dismiss: ${b.text.slice(0, 60)}`} title="Dismiss">
              <Icon name="x" size={12} />
            </IconButton>
          </Banner>
        ))}
      </div>
      {/* Keyed by session: item ids restart in every session, so rows must not carry state across. */}
      <Transcript
        key={state.sessionId ?? ""}
        sessionId={state.sessionId}
        items={state.items}
        busy={state.busy}
        replaying={state.replaying || (state.sessionId === null && status.kind === "connecting")}
        // A failed send keeps its text here: Edit puts it back through the composer's own send (queue and busy rules included).
        onEditMessage={(text) => chat.submit(text)}
        renderTurnEnd={renderTurnEnd}
        empty={status.kind === "ready" ? (
          <p className="assistant-chat-empty">Ask the assistant about your projects and their sessions, or have it send a message to one of them.</p>
        ) : null}
      />
      <div className="composer-dock">
        <div className="assistant-chat-requests" ref={requestSlot} />
        {permission ? <PermissionCard key={permission.id} pending={permission} modeId={state.modes?.currentModeId ?? null}
          queued={chat.permissions.length - 1} onAnswer={chat.answerPermission} /> : null}
        {inlineAsk ? <AskUserCard key={inlineAsk.id} pending={inlineAsk} queued={chat.asks.length - 1} onAnswer={chat.answerAsk} /> : null}
        {/* The project sessions' queue: Enter while the assistant answers queues the message here; it goes when the turn ends. */}
        <QueuePanel queue={state.queue} busy={state.busy} paused={state.queuePaused} onResume={chat.resumeQueue}
          onForce={chat.forceQueued} onRemove={chat.removeQueued} onEdit={chat.editQueued} />
        <Composer
          ref={composer}
          voice={composerVoice}
          projectIdentity={ASSISTANT_DRAFT_IDENTITY}
          sessionId={state.sessionId}
          replyDraftKey={ASSISTANT_REPLY_DRAFT_KEY}
          busy={state.busy}
          disabledReason={chat.disabledReason}
          replyPlaceholder={state.busy
            ? `The assistant is answering. ${prefs.sendKey === "enter" ? "Enter" : `${MOD}Return`} queues your next message`
            : "Ask the assistant"}
          mentionSource={mentionSource}
          commands={state.commands}
          modes={state.modes}
          model={modelOption(state.configOptions)}
          thoughtLevel={thoughtLevelOption(state.configOptions)}
          sendKey={prefs.sendKey}
          onSend={(text) => chat.submit(text)}
          onStop={chat.cancel}
          onMode={(id) => void chat.setMode(id)}
          onModel={(configId, value) => void chat.setModel(configId, value)}
        />
      </div>
      {modalAsk ? <AskUserDialog key={modalAsk.id} pending={modalAsk} onAnswer={chat.answerAsk} /> : null}
    </section>
  );
}

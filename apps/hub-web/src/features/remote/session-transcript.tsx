import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import { createContext, memo, useContext, useMemo, type ReactNode } from 'react';
import type { TimelineEntry } from './session-timeline';
import './session-workspace.css';

export type ChatTranscriptEntry = {
  message: ThreadMessageLike & { id: string };
  render: () => ReactNode;
};

function toMessage({ message }: ChatTranscriptEntry): ThreadMessageLike {
  return message;
}

const Entries = createContext<ReadonlyMap<string, ChatTranscriptEntry>>(new Map());

/**
 * One line, rendered again only when its entry is another object. The index of entries is rebuilt
 * whenever a line is added, which re-renders every `TranscriptMessage`; a caller that keeps the
 * entries of unchanged lines (the session library does, page by page) pays for the new lines only.
 */
const EntryView = memo(function EntryView({ entry }: { entry: ChatTranscriptEntry }) {
  return <MessagePrimitive.Root asChild>{entry.render()}</MessagePrimitive.Root>;
});

function TranscriptMessage() {
  const id = useAuiState(state => state.message.id);
  const entry = useContext(Entries).get(id);
  return entry ? <EntryView entry={entry} /> : null;
}

export type TranscriptTone = 'human' | 'assistant' | 'system' | 'tool-summary';

/**
 * The row of a transcript: the mark, who speaks, when, and what. The class names and their rules
 * (session-workspace.css) belong to this module; another feature renders a row through this
 * component and the frame below, not through the class names.
 */
export function TranscriptLine({ mark, tone, heading, time, children }: {
  mark: string;
  tone: TranscriptTone;
  heading: string;
  time?: string;
  children: ReactNode;
}) {
  return (
    <li className={'session-message ' + tone}>
      <span className="session-avatar" aria-hidden="true">{mark}</span>
      <div className="min-w-0">
        <div className="session-message-header">
          <strong>{heading}</strong>
          {time ? <span>{time}</span> : null}
        </div>
        {children}
      </div>
    </li>
  );
}

/** The text of a row, in the measure and wrapping the transcript gives a message. */
export function TranscriptContent({ children }: { children: ReactNode }) {
  return <div className="session-message-content">{children}</div>;
}

/** The titled region a transcript sits in. `className` adds the caller's own prefixed class. */
export function TranscriptFrame({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <section className={'session-transcript' + (className ? ' ' + className : '')} aria-label={label}>
      <header className="session-transcript-header">
        <h2>{label}</h2>
      </header>
      {children}
    </section>
  );
}

export function ChatTranscript({ entries, children, isRunning = false }: {
  entries: ChatTranscriptEntry[];
  children?: ReactNode;
  isRunning?: boolean;
}) {
  const indexed = useMemo(() => new Map(entries.map(entry => [entry.message.id, entry])), [entries]);
  const runtime = useExternalStoreRuntime({
    messages: entries,
    convertMessage: toMessage,
    isDisabled: true,
    isRunning,
    onNew: async () => { throw new Error("Submit through the Hub session composer"); },
  });
  return <AssistantRuntimeProvider runtime={runtime}>
    <Entries.Provider value={indexed}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Viewport className="session-transcript-body">
          <ol className="session-thread"><ThreadPrimitive.Messages components={{ Message: TranscriptMessage }} /></ol>
          {children}
        </ThreadPrimitive.Viewport>
      </ThreadPrimitive.Root>
    </Entries.Provider>
  </AssistantRuntimeProvider>;
}

function sessionMessage(entry: TimelineEntry): ChatTranscriptEntry["message"] {
  if (entry.kind === 'outcome') {
    return { id: 'command:' + entry.item.outcome.operationId, role: 'system', content: '/' + entry.item.outcome.commandName };
  }
  if (entry.kind === 'delivery') {
    return {
      id: 'delivery:' + entry.delivery.operationId, role: 'user', content: entry.delivery.text,
      createdAt: new Date(entry.delivery.submittedAt),
    };
  }
  const { role, text, createdAt, messageId } = entry.message;
  return {
    id: entry.delivery ? 'delivery:' + entry.delivery.operationId : 'message:' + messageId,
    role: role === 'human' ? 'user' : role === 'assistant' ? 'assistant' : 'system',
    content: text,
    createdAt: new Date(createdAt),
  };
}

/** Hub remains the source of truth for messages, receipts and the versioned composer. */
export function SessionTranscript({
  entries,
  renderEntry,
  children,
}: {
  entries: TimelineEntry[];
  renderEntry: (entry: TimelineEntry) => ReactNode;
  children: ReactNode;
}) {
  const views = entries.map(entry => ({ message: sessionMessage(entry), render: () => renderEntry(entry) }));
  return <ChatTranscript entries={views}>{children}</ChatTranscript>;
}

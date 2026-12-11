import { useEffect, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Markdown } from "../../components/Markdown";
import { Button, EmptyState, Notice } from "../../components/ui";
import { formatDate } from "../../i18n/format";
import type { ArchiveResponse } from "../../../../../src/hub/session-sync/contract";
import {
  ChatTranscript,
  TranscriptContent,
  TranscriptFrame,
  TranscriptLine as Line,
  type ChatTranscriptEntry,
} from "../remote/session-transcript";
import { isMissing, libraryErrorMessage } from "./api";
import { useSessionArchive, useStickyError } from "./hooks";
import { toTranscriptEntries, type TranscriptEntry } from "./transcript-model";

function Fold({ label, text }: { label: string; text: string }) {
  return (
    <details className="session-library-fold">
      <summary>{label}</summary>
      <pre>{text}</pre>
    </details>
  );
}

const MESSAGE_LOOK = {
  user: { mark: "U", tone: "human" },
  assistant: { mark: "A", tone: "assistant" },
  system: { mark: "S", tone: "system" },
} as const;

function renderEntry(entry: TranscriptEntry, t: TFunction<"library">, language: string): ReactNode {
  if (entry.kind === "unknown")
    return (
      <Line mark="?" tone="tool-summary" heading={"#" + entry.seq}>
        <Fold label={t("unknownLine")} text={entry.json} />
      </Line>
    );
  const time = entry.ts ? formatDate(entry.ts, language) : undefined;
  const withheld = entry.outputWithheld ? <p className="session-library-withheld">{t("outputWithheld")}</p> : null;
  if (entry.kind === "tool-result")
    return (
      <Line mark="T" tone="tool-summary" heading={t(entry.isError ? "toolError" : "toolResult")} time={time}>
        <Fold label={t("toolOutput")} text={entry.text} />
        {withheld}
      </Line>
    );
  const look = MESSAGE_LOOK[entry.role];
  return (
    <Line {...look} heading={entry.compaction ? t("compaction") : t("roles." + entry.role)} time={time}>
      {entry.text ? (
        <TranscriptContent>
          {/* Stored text is someone's input: only http and https links stay links. */}
          {entry.role === "assistant" ? <Markdown content={entry.text} safeLinksOnly /> : <pre>{entry.text}</pre>}
        </TranscriptContent>
      ) : null}
      {entry.toolCalls.map((call, index) => (
        <Fold key={index} label={t("toolCall", { name: call.name })} text={call.arguments} />
      ))}
      {withheld}
    </Line>
  );
}

function toChatEntry(entry: TranscriptEntry, t: TFunction<"library">, language: string): ChatTranscriptEntry {
  return {
    message: {
      id: entry.id,
      role: entry.kind === "message" ? entry.role : "system",
      content: entry.kind === "unknown" ? entry.json : entry.text,
    },
    render: () => renderEntry(entry, t, language),
  };
}

/**
 * The loaded pages as chat entries, each page converted once. A page already loaded keeps its
 * identity in the query cache when a further page arrives, so its entries, and with them the
 * rendered lines, stay the same objects: "Show more lines" costs the new lines only. A change of
 * language starts a new conversion, because the entries hold translated text.
 */
function useChatEntries(pages: readonly ArchiveResponse[] | undefined, t: TFunction<"library">, language: string) {
  const converted = useMemo(() => new WeakMap<ArchiveResponse, ChatTranscriptEntry[]>(), [t, language]);
  return useMemo(
    () =>
      (pages ?? []).flatMap((page) => {
        let entries = converted.get(page);
        if (!entries) {
          entries = toTranscriptEntries(page.generation, page.lines).map((entry) => toChatEntry(entry, t, language));
          converted.set(page, entries);
        }
        return entries;
      }),
    [pages, converted],
  );
}

/**
 * The archive of a synced session as a read-only transcript: no composer, and nothing here changes the history.
 * A 404 of an archive read is the Hub's word that the session is not this reader's to see: it is handed to
 * `onMissing`, and the lines already loaded are not shown again.
 */
export function LibraryTranscript({
  projectId,
  sessionId,
  onMissing,
}: {
  projectId: string;
  sessionId: string;
  onMissing: (error: unknown) => void;
}) {
  const { t, i18n } = useTranslation("library");
  const language = i18n.language.startsWith("ru") ? "ru" : "en";
  const { query, reload } = useSessionArchive(projectId, sessionId);
  const pages = query.data?.pages;
  // Sequence numbers restart when a session is uploaded again; a page of another generation is not mixed in.
  const current = useMemo(() => pages?.filter((page) => page.generation === pages[0]?.generation), [pages]);
  const replaced = !!pages && current?.length !== pages.length;
  const entries = useChatEntries(current, t, language);
  const firstError = useStickyError(query.isFetchNextPageError ? null : query.error, query.isSuccess);
  const more = !replaced && query.hasNextPage;
  const missing = isMissing(query.error);
  useEffect(() => {
    if (missing) onMissing(query.error);
  }, [missing]);
  if (missing) return null;
  return (
    <TranscriptFrame label={t("transcript")} className="session-library-transcript">
      {firstError != null ? (
        <div className="session-library-transcript-state">
          <Notice tone="error">
            {t("transcriptFailed")} {libraryErrorMessage(firstError)}{" "}
            <Button variant="secondary" disabled={query.isFetching} onClick={() => void query.refetch()}>
              {i18n.t("retry", { ns: "common" })}
            </Button>
          </Notice>
        </div>
      ) : query.isPending ? (
        <div className="session-library-transcript-state">
          <EmptyState>{i18n.t("loading", { ns: "common" })}</EmptyState>
        </div>
      ) : null}
      {pages && entries.length === 0 && !more && !replaced ? (
        <div className="session-library-transcript-state">
          <EmptyState>{t("transcriptEmpty")}</EmptyState>
        </div>
      ) : null}
      {entries.length > 0 || more || replaced ? (
        <ChatTranscript entries={entries}>
          {more || replaced || query.isFetchNextPageError ? (
            <div className="session-library-more">
              {replaced ? (
                <>
                  <p>{t("generationChanged")}</p>
                  <Button variant="secondary" onClick={reload}>
                    {t("reloadTranscript")}
                  </Button>
                </>
              ) : null}
              {more ? (
                <Button variant="secondary" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
                  {query.isFetchingNextPage ? t("loadingMore") : t("showMoreLines")}
                </Button>
              ) : null}
              {query.isFetchNextPageError ? (
                <p role="alert">
                  {t("transcriptMoreFailed")} {libraryErrorMessage(query.error)}
                </p>
              ) : null}
            </div>
          ) : null}
        </ChatTranscript>
      ) : null}
    </TranscriptFrame>
  );
}

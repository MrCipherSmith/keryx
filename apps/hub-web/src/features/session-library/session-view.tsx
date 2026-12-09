import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import type { SessionTombstone } from "../../../../../src/hub/session-sync/contract";
import { useHub } from "../../app/hub-context";
import { Button, EmptyState, Notice } from "../../components/ui";
import { formatDate } from "../../i18n/format";
import { isMissing, libraryErrorMessage } from "./api";
import { SessionFacts, sessionTitle } from "./facts";
import { useFocusAfterRender } from "../../components/focus";
import { useListedSession, useStickyError, useSyncedSession } from "./hooks";
import { OwnerControls } from "./owner-controls";
import { LibraryTranscript } from "./transcript";

function DeletedNotice({ tombstone }: { tombstone: SessionTombstone | null }) {
  const { t, i18n } = useTranslation("library");
  const language = i18n.language.startsWith("ru") ? "ru" : "en";
  return (
    <Notice>
      <p>
        {tombstone
          ? t("deleted." + tombstone.deletedBy, { date: formatDate(tombstone.deletedAt, language) })
          : t("deleted.unknown")}
      </p>
      <p>{t("deleted.local")}</p>
    </Notice>
  );
}

/** One synced session: what the Hub holds of it, read-only, and for its owner who can read it and delete. */
export function SyncedSessionView({
  projectId,
  sessionId,
  onBack,
  onDeleted,
}: {
  projectId: string;
  sessionId: string;
  onBack: () => void;
  onDeleted: (title: string) => void;
}) {
  const { principal } = useHub();
  const { t, i18n } = useTranslation("library");
  const read = useSyncedSession(projectId, sessionId);
  const error = useStickyError(read.error, read.isSuccess);
  const { focus, register } = useFocusAfterRender();
  useEffect(() => focus("title"), []);
  const live = read.data?.state === "live" ? read.data.session : undefined;
  // The heading takes focus on mount, before the session's own read answers. Opened from the list, its
  // row already holds the title, so the heading is read out with its name and not with a placeholder.
  const listed = useListedSession(projectId, sessionId);
  const known = live ?? (read.isPending && error == null ? listed : undefined);
  const title = known ? sessionTitle(known, t("untitled")) : t("sessionHeading");
  return (
    <div className="session-library session-library-session space-y-5">
      <Button className="session-library-back" variant="ghost" onClick={onBack}>
        <span aria-hidden="true">←</span> {t("back")}
      </Button>
      <header className="hub-page-heading">
        <div>
          <h1 ref={register("title")} tabIndex={-1}>
            {title}
          </h1>
          {live ? <SessionFacts session={live} /> : null}
        </div>
      </header>
      {error != null ? (
        <Notice tone="error">
          {isMissing(error) ? t("missing") : t("sessionLoadFailed") + " " + libraryErrorMessage(error)}{" "}
          <Button variant="secondary" disabled={read.isFetching} onClick={read.retry}>
            {i18n.t("retry", { ns: "common" })}
          </Button>
        </Notice>
      ) : read.isPending ? (
        <EmptyState>{i18n.t("loading", { ns: "common" })}</EmptyState>
      ) : null}
      {read.data?.state === "deleted" ? <DeletedNotice tombstone={read.data.tombstone} /> : null}
      {live ? (
        <>
          <p className="session-library-access">{t("readOnly")}</p>
          {live.uploadComplete ? null : <Notice>{t("uploadIncomplete")}</Notice>}
          {live.ownerId === principal.id ? (
            <OwnerControls projectId={projectId} session={live} title={title} onDeleted={() => onDeleted(title)} />
          ) : null}
          <LibraryTranscript projectId={projectId} sessionId={sessionId} onMissing={read.refuse} />
        </>
      ) : null}
    </div>
  );
}

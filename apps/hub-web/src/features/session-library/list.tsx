import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { isPerPersonSignIn, useHub } from "../../app/hub-context";
import { Button, EmptyState, Notice, PageHeading, Panel } from "../../components/ui";
import { libraryErrorMessage } from "./api";
import { SessionFacts, sessionTitle } from "./facts";
import { useFocusAfterRender } from "../../components/focus";
import { listedSessions, useStickyError, useSyncedSessionList } from "./hooks";

export function SessionList({
  projectId,
  deletedTitle,
  focusRow,
  onOpen,
}: {
  projectId: string;
  /** The title of the session just deleted: announced in the status region, which then takes focus. */
  deletedTitle: string | null;
  /** The session that was open before the list came back: its row takes focus. */
  focusRow: string | null;
  onOpen: (sessionId: string) => void;
}) {
  const { principal } = useHub();
  const { t, i18n } = useTranslation("library");
  const list = useSyncedSessionList(projectId);
  const { focus, register } = useFocusAfterRender();
  const sessions = list.data ? listedSessions(list.data.pages) : undefined;
  const loaded = sessions !== undefined;
  const focusTarget = deletedTitle !== null ? "announcer" : focusRow !== null ? "row:" + focusRow : null;
  // Asked when the list comes back and once more when its first page is on the page, never later:
  // a row that is not among the loaded ones takes no focus when a further page brings it. The first
  // page may land long after the list came back, so focus moves only while it is still inside the
  // library or lost to the page body: not from a control elsewhere the person has moved to.
  useEffect(() => {
    if (focusTarget !== null) focus(focusTarget, "library");
  }, [focusTarget, loaded]);
  // A failed next page keeps its own message beside the control; this one is for the list as a whole.
  const loadError = useStickyError(list.isFetchNextPageError ? null : list.error, list.isSuccess);
  return (
    <div ref={register("library")} className="session-library space-y-5">
      <PageHeading title={t("title")} description={t("description")} />
      <p className="session-library-access">{t("access")}</p>
      {isPerPersonSignIn(principal) ? null : <Notice>{t("sharedSignIn")}</Notice>}
      {/* Outside the panel body: as its first child, even while empty and out of flow, it would make
          the first visible child of the body a later child, which the body spaces from the one before. */}
      <div
        ref={register("announcer")}
        role="status"
        tabIndex={-1}
        data-testid="session-library-announcer"
        className="text-sm text-slate-700 empty:sr-only"
      >
        {deletedTitle === null ? "" : t("deletedNotice", { title: deletedTitle })}
      </div>
      <Panel title={t("listTitle")}>
        {loadError != null ? (
          <Notice tone="error">
            {t("loadFailed")} {libraryErrorMessage(loadError)}{" "}
            <Button variant="secondary" disabled={list.isFetching} onClick={() => void list.refetch()}>
              {i18n.t("retry", { ns: "common" })}
            </Button>
          </Notice>
        ) : list.isPending ? (
          <EmptyState>{i18n.t("loading", { ns: "common" })}</EmptyState>
        ) : null}
        {sessions && sessions.length === 0 && !list.hasNextPage ? <EmptyState>{t("empty")}</EmptyState> : null}
        {sessions && sessions.length > 0 ? (
          <ul className="session-library-rows">
            {sessions.map((session) => (
              <li key={session.id} data-testid={"synced-session-" + session.id} className="session-library-row">
                <div className="session-library-row-title">
                  <button
                    ref={register("row:" + session.id)}
                    type="button"
                    className="session-library-open"
                    onClick={() => onOpen(session.id)}
                  >
                    {sessionTitle(session, t("untitled"))}
                  </button>
                  {session.ownerId === principal.id ? <span className="session-library-badge">{t("yours")}</span> : null}
                </div>
                <SessionFacts session={session} />
              </li>
            ))}
          </ul>
        ) : null}
        {list.hasNextPage ? (
          <div className="session-library-more">
            <Button variant="secondary" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
              {list.isFetchingNextPage ? t("loadingMore") : t("showMore")}
            </Button>
            {list.isFetchNextPageError ? (
              <p role="alert">
                {t("moreFailed")} {libraryErrorMessage(list.error)}
              </p>
            ) : null}
          </div>
        ) : null}
      </Panel>
    </div>
  );
}

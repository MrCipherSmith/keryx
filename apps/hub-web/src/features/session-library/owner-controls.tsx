import { useEffect, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SessionVisibility, SyncedSession } from "../../../../../src/hub/session-sync/contract";
import { Button, Panel } from "../../components/ui";
import { deleteSession, isDefiniteRefusal, libraryErrorMessage, setSessionVisibility } from "./api";
import { useFocusAfterRender, useMounted } from "../../components/focus";
import { useLibraryCache } from "./hooks";

const VISIBILITIES: readonly SessionVisibility[] = ["private", "project"];

/** The owner's two actions on a synced session: who can read it, and deleting the Hub copy. */
export function OwnerControls({
  projectId,
  session,
  title,
  onDeleted,
}: {
  projectId: string;
  session: SyncedSession;
  title: string;
  onDeleted: () => void;
}) {
  const { t } = useTranslation("library");
  const cache = useLibraryCache(projectId);
  const ids = useId();
  const { focus, register } = useFocusAfterRender();
  const mounted = useMounted();
  const [busy, setBusy] = useState<"visibility" | "delete" | null>(null);
  const [confirming, setConfirming] = useState<"share" | "delete" | null>(null);
  const [visibilityError, setVisibilityError] = useState<{ error: unknown; wanted: SessionVisibility } | null>(null);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  const [announced, setAnnounced] = useState<SessionVisibility | null>(null);

  /**
   * A change whose reply was lost can turn out applied: once the re-read session shows the wanted
   * value, the error no longer holds. Say so through the status region, as a confirmed change does.
   */
  useEffect(() => {
    if (!visibilityError || visibilityError.wanted !== session.visibility) return;
    setVisibilityError(null);
    setAnnounced(session.visibility);
    focus("announcer", "controls");
  }, [visibilityError, session.visibility]);

  const changeVisibility = async (wanted: SessionVisibility) => {
    setBusy("visibility");
    setVisibilityError(null);
    setAnnounced(null);
    try {
      cache.sessionChanged(await setSessionVisibility(projectId, session.id, wanted));
      if (mounted.current) {
        setConfirming(null);
        setAnnounced(wanted);
        focus("announcer", "controls");
      }
    } catch (error) {
      cache.reread(session.id);
      if (mounted.current) {
        setVisibilityError({ error, wanted });
        setConfirming(null);
        focus("choice:" + wanted, "controls");
      }
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const choose = (wanted: SessionVisibility) => {
    if (wanted === session.visibility) return;
    if (wanted === "private") return void changeVisibility(wanted);
    setVisibilityError(null);
    setConfirming("share");
    focus("cancel");
  };

  const remove = async () => {
    setBusy("delete");
    setDeleteError(null);
    setAnnounced(null);
    try {
      const tombstone = await deleteSession(projectId, session.id);
      // Read before the cache write: that write takes these controls off the page.
      const shown = mounted.current;
      cache.sessionDeleted(session.id, tombstone);
      if (shown) onDeleted();
    } catch (error) {
      cache.reread(session.id);
      if (mounted.current) {
        setDeleteError(error);
        setConfirming(null);
        focus("delete", "controls");
      }
    } finally {
      if (mounted.current) setBusy(null);
    }
  };

  const failure = (lead: string, error: unknown) => (
    <p role="alert" className="session-library-error">
      {lead} {libraryErrorMessage(error)}
      {isDefiniteRefusal(error) ? "" : " " + t("uncertain")}
    </p>
  );
  const cancel = (returnTo: string) => (
    <Button
      ref={register("cancel")}
      variant="secondary"
      disabled={busy !== null}
      onClick={() => {
        setConfirming(null);
        focus(returnTo);
      }}
    >
      {t("cancel")}
    </Button>
  );

  return (
    <Panel title={t("controlsTitle")}>
      <div ref={register("controls")} className="session-library-controls">
        <div
          ref={register("announcer")}
          role="status"
          tabIndex={-1}
          data-testid="synced-session-announcer"
          className="text-sm text-slate-700 empty:sr-only"
        >
          {/* Going back to private is sent at once, with no confirm button to carry "Saving…". */}
          {announced !== null
            ? t("visibilityChanged." + announced, { title })
            : busy === "visibility" && confirming === null
              ? t("saving")
              : ""}
        </div>
        <section className="session-library-control">
          <p id={ids + "-visibility"} className="session-library-label">
            {t("visibilityLabel")}
          </p>
          <div role="group" aria-labelledby={ids + "-visibility"} className="session-library-choice">
            {VISIBILITIES.map((value) => (
              <Button
                key={value}
                ref={register("choice:" + value)}
                variant="secondary"
                aria-pressed={session.visibility === value}
                disabled={busy !== null}
                onClick={() => choose(value)}
              >
                {t("visibilityChoice." + value)}
              </Button>
            ))}
          </div>
          {confirming === "share" ? (
            <div role="group" aria-labelledby={ids + "-share"} className="session-library-confirm">
              <p id={ids + "-share"}>{t("shareConfirm", { title })}</p>
              <div className="session-library-actions">
                <Button disabled={busy !== null} onClick={() => void changeVisibility("project")}>
                  {busy === "visibility" ? t("saving") : t("shareConfirmAction")}
                </Button>
                {cancel("choice:project")}
              </div>
            </div>
          ) : null}
          {visibilityError ? failure(t("visibilityFailed"), visibilityError.error) : null}
        </section>
        <section className="session-library-control">
          {confirming === "delete" ? (
            <div role="group" aria-labelledby={ids + "-delete"} className="session-library-confirm">
              <p id={ids + "-delete"}>{t("deleteConfirm", { title })}</p>
              <div className="session-library-actions">
                <Button variant="danger" disabled={busy !== null} onClick={() => void remove()}>
                  {busy === "delete" ? t("deleting") : t("deleteConfirmAction")}
                </Button>
                {cancel("delete")}
              </div>
            </div>
          ) : (
            <div className="session-library-actions">
              <Button
                ref={register("delete")}
                variant="danger"
                disabled={busy !== null}
                onClick={() => {
                  setDeleteError(null);
                  setConfirming("delete");
                  focus("cancel");
                }}
              >
                {t("delete")}
              </Button>
            </div>
          )}
          {deleteError != null ? failure(t("deleteFailed"), deleteError) : null}
        </section>
      </div>
    </Panel>
  );
}

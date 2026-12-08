import { useState } from "react";
import { useHub } from "../../app/hub-context";
import { SessionList } from "./list";
import { SyncedSessionView } from "./session-view";
import "./session-library.css";

/** The session library of the open project: the list, or the session the address names. */
export function SessionLibraryView() {
  const { projectId, location, navigate } = useHub();
  const openId = location.syncedSessionId;
  const [deletedTitle, setDeletedTitle] = useState<string | null>(null);
  const [shownId, setShownId] = useState(openId);
  const [leftId, setLeftId] = useState<string | null>(null);
  // Followed from the location, not from the page's own Back: the browser's Back and a changed address
  // leave an open session too, and the list then returns focus to the same row.
  if (shownId !== openId) {
    setShownId(openId);
    if (openId) setDeletedTitle(null);
    else setLeftId(shownId ?? null);
  }
  if (!projectId) return null;
  if (openId)
    return (
      // Keyed by the session: nothing of one open session, a request in flight included, reaches the next.
      <SyncedSessionView
        key={openId}
        projectId={projectId}
        sessionId={openId}
        onBack={() => navigate({ syncedSessionId: undefined })}
        onDeleted={(title) => {
          setDeletedTitle(title);
          navigate({ syncedSessionId: undefined });
        }}
      />
    );
  return (
    <SessionList
      projectId={projectId}
      deletedTitle={deletedTitle}
      focusRow={leftId}
      onOpen={(sessionId) => {
        setDeletedTitle(null);
        navigate({ syncedSessionId: sessionId });
      }}
    />
  );
}

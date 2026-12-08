import { useState } from "react";
import { useHub } from "../../app/hub-context";
import { SessionList, type ListFocus } from "./list";
import { SyncedSessionView } from "./session-view";
import "./session-library.css";

/** The session library of the open project: the list, or the session the address names. */
export function SessionLibraryView() {
  const { projectId, location, navigate } = useHub();
  const [deletedTitle, setDeletedTitle] = useState<string | null>(null);
  const [listFocus, setListFocus] = useState<ListFocus>(null);
  if (!projectId) return null;
  const openId = location.syncedSessionId;
  if (openId)
    return (
      // Keyed by the session: nothing of one open session, a request in flight included, reaches the next.
      <SyncedSessionView
        key={openId}
        projectId={projectId}
        sessionId={openId}
        onBack={() => {
          setDeletedTitle(null);
          setListFocus({ row: openId });
          navigate({ syncedSessionId: undefined });
        }}
        onDeleted={(title) => {
          setDeletedTitle(title);
          setListFocus("announcer");
          navigate({ syncedSessionId: undefined });
        }}
      />
    );
  return (
    <SessionList
      projectId={projectId}
      deletedTitle={deletedTitle}
      initialFocus={listFocus}
      onOpen={(sessionId) => {
        setDeletedTitle(null);
        setListFocus(null);
        navigate({ syncedSessionId: sessionId });
      }}
    />
  );
}

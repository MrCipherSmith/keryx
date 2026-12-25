import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { remoteGet, type Control } from "../../api/remote";
import { sessionPath } from "../../api/remote-hooks";
import { useHub } from "../../app/hub-context";

type SessionRef = Pick<Control["SessionRecord"], "projectId" | "sessionId" | "state">;

/**
 * A session's state as the lists say it. A record stays "opening" when the machine refused to open it (or was revoked
 * first), so the state alone would promise a session that never comes. Asked only for a session that is opening.
 */
export function SessionState({ session, machineRevoked = false }: { session: SessionRef; machineRevoked?: boolean }) {
  const { scopeKey } = useHub();
  const { t } = useTranslation("remote");
  const opening = session.state === "opening";
  const status = useQuery({
    queryKey: [scopeKey, session.projectId, "remote", "opening-status", session.sessionId],
    queryFn: ({ signal }) =>
      remoteGet<{ errorCode: string | null }>(sessionPath(session.projectId, session.sessionId) + "/opening-status", signal),
    enabled: opening && !machineRevoked,
  });
  if (opening && (machineRevoked || status.data?.errorCode)) return <>{t("sessionOpeningFailed")}</>;
  return <>{t("states." + session.state, { defaultValue: session.state })}</>;
}

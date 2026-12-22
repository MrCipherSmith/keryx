import { useTranslation } from "react-i18next";
import type { SyncedSession } from "../../../../../src/hub/session-sync/contract";
import { formatDate } from "../../i18n/format";

const SHORT_COMMIT_LENGTH = 7;

export function sessionTitle(session: SyncedSession, untitled: string) {
  return session.title.trim() || untitled;
}

/** What the list and the open session both say about a session: visibility, owner, machine, sync time, git state. */
export function SessionFacts({ session }: { session: SyncedSession }) {
  const { t, i18n } = useTranslation("library");
  const language = i18n.language.startsWith("ru") ? "ru" : "en";
  const { branch, head } = session.git;
  const git = branch && head ? t("git", { branch, commit: head.slice(0, SHORT_COMMIT_LENGTH) }) : branch || head.slice(0, SHORT_COMMIT_LENGTH);
  return (
    <p className="session-library-facts">
      <span className="session-library-visibility">{t("visibilityShown." + session.visibility)}</span>
      <span>{t("owner", { owner: session.ownerLabel })}</span>
      <span>{t("machine", { machine: session.origin.machineLabel })}</span>
      <span>{t("synced", { date: formatDate(session.syncedAt, language) })}</span>
      {git ? <span>{git}</span> : null}
    </p>
  );
}

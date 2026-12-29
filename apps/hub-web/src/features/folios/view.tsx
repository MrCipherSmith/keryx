import { useId, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Copy } from "lucide-react";
import type { DeleteFolioResponse, FolioAccess, FolioResponse, HiddenFolio, HubFolio, ListFoliosResponse } from "../../../../../src/hub/folios/wire";
import { FOLIO_ACCESS, folioAccessPath, folioPagePath, folioPath, foliosPath } from "../../../../../src/hub/folios/wire";
import { HUB_API_PREFIX } from "../../../../../src/hub/session-sync/wire";
import { ApiError, deleteJson, errorMessage, getJson, postJson } from "../../api/client";
import { useHub } from "../../app/hub-context";
import { useFocusAfterRender } from "../../components/focus";
import { Button, EmptyState, Notice, PageHeading, Panel } from "../../components/ui";
import { formatDate } from "../../i18n/format";
import "./folios.css";

/** A route of the contract without the /hub/v1 prefix, which the client adds. */
const underClient = (path: string) => path.slice(HUB_API_PREFIX.length);
const keys = {
  list: (scopeKey: number, projectId: string) => [scopeKey, "folios", projectId] as const,
  one: (scopeKey: number, projectId: string, folioId: string) => [scopeKey, "folio", projectId, folioId] as const,
};

/** The folios of the open project: the list, or the folio the address names. */
export function FoliosView() {
  const { projectId, location, navigate } = useHub();
  const [deleted, setDeleted] = useState<string | null>(null);
  if (!projectId) return null;
  const open = (folioId: string | undefined, deletedTitle: string | null = null) => {
    setDeleted(deletedTitle);
    navigate({ folioId });
  };
  return location.folioId ? (
    // Keyed by the folio: a request or a question left open for one never reaches the next.
    <FolioPage key={location.folioId} projectId={projectId} folioId={location.folioId} onClose={(title) => open(undefined, title)} />
  ) : (
    <FolioList projectId={projectId} deletedTitle={deleted} onOpen={(id) => open(id)} />
  );
}

function FolioFacts({ folio }: { folio: HubFolio }) {
  const { t, i18n } = useTranslation("folios");
  return (
    <p className="folio-facts">
      <span className="folio-access">{t("accessShown." + folio.access)}</span>
      <span>{t("owner", { owner: folio.ownerLabel })}</span>
      <span>{t("updated", { date: formatDate(folio.updatedAt, i18n.language.startsWith("ru") ? "ru" : "en") })}</span>
    </p>
  );
}

function FolioList({ projectId, deletedTitle, onOpen }: { projectId: string; deletedTitle: string | null; onOpen: (id: string) => void }) {
  const { scopeKey } = useHub();
  const { t, i18n } = useTranslation("folios");
  const list = useQuery({
    networkMode: "always",
    queryKey: keys.list(scopeKey, projectId),
    queryFn: async ({ signal }) => (await getJson<ListFoliosResponse>(underClient(foliosPath(projectId)), signal)),
  });
  return (
    <div className="folios space-y-5">
      <PageHeading title={t("title")} description={t("description")} />
      <p role="status" className="empty:sr-only">{deletedTitle === null ? "" : t("deleted", { title: deletedTitle })}</p>
      <Panel title={t("listTitle")}>
        {list.error ? (
          <Notice tone="error">
            {t("loadFailed")} {errorMessage(list.error)}{" "}
            <Button variant="secondary" disabled={list.isFetching} onClick={() => void list.refetch()}>{i18n.t("retry", { ns: "common" })}</Button>
          </Notice>
        ) : list.isPending ? (
          <EmptyState>{i18n.t("loading", { ns: "common" })}</EmptyState>
        ) : null}
        {list.data?.folios.length === 0 ? <EmptyState>{t("empty")}</EmptyState> : null}
        {list.data && list.data.folios.length > 0 ? (
          <ul className="folio-rows">
            {list.data.folios.map((folio) => (
              <li key={folio.id}>
                <button type="button" className="folio-open" onClick={() => onOpen(folio.id)}>{folio.title}</button>
                <FolioFacts folio={folio} />
              </li>
            ))}
          </ul>
        ) : null}
      </Panel>
      {list.data?.hidden?.length ? <HiddenFolios projectId={projectId} hidden={list.data.hidden} /> : null}
    </div>
  );
}

/** For an operator: private folios of other people, which keep the project from being deleted. They can be deleted, not opened. */
function HiddenFolios({ projectId, hidden }: { projectId: string; hidden: HiddenFolio[] }) {
  const { scopeKey } = useHub();
  const { t, i18n } = useTranslation("folios");
  const client = useQueryClient();
  const id = useId();
  const { focus, register } = useFocusAfterRender();
  const [asking, setAsking] = useState<string | null>(null);
  const remove = useMutation({
    networkMode: "always",
    mutationFn: (folioId: string) => deleteJson<DeleteFolioResponse>(underClient(folioPath(projectId, folioId))),
    // Read again after a failure too: the answer may have been lost after the deletion.
    onSettled: () => {
      setAsking(null);
      return client.invalidateQueries({ queryKey: keys.list(scopeKey, projectId) });
    },
  });
  const locale = i18n.language.startsWith("ru") ? "ru" : "en";
  return (
    <Panel title={t("hiddenTitle")} description={t("hiddenDescription")}>
      <ul className="folio-rows">
        {hidden.map((folio) => {
          const about = { owner: folio.ownerLabel, date: formatDate(folio.updatedAt, locale) };
          return (
            <li key={folio.id}>
              <p className="folio-facts" id={`${id}-${folio.id}`}>
                <span>{t("owner", about)}</span>
                <span>{t("updated", about)}</span>
              </p>
              {asking === folio.id ? (
                <div role="group" aria-label={t("hiddenConfirm", about)} className="folio-confirm">
                  <p>{t("hiddenConfirm", about)}</p>
                  <div className="folio-actions">
                    <Button variant="danger" disabled={remove.isPending} onClick={() => remove.mutate(folio.id)}>{t("deleteConfirmAction")}</Button>
                    <Button ref={register("cancel")} variant="secondary" disabled={remove.isPending} onClick={() => { setAsking(null); focus(folio.id); }}>{i18n.t("cancel", { ns: "common" })}</Button>
                  </div>
                </div>
              ) : (
                <Button ref={register(folio.id)} variant="danger" disabled={remove.isPending} aria-describedby={`${id}-${folio.id}`} onClick={() => { remove.reset(); setAsking(folio.id); focus("cancel"); }}>{t("delete")}</Button>
              )}
            </li>
          );
        })}
      </ul>
      {remove.error ? <p role="alert" className="folio-error">{t("changeFailed")} {errorMessage(remove.error)}</p> : null}
    </Panel>
  );
}

function FolioPage({ projectId, folioId, onClose }: { projectId: string; folioId: string; onClose: (deletedTitle: string | null) => void }) {
  const { scopeKey, principal } = useHub();
  const { t, i18n } = useTranslation("folios");
  const query = useQuery({
    networkMode: "always",
    queryKey: keys.one(scopeKey, projectId, folioId),
    queryFn: async ({ signal }) => (await getJson<FolioResponse>(underClient(folioPath(projectId, folioId)), signal)).folio,
  });
  const folio = query.data;
  const back = <Button variant="secondary" onClick={() => onClose(null)}>{t("back")}</Button>;
  // A refused re-read hides the page: its owner took it back. A Hub that did not answer says nothing about access.
  const refused = query.error instanceof ApiError && query.error.status >= 400 && query.error.status < 500;
  if (!folio || refused)
    return (
      <div className="folios space-y-5">
        {back}
        {query.error ? (
          <Notice tone="error">
            {t("openFailed")} {errorMessage(query.error)}{" "}
            <Button variant="secondary" disabled={query.isFetching} onClick={() => void query.refetch()}>{i18n.t("retry", { ns: "common" })}</Button>
          </Notice>
        ) : (
          <EmptyState>{i18n.t("loading", { ns: "common" })}</EmptyState>
        )}
      </div>
    );
  return (
    <div className="folios space-y-5">
      {back}
      <PageHeading title={folio.title} description={<FolioFacts folio={folio} />} />
      {folio.mine || principal.role === "operator" ? (
        <FolioControls folio={folio} onDeleted={() => onClose(folio.title)} />
      ) : (
        <CopyLink url={folio.url} />
      )}
      {/* A page a model wrote. The Hub serves it under a policy of its own; the frame gives it no origin and no way out either. */}
      <iframe key={folio.version} className="folio-frame" title={folio.title} src={folioPagePath(projectId, folioId)} sandbox="allow-scripts" referrerPolicy="no-referrer" />
    </div>
  );
}

function CopyLink({ url }: { url: string }) {
  const { t } = useTranslation("folios");
  const [copied, setCopied] = useState<{ url: string; ok: boolean } | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied({ url, ok: true });
    } catch {
      setCopied({ url, ok: false });
    }
  };
  return (
    <div className="folio-actions">
      <Button variant="secondary" onClick={() => void copy()}>
        <Copy size={14} aria-hidden="true" />
        {t("copy")}
      </Button>
      {/* Told for the link it was about: another access level gives another link. */}
      <span role="status">{copied?.url !== url ? "" : copied.ok ? t("copied") : t("copyFailed", { url })}</span>
    </div>
  );
}

/** What the owner decides, and the one thing an operator may do with a folio of another person: take it down. */
function FolioControls({ folio, onDeleted }: { folio: HubFolio; onDeleted: () => void }) {
  const { scopeKey } = useHub();
  const { t, i18n } = useTranslation("folios");
  const client = useQueryClient();
  const id = useId();
  const { focus, register } = useFocusAfterRender();
  const [asking, setAsking] = useState<"link" | "delete" | null>(null);
  const one = keys.one(scopeKey, folio.projectId, folio.id);
  const list = keys.list(scopeKey, folio.projectId);
  const settle = (returnTo: string) => {
    setAsking(null);
    focus(returnTo);
  };
  const access = useMutation({
    networkMode: "always",
    mutationFn: async (wanted: FolioAccess) => (await postJson<FolioResponse>(underClient(folioAccessPath(folio.projectId, folio.id)), { access: wanted })).folio,
    onSuccess: (next) => {
      client.setQueryData(one, next);
      void client.invalidateQueries({ queryKey: list });
    },
    // The answer may have been lost after the change was made, so what holds now is read again.
    onError: () => void client.invalidateQueries({ queryKey: one }),
    onSettled: (_next, _error, wanted) => settle("access:" + wanted),
  });
  const remove = useMutation({
    networkMode: "always",
    mutationFn: () => deleteJson<DeleteFolioResponse>(underClient(folioPath(folio.projectId, folio.id))),
    onSuccess: () => {
      onDeleted();
      client.removeQueries({ queryKey: one });
      void client.invalidateQueries({ queryKey: list });
    },
    onError: () => {
      void client.invalidateQueries({ queryKey: one });
      settle("delete");
    },
  });
  const busy = access.isPending || remove.isPending;
  const ask = (what: "link" | "delete") => {
    access.reset();
    remove.reset();
    setAsking(what);
    focus("cancel");
  };
  const choose = (wanted: FolioAccess) => {
    if (wanted === folio.access) return;
    if (wanted === "link") ask("link");
    else access.mutate(wanted);
  };
  const error = access.error ?? remove.error;
  return (
    <Panel title={folio.mine ? t("accessTitle") : t("operatorTitle")} description={folio.mine && folio.sharedOwner ? t("sharedOwner") : undefined}>
      <div className="folio-controls">
        {folio.mine ? (
          <>
            <div role="group" aria-label={t("accessTitle")} className="folio-actions">
              {FOLIO_ACCESS.map((value) => (
                <Button key={value} ref={register("access:" + value)} variant="secondary" aria-pressed={folio.access === value} disabled={busy} onClick={() => choose(value)}>
                  {t("access." + value)}
                </Button>
              ))}
            </div>
            <p>{t("accessHint." + (folio.access === "private" && folio.sharedOwner ? "privateShared" : folio.access))}</p>
          </>
        ) : null}
        {asking ? (
          <div role="group" aria-labelledby={id} className="folio-confirm">
            <p id={id}>{t(asking === "link" ? "linkConfirm" : "deleteConfirm", { title: folio.title })}</p>
            <div className="folio-actions">
              {asking === "link" ? (
                <Button disabled={busy} onClick={() => access.mutate("link")}>{t("linkConfirmAction")}</Button>
              ) : (
                <Button variant="danger" disabled={busy} onClick={() => remove.mutate()}>{t("deleteConfirmAction")}</Button>
              )}
              <Button ref={register("cancel")} variant="secondary" disabled={busy} onClick={() => settle(asking === "link" ? "access:link" : "delete")}>{i18n.t("cancel", { ns: "common" })}</Button>
            </div>
          </div>
        ) : null}
        {error ? <p role="alert" className="folio-error">{t("changeFailed")} {errorMessage(error)}</p> : null}
        <div className="folio-actions">
          <CopyLink url={folio.url} />
          <Button ref={register("delete")} variant="danger" disabled={busy || asking === "delete"} onClick={() => ask("delete")}>{t("delete")}</Button>
        </div>
      </div>
    </Panel>
  );
}

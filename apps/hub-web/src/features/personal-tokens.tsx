import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError, deleteJson, errorMessage, getJson, postJson } from "../api/client";
import type {
  CreatePersonalTokenResponse,
  ListPersonalTokensResponse,
  PersonalToken,
  RevokePersonalTokenResponse,
} from "../../../../src/hub/session-sync/contract";
import { useHub } from "../app/hub-context";
import { Button, EmptyState, Field, Input, Notice, PageHeading, Panel } from "../components/ui";
import { formatDate } from "../i18n/format";

const NAME_MAX = 100;
const path = "/personal-tokens";

/** The value lives in component state only: never in a query cache, a draft store, storage or a log. */
type ShownValue = { tokenId: string; value: string };

function without(errors: Record<string, true>, id: string) {
  return Object.fromEntries(Object.entries(errors).filter(([key]) => key !== id)) as Record<string, true>;
}

function isAbort(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

export function PersonalTokensView() {
  const { principal, scopeKey } = useHub();
  const { t, i18n } = useTranslation("tokens");
  const client = useQueryClient();
  const personal = principal.kind === "human" && !!principal.issuer && !!principal.subject;
  const key = [scopeKey, "personal-tokens", principal.id];
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const list = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => getJson<ListPersonalTokensResponse>(path, signal),
    enabled: personal,
  });
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<unknown>(null);
  const [shown, setShown] = useState<ShownValue | null>(null);
  const [copy, setCopy] = useState<"idle" | "done" | "failed">("idle");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeErrors, setRevokeErrors] = useState<Record<string, true>>({});
  const language = i18n.language.startsWith("ru") ? "ru" : "en";

  if (!personal)
    return (
      <div className="space-y-5">
        <PageHeading title={t("title")} />
        <Panel title={t("sharedTitle")}>
          <p className="text-sm leading-relaxed text-slate-700">{t("shared")}</p>
        </Panel>
      </div>
    );

  const tokens = list.data?.tokens;
  const canCreate = !!tokens && !creating;

  const upsert = (token: PersonalToken, created: boolean) =>
    client.setQueryData<ListPersonalTokensResponse>(key, (old) => {
      const current = old?.tokens ?? [];
      return {
        tokens: created
          ? [token, ...current.filter((item) => item.id !== token.id)]
          : current.map((item) => (item.id === token.id ? token : item)),
      };
    });

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!canCreate) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(true);
      return;
    }
    setNameError(false);
    setCreating(true);
    setCreateError(null);
    try {
      const result = await postJson<CreatePersonalTokenResponse>(path, { name: trimmed });
      if (!mounted.current) return;
      upsert(result.token, true);
      setShown({ tokenId: result.token.id, value: result.value });
      setCopy("idle");
      setName("");
    } catch (error) {
      if (!mounted.current || isAbort(error)) return;
      setCreateError(error);
    } finally {
      if (mounted.current) setCreating(false);
    }
  };

  const revoke = async (token: PersonalToken) => {
    setRevoking(token.id);
    setRevokeErrors((current) => without(current, token.id));
    try {
      const result = await deleteJson<RevokePersonalTokenResponse>(
        path + "/" + encodeURIComponent(token.id),
      );
      if (!mounted.current) return;
      upsert(result.token, false);
      setConfirming(null);
      setShown((current) => (current?.tokenId === token.id ? null : current));
    } catch (error) {
      if (!mounted.current || isAbort(error)) return;
      setRevokeErrors((current) => ({ ...current, [token.id]: true }));
      setConfirming(null);
    } finally {
      if (mounted.current) setRevoking(null);
    }
  };

  const copyValue = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      if (mounted.current) setCopy("done");
    } catch {
      if (mounted.current) setCopy("failed");
    }
  };

  const createMessage = () => {
    if (createError instanceof ApiError) {
      if (createError.code === "token-limit-reached") return t("limitReached");
      if (createError.code === "individual-account-required") return t("individualRequired");
    }
    return t("createFailed") + " " + errorMessage(createError);
  };

  return (
    <div className="space-y-5">
      <PageHeading title={t("title")} description={t("description")} />
      {shown ? (
        <Panel title={t("valueTitle")}>
          <div className="space-y-3">
            <Field label={t("valueLabel")}>
              <Input
                readOnly
                value={shown.value}
                autoComplete="off"
                onFocus={(event) => event.currentTarget.select()}
              />
            </Field>
            <p className="text-sm font-medium text-slate-800">{t("valueOnce")}</p>
            <p className="text-sm text-slate-600">{t("valueUse")}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" onClick={() => void copyValue(shown.value)}>
                {t("copy")}
              </Button>
              <Button variant="ghost" onClick={() => setShown(null)}>
                {t("dismissValue")}
              </Button>
              {copy === "done" ? <span role="status">{t("copied")}</span> : null}
            </div>
            {copy === "failed" ? <Notice tone="error">{t("copyFailed")}</Notice> : null}
          </div>
        </Panel>
      ) : null}
      <Panel title={t("createTitle")}>
        <form noValidate className="space-y-3" onSubmit={(event) => void create(event)}>
          <Field label={t("name")} hint={t("nameHint")}>
            <Input
              value={name}
              maxLength={NAME_MAX}
              autoComplete="off"
              onChange={(event) => {
                setName(event.target.value);
                setNameError(false);
              }}
            />
          </Field>
          {nameError ? <Notice tone="error">{t("nameRequired")}</Notice> : null}
          {createError != null ? <Notice tone="error">{createMessage()}</Notice> : null}
          <Button type="submit" disabled={!canCreate}>
            {creating ? t("creating") : t("create")}
          </Button>
        </form>
      </Panel>
      <Panel title={t("listTitle")}>
        {list.isPending ? (
          <EmptyState>{i18n.t("loading", { ns: "common" })}</EmptyState>
        ) : list.error ? (
          <Notice tone="error">
            {t("loadFailed")}{" "}
            <Button variant="secondary" onClick={() => void list.refetch()}>
              {i18n.t("retry", { ns: "common" })}
            </Button>
          </Notice>
        ) : tokens && tokens.length === 0 ? (
          <EmptyState>{t("empty")}</EmptyState>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th scope="col">{t("columnName")}</th>
                <th scope="col">{t("columnCreated")}</th>
                <th scope="col">{t("columnLastUsed")}</th>
                <th scope="col">{t("columnState")}</th>
                <th scope="col">
                  <span className="sr-only">{t("revoke")}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {tokens?.map((token) => (
                <tr key={token.id} data-testid={"personal-token-" + token.id}>
                  <td>{token.name}</td>
                  <td>{formatDate(token.createdAt, language)}</td>
                  <td>
                    {token.lastUsedAt ? formatDate(token.lastUsedAt, language) : t("neverUsed")}
                  </td>
                  <td>
                    {token.revokedAt
                      ? t("revoked", { date: formatDate(token.revokedAt, language) })
                      : t("active")}
                  </td>
                  <td>
                    {token.revokedAt ? null : confirming === token.id ? (
                      <div className="space-y-2">
                        <p>{t("revokeConfirm", { name: token.name })}</p>
                        <div className="flex flex-wrap gap-2">
                          <Button
                            variant="danger"
                            disabled={revoking === token.id}
                            onClick={() => void revoke(token)}
                          >
                            {t("revokeConfirmAction")}
                          </Button>
                          <Button
                            variant="secondary"
                            disabled={revoking === token.id}
                            onClick={() => setConfirming(null)}
                          >
                            {t("cancel")}
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <Button
                        variant="secondary"
                        aria-label={t("revoke") + ": " + token.name}
                        onClick={() => {
                          setConfirming(token.id);
                          setRevokeErrors((current) => without(current, token.id));
                        }}
                      >
                        {t("revoke")}
                      </Button>
                    )}
                    {revokeErrors[token.id] ? (
                      <p role="alert" className="mt-1 text-red-700">
                        {t("revokeFailed")}
                      </p>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </div>
  );
}

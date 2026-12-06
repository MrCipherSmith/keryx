import { useEffect, useId, useRef, useState } from "react";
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
import { isPerPersonSignIn, useHub } from "../app/hub-context";
import { Button, EmptyState, Field, Input, Notice, PageHeading, Panel } from "../components/ui";
import { formatDate } from "../i18n/format";

/**
 * Mirrors PERSONAL_TOKEN_NAME_MAX in src/hub/session-sync/contract.ts. That module imports
 * node:crypto, so the browser bundle takes only its types; keep the two numbers equal.
 * (maxLength counts UTF-16 units, so it can be stricter than the Hub for astral characters.)
 */
const NAME_MAX = 100;
/** Mirrors personalTokensPath() in the contract, without the /hub/v1 prefix the client adds. */
const path = "/personal-tokens";

/** The value lives in component state only: never in a query cache, a draft store, storage or a log. */
type ShownValue = { tokenId: string; value: string };

function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));
}

/** A reply the Hub definitely refused: the request did not create or change anything. */
function isDefiniteRefusal(error: unknown) {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

export function PersonalTokensView() {
  const { principal, scopeKey } = useHub();
  const { t, i18n } = useTranslation("tokens");
  const client = useQueryClient();
  const personal = isPerPersonSignIn(principal);
  const key = [scopeKey, "personal-tokens", principal.id];
  const ids = useId();
  const mounted = useRef(true);
  const elements = useRef(new Map<string, HTMLElement>());
  const focusNext = useRef<{ target: string; within?: string } | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const wanted = focusNext.current;
    if (!wanted) return;
    const element = elements.current.get(wanted.target);
    if (!element) return;
    focusNext.current = null;
    // A reply that lands later must not take focus from a control the person has moved to.
    if (wanted.within) {
      const active = document.activeElement;
      const area = elements.current.get(wanted.within);
      if (active && active !== document.body && !area?.contains(active)) return;
    }
    element.focus();
  }, [focusTick]);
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
  const [confirming, setConfirming] = useState<Record<string, true>>({});
  const [revoking, setRevoking] = useState<Record<string, true>>({});
  const [revokeErrors, setRevokeErrors] = useState<Record<string, { error: unknown }>>({});
  const [announcement, setAnnouncement] = useState("");
  const language = i18n.language.startsWith("ru") ? "ru" : "en";
  const tokenList = list.data?.tokens;

  /**
   * A revoke whose reply was lost can turn out committed: once the list shows the token revoked,
   * its error no longer holds. Say so through the status region, as a confirmed revoke does.
   */
  useEffect(() => {
    if (!tokenList) return;
    const done = tokenList.filter((token) => token.revokedAt && revokeErrors[token.id]);
    if (done.length === 0) return;
    setRevokeErrors((current) => done.reduce((rest, token) => without(rest, token.id), current));
    setAnnouncement(done.map((token) => t("revokedNotice", { name: token.name })).join(" "));
    focus("announcer", "row:" + done[0]!.id);
  }, [tokenList, revokeErrors]);

  /**
   * Elements that remount (rows, the value field) are focused after the next render.
   * With `within`, only while focus is still inside that area (or lost to the page body).
   */
  const focus = (target: string, within?: string) => {
    focusNext.current = { target, within };
    setFocusTick((tick) => tick + 1);
  };
  const register = (target: string) => (element: HTMLElement | null) => {
    if (element) elements.current.set(target, element);
    else elements.current.delete(target);
  };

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
  const nameErrorId = ids + "-name-error";

  /** Cache writes go through the query client so a reply that lands after the view left still counts. */
  const upsert = (token: PersonalToken, created: boolean) =>
    client.setQueryData<ListPersonalTokensResponse>(key, (old) => {
      const current = old?.tokens ?? [];
      return {
        tokens: created
          ? [token, ...current.filter((item) => item.id !== token.id)]
          : current.map((item) => (item.id === token.id ? token : item)),
      };
    });
  const settled = () => client.invalidateQueries({ queryKey: key });

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (!canCreate) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError(true);
      focus("name");
      return;
    }
    setNameError(false);
    setCreating(true);
    setCreateError(null);
    setAnnouncement("");
    try {
      const result = await postJson<CreatePersonalTokenResponse>(path, { name: trimmed });
      upsert(result.token, true);
      if (mounted.current) {
        setShown({ tokenId: result.token.id, value: result.value });
        setCopy("idle");
        setName("");
        focus("value", "form");
      }
    } catch (error) {
      if (mounted.current) setCreateError(error);
    } finally {
      void settled();
      if (mounted.current) setCreating(false);
    }
  };

  const revoke = async (token: PersonalToken) => {
    setRevoking((current) => ({ ...current, [token.id]: true }));
    setRevokeErrors((current) => without(current, token.id));
    setAnnouncement("");
    try {
      const result = await deleteJson<RevokePersonalTokenResponse>(
        path + "/" + encodeURIComponent(token.id),
      );
      upsert(result.token, false);
      if (mounted.current) {
        setConfirming((current) => without(current, token.id));
        setShown((current) => (current?.tokenId === token.id ? null : current));
        setAnnouncement(t("revokedNotice", { name: token.name }));
        focus("announcer", "row:" + token.id);
      }
    } catch (error) {
      if (mounted.current) {
        setRevokeErrors((current) => ({ ...current, [token.id]: { error } }));
        setConfirming((current) => without(current, token.id));
        focus("revoke:" + token.id, "row:" + token.id);
      }
    } finally {
      void settled();
      if (mounted.current) setRevoking((current) => without(current, token.id));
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
    const base = t("createFailed") + " " + errorMessage(createError);
    return isDefiniteRefusal(createError) ? base : base + " " + t("createUncertain");
  };

  return (
    <div className="space-y-5">
      <PageHeading title={t("title")} description={t("description")} />
      {shown ? (
        <Panel title={t("valueTitle")}>
          <div className="space-y-3">
            <Field label={t("valueLabel")}>
              <Input
                ref={register("value")}
                readOnly
                value={shown.value}
                autoComplete="off"
                aria-describedby={ids + "-once"}
                onFocus={(event) => event.currentTarget.select()}
              />
            </Field>
            <p id={ids + "-once"} className="text-sm font-medium text-slate-800">
              {t("valueOnce")}
            </p>
            <p className="text-sm text-slate-600">{t("valueUse")}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" onClick={() => void copyValue(shown.value)}>
                {t("copy")}
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  setShown(null);
                  focus("name");
                }}
              >
                {t("dismissValue")}
              </Button>
              {copy === "done" ? <span role="status">{t("copied")}</span> : null}
            </div>
            {copy === "failed" ? <Notice tone="error">{t("copyFailed")}</Notice> : null}
          </div>
        </Panel>
      ) : null}
      <Panel title={t("createTitle")}>
        <form ref={register("form")} noValidate className="space-y-3" onSubmit={(event) => void create(event)}>
          <Field label={t("name")} hint={t("nameHint")}>
            <Input
              ref={register("name")}
              value={name}
              maxLength={NAME_MAX}
              autoComplete="off"
              aria-invalid={nameError || undefined}
              aria-describedby={nameError ? nameErrorId : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setNameError(false);
              }}
            />
          </Field>
          {nameError ? (
            <p id={nameErrorId} role="alert" className="text-sm text-red-700">
              {t("nameRequired")}
            </p>
          ) : null}
          {createError != null ? <Notice tone="error">{createMessage()}</Notice> : null}
          <Button type="submit" disabled={!canCreate}>
            {creating ? t("creating") : t("create")}
          </Button>
        </form>
      </Panel>
      <Panel title={t("listTitle")}>
        <div
          ref={register("announcer")}
          role="status"
          tabIndex={-1}
          data-testid="personal-token-announcer"
          className="text-sm text-slate-700 empty:sr-only"
        >
          {announcement}
        </div>
        {list.isPending ? <EmptyState>{i18n.t("loading", { ns: "common" })}</EmptyState> : null}
        {list.error ? (
          <Notice tone="error">
            {t("loadFailed")} {errorMessage(list.error)}{" "}
            <Button variant="secondary" onClick={() => void list.refetch()}>
              {i18n.t("retry", { ns: "common" })}
            </Button>
          </Notice>
        ) : null}
        {tokens && tokens.length === 0 ? <EmptyState>{t("empty")}</EmptyState> : null}
        {tokens && tokens.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[34rem] text-left text-sm">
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
                {tokens.map((token) => {
                  const sentenceId = ids + "-confirm-" + token.id;
                  const failure = revokeErrors[token.id];
                  return (
                    <tr ref={register("row:" + token.id)} key={token.id} data-testid={"personal-token-" + token.id}>
                      <td className="break-words [overflow-wrap:anywhere]">{token.name}</td>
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
                        {token.revokedAt ? null : confirming[token.id] ? (
                          <div role="group" aria-describedby={sentenceId} className="space-y-2">
                            <p id={sentenceId}>{t("revokeConfirm", { name: token.name })}</p>
                            <div className="flex flex-wrap gap-2">
                              <Button
                                variant="danger"
                                disabled={!!revoking[token.id]}
                                onClick={() => void revoke(token)}
                              >
                                {t("revokeConfirmAction")}
                              </Button>
                              <Button
                                ref={register("cancel:" + token.id)}
                                variant="secondary"
                                disabled={!!revoking[token.id]}
                                onClick={() => {
                                  setConfirming((current) => without(current, token.id));
                                  focus("revoke:" + token.id);
                                }}
                              >
                                {t("cancel")}
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <Button
                            ref={register("revoke:" + token.id)}
                            variant="secondary"
                            aria-label={t("revoke") + ": " + token.name}
                            onClick={() => {
                              setConfirming((current) => ({ ...current, [token.id]: true }));
                              setRevokeErrors((current) => without(current, token.id));
                              focus("cancel:" + token.id);
                            }}
                          >
                            {t("revoke")}
                          </Button>
                        )}
                        {failure && !token.revokedAt ? (
                          <p role="alert" className="mt-1 text-red-700">
                            {t("revokeFailed")} {errorMessage(failure.error)}
                            {isDefiniteRefusal(failure.error) ? "" : " " + t("revokeUncertain")}
                          </p>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </Panel>
    </div>
  );
}

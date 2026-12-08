import { useEffect, useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError, deleteJson, errorMessage, getJson, postJson } from "../../api/client";
import { isPerPersonSignIn, useHub } from "../../app/hub-context";
import { Button, EmptyState, Field, Input, Notice, PageHeading, Panel } from "../../components/ui";
import { formatDate } from "../../i18n/format";
import {
  DEVICE_NAME_MAX,
  pushPaths,
  type CreatePushDeviceRequest,
  type ListPushDevicesResponse,
  type PushConfig,
  type PushDevice,
  type PushDeviceResponse,
  type PushLocale,
} from "./api";
import {
  currentSubscription,
  permission,
  platformWord,
  requestPermission,
  subscribe,
  support,
  unsubscribe,
  workerRegistered,
  type BrowserSubscription,
} from "./browser";

/** What this browser says about itself; held in component state only, never in a browser store. */
type BrowserState = {
  ready: boolean;
  /** Whether the application's service worker is registered; without it nothing can subscribe. */
  registered: boolean;
  permission: NotificationPermission;
  subscription: BrowserSubscription | null;
};
/** A failure shown next to the Enable control. */
type Problem = { kind: "hub"; error: unknown } | { kind: "browser" };

function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => key !== id));
}

async function readBrowser(): Promise<BrowserState> {
  const current = permission();
  let registered = false;
  try {
    registered = await workerRegistered();
    return { ready: true, registered, permission: current, subscription: await currentSubscription() };
  } catch {
    // A browser that cannot report its subscription is shown as off: Enable asks it again
    // and shows what it answers. One that cannot report its worker is shown as having none.
    return { ready: true, registered, permission: current, subscription: null };
  }
}

/** True when the browser let go of its subscription; the caller tells the person when it did not. */
async function releaseBrowser(): Promise<boolean> {
  try {
    await unsubscribe();
    return true;
  } catch {
    return false;
  }
}

async function removeHubRow(id: string) {
  try {
    await deleteJson<PushDeviceResponse>(pushPaths.subscription(id));
  } catch (error) {
    // A row the Hub no longer has is already what was asked for.
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  }
}

export function PushSettingsView() {
  const { principal } = useHub();
  const { t } = useTranslation("push");
  if (isPerPersonSignIn(principal)) return <PersonalPushSettings />;
  return (
    <div data-testid="push-settings" className="space-y-5">
      <PageHeading title={t("title")} />
      <Panel title={t("sharedTitle")}>
        <p className="break-words text-sm leading-relaxed text-slate-700">{t("shared")}</p>
      </Panel>
    </div>
  );
}

function PersonalPushSettings() {
  const { principal, scopeKey } = useHub();
  const { t, i18n } = useTranslation("push");
  const client = useQueryClient();
  const [supported] = useState(support);
  const language: PushLocale = i18n.language.startsWith("ru") ? "ru" : "en";
  const listKey = [scopeKey, "push", "devices", principal.id];
  const ids = useId();
  const mounted = useRef(true);
  const elements = useRef(new Map<string, HTMLElement>());
  const focusNext = useRef<string | null>(null);
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    const target = focusNext.current;
    const element = target ? elements.current.get(target) : undefined;
    if (!element) return;
    focusNext.current = null;
    // A reply that lands later must not take focus from a control elsewhere the person has moved to.
    const active = document.activeElement;
    if (active && active !== document.body && !elements.current.get("page")?.contains(active)) return;
    element.focus();
  }, [focusTick]);
  /** Focus moves after the next render, when the element it names exists. */
  const focus = (target: string) => {
    focusNext.current = target;
    setFocusTick((tick) => tick + 1);
  };
  const register = (target: string) => (element: HTMLElement | null) => {
    if (element) elements.current.set(target, element);
    else elements.current.delete(target);
  };

  // Always read anew on open: the page decides from these whether this browser's subscription is listed.
  const config = useQuery({
    queryKey: [scopeKey, "push", "config"],
    queryFn: ({ signal }) => getJson<PushConfig>(pushPaths.config, signal),
    enabled: supported,
    staleTime: 0,
  });
  const list = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) => getJson<ListPushDevicesResponse>(pushPaths.subscriptions, signal),
    staleTime: 0,
  });
  const [browser, setBrowser] = useState<BrowserState>({
    ready: !supported,
    registered: false,
    permission: "default",
    subscription: null,
  });
  const [name, setName] = useState(() => platformWord() || t("deviceNameFallback"));
  const [nameError, setNameError] = useState(false);
  const [enabling, setEnabling] = useState(false);
  /** True from the press of Disable until both the Hub and the browser have answered. */
  const [disabling, setDisabling] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [removing, setRemoving] = useState<Record<string, true>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, { error: unknown; own: boolean }>>({});
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    if (!supported) return;
    let active = true;
    void readBrowser().then((state) => {
      if (active) setBrowser(state);
    });
    return () => {
      active = false;
    };
  }, [supported]);

  /** Cache writes go through the query client so a reply that lands after the view left still counts. */
  const upsert = (device: PushDevice) =>
    client.setQueryData<ListPushDevicesResponse>(listKey, (old) => ({
      subscriptions: [
        device,
        ...(old?.subscriptions ?? []).filter(
          (item) => item.id !== device.id && item.endpointDigest !== device.endpointDigest,
        ),
      ],
    }));
  const drop = (id: string) =>
    client.setQueryData<ListPushDevicesResponse>(listKey, (old) =>
      old ? { subscriptions: old.subscriptions.filter((item) => item.id !== id) } : old,
    );
  const settled = () => client.invalidateQueries({ queryKey: listKey });
  const registerOnHub = (subscription: BrowserSubscription, deviceName: string) => {
    const body: CreatePushDeviceRequest = {
      endpoint: subscription.endpoint,
      keys: subscription.keys,
      deviceName,
      locale: language,
    };
    return postJson<PushDeviceResponse>(pushPaths.subscriptions, body);
  };

  const devices = list.data?.subscriptions;
  const available = config.data?.available === true;
  const receives = config.data?.receives !== false;

  /*
   * Nothing here registers a device without the person's press of Enable. A browser subscription
   * the Hub does not list for this person is a device that is off: the row may have been revoked
   * from another device, or the subscription may belong to another person of this browser profile.
   */
  const enable = async () => {
    const publicKey = config.data?.publicKey;
    if (enabling || disabling || !available || !receives || !browser.registered || !publicKey) return;
    const deviceName = name.trim();
    if (!deviceName) {
      setNameError(true);
      focus("name");
      return;
    }
    setEnabling(true);
    setProblem(null);
    setDismissed(false);
    setAnnouncement("");
    let subscribed = false;
    let step: Problem["kind"] = "browser";
    try {
      const answer = await requestPermission();
      if (answer !== "granted") {
        if (mounted.current) {
          setBrowser((current) => ({ ...current, permission: answer }));
          setDismissed(answer === "default");
          if (answer === "denied") {
            // The form, with the button that had focus, is replaced by the how-to.
            setAnnouncement(t("deniedNotice"));
            focus("announcer");
          }
        }
        return;
      }
      const subscription = await subscribe(publicKey);
      subscribed = true;
      step = "hub";
      upsert((await registerOnHub(subscription, deviceName)).subscription);
      if (mounted.current) {
        setBrowser({ ready: true, registered: true, permission: "granted", subscription });
        setAnnouncement(t("enabledNotice"));
        focus("announcer");
      }
    } catch (error) {
      // No browser subscription may stay without a Hub row, also when the page is already left.
      // What the person is told is the failure above, whatever the browser answers here.
      if (subscribed) await releaseBrowser();
      if (mounted.current) {
        setBrowser((current) => ({ ...current, permission: permission(), subscription: null }));
        setProblem(step === "hub" ? { kind: "hub", error } : { kind: "browser" });
        focus("enable");
      }
    } finally {
      void settled();
      if (mounted.current) setEnabling(false);
    }
  };

  const remove = async (device: PushDevice) => {
    const own = device.endpointDigest === browser.subscription?.digest;
    if (own && (enabling || disabling)) return;
    if (own) setDisabling(true);
    setRemoving((current) => ({ ...current, [device.id]: true }));
    setRowErrors((current) => without(current, device.id));
    setProblem(null);
    setAnnouncement("");
    try {
      // The Hub first: when it fails nothing has changed and the device is still on. The browser
      // second: when it keeps its subscription the Hub row is gone all the same, so the device is
      // off, which is what the page then shows, and Enable can use that subscription again.
      await removeHubRow(device.id);
      const kept = own && !(await releaseBrowser());
      drop(device.id);
      if (mounted.current) {
        if (own && !kept) setBrowser((current) => ({ ...current, subscription: null }));
        if (kept) setAnnouncement(t("browserKept"));
        else setAnnouncement(own ? t("disabledNotice") : t("revokedNotice", { name: device.deviceName }));
        focus("announcer");
      }
    } catch (error) {
      if (mounted.current) {
        setRowErrors((current) => ({ ...current, [device.id]: { error, own } }));
        focus("remove:" + device.id);
      }
    } finally {
      void settled();
      if (mounted.current) {
        setRemoving((current) => without(current, device.id));
        if (own) setDisabling(false);
      }
    }
  };

  const problemMessage = (current: Problem) => {
    if (current.kind === "browser") return t("enableBrowserFailed");
    if (current.error instanceof ApiError) {
      if (current.error.code === "subscription-limit-reached") return t("limitReached");
      if (current.error.code === "push-endpoint-refused") return t("endpointRefused");
      if (current.error.code === "push-unavailable") return t("pushUnavailable");
      if (current.error.code === "individual-account-required") return t("individualRequired");
    }
    return t("enableFailed") + " " + errorMessage(current.error);
  };

  const mine = devices?.find((device) => device.endpointDigest === browser.subscription?.digest);
  const nameErrorId = ids + "-name-error";
  const loading = <EmptyState>{i18n.t("loading", { ns: "common" })}</EmptyState>;
  const paragraph = "break-words text-sm leading-relaxed text-slate-700";

  const thisDevice = () => {
    if (!supported)
      return (
        <div className="space-y-2">
          <p className={paragraph}>{t("unsupported")}</p>
          <p className={paragraph}>{t("installHint")}</p>
        </div>
      );
    if (config.data === undefined)
      return config.error ? (
        <Notice tone="error">
          {t("configFailed")} {errorMessage(config.error)}{" "}
          <Button variant="secondary" onClick={() => void config.refetch()}>
            {i18n.t("retry", { ns: "common" })}
          </Button>
        </Notice>
      ) : (
        loading
      );
    // A role the Hub never sends to gets no form; devices registered earlier stay in the list below.
    if (!receives) return <p className={paragraph}>{t("roleReceivesNone")}</p>;
    if (!config.data.available || !config.data.publicKey) {
      const reason = config.data.reason;
      return (
        <p className={paragraph}>
          {t(reason === "disabled" || reason === "no-public-origin" ? "unavailable." + reason : "unavailable.unknown")}
        </p>
      );
    }
    if (!browser.ready) return loading;
    if (!browser.registered) return <p className={paragraph}>{t("noWorker")}</p>;
    if (browser.permission === "denied") return <p className={paragraph}>{t("denied")}</p>;
    if (disabling) return <p className={paragraph}>{t("disabling")}</p>;
    // The browser holds a subscription: whether the device is on is known only once the list is.
    if (browser.subscription && !devices) {
      if (list.isFetching) return loading;
      return (
        <div data-testid="push-this-device-unknown" className="space-y-3">
          <p className={paragraph}>{t("unknown")}</p>
          <Button variant="secondary" className="text-left" onClick={() => void list.refetch()}>
            {i18n.t("retry", { ns: "common" })}
          </Button>
        </div>
      );
    }
    if (mine) return <p className={paragraph}>{t("on")}</p>;
    return (
      <div className="space-y-3">
        <p className={paragraph}>{t("off")}</p>
        <Field label={t("deviceName")} hint={t("deviceNameHint")}>
          <Input
            ref={register("name")}
            className="min-h-11"
            value={name}
            maxLength={DEVICE_NAME_MAX}
            autoComplete="off"
            disabled={enabling}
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
            {t("deviceNameRequired")}
          </p>
        ) : null}
        {problem ? <Notice tone="error">{problemMessage(problem)}</Notice> : null}
        {dismissed ? <Notice>{t("permissionDismissed")}</Notice> : null}
        <Button ref={register("enable")} className="text-left" disabled={enabling} onClick={() => void enable()}>
          {enabling ? t("enabling") : t("enable")}
        </Button>
      </div>
    );
  };

  return (
    <div ref={register("page")} data-testid="push-settings" className="min-w-0 space-y-5">
      <PageHeading title={t("title")} description={t("description")} />
      <div
        ref={register("announcer")}
        role="status"
        tabIndex={-1}
        data-testid="push-announcer"
        className="break-words text-sm text-slate-700 empty:sr-only"
      >
        {announcement}
      </div>
      <Panel title={t("thisDeviceTitle")}>{thisDevice()}</Panel>
      <Panel title={t("listTitle")}>
        <div className="space-y-3">
          {list.isPending ? <div data-testid="push-devices-loading">{loading}</div> : null}
          {list.error ? (
            <Notice tone="error">
              {t("loadFailed")} {errorMessage(list.error)}{" "}
              <Button variant="secondary" onClick={() => void list.refetch()}>
                {i18n.t("retry", { ns: "common" })}
              </Button>
            </Notice>
          ) : null}
          {devices && devices.length === 0 ? <EmptyState>{t("empty")}</EmptyState> : null}
          {devices && devices.length > 0 ? (
            <ul className="divide-y divide-slate-200">
              {devices.map((device) => {
                const own = device === mine;
                const failure = rowErrors[device.id];
                return (
                  <li
                    key={device.id}
                    data-testid={"push-device-" + device.id}
                    className="flex flex-wrap items-start justify-between gap-3 py-3"
                  >
                    <div className="min-w-0 flex-1 basis-40 space-y-1">
                      <p className="flex flex-wrap items-center gap-2 font-medium text-slate-900">
                        <span className="min-w-0 break-words [overflow-wrap:anywhere]">{device.deviceName}</span>
                        {own ? (
                          <span className="rounded-md bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
                            {t("thisDevice")}
                          </span>
                        ) : null}
                      </p>
                      <p className="break-words text-xs text-slate-500">
                        {t("added", { date: formatDate(device.createdAt, language) })}
                      </p>
                      <p className="break-words text-xs text-slate-500">
                        {device.lastDeliveredAt
                          ? t("lastDelivered", { date: formatDate(device.lastDeliveredAt, language) })
                          : t("neverDelivered")}
                      </p>
                    </div>
                    <Button
                      ref={register("remove:" + device.id)}
                      variant="secondary"
                      className="text-left"
                      disabled={!!removing[device.id]}
                      aria-label={own ? undefined : t("revoke") + ": " + device.deviceName}
                      onClick={() => void remove(device)}
                    >
                      {own ? t("disable") : t("revoke")}
                    </Button>
                    {failure ? (
                      <p role="alert" className="basis-full break-words text-sm text-red-700">
                        {t(failure.own ? "disableFailed" : "revokeFailed")} {errorMessage(failure.error)}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
      </Panel>
    </div>
  );
}

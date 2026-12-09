import { useEffect, useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ApiError, deleteJson, errorMessage, getJson, postJson } from "../../api/client";
import { isPerPersonSignIn, useHub } from "../../app/hub-context";
import { useFocusAfterRender, useMounted } from "../../components/focus";
import { Button, EmptyState, Field, Input, Notice, PageHeading, Panel } from "../../components/ui";
import { formatDate } from "../../i18n/format";
import {
  DEVICE_NAME_MAX,
  pushPaths,
  type CreatePushSubscriptionRequest,
  type CreatePushSubscriptionResponse,
  type ListPushSubscriptionsResponse,
  type PushConfig,
  type PushDevice,
  type PushLocale,
} from "./api";
import {
  currentSubscription,
  exclusive,
  permission,
  platformWord,
  requestPermission,
  subscribe,
  support,
  unsubscribe,
  workerActive,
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
/**
 * A failure shown next to the Enable control: the Hub refused, the browser could not subscribe, or
 * the browser did not let go of the subscription it held before.
 */
type Problem = { kind: "hub"; error: unknown } | { kind: "browser" } | { kind: "held" };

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

/** What the browser holds now; a browser that cannot say is read as holding nothing. */
async function heldNow(): Promise<BrowserSubscription | null> {
  try {
    return await currentSubscription();
  } catch {
    return null;
  }
}

/**
 * Lets go of the browser's subscription of this digest, and of no other: the browser holds one
 * subscription for every tab of the profile, and what it holds now may be one another tab made after
 * this page read it. False when the browser kept the subscription; the caller tells the person.
 */
async function releaseBrowser(digest: string): Promise<boolean> {
  try {
    await unsubscribe(digest);
    return true;
  } catch {
    return false;
  }
}

async function removeHubRow(id: string) {
  try {
    await deleteJson<{ subscription: PushDevice }>(pushPaths.subscription(id));
  } catch (error) {
    // A row the Hub no longer has is already what was asked for.
    if (!(error instanceof ApiError && error.status === 404)) throw error;
  }
}

/** A reply the Hub definitely refused: the request stored nothing. Anything else leaves the result unknown. */
function isDefiniteRefusal(error: unknown) {
  return error instanceof ApiError && error.status >= 400 && error.status < 500;
}

/** Best effort: removes this person's Hub row for an endpoint digest, if the Hub lists one. */
async function removeHubRowOf(digest: string) {
  try {
    const { subscriptions } = await getJson<ListPushSubscriptionsResponse>(pushPaths.subscriptions);
    const row = subscriptions.find((device) => device.endpointDigest === digest);
    if (row) await removeHubRow(row.id);
  } catch {
    /* The Hub drops the row by itself once the push service reports the address gone. */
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
  const mounted = useMounted();
  const focusAfterRender = useFocusAfterRender();
  const register = focusAfterRender.register;
  /** A reply that lands later must not take focus from a control elsewhere the person has moved to. */
  const focus = (target: string) => focusAfterRender.focus(target, "page");

  // Always read anew on open: the page decides from these whether this browser's subscription is listed.
  const config = useQuery({
    queryKey: [scopeKey, "push", "config"],
    queryFn: ({ signal }) => getJson<PushConfig>(pushPaths.config, signal),
    enabled: supported,
    staleTime: 0,
  });
  const readList = ({ signal }: { signal: AbortSignal }) =>
    getJson<ListPushSubscriptionsResponse>(pushPaths.subscriptions, signal);
  const list = useQuery({ queryKey: listKey, queryFn: readList, staleTime: 0 });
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
  /** True while "Remove from this browser" waits for the browser. */
  const [releasing, setReleasing] = useState(false);
  const [releaseFailed, setReleaseFailed] = useState(false);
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
  // The application registers its worker after the page has loaded and the install takes its time, so a
  // page that found none keeps waiting: when a worker becomes active the browser is read again.
  useEffect(() => {
    if (!supported || !browser.ready || browser.registered) return;
    let active = true;
    void workerActive()
      .then(readBrowser)
      .then(
        (state) => {
          if (active) setBrowser(state);
        },
        () => undefined,
      );
    return () => {
      active = false;
    };
  }, [supported, browser.ready, browser.registered]);

  /** Cache writes go through the query client so a reply that lands after the view left still counts. */
  const upsert = (device: PushDevice) =>
    client.setQueryData<ListPushSubscriptionsResponse>(listKey, (old) => ({
      subscriptions: [
        device,
        ...(old?.subscriptions ?? []).filter(
          (item) => item.id !== device.id && item.endpointDigest !== device.endpointDigest,
        ),
      ],
    }));
  const drop = (id: string) =>
    client.setQueryData<ListPushSubscriptionsResponse>(listKey, (old) =>
      old ? { subscriptions: old.subscriptions.filter((item) => item.id !== id) } : old,
    );
  const settled = () => client.invalidateQueries({ queryKey: listKey });
  const registerOnHub = (subscription: BrowserSubscription, deviceName: string) => {
    const body: CreatePushSubscriptionRequest = {
      endpoint: subscription.endpoint,
      keys: subscription.keys,
      deviceName,
      locale: language,
    };
    return postJson<CreatePushSubscriptionResponse>(pushPaths.subscriptions, body);
  };

  const devices = list.data?.subscriptions;
  const available = config.data?.available === true;
  const receives = config.data?.receives !== false;

  /*
   * Nothing here registers a device without the person's press of Enable, and Enable never registers
   * a subscription the browser held before the press. Such a subscription may belong to another
   * person of this browser profile, and the Hub gives an endpoint to whoever registers it last. So
   * the held one is removed from the browser, which makes its address dead at the push service, and
   * the browser subscribes anew. Only what this press created is released when the press fails.
   */
  const enable = async () => {
    const publicKey = config.data?.publicKey;
    if (enabling || disabling || releasing || !available || !receives || !browser.registered || !publicKey) return;
    const deviceName = name.trim();
    if (!deviceName) {
      setNameError(true);
      focus("name");
      return;
    }
    setEnabling(true);
    setProblem(null);
    setReleaseFailed(false);
    setDismissed(false);
    setAnnouncement("");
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
      await exclusive(() => subscribeAndRegister(publicKey, deviceName));
    } catch {
      // The browser refused the turn itself (the lock request was rejected): nothing was subscribed.
      if (mounted.current) {
        setProblem({ kind: "browser" });
        focus("enable");
      }
    } finally {
      void settled();
      if (mounted.current) setEnabling(false);
    }
  };

  /** The part of Enable that changes the browser's subscription; one tab of the profile at a time. */
  const subscribeAndRegister = async (publicKey: string, deviceName: string) => {
    let created: BrowserSubscription | null = null;
    let step: Problem["kind"] = "browser";
    try {
      // Read now, not from the state of the page: another tab may have changed it since the page opened.
      const held = await currentSubscription();
      if (held) {
        // Whether the held one is this person's is decided on the Hub's list as it is now. The list of
        // the page may be missing, or older than a registration made in another tab: decided on that, a
        // subscription this person registered would be removed from the browser and its row left behind.
        step = "hub";
        const { subscriptions } = await client.fetchQuery({ queryKey: listKey, queryFn: readList, staleTime: 0 });
        if (subscriptions.some((device) => device.endpointDigest === held.digest)) {
          // The Hub already lists it for this person: the device is on and there is nothing to create.
          if (mounted.current) {
            setBrowser((current) => ({ ...current, permission: "granted", subscription: held }));
            setAnnouncement(t("enabledNotice"));
            focus("announcer");
          }
          return;
        }
        step = "held";
        await unsubscribe(held.digest);
        step = "browser";
      }
      const subscription = await subscribe(publicKey);
      created = subscription;
      if (held && subscription.digest === held.digest)
        throw new Error("the browser handed out the push address it held before");
      step = "hub";
      upsert((await registerOnHub(subscription, deviceName)).subscription);
      if (mounted.current) {
        setBrowser({ ready: true, registered: true, permission: "granted", subscription });
        setAnnouncement(t("enabledNotice"));
        focus("announcer");
      }
    } catch (error) {
      // No subscription this press created may stay without a Hub row, also when the page is already
      // left; and only that one is released, by its digest. What the person is told is the failure
      // above, whatever the browser answers here; the page then shows what the browser really holds.
      if (created) {
        await releaseBrowser(created.digest);
        // A create whose answer never came may have stored its row: the address behind it is dead now.
        if (!isDefiniteRefusal(error)) await removeHubRowOf(created.digest);
      }
      const left = await heldNow();
      if (mounted.current) {
        setBrowser((current) => ({ ...current, permission: permission(), subscription: left }));
        setProblem(step === "hub" ? { kind: "hub", error } : { kind: step });
        focus("enable");
      }
    }
  };

  /** Takes the subscription out of the browser and tells the Hub nothing: the Hub has no row of this person for it. */
  const removeHeld = async () => {
    if (enabling || disabling || releasing) return;
    setReleasing(true);
    setReleaseFailed(false);
    setProblem(null);
    setAnnouncement("");
    const digest = browser.subscription?.digest;
    // Only the subscription this page shows; what the browser holds after that is read from the browser.
    // A browser that refuses the turn itself (a rejected lock request) released nothing.
    const [released, left] = await exclusive(async () => [
      digest === undefined || (await releaseBrowser(digest)),
      await heldNow(),
    ] as const).catch(() => [false, null] as const);
    if (!mounted.current) return;
    setReleasing(false);
    if (released) {
      setBrowser((current) => ({ ...current, subscription: left }));
      // Another tab may have subscribed since the page read the browser: then that is what it holds.
      if (left === null) setAnnouncement(t("heldRemoved"));
      else setAnnouncement(t(devices?.some((device) => device.endpointDigest === left.digest) ? "on" : "held"));
      focus("announcer");
    } else {
      setReleaseFailed(true);
      focus("removeHeld");
    }
  };

  /** Reads the device list again from the unknown state and says what it found. */
  const recheck = async () => {
    setAnnouncement("");
    const result = await list.refetch();
    if (!mounted.current) return;
    const rows = result.status === "success" ? result.data.subscriptions : undefined;
    if (!rows) {
      setAnnouncement(t("unknown"));
      focus("recheck");
      return;
    }
    // The control that had focus is gone with the unknown state, so the answer takes the focus.
    setAnnouncement(t(rows.some((device) => device.endpointDigest === browser.subscription?.digest) ? "on" : "held"));
    focus("announcer");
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
      const [kept, left] = await exclusive(async () => {
        await removeHubRow(device.id);
        // By its digest: a subscription another tab made while the Hub was answering is not this row's.
        const browserKept = own && !(await releaseBrowser(device.endpointDigest));
        return [browserKept, own ? await heldNow() : null] as const;
      });
      drop(device.id);
      if (mounted.current) {
        if (own && !kept) setBrowser((current) => ({ ...current, subscription: left }));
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
    if (current.kind === "held") return t("removeHeldFailed");
    if (current.error instanceof ApiError) {
      if (current.error.code === "subscription-limit-reached") return t("limitReached");
      if (current.error.code === "push-endpoint-refused") return t("endpointRefused");
      if (current.error.code === "push-unavailable") return t("pushUnavailable");
      if (current.error.code === "individual-account-required") return t("individualRequired");
    }
    return t("enableFailed") + " " + errorMessage(current.error);
  };

  const mine = devices?.find((device) => device.endpointDigest === browser.subscription?.digest);
  /*
   * The browser holds a subscription the Hub does not list for this person: revoked from another
   * device, or registered by another person of this browser profile, whose notifications then still
   * arrive here. That is not "off", so it has a text of its own and a control that removes it.
   */
  const held = browser.ready && !!browser.subscription && !!devices && !mine;
  const nameErrorId = ids + "-name-error";
  const loading = <EmptyState>{i18n.t("loading", { ns: "common" })}</EmptyState>;
  const paragraph = "break-words text-sm leading-relaxed text-slate-700";

  const removeHeldButton = (
    <Button
      ref={register("removeHeld")}
      variant="secondary"
      className="text-left"
      disabled={enabling || releasing}
      onClick={() => void removeHeld()}
    >
      {releasing ? t("removingHeld") : t("removeHeld")}
    </Button>
  );
  const releaseFailure = releaseFailed ? (
    <p role="alert" className="break-words text-sm text-red-700">
      {t("removeHeldFailed")}
    </p>
  ) : null;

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
    // What the browser holds for someone else can still be removed from the browser.
    if (!receives)
      return (
        <div className="space-y-3">
          <p className={paragraph}>{t("roleReceivesNone")}</p>
          {held ? (
            <div data-testid="push-this-device-held" className="space-y-3">
              <p className={paragraph}>{t("held")}</p>
              {releaseFailure}
              <div className="flex flex-wrap items-start gap-3">{removeHeldButton}</div>
            </div>
          ) : null}
        </div>
      );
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
          <Button ref={register("recheck")} variant="secondary" className="text-left" onClick={() => void recheck()}>
            {t("recheck")}
          </Button>
        </div>
      );
    }
    if (mine) return <p className={paragraph}>{t("on")}</p>;
    return (
      <div data-testid={held ? "push-this-device-held" : undefined} className="space-y-3">
        {held ? (
          <>
            <p className={paragraph}>{t("held")}</p>
            <p className={paragraph}>{t("heldEnable")}</p>
          </>
        ) : (
          <p className={paragraph}>{t("off")}</p>
        )}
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
        {releaseFailure}
        <div className="flex flex-wrap items-start gap-3">
          <Button
            ref={register("enable")}
            className="text-left"
            disabled={enabling || releasing}
            onClick={() => void enable()}
          >
            {enabling ? t("enabling") : t("enable")}
          </Button>
          {held ? removeHeldButton : null}
        </div>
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

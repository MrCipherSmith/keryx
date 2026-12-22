import { Badge } from "../components/Status";
import { Button } from "../components/Button";
import { useCallback, useEffect, useRef, useState } from "react";
import { httpUrl, isCustomProviderName } from "../../../../src/acp/provider-input";
import { AcpRequestTimeout } from "../acp/client";
import {
  PROVIDERS_CONNECT,
  PROVIDERS_DISCONNECT,
  PROVIDERS_LIST,
  PROVIDERS_LOGIN,
  PROVIDERS_LOGIN_CANCEL,
  PROVIDERS_RENAME,
  PROVIDERS_TEST,
  SEARCH_PROVIDERS_CONNECT,
  SEARCH_PROVIDERS_LIST,
  SEARCH_PROVIDERS_SELECT,
  loginUrl,
  supportsDeviceLogin,
  supportsProviders,
  supportsRename,
  supportsSearchProviders,
  type LoginChallenge,
  type NewAccount,
  type ProviderConnectResult,
  type ProviderDisconnectResult,
  type ProviderInfo,
  type ProviderLoginCancelParams,
  type ProviderLoginParams,
  type ProviderLoginResult,
  type ProviderRenameResult,
  type ProviderTestResult,
  type SearchProviderInfo,
} from "../acp/providers";
import { Icon } from "../components/Icon";
import { Dialog, Spinner } from "../components/ui";
import { openExternal } from "../platform/commands";

/** What opened the dialog: the command (`connect` or `search-provider`) and its arguments. */
export interface ProvidersRequest {
  name: string;
  args: string;
}

/** What the dialog needs from the connection to keryx. */
export interface ProvidersApi {
  request<T>(method: string, params?: unknown, timeoutMs?: number): Promise<T>;
  /** `initialize._meta.keryx.extensions`. */
  extensions: readonly string[];
  /** Subscribe to `_keryx/providers/login_challenge`; returns the unsubscribe. */
  onChallenge(cb: (c: LoginChallenge) => void): () => void;
  /** Opens a URL in the system browser; defaults to the app's opener. */
  openUrl?: (url: string) => void | Promise<void>;
}

/**
 * Hook point for the Providers dialog. `/connect`, `/search-provider` and the model picker call
 * `openProviders`; the window renders `<ProvidersDialog request={request} api={...} onClose={close} />`.
 */
export function useProvidersDialog() {
  const [request, setRequest] = useState<ProvidersRequest | null>(null);
  const openProviders = useCallback((name: string, args: string) => setRequest({ name, args }), []);
  const close = useCallback(() => setRequest(null), []);
  return { request, openProviders, close };
}

/** The provider type's name: the row's own `typeLabel`, else the type row's label (an account's `label` is its name). */
const typeLabelOf = (providers: readonly ProviderInfo[], p: ProviderInfo): string =>
  p.typeLabel ?? (p.accountOf !== undefined ? providers.find((x) => x.id === p.accountOf)?.label : undefined) ?? p.label;

/**
 * What the Connected tab lists, and so what its badge counts: connected providers, and every further
 * account even while it is signed out, so it can be signed in again or removed.
 */
const onConnectedTab = (p: ProviderInfo): boolean => p.connected || p.accountOf !== undefined;

const newRequestId = (): string => globalThis.crypto?.randomUUID?.() ?? `login-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

type Tab = "connected" | "add" | "search";

const UPDATE_KERYX = "This keryx does not offer this yet. Update keryx to use it.";
const LIST_TIMEOUT_MS = 10_000;
const INVALID_BASE_URL = "The base URL must start with http:// or https://.";

function useProviderList<T>(api: ProvidersApi, method: string, enabled = true) {
  const [list, setList] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    const requestId = ++generation.current;
    setList(null);
    setError(null);
    try {
      const result = await api.request<{ providers: T[] }>(method, {}, LIST_TIMEOUT_MS);
      if (requestId === generation.current) setList(Array.isArray(result?.providers) ? result.providers : []);
    } catch (e) {
      if (requestId === generation.current) setError(e instanceof AcpRequestTimeout ? "Loading providers timed out." : errText(e) || "Could not load providers.");
    }
  }, [api, method, enabled]);
  useEffect(() => {
    void refresh();
    return () => { generation.current++; };
  }, [refresh]);
  return { list, error, refresh };
}

function ProviderListStatus({ error, refresh, search = false }: { error: string | null; refresh: () => Promise<void>; search?: boolean }) {
  if (error) return (
    <div className="notice notice-error" role="alert">
      <Icon name="alert" size={14} />
      <span>{error}</span>
      <Button type="button" size="sm" onClick={() => void refresh()}>Retry</Button>
    </div>
  );
  return <div className="loading-row" role="status"><Spinner /> {search ? "Loading search providers…" : "Loading providers…"}</div>;
}

export function ProvidersDialog({ request, api, onClose }: { request: ProvidersRequest; api: ProvidersApi; onClose: () => void }) {
  const hasProviders = supportsProviders(api.extensions);
  const hasSearch = supportsSearchProviders(api.extensions);
  const wantsSearch = request.name === "search-provider";
  const tabs: Tab[] = [...(hasProviders ? (["connected", "add"] as Tab[]) : []), ...(hasSearch ? (["search"] as Tab[]) : [])];
  const [tab, setTab] = useState<Tab>(wantsSearch ? "search" : "connected");
  const active: Tab | null = tabs.includes(tab) ? tab : (tabs[0] ?? null);
  const missing = wantsSearch ? !hasSearch : !hasProviders;

  const { list: providers, error: loadError, refresh } = useProviderList<ProviderInfo>(api, PROVIDERS_LIST, hasProviders);
  const [note, setNote] = useState<string | null>(null);
  const [presel, setPresel] = useState<string | null>(null);

  // `/connect openai` goes straight to that provider's form.
  const argId = request.name === "connect" ? request.args.trim().toLowerCase() : "";
  const openedFor = useRef<ProvidersRequest | null>(null);
  useEffect(() => {
    if (!argId || !providers || openedFor.current === request) return;
    openedFor.current = request;
    const hit = providers.find((p) => p.id.toLowerCase() === argId);
    if (hit && !hit.connected) {
      setPresel(hit.id);
      setTab("add");
    }
  }, [providers, argId, request]);

  return (
    <Dialog
      title="Providers"
      icon="command"
      width={560}
      onClose={onClose}
      footer={
        <Button onClick={onClose}>
          Close
        </Button>
      }
    >
      {missing ? (
        <div className="notice notice-warn" role="status">
          <Icon name="alert" size={14} />
          <span>{UPDATE_KERYX}</span>
        </div>
      ) : null}
      {tabs.length > 0 ? (
        <div className="tabs providers-tabs" role="tablist">
          {tabs.map((t) => (
            <button key={t} className="tab" role="tab" aria-selected={active === t} onClick={() => {
              // Leaving the Add tab drops a Reconnect's preselected form, so Add reopens on its list.
              if (t !== "add") setPresel(null);
              setTab(t);
            }}>
              {t === "connected" ? "Connected" : t === "add" ? "Add" : "Search"}
              {t === "connected" && providers ? <span className="tab-count">{providers.filter(onConnectedTab).length}</span> : null}
            </button>
          ))}
        </div>
      ) : null}
      {note ? (
        <div className="notice notice-info" role="status">
          <Icon name="info" size={14} />
          <span>{note}</span>
        </div>
      ) : null}
      {(active === "connected" || active === "add") && providers === null ? <ProviderListStatus error={loadError} refresh={refresh} /> : null}
      {active === "connected" && providers ? (
        <ConnectedTab
          providers={providers}
          api={api}
          onChanged={refresh}
          setNote={setNote}
          onReconnect={(id) => {
            // An added account's key form; it sends that account's id, so keryx replaces its key.
            setPresel(id);
            setTab("add");
          }}
        />
      ) : null}
      {active === "add" && providers ? (
        <AddTab
          providers={providers}
          api={api}
          presel={presel}
          onConnected={(label, unchecked) => {
            setNote(
              unchecked
                ? `${label} is saved, but its key was not checked: keryx has no live model list for this provider. A wrong key shows on the first turn.`
                : `${label} is connected. Pick one of its models in the model menu to use it.`,
            );
            setPresel(null);
            setTab("connected");
            void refresh();
          }}
        />
      ) : null}
      {active === "search" ? <SearchTab api={api} setNote={setNote} /> : null}
    </Dialog>
  );
}

// ---- connected -------------------------------------------------------------------------------

function ConnectedTab({
  providers,
  api,
  onChanged,
  setNote,
  onReconnect,
}: {
  providers: ProviderInfo[];
  api: ProvidersApi;
  onChanged: () => Promise<void>;
  setNote: (t: string | null) => void;
  /** Open the connect form of an added account (its row is not on the Add tab). */
  onReconnect: (id: string) => void;
}) {
  const [busy, setBusy] = useState<Record<string, "test" | "disconnect" | undefined>>({});
  const [tests, setTests] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [confirm, setConfirm] = useState<ProviderInfo | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);

  const connected = providers.filter(onConnectedTab);
  const labelOf = (id: string) => providers.find((p) => p.id === id)?.label ?? id;
  // An account (a further one, or a type that can have more) can be named; an older keryx cannot rename.
  // keryx sends nextAccountId on a type row it can add accounts to, which is also the row whose own record it can
  // rename; an account row always can be renamed. Rename availability rides on that field (ARC-R4-W3-F-002).
  const canRename = (p: ProviderInfo) => supportsRename(api.extensions) && (p.accountOf !== undefined || p.nextAccountId !== undefined);

  const test = async (p: ProviderInfo) => {
    setBusy((b) => ({ ...b, [p.id]: "test" }));
    try {
      const r = await api.request<ProviderTestResult>(PROVIDERS_TEST, { providerId: p.id });
      setTests((t) => ({
        ...t,
        [p.id]: r?.ok ? { ok: true, text: typeof r.models === "number" ? `Works: ${r.models} models` : "Works" } : { ok: false, text: r?.error || "The test failed" },
      }));
    } catch (e) {
      setTests((t) => ({ ...t, [p.id]: { ok: false, text: errText(e) } }));
    } finally {
      setBusy((b) => ({ ...b, [p.id]: undefined }));
    }
  };

  const disconnect = async (p: ProviderInfo) => {
    setConfirm(null);
    setBusy((b) => ({ ...b, [p.id]: "disconnect" }));
    try {
      const r = await api.request<ProviderDisconnectResult>(PROVIDERS_DISCONNECT, { providerId: p.id });
      const shared = (r?.sharedEnvWith ?? []).map(labelOf);
      setNote(
        shared.length > 0
          ? `${p.label} is disconnected here, but the same environment variable still connects ${shared.join(", ")}.`
          : `${p.label} is disconnected.`,
      );
      setTests((t) => {
        const { [p.id]: _gone, ...rest } = t;
        return rest;
      });
      await onChanged();
    } catch (e) {
      setNote(`Could not disconnect ${p.label}: ${errText(e)}`);
    } finally {
      setBusy((b) => ({ ...b, [p.id]: undefined }));
    }
  };

  if (connected.length === 0) return <p className="field-hint">No provider is connected yet. Use the Add tab.</p>;
  return (
    <>
      <ul className="providers-list">
        {connected.map((p) => (
          <li key={p.id} className="providers-row" data-provider={p.id}>
            <div className="providers-row-main">
              <span className="providers-row-label">{p.label}</span>
              {typeLabelOf(providers, p) !== p.label ? <span className="providers-row-detail">{typeLabelOf(providers, p)}</span> : null}
              {!p.connected ? <span className="field-hint">Not signed in</span> : null}
              {p.baseUrl ? <span className="providers-row-detail mono truncate">{p.baseUrl}</span> : null}
              {tests[p.id] ? <span className={`providers-test ${tests[p.id]!.ok ? "is-ok" : "is-bad"}`}>{tests[p.id]!.text}</span> : null}
              {p.refusal ? <span className="field-hint">{p.refusal}</span> : null}
              {renaming === p.id ? (
                <RenameForm
                  provider={p}
                  api={api}
                  onCancel={() => setRenaming(null)}
                  onRenamed={(name) => {
                    setRenaming(null);
                    setNote(`${p.label} is now named ${name}.`);
                    void onChanged();
                  }}
                />
              ) : null}
            </div>
            {p.accountOf !== undefined && !p.refusal ? (
              <Button size="sm" disabled={busy[p.id] !== undefined} onClick={() => onReconnect(p.id)}>
                Reconnect
              </Button>
            ) : null}
            {canRename(p) && renaming !== p.id ? (
              <Button size="sm" disabled={busy[p.id] !== undefined} onClick={() => setRenaming(p.id)}>
                Rename
              </Button>
            ) : null}
            {p.connected ? (
              <Button size="sm" disabled={busy[p.id] !== undefined} onClick={() => void test(p)}>
                {busy[p.id] === "test" ? "Testing…" : "Test"}
              </Button>
            ) : null}
            <Button size="sm" disabled={busy[p.id] !== undefined} onClick={() => setConfirm(p)}>
              Disconnect
            </Button>
          </li>
        ))}
      </ul>
      {confirm ? (
        <Dialog
          title={`Disconnect ${confirm.label}?`}
          icon="alert"
          tone="warn"
          width={400}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button onClick={() => setConfirm(null)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => void disconnect(confirm)}>
                Disconnect
              </Button>
            </>
          }
        >
          <p className="field-hint">keryx removes the saved credential. Sessions using this provider keep their model until you change it.</p>
        </Dialog>
      ) : null}
    </>
  );
}

/** Inline rename of one account row. keryx decides whether the name is taken; its reason stays in the row. */
function RenameForm({ provider, api, onCancel, onRenamed }: { provider: ProviderInfo; api: ProvidersApi; onCancel: () => void; onRenamed: (name: string) => void }) {
  const [name, setName] = useState(provider.label);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const next = name.trim();
    if (!next) {
      setError("Enter a name.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const r = await api.request<ProviderRenameResult>(PROVIDERS_RENAME, { providerId: provider.id, name: next });
      if (r?.ok) onRenamed(next);
      else setError(r?.error || "keryx could not rename this account.");
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="providers-rename providers-device-actions"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <input
        className="providers-inline-key"
        value={name}
        onChange={(e) => setName(e.target.value)}
        aria-label={`Name for ${provider.label}`}
        aria-invalid={error ? true : undefined}
        data-autofocus
      />
      <Button type="submit" size="sm" variant="primary" disabled={busy}>
        {busy ? "Saving…" : "Save"}
      </Button>
      <Button type="button" size="sm" disabled={busy} onClick={onCancel}>
        Cancel
      </Button>
      {error ? <div className="field-error" role="alert">{error}</div> : null}
    </form>
  );
}

// ---- add ----------------------------------------------------------------------------------------

const CUSTOM = "__custom__";

function AddTab({
  providers,
  api,
  presel,
  onConnected,
}: {
  providers: ProviderInfo[];
  api: ProvidersApi;
  presel: string | null;
  /** `unchecked`: keryx saved the key without a live check (it has no live model list for the type). */
  onConnected: (label: string, unchecked?: boolean) => void;
}) {
  const [picked, setPicked] = useState<string | null>(presel);
  // "Add another account" of the picked provider, rather than connecting (or reconnecting) it.
  const [another, setAnother] = useState(false);
  useEffect(() => {
    setPicked(presel);
    setAnother(false);
  }, [presel]);
  const pick = (id: string | null, asAnother = false) => {
    setPicked(id);
    setAnother(asAnother);
  };
  const p = picked && picked !== CUSTOM ? providers.find((x) => x.id === picked) : undefined;
  if (picked === CUSTOM) {
    return (
      <>
        <BackLink onClick={() => pick(null)} />
        <CustomForm api={api} onConnected={onConnected} />
      </>
    );
  }
  if (p) {
    const newAccount = another && p.nextAccountId !== undefined ? { suggested: p.nextAccountId } : undefined;
    return (
      <>
        <BackLink onClick={() => pick(null)} />
        <ConnectForm key={`${p.id}:${newAccount ? "another" : "own"}`} provider={p} api={api} newAccount={newAccount} onConnected={onConnected} />
      </>
    );
  }
  // An added account is managed on the Connected tab; here each provider type appears once.
  return (
    <ul className="providers-list">
      {providers.filter((x) => x.accountOf === undefined).map((x) => (
        <li key={x.id} className="providers-row" data-provider={x.id}>
          <div className="providers-row-main">
            <span className="providers-row-label">{x.label}</span>
            {typeLabelOf(providers, x) !== x.label ? <span className="providers-row-detail">{typeLabelOf(providers, x)}</span> : null}
            {x.refusal ? (
              <span className="providers-refusal">{x.refusal}</span>
            ) : x.connected ? (
              <span className="field-hint">Connected</span>
            ) : null}
          </div>
          <Button size="sm" disabled={!!x.refusal} onClick={() => pick(x.id)}>
            {x.connected ? "Reconnect" : "Connect"}
          </Button>
          {x.connected && x.nextAccountId !== undefined && !x.refusal ? (
            <Button size="sm" onClick={() => pick(x.id, true)}>
              Add another account
            </Button>
          ) : null}
        </li>
      ))}
      <li className="providers-row" data-provider={CUSTOM}>
        <div className="providers-row-main">
          <span className="providers-row-label">Custom provider</span>
          <span className="field-hint">Any OpenAI-compatible endpoint.</span>
        </div>
        <Button size="sm" onClick={() => pick(CUSTOM)}>
          Add
        </Button>
      </li>
    </ul>
  );
}

function BackLink({ onClick }: { onClick: () => void }) {
  return (
    <Button size="sm" variant="ghost" className="providers-back" onClick={onClick}>
      <Icon name="chevronRight" size={12} className="flip" /> All providers
    </Button>
  );
}

/** Readable text for a failed connect: the reason, and what to retry. */
function retryHint(r: ProviderConnectResult): string {
  const base = r.error || "keryx could not connect.";
  if (r.retry === "credential") return `${base} Check the API key and try again.`;
  if (r.retry === "base-url") return `${base} Check the base URL and try again.`;
  return base;
}

/**
 * An API key goes from this field to keryx once. It lives only in the input element: never in React
 * state, never logged or rendered. The field is emptied before the request is sent, and any reply text is
 * scrubbed of the key in case keryx echoes it.
 */
function ConnectForm({
  provider,
  api,
  newAccount,
  onConnected,
}: {
  provider: ProviderInfo;
  api: ProvidersApi;
  /** Add another account of this provider: `suggested` prefills its Name (the id keryx would give it). */
  newAccount?: { suggested: string };
  /** `label` is what the "connected" note names: the provider, or the new account. `unchecked`: saved without a live check. */
  onConnected: (label: string, unchecked?: boolean) => void;
}) {
  const hasKey = provider.authMethods.includes("api-key");
  const hasDevice = provider.authMethods.includes("device-code");
  const keyRef = useRef<HTMLInputElement>(null);
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? "");
  const [accountName, setAccountName] = useState(newAccount?.suggested ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // An empty Name, or the untouched suggestion, lets keryx give the account the id it gets as its name: an
  // earlier failed attempt may have spent the suggested id (ids are never reused).
  const typed = accountName.trim();
  const account: NewAccount | undefined = newAccount ? (typed && typed !== newAccount.suggested ? { name: typed } : {}) : undefined;
  const connectedLabel = (providerId?: string) => (account ? account.name ?? providerId ?? provider.label : provider.label);

  const submit = async () => {
    // A device-only provider signs in with its button; Return in the Name field connects nothing.
    if (!hasKey && hasDevice) return;
    const el = keyRef.current;
    const key = el?.value ?? "";
    if (hasKey && !key) {
      setError("Enter the API key.");
      return;
    }
    const url = baseUrl.trim();
    if (provider.needsBaseUrl && !url) {
      setError("Enter the base URL.");
      return;
    }
    if (provider.needsBaseUrl && httpUrl(url) === undefined) {
      setError(INVALID_BASE_URL);
      return;
    }
    if (el) el.value = "";
    const scrub = (t: string): string => (key ? t.split(key).join("•••") : t);
    setBusy(true);
    setError(null);
    try {
      const params: Record<string, unknown> = { providerId: provider.id, method: hasKey ? "api-key" : "none" };
      if (hasKey) params.apiKey = key;
      if (provider.needsBaseUrl) params.baseUrl = url;
      if (account) params.newAccount = account;
      const r = await api.request<ProviderConnectResult>(PROVIDERS_CONNECT, params);
      if (r?.ok) onConnected(connectedLabel(r.providerId), r.checked === false);
      else {
        // A refusal that is not about the key (a taken Name, a type without accounts) keeps the pasted key.
        if (el && r?.retry !== "credential") el.value = key;
        setError(scrub(retryHint(r ?? { ok: false })));
      }
    } catch (e) {
      setError(scrub(errText(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="providers-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3 className="providers-form-title">{newAccount ? `Another ${provider.typeLabel ?? provider.label} account` : provider.label}</h3>
      {newAccount ? (
        <label className="field">
          <span className="field-label">Name</span>
          <input value={accountName} onChange={(e) => setAccountName(e.target.value)} name="account-name" aria-describedby="account-name-hint" />
          <span id="account-name-hint" className="field-hint">How this account appears in the provider and model menus.</span>
        </label>
      ) : null}
      {provider.needsBaseUrl ? (
        <label className="field">
          <span className="field-label">Base URL</span>
          <input className="mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://host.example" spellCheck={false} />
        </label>
      ) : null}
      {hasKey ? (
        <label className="field">
          <span className="field-label">API key</span>
          <input ref={keyRef} type="password" autoComplete="off" spellCheck={false} data-autofocus name="provider-api-key" />
          <span className="field-hint">Sent to keryx once and saved there. The app never keeps it.</span>
        </label>
      ) : null}
      {error ? <div className="field-error" role="alert">{error}</div> : null}
      {hasKey || (!hasDevice && provider.authMethods.includes("none")) ? (
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Connecting…" : "Connect"}
        </Button>
      ) : null}
      {hasDevice ? (
        <DeviceLogin provider={provider} api={api} newAccount={account} onConnected={(providerId) => onConnected(connectedLabel(providerId))} />
      ) : null}
    </form>
  );
}

function CustomForm({ api, onConnected }: { api: ProvidersApi; onConnected: (label: string) => void }) {
  const keyRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const el = keyRef.current;
    const key = el?.value ?? "";
    const providerName = name.trim();
    const url = baseUrl.trim();
    if (!providerName || !url) {
      setError("A name and a base URL are required.");
      return;
    }
    if (!isCustomProviderName(providerName)) {
      setError("Use up to 64 letters, digits, dots, underscores or hyphens. Start with a letter or digit.");
      return;
    }
    if (httpUrl(url) === undefined) {
      setError(INVALID_BASE_URL);
      return;
    }
    if (el) el.value = "";
    const scrub = (t: string): string => (key ? t.split(key).join("•••") : t);
    setBusy(true);
    setError(null);
    try {
      const custom: Record<string, string> = { name: providerName, baseUrl: url };
      if (key) custom.apiKey = key;
      const r = await api.request<ProviderConnectResult>(PROVIDERS_CONNECT, { custom });
      if (r?.ok) onConnected(providerName);
      else setError(scrub(retryHint(r ?? { ok: false })));
    } catch (e) {
      setError(scrub(errText(e)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="providers-form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3 className="providers-form-title">Custom provider</h3>
      <label className="field">
        <span className="field-label">Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} name="custom-name" aria-describedby="custom-name-hint" />
        <span id="custom-name-hint" className="field-hint">Letters, digits, dots, underscores and hyphens.</span>
      </label>
      <label className="field">
        <span className="field-label">Base URL</span>
        <input className="mono" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://host.example" spellCheck={false} name="custom-base-url" aria-describedby="custom-url-hint" />
        <span id="custom-url-hint" className="field-hint">Enter the server URL before /v1. Keryx adds the API paths.</span>
      </label>
      <label className="field">
        <span className="field-label">API key (optional)</span>
        <input ref={keyRef} type="password" autoComplete="off" spellCheck={false} name="custom-api-key" />
      </label>
      {error ? <div className="field-error" role="alert">{error}</div> : null}
      <Button type="submit" variant="primary" disabled={busy}>
        {busy ? "Connecting…" : "Add provider"}
      </Button>
    </form>
  );
}

// ---- device code ---------------------------------------------------------------------------------

/**
 * How a login is named to `login_cancel`: by the loginId its challenge carried, else, before that challenge,
 * by its own tag; null when there is nothing to cancel.
 */
export function cancelParamsFor(loginId: string | null, requestId: string | null): ProviderLoginCancelParams | null {
  if (loginId !== null) return { loginId };
  if (requestId !== null) return { requestId };
  return null;
}

function DeviceLogin({
  provider,
  api,
  newAccount,
  onConnected,
}: {
  provider: ProviderInfo;
  api: ProvidersApi;
  /** Sign in a new account of this provider's type instead of the provider itself. */
  newAccount?: NewAccount;
  /** `providerId` is the new account's id when keryx named one. */
  onConnected: (providerId?: string) => void;
}) {
  const supported = supportsDeviceLogin(api.extensions);
  const [waiting, setWaiting] = useState(false);
  const [challenge, setChallenge] = useState<LoginChallenge | null>(null);
  const [copied, setCopied] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const loginId = useRef<string | null>(null);
  const live = useRef(false);
  const addsAccount = newAccount !== undefined;
  // This login's own tag, sent with every login while it runs (null otherwise). keryx echoes it in the
  // login's challenge, and `login_cancel { requestId }` ends the login before that challenge arrives.
  const requestId = useRef<string | null>(null);

  useEffect(() => {
    live.current = true;
    const ours = (c: LoginChallenge): boolean => {
      if (requestId.current === null) return false;
      // A tagged challenge is this login's only when it carries this login's own tag: another login's,
      // or one this dialog left, is never adopted. Only a tag can match a new account's challenge,
      // whose id keryx gives.
      if (c.requestId !== undefined) return c.requestId === requestId.current;
      // A keryx released before accounts echoes no tag and runs no new-account login.
      return !addsAccount && c.providerId === provider.id;
    };
    const off = api.onChallenge((c) => {
      if (!ours(c)) return;
      loginId.current = c.loginId;
      setChallenge(c);
    });
    return () => {
      live.current = false;
      off();
      // Leaving the form mid-login (another provider, another tab, closing the dialog) ends the login on
      // keryx's side too: by the loginId its challenge carried, else, before that challenge, by its tag
      // (LOG-R2-W6-F-001). keryx then accepts a new login for the same provider at once.
      const naming = cancelParamsFor(loginId.current, requestId.current);
      if (naming !== null) void api.request(PROVIDERS_LOGIN_CANCEL, naming).catch(() => {});
    };
  }, [api, provider.id, addsAccount]);

  if (!supported) return <p className="field-hint">This keryx cannot sign in from the app. Update keryx.</p>;

  const start = async () => {
    setWaiting(true);
    setMessage(null);
    setChallenge(null);
    loginId.current = null;
    const tag = newRequestId();
    requestId.current = tag;
    try {
      const params: ProviderLoginParams = { providerId: provider.id, requestId: tag, ...(newAccount ? { newAccount } : {}) };
      const r = await api.request<ProviderLoginResult>(PROVIDERS_LOGIN, params);
      if (!live.current) return;
      if (r?.outcome === "connected") onConnected(r.providerId);
      else setMessage(r?.outcome === "cancelled" ? "Sign-in cancelled." : r?.error || "Sign-in failed.");
    } catch (e) {
      if (live.current) setMessage(errText(e));
    } finally {
      // The login is over: nothing is left to cancel, and no later challenge is its.
      loginId.current = null;
      requestId.current = null;
      if (live.current) {
        setWaiting(false);
        setChallenge(null);
      }
    }
  };

  const cancel = () => {
    const naming = cancelParamsFor(loginId.current, null);
    if (naming !== null) void api.request(PROVIDERS_LOGIN_CANCEL, naming).catch(() => {});
  };

  const open = async (url: string) => {
    try {
      await (api.openUrl ?? openExternal)(url);
    } catch (e) {
      setMessage(`Could not open the browser (${errText(e)}). Open ${url} yourself.`);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(challenge!.userCode);
      setCopied(true);
      window.setTimeout(() => live.current && setCopied(false), 1500);
    } catch {
      setMessage("Could not copy. Select the code and copy it.");
    }
  };

  if (!waiting) {
    return (
      <div className="providers-device">
        <Button type="button" variant="primary" onClick={() => void start()}>
          Sign in with {provider.label}
        </Button>
        {message ? <div className="field-hint" role="status">{message}</div> : null}
      </div>
    );
  }
  return (
    <div className="providers-device" role="status">
      {challenge ? (
        <>
          <div className="field-hint">{challenge.instructions || "Enter this code on the sign-in page."}</div>
          <div className="device-code" aria-label="Sign-in code">
            {challenge.userCode}
          </div>
          <div className="device-code-url mono truncate">{challenge.verificationUri}</div>
          <div className="providers-device-actions">
            <Button type="button" size="sm" onClick={() => void copy()}>
              <Icon name="copy" size={13} /> {copied ? "Copied" : "Copy"}
            </Button>
            <Button type="button" size="sm" variant="primary" onClick={() => void open(loginUrl(challenge))}>
              <Icon name="external" size={13} /> Open browser
            </Button>
          </div>
          <div className="field-hint">
            <Spinner size={12} /> Waiting for you to approve in the browser…
          </div>
        </>
      ) : (
        <div className="field-hint">
          <Spinner size={12} /> Asking {provider.label} for a code…
        </div>
      )}
      {message ? <div className="field-hint">{message}</div> : null}
      <Button type="button" size="sm" onClick={cancel} disabled={!challenge}>
        Cancel
      </Button>
    </div>
  );
}

// ---- search providers --------------------------------------------------------------------------------

function SearchTab({ api, setNote }: { api: ProvidersApi; setNote: (t: string | null) => void }) {
  const { list, error: loadError, refresh } = useProviderList<SearchProviderInfo>(api, SEARCH_PROVIDERS_LIST);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const keys = useRef<Record<string, HTMLInputElement | null>>({});

  const connect = async (p: SearchProviderInfo) => {
    const el = keys.current[p.id];
    const key = el?.value ?? "";
    if (el) el.value = "";
    if (!key) {
      setError("Enter the API key.");
      return;
    }
    setBusy(p.id);
    setError(null);
    try {
      const r = await api.request<{ ok?: boolean; error?: string }>(SEARCH_PROVIDERS_CONNECT, { providerId: p.id, apiKey: key });
      if (r?.ok === false) setError((r.error || "keryx could not connect.").split(key).join("•••"));
      else setNote(`${p.label} is connected.`);
      await refresh();
    } catch (e) {
      setError(errText(e).split(key).join("•••"));
    } finally {
      setBusy(null);
    }
  };

  const select = async (p: SearchProviderInfo) => {
    setBusy(p.id);
    setError(null);
    try {
      const r = await api.request<{ ok?: boolean; error?: string }>(SEARCH_PROVIDERS_SELECT, { providerId: p.id });
      if (r?.ok === false) setError(r.error || "keryx could not switch search provider.");
      else setNote(`${p.label} is now the search provider.`);
      await refresh();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  if (list === null) return <ProviderListStatus error={loadError} refresh={refresh} search />;
  return (
    <>
      {error ? <div className="field-error" role="alert">{error}</div> : null}
      <ul className="providers-list">
        {list.map((p) => (
          <li key={p.id} className="providers-row" data-search-provider={p.id}>
            <div className="providers-row-main">
              <span className="providers-row-label">
                {p.label} {p.selected ? <Badge tone="ok">in use</Badge> : null}
              </span>
              {p.refusal ? <span className="providers-refusal">{p.refusal}</span> : null}
            </div>
            {p.refusal ? null : p.connected ? (
              <Button size="sm" disabled={p.selected || busy !== null} onClick={() => void select(p)}>
                Use
              </Button>
            ) : p.needsKey === false ? (
              <Button size="sm" disabled={busy !== null} onClick={() => void select(p)}>
                Use
              </Button>
            ) : (
              <>
                <input
                  ref={(el) => {
                    keys.current[p.id] = el;
                  }}
                  type="password"
                  autoComplete="off"
                  aria-label={`${p.label} API key`}
                  className="providers-inline-key"
                />
                <Button size="sm" disabled={busy !== null} onClick={() => void connect(p)}>
                  Connect
                </Button>
              </>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { AcpClient } from "../acp/client";
import type { LoginChallenge, ProviderInfo } from "../acp/providers";
import type { ProvidersApi } from "./ProvidersDialog";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let ProvidersDialog: typeof import("./ProvidersDialog").ProvidersDialog;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  ProvidersDialog = (await import("./ProvidersDialog")).ProvidersDialog;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const ALL = [
  "_keryx/providers/list",
  "_keryx/providers/test",
  "_keryx/providers/disconnect",
  "_keryx/providers/connect",
  "_keryx/providers/login",
  "_keryx/providers/login_cancel",
  "_keryx/search_providers/list",
  "_keryx/search_providers/connect",
  "_keryx/search_providers/select",
];

const PROVIDERS: ProviderInfo[] = [
  { id: "anthropic", label: "Anthropic", connected: true, authMethods: ["api-key"], needsBaseUrl: false },
  { id: "openai", label: "OpenAI", connected: false, authMethods: ["api-key"], needsBaseUrl: false },
  { id: "openai-codex", label: "OpenAI Codex", connected: false, authMethods: ["device-code"], needsBaseUrl: false },
  { id: "local", label: "Local server", connected: false, authMethods: ["api-key"], needsBaseUrl: true, baseUrl: "http://localhost:11434/v1" },
  { id: "bedrock", label: "Bedrock", connected: false, authMethods: ["api-key"], needsBaseUrl: false, refusal: "Configure AWS credentials in your shell." },
];

interface Call {
  method: string;
  params: unknown;
}
let calls: Call[];
let handlers: Record<string, (params: unknown) => unknown | Promise<unknown>>;
let listeners: Set<(c: LoginChallenge) => void>;
const emit = (c: LoginChallenge) => listeners.forEach((l) => l(c));
let opened: string[];
let loginResolve: ((v: unknown) => void) | null;

const api = (extensions: readonly string[] = ALL): ProvidersApi => ({
  extensions,
  request: (async (method: string, params?: unknown) => {
    calls.push({ method, params });
    const h = handlers[method];
    if (!h) throw new Error(`no handler for ${method}`);
    return h(params);
  }) as ProvidersApi["request"],
  onChallenge: (cb) => {
    listeners.add(cb);
    return () => void listeners.delete(cb);
  },
  openUrl: (url) => void opened.push(url),
});

beforeEach(async () => {
  await act(() => root.render(null));
  calls = [];
  opened = [];
  listeners = new Set();
  loginResolve = null;
  handlers = {
    "_keryx/providers/list": () => ({ providers: PROVIDERS }),
  };
});

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const click = (el: Element) => act(async () => void (el as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })));
const button = (label: string) => Array.from(document.querySelectorAll("button")).find((b) => b.textContent!.trim() === label)!;
const tab = (label: string) => Array.from(document.querySelectorAll('[role="tab"]')).find((b) => b.textContent!.startsWith(label))!;
const setValue = (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const submit = (el: Element) => act(async () => void el.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));

async function open(name = "connect", args = "", a: ProvidersApi = api()) {
  await act(() => root.render(createElement(ProvidersDialog, { request: { name, args }, api: a, onClose: () => {} })));
  await flush();
}

test("the Connected tab lists connected providers; Add lists the rest and shows a refusal", async () => {
  await open();
  expect(calls[0]).toEqual({ method: "_keryx/providers/list", params: {} });
  const connected = Array.from(document.querySelectorAll(".providers-row")).map((r) => r.getAttribute("data-provider"));
  expect(connected).toEqual(["anthropic"]);
  await click(tab("Add"));
  expect(document.querySelector('[data-provider="bedrock"]')!.textContent).toContain("Configure AWS credentials in your shell.");
  expect((document.querySelector('[data-provider="bedrock"] button') as HTMLButtonElement).disabled).toBe(true);
  expect(document.querySelector('[data-provider="openai"]')).not.toBeNull();
  expect(document.querySelector('[data-provider="anthropic"] button')!.textContent).toBe("Reconnect");
});

for (const name of ["connect", "search-provider"]) {
  test(`a failed ${name} list offers Retry and shows loading only while waiting`, async () => {
    const search = name === "search-provider";
    const method = search ? "_keryx/search_providers/list" : "_keryx/providers/list";
    handlers[method] = () => { throw new Error("Provider service offline"); };
    await open(name);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Provider service offline");
    expect(document.querySelector(".loading-row")).toBeNull();
    if (!search) {
      await click(tab("Add"));
      expect(document.querySelector(".loading-row")).toBeNull();
    }
    let resolve!: (result: unknown) => void;
    handlers[method] = () => new Promise(r => { resolve = r; });
    await click(button("Retry"));
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.querySelector(".loading-row")).not.toBeNull();
    await act(async () => resolve({ providers: search ? [] : PROVIDERS }));
    expect(document.querySelector(".providers-list")).not.toBeNull();
    expect(document.querySelector(".loading-row")).toBeNull();
  });

  test(`a silent ACP ${name} reply times out and Retry ignores its late answer`, async () => {
    const messages: { id: number; method: string }[] = [];
    const client = new AcpClient({ send: async (line) => { messages.push(JSON.parse(line)); } });
    const transport: ProvidersApi = { ...api(), request: <T,>(method: string, params?: unknown, timeoutMs?: number) =>
      client.request<T>(method, params, timeoutMs === undefined ? undefined : 15) };
    try {
      await open(name, "", transport);
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 30)); });
      expect(document.querySelector('[role="alert"]')?.textContent).toContain("Loading providers timed out.");
      await click(button("Retry"));
      const method = name === "connect" ? "_keryx/providers/list" : "_keryx/search_providers/list";
      const requests = messages.filter(message => message.method === method);
      expect(requests).toHaveLength(2);
      await act(() => client.handleLine(JSON.stringify({ jsonrpc: "2.0", id: requests[0]!.id, result: { providers: [] } })));
      expect(document.querySelector(".loading-row")).not.toBeNull();
      const result = name === "connect" ? PROVIDERS : [{ id: "fixture", label: "Search fixture", connected: true }];
      await act(() => client.handleLine(JSON.stringify({ jsonrpc: "2.0", id: requests[1]!.id, result: { providers: result } })));
      expect(document.querySelector(".providers-list")?.textContent).toContain(name === "connect" ? "Anthropic" : "Search fixture");
      expect(document.querySelector(".loading-row")).toBeNull();
    } finally { await act(() => client.close()); }
  });
}

test("local form validation retains the key until either connection request is sent", async () => {
  const callsToConnect = () => calls.filter(c => c.method === "_keryx/providers/connect");
  await open("connect", "local");
  const localKey = document.querySelector<HTMLInputElement>('[name="provider-api-key"]')!;
  const localUrl = document.querySelector<HTMLInputElement>('input[placeholder^="https://"]')!;
  localKey.value = "test-input";
  await setValue(localUrl, "");
  await submit(localKey);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("Enter the base URL.");
  expect(callsToConnect()).toHaveLength(0);
  expect(localKey.value).toBe("test-input");
  await setValue(localUrl, "file:///tmp/not-a-provider");
  await submit(localKey);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("The base URL must start with http:// or https://.");
  expect(callsToConnect()).toHaveLength(0);
  expect(localKey.value).toBe("test-input");
  await click(button("All providers"));
  await click(document.querySelector('[data-provider="__custom__"] button')!);
  const customKey = document.querySelector<HTMLInputElement>('[name="custom-api-key"]')!;
  customKey.value = "test-input";
  await submit(customKey);
  expect(document.querySelector('[role="alert"]')?.textContent).toBe("A name and a base URL are required.");
  expect(callsToConnect()).toHaveLength(0);
  expect(customKey.value).toBe("test-input");
  await setValue(document.querySelector<HTMLInputElement>('[name="custom-name"]')!, "My LLM");
  await setValue(document.querySelector<HTMLInputElement>('[name="custom-base-url"]')!, "http://127.0.0.1:11434/v1");
  await submit(customKey);
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("Start with a letter or digit.");
  expect(callsToConnect()).toHaveLength(0);
  expect(customKey.value).toBe("test-input");
});

test("Test reports the result; Disconnect confirms and notes a shared environment variable", async () => {
  handlers["_keryx/providers/test"] = () => ({ ok: true, models: 12 });
  handlers["_keryx/providers/disconnect"] = () => ({ sharedEnvWith: ["openai"] });
  await open();
  await click(button("Test"));
  expect(document.querySelector(".providers-test")!.textContent).toBe("Works: 12 models");
  expect(calls.find((c) => c.method === "_keryx/providers/test")!.params).toEqual({ providerId: "anthropic" });
  await click(button("Disconnect"));
  expect(calls.some((c) => c.method === "_keryx/providers/disconnect")).toBe(false);
  const confirmBtn = Array.from(document.querySelectorAll('[role="dialog"] [role="dialog"] button, .dialog button')).filter((b) => b.textContent === "Disconnect").pop()!;
  await click(confirmBtn);
  await flush();
  expect(calls.find((c) => c.method === "_keryx/providers/disconnect")!.params).toEqual({ providerId: "anthropic" });
  expect(document.body.textContent).toContain("still connects OpenAI");
});

test("API key connect sends the exact params and the key is gone from the DOM afterwards", async () => {
  const KEY = "sk-secret-123456";
  let resolve!: (v: unknown) => void;
  handlers["_keryx/providers/connect"] = () => new Promise((r) => (resolve = r));
  await open();
  await click(tab("Add"));
  await click(document.querySelector('[data-provider="openai"] button')!);
  const input = document.querySelector('input[type="password"]') as HTMLInputElement;
  expect(input.getAttribute("type")).toBe("password");
  input.value = KEY;
  await submit(input);
  // while the request is in flight the field is already empty and the page never shows the key
  expect(input.value).toBe("");
  expect(document.body.innerHTML.includes(KEY)).toBe(false);
  expect(calls.find((c) => c.method === "_keryx/providers/connect")!.params).toEqual({ providerId: "openai", method: "api-key", apiKey: KEY });
  await act(async () => resolve({ ok: true }));
  await flush();
  expect(document.body.textContent).toContain("OpenAI is connected");
  expect(document.body.innerHTML.includes(KEY)).toBe(false);
});

test("a failed connect shows the reason and the retry hint, scrubbed of the key", async () => {
  const KEY = "sk-bad-key-999";
  handlers["_keryx/providers/connect"] = () => ({ ok: false, error: `401 for ${KEY}`, retry: "credential" });
  await open("connect", "openai");
  // `/connect openai` lands on that provider's form
  const input = document.querySelector('input[type="password"]') as HTMLInputElement;
  input.value = KEY;
  await submit(input);
  await flush();
  const err = document.querySelector(".field-error")!.textContent!;
  expect(err).toContain("Check the API key");
  expect(err.includes(KEY)).toBe(false);
  expect(document.body.innerHTML.includes(KEY)).toBe(false);
});

test("a provider that needs a base URL sends it; the custom provider sends name, URL and key", async () => {
  handlers["_keryx/providers/connect"] = () => ({ ok: true });
  await open();
  await click(tab("Add"));
  await click(document.querySelector('[data-provider="local"] button')!);
  const url = document.querySelector('input[placeholder^="https://"]') as HTMLInputElement;
  expect(url.value).toBe("http://localhost:11434/v1");
  await setValue(url, "http://gpu:8000/v1");
  const key = document.querySelector('input[type="password"]') as HTMLInputElement;
  key.value = "k1";
  await submit(key);
  await flush();
  expect(calls.filter((c) => c.method === "_keryx/providers/connect")[0]!.params).toEqual({ providerId: "local", method: "api-key", apiKey: "k1", baseUrl: "http://gpu:8000/v1" });

  await click(tab("Add"));
  await click(document.querySelector('[data-provider="__custom__"] button')!);
  await setValue(document.querySelector('input[name="custom-name"]') as HTMLInputElement, "my-llm");
  const customUrl = document.querySelector<HTMLInputElement>('input[name="custom-base-url"]')!;
  expect(customUrl.placeholder).toBe("https://host.example");
  expect(document.getElementById(customUrl.getAttribute("aria-describedby")!)?.textContent).toContain("before /v1");
  await setValue(customUrl, "https://llm.example");
  const ck = document.querySelector('input[name="custom-api-key"]') as HTMLInputElement;
  ck.value = "k2";
  await submit(ck);
  await flush();
  expect(calls.filter((c) => c.method === "_keryx/providers/connect")[1]!.params).toEqual({ custom: { name: "my-llm", baseUrl: "https://llm.example", apiKey: "k2" } });
});

test("device code: the challenge shows the code, Open browser opens the complete URL, Cancel sends login_cancel", async () => {
  handlers["_keryx/providers/login"] = () => new Promise((r) => (loginResolve = r));
  handlers["_keryx/providers/login_cancel"] = () => {
    loginResolve?.({ outcome: "cancelled" });
    return {};
  };
  await open();
  await click(tab("Add"));
  await click(document.querySelector('[data-provider="openai-codex"] button')!);
  await click(button("Sign in with OpenAI Codex"));
  expect(calls.find((c) => c.method === "_keryx/providers/login")!.params).toEqual({ providerId: "openai-codex", requestId: sentRequestId() });
  expect(button("Cancel").disabled).toBe(true); // no loginId yet
  await act(async () =>
    emit({
      loginId: "L1",
      providerId: "openai-codex",
      userCode: "ABCD-1234",
      verificationUri: "https://auth.example/device",
      verificationUriComplete: "https://auth.example/device?user_code=ABCD-1234",
    }),
  );
  expect(document.querySelector(".device-code")!.textContent).toBe("ABCD-1234");
  await click(button("Open browser"));
  expect(opened).toEqual(["https://auth.example/device?user_code=ABCD-1234"]);
  await click(button("Cancel"));
  await flush();
  expect(calls.find((c) => c.method === "_keryx/providers/login_cancel")!.params).toEqual({ loginId: "L1" });
  expect(document.body.textContent).toContain("Sign-in cancelled");
  expect(document.querySelector(".device-code")).toBeNull();
});

test("device code without verificationUriComplete opens the plain verification URL; a challenge for another provider is ignored", async () => {
  handlers["_keryx/providers/login"] = () => new Promise((r) => (loginResolve = r));
  await open();
  await click(tab("Add"));
  await click(document.querySelector('[data-provider="openai-codex"] button')!);
  await click(button("Sign in with OpenAI Codex"));
  await act(async () => emit({ loginId: "X", providerId: "someone-else", userCode: "NOPE", verificationUri: "https://x" }));
  expect(document.querySelector(".device-code")).toBeNull();
  await act(async () => emit({ loginId: "L2", providerId: "openai-codex", userCode: "WXYZ", verificationUri: "https://auth.example/device" }));
  await click(button("Open browser"));
  expect(opened).toEqual(["https://auth.example/device"]);
  // a finished login connects and returns to the Connected tab
  await act(async () => loginResolve!({ outcome: "connected" }));
  await flush();
  expect(document.body.textContent).toContain("OpenAI Codex is connected");
});

// ---- several accounts of one provider type (flow 542) -------------------------------------------

const WITH_RENAME = [...ALL, "_keryx/providers/rename"];

const ACCOUNTS: ProviderInfo[] = [
  { id: "anthropic", label: "Anthropic", typeLabel: "Anthropic", connected: true, authMethods: ["api-key"], needsBaseUrl: false, nextAccountId: "anthropic-3" },
  { id: "anthropic-2", label: "Work", typeLabel: "Anthropic", accountOf: "anthropic", connected: true, authMethods: ["api-key"], needsBaseUrl: false },
  { id: "openai-codex", label: "OpenAI Codex", typeLabel: "OpenAI Codex", connected: true, authMethods: ["device-code"], needsBaseUrl: false, nextAccountId: "openai-codex-2" },
  { id: "openai", label: "OpenAI", typeLabel: "OpenAI", connected: false, authMethods: ["api-key"], needsBaseUrl: false },
] as unknown as ProviderInfo[];

const row = (id: string) => document.querySelector(`[data-provider="${id}"]`)!;
const rowButton = (id: string, label: string) => Array.from(row(id).querySelectorAll("button")).find((b) => b.textContent!.trim() === label);

test("account rows: Connected shows each account by name with its type, Rename only where keryx can rename; Add offers another account", async () => {
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  await open("connect", "", api(WITH_RENAME));
  const connected = Array.from(document.querySelectorAll(".providers-row")).map((r) => r.getAttribute("data-provider"));
  expect(connected).toEqual(["anthropic", "anthropic-2", "openai-codex"]);
  expect(row("anthropic-2").querySelector(".providers-row-label")!.textContent).toBe("Work");
  expect(row("anthropic-2").textContent).toContain("Anthropic");
  expect(row("anthropic").textContent).not.toContain("Work");
  for (const id of connected) expect(rowButton(id!, "Rename")).not.toBeUndefined();

  await click(tab("Add"));
  expect(document.querySelector('[data-provider="anthropic-2"]')).toBeNull();
  expect(rowButton("anthropic", "Add another account")).not.toBeUndefined();
  expect(rowButton("openai-codex", "Add another account")).not.toBeUndefined();
  expect(rowButton("openai", "Add another account")).toBeUndefined();

  // An older keryx has no rename: no Rename button.
  await act(() => root.render(null));
  await open("connect", "", api(ALL));
  expect(row("anthropic-2")).not.toBeNull();
  expect(rowButton("anthropic-2", "Rename")).toBeUndefined();
});

test("Add another account: the Name field is prefilled with the next id; the connect sends newAccount; a refusal stays inline", async () => {
  const KEY = "sk-second-account-777";
  const replies = [
    { ok: false, error: `account name "Work" is already used by anthropic-2 for ${KEY}` },
    { ok: true, providerId: "anthropic-3" },
  ];
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/connect"] = () => replies.shift();
  await open("connect", "", api(WITH_RENAME));
  await click(tab("Add"));
  await click(rowButton("anthropic", "Add another account")!);
  const name = document.querySelector<HTMLInputElement>('input[name="account-name"]')!;
  expect(name.value).toBe("anthropic-3");
  expect(document.querySelector(".providers-form-title")!.textContent).toContain("Anthropic");

  await setValue(name, "Work");
  const key = document.querySelector<HTMLInputElement>('input[type="password"]')!;
  key.value = KEY;
  await submit(key);
  await flush();
  expect(calls.filter((c) => c.method === "_keryx/providers/connect")[0]!.params).toEqual({
    providerId: "anthropic",
    method: "api-key",
    apiKey: KEY,
    newAccount: { name: "Work" },
  });
  expect(document.querySelector(".field-error")!.textContent).toContain("already used");
  expect(document.body.innerHTML.includes(KEY)).toBe(false);
  expect(document.querySelector<HTMLInputElement>('input[name="account-name"]')).not.toBeNull();

  await setValue(document.querySelector<HTMLInputElement>('input[name="account-name"]')!, "Personal");
  document.querySelector<HTMLInputElement>('input[type="password"]')!.value = KEY;
  await submit(document.querySelector('input[type="password"]')!);
  await flush();
  expect(calls.filter((c) => c.method === "_keryx/providers/connect")[1]!.params).toMatchObject({ newAccount: { name: "Personal" } });
  expect(document.body.textContent).toContain("Personal is connected");
  expect(document.body.innerHTML.includes(KEY)).toBe(false);
});

test("LOG-R3-W1-F-001: a refused attempt spends its id; the retry with the untouched prefill sends no name, so the account is named after its own id", async () => {
  const replies = [{ ok: false, error: "The vendor refused." }, { ok: true, providerId: "anthropic-4" }];
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/connect"] = () => replies.shift();
  await open("connect", "", api(WITH_RENAME));
  await click(tab("Add"));
  await click(rowButton("anthropic", "Add another account")!);
  expect(document.querySelector<HTMLInputElement>('input[name="account-name"]')!.value).toBe("anthropic-3");
  for (let i = 0; i < 2; i++) {
    const key = document.querySelector<HTMLInputElement>('input[type="password"]')!;
    key.value = "test-only-key-3";
    await submit(key);
    await flush();
  }
  const sent = connectCalls().map((c) => (c.params as { newAccount: object }).newAccount);
  expect(sent).toEqual([{}, {}]);
  expect(document.body.textContent).toContain("anthropic-4 is connected");
});

test("LOG-R3-W5-F-001: an abandoned Reconnect does not leave the Add tab opening on that account's form", async () => {
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  await open("connect", "", api(WITH_RENAME));
  await click(rowButton("anthropic-2", "Reconnect")!);
  expect(document.querySelector(".providers-form-title")!.textContent).toBe("Work");
  await click(tab("Connected"));
  await click(tab("Add"));
  expect(document.querySelector(".providers-form-title")).toBeNull();
  expect(rowButton("anthropic", "Add another account")).not.toBeUndefined();
});

test("LOG-R3-W5-F-002: a refusal that is not about the key leaves the pasted key in its field; a rejected key is cleared", async () => {
  const KEY = "test-only-key-keep";
  const replies = [
    { ok: false, error: 'account name "Work" is already used by anthropic-2' },
    { ok: false, error: "401", retry: "credential" },
  ];
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/connect"] = () => replies.shift();
  await open("connect", "", api(WITH_RENAME));
  await click(tab("Add"));
  await click(rowButton("anthropic", "Add another account")!);
  const key = document.querySelector<HTMLInputElement>('input[type="password"]')!;
  key.value = KEY;
  await submit(key);
  await flush();
  expect(document.querySelector(".field-error")!.textContent).toContain("already used");
  expect(document.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe(KEY);
  expect(document.body.innerHTML.includes(KEY)).toBe(false);
  await submit(document.querySelector('input[type="password"]')!);
  await flush();
  expect(connectCalls()[1]!.params).toMatchObject({ apiKey: KEY });
  expect(document.querySelector<HTMLInputElement>('input[type="password"]')!.value).toBe("");
});

/** The `requestId` the latest `login` request was sent with. */
function sentRequestId(): string {
  const sent = calls.filter((c) => c.method === "_keryx/providers/login").at(-1)!.params as { requestId?: string };
  return sent.requestId!;
}

const cancels = () => calls.filter((c) => c.method === "_keryx/providers/login_cancel").map((c) => c.params);

test("Add another account by device login: newAccount is sent, and only the challenge carrying this login's requestId is adopted", async () => {
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/login"] = () => new Promise((r) => (loginResolve = r));
  await open("connect", "", api(WITH_RENAME));
  await click(tab("Add"));
  await click(rowButton("openai-codex", "Add another account")!);
  const name = document.querySelector<HTMLInputElement>('input[name="account-name"]')!;
  expect(name.value).toBe("openai-codex-2");
  await setValue(name, "Team");
  await click(button("Sign in with OpenAI Codex"));
  const tag = sentRequestId();
  expect(calls.find((c) => c.method === "_keryx/providers/login")!.params).toEqual({ providerId: "openai-codex", requestId: tag, newAccount: { name: "Team" } });

  // The first account's own login is someone else's challenge, tagged or not.
  await act(async () => emit({ loginId: "L0", providerId: "openai-codex", userCode: "FIRST", verificationUri: "https://auth.example/device" }));
  await act(async () => emit({ loginId: "L0b", providerId: "openai-codex", requestId: "first-account", userCode: "FIRST", verificationUri: "https://auth.example/device" }));
  // A new account's challenge with no tag cannot be told from another window's: not adopted.
  await act(async () => emit({ loginId: "L8", providerId: "openai-codex-2", accountOf: "openai-codex", userCode: "UNTAGGED", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")).toBeNull();
  await act(async () => emit({ loginId: "L1", providerId: "openai-codex-2", accountOf: "openai-codex", requestId: tag, userCode: "NEW-1", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")!.textContent).toBe("NEW-1");
  // Another new account of the same type (a second window) does not take over this one.
  await act(async () => emit({ loginId: "L9", providerId: "openai-codex-3", accountOf: "openai-codex", requestId: "other-window", userCode: "OTHER", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")!.textContent).toBe("NEW-1");

  await act(async () => loginResolve!({ outcome: "connected", providerId: "openai-codex-2" }));
  await flush();
  expect(document.body.textContent).toContain("Team is connected");
});

test("Reconnect on an added account opens its key form, which sends that account's id (no new account)", async () => {
  const KEY = "sk-replacement-key-31";
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/connect"] = () => ({ ok: true, models: 3 });
  await open("connect", "", api(WITH_RENAME));
  // Only an added account gets Reconnect on the Connected tab; a type's row keeps it on the Add tab.
  expect(rowButton("anthropic", "Reconnect")).toBeUndefined();
  await click(rowButton("anthropic-2", "Reconnect")!);
  expect(document.querySelector(".providers-form-title")!.textContent).toBe("Work");
  expect(document.querySelector('input[name="account-name"]')).toBeNull();
  const key = document.querySelector<HTMLInputElement>('input[type="password"]')!;
  key.value = KEY;
  await submit(key);
  await flush();
  expect(calls.find((c) => c.method === "_keryx/providers/connect")!.params).toEqual({ providerId: "anthropic-2", method: "api-key", apiKey: KEY });
  expect(document.body.textContent).toContain("Work is connected");
  expect(document.body.innerHTML.includes(KEY)).toBe(false);
});

test("Rename: an inline field renames that one account; a refusal is shown inline and the field stays", async () => {
  const replies = [{ ok: false, error: 'account name "Main" is already used by anthropic' }, { ok: true }];
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/rename"] = () => replies.shift();
  await open("connect", "", api(WITH_RENAME));
  await click(rowButton("anthropic-2", "Rename")!);
  const field = row("anthropic-2").querySelector<HTMLInputElement>('input[aria-label="Name for Work"]')!;
  expect(field.value).toBe("Work");
  // Only that row is being renamed.
  expect(row("anthropic").querySelector("input")).toBeNull();

  await setValue(field, "Main");
  await submit(field);
  await flush();
  expect(calls.filter((c) => c.method === "_keryx/providers/rename")[0]!.params).toEqual({ providerId: "anthropic-2", name: "Main" });
  expect(row("anthropic-2").querySelector('[role="alert"]')!.textContent).toContain("already used");
  expect(row("anthropic-2").querySelector('input[aria-label="Name for Work"]')).not.toBeNull();

  const listsBefore = calls.filter((c) => c.method === "_keryx/providers/list").length;
  await setValue(row("anthropic-2").querySelector<HTMLInputElement>('input[aria-label="Name for Work"]')!, "Personal");
  await submit(row("anthropic-2").querySelector("input")!);
  await flush();
  expect(calls.filter((c) => c.method === "_keryx/providers/rename")[1]!.params).toEqual({ providerId: "anthropic-2", name: "Personal" });
  expect(calls.filter((c) => c.method === "_keryx/providers/list").length).toBe(listsBefore + 1);
  expect(row("anthropic-2").querySelector("input")).toBeNull();
});

test("a keryx without the providers methods gets an update notice instead of a dialog body", async () => {
  await open("connect", "", api([]));
  expect(document.body.textContent).toContain("Update keryx");
  expect(calls).toEqual([]);
  expect(document.querySelector('[role="tab"]')).toBeNull();
});

test("/search-provider opens the search tab: Use selects, a key connects", async () => {
  let list = [
    { id: "brave", label: "Brave", connected: true, selected: true },
    { id: "tavily", label: "Tavily", connected: false },
  ];
  handlers["_keryx/search_providers/list"] = () => ({ providers: list });
  handlers["_keryx/search_providers/connect"] = () => {
    list = list.map((p) => (p.id === "tavily" ? { ...p, connected: true } : p));
    return { ok: true };
  };
  await open("search-provider");
  expect(document.querySelector('[data-search-provider="brave"]')!.textContent).toContain("in use");
  const key = document.querySelector('[data-search-provider="tavily"] input') as HTMLInputElement;
  key.value = "tv-key";
  await click(document.querySelector('[data-search-provider="tavily"] button')!);
  await flush();
  expect(calls.find((c) => c.method === "_keryx/search_providers/connect")!.params).toEqual({ providerId: "tavily", apiKey: "tv-key" });
  expect(document.body.innerHTML.includes("tv-key")).toBe(false);
  expect(document.querySelector('[data-search-provider="tavily"] button')!.textContent).toBe("Use");
});

// ---- review round: account branches ---------------------------------------------------------------

const connectCalls = () => calls.filter((c) => c.method === "_keryx/providers/connect");

test("a further account without a credential stays on the Connected tab: Not signed in, Reconnect, Disconnect, no Test", async () => {
  const list: ProviderInfo[] = [
    ...ACCOUNTS,
    { id: "openai-codex-2", label: "Team", typeLabel: "OpenAI Codex", accountOf: "openai-codex", connected: false, authMethods: ["device-code"], needsBaseUrl: false },
  ] as unknown as ProviderInfo[];
  handlers["_keryx/providers/list"] = () => ({ providers: list });
  handlers["_keryx/providers/disconnect"] = () => ({});
  await open("connect", "", api(WITH_RENAME));
  expect(row("openai-codex-2")).not.toBeNull();
  expect(row("openai-codex-2").textContent).toContain("Not signed in");
  expect(rowButton("openai-codex-2", "Test")).toBeUndefined();
  expect(rowButton("openai-codex-2", "Rename")).not.toBeUndefined();
  expect(rowButton("openai-codex-2", "Disconnect")).not.toBeUndefined();
  await click(rowButton("openai-codex-2", "Reconnect")!);
  expect(button("Sign in with Team")).not.toBeUndefined();
});

test("TST-R4-W3-F-003: Disconnect on an account row confirms by the account's name and sends that account's id only", async () => {
  const list = [
    ...ACCOUNTS,
    { id: "openai-codex-2", label: "Team", typeLabel: "OpenAI Codex", accountOf: "openai-codex", connected: false, authMethods: ["device-code"], needsBaseUrl: false },
  ] as unknown as ProviderInfo[];
  handlers["_keryx/providers/list"] = () => ({ providers: list });
  handlers["_keryx/providers/disconnect"] = () => ({});
  await open("connect", "", api(WITH_RENAME));
  await click(rowButton("openai-codex-2", "Disconnect")!);
  expect(calls.some((c) => c.method === "_keryx/providers/disconnect")).toBe(false);
  expect(document.body.textContent).toContain("Disconnect Team?");
  const confirmBtn = Array.from(document.querySelectorAll('[role="dialog"] [role="dialog"] button, .dialog button')).filter((b) => b.textContent === "Disconnect").pop()!;
  await click(confirmBtn);
  await flush();
  expect(calls.filter((c) => c.method === "_keryx/providers/disconnect").map((c) => c.params)).toEqual([{ providerId: "openai-codex-2" }]);
});

test("the type's own name is shown beside a renamed account, and in the new-account form title", async () => {
  const list = [
    { id: "deepseek", label: "Main", typeLabel: "DeepSeek", connected: true, authMethods: ["api-key"], needsBaseUrl: false, nextAccountId: "deepseek-3" },
    { id: "deepseek-2", label: "Work", typeLabel: "DeepSeek", accountOf: "deepseek", connected: true, authMethods: ["api-key"], needsBaseUrl: false },
    { id: "anthropic", label: "Anthropic", typeLabel: "Anthropic", connected: true, authMethods: ["api-key"], needsBaseUrl: false },
  ] as unknown as ProviderInfo[];
  handlers["_keryx/providers/list"] = () => ({ providers: list });
  await open("connect", "", api(WITH_RENAME));
  expect(row("deepseek-2").querySelector(".providers-row-detail")!.textContent).toBe("DeepSeek");
  expect(row("deepseek").querySelector(".providers-row-detail")!.textContent).toBe("DeepSeek");
  // An account that keeps its type's name does not print it twice (TST-R2-W1-F-004).
  expect(row("anthropic").querySelector(".providers-row-detail")).toBeNull();
  await click(tab("Add"));
  expect(row("deepseek").textContent).toContain("DeepSeek");
  await click(rowButton("deepseek", "Add another account")!);
  expect(document.querySelector(".providers-form-title")!.textContent).toBe("Another DeepSeek account");
});

test("Enter in the Name field of a device-only new account connects nothing", async () => {
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  await open("connect", "", api(WITH_RENAME));
  await click(tab("Add"));
  await click(rowButton("openai-codex", "Add another account")!);
  await submit(document.querySelector<HTMLInputElement>('input[name="account-name"]')!);
  expect(connectCalls()).toHaveLength(0);
  expect(calls.some((c) => c.method === "_keryx/providers/login")).toBe(false);
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

test("Rename refuses an empty name and sends nothing", async () => {
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/rename"] = () => ({ ok: true });
  await open("connect", "", api(WITH_RENAME));
  await click(rowButton("anthropic-2", "Rename")!);
  const field = row("anthropic-2").querySelector<HTMLInputElement>("input")!;
  await setValue(field, "   ");
  await submit(field);
  expect(row("anthropic-2").querySelector('[role="alert"]')!.textContent).toBe("Enter a name.");
  expect(calls.some((c) => c.method === "_keryx/providers/rename")).toBe(false);
});

test("Rename is offered only for an account or a type that can have more; the Reconnect gate also holds off a refused account (defensive)", async () => {
  // These rows carry no typeLabel: an older keryx (the fallback path). nextAccountId is a free id. The
  // refused account is a defensive input: keryx's rowFor sets a refusal only for a row with no auth
  // methods, which a further account (an accountable type) never has (TST-R4-W3-F-004).
  const list: ProviderInfo[] = [
    { id: "plain", label: "Plain", connected: true, authMethods: ["api-key"], needsBaseUrl: false },
    { id: "anthropic", label: "Anthropic", connected: true, authMethods: ["api-key"], needsBaseUrl: false, nextAccountId: "anthropic-3" },
    { id: "anthropic-2", label: "Work", accountOf: "anthropic", connected: false, authMethods: [], needsBaseUrl: false, refusal: "Locked by policy." },
  ];
  handlers["_keryx/providers/list"] = () => ({ providers: list });
  await open("connect", "", api(WITH_RENAME));
  expect(rowButton("plain", "Rename")).toBeUndefined();
  expect(rowButton("anthropic", "Rename")).not.toBeUndefined();
  expect(rowButton("anthropic-2", "Rename")).not.toBeUndefined();
  expect(rowButton("anthropic-2", "Reconnect")).toBeUndefined();
  expect(row("anthropic-2").textContent).toContain("Locked by policy.");
});

test("a cleared Name sends newAccount {} and the note names the id keryx gave", async () => {
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/connect"] = () => ({ ok: true, providerId: "anthropic-3" });
  await open("connect", "", api(WITH_RENAME));
  await click(tab("Add"));
  await click(rowButton("anthropic", "Add another account")!);
  await setValue(document.querySelector<HTMLInputElement>('input[name="account-name"]')!, "  ");
  const key = document.querySelector<HTMLInputElement>('input[type="password"]')!;
  key.value = "test-only-key-1";
  await submit(key);
  await flush();
  expect(connectCalls()[0]!.params).toMatchObject({ newAccount: {} });
  expect((connectCalls()[0]!.params as { newAccount: object }).newAccount).toEqual({});
  expect(document.body.textContent).toContain("anthropic-3 is connected");
});

test("leaving a new-account login before its challenge cancels it by its requestId at once, and the next login does not adopt its challenge", async () => {
  const logins: ((v: unknown) => void)[] = [];
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/login"] = () => new Promise((r) => logins.push(r));
  handlers["_keryx/providers/login_cancel"] = () => ({});
  await open("connect", "", api(WITH_RENAME));
  await click(tab("Add"));
  await click(rowButton("openai-codex", "Add another account")!);
  await setValue(document.querySelector<HTMLInputElement>('input[name="account-name"]')!, "Team");
  await click(button("Sign in with OpenAI Codex"));
  const abandoned = sentRequestId();
  await click(button("All providers")); // unmounts the login before any challenge
  expect(cancels()).toEqual([{ requestId: abandoned }]);

  await click(rowButton("openai-codex", "Add another account")!);
  await setValue(document.querySelector<HTMLInputElement>('input[name="account-name"]')!, "Personal");
  await click(button("Sign in with OpenAI Codex"));
  const mine = sentRequestId();
  expect(mine).not.toBe(abandoned);
  // The abandoned login's challenge, had keryx sent it before the cancel landed: not shown.
  await act(async () => emit({ loginId: "OLD", providerId: "openai-codex-2", accountOf: "openai-codex", requestId: abandoned, userCode: "STALE", verificationUri: "https://auth.example/device" }));
  await flush();
  expect(document.querySelector(".device-code")).toBeNull();
  await act(async () => emit({ loginId: "NEW", providerId: "openai-codex-3", accountOf: "openai-codex", requestId: mine, userCode: "MINE", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")!.textContent).toBe("MINE");
  expect(cancels()).toEqual([{ requestId: abandoned }]);
});

test("a new-account login sends a fresh requestId and adopts only the challenge that echoes it", async () => {
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/login"] = () => new Promise((r) => (loginResolve = r));
  await open("connect", "", api(WITH_RENAME));
  await click(tab("Add"));
  await click(rowButton("openai-codex", "Add another account")!);
  await click(button("Sign in with OpenAI Codex"));
  const id = sentRequestId();
  expect(id.length).toBeGreaterThan(0);

  // Same type, first to arrive, but another login's tag: not adopted, even though no id is bound yet.
  await act(async () => emit({ loginId: "LX", providerId: "openai-codex-5", accountOf: "openai-codex", requestId: "someone-else", userCode: "THEIRS", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")).toBeNull();
  await act(async () => emit({ loginId: "L1", providerId: "openai-codex-2", accountOf: "openai-codex", requestId: id, userCode: "MINE", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")!.textContent).toBe("MINE");
  await act(async () => emit({ loginId: "LY", providerId: "openai-codex-6", accountOf: "openai-codex", requestId: "someone-else", userCode: "THEIRS", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")!.textContent).toBe("MINE");

  // A second login of this dialog gets its own tag.
  await act(async () => loginResolve!({ outcome: "cancelled", providerId: "openai-codex-2" }));
  await flush();
  await click(button("Sign in with OpenAI Codex"));
  expect(sentRequestId()).not.toBe(id);
});

test("an abandoned new-account login sends one cancel, by its own requestId; no later challenge sends another", async () => {
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/login"] = () => new Promise(() => {});
  handlers["_keryx/providers/login_cancel"] = () => ({});
  await open("connect", "", api(WITH_RENAME));
  await click(tab("Add"));
  await click(rowButton("openai-codex", "Add another account")!);
  await click(button("Sign in with OpenAI Codex"));
  const id = sentRequestId();
  await click(button("All providers")); // unmounts the login before any challenge
  await act(async () => emit({ loginId: "OTHER", providerId: "openai-codex-7", accountOf: "openai-codex", requestId: "someone-else", userCode: "X", verificationUri: "https://auth.example/device" }));
  await act(async () => emit({ loginId: "OURS", providerId: "openai-codex-2", accountOf: "openai-codex", requestId: id, userCode: "Y", verificationUri: "https://auth.example/device" }));
  await flush();
  expect(cancels()).toEqual([{ requestId: id }]);
});

// ---- review round 2: leaving any login, the Connected badge, an unchecked key --------------------------

test("LOG-R2-W6-F-001: a type's own sign-in left before its challenge is cancelled by its requestId; the retry is a new login with a new tag", async () => {
  handlers["_keryx/providers/login"] = () => new Promise(() => {});
  handlers["_keryx/providers/login_cancel"] = () => ({});
  await open();
  await click(tab("Add"));
  await click(document.querySelector('[data-provider="openai-codex"] button')!);
  await click(button("Sign in with OpenAI Codex"));
  const abandoned = sentRequestId();
  await click(button("All providers")); // unmounts the login form before any challenge
  expect(cancels()).toEqual([{ requestId: abandoned }]);

  await click(document.querySelector('[data-provider="openai-codex"] button')!);
  await click(button("Sign in with OpenAI Codex"));
  const retry = sentRequestId();
  expect(retry).not.toBe(abandoned);
  // The abandoned login's late challenge is not this form's, though it names the same provider.
  await act(async () => emit({ loginId: "OLD", providerId: "openai-codex", requestId: abandoned, userCode: "STALE", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")).toBeNull();
  await act(async () => emit({ loginId: "NEW", providerId: "openai-codex", requestId: retry, userCode: "MINE", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")!.textContent).toBe("MINE");
  expect(cancels()).toEqual([{ requestId: abandoned }]);
});

test("LOG-R2-W6-F-001: the Reconnect of a signed-out further account, left before its challenge or after it, is cancelled on keryx's side", async () => {
  const list: ProviderInfo[] = [
    ...ACCOUNTS,
    { id: "openai-codex-2", label: "Team", accountOf: "openai-codex", connected: false, authMethods: ["device-code"], needsBaseUrl: false },
  ];
  handlers["_keryx/providers/list"] = () => ({ providers: list });
  handlers["_keryx/providers/login"] = () => new Promise(() => {});
  handlers["_keryx/providers/login_cancel"] = () => ({});
  await open("connect", "", api(WITH_RENAME));
  await click(rowButton("openai-codex-2", "Reconnect")!);
  await click(button("Sign in with Team"));
  const before = sentRequestId();
  expect(calls.filter((c) => c.method === "_keryx/providers/login").at(-1)!.params).toEqual({ providerId: "openai-codex-2", requestId: before });
  await click(button("All providers"));
  expect(cancels()).toEqual([{ requestId: before }]);

  // After its challenge the login is named by the loginId the challenge carried.
  await click(tab("Connected"));
  await click(rowButton("openai-codex-2", "Reconnect")!);
  await click(button("Sign in with Team"));
  const after = sentRequestId();
  await act(async () => emit({ loginId: "L-TEAM", providerId: "openai-codex-2", accountOf: "openai-codex", requestId: after, userCode: "TEAM-1", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")!.textContent).toBe("TEAM-1");
  await click(button("All providers"));
  expect(cancels()).toEqual([{ requestId: before }, { loginId: "L-TEAM" }]);
});

test("a form with no login running adopts no challenge and, when left, cancels nothing", async () => {
  handlers["_keryx/providers/login"] = () => new Promise((r) => (loginResolve = r));
  handlers["_keryx/providers/login_cancel"] = () => ({});
  await open();
  await click(tab("Add"));
  await click(document.querySelector('[data-provider="openai-codex"] button')!);
  // Before any login: another login's challenge for this provider (a keryx that echoes no tag) is not this form's.
  await act(async () => emit({ loginId: "ELSEWHERE", providerId: "openai-codex", userCode: "X", verificationUri: "https://auth.example/device" }));
  await click(button("All providers"));
  expect(cancels()).toEqual([]);

  // After a login that ended: its tag and loginId are spent, so leaving sends no cancel.
  await click(document.querySelector('[data-provider="openai-codex"] button')!);
  await click(button("Sign in with OpenAI Codex"));
  const tag = sentRequestId();
  // The login reached its own challenge, so a loginId is held; the login then ends.
  await act(async () => emit({ loginId: "SPENT", providerId: "openai-codex", requestId: tag, userCode: "SPENT-1", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")!.textContent).toBe("SPENT-1");
  await act(async () => loginResolve!({ outcome: "failed", error: "The vendor refused." }));
  await flush();
  expect(document.body.textContent).toContain("The vendor refused.");
  await act(async () => emit({ loginId: "LATE", providerId: "openai-codex", requestId: tag, userCode: "LATE", verificationUri: "https://auth.example/device" }));
  await click(button("All providers"));
  expect(cancels()).toEqual([]);
});

test("TST-R2-W4-F-001: an abandoned new-account login never cancels the first account's own sign-in started after it", async () => {
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/login"] = () => new Promise(() => {});
  handlers["_keryx/providers/login_cancel"] = () => ({});
  await open("connect", "", api(WITH_RENAME));
  await click(tab("Add"));
  await click(rowButton("openai-codex", "Add another account")!);
  await click(button("Sign in with OpenAI Codex"));
  const abandoned = sentRequestId();
  await click(button("All providers")); // unmounts the login before any challenge

  await click(rowButton("openai-codex", "Reconnect")!);
  await click(button("Sign in with OpenAI Codex"));
  const own = sentRequestId();
  await act(async () => emit({ loginId: "FIRST", providerId: "openai-codex", requestId: own, userCode: "OWN-1", verificationUri: "https://auth.example/device" }));
  await flush();
  expect(document.querySelector(".device-code")!.textContent).toBe("OWN-1");
  expect(cancels()).toEqual([{ requestId: abandoned }]);
});

test("TST-R2-W1-F-003: a login abandoned before its challenge that then fails without one leaves the next login's challenge alone", async () => {
  const logins: ((v: unknown) => void)[] = [];
  handlers["_keryx/providers/list"] = () => ({ providers: ACCOUNTS });
  handlers["_keryx/providers/login"] = () => new Promise((r) => logins.push(r));
  handlers["_keryx/providers/login_cancel"] = () => ({});
  await open("connect", "", api(WITH_RENAME));
  await click(tab("Add"));
  await click(rowButton("openai-codex", "Add another account")!);
  await click(button("Sign in with OpenAI Codex"));
  const abandoned = sentRequestId();
  await click(button("All providers"));
  await act(async () => logins[0]!({ outcome: "failed", error: "The vendor refused.", providerId: "openai-codex-2" }));
  await flush();

  await click(rowButton("openai-codex", "Add another account")!);
  await click(button("Sign in with OpenAI Codex"));
  const next = sentRequestId();
  await act(async () => emit({ loginId: "NEXT", providerId: "openai-codex-3", accountOf: "openai-codex", requestId: next, userCode: "NEXT-1", verificationUri: "https://auth.example/device" }));
  await flush();
  expect(document.querySelector(".device-code")!.textContent).toBe("NEXT-1");
  expect(cancels()).toEqual([{ requestId: abandoned }]);
});

test("LOG-R2-W6-F-002: the Connected badge counts the rows the tab lists, a signed-out further account included", async () => {
  const list: ProviderInfo[] = [
    ...ACCOUNTS,
    { id: "openai-codex-2", label: "Team", accountOf: "openai-codex", connected: false, authMethods: ["device-code"], needsBaseUrl: false },
  ];
  handlers["_keryx/providers/list"] = () => ({ providers: list });
  await open("connect", "", api(WITH_RENAME));
  const listed = document.querySelectorAll(".providers-row").length;
  expect(listed).toBe(4);
  expect(tab("Connected").querySelector(".tab-count")!.textContent).toBe(String(listed));
});

test("LOG-R2-W1-F-001: a key keryx could not check is reported as saved but not checked", async () => {
  const list: ProviderInfo[] = [
    { id: "gemini", label: "Google Gemini", connected: false, authMethods: ["api-key"], needsBaseUrl: false },
    { id: "openai", label: "OpenAI", connected: false, authMethods: ["api-key"], needsBaseUrl: false },
  ];
  handlers["_keryx/providers/list"] = () => ({ providers: list });
  handlers["_keryx/providers/connect"] = (params) =>
    (params as { providerId: string }).providerId === "gemini" ? { ok: true, models: 4, checked: false } : { ok: true, models: 9 };
  await open("connect", "gemini");
  const key = document.querySelector<HTMLInputElement>('input[type="password"]')!;
  key.value = "test-only-gemini-key";
  await submit(key);
  await flush();
  const note = document.querySelector(".notice-info")!.textContent!;
  expect(note).toContain("Google Gemini is saved");
  expect(note).toContain("not checked");
  expect(note).not.toContain("is connected");

  await click(tab("Add"));
  await click(document.querySelector('[data-provider="openai"] button')!);
  const other = document.querySelector<HTMLInputElement>('input[type="password"]')!;
  other.value = "test-only-openai-key";
  await submit(other);
  await flush();
  expect(document.querySelector(".notice-info")!.textContent).toContain("OpenAI is connected");
});

test("typeLabel from the row is shown without a type row to look it up in", async () => {
  const list: ProviderInfo[] = [
    { id: "deepseek-2", label: "Work", typeLabel: "DeepSeek", accountOf: "deepseek", connected: true, authMethods: ["api-key"], needsBaseUrl: false },
  ];
  handlers["_keryx/providers/list"] = () => ({ providers: list });
  await open("connect", "", api(WITH_RENAME));
  expect(row("deepseek-2").querySelector(".providers-row-detail")!.textContent).toBe("DeepSeek");
});

test("an older keryx without typeLabel shows the type row's label", async () => {
  const list: ProviderInfo[] = [
    { id: "deepseek", label: "DeepSeek", connected: true, authMethods: ["api-key"], needsBaseUrl: false, nextAccountId: "deepseek-3" },
    { id: "deepseek-2", label: "Work", accountOf: "deepseek", connected: true, authMethods: ["api-key"], needsBaseUrl: false },
  ];
  handlers["_keryx/providers/list"] = () => ({ providers: list });
  await open("connect", "", api(WITH_RENAME));
  expect(row("deepseek-2").querySelector(".providers-row-detail")!.textContent).toBe("DeepSeek");
});

test("TST-R4-W3-F-002: a login that got its challenge and then failed leaves the form without a cancel", async () => {
  handlers["_keryx/providers/login"] = () => new Promise((r) => (loginResolve = r));
  handlers["_keryx/providers/login_cancel"] = () => ({});
  await open();
  await click(tab("Add"));
  await click(document.querySelector('[data-provider="openai-codex"] button')!);
  await click(button("Sign in with OpenAI Codex"));
  await act(async () => emit({ loginId: "L1", providerId: "openai-codex", requestId: sentRequestId(), userCode: "CODE-1", verificationUri: "https://auth.example/device" }));
  expect(document.querySelector(".device-code")!.textContent).toBe("CODE-1");
  await act(async () => loginResolve!({ outcome: "failed", error: "Sign-in failed upstream." }));
  await flush();
  expect(document.body.textContent).toContain("Sign-in failed upstream.");
  await click(button("All providers"));
  // The login is over: nothing is left to cancel, so leaving names no login to keryx.
  expect(cancels()).toEqual([]);
});

test("ARC-R4-W3-F-001: a login is named by its loginId, else by its tag, else not at all", async () => {
  const { cancelParamsFor } = await import("./ProvidersDialog");
  expect(cancelParamsFor("L1", "tag")).toEqual({ loginId: "L1" });
  expect(cancelParamsFor(null, "tag")).toEqual({ requestId: "tag" });
  expect(cancelParamsFor(null, null)).toBeNull();
});

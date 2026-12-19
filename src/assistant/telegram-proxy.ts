// Corporate proxy and certificate support for the assistant's Telegram connection (flow 540, R19, AC18).
//
// Scope: HONOUR what the machine's administrator already configured (HTTPS_PROXY / HTTP_PROXY /
// NO_PROXY, a corporate root certificate in NODE_EXTRA_CA_CERTS) and, when the network still says no,
// SAY SO plainly. There is no tunnelling, no fallback endpoint, no certificate-verification bypass
// and no suggestion to disable inspection. `rejectUnauthorized` is never set anywhere in this file.
//
// Runtime: keryx runs under Bun (`#!/usr/bin/env bun`, engines.bun). Bun's fetch takes a per-request
// `proxy` URL and `tls.ca`; both are passed explicitly here so the behaviour does not depend on how a
// given Bun version reads the environment. Under Node (tests, tooling) the extra options are ignored
// by the built-in fetch and Node's own NODE_EXTRA_CA_CERTS handling applies; no dependency is added.

import { rmSync } from "node:fs";
import path from "node:path";
import tls from "node:tls";
import { ensureAssistantDir, assistantDirPath } from "./paths";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";

export type ProxyEnv = Record<string, string | undefined>;

/** `user:pass@` in a URL becomes `***@`. Safe on text that is not a URL. */
export function redactProxyCredentials(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@]*@/gi, "$1***@");
}

function envValue(env: ProxyEnv, name: string): string | undefined {
  // Lower case wins over upper case, as in curl and undici; an empty value counts as unset.
  for (const key of [name.toLowerCase(), name.toUpperCase()]) {
    const value = env[key];
    if (value !== undefined && value.trim().length > 0) return value.trim();
  }
  return undefined;
}

function defaultPort(protocol: string): string {
  return protocol === "https:" ? "443" : protocol === "http:" ? "80" : "";
}

function noProxyMatches(entryRaw: string, host: string, port: string): boolean {
  let entry = entryRaw.trim().toLowerCase();
  if (entry.length === 0) return false;
  if (entry === "*") return true;
  let entryPort = "";
  const portMatch = /^(.*):(\d+)$/.exec(entry);
  if (portMatch !== null && !entry.startsWith("[")) {
    entry = portMatch[1] ?? "";
    entryPort = portMatch[2] ?? "";
  }
  if (entryPort !== "" && entryPort !== port) return false;
  entry = entry.replace(/^\*\./, ".");
  if (entry === "*" || entry === "") return entry === "*";
  if (entry.startsWith(".")) {
    return host.endsWith(entry) || host === entry.slice(1);
  }
  return host === entry || host.endsWith(`.${entry}`);
}

/** True when NO_PROXY exempts this URL. Wildcard `*`, suffix (`.corp`, `*.corp`, `corp`) and `host:port` rules. */
export function isExemptFromProxy(url: string, env: ProxyEnv): boolean {
  const list = envValue(env, "NO_PROXY");
  if (list === undefined) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const port = parsed.port !== "" ? parsed.port : defaultPort(parsed.protocol);
  return list.split(/[,\s]+/).some((entry) => noProxyMatches(entry, host, port));
}

/**
 * The proxy URL that applies to `url`, or undefined for a direct connection. https uses HTTPS_PROXY and
 * falls back to HTTP_PROXY (as undici does); http uses HTTP_PROXY. NO_PROXY is honoured first.
 */
export function resolveProxyFor(url: string, env: ProxyEnv): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return undefined;
  if (isExemptFromProxy(url, env)) return undefined;
  const proxy = parsed.protocol === "https:" ? (envValue(env, "HTTPS_PROXY") ?? envValue(env, "HTTP_PROXY")) : envValue(env, "HTTP_PROXY");
  if (proxy === undefined) return undefined;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(proxy) ? proxy : `http://${proxy}`;
  try {
    new URL(withScheme);
  } catch {
    return undefined;
  }
  return withScheme;
}

export type ConnectionErrorKind = "proxy-blocked" | "tls-untrusted" | "token-invalid" | "network-down" | "other";

export interface ConnectionClassification {
  kind: ConnectionErrorKind;
  host: string;
  message: string;
}

export interface ClassifyContext {
  /** Proxy URL in use, if any. Only its host is used. */
  proxy?: string | undefined;
}

const TLS_CODES = new Set([
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "CERT_HAS_EXPIRED",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_GET_ISSUER_CERT",
  "CERT_UNTRUSTED",
  "ERR_TLS_CERT_ALTNAME_INVALID",
]);
const NETWORK_CODES = new Set(["ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN", "ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "ConnectionClosed", "FailedToOpenSocket"]);

function chain(err: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let current: unknown = err;
  for (let i = 0; i < 5 && typeof current === "object" && current !== null; i += 1) {
    out.push(current as Record<string, unknown>);
    current = (current as { cause?: unknown }).cause;
  }
  return out;
}

function proxyHostOf(proxy: string | undefined): string | undefined {
  if (proxy === undefined) return undefined;
  try {
    return new URL(proxy).host;
  } catch {
    return undefined;
  }
}

function issuerOf(layers: Record<string, unknown>[]): string | undefined {
  for (const layer of layers) {
    const cert = layer.cert;
    const issuer = typeof cert === "object" && cert !== null ? (cert as { issuer?: unknown }).issuer : layer.issuer;
    let name: string | undefined;
    if (typeof issuer === "string") name = issuer;
    else if (typeof issuer === "object" && issuer !== null) {
      const record = issuer as Record<string, unknown>;
      const pick = record.CN ?? record.O;
      if (typeof pick === "string") name = pick;
    }
    if (name !== undefined) {
      // eslint-disable-next-line no-control-regex
      const clean = redactProxyCredentials(name).replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 80);
      if (clean.length > 0) return clean;
    }
  }
  return undefined;
}

const ASK_IT_ALLOW = (host: string): string => `ask IT for an allow rule for ${host}, or trust the corporate root certificate through NODE_EXTRA_CA_CERTS`;

function build(kind: ConnectionErrorKind, host: string, message: string): ConnectionClassification {
  return { kind, host, message: redactProxyCredentials(message) };
}

/** Classify a failed fetch. Messages are built from fixed text and the host only, never from the error text. */
export function classifyConnectionError(err: unknown, host: string, context: ClassifyContext = {}): ConnectionClassification {
  const layers = chain(err);
  const codes = layers.flatMap((layer) => [layer.code, layer.name].filter((v): v is string => typeof v === "string"));
  const text = layers.map((layer) => (typeof layer.message === "string" ? layer.message : "")).join(" ");
  const lower = text.toLowerCase();
  const proxyHost = proxyHostOf(context.proxy);

  const tlsCode = codes.find((code) => TLS_CODES.has(code));
  if (tlsCode !== undefined || /self[- ]signed certificate|unable to verify the first certificate|certificate has expired|unable to get local issuer|unknown ca|certificate verify failed/.test(lower)) {
    const issuer = issuerOf(layers);
    const who = issuer === undefined ? "" : ` (issuer: ${issuer})`;
    return build("tls-untrusted", host, `The certificate presented for ${host} is not trusted${who}; a corporate inspection proxy usually causes this. To fix it, ${ASK_IT_ALLOW(host)}.`);
  }
  if (/\b(407|403|502)\b/.test(lower) && /proxy|tunnel|connect/.test(lower)) {
    return build("proxy-blocked", host, `The proxy refused the connection to ${host}. To fix it, ${ASK_IT_ALLOW(host)}.`);
  }
  if (codes.includes("ECONNREFUSED") && proxyHost !== undefined) {
    return build("proxy-blocked", host, `The proxy ${proxyHost} refused the connection to ${host}. To fix it, ${ASK_IT_ALLOW(host)}.`);
  }
  if (codes.some((code) => code === "ProxyConnectionRefused" || code === "ERR_PROXY_CONNECT_FAILED")) {
    return build("proxy-blocked", host, `The proxy refused the connection to ${host}. To fix it, ${ASK_IT_ALLOW(host)}.`);
  }
  if (layers.some((layer) => layer.status === 401 || layer.statusCode === 401) || /\b401\b.*unauthorized/.test(lower)) {
    return build("token-invalid", host, `Telegram at ${host} rejected the bot token (401). Re-enter the token from BotFather with the assistant's Telegram setup.`);
  }
  if (codes.some((code) => NETWORK_CODES.has(code)) || /network is unreachable|offline|timed out|timeout|dns/.test(lower)) {
    return build("network-down", host, `${host} cannot be reached (network down, DNS failure or timeout). Check the machine's connection and retry.`);
  }
  return build("other", host, `The connection to ${host} failed for a reason keryx does not recognise.`);
}

export interface ResponseLike {
  status: number;
  contentType?: string | null | undefined;
}

/**
 * Classify a response that arrived but is not what Telegram sends. Telegram answers JSON; an HTML body
 * where JSON was expected, or a 407 / 403 / 502 from the path, is a proxy or filter, not Telegram.
 * Returns undefined for an ordinary Telegram answer.
 *
 * Telegram's own front end answers an outage (500, 502, 503, 504) with an HTML page too. With no proxy
 * configured that is Telegram being down, not a proxy refusing: it is `other` then (review S-13). A 407
 * names a proxy whatever is configured.
 */
export function classifyResponse(response: ResponseLike, host: string, options: { proxy?: string | undefined } = {}): ConnectionClassification | undefined {
  const type = (response.contentType ?? "").toLowerCase();
  const isJson = type.includes("json");
  const blocked = `The proxy or content filter refused ${host}. To fix it, ${ASK_IT_ALLOW(host)}.`;
  if (response.status === 407) return build("proxy-blocked", host, blocked);
  if (response.status === 401 && isJson) {
    return build("token-invalid", host, `Telegram at ${host} rejected the bot token (401). Re-enter the token from BotFather with the assistant's Telegram setup.`);
  }
  if (!isJson && response.status >= 500 && options.proxy === undefined) {
    return build("other", host, `${host} answered HTTP ${response.status}: Telegram's servers are failing for now. Nothing to fix here; it is tried again.`);
  }
  if (type.includes("html")) return build("proxy-blocked", host, blocked);
  if ((response.status === 403 || response.status === 502) && !isJson) return build("proxy-blocked", host, blocked);
  return undefined;
}

export interface AssistantFetchDeps {
  fetchImpl?: typeof fetch | undefined;
  /** Guarded file read for NODE_EXTRA_CA_CERTS; returns undefined when unreadable. */
  readCa?: ((file: string) => string | undefined) | undefined;
  rootCertificates?: readonly string[] | undefined;
  onFailure?: ((failure: ConnectionClassification) => void) | undefined;
  onSuccess?: (() => void) | undefined;
}

function defaultReadCa(file: string): string | undefined {
  const read = readConfigFile(file);
  return read.ok && read.text.includes("BEGIN CERTIFICATE") ? read.text : undefined;
}

/** Extra per-request options: the proxy for this URL and, when set, the corporate CA appended to the default roots. Never `rejectUnauthorized`. */
export function buildTransportOptions(url: string, env: ProxyEnv, deps: AssistantFetchDeps = {}): { proxy?: string; tls?: { ca: string[] } } {
  const options: { proxy?: string; tls?: { ca: string[] } } = {};
  const proxy = resolveProxyFor(url, env);
  if (proxy !== undefined) options.proxy = proxy;
  const file = env.NODE_EXTRA_CA_CERTS?.trim();
  if (file !== undefined && file.length > 0) {
    const pem = (deps.readCa ?? defaultReadCa)(file);
    if (pem !== undefined) options.tls = { ca: [...(deps.rootCertificates ?? tls.rootCertificates), pem] };
  }
  return options;
}

/** A fetch that honours the proxy environment and extra roots, and reports classified failures to `deps`. */
export function createAssistantFetch(env: ProxyEnv, deps: AssistantFetchDeps = {}): typeof fetch {
  const inner = deps.fetchImpl ?? globalThis.fetch;
  const wrapped = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let host = "unknown host";
    try {
      host = new URL(url).hostname;
    } catch {
      // keep the placeholder
    }
    const transport = buildTransportOptions(url, env, deps);
    let response: Response;
    try {
      response = await inner(input, { ...init, ...transport } as RequestInit);
    } catch (error) {
      if (init?.signal?.aborted !== true) deps.onFailure?.(classifyConnectionError(error, host, { proxy: transport.proxy }));
      throw error;
    }
    const failure = classifyResponse({ status: response.status, contentType: response.headers.get("content-type") }, host, { proxy: transport.proxy });
    if (failure !== undefined) deps.onFailure?.(failure);
    else deps.onSuccess?.();
    return response;
  };
  return wrapped as typeof fetch;
}

// ---- persisted last error, so `status` (another process) can show it ----

export const TELEGRAM_LAST_ERROR_FILE = "telegram-last-error.json";

export interface TelegramLastError {
  kind: ConnectionErrorKind;
  host: string;
  message: string;
  at: string;
}

function lastErrorPath(dir?: string): string {
  return path.join(assistantDirPath(dir), TELEGRAM_LAST_ERROR_FILE);
}

const KINDS: readonly string[] = ["proxy-blocked", "tls-untrusted", "token-invalid", "network-down", "other"];

export function readTelegramLastError(dir?: string): TelegramLastError | undefined {
  const read = readConfigFile(lastErrorPath(dir));
  if (!read.ok) return undefined;
  try {
    const parsed = JSON.parse(read.text) as Partial<TelegramLastError>;
    if (typeof parsed.kind === "string" && KINDS.includes(parsed.kind) && typeof parsed.host === "string" && typeof parsed.message === "string" && typeof parsed.at === "string") {
      return { kind: parsed.kind as ConnectionErrorKind, host: parsed.host, message: redactProxyCredentials(parsed.message), at: parsed.at };
    }
  } catch {
    // unreadable file means no error to show
  }
  return undefined;
}

/** Writes on a change of state only, so a long poll loop does not touch the disk every request. */
export function createLastErrorRecorder(dir?: string, now: () => Date = () => new Date()): Pick<AssistantFetchDeps, "onFailure" | "onSuccess"> {
  let current: string | undefined;
  return {
    onFailure(failure) {
      const key = `${failure.kind}|${failure.host}`;
      if (key === current) return;
      current = key;
      try {
        ensureAssistantDir(dir);
        const row: TelegramLastError = { ...failure, at: now().toISOString() };
        writeOwnerOnlyFileAtomic(lastErrorPath(dir), `${JSON.stringify(row)}\n`);
      } catch {
        // status is best effort; the poller must not fail because of it
      }
    },
    onSuccess() {
      if (current === "ok") return;
      current = "ok";
      try {
        rmSync(lastErrorPath(dir), { force: true });
      } catch {
        // best effort
      }
    },
  };
}

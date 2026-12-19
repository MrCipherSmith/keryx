import { describe, expect, test } from "bun:test";
import {
  buildTransportOptions,
  classifyConnectionError,
  classifyResponse,
  createAssistantFetch,
  redactProxyCredentials,
  resolveProxyFor,
  type ConnectionClassification,
} from "./telegram-proxy";

const TG = "https://api.telegram.org/botTOKEN/getMe";

function codeError(code: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(`connect failed ${code}`), { code }, extra);
}

describe("resolveProxyFor", () => {
  test("https uses HTTPS_PROXY, falls back to HTTP_PROXY, http uses HTTP_PROXY only", () => {
    expect(resolveProxyFor(TG, { HTTPS_PROXY: "http://p:3128" })).toBe("http://p:3128");
    expect(resolveProxyFor(TG, { HTTP_PROXY: "http://q:3128" })).toBe("http://q:3128");
    expect(resolveProxyFor("http://example.com/", { HTTPS_PROXY: "http://p:3128" })).toBeUndefined();
    expect(resolveProxyFor("http://example.com/", { http_proxy: "http://q:3128" })).toBe("http://q:3128");
  });

  test("lower case wins, empty means unset, bare host:port gets a scheme", () => {
    expect(resolveProxyFor(TG, { https_proxy: "http://low:1", HTTPS_PROXY: "http://up:1" })).toBe("http://low:1");
    expect(resolveProxyFor(TG, { HTTPS_PROXY: "  " })).toBeUndefined();
    expect(resolveProxyFor(TG, { HTTPS_PROXY: "proxy.corp:8080" })).toBe("http://proxy.corp:8080");
    expect(resolveProxyFor(TG, {})).toBeUndefined();
    expect(resolveProxyFor("not a url", { HTTPS_PROXY: "http://p:1" })).toBeUndefined();
  });

  test("NO_PROXY wildcard, suffix and port rules", () => {
    const base = { HTTPS_PROXY: "http://p:3128" };
    expect(resolveProxyFor(TG, { ...base, NO_PROXY: "*" })).toBeUndefined();
    expect(resolveProxyFor(TG, { ...base, NO_PROXY: "telegram.org" })).toBeUndefined();
    expect(resolveProxyFor(TG, { ...base, NO_PROXY: ".telegram.org" })).toBeUndefined();
    expect(resolveProxyFor(TG, { ...base, NO_PROXY: "*.telegram.org" })).toBeUndefined();
    expect(resolveProxyFor(TG, { ...base, NO_PROXY: "localhost, api.telegram.org" })).toBeUndefined();
    expect(resolveProxyFor(TG, { ...base, no_proxy: "api.telegram.org:443" })).toBeUndefined();
    expect(resolveProxyFor(TG, { ...base, NO_PROXY: "api.telegram.org:8443" })).toBe("http://p:3128");
    expect(resolveProxyFor(TG, { ...base, NO_PROXY: "other.org,eltelegram.org" })).toBe("http://p:3128");
    expect(resolveProxyFor(TG, { ...base, NO_PROXY: "legram.org" })).toBe("http://p:3128");
  });
});

describe("redaction", () => {
  test("user:pass@ in a URL is masked, text without credentials is untouched", () => {
    expect(redactProxyCredentials("via http://alice:s3cret@proxy.corp:8080 now")).toBe("via http://***@proxy.corp:8080 now");
    expect(redactProxyCredentials("plain https://api.telegram.org/x")).toBe("plain https://api.telegram.org/x");
  });

  test("no classification message carries a proxy credential or the request URL", () => {
    const err = codeError("ECONNREFUSED", { message: "connect refused http://alice:s3cret@proxy.corp:8080 for https://api.telegram.org/bot123:SECRETSECRET/getMe" });
    const out = classifyConnectionError(err, "api.telegram.org", { proxy: "http://alice:s3cret@proxy.corp:8080" });
    expect(out.message).not.toContain("s3cret");
    expect(out.message).not.toContain("alice");
    expect(out.message).not.toContain("SECRETSECRET");
    expect(out.message).toContain("proxy.corp:8080");
  });
});

describe("classifyConnectionError", () => {
  test("tls-untrusted for each certificate code, names the issuer when exposed", () => {
    for (const code of ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "SELF_SIGNED_CERT_IN_CHAIN", "DEPTH_ZERO_SELF_SIGNED_CERT", "CERT_HAS_EXPIRED"]) {
      const out = classifyConnectionError(codeError(code), "api.telegram.org");
      expect(out.kind).toBe("tls-untrusted");
      expect(out.host).toBe("api.telegram.org");
      expect(out.message).toContain("api.telegram.org");
      expect(out.message).toContain("NODE_EXTRA_CA_CERTS");
    }
    const withIssuer = classifyConnectionError(codeError("SELF_SIGNED_CERT_IN_CHAIN", { cert: { issuer: { CN: "Corp Root CA" } } }), "api.telegram.org");
    expect(withIssuer.message).toContain("Corp Root CA");
  });

  test("tls-untrusted from a nested cause and from Bun-style message text", () => {
    expect(classifyConnectionError(new Error("fetch failed", { cause: codeError("DEPTH_ZERO_SELF_SIGNED_CERT") }), "h").kind).toBe("tls-untrusted");
    expect(classifyConnectionError(new Error("self signed certificate in certificate chain"), "h").kind).toBe("tls-untrusted");
  });

  test("proxy-blocked: refused CONNECT and ECONNREFUSED to the proxy", () => {
    expect(classifyConnectionError(new Error("Proxy CONNECT failed with 407"), "api.telegram.org").kind).toBe("proxy-blocked");
    expect(classifyConnectionError(new Error("tunnel connect returned 502"), "api.telegram.org").kind).toBe("proxy-blocked");
    const refused = classifyConnectionError(codeError("ECONNREFUSED"), "api.telegram.org", { proxy: "http://proxy.corp:8080" });
    expect(refused.kind).toBe("proxy-blocked");
    expect(refused.message).toContain("api.telegram.org");
    expect(refused.message).toContain("allow rule");
  });

  test("ECONNREFUSED with no proxy is not blamed on a proxy", () => {
    expect(classifyConnectionError(codeError("ECONNREFUSED"), "h").kind).not.toBe("proxy-blocked");
  });

  test("network-down codes", () => {
    for (const code of ["ENOTFOUND", "ETIMEDOUT", "ECONNRESET", "EAI_AGAIN"]) {
      expect(classifyConnectionError(codeError(code), "api.telegram.org").kind).toBe("network-down");
    }
  });

  test("token-invalid from a 401 error and other for the unknown", () => {
    expect(classifyConnectionError(Object.assign(new Error("x"), { status: 401 }), "api.telegram.org").kind).toBe("token-invalid");
    expect(classifyConnectionError(new Error("weird"), "h").kind).toBe("other");
    expect(classifyConnectionError("string", "h").kind).toBe("other");
  });

  test("remedies never suggest tunnelling or disabling inspection or verification", () => {
    const all = [
      classifyConnectionError(codeError("SELF_SIGNED_CERT_IN_CHAIN"), "h"),
      classifyConnectionError(codeError("ECONNREFUSED"), "h", { proxy: "http://p:1" }),
      classifyConnectionError(codeError("ENOTFOUND"), "h"),
    ];
    for (const item of all) expect(item.message).not.toMatch(/tunnel|vpn|disable|bypass|rejectUnauthorized|insecure/i);
  });
});

describe("classifyResponse", () => {
  test("407, an HTML block page and a bare 403/502 are proxy-blocked", () => {
    expect(classifyResponse({ status: 407 }, "api.telegram.org")?.kind).toBe("proxy-blocked");
    expect(classifyResponse({ status: 200, contentType: "text/html; charset=utf-8" }, "api.telegram.org")?.kind).toBe("proxy-blocked");
    expect(classifyResponse({ status: 403, contentType: "text/plain" }, "api.telegram.org")?.kind).toBe("proxy-blocked");
    expect(classifyResponse({ status: 502, contentType: null }, "api.telegram.org", { proxy: "http://proxy.corp:3128" })?.kind).toBe("proxy-blocked");
    expect(classifyResponse({ status: 503, contentType: "text/html" }, "api.telegram.org", { proxy: "http://proxy.corp:3128" })?.kind).toBe("proxy-blocked");
  });

  test("Telegram's own HTML 5xx with no proxy configured is an outage, not a proxy (S-13)", () => {
    expect(classifyResponse({ status: 502, contentType: "text/html" }, "api.telegram.org")?.kind).toBe("other");
    expect(classifyResponse({ status: 504, contentType: null }, "api.telegram.org")?.kind).toBe("other");
    expect(classifyResponse({ status: 407, contentType: "text/html" }, "api.telegram.org")?.kind).toBe("proxy-blocked");
    expect(classifyResponse({ status: 502, contentType: "application/json" }, "api.telegram.org")).toBeUndefined();
  });

  test("Telegram JSON 401 is token-invalid; ordinary JSON answers are not failures", () => {
    expect(classifyResponse({ status: 401, contentType: "application/json" }, "api.telegram.org")?.kind).toBe("token-invalid");
    expect(classifyResponse({ status: 200, contentType: "application/json" }, "api.telegram.org")).toBeUndefined();
    expect(classifyResponse({ status: 403, contentType: "application/json" }, "api.telegram.org")).toBeUndefined();
  });
});

describe("createAssistantFetch", () => {
  const noCa = { readCa: () => undefined, rootCertificates: ["ROOT"] };

  function harness(respond: () => Response | Error, env: Record<string, string | undefined> = {}, extra: Parameters<typeof createAssistantFetch>[1] = {}) {
    const seen: { url: string; init: Record<string, unknown> }[] = [];
    const failures: ConnectionClassification[] = [];
    let successes = 0;
    const fetchImpl = (async (input: unknown, init?: Record<string, unknown>) => {
      seen.push({ url: String(input), init: init ?? {} });
      const out = respond();
      if (out instanceof Error) throw out;
      return out;
    }) as unknown as typeof fetch;
    const wrapped = createAssistantFetch(env, {
      fetchImpl,
      ...noCa,
      onFailure: (f) => failures.push(f),
      onSuccess: () => {
        successes += 1;
      },
      ...extra,
    });
    return { wrapped, seen, failures, successes: () => successes };
  }

  test("passes the proxy only when one applies", async () => {
    const withProxy = harness(() => Response.json({ ok: true }), { HTTPS_PROXY: "http://p:3128" });
    await withProxy.wrapped(TG, { method: "POST" });
    expect(withProxy.seen[0]?.init.proxy).toBe("http://p:3128");
    expect(withProxy.seen[0]?.init.method).toBe("POST");
    expect(withProxy.successes()).toBe(1);

    const direct = harness(() => Response.json({ ok: true }), { HTTPS_PROXY: "http://p:3128", NO_PROXY: "api.telegram.org" });
    await direct.wrapped(TG);
    expect("proxy" in (direct.seen[0]?.init ?? {})).toBe(false);
  });

  test("an HTML block page, a 407 and a 401 are reported with the host", async () => {
    const html = harness(() => new Response("<html>blocked</html>", { status: 200, headers: { "content-type": "text/html" } }));
    await html.wrapped(TG);
    expect(html.failures[0]).toMatchObject({ kind: "proxy-blocked", host: "api.telegram.org" });

    const denied = harness(() => new Response("", { status: 407 }));
    await denied.wrapped(TG);
    expect(denied.failures[0]?.kind).toBe("proxy-blocked");

    const unauthorized = harness(() => Response.json({ ok: false, error_code: 401 }, { status: 401 }));
    await unauthorized.wrapped(TG);
    expect(unauthorized.failures[0]?.kind).toBe("token-invalid");
    expect(unauthorized.successes()).toBe(0);
  });

  test("a thrown error is classified, rethrown unchanged, and no failure message holds the URL", async () => {
    const boom = codeError("UNABLE_TO_VERIFY_LEAF_SIGNATURE");
    const h = harness(() => boom);
    await expect(h.wrapped(TG)).rejects.toBe(boom);
    expect(h.failures[0]?.kind).toBe("tls-untrusted");
    expect(JSON.stringify(h.failures)).not.toContain("botTOKEN");
  });

  test("a caller-initiated abort is not reported", async () => {
    const controller = new AbortController();
    controller.abort();
    const h = harness(() => new Error("aborted"));
    await expect(h.wrapped(TG, { signal: controller.signal })).rejects.toThrow();
    expect(h.failures).toHaveLength(0);
  });
});

describe("extra CA and verification", () => {
  const pem = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n";

  test("the corporate root is appended to the default roots, never replacing them", () => {
    const options = buildTransportOptions(TG, { NODE_EXTRA_CA_CERTS: "/etc/corp.pem" }, { readCa: () => pem, rootCertificates: ["R1", "R2"] });
    expect(options.tls?.ca).toEqual(["R1", "R2", pem]);
  });

  test("an unreadable certificate file adds nothing", () => {
    expect(buildTransportOptions(TG, { NODE_EXTRA_CA_CERTS: "/missing.pem" }, { readCa: () => undefined, rootCertificates: ["R1"] }).tls).toBeUndefined();
    expect(buildTransportOptions(TG, {}, { rootCertificates: ["R1"] }).tls).toBeUndefined();
  });

  test("rejectUnauthorized is never set, in any option object the code builds", async () => {
    const seen: Record<string, unknown>[] = [];
    const fetchImpl = (async (_input: unknown, init?: Record<string, unknown>) => {
      seen.push(init ?? {});
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    const wrapped = createAssistantFetch({ HTTPS_PROXY: "http://p:1", NODE_EXTRA_CA_CERTS: "/etc/corp.pem" }, { fetchImpl, readCa: () => pem, rootCertificates: ["R1"] });
    await wrapped(TG);
    const init = seen[0] ?? {};
    expect("rejectUnauthorized" in init).toBe(false);
    expect("rejectUnauthorized" in ((init.tls as object | undefined) ?? {})).toBe(false);
    expect(JSON.stringify(init)).not.toContain("rejectUnauthorized");
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPENAI_CODEX_TYPE } from "../codex-type";
import { canonicalGrantId, loadOAuthGrant, saveOAuthGrant } from "./grants";
import { logoutProvider, refreshProviderGrant } from "./login";

describe("canonicalGrantId", () => {
  test("the legacy key `openai` is the first ChatGPT account; every other id is itself", () => {
    expect(canonicalGrantId("openai")).toBe(OPENAI_CODEX_TYPE);
    for (const id of [OPENAI_CODEX_TYPE, "openai-2", "openai-codex-2", "grok", "github-copilot-2"]) {
      expect(canonicalGrantId(id)).toBe(id);
    }
  });
});

// The two call sites that apply `canonicalGrantId` to the legacy `openai` name
// (TST-R5-W1-F-002): logout and refresh both act on the first ChatGPT account.
describe("the legacy `openai` name reaches the first ChatGPT account through logout and refresh", () => {
  const roots: string[] = [];
  const NOW = 1_900_000_000_000;
  const jwt = (claims: object): string => `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
  afterEach(() => {
    for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
  });
  function configDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "keryx-canonical-grant-"));
    roots.push(dir);
    return dir;
  }

  test("logoutProvider(\"openai\") deletes the openai-codex grant and leaves other accounts' grants", () => {
    const dir = configDir();
    saveOAuthGrant(OPENAI_CODEX_TYPE, { method: "device-code", access: "first-test-only", obtainedAt: "today" }, dir);
    saveOAuthGrant("github-copilot", { method: "device-code", access: "other-test-only", obtainedAt: "today" }, dir);

    logoutProvider("openai", dir);

    expect(loadOAuthGrant(OPENAI_CODEX_TYPE, dir)).toBeUndefined();
    expect(loadOAuthGrant("github-copilot", dir)?.access).toBe("other-test-only");
  });

  test("refreshProviderGrant(\"openai\") refreshes the openai-codex grant, not an `openai` key", async () => {
    const dir = configDir();
    saveOAuthGrant(
      OPENAI_CODEX_TYPE,
      { method: "device-code", access: "old-test-only", refresh: "refresh-test-only", accountId: "acct", expires: NOW - 1, obtainedAt: "2026-01-01T00:00:00.000Z" },
      dir,
    );
    let calls = 0;
    const fetch = async (): Promise<Response> => {
      calls += 1;
      return Response.json({ access_token: jwt({ exp: NOW / 1000 + 3600 }) });
    };

    const refreshed = await refreshProviderGrant("openai", { fetch, now: () => NOW }, dir);

    expect(calls).toBe(1);
    expect(refreshed?.refresh).toBe("refresh-test-only");
    expect(refreshed?.access).not.toBe("old-test-only");
    expect(loadOAuthGrant(OPENAI_CODEX_TYPE, dir)?.access).toBe(refreshed?.access);
    expect(loadOAuthGrant(OPENAI_CODEX_TYPE, dir)?.expires).toBe(NOW + 3_600_000);
  });
});

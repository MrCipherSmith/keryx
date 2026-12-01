import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { defaultServeConfig, saveServeConfig } from "../lib/serve-config";
import { desktopServeStatus } from "./desktop-serve-status";
import { endpointPath } from "./endpoint";
import { mintShellToken, derivedBearerNonce, serveResponseProof, SERVE_PROOF_HEADER } from "./shell-token";

test("accepts only a proven server advertising the Desktop capability", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-desktop-status-"));
  try {
    const token = mintShellToken(dir);
    if (!token.ok) throw new Error("fixture token failed");
    let capability = true;
    let forged = false;
    let sessions = 0;
    const port = 17870;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const bearer = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
      const nonce = derivedBearerNonce(bearer);
      const body = JSON.stringify({ machine: "test", telegram: { state: "disconnected", sessions }, ...(capability ? { capabilities: { desktopTelegram: 1 } } : {}) });
      const proof = nonce === undefined || forged ? "invalid" : serveResponseProof(token.value, nonce, "channels-status", 200, body);
      return new Response(body, { headers: { [SERVE_PROOF_HEADER]: proof } });
    }) as typeof fetch;
    const probe = () => desktopServeStatus(dir, { fetchImpl, portAvailable: async () => false });
    expect(saveServeConfig(defaultServeConfig("local", { port }), dir)).toBe(true);
    writeOwnerOnlyFileAtomic(endpointPath(dir), JSON.stringify({ address: "127.0.0.1", port, pid: process.pid }));
    expect(await probe()).toEqual({ state: "running", pid: process.pid, activeSessions: 0 });
    sessions = 2;
    expect(await probe()).toEqual({ state: "running", pid: process.pid, activeSessions: 2 });
    sessions = -1;
    expect(await probe()).toEqual({ state: "running", pid: process.pid });
    capability = false;
    expect(await probe()).toMatchObject({ state: "blocked", reason: expect.stringContaining("incompatible") });
    expect((await probe()).reason).toMatch(/stop.*started it.*KERYX_DESKTOP_TELEGRAM_PREVIEW=1.*Retry/i);
    capability = true;
    forged = true;
    expect(await probe()).toMatchObject({ state: "blocked", reason: expect.stringContaining("unverified") });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("Desktop preview disabled refuses setup before writing to a fresh local profile", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-no-desktop-preview-"));
  try {
    const cli = fileURLToPath(new URL("../cli.ts", import.meta.url));
    for (const action of ["status", "bootstrap"]) {
      const output = execFileSync(process.execPath, [cli, "serve", "desktop-control", action], {
        encoding: "utf8", timeout: 5000,
        env: { PATH: process.env.PATH, XDG_DATA_HOME: dir, APPDATA: dir, KERYX_DESKTOP_TELEGRAM_PREVIEW: "0" },
      });
      expect(JSON.parse(output)).toMatchObject({ schemaVersion: 1, state: "blocked", reason: expect.stringContaining("Relaunch Keryx Desktop") });
    }
    expect(existsSync(path.join(dir, "keryx"))).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 12_000);

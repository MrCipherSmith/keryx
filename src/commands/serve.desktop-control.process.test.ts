import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { defaultServeConfig, saveServeConfig } from "../lib/serve-config";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";

test("a fresh profile is not set up yet, whatever the old preview variable says, and asking writes nothing", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-desktop-control-"));
  try {
    const cli = fileURLToPath(new URL("../cli.ts", import.meta.url));
    for (const preview of [undefined, "0", "1"]) {
      const output = execFileSync(process.execPath, [...SAFE_BUN_SPAWN_ARGS, cli, "serve", "desktop-control", "status"], {
        encoding: "utf8",
        timeout: 5000,
        env: { PATH: process.env.PATH, XDG_DATA_HOME: dir, APPDATA: dir, ...(preview === undefined ? {} : { KERYX_DESKTOP_TELEGRAM_PREVIEW: preview }) },
      });
      expect(JSON.parse(output)).toEqual({ schemaVersion: 1, state: "not_configured" });
    }
    expect(existsSync(path.join(dir, "keryx"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 12_000);

const freePort = (): Promise<number> => new Promise((resolve) => {
  const server = createServer();
  server.listen(0, "127.0.0.1", () => {
    const { port } = server.address() as { port: number };
    server.close(() => resolve(port));
  });
});

test("without the old preview variable setup completes, serve announces that Desktop can manage it, and a Desktop session can be shared", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-desktop-control-"));
  const cli = fileURLToPath(new URL("../cli.ts", import.meta.url));
  const env = { PATH: process.env.PATH, HOME: dir, XDG_DATA_HOME: dir, APPDATA: dir };
  const control = (...args: string[]): { state: string } =>
    JSON.parse(execFileSync(process.execPath, [...SAFE_BUN_SPAWN_ARGS, cli, "serve", "desktop-control", ...args], { encoding: "utf8", timeout: 10_000, env }));
  let serve: ReturnType<typeof Bun.spawn> | undefined;
  let acp: ReturnType<typeof Bun.spawn> | undefined;
  try {
    const config = defaultServeConfig("desktop-control-test", { port: await freePort() });
    expect(saveServeConfig(config, path.join(dir, "keryx"))).toBeTruthy();
    expect(control("bootstrap", "--complete-setup")).toMatchObject({ state: "ready" });
    serve = Bun.spawn([process.execPath, ...SAFE_BUN_SPAWN_ARGS, cli, "serve"], { env, cwd: dir, stdout: "ignore", stderr: "ignore" });
    let state = "";
    for (let tries = 0; tries < 40 && state !== "running"; tries += 1) {
      await Bun.sleep(150);
      state = control("status").state;
    }
    expect(state).toBe("running");

    const session = Bun.spawn([process.execPath, ...SAFE_BUN_SPAWN_ARGS, cli, "acp", "--profile", "shell"], { env, cwd: dir, stdin: "pipe", stdout: "pipe", stderr: "ignore" });
    acp = session;
    session.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: { _meta: { keryx: { telegramSession: true } } } } })}\n`);
    session.stdin.flush();
    let answer = "";
    const decoder = new TextDecoder();
    for await (const chunk of session.stdout) {
      answer += decoder.decode(chunk);
      if (answer.includes("\n")) break;
    }
    expect(answer).toContain("_keryx/telegram/session");
  } finally {
    acp?.kill();
    serve?.kill();
    await Promise.all([acp?.exited, serve?.exited]);
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

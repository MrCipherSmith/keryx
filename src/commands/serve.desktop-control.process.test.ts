import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

test("Desktop preview disabled refuses setup before writing to a fresh local profile", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-no-desktop-preview-"));
  try {
    const cli = fileURLToPath(new URL("../cli.ts", import.meta.url));
    for (const action of ["status", "bootstrap"]) {
      const output = execFileSync(process.execPath, [cli, "serve", "desktop-control", action], {
        encoding: "utf8",
        timeout: 5000,
        env: { PATH: process.env.PATH, XDG_DATA_HOME: dir, APPDATA: dir, KERYX_DESKTOP_TELEGRAM_PREVIEW: "0" },
      });
      expect(JSON.parse(output)).toMatchObject({
        schemaVersion: 1,
        state: "blocked",
        reason: expect.stringContaining("Relaunch Keryx Desktop"),
      });
    }
    expect(existsSync(path.join(dir, "keryx"))).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 12_000);

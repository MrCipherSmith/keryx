import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

test("the theme chosen in Keryx is the app's theme too, so an embedded page sees it", () => {
  execFileSync(process.execPath, [at("../test/native-theme.fixture.tsx")], { timeout: 10_000, stdio: "pipe" });
  // Without this permission the call is refused, and nothing on screen says so.
  const { permissions } = JSON.parse(readFileSync(at("../../src-tauri/capabilities/default.json"), "utf8")) as { permissions: unknown[] };
  expect(permissions).toContain("core:app:allow-set-app-theme");
});

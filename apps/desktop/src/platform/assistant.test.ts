import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// Run in its own process: the fixture fakes Tauri's invoke for the whole module graph it loads.
test("assistant host calls map CLI failures to inline errors and carry the chat and send-to-project arguments", () => {
  expect(() =>
    execFileSync(process.execPath, [fileURLToPath(new URL("../test/assistant-platform.fixture.tsx", import.meta.url))], { timeout: 10000, stdio: "pipe" }),
  ).not.toThrow();
});

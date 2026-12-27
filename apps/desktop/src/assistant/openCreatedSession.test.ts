import { execFileSync } from "node:child_process";
import { test } from "bun:test";
import { fileURLToPath } from "node:url";

test("a session the assistant created opens in its own project, also one asked for while that project still opens", () => {
  const fixture = fileURLToPath(new URL("../test/assistant-sessions.fixture.tsx", import.meta.url));
  execFileSync(process.execPath, ["--loader", ".png:file", fixture], { timeout: 10_000, stdio: "pipe" });
}, 12_000);

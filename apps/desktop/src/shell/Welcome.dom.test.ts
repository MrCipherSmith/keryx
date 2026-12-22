import { test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("Welcome shows one collapsible history and remembers removals without touching project configuration", () => {
  const fixture = fileURLToPath(new URL("../test/welcome.fixture.tsx", import.meta.url));
  execFileSync(process.execPath, [fixture], { timeout: 5000, stdio: "pipe" });
});

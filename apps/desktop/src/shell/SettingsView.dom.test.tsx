import { test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The fixture also holds the Assistant tab's scenario: present in the welcome screen's and the project window's
// Settings, loading from the bundled keryx's assistant verbs with no project rpc.
test("Settings tabs, drafts, closure, the Assistant tab and independent mode palettes work through the project UI", () => {
  const fixture = fileURLToPath(new URL("../test/settings-view.fixture.tsx", import.meta.url));
  execFileSync(process.execPath, [fixture], { timeout: 5000, stdio: "pipe" });
});

import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The fixture drives the real useAcpSession hook over Tauri's IPC mocks in its own process, so its mocks
// cannot leak into other test files.
const fixture = fileURLToPath(new URL("./hubSessionsHook.fixture.tsx", import.meta.url));
const run = (): string => execFileSync(process.execPath, [fixture], { timeout: 15000, stdio: "pipe" }).toString();

test("the window owns the From Hub state: a restore answered off screen reads the session list and loads the session, one keryx cannot load says so at its row, and another project, a new connection or the window's close with a restore or a list request on its way leaves no session loaded, no busy row and no reason", () => {
  expect(typeof run()).toBe("string");
});

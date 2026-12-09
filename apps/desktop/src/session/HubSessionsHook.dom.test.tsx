import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The fixture drives the real useAcpSession hook over Tauri's IPC mocks in its own process, so its mocks
// cannot leak into other test files.
const fixture = fileURLToPath(new URL("./hubSessionsHook.fixture.tsx", import.meta.url));
// Its own process, killed only well past the time a loaded runner needs. A failed step is the fixture's own
// message: it is put into the error, so the report names the step and not only the scenario.
const run = (...args: string[]): string => {
  try {
    return execFileSync(process.execPath, [fixture, ...args], { timeout: 90_000, stdio: "pipe" }).toString();
  } catch (error) {
    const failed = error as { stderr?: Buffer; stdout?: Buffer; message: string };
    const said = `${failed.stderr?.toString() ?? ""}${failed.stdout?.toString() ?? ""}`.trim();
    throw Object.assign(new Error(`${failed.message}\n${said}`), { stderr: failed.stderr });
  }
};

test("the window owns the From Hub state: a restore answered off screen reads the session list and loads the session, one keryx cannot load says so at its row, and another project, a new connection or the window's close with a restore or a list request on its way leaves no session loaded, no busy row and no reason", () => {
  expect(typeof run()).toBe("string");
});

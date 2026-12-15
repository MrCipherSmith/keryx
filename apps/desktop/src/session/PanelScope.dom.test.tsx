import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The fixture drives the real useAcpSession hook over Tauri's IPC mocks in its own process, so its mocks
// cannot leak into other test files. A failed step is the fixture's own message, put into the error.
const fixture = fileURLToPath(new URL("./panelScope.fixture.tsx", import.meta.url));
const run = (): string => {
  try {
    return execFileSync(process.execPath, [fixture], { timeout: 90_000, stdio: "pipe" }).toString();
  } catch (error) {
    const failed = error as { stderr?: Buffer; stdout?: Buffer; message: string };
    const said = `${failed.stderr?.toString() ?? ""}${failed.stdout?.toString() ?? ""}`.trim();
    throw Object.assign(new Error(`${failed.message}\n${said}`), { stderr: failed.stderr });
  }
};

test("a session's panel scope: session/new registers a new: scope bound to keryx's id and discards it when the create fails, load and a child's terminal carry the bound scope, and the Trash closes what the scope owns", () => {
  expect(typeof run()).toBe("string");
});

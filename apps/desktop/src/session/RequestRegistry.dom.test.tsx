import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
// The fixture drives the real useAcpSession hook over Tauri's IPC mocks in its own process, so its mocks cannot leak
// into other test files. A failed step is the fixture's own message, put into the error.
const fixture = fileURLToPath(new URL("../test/request-registry.fixture.tsx", import.meta.url));
const run = (): string => {
  try {
    return execFileSync(process.execPath, [fixture], { timeout: 90_000, stdio: "pipe" }).toString();
  } catch (error) {
    const failed = error as { stderr?: Buffer; stdout?: Buffer; message: string };
    const said = `${failed.stderr?.toString() ?? ""}${failed.stdout?.toString() ?? ""}`.trim();
    throw new Error(`${failed.message}\n${said}`);
  }
};
test("a project session's approval and question cards close on keryx's `_keryx/request` settled update (answered, withdrawn, expired), not on `open` or another session's, and the v1 decision update closes nothing (AV-2.6)", () => {
  expect(typeof run()).toBe("string");
});

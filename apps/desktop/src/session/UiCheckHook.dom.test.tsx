import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The fixture drives the real useAcpSession hook over Tauri's IPC mocks in its own process, so its mocks
// cannot leak into other test files. A failed step is the fixture's own message, put into the error.
const fixture = fileURLToPath(new URL("./uiCheckHook.fixture.tsx", import.meta.url));

test("a turn that changed the UI is followed by the check once, after the user's queued messages, and only while the project has it on", () => {
  let said = "";
  try {
    said = execFileSync(process.execPath, [fixture], { timeout: 90_000, stdio: "pipe" }).toString();
  } catch (error) {
    const failed = error as { stderr?: Buffer; stdout?: Buffer; message: string };
    throw new Error(`${failed.message}\n${failed.stderr?.toString() ?? ""}${failed.stdout?.toString() ?? ""}`);
  }
  expect(said).toContain("ui check: ok");
});

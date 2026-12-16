import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The fixture drives the real useAcpSession hook over Tauri's IPC mocks in its own process, so its mocks cannot leak
// into other test files.
const fixture = fileURLToPath(new URL("../test/terminal-run-delivery.fixture.tsx", import.meta.url));

test("F-021: a text the assistant sends while /compact holds the session's turn slot is queued (and said to be), never sent into keryx's busy refusal, and goes once the command ends", () => {
  expect(typeof execFileSync(process.execPath, [fixture, "assistant-delivery"], { timeout: 15000, stdio: "pipe" }).toString()).toBe("string");
});

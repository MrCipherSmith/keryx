import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// The fixture drives the real useAcpSession hook over Tauri's IPC mocks in its own process, so its mocks
// cannot leak into other test files.
const fixture = fileURLToPath(new URL("../test/hub-share.fixture.tsx", import.meta.url));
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

test("AC6: the switch shows each state keryx reports for the selected session, sends hub on / hub off through _keryx/command, shows the not-enrolled answer and stays off, keeps two sessions apart, runs a Hub turn as busy, closes an approval the Hub answered, and shares nothing after a release or a restart", () => {
  expect(typeof run()).toBe("string");
});

test("a keryx that does not list _keryx/hub_share gets no switch and no command", () => {
  expect(typeof run("no-extension")).toBe("string");
});

test("a command whose answer is lost: only a state that is its outcome settles it or ends its hold (not `lost`, a re-sent state or an earlier command's update), the hold ends with the backstop, a release or a new connection and survives a reload, a dismissed note stays dismissed, a second session is not affected, and nothing is left after the window closes", () => {
  expect(typeof run("timeout")).toBe("string");
});

test("a scenario name the fixture does not know fails instead of running the share scenario", () => {
  let failure: unknown = null;
  try {
    run("no-extensoin");
  } catch (e) {
    failure = e;
  }
  const stderr = (failure as { stderr?: Buffer } | null)?.stderr?.toString() ?? "";
  expect(stderr).toContain("unknown scenario no-extensoin");
});

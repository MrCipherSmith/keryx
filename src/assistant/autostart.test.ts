import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ScheduleHost } from "../trigger/install";
import { autostartState, LAUNCHD_LABEL, startThroughAutostart, SYSTEMD_UNIT, turnAutostartOff, turnAutostartOn } from "./autostart";
import { assistantLogPath, openAssistantLog, trimAssistantLog } from "./log-file";

let base: string;
let savedXdg: string | undefined;

beforeEach(() => {
  base = mkdtempSync(path.join(tmpdir(), "keryx-autostart-"));
  savedXdg = process.env["XDG_DATA_HOME"];
  process.env["XDG_DATA_HOME"] = path.join(base, "data");
  mkdirSync(path.join(base, "data"));
  writeFileSync(path.join(base, "keryx & co"), "", { mode: 0o755 });
});
afterEach(() => {
  if (savedXdg === undefined) delete process.env["XDG_DATA_HOME"];
  else process.env["XDG_DATA_HOME"] = savedXdg;
  rmSync(base, { recursive: true, force: true });
});

/** A fake launchd or systemd: one job, and the calls made to it. */
function fakeSystem(platform: "darwin" | "linux", over: { refuse?: string; lingersFor?: number } = {}) {
  const calls: string[] = [];
  let loaded = false;
  let leaving = false;
  let lingering = 0;
  const host: ScheduleHost = {
    platform,
    uid: 501,
    user: "me",
    launchAgentsDir: path.join(base, "agents"),
    unitDir: path.join(base, "units"),
    invocation: { execPath: path.join(base, "keryx & co") },
    run: async (command, args) => {
      const words = args.filter((a) => !a.startsWith("--") && !a.includes("=") && !a.endsWith("systemctl"));
      const verb = words[0] ?? "";
      calls.push([path.basename(command), ...words].join(" "));
      const answer = (code: number, stdout = "") => ({ code, stdout, stderr: "" });
      if (verb === over.refuse) return answer(5);
      if (command === "loginctl") return answer(0, "Linger=no\n");
      if (verb === "print" || verb === "is-enabled") {
        // launchd answers bootout before the job is gone.
        if (leaving && lingering === 0) loaded = leaving = false;
        else if (leaving) lingering -= 1;
        return answer(loaded ? 0 : 113);
      }
      if (verb === "bootstrap" || verb === "enable") loaded = true;
      if (verb === "bootout") {
        leaving = true;
        lingering = over.lingersFor ?? 0;
      }
      if (verb === "disable") loaded = false;
      return answer(0);
    },
  };
  return { host, calls };
}

const ENV = { PATH: "/opt/bin:/usr/bin", KERYX_ASSISTANT_SERVICE: "1", KERYX_ASSISTANT_PREFERENCES: "1", KERYX_ASSISTANT_ERRANDS: "1", KERYX_ASSISTANT_LIMITS: "1", KERYX_SPEND_LEDGER: "1", XAI_API_KEY: "xai-secret-value", KERYX_ASSISTANT_ANSWER_FROM: "desktop", HOME: "/home/me" };

test("every assistant switch is kept in the unit: a new one is a switch here, or is named as something else", async () => {
  /** Not switches: values and marks a shell sets for one run, and a protocol word. */
  const others = new Set(["ANSWER_FROM", "PERMISSION_WAIT_SEC", "TURN_OUTPUT_KB", "SERVICE_PARENT", "PROJECT_TURN_UPDATE"].map((name) => `KERYX_ASSISTANT_${name}`));
  const src = path.join(import.meta.dir, "..");
  const named = new Set<string>(["KERYX_SPEND_LEDGER"]);
  for (const file of new Bun.Glob("**/*.ts").scanSync(src)) {
    if (/\.test(?:-helpers)?\.ts$/.test(file)) continue;
    for (const [name] of readFileSync(path.join(src, file), "utf8").matchAll(/\bKERYX_ASSISTANT(?:_[A-Z]+)*\b/g)) if (!others.has(name)) named.add(name);
  }
  expect(named.size).toBeGreaterThan(8);
  const on = await turnAutostartOn({ host: fakeSystem("linux").host, env: { PATH: "/usr/bin", ...Object.fromEntries([...named].map((name) => [name, "1"])) } });
  expect(on.switches.sort()).toEqual([...named].map((name) => `${name}=1`).sort());
});

describe.each([
  ["darwin" as const, `agents/${LAUNCHD_LABEL}.plist`],
  ["linux" as const, `units/${SYSTEMD_UNIT}`],
])("autostart on %s", (platform, file) => {
  test("on writes an owner-only unit that runs `assistant run` with the switches and no key, and starts it; off removes it", async () => {
    const system = fakeSystem(platform);
    const on = await turnAutostartOn({ host: system.host, env: ENV });
    const unit = readFileSync(path.join(base, file), "utf8");
    expect(statSync(path.join(base, file)).mode & 0o777).toBe(0o600);
    expect(on.state).toMatchObject({ installed: true, loaded: true, programFound: true });
    expect(on.switches).toEqual(["KERYX_ASSISTANT_SERVICE=1", "KERYX_ASSISTANT_PREFERENCES=1", "KERYX_ASSISTANT_ERRANDS=1", "KERYX_ASSISTANT_LIMITS=1", "KERYX_SPEND_LEDGER=1"]);
    expect(unit).toContain("KERYX_ASSISTANT_PREFERENCES");
    expect(on.leftOutKeys).toEqual(["XAI_API_KEY"]);
    expect(unit).toContain("KERYX_ASSISTANT_SERVICE");
    expect(unit).toContain("/opt/bin:/usr/bin");
    expect(unit).not.toContain("xai-secret-value");
    expect(unit).not.toContain("XAI_API_KEY");
    expect(unit).not.toContain("ANSWER_FROM");
    expect(statSync(assistantLogPath()).mode & 0o777).toBe(0o600);
    if (platform === "darwin") {
      expect(unit).toContain("keryx &amp; co</string><string>assistant</string><string>run</string></array>");
      expect(unit).toContain("<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>");
      expect(system.calls).toContain(`launchctl bootstrap gui/501 ${path.join(base, file)}`);
    } else {
      expect(unit).toContain("Restart=on-failure");
      expect(unit).toContain(`StandardError=append:${assistantLogPath()}`);
      expect(system.calls).toContain(`env enable ${SYSTEMD_UNIT}`);
      expect(on.linger).toBe("no");
    }
    expect(await turnAutostartOff({ host: system.host })).toBe(true);
    expect(existsSync(path.join(base, file))).toBe(false);
    expect(await autostartState({ host: system.host })).toMatchObject({ installed: false, loaded: false });
    expect(await turnAutostartOff({ host: system.host })).toBe(false);
  });

  test("a file somebody else wrote there is never replaced or removed", async () => {
    const system = fakeSystem(platform);
    const target = path.join(base, file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, "not ours");
    await expect(turnAutostartOn({ host: system.host, env: ENV })).rejects.toThrow("not written by keryx");
    await expect(turnAutostartOff({ host: system.host })).rejects.toThrow("not written by keryx");
    expect(readFileSync(target, "utf8")).toBe("not ours");
    expect(system.calls).toEqual([]);
  });

  test("start goes through the system when autostart is on, but not for another data folder or a job it has not loaded", async () => {
    const system = fakeSystem(platform);
    expect(await startThroughAutostart({ host: system.host })).toBe(false);
    await turnAutostartOn({ host: system.host, env: ENV });
    expect(await startThroughAutostart({ host: system.host })).toBe(true);
    expect(system.calls.at(-1)).toContain(platform === "darwin" ? "kickstart" : "start");
    process.env["XDG_DATA_HOME"] = path.join(base, "other");
    expect(await startThroughAutostart({ host: system.host })).toBe(false);
  });

  test("a keryx that has moved is reported", async () => {
    const system = fakeSystem(platform);
    await turnAutostartOn({ host: system.host, env: ENV });
    rmSync(path.join(base, "keryx & co"));
    expect(await autostartState({ host: system.host })).toMatchObject({ installed: true, programFound: false });
  });

  test("a refusal by the system is an error, not a success", async () => {
    const system = fakeSystem(platform, { refuse: platform === "darwin" ? "bootstrap" : "enable" });
    await expect(turnAutostartOn({ host: system.host, env: ENV })).rejects.toThrow("did not take the assistant's service");
  });
});

test("on again waits until launchd has let the old job go before it loads the new one", async () => {
  const system = fakeSystem("darwin", { lingersFor: 3 });
  await turnAutostartOn({ host: system.host, env: ENV });
  system.calls.length = 0;
  await turnAutostartOn({ host: system.host, env: ENV, pollMs: 1 });
  const verbs = system.calls.map((call) => call.split(" ")[1]);
  expect(verbs.slice(0, 2)).toEqual(["print", "bootout"]);
  expect(verbs.slice(2, verbs.indexOf("bootstrap")).length).toBeGreaterThanOrEqual(4);
});

test("Windows is refused with a reason", async () => {
  await expect(autostartState({ host: { platform: "win32" } })).rejects.toThrow("launchd or Linux systemd");
});

test("a log over the limit keeps its end, from a whole line, in the same file", () => {
  const file = openAssistantLog();
  writeFileSync(file, `${"old line\n".repeat(200)}last line\n`);
  const inode = statSync(file).ino;
  trimAssistantLog(undefined, 1_000, 50);
  const text = readFileSync(file, "utf8");
  expect(text.length).toBeLessThanOrEqual(50);
  expect(text.startsWith("old line\n")).toBe(true);
  expect(text.endsWith("last line\n")).toBe(true);
  expect(statSync(file).ino).toBe(inode);
});

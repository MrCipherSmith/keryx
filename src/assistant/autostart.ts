// Start the assistant at login (ADR-0002, P3): a LaunchAgent on macOS, a systemd user service on Linux.
//
// The system runs `keryx assistant run` itself, starts it at login and starts it again when it fails. `keryx assistant
// stop` ends it with exit code 0, so it then stays stopped until the next login or `keryx assistant start`. One
// service per user, for the default keryx data folder only.
//
// The unit holds the assistant's switches and the folders and PATH it needs, and never a key or a token: the file is
// readable by any program of this user, and a key kept only in a shell's environment is reported by name instead.

import { constants } from "node:fs";
import { access, lstat, rm } from "node:fs/promises";
import path from "node:path";
import { keryxConfigDir, readConfigFile } from "../lib/config-dir";
import { isNotFound, writeFileAtomic } from "../lib/fs";
import { launchAgentsDir, lingerStatus, runner, systemdUserUnitDir, xml, type ScheduleHost } from "../trigger/install";
import { invocationArgv, resolveKeryxInvocation, systemdValue } from "../trigger/schedule";
import { ERRANDS_ENV } from "./errands";
import { LIMITS_ENV } from "./limits";
import { assistantLogPath, openAssistantLog } from "./log-file";
import { PREFERENCES_ENV } from "./preferences";
import { SPEND_LEDGER_ENV } from "./spend-ledger";
import { SWITCH_ENV } from "./switches";

export const LAUNCHD_LABEL = "com.keryx.assistant";
export const SYSTEMD_UNIT = "keryx-assistant.service";

/** The assistant's own switches: kept in the unit as they are set when autostart is turned on. */
const SWITCHES: ReadonlySet<string> = new Set(["KERYX_ASSISTANT", ...Object.values(SWITCH_ENV), PREFERENCES_ENV, ERRANDS_ENV, LIMITS_ENV, SPEND_LEDGER_ENV]);
const FOLDERS = ["KERYX_DATA_DIR", "XDG_DATA_HOME", "XDG_CONFIG_HOME", "GH_CONFIG_DIR"] as const;
const SECRET_NAME = /(?:_API_KEY|_TOKEN|_SECRET)$/;

type Env = Readonly<Record<string, string | undefined>>;

export interface AutostartState {
  readonly backend: "launchd" | "systemd";
  readonly file: string;
  /** The unit file exists and is keryx's. */
  readonly installed: boolean;
  /** The system has it now: it runs it, or will at the next login. */
  readonly loaded: boolean;
  /** The program it runs still exists. */
  readonly programFound: boolean;
}

export interface AutostartOn {
  readonly state: AutostartState;
  /** The switches the unit carries, `NAME=value`. */
  readonly switches: string[];
  /** Names of keys set in this shell; the assistant will not have them at login. */
  readonly leftOutKeys: string[];
  /** Linux: false when the service ends at logout. */
  readonly linger?: "yes" | "no" | "unknown";
}

export interface AutostartOptions {
  readonly host?: ScheduleHost;
  readonly env?: Env;
  /** Wait between checks that launchd has let the old job go. */
  readonly pollMs?: number;
  readonly unloadWaitMs?: number;
}

function backendOf(host: ScheduleHost): "launchd" | "systemd" {
  const platform = host.platform ?? process.platform;
  if (platform === "darwin") return "launchd";
  if (platform === "linux") return "systemd";
  throw new Error("Starting the assistant at login needs macOS launchd or Linux systemd.");
}

function unitFile(host: ScheduleHost): string {
  return backendOf(host) === "launchd" ? path.join(launchAgentsDir(host), `${LAUNCHD_LABEL}.plist`) : path.join(systemdUserUnitDir(host), SYSTEMD_UNIT);
}

const marker = `managed by Keryx: ${LAUNCHD_LABEL}`;

/** The unit as keryx wrote it, or null when there is none. A file of somebody else is refused, never replaced. */
async function ownedContents(file: string): Promise<string | null> {
  try {
    if (!(await lstat(file)).isFile()) throw new Error(`${file} is not a regular file, so keryx leaves it alone.`);
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  const read = readConfigFile(file);
  if (!read.ok || !read.text.includes(marker)) throw new Error(`${file} was not written by keryx, so keryx leaves it alone.`);
  return read.text;
}

function launchdName(host: ScheduleHost): { domain: string; name: string } {
  const domain = `gui/${host.uid ?? process.getuid!()}`;
  return { domain, name: `${domain}/${LAUNCHD_LABEL}` };
}

function systemctl(host: ScheduleHost, ...args: string[]) {
  const runtime = process.env["XDG_RUNTIME_DIR"] || `/run/user/${host.uid ?? process.getuid!()}`;
  return runner(host)("/usr/bin/env", ["LC_ALL=C", `XDG_RUNTIME_DIR=${runtime}`, "systemctl", "--user", "--no-pager", "--no-ask-password", ...args]);
}

async function isLoaded(host: ScheduleHost): Promise<boolean> {
  if (backendOf(host) === "launchd") return (await runner(host)("/bin/launchctl", ["print", launchdName(host).name])).code === 0;
  return (await systemctl(host, "is-enabled", SYSTEMD_UNIT)).code === 0;
}

/** The program lines keryx put in the unit's comment, so a moved keryx is noticed without parsing the unit. */
function programOf(contents: string): string[] {
  const line = /keryx program: ([\w-]+)/.exec(contents)?.[1];
  if (line === undefined) return [];
  try {
    return JSON.parse(Buffer.from(line, "base64url").toString("utf8")) as string[];
  } catch {
    return [];
  }
}

async function programFound(contents: string): Promise<boolean> {
  const files = programOf(contents);
  if (files.length === 0) return false;
  try {
    await access(files[0]!, constants.X_OK);
    for (const file of files.slice(1)) await access(file, constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

export async function autostartState(options: AutostartOptions = {}): Promise<AutostartState> {
  const host = options.host ?? {};
  const file = unitFile(host);
  const contents = await ownedContents(file);
  return {
    backend: backendOf(host),
    file,
    installed: contents !== null,
    loaded: contents !== null && (await isLoaded(host)),
    programFound: contents !== null && (await programFound(contents)),
  };
}

function unitEnvironment(env: Env): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) if (value !== undefined && SWITCHES.has(name)) kept[name] = value;
  for (const name of FOLDERS) if (env[name]) kept[name] = path.resolve(env[name]);
  if (env["PATH"]) kept["PATH"] = env["PATH"];
  return kept;
}

function render(backend: "launchd" | "systemd", argv: readonly string[], program: readonly string[], env: Record<string, string>, log: string): string {
  const values = [...argv, ...Object.values(env), log];
  // eslint-disable-next-line no-control-regex -- neither format can carry these
  if (values.some((value) => /[\x00-\x1f\x7f]/.test(value))) throw new Error("A path or a setting for the assistant holds a control character.");
  const programLine = `keryx program: ${Buffer.from(JSON.stringify(program)).toString("base64url")}`;
  if (backend === "systemd") {
    return `# ${marker}
# ${programLine}
[Unit]
Description=Keryx assistant

[Service]
Type=exec
ExecStart=:${argv.map(systemdValue).join(" ")}
${Object.entries(env).map(([name, value]) => `Environment=${systemdValue(`${name}=${value}`)}\n`).join("")}StandardOutput=null
StandardError=append:${log.replace(/%/g, "%%")}
Restart=on-failure
RestartSec=10

[Install]
WantedBy=default.target
`;
  }
  const strings = (items: readonly string[]): string => items.map((item) => `<string>${xml(item)}</string>`).join("");
  // An XML comment cannot hold "--", which base64url may: the program line is a key launchd ignores.
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${marker} -->
<plist version="1.0"><dict>
<key>Label</key><string>${LAUNCHD_LABEL}</string>
<key>ProgramArguments</key><array>${strings(argv)}</array>
<key>EnvironmentVariables</key><dict>${Object.entries(env).map(([name, value]) => `<key>${name}</key><string>${xml(value)}</string>`).join("")}</dict>
<key>RunAtLoad</key><true/>
<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>10</integer>
<key>ProcessType</key><string>Background</string>
<key>StandardErrorPath</key><string>${xml(log)}</string>
<key>KeryxProgram</key><string>${programLine}</string>
</dict></plist>
`;
}

/** Take the job out of the system. launchd answers before the process has ended, so wait until it is gone. */
async function unload(host: ScheduleHost, options: AutostartOptions): Promise<void> {
  if (!(await isLoaded(host))) return;
  if (backendOf(host) === "systemd") {
    if ((await systemctl(host, "disable", "--now", SYSTEMD_UNIT)).code !== 0) throw new Error("systemd could not stop the assistant's service. Check `systemctl --user status`.");
    return;
  }
  await runner(host)("/bin/launchctl", ["bootout", launchdName(host).name]);
  const endsAt = Date.now() + (options.unloadWaitMs ?? 25_000);
  while (await isLoaded(host)) {
    if (Date.now() >= endsAt) throw new Error("launchd did not let the assistant's service go. Try again in a moment.");
    await new Promise((resolve) => setTimeout(resolve, options.pollMs ?? 200));
  }
}

/** Install the unit and start it now. Replaces keryx's own earlier unit. The caller stops an assistant started by hand. */
export async function turnAutostartOn(options: AutostartOptions = {}): Promise<AutostartOn> {
  const host = options.host ?? {};
  const env = options.env ?? process.env;
  const backend = backendOf(host);
  const file = unitFile(host);
  await ownedContents(file);
  const invocation = host.invocation ?? resolveKeryxInvocation();
  if (invocation.execPath.includes("/AppTranslocation/")) throw new Error("Move Keryx to Applications and open it again first: macOS runs it from a temporary place now.");
  const kept = unitEnvironment(env);
  const log = openAssistantLog();
  const program = [invocation.execPath, ...(invocation.scriptPath === undefined ? [] : [invocation.scriptPath])];
  const contents = render(backend, [...invocationArgv(invocation), "assistant", "run"], program, kept, log);
  await unload(host, options);
  await writeFileAtomic(file, contents, { mode: 0o600 });
  if (backend === "launchd") {
    if ((await runner(host)("/bin/launchctl", ["bootstrap", launchdName(host).domain, file])).code !== 0) {
      throw new Error("launchd did not take the assistant's service. Check that Keryx is allowed in System Settings → General → Login Items, and that you are signed in to the desktop.");
    }
  } else {
    const reloaded = await systemctl(host, "daemon-reload");
    if (reloaded.code !== 0 || (await systemctl(host, "enable", "--now", SYSTEMD_UNIT)).code !== 0) {
      throw new Error("systemd did not take the assistant's service. Check `systemctl --user status`.");
    }
  }
  return {
    state: await autostartState(options),
    switches: Object.entries(kept).filter(([name]) => SWITCHES.has(name)).map(([name, value]) => `${name}=${value}`),
    leftOutKeys: Object.keys(env).filter((name) => env[name] && SECRET_NAME.test(name)).sort(),
    ...(backend === "systemd" ? { linger: await lingerStatus(host) } : {}),
  };
}

/** Stop the service and remove the unit. False when there was none. */
export async function turnAutostartOff(options: AutostartOptions = {}): Promise<boolean> {
  const host = options.host ?? {};
  const file = unitFile(host);
  if ((await ownedContents(file)) === null) return false;
  await unload(host, options);
  await rm(file, { force: true });
  if (backendOf(host) === "systemd") await systemctl(host, "daemon-reload");
  return true;
}

/**
 * Start the assistant through the system when autostart is on for this data folder, so that it is restarted after a
 * failure as at login. False when the caller should start it itself.
 */
export async function startThroughAutostart(options: AutostartOptions = {}): Promise<boolean> {
  const host = options.host ?? {};
  try {
    const contents = await ownedContents(unitFile(host));
    if (contents === null || !servesThisFolder(contents, backendOf(host)) || !(await isLoaded(host))) return false;
    const started =
      backendOf(host) === "launchd"
        ? await runner(host)("/bin/launchctl", ["kickstart", launchdName(host).name])
        : await systemctl(host, "start", SYSTEMD_UNIT);
    return started.code === 0;
  } catch {
    return false;
  }
}

/** Another XDG_DATA_HOME is another assistant, and the installed unit is not its. The log's path tells them apart. */
function servesThisFolder(contents: string, backend: "launchd" | "systemd"): boolean {
  const log = assistantLogPath(keryxConfigDir());
  return backend === "launchd" ? contents.includes(`<string>${xml(log)}</string>`) : contents.includes(`append:${log.replace(/%/g, "%%")}\n`);
}

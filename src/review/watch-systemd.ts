import { constants } from "node:fs";
import { access, lstat, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { readConfigFile } from "../lib/config-dir";
import { isNotFound, writeFileAtomic } from "../lib/fs";
import { runner, systemdUserUnitDir, type ScheduleHost } from "../trigger/install";
import { systemdValue } from "../trigger/schedule";

type Unit = { name: string; file: string };
type State = { loaded: boolean; active: boolean; enabled: boolean; needsReload: boolean };
type Program = { argv: string[]; env: Record<string, string> };
type Active = { minutes: number; program: Program; args: string[] };
type Control = ReturnType<typeof systemctl>;

const unavailable = "unavailable: Cannot reach the Linux systemd user manager. Sign in on the project host and check `systemctl --user status`, then retry.";
const runtimePrefix = "# keryx watcher runtime: ";
const unitProperties = "--property=LoadState,ActiveState,UnitFileState,FragmentPath,DropInPaths,NeedDaemonReload";

function systemctl(host: ScheduleHost) {
  const run = runner(host);
  const runtime = process.env.XDG_RUNTIME_DIR || `/run/user/${host.uid ?? process.getuid!()}`;
  // BatchMode SSH can omit XDG_RUNTIME_DIR even while the user's manager is running.
  return (...args: string[]) => run("/usr/bin/env", [
    "LC_ALL=C", `XDG_RUNTIME_DIR=${runtime}`, "/usr/bin/systemctl", "--user", "--no-pager", "--no-ask-password", ...args,
  ]);
}

export async function verifySystemdWatcher(host: ScheduleHost): Promise<void> {
  const result = await systemctl(host)("show", "--property=Version", "--value");
  const version = /^\s*(\d+)/.exec(result.stdout)?.[1];
  if (result.code !== 0 || !version) throw new Error(unavailable);
  if (Number(version) < 250) {
    throw new Error("configuration: The Review watcher needs systemd 250 or newer on the project host to keep review workers alive between polls.");
  }
}

function units(label: string, host: ScheduleHost) {
  const dir = systemdUserUnitDir(host);
  const unit = (extension: string) => {
    const name = `${label}.${extension}`;
    return { name, file: path.join(dir, name) };
  };
  return { timer: unit("timer"), service: unit("service") };
}

async function unitState(unit: Unit, run: Control): Promise<State> {
  const result = await run("show", unitProperties, unit.name);
  const properties = new Map(result.stdout.trim().split("\n").map(line => {
    const separator = line.indexOf("=");
    return [line.slice(0, separator), line.slice(separator + 1)] as const;
  }));
  const loaded = properties.get("LoadState");
  if (loaded === "not-found" && !properties.get("FragmentPath")) {
    return { loaded: false, active: properties.get("ActiveState") === "active", enabled: false, needsReload: false };
  }
  if (result.code !== 0 || !loaded) throw new Error(unavailable);
  const fragment = properties.get("FragmentPath");
  const sameFragment = fragment && (path.resolve(fragment) === path.resolve(unit.file) ||
    await realpath(fragment).catch(() => "") === path.join(
      await realpath(path.dirname(unit.file)).catch(() => path.dirname(unit.file)), unit.name));
  if (!sameFragment || properties.get("DropInPaths")) {
    throw new Error("configuration: Another systemd user configuration owns this Review watcher unit.");
  }
  return {
    loaded: loaded === "loaded",
    active: properties.get("ActiveState") === "active",
    enabled: properties.get("UnitFileState") === "enabled",
    needsReload: properties.get("NeedDaemonReload") === "yes",
  };
}

function marker(label: string) {
  return `# managed by Keryx: ${label}`;
}

async function ownedContents(unit: Unit, label: string) {
  try {
    if (!(await lstat(unit.file)).isFile()) throw new Error("configuration: Expected a regular systemd user unit file.");
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  const result = readConfigFile(unit.file);
  if (!result.ok || result.text.split("\n", 1)[0] !== marker(label)) {
    throw new Error("configuration: The Review watcher unit path is occupied by a file that Keryx does not manage.");
  }
  return result.text;
}

function renderUnits(project: string, label: string, active: Active) {
  // Reset the user manager's environment. The worker uses the same approved,
  // pinned PATH and stored gh login as the installation check, with no tokens from the bus.
  const env = { ...active.program.env, HOME: homedir() };
  const args = ["--ignore-environment", "--chdir", project,
    ...Object.entries(env).map(([key, value]) => `${key}=${value}`), ...active.args];
  // Newlines cannot belong to a setting in an installed unit.
  // eslint-disable-next-line no-control-regex
  if (args.some(arg => /[\x00-\x1f\x7f]/.test(arg))) {
    throw new Error("configuration: A watcher path contains an unsupported control character.");
  }
  return {
    service: `${marker(label)}
${runtimePrefix}${JSON.stringify(active.program)}
[Unit]
Description=Keryx Review watcher poll

[Service]
Type=exec
# Keep the unit active while a poll's detached review workers are still running.
ExitType=cgroup
ExecStart=:/usr/bin/env ${args.map(systemdValue).join(" ")}
`,
    timer: `${marker(label)}
[Unit]
Description=Keryx Review watcher timer

[Timer]
OnActiveSec=1s
OnUnitInactiveSec=${active.minutes}min
AccuracySec=1s

[Install]
WantedBy=timers.target
`,
  };
}

async function programAvailable(contents: string, verifyTools: (env: NodeJS.ProcessEnv) => Promise<void>) {
  const line = contents.split("\n", 2)[1];
  if (!line?.startsWith(runtimePrefix)) return false;
  try {
    const { argv, env } = JSON.parse(line.slice(runtimePrefix.length)) as Program;
    await access(argv[0]!, constants.X_OK);
    if (argv.length > 1) await access(argv.at(-1)!, constants.R_OK);
    await verifyTools(env);
    return true;
  } catch { return false; }
}

export async function systemdWatcherInstalled(label: string, host: ScheduleHost, verifyTools: (env: NodeJS.ProcessEnv) => Promise<void>) {
  const { service, timer } = units(label, host);
  const run = systemctl(host);
  const [serviceContents, timerContents] = await Promise.all([ownedContents(service, label), ownedContents(timer, label)]);
  const state = await unitState(timer, run);
  if (!serviceContents || !timerContents || !state.loaded || !state.active || !state.enabled || state.needsReload) return false;
  const worker = await unitState(service, run);
  return worker.loaded && !worker.needsReload && programAvailable(serviceContents, verifyTools);
}

async function checked(run: Control, error: string, ...args: string[]) {
  if ((await run(...args)).code !== 0) throw new Error(error);
}

export async function reconcileSystemdWatcher(project: string, label: string, host: ScheduleHost, active?: Active) {
  const { service, timer } = units(label, host);
  const run = systemctl(host);
  const [previousService, previousTimer, timerState, serviceState] = await Promise.all([
    ownedContents(service, label), ownedContents(timer, label), unitState(timer, run), unitState(service, run),
  ]);
  const retryPause = "unavailable: Could not stop the Linux Review watcher. Check the systemd user manager, then retry Pause.";
  if (!active) {
    // Fence the database before stopping the timer, then stop only this watcher's units.
    if (timerState.loaded || previousTimer) await checked(run, retryPause, "disable", "--now", timer.name);
    if (serviceState.loaded) await checked(run, retryPause, "stop", service.name);
    if (previousService) await rm(service.file, { force: true });
    if (previousTimer) await rm(timer.file, { force: true });
    if (previousService || previousTimer) await checked(run, unavailable, "daemon-reload");
    return false;
  }
  const contents = renderUnits(project, label, active);
  const changed = previousService !== contents.service || previousTimer !== contents.timer || timerState.needsReload || serviceState.needsReload;
  if (!changed && timerState.loaded && timerState.active && timerState.enabled && serviceState.loaded) return true;
  if (changed && timerState.active) await checked(run, unavailable, "stop", timer.name);
  if (previousService !== contents.service) await writeFileAtomic(service.file, contents.service, { mode: 0o600 });
  if (previousTimer !== contents.timer) await writeFileAtomic(timer.file, contents.timer, { mode: 0o600 });
  await checked(run, unavailable, "daemon-reload");
  await checked(run, "unavailable: systemd could not enable the Review watcher. Check the user manager on the project host, then select Restore timer.",
    "enable", "--now", timer.name);
  return true;
}

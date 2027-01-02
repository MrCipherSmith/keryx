// Packages of the project for a lab that has no internet (`keryx lab up --with-deps`). Two steps that never meet:
// `pull` has internet and sees only the package manifests and the lock file, with every script off; `install` has no
// network, sees the copy of the project and the downloaded packages, and runs the scripts there.

import path from "node:path";
import { GATE_PORT } from "./deps-gate";
import { LabError } from "./errors";
import { Docker, LAB_UID, NO_PROXY_ENV, WORK_PIDS, hardening, labNames, labels, lastLines } from "./docker";
import type { Git } from "./project";

export type Manager = "npm" | "pnpm" | "bun";

const LOCKS: Readonly<Record<string, Manager>> = {
  "package-lock.json": "npm", "npm-shrinkwrap.json": "npm", "pnpm-lock.yaml": "pnpm", "bun.lock": "bun",
};
const OTHER_LOCKS = ["yarn.lock", "bun.lockb", "poetry.lock", "uv.lock", "requirements.txt", "Cargo.lock", "go.sum", "Gemfile.lock", "composer.lock"];
const REGISTRY = "registry.npmjs.org";
const JSR = "https://npm.jsr.io/";
const MAX_MANIFESTS = 1000;
const LIMIT_MS = 30 * 60_000;

/** The fields a package manager needs to match the lock file. Scripts, descriptions and settings of other tools stay out. */
const MANIFEST_FIELDS = [
  "name", "version", "private", "type", "bin", "os", "cpu", "libc", "engines", "workspaces", "dependencies", "devDependencies", "optionalDependencies",
  "peerDependencies", "peerDependenciesMeta", "bundleDependencies", "bundledDependencies", "overrides", "resolutions", "catalog", "catalogs",
  "patchedDependencies", "trustedDependencies",
];

/** The same for `pnpm-workspace.yaml`, which can also name registries, tokens and programs to run. */
const WORKSPACE_FIELDS = [
  "packages", "catalog", "catalogs", "overrides", "patchedDependencies", "allowUnusedPatches", "packageExtensions", "ignoredOptionalDependencies",
  "supportedArchitectures", "autoInstallPeers", "minimumReleaseAge", "minimumReleaseAgeExclude", "minimumReleaseAgeIgnoreMissingTime", "trustPolicy",
  "trustPolicyExclude", "trustPolicyIgnoreAfter",
];
const only = (fields: Record<string, unknown>, names: readonly string[]): string =>
  JSON.stringify(Object.fromEntries(names.filter((name) => fields[name] !== undefined).map((name) => [name, fields[name]])));

export interface DepsPlan {
  readonly manager: Manager;
  /** Path and contents of every file the container with internet gets. */
  readonly files: Readonly<Record<string, string>>;
  /** Servers the lock file names, the public npm registry among them. */
  readonly hosts: readonly string[];
}

function parsed(file: string, text: string): Record<string, unknown> {
  // bun.lock is JSON with commas before closing brackets.
  const json = file === "bun.lock" ? text.replace(/"(?:[^"\\]|\\.)*"|,(?=\s*[}\]])/g, (match) => match === "," ? "" : match) : text;
  try { return JSON.parse(json) as Record<string, unknown>; } catch { throw new LabError(`${file} of the project is not readable.`); }
}

type Fields = Record<string, unknown>;
const fieldsOf = (value: unknown): Fields => typeof value === "object" && value !== null ? value as Fields : {};
const textOf = (value: unknown): string => typeof value === "string" ? value : "";
/** `name@version`, also for `@scope/name@version`. */
const versionOf = (id: string): string => id.includes("@", 1) ? id.slice(id.indexOf("@", 1) + 1) : "";
const LOCAL = /^(?:file|link|workspace|portal|npm|catalog|runtime|root|patch):|^\.{0,2}\/|^~\//i;
/** What a version or an address says about where the package is, or nothing for an ordinary version and a local folder. */
const placeOf = (value: string): string[] => !LOCAL.test(value) && /^[a-z][a-z0-9+.-]*:|\//i.test(value) ? [value] : [];

/** npm keeps packages in a flat list (v2, v3) or one inside another (v1). */
function npmPlaces(list: unknown): string[] {
  return Object.values(fieldsOf(list)).flatMap((entry) => {
    const fields = fieldsOf(entry);
    return [...(fields.link === true ? [] : placeOf(textOf(fields.resolved))), ...placeOf(textOf(fields.version)), ...npmPlaces(typeof fields.version === "string" ? fields.dependencies : undefined)];
  });
}

/** `tarball`, `url` and `repo` of a pnpm resolution, at any depth: one package can have a file for each system. */
function resolutionPlaces(value: unknown): string[] {
  return Object.entries(fieldsOf(value)).flatMap(([key, inner]) =>
    typeof inner === "object" ? resolutionPlaces(inner) : key === "repo" ? [`git:${textOf(inner)}`] : ["tarball", "url", "registry"].includes(key) ? placeOf(textOf(inner)) : []);
}

/** Every address the lock file tells the package manager to fetch from, as far as it is written the usual way. */
function places(lock: string, text: string): string[] {
  if (LOCKS[lock] === "pnpm") {
    let root: unknown;
    try { root = Bun.YAML.parse(text); } catch { throw new LabError(`${lock} of the project is not readable.`); }
    return (Array.isArray(root) ? root : [root]).flatMap((document) => Object.entries(fieldsOf(fieldsOf(document).packages)).flatMap(([id, entry]) =>
      [...(id.startsWith("@jsr/") ? [JSR] : []), ...placeOf(versionOf(id)), ...resolutionPlaces(fieldsOf(entry).resolution)]));
  }
  const root = parsed(lock, text);
  if (LOCKS[lock] === "npm") return [...npmPlaces(root.packages), ...npmPlaces(root.dependencies)];
  return Object.values(fieldsOf(root.packages)).flatMap((entry) => {
    const [id, source] = Array.isArray(entry) ? entry as unknown[] : [];
    return [...placeOf(versionOf(textOf(id))), ...placeOf(textOf(source))];
  });
}

/**
 * Server names of the lock file, or a refusal when a package does not come from a server over HTTPS. The list is what
 * the download may reach (see deps-gate.ts), so an address that is missed here cannot be fetched.
 */
export function lockHosts(lock: string, text: string): string[] {
  const hosts = new Set<string>([REGISTRY]);
  for (const place of places(lock, text)) {
    const url = URL.canParse(place) ? new URL(place) : undefined;
    if (url?.protocol !== "https:") {
      throw new LabError(`${lock} has a package from ${JSON.stringify(place.replace(/\/\/[^/]*@/, "//").slice(0, 120))}. The lab can download packages only over https, not from git.`);
    }
    if (url.host !== "") hosts.add(url.host);
  }
  return [...hosts].sort();
}

/** An address with a login would take a secret of the project to the container with internet. */
function refuseLogins(file: string, text: string): void {
  const host = /[a-z][a-z0-9+.-]*:\/\/(?!git@)[^\s/"'@]+@([^\s/"':]+)/i.exec(text)?.[1];
  if (host !== undefined) throw new LabError(`${file} has an address with a user name or a password for ${host}. The lab does not send such data.`);
}

/** What to download for the commit `commit` of the project. Everything is read from git, never from the folder. */
export async function planDeps(git: Git, root: string, commit: string): Promise<DepsPlan> {
  const listed = (await git.ok(["-C", root, "ls-tree", "-r", "-z", "--full-tree", "--end-of-options", commit], "git could not list the project")).split("\0")
    .map((line) => /^100(?:644|755) blob [0-9a-f]+\t(.+)$/s.exec(line)?.[1]).filter((file) => file !== undefined);
  const locks = Object.keys(LOCKS).filter((file) => listed.includes(file));
  const other = OTHER_LOCKS.filter((file) => listed.includes(file));
  if (locks.length === 0 || !listed.includes("package.json")) {
    throw new LabError(other.length > 0
      ? `--with-deps knows npm, pnpm and Bun, and the project has ${other.join(", ")}. Start the lab without it.`
      : "--with-deps needs package.json and the lock file of npm, pnpm or Bun in the last commit of the project, in its top folder.");
  }
  const text = async (file: string): Promise<string> => await git.ok(["-C", root, "cat-file", "blob", "--end-of-options", `${commit}:${file}`], `git could not read ${file}`);
  const manifest = parsed("package.json", await text("package.json"));
  const named = typeof manifest.packageManager === "string" ? manifest.packageManager.split("@")[0] : undefined;
  const managers = new Set(locks.map((file) => LOCKS[file]!));
  const manager = managers.size === 1 ? [...managers][0]! : [...managers].find((one) => one === named);
  if (manager === undefined) throw new LabError(`The project has several lock files: ${locks.join(", ")}. Name the package manager in the field packageManager of package.json.`);
  const lock = locks.filter((file) => LOCKS[file] === manager).at(-1)!;

  const wanted = listed.filter((file) => file === lock || (manager === "pnpm" && file === "pnpm-workspace.yaml")
    || (path.posix.basename(file) === "package.json" && !/(^|\/)node_modules\//.test(file))
    || /(^|\/)patches\/[^/]+\.patch$/.test(file));
  if (wanted.length > MAX_MANIFESTS) throw new LabError(`The project has ${wanted.length} package manifests, more than --with-deps takes (${MAX_MANIFESTS}).`);
  const files: Record<string, string> = {};
  for (const file of wanted) {
    const body = await text(file);
    if (file === "pnpm-workspace.yaml") {
      let fields: unknown;
      try { fields = Bun.YAML.parse(body); } catch { throw new LabError(`${file} of the project is not readable.`); }
      files[file] = only((fields ?? {}) as Record<string, unknown>, WORKSPACE_FIELDS);
      continue;
    }
    if (path.posix.basename(file) !== "package.json") { files[file] = body; continue; }
    // A broken manifest in a folder of test data is not one of the project.
    let fields: unknown;
    try { fields = JSON.parse(body); } catch { continue; }
    if (typeof fields === "object" && fields !== null) files[file] = only(fields as Record<string, unknown>, MANIFEST_FIELDS);
  }
  for (const [file, body] of Object.entries(files)) if (!file.endsWith(".patch")) refuseLogins(file, body);
  return { manager, files, hosts: lockHosts(lock, files[lock]!) };
}

const CACHE = "/deps";
/** How the gate reports, in its log, a place it did not connect to. */
export const REFUSED = "refused ";
/** Where each package manager looks for what was downloaded. The same settings in every container of the lab. */
export const DEPS_ENV: readonly string[] = [
  `npm_config_cache=${CACHE}/npm`, `pnpm_config_store_dir=${CACHE}/pnpm`, `pnpm_config_cache_dir=${CACHE}/pnpm-cache`, `BUN_INSTALL_CACHE_DIR=${CACHE}/bun`,
  // The version of pnpm the project names cannot be fetched here.
  "pnpm_config_manage_package_manager_versions=false", "pnpm_config_pm_on_fail=ignore",
  // Build scripts the project has not approved are left out, as on its own computers, and do not stop the installation.
  "pnpm_config_strict_dep_builds=false", "COREPACK_ENABLE_STRICT=0",
  "npm_config_update_notifier=false", "npm_config_fund=false", "npm_config_audit=false",
].flatMap((entry) => ["-e", entry]);
export const OFFLINE_ENV: readonly string[] = ["-e", "npm_config_offline=true", "-e", "pnpm_config_offline=true"];

export function depsVolume(name: string): string { return `keryx-lab-${name}-deps`; }
export function depsMount(name: string): string[] { return ["-v", `${depsVolume(name)}:${CACHE}`]; }

const PULL: Readonly<Record<Manager, string>> = {
  npm: `npm ci --ignore-scripts --no-audit --registry https://${REGISTRY}/`,
  pnpm: `pnpm fetch --ignore-scripts --ignore-pnpmfile --registry https://${REGISTRY}/`,
  bun: `bun install --frozen-lockfile --ignore-scripts --registry https://${REGISTRY}/`,
};
const INSTALL: Readonly<Record<Manager, string>> = {
  npm: `npm ci --offline --registry https://${REGISTRY}/`,
  pnpm: `pnpm install --offline --frozen-lockfile --registry https://${REGISTRY}/`,
  bun: `bun install --frozen-lockfile --registry https://${REGISTRY}/`,
};

const WRITE = `
const fs = require("node:fs"), path = require("node:path");
for (const [name, text] of Object.entries(JSON.parse(fs.readFileSync(0, "utf8")))) {
  const file = path.join("${CACHE}/pull", name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { flag: "wx" });
}`;

/**
 * Download the packages into a new volume. The old one goes first: an agent in the lab could write to it, and nothing
 * from a lab may reach a container with internet. The package manager is in the closed network of the lab; its only way
 * out is the gate, which lets it to the servers of the plan.
 */
export async function pullDeps(docker: Docker, image: string, name: string, plan: DepsPlan, memoryBytes: number): Promise<void> {
  const volume = depsVolume(name);
  const gate = `keryx-lab-${name}-deps-gate`;
  const { network } = labNames(name);
  // A volume of somebody else is refused here, before anything is removed.
  if (!(await docker.createVolume(name, volume))) {
    await docker.ok(["volume", "rm", volume], {}, "Removing the packages of the last download");
    await docker.createVolume(name, volume);
  }
  const user = `${LAB_UID}:${LAB_UID}`;
  let whole = false;
  try {
    await docker.onceOk([
      "-i", "--network", "none", ...hardening({ user, memoryBytes: 512 * 1024 * 1024 }), ...NO_PROXY_ENV, ...labels(name, "setup"),
      ...depsMount(name), image, "bun", "--no-env-file", "-e", WRITE,
    ], { stdin: JSON.stringify(plan.files), timeoutMs: 60_000 }, "Preparing the download of the packages");
    await docker.createNetwork(name);
    // Without NO_PROXY_ENV: where Docker is set to use a proxy, the gate goes through it.
    await docker.ok([
      "run", "--detach", "--name", gate, ...hardening({ user, memoryBytes: 512 * 1024 * 1024, pids: 64, tmpBytes: 64 * 1024 * 1024 }), ...labels(name, "deps-gate"),
      image, "keryx", "lab", "deps-gate", ...plan.hosts,
    ], {}, "Starting the gate for the download");
    await docker.ok(["network", "connect", "--alias", "deps-gate", network, gate], {}, "Connecting the gate for the download");
    const proxy = `http://deps-gate:${GATE_PORT}`;
    // npm and Bun can be silent for minutes here.
    const began = Date.now();
    const ticker = setInterval(() => console.log(`  still downloading, ${Math.round((Date.now() - began) / 1000)} s`), 15_000);
    const pulled = await docker.once([
      "--network", network, ...hardening({ user, memoryBytes, pids: WORK_PIDS, tmpBytes: 1024 ** 3 }), ...labels(name, "deps-pull"), ...NO_PROXY_ENV,
      ...["HTTP_PROXY", "HTTPS_PROXY", "http_proxy", "https_proxy"].flatMap((variable) => ["-e", `${variable}=${proxy}`]),
      // No git, in the package manager and in git itself.
      "-e", "npm_config_allow_git=none", "-e", "npm_config_git=/bin/false", "-e", "GIT_ALLOW_PROTOCOL=none",
      ...depsMount(name), ...DEPS_ENV, "-e", "HOME=/tmp/home", "-e", "CI=true", "-w", `${CACHE}/pull`, image,
      "bash", "-c", `for i in $(seq 100); do (exec 3<>/dev/tcp/deps-gate/${GATE_PORT}) 2>/dev/null && break; sleep 0.2; done; mkdir -p /tmp/home && ${PULL[plan.manager]} && cd / && rm -rf ${CACHE}/pull`,
    ], { inherit: true, timeoutMs: LIMIT_MS }).finally(() => clearInterval(ticker));
    const refused = (await docker.raw(["logs", gate])).stdout.split("\n").filter((line) => line.startsWith(REFUSED)).map((line) => line.slice(REFUSED.length));
    if (pulled.code !== 0) {
      throw new LabError(`${plan.manager} did not download the packages; it says why above.${refused.length === 0 ? "" : ` It also asked for ${refused.join(", ")}, which the lab does not allow.`} A private registry, packages from git and a lock file that does not match package.json are not supported. Without packages: start the lab without --with-deps.`, 1);
    }
    whole = true;
  } finally {
    await docker.raw(["rm", "--force", gate]);
    await docker.raw(["network", "rm", network]);
    if (!whole) await docker.raw(["volume", "rm", "--force", volume]);
  }
}

/** Install from the downloaded packages, without any network. When only the scripts did not run, `output` is what the failed attempt said. */
export async function installDeps(docker: Docker, image: string, name: string, manager: Manager, memoryBytes: number): Promise<{ readonly scripts: boolean; readonly output: string }> {
  const run = async (flags: string) => await docker.once([
    "--network", "none", ...hardening({ user: `${LAB_UID}:${LAB_UID}`, memoryBytes, pids: WORK_PIDS, tmpBytes: 1024 ** 3, runTmp: true }), ...NO_PROXY_ENV, ...labels(name, "deps-install"),
    "-v", `${labNames(name).work}:/work`, ...depsMount(name), ...DEPS_ENV, ...OFFLINE_ENV, "-e", "HOME=/tmp/home", "-e", "CI=true", "-w", "/work/project", image,
    // Packages are not work to bring back, also where the project forgot to say so to git.
    "sh", "-c", `mkdir -p /tmp/home && { grep -qxF node_modules .git/info/exclude 2>/dev/null || echo node_modules >> .git/info/exclude; } && ${INSTALL[manager]}${flags}`,
  ], { timeoutMs: LIMIT_MS });
  const whole = await run("");
  if (whole.code === 0) return { scripts: true, output: "" };
  const plain = await run(" --ignore-scripts");
  if (plain.code !== 0) throw new LabError(`${manager} could not install the downloaded packages: ${lastLines(plain.stderr || plain.stdout, 8)} If the packages of the project changed inside the lab, start it without --with-deps, or bring the work home with \`keryx lab changes\` and make a new lab.`, 1);
  return { scripts: false, output: `${whole.stdout}\n${whole.stderr}`.trim() + "\n" };
}

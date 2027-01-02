// Packages of the project for a lab that has no internet (`keryx lab up --with-deps`). Two steps that never meet:
// `pull` has internet and sees only the package manifests and the lock file, with every script off; `install` has no
// network, sees the copy of the project and the downloaded packages, and runs the scripts there.

import path from "node:path";
import { LabError } from "./errors";
import { Docker, LAB_UID, NO_PROXY_ENV, hardening, labNames, labels, lastLines } from "./docker";
import type { Git } from "./project";

export type Manager = "npm" | "pnpm" | "bun";

const LOCKS: Readonly<Record<string, Manager>> = {
  "package-lock.json": "npm", "npm-shrinkwrap.json": "npm", "pnpm-lock.yaml": "pnpm", "bun.lock": "bun",
};
const OTHER_LOCKS = ["yarn.lock", "bun.lockb", "poetry.lock", "uv.lock", "requirements.txt", "Cargo.lock", "go.sum", "Gemfile.lock", "composer.lock"];
const REGISTRY = "registry.npmjs.org";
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

/** Every address the lock file tells the package manager to fetch from. */
function addresses(lock: string, text: string): string[] {
  const manager = LOCKS[lock];
  if (manager === "pnpm") {
    return [...text.matchAll(/(?:^|[{\s,])(?:tarball|repo|registry): *['"]?([^\s'",}]+)/gm)].map((match) => match[1]!)
      .concat([...text.matchAll(/^ {2}['"]?\S*?@((?:git\+|git:|ssh:|https?:)[^\s'"]+?)['"]?:/gm)].map((match) => match[1]!));
  }
  const root = parsed(lock, text);
  const entries = Object.values((root.packages ?? root.dependencies ?? {}) as Record<string, unknown>);
  if (manager === "bun") {
    return entries.flatMap((entry) => {
      const [id, source] = Array.isArray(entry) ? entry as unknown[] : [];
      const version = typeof id === "string" ? id.slice(id.indexOf("@", 1) + 1) : "";
      return [/^(git\+|git:|github:|ssh:|https?:)/.test(version) ? version : "", typeof source === "string" && source.includes("://") ? source : ""].filter((value) => value !== "");
    });
  }
  return entries.flatMap((entry) => {
    const { resolved, link } = entry as { resolved?: unknown; link?: unknown };
    return typeof resolved === "string" && link !== true && !resolved.startsWith("file:") ? [resolved] : [];
  });
}

/** Server names of the lock file, or a refusal when a package does not come from a server over HTTPS. */
export function lockHosts(lock: string, text: string): string[] {
  const hosts = new Set<string>([REGISTRY]);
  for (const address of addresses(lock, text)) {
    if (!address.includes(":") && !address.startsWith("//")) continue;
    if (address.startsWith("file:") || address.startsWith("link:")) continue;
    const url = URL.canParse(address) ? new URL(address) : undefined;
    if (url?.protocol !== "https:") throw new LabError(`${lock} has a package from ${JSON.stringify(address.slice(0, 120))}. The lab can download packages only over https, not from git.`);
    if (url.username !== "" || url.password !== "") throw new LabError(`${lock} has an address with a user name or a password for ${url.host}. The lab does not send such data.`);
    hosts.add(url.host);
  }
  return [...hosts].sort();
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
  return { manager, files, hosts: lockHosts(lock, files[lock]!) };
}

const CACHE = "/deps";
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
 * from a lab may reach a container with internet.
 */
export async function pullDeps(docker: Docker, image: string, name: string, plan: DepsPlan, memoryBytes: number): Promise<void> {
  const volume = depsVolume(name);
  await docker.raw(["volume", "rm", "--force", volume]);
  if (!(await docker.createVolume(name, volume))) throw new LabError(`The Docker volume ${volume} is in use. Run \`keryx lab down --name ${name}\` and start again.`);
  const user = `${LAB_UID}:${LAB_UID}`;
  await docker.onceOk([
    "-i", "--network", "none", ...hardening({ user, memoryBytes: 512 * 1024 * 1024 }), ...NO_PROXY_ENV, ...labels(name, "setup"),
    ...depsMount(name), image, "bun", "--no-env-file", "-e", WRITE,
  ], { stdin: JSON.stringify(plan.files), timeoutMs: 60_000 }, "Preparing the download of the packages");
  const pulled = await docker.once([
    ...hardening({ user, memoryBytes, pids: 1024, tmpBytes: 1024 ** 3 }), ...labels(name, "deps-pull"),
    ...depsMount(name), ...DEPS_ENV, "-e", "HOME=/tmp/home", "-e", "CI=true", "-w", `${CACHE}/pull`, image,
    "sh", "-c", `mkdir -p /tmp/home && ${PULL[plan.manager]} && cd / && rm -rf ${CACHE}/pull`,
  ], { inherit: true, timeoutMs: LIMIT_MS });
  if (pulled.code !== 0) throw new LabError(`${plan.manager} did not download the packages; it says why above. A private registry, packages from git and a lock file that does not match package.json are not supported. Without packages: start the lab without --with-deps.`, 1);
}

/** Install from the downloaded packages, without any network. False when only the scripts of the packages did not run. */
export async function installDeps(docker: Docker, image: string, name: string, manager: Manager, memoryBytes: number): Promise<{ readonly scripts: boolean; readonly detail: string }> {
  const run = async (flags: string) => await docker.once([
    "--network", "none", ...hardening({ user: `${LAB_UID}:${LAB_UID}`, memoryBytes, pids: 1024, tmpBytes: 1024 ** 3 }), ...NO_PROXY_ENV, ...labels(name, "deps-install"),
    "-v", `${labNames(name).work}:/work`, ...depsMount(name), ...DEPS_ENV, ...OFFLINE_ENV, "-e", "HOME=/tmp/home", "-e", "CI=true", "-w", "/work/project", image,
    // Packages are not work to bring back, also where the project forgot to say so to git.
    "sh", "-c", `mkdir -p /tmp/home && { grep -qxF node_modules .git/info/exclude 2>/dev/null || echo node_modules >> .git/info/exclude; } && ${INSTALL[manager]}${flags}`,
  ], { timeoutMs: LIMIT_MS });
  const whole = await run("");
  if (whole.code === 0) return { scripts: true, detail: "" };
  const detail = lastLines(whole.stderr || whole.stdout, 8);
  const plain = await run(" --ignore-scripts");
  if (plain.code !== 0) throw new LabError(`${manager} could not install the downloaded packages: ${lastLines(plain.stderr || plain.stdout, 8)}`, 1);
  return { scripts: false, detail };
}

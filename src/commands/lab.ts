// `keryx lab` — a working environment without internet in Docker, with a local model
// (docs/requirements/keryx-closed-network/lab-specification.md).
//
// This file reads the arguments, asks the operator and puts the steps in order. What the steps do is in `src/lab/`.

import { createInterface } from "node:readline/promises";
import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, statSync } from "node:fs";
import { freemem, tmpdir, totalmem } from "node:os";
import path from "node:path";
import { optionValue, rejectUnknownFlags } from "../lib/args";
import { readConfigFile } from "../lib/config-dir";
import { tryAcquireFileLock } from "../lib/file-lock";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { terminalSafe, terminalSafeBlock } from "../lib/terminal-safe";
import { isAutonomousEnv } from "../review/run-profile";
import { formatReport, runCheck, waitForModel, type LabReport } from "../lab/check";
import { DEPS_ENV, OFFLINE_ENV, REFUSED, depsMount, depsVolume, installDeps, planDeps, pullDeps, type DepsPlan } from "../lab/deps";
import { startDepsGate } from "../lab/deps-gate";
import { Docker, LAB_UID, NO_PROXY_ENV, exec, hardening, killActive, labNames, labels, lastLines, type EngineInfo, type Exec } from "../lab/docker";
import { ENGINE_IMAGE, ENGINE_IMAGE_BYTES, ENGINE_MAC, MODEL_PORT, newModelKey, promptCacheMib, startModelContainer } from "../lab/engine";
import { LAB_EXIT, LabError } from "../lab/errors";
import { hostEngineReady, hostVariantProblem, relayLog, runRelay, startRelayProcess, stopRelay, unpackHostEngine } from "../lab/host-engine";
import { buildImage, describeImage, hasImage, labAsset, type LabImage } from "../lab/image";
import { addLocalModel, download, removeDownloads, gigabytes, listModels, MIN_CONTEXT, modelDownloads, modelMemory, parseCatalog, requireSpace, sha256File, type LabModel } from "../lab/models";
import { startGate } from "../lab/mux";
import { Git, importProject, landWork, readProject, readWork, summarizeWork, takeWork } from "../lab/project";
import { LAB_NAME, LabStore, type LabState } from "../lab/state";

const USAGE = `Usage:
  keryx lab up [--project <dir>] [--model <id>] [--model-on container|host] [--with-deps] [--name <name>] [--yes]
  keryx lab pull <id> | --file <path.gguf>
  keryx lab models [--json]
  keryx lab shell [--name <name>]
  keryx lab check [--name <name>] [--json]
  keryx lab changes [--name <name>]
  keryx lab down [--name <name>] [--delete-work] [--delete-models]`;

const GB = 1_000_000_000;
/** Memory the keryx container and Docker itself need beside the model. */
const LAB_MEMORY = 2 * GB;
/** Memory left to macOS and the operator's programs when the model runs on the Mac. */
const MAC_MEMORY = 2 * GB;

/** Seams for tests. Production passes none. */
export interface LabDeps {
  readonly docker?: Docker;
  readonly git?: Git;
  readonly dataDir?: string;
  readonly catalogFile?: string;
  readonly engineImage?: string;
  readonly image?: LabImage;
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly isTerminal?: boolean;
  readonly ask?: (question: string) => Promise<string>;
}

interface Context {
  readonly docker: Docker;
  readonly git: Git;
  readonly store: LabStore;
  readonly catalog: readonly LabModel[];
  readonly cwd: string;
  readonly deps: LabDeps;
  /** What Ctrl-C must clean up at this moment. */
  readonly interrupted: { lab?: string | undefined; volume?: string | undefined };
  /** Give back the lock of `up` and `pull` before the command ends. */
  release(): void;
  ask(question: string): Promise<string>;
  confirm(question: string): Promise<boolean>;
}

/** Why this process may not start, feed or empty a lab, or undefined. An agent would otherwise open the way out itself. */
export function operatorRefusal(verb: string, env: Readonly<Record<string, string | undefined>>, isTerminal: boolean): string | undefined {
  if (env["KERYX_TOOL_CALL"] === "1" || env["KERYX_UNATTENDED"] === "1" || isAutonomousEnv(env)) {
    return `\`keryx lab ${verb}\` is for a person: an agent cannot run it. Run it in your own terminal.`;
  }
  return isTerminal ? undefined : `\`keryx lab ${verb}\` needs a terminal on stdin and stdout (\`--yes\` does not replace it).`;
}

async function ttyAsk(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  // Ctrl-C here reaches readline, not the process.
  rl.on("SIGINT", () => process.kill(process.pid, "SIGINT"));
  const closed = new Promise<string>((done) => rl.on("close", () => done("")));
  try { return await Promise.race([rl.question(question), closed]); } finally { rl.close(); }
}

const say = (line = ""): void => console.log(line);
const safe = (text: string): string => terminalSafe(text).text;

function takeFlag(args: string[], flag: string): boolean { return args.includes(flag); }

/** `--name`, or a name made from the project folder. */
function labName(args: string[], project: string): string {
  const given = optionValue(args, "--name");
  const name = given ?? (path.basename(project).toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 30).replace(/^-+|-+$/g, "") || `lab-${createHash("sha256").update(project).digest("hex").slice(0, 8)}`);
  if (!LAB_NAME.test(name)) throw new LabError(`The name ${JSON.stringify(name)} does not fit: use small letters, digits and dashes, up to 30.`);
  return name;
}

async function projectDir(context: Context, args: string[]): Promise<string> {
  const dir = path.resolve(context.cwd, optionValue(args, "--project") ?? ".");
  const top = await context.git.raw(["-C", dir, "rev-parse", "--show-toplevel"]);
  return top.code === 0 ? top.stdout.replace(/\n$/, "") : dir;
}

/** Two projects can have folders of one name: without `--name` a command never touches the lab of the other. */
function requireSameProject(args: string[], project: string, state: LabState): void {
  if (optionValue(args, "--name") === undefined && state.project !== project) {
    throw new LabError(`The lab ${state.name} belongs to ${safe(state.project)}, not to this folder. To use it, add --name ${state.name}.`);
  }
}

/** Words the command does not know: `lab down other` must not stop the lab of this folder. */
function noWords(args: readonly string[], valueFlags: readonly string[]): void {
  const word = args.find((arg, index) => !arg.startsWith("--") && !valueFlags.includes(args[index - 1] ?? ""));
  if (word !== undefined) throw new LabError(`Unknown word ${JSON.stringify(word)}. To name a lab, use --name.\n${USAGE}`);
}

async function existingLab(context: Context, args: string[]): Promise<LabState> {
  const project = await projectDir(context, args);
  const name = labName(args, project);
  const state = context.store.read(name);
  if (state !== undefined) { requireSameProject(args, project, state); return state; }
  const names = context.store.names();
  throw new LabError(`There is no lab named ${name}.${names.length === 0 ? " Start one with `keryx lab up`." : ` Use --name with one of: ${names.join(", ")}.`}`);
}

async function requireRunning(context: Context, name: string): Promise<void> {
  if (context.store.read(name)?.checked !== true) throw new LabError(`The last start of the lab ${name} did not finish its check. Start it again with \`keryx lab up\`.`);
  if ((await context.docker.containers({ name, role: "keryx", running: true })).length === 0) throw new LabError(`The lab ${name} is not running. Start it with \`keryx lab up\`.`);
}

/** Memory a model may take, for each place it can run in. `free` is what this computer could give away now, where keryx can tell. */
export function memoryBudget(modelOn: "container" | "host", engine: Pick<EngineInfo, "memoryBytes">, total: number, free = Infinity): number {
  // Docker on a Mac is a virtual machine with its own memory, which the model outside it cannot use.
  return modelOn === "host" ? total - engine.memoryBytes - MAC_MEMORY : Math.min(engine.memoryBytes, free) - LAB_MEMORY;
}

/** What is left for one more model. Labs that run already count as if they used all they may take. */
async function memoryLeft(context: Context, modelOn: "container" | "host", engine: EngineInfo): Promise<number> {
  // Only Docker right on this Linux shares the memory of the computer; in a virtual machine the number says nothing.
  const shared = process.platform === "linux" && Math.abs(engine.memoryBytes - totalmem()) < totalmem() / 20;
  const used = await memoryInUse(context, modelOn);
  return Math.min(memoryBudget(modelOn, engine, totalmem()) - used, memoryBudget(modelOn, engine, totalmem(), shared ? freemem() : undefined));
}

function modelLine(model: LabModel): string {
  const notes = [model.license, model.installed ? "downloaded" : undefined, model.fits === false ? "needs more memory than there is" : undefined].filter((note) => note !== undefined);
  return `${model.id.padEnd(24)} ${gigabytes(model.sizeBytes).padStart(8)} file ${gigabytes(modelMemory(model)).padStart(8)} memory  ${notes.join(", ")}`;
}

function findModel(models: readonly LabModel[], id: string): LabModel {
  const found = models.find((model) => model.id === id);
  if (found === undefined) throw new LabError(`There is no model ${JSON.stringify(id)}. Known: ${models.map((model) => model.id).join(", ")}.`);
  return found;
}

/** What the models of other running labs take in the same place. */
async function memoryInUse(context: Context, modelOn: "container" | "host"): Promise<number> {
  let used = 0;
  for (const name of context.store.names()) {
    const state = context.store.read(name);
    if (state?.modelOn !== modelOn || (await context.docker.containers({ name, role: "model", running: true })).length === 0) continue;
    const model = listModels(context.catalog, context.store).find((one) => one.sha256 === state.model.sha256);
    used += (state.memoryBytes ?? (model === undefined ? 0 : modelMemory(model))) + state.cacheMib * 1024 * 1024 + (modelOn === "container" ? LAB_MEMORY : 0);
  }
  return used;
}

async function chooseModel(context: Context, args: string[], modelOn: "container" | "host", engine: EngineInfo, previous: string | undefined): Promise<LabModel> {
  const budget = await memoryLeft(context, modelOn, engine);
  const models = listModels(context.catalog, context.store, budget).filter((model) => modelOn === "container" || model.source === "catalog");
  const asked = optionValue(args, "--model");
  if (asked !== undefined) {
    if (modelOn === "host" && asked.startsWith("local:")) throw new LabError("A model from your own file runs only in a container: add `--model-on container`.");
    const model = findModel(models, asked);
    if (!model.fits) throw new LabError(`${model.id} needs about ${gigabytes(modelMemory(model))} of memory, and ${gigabytes(Math.max(0, budget))} is left for a model ${modelOn === "host" ? `on this Mac beside Docker (${gigabytes(engine.memoryBytes)})` : `in Docker (${gigabytes(engine.memoryBytes)} in all)`}.`);
    return model;
  }
  const fitting = models.filter((model) => model.fits);
  if (fitting.length === 0) throw new LabError(`No model of the list fits: ${gigabytes(Math.max(0, budget))} of memory is left for it. Docker has ${gigabytes(engine.memoryBytes)}.`);
  if (takeFlag(args, "--yes")) return fitting.find((model) => model.id === previous) ?? fitting.find((model) => model.installed) ?? fitting[0]!;
  say("Models that fit in memory:");
  fitting.forEach((model, index) => say(`  ${index + 1}. ${modelLine(model)}`));
  const standard = Math.max(0, fitting.findIndex((model) => model.id === previous));
  for (let attempt = 0; attempt < 3; attempt++) {
    const answer = (await context.ask(`Model [${standard + 1}]: `)).trim();
    const picked = answer === "" ? fitting[standard] : fitting[Number(answer) - 1] ?? fitting.find((model) => model.id === answer);
    if (picked !== undefined) return picked;
    say("Type a number from the list.");
  }
  throw new LabError("No model was chosen.", LAB_EXIT.refused);
}

/** Run `work` while no keryx container of any lab runs: a download needs internet, and the two never overlap. */
async function withLabsStopped(context: Context, work: () => Promise<void>): Promise<void> {
  const running = await context.docker.containers({ role: "keryx", running: true });
  if (running.length > 0) {
    if (!(await context.confirm("A lab is running. It stops during the download, and open shells in it close. Continue?"))) throw new LabError("Nothing was downloaded.", LAB_EXIT.refused);
    await context.docker.ok(["stop", "--time", "5", ...running]);
  }
  try {
    await work();
  } finally {
    if (running.length > 0) await context.docker.ok(["start", ...running]);
  }
}

async function ensureImage(context: Context, image: LabImage): Promise<void> {
  if (!(await hasImage(context.docker, image.tag))) await buildImage(context.docker, image);
}

interface Missing {
  readonly lines: string[];
  readonly model: boolean;
  readonly keryxImage: boolean;
  readonly engineImage: boolean;
  readonly macEngine: boolean;
}

async function missingParts(context: Context, image: LabImage, model: LabModel, modelOn: "container" | "host"): Promise<Missing> {
  const engineImage = context.deps.engineImage ?? ENGINE_IMAGE;
  const missing = {
    model: !model.installed,
    keryxImage: !(await hasImage(context.docker, image.tag)),
    engineImage: modelOn === "container" && !(await hasImage(context.docker, engineImage)),
    macEngine: modelOn === "host" && !hostEngineReady(context.store),
  };
  return {
    ...missing,
    lines: [
      ...(missing.keryxImage ? ["  the keryx image, built here from Debian, Bun and npm packages: about 300 MB from docker.io, deb.debian.org, registry.npmjs.org"] : []),
      ...(missing.engineImage ? [`  llama.cpp: ${gigabytes(ENGINE_IMAGE_BYTES)} from ${engineImage.split("@")[0]}`] : []),
      ...(missing.macEngine ? [`  llama.cpp for macOS: ${gigabytes(ENGINE_MAC.sizeBytes)} from ${ENGINE_MAC.url}`] : []),
      ...(missing.model ? [`  the model ${model.id}: ${gigabytes(model.sizeBytes)}, ${model.license}, from ${model.url}`] : []),
    ],
  };
}

async function fetchParts(context: Context, image: LabImage, model: LabModel, missing: Missing, deps?: { readonly plan: DepsPlan; readonly name: string; readonly memoryBytes: number }): Promise<void> {
  const { docker, store } = context;
  const wanted = missing.model ? modelDownloads(model, store).filter((one) => !existsSync(one.target)) : [];
  if (missing.model) requireSpace(store.dir("models"), wanted.reduce((sum, one) => sum + one.item.sizeBytes, 0), `the model ${model.id}`);
  await withLabsStopped(context, async () => {
    if (missing.keryxImage) await ensureImage(context, image);
    if (missing.engineImage) {
      const pulled = await pullPublic(docker, context.deps.engineImage ?? ENGINE_IMAGE);
      if (!pulled) throw new LabError("The llama.cpp image was not downloaded; Docker says why above.", LAB_EXIT.checkFailed);
    }
    if (missing.macEngine) {
      const archive = path.join(store.dir("engine"), `${ENGINE_MAC.sha256}.tar.gz`);
      await download(docker, store, image.tag, ENGINE_MAC, archive);
      try { await unpackHostEngine(store, archive); } finally { rmSync(archive, { force: true }); }
    }
    for (const one of wanted) await download(docker, store, image.tag, one.item, one.target);
    if (deps !== undefined) await pullDeps(docker, image.tag, deps.name, deps.plan, deps.memoryBytes);
  });
}

/** Pull a public image. A login saved for its registry long ago makes the registry refuse even that, so one more try goes without it. */
export async function pullPublic(docker: Docker, image: string): Promise<boolean> {
  if ((await docker.raw(["pull", image], { inherit: true })).code === 0) return true;
  say("Trying once more without the logins saved in Docker ...");
  const endpoint = process.env.DOCKER_HOST || (await docker.raw(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"])).stdout.trim();
  const empty = mkdtempSync(path.join(tmpdir(), "keryx-lab-docker-"));
  try {
    return (await docker.raw(["--config", empty, ...(endpoint === "" ? [] : ["--host", endpoint]), "pull", image], { inherit: true })).code === 0;
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
}

/** Files keryx reads inside the lab: the model as the only provider. The operator's own settings are not copied. */
async function seedHome(context: Context, image: string, name: string, state: LabState, key: string): Promise<void> {
  const provider = {
    name: "lab", label: "Lab model", baseUrl: `http://model:${MODEL_PORT}`, apiKey: key, requiresApiKey: false, models: [state.model.id],
    // llama-server counts the tokens of a streamed answer only when it is asked to.
    reasoning: { requestParams: { stream_options: { include_usage: true } } },
  };
  const input = JSON.stringify({ providers: { schemaVersion: 1, providers: { lab: provider } }, config: { provider: "lab", model: state.model.id } });
  // What the operator set inside the lab stays; only the provider and the model follow `lab up`.
  const script = `
const fs = require("node:fs");
process.umask(0o077);
const dir = process.env.HOME + "/.local/share/keryx";
fs.mkdirSync(dir, { recursive: true });
const input = JSON.parse(fs.readFileSync(0, "utf8"));
let config = {};
// Only an ordinary file is read: a pipe left here would hold the start up.
try { if (fs.lstatSync(dir + "/auth.json").isFile()) config = JSON.parse(fs.readFileSync(dir + "/auth.json", "utf8")); } catch {}
const put = (name, value) => { fs.rmSync(dir + name, { recursive: true, force: true }); fs.writeFileSync(dir + name, JSON.stringify(value), { flag: "wx" }); };
put("/llm-providers.json", input.providers);
put("/auth.json", { ...config, ...input.config });
`;
  await context.docker.onceOk([
    "-i", "--network", "none", ...hardening({ user: `${LAB_UID}:${LAB_UID}`, memoryBytes: 256 * 1024 * 1024 }), ...NO_PROXY_ENV, ...labels(name, "setup"),
    "-v", `${labNames(name).home}:/home/lab`, image, "bun", "--no-env-file", "-e", script,
  ], { stdin: input, timeoutMs: 60_000 }, "Writing the lab settings");
}

/** Memory for keryx, and for the package manager before it. */
const workMemory = (engine: EngineInfo): number => Math.max(LAB_MEMORY, Math.round(engine.memoryBytes / 2));

async function startKeryx(context: Context, image: string, name: string, engine: EngineInfo, deps: boolean): Promise<void> {
  const names = labNames(name);
  await context.docker.ok([
    "run", "--detach", "--name", names.keryx, "--hostname", "keryx-lab", ...labels(name, "keryx"),
    "--network", names.network,
    ...hardening({ user: `${LAB_UID}:${LAB_UID}`, memoryBytes: workMemory(engine), pids: 1024, tmpBytes: 1024 ** 3, runTmp: true }), ...NO_PROXY_ENV,
    "-v", `${names.work}:/work`, "-v", `${names.home}:/home/lab`, ...(deps ? [...depsMount(name), ...DEPS_ENV, ...OFFLINE_ENV] : []), "-w", "/work/project", image,
  ], {}, "Starting keryx");
}

async function stopLab(context: Context, name: string): Promise<void> {
  await stopRelay(context.store, name);
  await context.docker.removeContainers(name);
}

/** keryx in the lab starts on the lab's model, whatever it would pick by itself. */
const MODEL_ARGS = (state: LabState): string[] => ["--provider", "lab", "--model", state.model.id];

/** A small model can go round in circles for many minutes (measured), and a large one may only be slow. */
const FIRST_TURN_SECONDS = 300;

/**
 * One turn of the agent in the lab: the model must use a tool of keryx and finish. False when the time ran out: that
 * says nothing against the lab, and the call of a tool was checked before.
 */
async function agentTurn(context: Context, state: LabState): Promise<boolean> {
  const { name } = state;
  const events = "/tmp/lab-first-turn.jsonl";
  const began = Date.now();
  const ticker = setInterval(() => say(`  still at work, ${Math.round((Date.now() - began) / 1000)} s`), 30_000);
  const out = await context.docker.raw([
    // `timeout` ends keryx itself; killing the `docker` command would leave it at work in the container.
    "exec", labNames(name).keryx, "timeout", "-k", "10", String(FIRST_TURN_SECONDS), "keryx", "shell", ...MODEL_ARGS(state), "--events-file", events,
    "--print", "List the files in the current directory with a tool. Then answer with the name of one of them.",
  ], { timeoutMs: (FIRST_TURN_SECONDS + 60) * 1000 }).finally(() => clearInterval(ticker));
  if (out.code === 124 || out.code === 137) return false;
  const log = await context.docker.raw(["exec", labNames(name).keryx, "cat", events]);
  if (out.code !== 0 || !/"(type|kind)"\s*:\s*"tool/.test(log.stdout)) {
    throw new LabError(`The model did not finish a first task with a tool in keryx. Try another model. ${safe(lastLines(out.stderr || out.stdout))}`, LAB_EXIT.checkFailed);
  }
  return true;
}

async function openShell(context: Context, state: LabState): Promise<void> {
  const container = labNames(state.name).keryx;
  const pidFile = `/tmp/lab-shell-${randomUUID()}.pid`;
  // A closed terminal ends the `docker` command here, and keryx would go on working in the container unseen.
  const closed = (): void => {
    void context.docker.raw(["exec", container, "sh", "-c", 'p=$(cat "$1") && kill -TERM "$p" && sleep 3 && kill -KILL "$p"', "sh", pidFile], { timeoutMs: 15_000 })
      .finally(() => process.exit(129));
  };
  process.on("SIGHUP", closed);
  process.on("SIGTERM", closed);
  try {
    await context.docker.raw([
      "exec", "-it", "-e", `TERM=${process.env.TERM ?? "xterm-256color"}`, "-e", `COLORTERM=${process.env.COLORTERM ?? ""}`, container,
      "sh", "-c", 'echo $$ > "$1"; shift; exec keryx shell "$@"', "sh", pidFile, ...MODEL_ARGS(state),
    ], { inherit: true });
  } finally {
    process.off("SIGHUP", closed);
    process.off("SIGTERM", closed);
  }
}

async function up(context: Context, args: string[]): Promise<number> {
  rejectUnknownFlags(args, ["--project", "--model", "--model-on", "--with-deps", "--name", "--yes"], "lab up", { valueFlags: ["--project", "--model", "--model-on", "--name"] });
  noWords(args, ["--project", "--model", "--model-on", "--name"]);
  const { docker, git, store } = context;
  const where = optionValue(args, "--model-on");
  if (where !== undefined && where !== "container" && where !== "host") throw new LabError("`--model-on` takes container or host.");
  if (where === "host") {
    const problem = hostVariantProblem();
    if (problem !== undefined) throw new LabError(problem);
  }
  const modelOn = where ?? (hostVariantProblem() === undefined ? "host" : "container");
  const project = await readProject(git, path.resolve(context.cwd, optionValue(args, "--project") ?? "."));
  const name = labName(args, project.root);
  const before = store.read(name);
  if (before !== undefined && before.project !== project.root) throw new LabError(`The lab ${name} belongs to ${before.project}. Choose another name with --name.`);
  const engine = await docker.engine();
  // One that did not finish its check is not in use: it is replaced below.
  if (before?.checked === true && (await docker.containers({ name, role: "keryx", running: true })).length > 0) {
    throw new LabError(`The lab ${name} is running. Open it with \`keryx lab shell\`, or stop it with \`keryx lab down\` first.`);
  }
  const image = context.deps.image ?? describeImage();
  say(`Project: ${project.root}`);
  say(`Docker:  ${engine.platform}, Engine ${engine.version}, ${gigabytes(engine.memoryBytes)} of memory`);
  say(modelOn === "host" ? "Model:   on this Mac with its GPU, in a sandbox without internet" : "Model:   in a container, on the CPU");

  const model = await chooseModel(context, args, modelOn, engine, before?.model.id);
  const missing = await missingParts(context, image, model, modelOn);
  // A lab that goes on keeps its copy, so the packages are the ones of the commit it was made from.
  const plan = takeFlag(args, "--with-deps") ? await planDeps(git, project.root, before !== undefined && (await docker.raw(["volume", "inspect", labNames(name).work])).code === 0 ? before.base : project.head) : undefined;
  say();
  if (missing.lines.length > 0) {
    say("To download. Your project takes no part in it:");
    missing.lines.forEach((line) => say(line));
  }
  if (plan !== undefined) {
    say(`Packages of the project, downloaded with ${plan.manager} from ${plan.hosts.map(safe).join(", ")}.`);
    say("  The container that downloads them can reach only these servers. It gets the package manifests, the lock file and patches, without scripts, and no other file of the project.");
  }
  say("The isolation check calls 1.1.1.1, 8.8.8.8 and example.com for a few seconds from an ordinary container, without project data.");
  if (!takeFlag(args, "--yes") && !(await context.confirm("Continue?"))) return LAB_EXIT.refused;
  // What an interrupted start left behind.
  await stopLab(context, name);
  context.interrupted.lab = name;
  if (plan !== undefined) {
    // A download that does not end leaves no packages, neither in Docker nor in the record.
    context.interrupted.volume = depsVolume(name);
    if (before?.deps !== undefined) { const { deps: _gone, ...rest } = before; store.write(rest); }
  }
  if (missing.lines.length > 0 || plan !== undefined) await fetchParts(context, image, model, missing, plan === undefined ? undefined : { plan, name, memoryBytes: workMemory(engine) });
  context.interrupted.volume = undefined;

  const names = labNames(name);
  const fresh = await docker.createVolume(name, names.work);
  await docker.createVolume(name, names.home);
  if (fresh) {
    store.forget(name);
    context.interrupted.volume = names.work;
    try {
      await importProject(docker, git, image.tag, name, project);
    } catch (error) {
      await docker.raw(["volume", "rm", names.work]);
      throw error;
    }
    context.interrupted.volume = undefined;
    if (project.uncommitted > 0) say(`Uncommitted changes (${project.uncommitted}) are not in the lab: it has the last commit.`);
    if (!project.metaproject && existsSync(path.join(project.root, ".metaproject"))) say("The .metaproject folder is not in git, so the lab has no wiki, memory or graph of this project. Run `keryx init` in the lab if you need them.");
    if (project.submodules) say("Submodules are not in the lab: only the project itself is copied.");
  } else if (before === undefined) {
    throw new LabError(`There is a copy of a project in the Docker volume ${names.work}, and keryx has no record of it. Delete it with \`keryx lab down --name ${name} --delete-work\`, or use another --name.`);
  } else {
    say(`The lab goes on with its copy of the project, made from ${before.base.slice(0, 12)}${before.base === project.head ? "" : ` (the project is at ${project.head.slice(0, 12)} now)`}.`);
  }
  const deps = plan?.manager ?? (fresh ? undefined : before?.deps);
  const state: LabState = {
    schemaVersion: 1, name, project: project.root, base: fresh ? project.head : before!.base,
    ...(fresh || before?.taken === undefined ? {} : { taken: before.taken }),
    ...(deps === undefined ? {} : { deps }),
    model: { id: model.id, sha256: model.sha256, ...(model.parts === undefined ? {} : { files: model.parts.length }), contextTokens: model.contextTokens ?? MIN_CONTEXT }, modelOn,
    cacheMib: promptCacheMib(await memoryLeft(context, modelOn, engine), modelMemory(model)), memoryBytes: modelMemory(model),
  };
  store.write(state);

  try {
    if (plan !== undefined) {
      say("Installing the packages without internet ...");
      const done = await installDeps(docker, image.tag, name, plan.manager, workMemory(engine));
      const log = path.join(store.envDir(name), "install.log");
      if (done.scripts) rmSync(log, { force: true });
      else {
        writeOwnerOnlyFileAtomic(log, done.output);
        say(`The packages are installed, but not their install scripts: one of them failed. Maybe it needs something the lab does not have, such as the internet. ${safe(lastLines(done.output, 8))}`);
        say(`All it said: ${safe(log)}`);
      }
    }
    await docker.createNetwork(name);
    const key = newModelKey(store, name);
    await seedHome(context, image.tag, name, state, key);
    say("Starting the lab without internet ...");
    await startKeryx(context, image.tag, name, engine, deps !== undefined);
    if (modelOn === "host") startRelayProcess(store, name);
    else await startModelContainer(docker, store, { name, model, contextTokens: state.model.contextTokens, cacheMib: state.cacheMib, cpus: engine.cpus, ...(context.deps.engineImage === undefined ? {} : { image: context.deps.engineImage }) });
    await waitForModel(docker, name, 6 * 60_000, () => modelTrouble(context, state));
    say("Checking the isolation and the model ...");
    const report = await runCheck(docker, store, state, image.tag, engine);
    formatReport(report).forEach((line) => say(line));
    if (report.result !== "ok") throw new LabError("The lab did not pass its check and was stopped.", LAB_EXIT.checkFailed);
    if (modelOn === "host") {
      say("Giving the agent a first task ...");
      if (!(await agentTurn(context, state))) say(`The agent did not finish its first task in ${FIRST_TURN_SECONDS / 60} minutes. The lab works, but this model is slow or too weak here; \`keryx lab models\` lists others.`);
    } else {
      // Measured: 15 thousand tokens took six minutes on 4 cores, 24 thousand about ten on a busy server.
      say("On the CPU the first answer in keryx takes minutes: the model reads 15 to 25 thousand tokens before it.");
    }
  } catch (error) {
    await stopLab(context, name);
    throw error;
  }
  store.write({ ...state, checked: true });
  context.interrupted.lab = undefined;
  context.release();
  say();
  say("The lab is ready. Opening keryx shell in it.");
  await openShell(context, state);
  say();
  say(`The lab goes on running. \`keryx lab shell\` opens it again, \`keryx lab changes\` brings the work to the branch lab/${name}, \`keryx lab down\` stops it.`);
  return LAB_EXIT.ok;
}

/** What went wrong with the model, or undefined while it is still starting. */
async function modelTrouble(context: Context, state: LabState): Promise<string | undefined> {
  if (state.modelOn === "host") {
    const log = relayLog(context.store, state.name);
    const read = existsSync(log) ? readConfigFile(log) : undefined;
    const text = read?.ok === true ? read.text : "";
    const end = text.split("\n").find((line) => line.startsWith("keryx lab relay:") && !line.includes(": ready"));
    return end === undefined ? undefined : `${safe(end)}. Log: ${log}. Without the GPU: \`keryx lab up --model-on container\`.`;
  }
  const model = labNames(state.name).model;
  const running = await context.docker.raw(["inspect", "--format", "{{.State.Running}}", model]);
  if (running.stdout.trim() === "true") return undefined;
  const logs = await context.docker.raw(["logs", "--tail", "5", model]);
  return `The model stopped: ${safe(lastLines(logs.stderr, 5))}`;
}

async function pull(context: Context, args: string[]): Promise<number> {
  rejectUnknownFlags(args, ["--file"], "lab pull", { valueFlags: ["--file"] });
  const file = optionValue(args, "--file");
  const ids = args.filter((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--file");
  if ((file === undefined) === (ids.length !== 1) || (file !== undefined && ids.length > 0)) throw new LabError("Usage: keryx lab pull <id> | --file <path.gguf>");
  if (file !== undefined) {
    const full = path.resolve(context.cwd, file);
    const stat = statSync(full, { throwIfNoEntry: false });
    if (stat === undefined || !stat.isFile()) throw new LabError(`There is no file ${full}.`);
    if (readHead(full) !== "GGUF") throw new LabError(`${full} is not a GGUF model.`);
    const sum = await sha256File(full);
    say(`${full}\n  ${gigabytes(stat.size)}, SHA-256 ${sum}`);
    say("keryx does not know this file. Compare the sum with the one its author published.");
    if (!(await context.confirm("Add this model?"))) return LAB_EXIT.refused;
    const added = addLocalModel(context.store, full, sum, stat.size);
    say(`Added as ${added.id}. Use it with \`keryx lab up --model ${added.id} --model-on container\`.`);
    return LAB_EXIT.ok;
  }
  const model = findModel(listModels(context.catalog, context.store), ids[0]!);
  if (model.installed) { say(`${model.id} is already here.`); return LAB_EXIT.ok; }
  await context.docker.engine();
  const image = context.deps.image ?? describeImage();
  const all = await missingParts(context, image, model, "container");
  const missing: Missing = { ...all, engineImage: false, lines: all.lines.filter((line) => !line.startsWith("  llama.cpp")) };
  say("To download:");
  missing.lines.forEach((line) => say(line));
  if (!(await context.confirm("Continue?"))) return LAB_EXIT.refused;
  await fetchParts(context, image, model, missing);
  say(`${model.id} is ready. Use it with \`keryx lab up --model ${model.id}\`.`);
  return LAB_EXIT.ok;
}

function readHead(file: string): string {
  const bytes = Buffer.alloc(4);
  const fd = openSync(file, "r");
  try { readSync(fd, bytes, 0, 4, 0); } finally { closeSync(fd); }
  return bytes.toString("latin1");
}

async function models(context: Context, args: string[]): Promise<number> {
  rejectUnknownFlags(args, ["--json"], "lab models");
  noWords(args, []);
  // Without Docker the list still prints; it only cannot say what fits.
  const engine = await context.docker.engine().catch(() => undefined);
  const budget = engine === undefined ? undefined : Math.max(await memoryLeft(context, "container", engine), hostVariantProblem() === undefined ? await memoryLeft(context, "host", engine) : 0);
  const list = listModels(context.catalog, context.store, budget);
  if (takeFlag(args, "--json")) say(JSON.stringify({ schemaVersion: 1, models: list }, null, 2));
  else list.forEach((model) => say(modelLine(model)));
  return LAB_EXIT.ok;
}

async function shell(context: Context, args: string[]): Promise<number> {
  rejectUnknownFlags(args, ["--name", "--project"], "lab shell", { valueFlags: ["--name", "--project"] });
  noWords(args, ["--name", "--project"]);
  const state = await existingLab(context, args);
  await requireRunning(context, state.name);
  await openShell(context, state);
  return LAB_EXIT.ok;
}

async function check(context: Context, args: string[]): Promise<number> {
  rejectUnknownFlags(args, ["--name", "--project", "--json"], "lab check", { valueFlags: ["--name", "--project"] });
  noWords(args, ["--name", "--project"]);
  const state = await existingLab(context, args);
  const engine = await context.docker.engine();
  await requireRunning(context, state.name);
  const image = context.deps.image ?? describeImage();
  if (!(await hasImage(context.docker, image.tag))) throw new LabError("keryx has changed since this lab started. Run `keryx lab down` and `keryx lab up`.");
  const { docker: _docker, ...report }: LabReport & { docker: string } = await runCheck(context.docker, context.store, state, image.tag, engine);
  if (takeFlag(args, "--json")) say(JSON.stringify(report, null, 2));
  else {
    formatReport(report).forEach((line) => say(line));
    say(report.result === "ok" ? "No problems found." : "Problems found.");
  }
  return report.result === "ok" ? LAB_EXIT.ok : LAB_EXIT.checkFailed;
}

async function changes(context: Context, args: string[]): Promise<number> {
  rejectUnknownFlags(args, ["--name", "--project"], "lab changes", { valueFlags: ["--name", "--project"] });
  noWords(args, ["--name", "--project"]);
  const { docker, git, store } = context;
  const state = await existingLab(context, args);
  await docker.engine();
  const image = await usableImage(context);
  const work = await readWork(docker, image, state.name, state.base, state.taken);
  if (work.elsewhere > 0) say(`The lab has ${work.elsewhere} more commits on other branches or in the stash. Only the branch that is checked out there is taken.`);
  if (work.uncommitted > 0) say(`The lab has uncommitted changes (${work.uncommitted}). Only commits are taken: ask the agent in the lab to commit them, or commit them in \`keryx lab shell\`.`);
  if (work.head === state.base) { say("There are no new commits on the current branch of the lab."); return LAB_EXIT.ok; }
  const branch = `lab/${state.name}`;
  const checked = await takeWork(docker, git, image, state.name, { root: state.project, base: state.base, head: work.head });
  try {
    const summary = await summarizeWork(git, checked, state.base);
    const old = await git.raw(["-C", state.project, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]);
    const oldHead = old.code === 0 ? old.stdout.trim() : undefined;
    if (oldHead === checked.head) { say(`The branch ${branch} already has this work.`); return LAB_EXIT.ok; }
    if (oldHead !== undefined && !(await context.confirm(`The branch ${branch} exists (${oldHead.slice(0, 12)}). Write over it?`))) return LAB_EXIT.refused;
    await landWork(git, state.project, checked, branch, oldHead !== undefined);
    store.write({ ...state, taken: checked.head });
    say(`The work is in the branch ${branch} (${checked.head.slice(0, 12)}): ${summary.files} changed files. Your folder and current branch did not change.`);
    say("An agent wrote this code. Read it before you switch to the branch or run anything in it:");
    say(`  git diff ${state.base.slice(0, 12)}...${branch}`);
    if (summary.runnable.length > 0) {
      say("These files can run by themselves, or are read as settings by your tools:");
      summary.runnable.slice(0, 50).forEach((file) => say(`  ${safe(file)}`));
      if (summary.runnable.length > 50) say(`  and ${summary.runnable.length - 50} more`);
    }
    return LAB_EXIT.ok;
  } finally {
    checked.dispose();
  }
}

/** The image to read the copy with. The current one, or the one the lab was made with when keryx has changed since. */
async function usableImage(context: Context): Promise<string> {
  const image = context.deps.image ?? describeImage();
  if (await hasImage(context.docker, image.tag)) return image.tag;
  const any = (await context.docker.ok(["images", "--quiet", "--filter", "label=dev.keryx.lab.image=1"])).split("\n")[0]?.trim();
  if (any === undefined || any === "") throw new LabError("The keryx image is gone. Run `keryx lab up` once to build it again.");
  return any;
}

async function down(context: Context, args: string[]): Promise<number> {
  rejectUnknownFlags(args, ["--name", "--project", "--delete-work", "--delete-models"], "lab down", { valueFlags: ["--name", "--project"] });
  noWords(args, ["--name", "--project"]);
  const { docker, store } = context;
  const project = await projectDir(context, args);
  const name = labName(args, project);
  let state: LabState | undefined;
  // `down` is how a broken record is cleaned up.
  try { state = store.read(name); } catch (error) { say(safe((error as Error).message)); }
  if (state !== undefined) requireSameProject(args, project, state);
  await docker.engine();
  const names = labNames(name);
  const volumes = (await docker.ok(["volume", "ls", "--quiet", "--filter", `label=dev.keryx.lab=${name}`])).split("\n").map((line) => line.trim()).filter((line) => line !== "");
  const containers = await docker.containers({ name });
  if (state === undefined && volumes.length === 0 && containers.length === 0 && !takeFlag(args, "--delete-models")) {
    const known = store.names();
    throw new LabError(`There is no lab named ${name}.${known.length === 0 ? "" : ` Use --name with one of: ${known.join(", ")}.`}`);
  }
  await stopLab(context, name);
  await docker.raw(["network", "rm", names.network]);
  if (takeFlag(args, "--delete-work") && volumes.length > 0) {
    const lost = state === undefined ? "a copy keryx has no record of" : await untakenWork(context, state);
    const question = lost === undefined ? `Delete the copy of ${safe(state!.project)} in the lab ${name}?` : `The lab ${name} holds work that is not in your project: ${lost}. Delete it for good?`;
    if (!(await context.confirm(question))) return LAB_EXIT.refused;
    await docker.removeContainers(name);
    await docker.ok(["volume", "rm", ...volumes]);
    store.remove(name);
    say(`The lab ${name} and its copy of the project are deleted.`);
  } else {
    say(`The lab ${name} is stopped. Its copy of the project and the models stay.`);
  }
  if (takeFlag(args, "--delete-models")) return await deleteModels(context);
  return LAB_EXIT.ok;
}

async function untakenWork(context: Context, state: LabState): Promise<string | undefined> {
  try {
    const work = await readWork(context.docker, await usableImage(context), state.name, state.base, state.taken);
    const commits = work.head !== state.base && work.head !== state.taken;
    if (!commits && work.uncommitted === 0 && work.elsewhere === 0) return undefined;
    return [commits || work.elsewhere > 0 ? "commits" : undefined, work.uncommitted > 0 ? `${work.uncommitted} uncommitted changes` : undefined].filter((part) => part !== undefined).join(" and ");
  } catch {
    return "its state could not be read";
  }
}

async function deleteModels(context: Context): Promise<number> {
  const { docker, store } = context;
  if ((await docker.containers({ running: true })).length > 0) throw new LabError("Another lab is running and uses a model. Stop it first.");
  const dir = store.dir("models");
  const files = readdirSync(dir).filter((file) => file.endsWith(".gguf"));
  const size = files.reduce((sum, file) => sum + statSync(path.join(dir, file)).size, 0);
  if (files.length === 0) { say("There are no downloaded models."); return LAB_EXIT.ok; }
  if (!(await context.confirm(`Delete ${files.filter((file) => !/-of-\d{5}\.gguf$/.test(file) || file.includes("-00001-of-")).length} downloaded models, ${gigabytes(size)}?`))) return LAB_EXIT.refused;
  for (const part of ["models", "incoming"]) rmSync(store.dir(part), { recursive: true, force: true });
  say("The models are deleted.");
  return LAB_EXIT.ok;
}

/** The two halves of `model-gate`. keryx starts them itself. */
async function gate(): Promise<number> {
  const started = await startGate({ port: MODEL_PORT, host: "0.0.0.0", input: process.stdin, output: process.stdout });
  await started.closed;
  return LAB_EXIT.ok;
}

async function relay(context: Context, args: string[]): Promise<number> {
  rejectUnknownFlags(args, ["--name"], "lab relay", { valueFlags: ["--name"] });
  const state = context.store.read(optionValue(args, "--name") ?? "");
  if (state === undefined || state.modelOn !== "host" || hostVariantProblem() !== undefined) throw new LabError("`keryx lab relay` is started by `keryx lab up` on a Mac.");
  await runRelay(context.store, state, (context.deps.image ?? describeImage()).tag);
  return LAB_EXIT.ok;
}

const OPERATOR_VERBS: Readonly<Record<string, (context: Context, args: string[]) => Promise<number>>> = { up, pull, shell, changes };
/** The way out for the download of `--with-deps`, in its own container. keryx starts it itself. */
async function depsGate(_context: Context, hosts: string[]): Promise<number> {
  await startDepsGate({ hosts, upstream: process.env.HTTPS_PROXY || process.env.https_proxy, onRefused: (place) => console.log(`${REFUSED}${place}`) });
  return await new Promise<never>(() => {});
}

const VERBS: Readonly<Record<string, (context: Context, args: string[]) => Promise<number>>> = { ...OPERATOR_VERBS, models, check, down, relay, gate, "deps-gate": depsGate };

/** Verbs that download or start something. One at a time: a download and a working lab must not overlap. */
const EXCLUSIVE: ReadonlySet<string> = new Set(["up", "pull"]);

/**
 * On Ctrl-C, stop what runs, remove a half-started lab and a half-made copy, and end. Commands the interrupted work would
 * still start never start: `Docker` and `Git` of the command go through `guarded`.
 */
function interruptible(store: LabStore, interrupted: Context["interrupted"], run: Exec): { readonly guarded: Exec; off(): void } {
  let over = false;
  const guarded: Exec = (command, args, options) => over ? new Promise(() => {}) : run(command, args, options).then((result) => over ? new Promise<never>(() => {}) : result);
  const stop = (): void => {
    if (over) return;
    over = true;
    killActive();
    void (async () => {
      const docker = new Docker(run);
      console.error("\nkeryx lab: stopping ...");
      try {
        if (interrupted.lab !== undefined) {
          await stopRelay(store, interrupted.lab);
          // Docker may still finish a start that was asked for just before.
          await docker.removeContainers(interrupted.lab);
          await Bun.sleep(1000);
          await docker.removeContainers(interrupted.lab);
          await docker.raw(["network", "rm", labNames(interrupted.lab).network]);
        }
        await removeDownloads(docker);
        if (interrupted.volume !== undefined) await docker.raw(["volume", "rm", "--force", interrupted.volume]);
      } catch (error) {
        console.error(`keryx lab: ${terminalSafeBlock((error as Error).message).text}`);
      }
      process.exit(130);
    })();
  };
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
  for (const signal of signals) process.on(signal, stop);
  return { guarded, off: () => { for (const signal of signals) process.off(signal, stop); } };
}

/** Run one `keryx lab` command and return its exit code. */
export async function runLab(args: string[], deps: LabDeps = {}): Promise<number> {
  const [verb, ...rest] = args;
  if (verb === undefined || verb === "--help" || verb === "-h" || verb === "help" || rest.includes("--help") || rest.includes("-h")) {
    say(USAGE);
    return verb === undefined ? LAB_EXIT.usage : LAB_EXIT.ok;
  }
  let finish = (): void => {};
  try {
    const run = Object.hasOwn(VERBS, verb) ? VERBS[verb] : undefined;
    if (run === undefined) throw new LabError(`Unknown command \`keryx lab ${safe(verb)}\`.\n${USAGE}`);
    if (Object.hasOwn(OPERATOR_VERBS, verb) || (verb === "down" && rest.some((arg) => arg.startsWith("--delete-")))) {
      const refusal = operatorRefusal(verb, deps.env ?? process.env, deps.isTerminal ?? (process.stdin.isTTY === true && process.stdout.isTTY === true));
      if (refusal !== undefined) throw new LabError(refusal, LAB_EXIT.refused);
    }
    const store = new LabStore(deps.dataDir);
    const interrupted: Context["interrupted"] = {};
    let docker = deps.docker ?? new Docker();
    let git = deps.git ?? new Git();
    if (EXCLUSIVE.has(verb)) {
      const lock = tryAcquireFileLock(path.join(store.dir(), "start.lock"), { breakDeadHolder: true, staleMs: 24 * 60 * 60_000 });
      if (lock === null) throw new LabError("Another `keryx lab up` or `keryx lab pull` is at work. Wait until it ends.");
      const watch = interruptible(store, interrupted, exec);
      if (deps.docker === undefined) docker = new Docker(watch.guarded);
      if (deps.git === undefined) git = new Git(watch.guarded);
      let done = false;
      finish = () => { if (done) return; done = true; watch.off(); lock.release(); };
    }
    const ask = deps.ask ?? ttyAsk;
    const context: Context = {
      docker, git, store, deps, interrupted, ask,
      release: () => finish(),
      catalog: verb === "gate" || verb === "deps-gate" ? [] : parseCatalog(JSON.parse(readFileSync(deps.catalogFile ?? labAsset("models.json"), "utf8"))),
      cwd: deps.cwd ?? process.cwd(),
      confirm: async (question) => /^(y|yes|да)$/iu.test((await ask(`${question} [y/N] `)).trim()),
    };
    return await run(context, rest);
  } catch (error) {
    // Parts of a message can come from inside the lab, so nothing in it may act on the terminal.
    console.error(`keryx lab: ${terminalSafeBlock(error instanceof Error ? error.message : String(error)).text}`);
    return error instanceof LabError ? error.exitCode : LAB_EXIT.usage;
  } finally {
    finish();
  }
}

export async function labCommand(args: string[]): Promise<void> {
  process.exitCode = await runLab(args);
}

// `bun run test:lab`: the whole life of `keryx lab` in the real Docker of this computer, with a stand-in for the model
// server. Everything it makes is named `keryx-lab-smoke…` and removed at the end. Needs `bun run build` first.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { runLab, type LabDeps } from "../src/commands/lab";
import { DEPS_ENV, OFFLINE_ENV, depsMount, depsVolume, installDeps, planDeps, pullDeps, type Manager } from "../src/lab/deps";
import { Docker, exec, labNames } from "../src/lab/docker";
import { gateArgs } from "../src/lab/engine";
import { buildImage, describeImage, hasImage } from "../src/lab/image";
import { startRelay } from "../src/lab/mux";
import { Git, importProject, readProject } from "../src/lab/project";
import { LabStore } from "../src/lab/state";

const ONE = "smoke-one";
const TWO = "smoke-two";
const GATE = "smoke-gate";
const DEPS: readonly Manager[] = ["npm", "pnpm", "bun"];
const ENGINE = "keryx-lab-smoke-engine:latest";

/** Answers like `llama-server`: health without a key, one right tool call with it. */
const STAND_IN = `
import { readFileSync } from "node:fs";
const key = readFileSync(process.argv[process.argv.indexOf("--api-key-file") + 1], "utf8");
Bun.serve({ port: 8080, hostname: "0.0.0.0", fetch(request) {
  if (new URL(request.url).pathname === "/health") return new Response("ok");
  if (request.headers.get("authorization") !== "Bearer " + key) return new Response("no", { status: 401 });
  return Response.json({ choices: [{ message: { tool_calls: [{ function: { name: "lab_echo", arguments: '{"word":"keryx"}' } }] } }], timings: { predicted_per_second: 10 } });
} });
`;

/** One small package, and a script of the project that must run inside and never in the container with internet. */
const INTEGRITY = "sha512-41Cifkg6e8TylSpdtTpeLVMqvSBEVzTttHvERD741+pnZ8ANv0004MRL43QKPDlK9cGvNp6NZWZUBlbGXYxxng==";
const MANIFEST = JSON.stringify({
  name: "packages", version: "1.0.0", dependencies: { "is-number": "7.0.0" },
  scripts: { postinstall: "cp /bin/true /tmp/own && /tmp/own && node -e \"fs.writeFileSync('node_modules/ran',String(fs.existsSync('a.txt')))\"" },
});
const LOCK: Readonly<Record<Manager, readonly [string, string]>> = {
  npm: ["package-lock.json", JSON.stringify({
    name: "packages", version: "1.0.0", lockfileVersion: 3, requires: true,
    packages: {
      "": { name: "packages", version: "1.0.0", hasInstallScript: true, dependencies: { "is-number": "7.0.0" } },
      "node_modules/is-number": { version: "7.0.0", resolved: "https://registry.npmjs.org/is-number/-/is-number-7.0.0.tgz", integrity: INTEGRITY },
    },
  })],
  pnpm: ["pnpm-lock.yaml", `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      is-number:
        specifier: 7.0.0
        version: 7.0.0

packages:

  is-number@7.0.0:
    resolution: {integrity: ${INTEGRITY}}
    engines: {node: '>=0.12.0'}

snapshots:

  is-number@7.0.0: {}
`],
  bun: ["bun.lock", `{
  "lockfileVersion": 1,
  "workspaces": { "": { "name": "packages", "dependencies": { "is-number": "7.0.0", }, }, },
  "packages": { "is-number": ["is-number@7.0.0", "", {}, "${INTEGRITY}"], }
}
`],
};
const USE = "require('is-number')(3) && console.log('works', fs.readFileSync('node_modules/ran', 'utf8'))";

let failures = 0;
function expect(what: string, good: boolean, seen?: unknown): void {
  if (!good) failures += 1;
  console.log(`${good ? "ok  " : "FAIL"} ${what}${good || seen === undefined ? "" : `: ${JSON.stringify(seen)}`}`);
}

const docker = new Docker();
const scratch = mkdtempSync(path.join(tmpdir(), "keryx-lab-smoke-"));
const git = async (...args: string[]): Promise<string> => {
  const out = await exec("git", ["-C", project, "-c", "user.name=smoke", "-c", "user.email=smoke@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args]);
  if (out.code !== 0) throw new Error(out.stderr);
  return out.stdout.trim();
};
const project = path.join(scratch, "project");
const inside = (name: string, ...command: string[]) => docker.raw(["exec", labNames(name).keryx, ...command]);

async function main(): Promise<void> {
  const image = describeImage();
  if (!(await hasImage(docker, image.tag))) await buildImage(docker, image);
  const context = path.join(scratch, "engine");
  mkdirSync(context);
  writeFileSync(path.join(context, "stand-in.ts"), STAND_IN);
  writeFileSync(path.join(context, "Dockerfile"), `FROM ${image.tag}\nCOPY stand-in.ts /stand-in.ts\nENTRYPOINT ["bun", "--no-env-file", "/stand-in.ts"]\n`);
  await docker.ok(["build", "--quiet", "--tag", ENGINE, context]);

  mkdirSync(project);
  await git("init", "-q", "-b", "main");
  writeFileSync(path.join(project, "a.txt"), "one\n");
  writeFileSync(path.join(project, ".gitignore"), ".env\n");
  writeFileSync(path.join(project, "package.json"), MANIFEST);
  writeFileSync(path.join(project, LOCK.npm[0]), LOCK.npm[1]);
  await git("add", ".");
  await git("commit", "-qm", "base");
  writeFileSync(path.join(project, ".env"), "SECRET=1\n");
  writeFileSync(path.join(project, "draft.txt"), "not committed\n");

  const dataDir = path.join(scratch, "data");
  const model = "GGUF stand-in";
  const sha256 = createHash("sha256").update(model).digest("hex");
  writeFileSync(new LabStore(dataDir).modelFile(sha256), model);
  const catalogFile = path.join(scratch, "models.json");
  writeFileSync(catalogFile, JSON.stringify({ schemaVersion: 1, models: [{ id: "stand-in", source: "catalog", url: "https://example.com/v1/m.gguf", revision: "v1", sizeBytes: model.length, sha256, license: "none", memoryBytes: 300_000_000, contextTokens: 32768 }] }));
  const deps: LabDeps = { cwd: project, dataDir, catalogFile, engineImage: ENGINE, env: {}, isTerminal: true, ask: async () => "y" };
  const lab = (...args: string[]): Promise<number> => runLab(args, deps);

  expect("an agent cannot start a lab", (await runLab(["up", "--yes"], { ...deps, env: { KERYX_TOOL_CALL: "1" } })) === 3);
  expect("a pipe cannot start a lab", (await runLab(["up", "--yes"], { ...deps, isTerminal: false })) === 3);
  expect("lab up", (await lab("up", "--yes", "--model-on", "container", "--with-deps", "--name", ONE)) === 0);

  const files = (await inside(ONE, "ls", "-A")).stdout.split("\n").filter((line) => line !== "");
  expect("only committed files are inside", files.includes("a.txt") && !files.includes(".env") && !files.includes("draft.txt"), files);
  expect("the copy has no remote", (await inside(ONE, "git", "remote")).stdout === "");
  expect("keryx does not run as root", (await inside(ONE, "id", "-u")).stdout.trim() === "10001");
  expect("the system is read-only", (await inside(ONE, "touch", "/opt/keryx/x")).code !== 0);
  const used = await inside(ONE, "node", "-e", USE);
  expect("the packages of the project work", used.stdout.trim() === "works true", used);
  expect("the packages are not work to bring back", (await inside(ONE, "git", "status", "--porcelain")).stdout === "");
  expect("a program in /tmp can start", (await inside(ONE, "sh", "-c", "cp /bin/true /tmp/own && /tmp/own")).code === 0);
  expect("no proxy variable has a value", !/^(https?|all)_proxy=./im.test((await inside(ONE, "env")).stdout));
  expect("no port is published", (await docker.ok(["ps", "--filter", `label=dev.keryx.lab=${ONE}`, "--format", "{{.Ports}}"])).includes("->") === false);

  expect("a second lab", (await lab("up", "--yes", "--model-on", "container", "--name", TWO)) === 0);
  const address = (await docker.ok(["inspect", "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}", labNames(ONE).model])).trim();
  const across = await inside(TWO, "/opt/keryx-lab/probe.sh", "neighbour", "tcp", address, "8080");
  expect("one lab cannot reach another", across.stdout.trim() === "neighbour blocked", across.stdout);

  await docker.ok(["network", "connect", "bridge", labNames(TWO).keryx]);
  expect("the check notices an opened network", (await lab("check", "--name", TWO)) === 1);
  expect("the closed lab still passes", (await lab("check", "--name", ONE)) === 0);

  await inside(ONE, "sh", "-c", "echo two > a.txt && git commit -qam work");
  expect("lab changes", (await lab("changes", "--name", ONE)) === 0);
  expect("the work is in its branch", (await git("show", `lab/${ONE}:a.txt`)) === "two");
  expect("the folder did not change", (await git("show", "HEAD:a.txt")) === "one" && (await git("branch", "--show-current")) === "main");

  await gate(image.tag);

  for (const name of [ONE, TWO]) expect(`lab down ${name}`, (await lab("down", "--name", name, "--delete-work")) === 0);
  const left = await docker.ok(["volume", "ls", "--quiet", "--filter", "label=dev.keryx.lab"]);
  expect("nothing is left", !left.includes("smoke") && (await docker.containers({ name: ONE })).length === 0, left);

  // Side by side: each has its own project and volumes.
  await Promise.all(DEPS.filter((one) => one !== "npm").map(async (manager) => packages(image.tag, manager)));
}

/** The two steps of `--with-deps` for one package manager. */
async function packages(image: string, manager: Manager): Promise<void> {
  const name = `smoke-${manager}`;
  const root = path.join(scratch, manager);
  mkdirSync(root);
  const [lock, text] = LOCK[manager];
  for (const [file, body] of [["a.txt", "one\n"], ["package.json", MANIFEST], [lock, text]] as const) writeFileSync(path.join(root, file), body);
  for (const args of [["init", "-q", "-b", "main"], ["add", "."], ["commit", "-qm", "base"]]) await git("-C", root, ...args);
  const own = new Git();
  const found = await readProject(own, root);
  const plan = await planDeps(own, root, found.head);
  await docker.createVolume(name, labNames(name).work);
  await importProject(docker, own, image, name, found);
  await pullDeps(docker, image, name, plan, 2e9);
  const done = await installDeps(docker, image, name, manager, 2e9);
  const used = await docker.raw(["run", "--rm", "--network", "none", "-v", `${labNames(name).work}:/work`, ...depsMount(name), ...DEPS_ENV, ...OFFLINE_ENV, "-w", "/work/project", image, "node", "-e", USE]);
  expect(`packages with ${manager}`, done.scripts && used.stdout.trim() === "works true", { done, used });
}

/** `model-gate`, as on a Mac: from the closed network to one port of this computer, and to no other. */
async function gate(image: string): Promise<void> {
  const server = net.createServer((socket) => socket.once("data", (chunk) => socket.end(`answer to ${String(chunk)}`)));
  const other = net.createServer((socket) => socket.end("no"));
  await Promise.all([server, other].map((one) => new Promise<void>((done) => one.listen(0, "127.0.0.1", done))));
  const port = (one: net.Server): number => (one.address() as net.AddressInfo).port;
  await docker.createNetwork(GATE);
  const child = spawn("docker", gateArgs(GATE, image), { stdio: ["pipe", "pipe", "inherit"] });
  const relay = startRelay({ port: port(server), input: child.stdout, output: child.stdin, onEnd: () => {} });
  const client = (script: string) => docker.raw(["run", "--rm", "--network", labNames(GATE).network, image, "bash", "-c", script]);
  const asked = await client("for i in $(seq 50); do (exec 3<>/dev/tcp/model/8080) 2>/dev/null && break; sleep 0.2; done; for i in 1 2 3 4 5 6; do (exec 3<>/dev/tcp/model/8080; printf q$i >&3; cat <&3; echo) & done; wait");
  expect("model-gate carries requests side by side", [1, 2, 3, 4, 5, 6].every((i) => asked.stdout.includes(`answer to q${i}`)), asked);
  const closed = await client(`/opt/keryx-lab/probe.sh a tcp model ${port(other)} b tcp model 22`);
  expect("model-gate offers no other port", !closed.stdout.includes("connected"), closed.stdout);
  const out = await docker.raw(["exec", labNames(GATE).model, "/opt/keryx-lab/probe.sh", "out", "tcp", "1.1.1.1", "443"]);
  expect("model-gate has no way out", out.stdout.trim() === "out blocked", out.stdout);
  relay.close();
  child.kill("SIGKILL");
  server.close();
  other.close();
}

try {
  await main();
} catch (error) {
  failures += 1;
  console.error(error);
} finally {
  for (const name of [ONE, TWO, GATE, ...DEPS.map((one) => `smoke-${one}`)]) {
    await docker.removeContainers(name);
    const names = labNames(name);
    await docker.raw(["network", "rm", names.network]);
    await docker.raw(["volume", "rm", names.work, names.home, depsVolume(name)]);
  }
  await docker.raw(["image", "rm", ENGINE]);
  rmSync(scratch, { recursive: true, force: true });
}
console.log(failures === 0 ? "keryx lab works in this Docker." : `${failures} failed.`);
process.exit(failures === 0 ? 0 : 1);

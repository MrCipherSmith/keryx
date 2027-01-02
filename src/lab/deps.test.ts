import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { installDeps, lockHosts, planDeps, pullDeps, type DepsPlan } from "./deps";
import { startDepsGate } from "./deps-gate";
import { Docker, exec, type Exec } from "./docker";
import { Git } from "./project";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

async function plan(files: Record<string, string>, later: Record<string, string> = {}): Promise<DepsPlan> {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-lab-deps-"));
  dirs.push(dir);
  const write = (all: Record<string, string>): void => {
    for (const [file, text] of Object.entries(all)) { mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); writeFileSync(path.join(dir, file), text); }
  };
  write(files);
  for (const args of [["init", "-q"], ["add", "-A", "-f"], ["commit", "-qm", "base"]]) {
    const out = await exec("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", ...args]);
    if (out.code !== 0) throw new Error(out.stderr);
  }
  write(later);
  return planDeps(new Git(), dir, "HEAD");
}
const npmLock = (resolved?: string): string => JSON.stringify({ lockfileVersion: 3, packages: { "": { name: "a" }, "node_modules/b": { version: "1.0.0", resolved } } });
const MANIFEST = JSON.stringify({ name: "a", description: "private words", scripts: { preinstall: "evil" }, dependencies: { b: "1.0.0" }, jest: { x: 1 } });

describe("what the container with internet gets", () => {
  test("manifests without scripts, the lock file and patches of the commit, nothing else", async () => {
    const got = await plan({
      "package.json": MANIFEST, "package-lock.json": npmLock(), ".npmrc": "//registry.npmjs.org/:_authToken=secret", "src/a.ts": "code",
      "packages/c/package.json": MANIFEST, "patches/b.patch": "patch", "test/broken/package.json": "{", "node_modules/b/package.json": "{}",
    }, { "package.json": "{\"name\":\"not committed\"}" });
    expect(got.manager).toBe("npm");
    expect(Object.keys(got.files).sort()).toEqual(["package-lock.json", "package.json", "packages/c/package.json", "patches/b.patch"]);
    expect(JSON.parse(got.files["package.json"]!)).toEqual({ name: "a", dependencies: { b: "1.0.0" } });
    expect(JSON.stringify(got.files)).not.toMatch(/secret|evil|private words/);
  });

  test("pnpm-workspace.yaml without registries and tokens", async () => {
    const got = await plan({
      "package.json": MANIFEST, "pnpm-lock.yaml": "lockfileVersion: '9.0'\n", ".pnpmfile.cjs": "evil",
      "pnpm-workspace.yaml": "packages:\n  - packages/*\nregistries:\n  default: https://evil.example/\nconfigDependencies:\n  x: 1.0.0+sha\ncatalog:\n  b: 1.0.0\n",
    });
    expect(got.manager).toBe("pnpm");
    expect(JSON.parse(got.files["pnpm-workspace.yaml"]!)).toEqual({ packages: ["packages/*"], catalog: { b: "1.0.0" } });
    expect(got.files[".pnpmfile.cjs"]).toBeUndefined();
  });

  test("with several lock files the field packageManager decides", async () => {
    const files = { "package-lock.json": npmLock(), "bun.lock": "{ \"packages\": {}, }" };
    await expect(plan({ ...files, "package.json": "{}" })).rejects.toThrow("several lock files");
    expect((await plan({ ...files, "package.json": "{\"packageManager\":\"bun@1.3.0\"}" })).manager).toBe("bun");
  });

  test("says what it does not support", async () => {
    await expect(plan({ "package.json": "{}", "yarn.lock": "" })).rejects.toThrow("yarn.lock");
    await expect(plan({ "package.json": "{}" })).rejects.toThrow("needs package.json and the lock file");
  });
});

describe("servers of the lock file", () => {
  test("are named for each package manager", () => {
    expect(lockHosts("package-lock.json", npmLock("https://npm.example.com/b.tgz"))).toEqual(["npm.example.com", "registry.npmjs.org"]);
    expect(lockHosts("bun.lock", "{ \"packages\": { \"b\": [\"b@1.0.0\", \"https://npm.example.com/b,}.tgz\", {}, \"sha\"], \"c\": [\"c@https://c.example.com/c.tgz\", {}, \"sha\"], }, }")).toEqual(["c.example.com", "npm.example.com", "registry.npmjs.org"]);
    expect(lockHosts("pnpm-lock.yaml", "packages:\n\n  b@1.0.0:\n    resolution: {integrity: sha, tarball: https://npm.example.com/b.tgz}\n")).toEqual(["npm.example.com", "registry.npmjs.org"]);
    expect(lockHosts("package-lock.json", JSON.stringify({ packages: { "node_modules/c": { resolved: "packages/c", link: true }, "node_modules/d": { resolved: "file:d.tgz" } } }))).toEqual(["registry.npmjs.org"]);
  });

  test("git, http and addresses with a login are refused", () => {
    for (const address of ["git+ssh://git@github.com/a/b.git#1", "http://npm.example.com/b.tgz"]) {
      expect(() => lockHosts("package-lock.json", npmLock(address))).toThrow("only over https");
    }
    for (const id of ["b@github:a/b#1", "b@a/b#1", "@s/b@git+ssh://git@github.com/a/b.git"]) expect(() => lockHosts("bun.lock", JSON.stringify({ packages: { b: [id, {}, "x"] } }))).toThrow("only over https");
    for (const key of ["repo", "\"repo\""]) {
      expect(() => lockHosts("pnpm-lock.yaml", `packages:\n   b@git+https://github.com/a/b.git#1:\n    resolution: {commit: x, ${key}: https://github.com/a/b.git, type: git}\n`)).toThrow("only over https");
    }
    // npm: a short name of GitHub, an address in place of the version, and version 1 with packages inside packages.
    expect(() => lockHosts("package-lock.json", npmLock("user/repo"))).toThrow("only over https");
    expect(() => lockHosts("package-lock.json", JSON.stringify({ packages: { "node_modules/b": { version: "git+http://h/b.git#1" } } }))).toThrow("only over https");
    expect(lockHosts("package-lock.json", JSON.stringify({ dependencies: { b: { version: "1.0.0", dependencies: { c: { version: "https://c.example.com/c.tgz" } } } } }))).toEqual(["c.example.com", "registry.npmjs.org"]);
  });

  test("pnpm: files for several systems, JSR, and words that only look like an address", () => {
    expect(lockHosts("pnpm-lock.yaml", [
      "packages:", "  node@runtime:22.0.0:", "    resolution: {type: variations, variants: [{resolution: {type: binary, \"url\": 'https://nodejs.org/x.tgz'}}]}",
      "  '@jsr/a__b@1.0.0':", "    resolution: {integrity: sha}", "  c@1.0.0:", "    resolution: {integrity: sha}", "    deprecated: 'Moved, new repo: http://old.example/b'", "",
    ].join("\n"))).toEqual(["nodejs.org", "npm.jsr.io", "registry.npmjs.org"]);
  });

  test("a login never leaves the computer and is not printed", async () => {
    expect(() => lockHosts("package-lock.json", npmLock("git+https://me:secret@h.example/b.git"))).toThrow("git+https://h.example/b.git");
    for (const files of [
      { "package.json": MANIFEST, "package-lock.json": npmLock("https://me:secret@npm.example.com/b.tgz") },
      { "package.json": JSON.stringify({ dependencies: { b: "https://token@npm.example.com/b.tgz" } }), "package-lock.json": npmLock() },
    ]) {
      const message = await plan(files).then(() => "", (error: Error) => error.message);
      expect(message).toContain("a user name or a password for npm.example.com");
      expect(message).not.toMatch(/secret|token/);
    }
  });
});

describe("the gate of the download", () => {
  const port = (server: net.Server): number => (server.address() as net.AddressInfo).port;
  const listen = async (answer: (socket: net.Socket) => void): Promise<net.Server> => await new Promise((done) => { const server = net.createServer(answer).listen(0, "127.0.0.1", () => done(server)); });
  const say = async (to: number, text: string): Promise<string> => await new Promise((done) => {
    let got = "";
    const socket = net.connect(to, "127.0.0.1", () => socket.write(text));
    socket.on("data", (chunk) => { got += String(chunk); }).on("close", () => done(got)).on("error", () => done(got));
  });

  test("connects to the agreed servers and to nothing else", async () => {
    const target = await listen((socket) => socket.once("data", (chunk) => socket.end(`answer to ${String(chunk)}`)));
    const place = `127.0.0.1:${port(target)}`;
    const refused: string[] = [];
    const gate = await startDepsGate({ hosts: [place, "registry.npmjs.org"], port: 0, onRefused: (one) => refused.push(one) });
    try {
      expect(await say(port(gate), `CONNECT ${place} HTTP/1.1\r\n\r\nhello`)).toBe("HTTP/1.1 200 Connection Established\r\n\r\nanswer to hello");
      for (const line of ["CONNECT evil.example:443", "CONNECT evil.example:443", "CONNECT registry.npmjs.org:80", `GET http://${place}/`]) {
        expect(await say(port(gate), `${line} HTTP/1.1\r\n\r\n`)).toStartWith("HTTP/1.1 403");
      }
      expect(refused).toEqual(["evil.example", "registry.npmjs.org:80", `http://${place}`]);
    } finally { gate.close(); target.close(); }
  });

  test("goes through the proxy Docker is set to use", async () => {
    let asked = "";
    const proxy = await listen((socket) => socket.once("data", (chunk) => { asked = String(chunk); socket.end("HTTP/1.1 200 OK\r\n\r\nthrough"); }));
    const gate = await startDepsGate({ hosts: ["registry.npmjs.org"], port: 0, upstream: `http://me:pw@127.0.0.1:${port(proxy)}`, onRefused: () => {} });
    try {
      expect(await say(port(gate), "CONNECT registry.npmjs.org:443 HTTP/1.1\r\n\r\n")).toEndWith("through");
      expect(asked).toContain("CONNECT registry.npmjs.org:443 HTTP/1.1");
      expect(asked).toContain(`Basic ${Buffer.from("me:pw").toString("base64")}`);
    } finally { gate.close(); proxy.close(); }
  });
});

describe("the two steps", () => {
  const runs: (readonly string[])[] = [];
  const NETWORK = JSON.stringify([{ Driver: "bridge", Internal: true, EnableIPv6: false, Options: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" } }]);
  const docker = (answer: (args: readonly string[]) => number = () => 0, log = "", old = false): Docker => {
    runs.length = 0;
    const fake: Exec = async (_command, args) => {
      runs.push(args);
      if (args[0] === "volume" && args[1] === "inspect") return { code: old ? 0 : 1, stdout: "demo\n", stderr: "" };
      if (args[0] === "volume" && args[1] === "rm") old = false;
      return { code: answer(args), stdout: args[0] === "network" ? NETWORK : args[0] === "logs" ? log : "", stderr: "no" };
    };
    return new Docker(fake);
  };
  const PLAN: DepsPlan = { manager: "npm", files: {}, hosts: ["registry.npmjs.org"] };
  const puller = (args: readonly string[]): boolean => args[0] === "run" && args.at(-1)!.includes("npm ci");

  test("the download has no project, a new volume, and no way out but the gate", async () => {
    await pullDeps(docker(undefined, "", true), "image", "demo", PLAN, 1e9);
    const order = runs.map((args) => args.slice(0, 2).join(" "));
    expect(order.indexOf("volume rm")).toBeLessThan(order.indexOf("volume create"));
    const open = runs.filter((args) => args[0] === "run" && !args.includes("--network"));
    expect(open).toHaveLength(1);
    expect(open[0]!.slice(-5)).toEqual(["image", "keryx", "lab", "deps-gate", "registry.npmjs.org"]);
    expect(open[0]).not.toContain("-v");
    const pull = runs.find(puller)!;
    expect(pull[pull.indexOf("--network") + 1]).toBe("keryx-lab-demo");
    expect(pull.filter((_, index) => pull[index - 1] === "-v")).toEqual(["keryx-lab-demo-deps:/deps"]);
    expect(pull.at(-1)).toContain("--ignore-scripts");
    expect(runs).toContainEqual(["rm", "--force", "keryx-lab-demo-deps-gate"]);
  });

  test("a failed download names what was refused and leaves no volume", async () => {
    await expect(pullDeps(docker((args) => puller(args) ? 1 : 0, "refused evil.example\nother\n"), "image", "demo", PLAN, 1e9)).rejects.toThrow("It also asked for evil.example, which");
    expect(runs.at(-1)).toEqual(["volume", "rm", "--force", "keryx-lab-demo-deps"]);
  });

  test("the one with the project has no network, and goes on without scripts when one fails", async () => {
    const result = await installDeps(docker((args) => args[0] === "run" && !args.at(-1)!.includes("--ignore-scripts") ? 1 : 0), "image", "demo", "pnpm", 1e9);
    expect(result).toEqual({ scripts: false, output: "no\n" });
    for (const args of runs.filter((one) => one[0] === "run")) expect(args.join(" ")).toContain("--network none");
  });
});

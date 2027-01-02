import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { installDeps, lockHosts, planDeps, pullDeps, type DepsPlan } from "./deps";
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
    expect(() => lockHosts("bun.lock", "{\"packages\":{\"b\":[\"b@github:a/b#1\",{},\"x\"]}}")).toThrow("only over https");
    expect(() => lockHosts("pnpm-lock.yaml", "packages:\n\n  b@git+https://github.com/a/b.git#1:\n    resolution: {commit: x, repo: git@github.com:a/b.git, type: git}\n")).toThrow("only over https");
    const login = (): string[] => lockHosts("package-lock.json", npmLock("https://me:secret@npm.example.com/b.tgz"));
    expect(login).toThrow("user name or a password");
    expect(login).not.toThrow("secret");
  });
});

describe("the two steps", () => {
  const runs: (readonly string[])[] = [];
  const docker = (answer: (args: readonly string[]) => number = () => 0): Docker => {
    runs.length = 0;
    const fake: Exec = async (_command, args) => {
      runs.push(args);
      if (args[0] === "volume" && args[1] === "inspect") return { code: 1, stdout: "", stderr: "" };
      return { code: answer(args), stdout: "", stderr: "no" };
    };
    return new Docker(fake);
  };

  test("the one with internet has no project and a new volume", async () => {
    await pullDeps(docker(), "image", "demo", { manager: "npm", files: {}, hosts: [] }, 1e9);
    const order = runs.map((args) => args.slice(0, 2).join(" "));
    expect(order.indexOf("volume rm")).toBeLessThan(order.indexOf("volume create"));
    const open = runs.filter((args) => args[0] === "run" && !args.join(" ").includes("--network none"));
    expect(open).toHaveLength(1);
    expect(open[0]!.filter((_, index) => open[0]![index - 1] === "-v")).toEqual(["keryx-lab-demo-deps:/deps"]);
    expect(open[0]!.at(-1)).toContain("--ignore-scripts");
  });

  test("the one with the project has no network, and goes on without scripts when one fails", async () => {
    const result = await installDeps(docker((args) => args[0] === "run" && !args.at(-1)!.includes("--ignore-scripts") ? 1 : 0), "image", "demo", "pnpm", 1e9);
    expect(result).toEqual({ scripts: false, detail: "no" });
    for (const args of runs.filter((one) => one[0] === "run")) expect(args.join(" ")).toContain("--network none");
  });
});

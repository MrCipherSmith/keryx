import { expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const cli = path.resolve(import.meta.dir, "../cli.ts");

test("sync --plan-json describes a missing baseline without creating metadata", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "keryx-sync-plan-"));
  try {
    const git = (args: string[]) => Bun.spawnSync(["git", ...args], { cwd, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" } });
    expect(git(["init", "--template=", "-q"]).exitCode).toBe(0);
    expect(git(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.test", "commit", "--allow-empty", "-qm", "fixture"]).exitCode).toBe(0);
    const result = Bun.spawnSync([process.execPath, cli, "sync", "--plan-json"], { cwd });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toMatchObject({
      schemaVersion: 1, status: "planned", layers: [
        { module: "gdgraph", action: "build", reason: "no-baseline" },
        { module: "gdwiki", action: "build", reason: "no-baseline" },
        { module: "memory", action: "build", reason: "no-baseline" },
      ],
    });
    expect(await readdir(cwd)).toEqual([".git"]);
    const refused = Bun.spawnSync([process.execPath, cli, "sync", "--plan-json", "--apply"], { cwd });
    expect(refused.exitCode).toBe(1);
    expect(await readdir(cwd)).toEqual([".git"]);
    const applied = Bun.spawnSync([process.execPath, cli, "sync", "--apply", "--desktop-result"], { cwd });
    expect(applied.exitCode).toBe(0);
    const marker = "KERYX_SYNC_RESULT ";
    const line = applied.stdout.toString().split("\n").find((item) => item.startsWith(marker));
    expect(line).toBeDefined();
    expect(JSON.parse(line?.slice(marker.length) ?? "null")).toMatchObject({ schemaVersion: 1, layers: { gdgraph: "built", gdwiki: "built", memory: "built" } });
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

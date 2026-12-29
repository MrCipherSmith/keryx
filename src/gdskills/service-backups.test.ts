import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installBundledRules } from "./install";
import { openServiceBackups, SERVICE_BACKUPS, SERVICE_FILES_RECORD } from "./service-backups";
import { writeRoutingEntrypointPair } from "../lib/routing-entrypoint";

let root: string;
const at = (...parts: string[]): string => path.join(root, ...parts);
const file = (rel: string): string => at(".metaproject", rel);

async function publish(rel: string, content: string): Promise<string[]> {
  const session = await openServiceBackups(root);
  await session.write(file(rel), content);
  return session.finish();
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-service-backups-"));
  await mkdir(at(".metaproject"));
});
afterEach(() => rm(root, { recursive: true, force: true }));

test("an edited file is saved, replaced and reported; an unedited older version is only replaced", async () => {
  expect(await publish("modules/x.md", "v1\n")).toEqual([]);
  expect(await publish("modules/x.md", "v2\n")).toEqual([]);
  expect(existsSync(at(SERVICE_BACKUPS))).toBe(false);

  await writeFile(file("modules/x.md"), "v2\nmine\n");
  const warnings = await publish("modules/x.md", "v3\n");

  expect(await readFile(file("modules/x.md"), "utf8")).toBe("v3\n");
  expect(await readFile(at(SERVICE_BACKUPS, "modules/x.md"), "utf8")).toBe("v2\nmine\n");
  expect(await readFile(at(SERVICE_BACKUPS, ".gitignore"), "utf8")).toBe("*\n");
  expect(warnings).toEqual([
    "modules/x.md differed from every version keryx installed there and was replaced by keryx's copy; your version is saved at "
      + ".metaproject/data/service-backups/modules/x.md — keep project additions in .metaproject/rules/project/ or in a project skill of your own under "
      + ".metaproject/project-skills/<module>/<name>/, which `keryx update` does not rewrite",
  ]);

  await writeFile(file("modules/x.md"), "again\n");
  await publish("modules/x.md", "v3\n");
  expect(await readFile(at(SERVICE_BACKUPS, "modules/x.md.1"), "utf8")).toBe("again\n");
});

test("without a record the differing files are saved under one line that does not call them edited", async () => {
  await mkdir(file("modules"));
  await writeFile(file("modules/a.md"), "old a\n");
  await writeFile(file("modules/b.md"), "old b\n");
  const session = await openServiceBackups(root);
  await session.write(file("modules/a.md"), "new a\n");
  await session.write(file("modules/b.md"), "new b\n");
  const warnings = await session.finish();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toStartWith("2 service files under .metaproject differ from this keryx version's copies and were replaced (there is no record yet");
  expect(await readFile(at(SERVICE_BACKUPS, "modules/b.md"), "utf8")).toBe("old b\n");
});

test("a file that cannot be saved is left as it is, and is reported again on the next run", async () => {
  await publish("modules/x.md", "v1\n");
  await writeFile(file("modules/x.md"), "mine\n");
  await mkdir(file("data"), { recursive: true });
  await writeFile(at(SERVICE_BACKUPS), "in the way\n");
  for (let run = 0; run < 2; run += 1) {
    const warnings = await publish("modules/x.md", "v2\n");
    expect(warnings[0]).toStartWith("modules/x.md was not updated: it differs from every version keryx installed there, and saving it to");
    expect(await readFile(file("modules/x.md"), "utf8")).toBe("mine\n");
  }
});

test("a file behind a symlink out of the project is not copied into it", async () => {
  const outside = await mkdtemp(path.join(tmpdir(), "keryx-outside-"));
  try {
    await writeFile(path.join(outside, "x.md"), "outside\n");
    await symlink(outside, file("modules"));
    const session = await openServiceBackups(root);
    await expect(session.write(file("modules/x.md"), "new\n")).rejects.toThrow();
    expect(existsSync(at(SERVICE_BACKUPS))).toBe(false);
    expect(await readFile(path.join(outside, "x.md"), "utf8")).toBe("outside\n");
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

test("an edit in each rule layer is saved and points at its project slot", async () => {
  await installBundledRules(file(""));
  const edited = ["core/error-handling.mdc", "activity/implement.mdc"];
  for (const rule of edited) await writeFile(file(`rules/${rule}`), "mine\n");
  const { warning } = await installBundledRules(file(""));
  for (const rule of edited) {
    expect(await readFile(at(SERVICE_BACKUPS, "rules", rule), "utf8")).toBe("mine\n");
    expect(await readFile(file(`rules/${rule}`), "utf8")).not.toBe("mine\n");
    expect(warning).toContain(`carry your edits into rules/project/${rule}, which keryx reads in place of its own copy`);
  }
  await writeFile(file("rules/process/agent-conduct.mdc"), "mine\n");
  const conduct = (await installBundledRules(file(""))).warning;
  expect(conduct).toContain("rules/process/agent-conduct.mdc differed");
  expect(conduct).not.toContain("rules/project/process/agent-conduct.mdc");
});

test("the router: an edit is saved, and a version the journal accounts for is not", async () => {
  const options = {
    enableGdgraph: true, enableGdctx: true, enableGdwiki: true, enableGdskills: true, enableHealth: true, enableTesting: true,
    enableMemory: true, enableTasks: true, enableSecurity: true, enableMcp: false, ruleSources: [], hasDistilledEntrypoints: false,
  };
  await writeRoutingEntrypointPair(file(""), options);
  // As after an upgrade from a keryx that kept no record of service files.
  await rm(at(SERVICE_FILES_RECORD));
  await writeRoutingEntrypointPair(file(""), { ...options, enableSecurity: false });
  expect(existsSync(at(SERVICE_BACKUPS))).toBe(false);

  await writeFile(file("index.md"), "mine\n");
  const notices: string[] = [];
  await writeRoutingEntrypointPair(file(""), options, { intent: "update", onNotice: (line) => notices.push(line) });
  expect(await readFile(at(SERVICE_BACKUPS, "index.md"), "utf8")).toBe("mine\n");
  expect(await readFile(file("index.md"), "utf8")).not.toBe("mine\n");
  expect(notices.join("\n")).toContain("index.md differed from every version");

  // Not saved: not replaced.
  await writeFile(file("index.md"), "mine again\n");
  await rm(at(SERVICE_BACKUPS), { recursive: true });
  await writeFile(at(SERVICE_BACKUPS), "in the way\n");
  await writeRoutingEntrypointPair(file(""), options);
  expect(await readFile(file("index.md"), "utf8")).toBe("mine again\n");
});

// Build-time resources for the one-file CLI release. The desktop bundle already carries these under Resources.
import { copyFile, cp, mkdir } from "node:fs/promises";
import path from "node:path";
import { GDGRAPH_CORE_SOURCES } from "../src/gdgraph/core-sources";
import { NATIVE_PACKAGE_ASSET_FOLDER } from "../src/lib/package-assets";

const staging = process.argv[2];
if (!staging || process.argv.length !== 3) throw new Error("Usage: bun scripts/stage-standalone-assets.ts <existing staging directory>");
const repository = path.resolve(import.meta.dir, "..");
const output = path.resolve(staging, NATIVE_PACKAGE_ASSET_FOLDER);
await mkdir(output);
const graph = path.join(output, "src/gdgraph");
const skills = path.join(output, "src/gdskills");
await mkdir(graph, { recursive: true });
await mkdir(skills, { recursive: true });
await Promise.all([
  ...GDGRAPH_CORE_SOURCES.map(file => copyFile(path.join(repository, "src/gdgraph", file), path.join(graph, file))),
  ...["bundled", "contracts"].map(directory => cp(path.join(repository, "src/gdskills", directory), path.join(skills, directory), { recursive: true })),
]);
console.log(output);

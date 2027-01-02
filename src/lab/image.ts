// The `keryx` image is built on the operator's computer from the files of the running keryx package, so the lab runs the
// same keryx. Its tag is a digest of those files: a changed package gives another image, an unchanged one is reused.

import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { packageAssetRoot } from "../lib/package-assets";
import { Docker } from "./docker";
import { LAB_EXIT, LabError } from "./errors";

export const LAB_ASSETS = "deploy/lab";

export function labAsset(file: string, root = packageAssetRoot()): string {
  const full = path.join(root, LAB_ASSETS, file);
  if (!existsSync(full)) throw new LabError("This build of keryx has no lab files. Install the npm package, or run keryx from its source.");
  return full;
}

/** The files the image needs: the ones the npm package ships, without tests. */
function packageFiles(root: string): string[] {
  const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as { files?: string[] };
  const wanted = ["package.json", ...(manifest.files ?? [])].filter((entry) => !entry.startsWith("!") && !entry.startsWith(LAB_ASSETS));
  const out = new Set<string>();
  const walk = (relative: string): void => {
    const full = path.join(root, relative);
    if (!existsSync(full)) return;
    if (!statSync(full).isDirectory()) { if (!relative.endsWith(".test.ts")) out.add(relative); return; }
    for (const entry of readdirSync(full)) walk(path.posix.join(relative, entry));
  };
  for (const entry of wanted) walk(entry);
  return [...out].sort();
}

export interface LabImage {
  readonly tag: string;
  readonly root: string;
  readonly files: readonly string[];
}

export function describeImage(root = packageAssetRoot()): LabImage {
  const dockerfile = labAsset("Dockerfile", root);
  if (!existsSync(path.join(root, "dist", "cli-main.js"))) throw new LabError("keryx is not built: there is no dist/ folder. Run `bun run build` first.");
  const files = packageFiles(root);
  const hash = createHash("sha256");
  for (const file of [dockerfile, labAsset("probe.sh", root), ...files.map((name) => path.join(root, name))]) {
    hash.update(path.relative(root, file)).update("\0").update(createHash("sha256").update(readFileSync(file)).digest());
  }
  return { tag: `keryx-lab:${hash.digest("hex").slice(0, 16)}`, root, files };
}

export async function hasImage(docker: Docker, image: string): Promise<boolean> {
  return (await docker.raw(["image", "inspect", "--format", "{{.Id}}", image])).code === 0;
}

export async function buildImage(docker: Docker, image: LabImage): Promise<void> {
  const context = mkdtempSync(path.join(tmpdir(), "keryx-lab-image-"));
  try {
    for (const file of image.files) cpSync(path.join(image.root, file), path.join(context, "keryx", file), { dereference: true });
    cpSync(labAsset("Dockerfile", image.root), path.join(context, "Dockerfile"));
    cpSync(labAsset("probe.sh", image.root), path.join(context, "probe.sh"));
    const built = await docker.raw(["build", "--tag", image.tag, "--label", "dev.keryx.lab.image=1", context], { inherit: true });
    if (built.code !== 0) throw new LabError("The keryx image could not be built; Docker says why above.", LAB_EXIT.checkFailed);
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
}

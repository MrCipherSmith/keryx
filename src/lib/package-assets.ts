import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { desktopResourceDirectory } from "./self-invocation";

export const NATIVE_PACKAGE_ASSET_FOLDER = "keryx-package-assets";

function copyEmbeddedTree(source: string, destination: string): void {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name);
    const to = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(to);
      copyEmbeddedTree(from, to);
    } else if (entry.isFile()) {
      writeFileSync(to, readFileSync(from));
    } else {
      throw new Error(`Unsupported embedded package asset ${entry.name}.`);
    }
  }
}

/** BunFS streams embedded files, but fs.cp uses OS copy operations. Localize only on the first asset read. */
function stageEmbeddedAssets(source: string): string {
  const destination = mkdtempSync(path.join(tmpdir(), "keryx-package-assets-"));
  const clean = () => rmSync(destination, { recursive: true, force: true });
  try {
    copyEmbeddedTree(source, destination);
  } catch (error) {
    clean();
    throw error;
  }
  process.once("exit", clean);
  return destination;
}

/** Static assets keep their package-relative paths in npm and in the native app's Resources directory. */
function packageRoot(): string {
  const desktop = desktopResourceDirectory();
  if (desktop) return desktop;
  const embedded = path.join(import.meta.dir, NATIVE_PACKAGE_ASSET_FOLDER);
  if (existsSync(path.join(embedded, "src/gdskills/bundled"))) return stageEmbeddedAssets(embedded);
  const parent = path.resolve(import.meta.dir, "..");
  // The published CLI is a flat file in dist/. From source this module lives in src/lib/.
  return existsSync(path.join(parent, "src/gdskills/bundled")) ? parent : path.resolve(parent, "..");
}

let resolved: string | undefined;
export function packageAssetRoot(): string {
  return resolved ??= packageRoot();
}

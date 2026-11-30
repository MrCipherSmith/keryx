import { existsSync } from "node:fs";
import path from "node:path";
import { desktopResourceDirectory } from "./self-invocation";

/** Static assets keep their package-relative paths in npm and in the native app's Resources directory. */
function packageRoot(): string {
  const desktop = desktopResourceDirectory();
  if (desktop) return desktop;
  const parent = path.resolve(import.meta.dir, "..");
  // The published CLI is a flat file in dist/. From source this module lives in src/lib/.
  return existsSync(path.join(parent, "src/gdskills/bundled")) ? parent : path.resolve(parent, "..");
}

export const packageAssetRoot = packageRoot();

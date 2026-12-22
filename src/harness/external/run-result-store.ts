// The full result of one `keryx agents external run --summary`, kept for the reader the compact report points to.

import { randomUUID } from "node:crypto";
import path from "node:path";
import { ensureKeryxSubdir, keryxDataDir, writeOwnerOnlyFile } from "../../lib/config-dir";

/** Saves the full outcome under `<data dir>/external-runs/`, owner-only. Undefined when it cannot be written (the summary still prints). */
export function saveFullResult(result: unknown, dataDir?: string): string | undefined {
  try {
    const dir = ensureKeryxSubdir(["external-runs"], keryxDataDir(dataDir));
    const file = path.join(dir, `${randomUUID()}.json`);
    writeOwnerOnlyFile(file, JSON.stringify(result, null, 2));
    return file;
  } catch {
    return undefined;
  }
}

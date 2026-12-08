// The provider catalogue a session's host routes its subagents from, handed to the commands that session runs.
//
// `keryx shell` routes a subagent from a catalogue it holds in memory: the providers it detected at startup, its own
// provider, the live model list it fetched. A command the session runs (`keryx review tier`) plans those dispatches in
// another process and cannot rebuild that list: a detection of its own sees other providers and other models, so the
// plan names a model the dispatcher will not select. The host therefore writes the list it routes from to a file as
// each command starts and names the file in the command's environment, the way it names its model
// (`caller-session.ts`). External agents never see it: their environment is swept of the whole `KERYX_` namespace.

import { readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/** Names the file holding the catalogue the caller's session routes from. */
export const ENV_SESSION_CATALOG = "KERYX_SESSION_CATALOG";

/** One catalogue row, as a host's `getDetectedProviders` returns it. What else a row holds (when it was observed, whether its list is live) is written and read back as it is. */
export interface CatalogueRow {
  readonly name: string;
  readonly models?: readonly string[];
}

/** Where this process writes its catalogue: one file per host process, readable by its user only. */
export function callerCatalogueFile(pid: number = process.pid): string {
  return path.join(tmpdir(), `keryx-session-catalogue-${pid}.json`);
}

/**
 * The environment that names the host's catalogue to a command it is about to start, after writing the catalogue as
 * it is now. Empty when there is nothing to hand over or the file cannot be written: the command then detects for
 * itself, as it did before hosts could say more.
 */
export function callerCatalogueEnv(read: () => readonly CatalogueRow[] | undefined, file: string = callerCatalogueFile()): Record<string, string> {
  try {
    const rows = read();
    if (rows === undefined) return {};
    const temp = `${file}.tmp`;
    writeFileSync(temp, JSON.stringify(rows), { mode: 0o600 });
    renameSync(temp, file);
    return { [ENV_SESSION_CATALOG]: file };
  } catch {
    return {};
  }
}

/** Remove the file this process wrote, when it exits. Never throws. */
export function removeCallerCatalogue(file: string = callerCatalogueFile()): void {
  try { unlinkSync(file); } catch { /* never written, or already gone */ }
}

/**
 * The catalogue the caller's host handed over; `undefined` when it named none or the file is not a list of rows with a
 * `name` and, when present, a `models` array. A half-read catalogue is no catalogue: the command detects for itself.
 */
export function readCallerCatalogue(env: Readonly<Record<string, string | undefined>> = process.env): CatalogueRow[] | undefined {
  const file = env[ENV_SESSION_CATALOG];
  if (!file) return undefined;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(parsed)) return undefined;
    const rows: CatalogueRow[] = [];
    for (const entry of parsed as unknown[]) {
      if (!entry || typeof entry !== "object") return undefined;
      const name: unknown = Reflect.get(entry, "name");
      const models: unknown = Reflect.get(entry, "models");
      if (typeof name !== "string" || name === "" ||
          (models !== undefined && (!Array.isArray(models) || models.some(model => typeof model !== "string")))) return undefined;
      rows.push(entry as CatalogueRow);
    }
    return rows;
  } catch {
    return undefined;
  }
}

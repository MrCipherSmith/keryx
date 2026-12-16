// The assistant tools' bounded read of the project registry (flow 541, review r1 F-027).
//
// `listProjects` (lib/project-registry.ts) refreshes each entry's state with a synchronous `statSync` of
// `<path>/.metaproject`. A registered project on a hard-mounted network volume that stopped answering blocks
// that call until the mount gives up, and on the ACP connection's single event loop that stalls every frame
// of the assistant session. `serve` and the session feed keep the shared helper (operator decision: uphold,
// special-case the assistant tools only); the assistant's own tools read the registry file, then check the
// paths asynchronously under one shared deadline. An entry whose check has not answered by then keeps the
// state the registry last recorded and is marked `stale`, so the tool still answers and says what it did not
// confirm. The abandoned check is left to the OS: it holds one libuv thread until the mount answers.

import { stat } from "node:fs/promises";
import path from "node:path";
import { loadProjectRegistry, type ProjectEntry } from "../lib/project-registry";

/** How long the assistant tools wait, in all, for the registered paths to answer. */
export const PROJECT_REFRESH_TIMEOUT_MS = 2_000;

/** A registry row; `stale` is set when its path did not answer in time and `state` is the last recorded one. */
export type AssistantProjectRow = ProjectEntry & { readonly stale?: true };

export interface ProjectRefreshSeams {
  /** True when `<projectPath>/.metaproject` is a directory. `fs.promises.stat` otherwise. */
  readonly initialized?: (projectPath: string) => Promise<boolean>;
  /** `PROJECT_REFRESH_TIMEOUT_MS` otherwise. */
  readonly timeoutMs?: number;
}

async function isInitialized(projectPath: string): Promise<boolean> {
  try {
    return (await stat(path.join(projectPath, ".metaproject"))).isDirectory();
  } catch {
    return false;
  }
}

/** The registry's entries exactly as recorded: one small file read, no check of any project path. */
export function lastKnownProjects(dir: string | undefined, onWarn: (message: string) => void): readonly ProjectEntry[] {
  return loadProjectRegistry(dir, onWarn).projects;
}

/** The registry with each entry's state refreshed, bounded: see the file header. */
export async function listProjectsBounded(
  dir: string | undefined,
  onWarn: (message: string) => void,
  seams: ProjectRefreshSeams = {},
): Promise<readonly AssistantProjectRow[]> {
  const entries = loadProjectRegistry(dir, onWarn).projects;
  const initialized = seams.initialized ?? isInitialized;
  const waitMs = seams.timeoutMs ?? PROJECT_REFRESH_TIMEOUT_MS;
  const TIMED_OUT = Symbol("timed-out");
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), waitMs);
  });
  try {
    const rows = await Promise.all(
      entries.map(async (entry): Promise<AssistantProjectRow> => {
        // A check that throws is a path that is not there, the same as the shared helper.
        const answer = await Promise.race([initialized(entry.path).catch(() => false), deadline]);
        if (answer === TIMED_OUT) return { ...entry, stale: true };
        return { ...entry, state: answer ? "active" : "missing" };
      }),
    );
    const stale = rows.filter((row) => row.stale === true).length;
    if (stale > 0) {
      onWarn(
        `project registry: ${stale} project path${stale === 1 ? "" : "s"} did not answer within ${Math.round(waitMs / 100) / 10} s; ` +
          "their state is the last one recorded and is marked stale",
      );
    }
    return rows;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

import { join } from "node:path";
import { ensureKeryxSubdir, keryxConfigDir } from "../lib/config-dir";

/** Where a session host keeps its private record, below the shared config root or a Hub's own control directory. */
const HOST_STATE_SEGMENTS = ["remote-sessions"] as const;

/** The host's saved state of one session. The only place that knows its name: the host writes it, the machine bridge looks for it after a crash. */
export const hostStatePath = (controlDir: string | undefined, sessionId: string): string => join(keryxConfigDir(controlDir), ...HOST_STATE_SEGMENTS, `${sessionId}.json`);

/** Creates the directory of `hostStatePath`, owner-only at every level. */
export const ensureHostStateDir = (controlDir: string | undefined): void => { ensureKeryxSubdir(HOST_STATE_SEGMENTS, controlDir); };

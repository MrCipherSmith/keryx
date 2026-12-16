// Flow 541: the directory every `keryx acp --profile assistant` session is bound to.
//
// The path is `assistantWorkspaceDir()` (`lib/keryx-home.ts`, `~/.keryx/assistant`). It is
// created on the first `session/new`, owner-only, and carries the project root pin
// (`PROJECT_ROOT_PIN_FILE`), so `resolveProjectRoot` stops at it even when a parent
// directory (often `~` itself) is a git repository: the session store, the lease, hooks
// and every tool then agree on the workspace as the root.

import { chmodSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT_PIN_FILE } from "../lib/project-root-pin";

const PIN_TEXT = "keryx: this directory is the operator assistant's workspace and its own project root.\n";

function errorCode(cause: unknown): string | undefined {
  return typeof cause === "object" && cause !== null && "code" in cause ? String((cause as { code: unknown }).code) : undefined;
}

/**
 * The workspace's parent (the user store, `~/.keryx`) holds the assistant's own files, so it is owner-only
 * too: created 0700 and tightened when an earlier release or a loose umask left it wider. A parent that
 * cannot be chmodded is still used (best effort, like the shared helper in `lib/config-dir.ts`).
 */
function ensureOwnerOnlyParent(parent: string): void {
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") return;
  try {
    chmodSync(parent, 0o700);
  } catch {
    // A directory someone else owns stays as it is; the workspace itself is chmodded below.
  }
}

/**
 * Creates the workspace when missing (mode 0700) and its root pin, and returns `dir`.
 * An existing directory is kept as it is. Throws when `dir` is something other than a directory.
 */
export function ensureAssistantWorkspace(dir: string): string {
  ensureOwnerOnlyParent(path.dirname(dir));
  try {
    mkdirSync(dir, { mode: 0o700 });
    // `mkdir`'s mode is masked by the umask; the workspace is owner-only whatever the umask is.
    chmodSync(dir, 0o700);
  } catch (cause) {
    if (errorCode(cause) !== "EEXIST") throw cause;
    if (!statSync(dir).isDirectory()) {
      throw new Error(`The assistant workspace ${dir} exists and is not a directory; move it away and try again.`, { cause });
    }
  }
  try {
    // Exclusive create: two connections opening a session at once both find one pin.
    writeFileSync(path.join(dir, PROJECT_ROOT_PIN_FILE), PIN_TEXT, { flag: "wx", mode: 0o600 });
  } catch (cause) {
    if (errorCode(cause) !== "EEXIST") throw cause;
  }
  return dir;
}

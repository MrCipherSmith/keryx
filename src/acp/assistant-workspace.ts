// Flow 541: the directory every `keryx acp --profile assistant` session is bound to.
//
// The path is `assistantWorkspaceDir()` (`lib/keryx-home.ts`, `~/.keryx/assistant`). It is
// created on the first `session/new`, owner-only, and carries the project root pin
// (`PROJECT_ROOT_PIN_FILE`), so `resolveProjectRoot` stops at it even when a parent
// directory (often `~` itself) is a git repository: the session store, the lease, hooks
// and every tool then agree on the workspace as the root.

import { chmodSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PROJECT_ROOT_PIN_FILE } from "../lib/project-root-pin";

const PIN_TEXT = "keryx: this directory is the operator assistant's workspace and its own project root.\n";

function errorCode(cause: unknown): string | undefined {
  return typeof cause === "object" && cause !== null && "code" in cause ? String((cause as { code: unknown }).code) : undefined;
}

/** The uid of this process, or undefined where the platform has none (Windows). */
function ownUid(): number | undefined {
  return typeof process.getuid === "function" ? process.getuid() : undefined;
}

/**
 * The workspace's parent (the user store, `~/.keryx`) holds the assistant's own files, so it is owner-only
 * too: created 0700 and tightened when an earlier release or a loose umask left it wider. A parent that
 * cannot be tightened is refused: the workspace would sit inside a directory someone else controls
 * (review r2 F-043).
 */
function ensureOwnerOnlyParent(parent: string): void {
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (process.platform === "win32") return;
  try {
    chmodSync(parent, 0o700);
  } catch (cause) {
    throw new Error(`The directory ${parent} holds the assistant workspace and cannot be made owner-only; fix its owner or mode and try again.`, { cause });
  }
}

/**
 * Creates the workspace when missing (mode 0700) and its root pin, and returns `dir`.
 * An existing directory is kept, tightened to 0700. Throws when `dir` is a symlink, something other than a
 * directory, owned by another user, or cannot be tightened.
 */
export function ensureAssistantWorkspace(dir: string): string {
  ensureOwnerOnlyParent(path.dirname(dir));
  try {
    mkdirSync(dir, { mode: 0o700 });
    // `mkdir`'s mode is masked by the umask; the workspace is owner-only whatever the umask is.
    chmodSync(dir, 0o700);
  } catch (cause) {
    if (errorCode(cause) !== "EEXIST") throw cause;
    const found = lstatSync(dir);
    if (found.isSymbolicLink()) {
      throw new Error(`The assistant workspace ${dir} is a symbolic link; move it away and try again.`, { cause });
    }
    if (!found.isDirectory()) {
      throw new Error(`The assistant workspace ${dir} exists and is not a directory; move it away and try again.`, { cause });
    }
    const uid = ownUid();
    if (uid !== undefined && found.uid !== uid) {
      throw new Error(`The assistant workspace ${dir} belongs to another user; move it away and try again.`, { cause });
    }
    if (process.platform !== "win32") {
      try {
        chmodSync(dir, 0o700);
      } catch (chmodCause) {
        throw new Error(`The assistant workspace ${dir} cannot be made owner-only: ${chmodCause instanceof Error ? chmodCause.message : String(chmodCause)}`, { cause: chmodCause });
      }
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

// The second button of a preference card (assistant v2 P6, ADR-0006 Decision 1, owner decision Q6.6 A): set one request
// class to `never` in `rights.json`, for every project.
//
// The one writer of the rights file besides `keryx assistant rights set`, and it can only narrow. The caller names a class
// and nothing else: no value, no project, no document. `never` is the strictest right there is, so no input can make it
// widen anything. It is also the only one that does what the button says: `suggest-only` leaves a request the assistant
// may answer itself where it was, `never` always brings it to the owner. A project's own value beats the class's, so each
// project that names the class is set to `never` too.
//
// It runs only on the owner's press (src/acp/assistant-preferences.ts, held by rights-write.test.ts), and it reads the
// file again at the press: what changed since the card was shown is kept, never overwritten.

import { loadRights, type Rights } from "./rights";
import { replaceRightsFile } from "./rights-write";
import { FLOOR_CLASSES, REQUEST_CLASSES, type RequestClass } from "./types";

/** The classes a preference may tighten. A floor class is left out: the assistant never answers it anyway. */
export const TIGHTENABLE_CLASSES: readonly RequestClass[] = REQUEST_CLASSES.filter((cls) => !FLOOR_CLASSES.includes(cls));

export function isTightenableClass(value: unknown): value is RequestClass {
  return typeof value === "string" && (TIGHTENABLE_CLASSES as readonly string[]).includes(value);
}

/** `rights` with `cls` at `never` everywhere. Every other value is kept as it is. Pure. */
function tightened(rights: Rights, cls: RequestClass): Rights {
  const projects = Object.entries(rights.projects).map(([project, classes]) => [project, classes[cls] === undefined ? classes : { ...classes, [cls]: "never" as const }]);
  return { ...rights, classes: { ...rights.classes, [cls]: "never" }, projects: Object.fromEntries(projects) };
}

function alreadyNever(rights: Rights, cls: RequestClass): boolean {
  return (rights.classes[cls] ?? rights.default) === "never" && Object.values(rights.projects).every((classes) => (classes[cls] ?? "never") === "never");
}

/** Whether the button has anything to do: false when the class is `never` already, or the rights file cannot be used. */
export function canTighten(cls: RequestClass, dir?: string): boolean {
  const loaded = loadRights(dir);
  return isTightenableClass(cls) && loaded.ok && !alreadyNever(loaded.rights, cls);
}

export type TightenResult = { readonly ok: true; readonly changed: boolean } | { readonly ok: false; readonly error: string };

/** Set `cls` to `never` for every project. Another writer's change in between is read again once, never overwritten. */
export function tightenRight(cls: RequestClass, dir?: string): TightenResult {
  if (!isTightenableClass(cls)) return { ok: false, error: `${String(cls)} is not a class a preference can tighten` };
  for (let attempt = 0; ; attempt += 1) {
    const loaded = loadRights(dir);
    if (!loaded.ok) return { ok: false, error: `the rights file cannot be used (${loaded.reason}): ${loaded.detail}` };
    if (alreadyNever(loaded.rights, cls)) return { ok: true, changed: false };
    const written = replaceRightsFile(JSON.stringify(tightened(loaded.rights, cls)), dir, { expectedRevision: loaded.rights.revision ?? 0 });
    if (written.ok) return { ok: true, changed: true };
    if (written.reason !== "stale" || attempt > 0) return { ok: false, error: written.detail };
  }
}

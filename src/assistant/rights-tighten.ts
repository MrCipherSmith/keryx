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

/**
 * The classes that hold every request of the kind `cls` names. A question is classed by its shape, not only by what it
 * is about: a free-form one, or one with too few or too many options, is `unknown`, and the assistant may answer it. So
 * "always ask me: questions" sets every class a question can have, and a review confirmation is a question too.
 * (`destructive` questions always reach the owner. An `unknown` request that is no question already does.)
 */
export function classesTightenedWith(cls: RequestClass): readonly RequestClass[] {
  if (cls === "question-clarify") return ["question-clarify", "review-confirm", "unknown"];
  if (cls === "review-confirm") return ["review-confirm", "unknown"];
  return [cls];
}

/** `rights` with `classes` at `never` everywhere. Every other value is kept as it is. Pure. */
function tightened(rights: Rights, classes: readonly RequestClass[]): Rights {
  const never = (names: readonly RequestClass[]) => Object.fromEntries(names.map((name) => [name, "never" as const]));
  const projects = Object.entries(rights.projects).map(([project, own]) => [project, { ...own, ...never(classes.filter((name) => own[name] !== undefined)) }]);
  return { ...rights, classes: { ...rights.classes, ...never(classes) }, projects: Object.fromEntries(projects) };
}

function alreadyNever(rights: Rights, classes: readonly RequestClass[]): boolean {
  return classes.every((name) => (rights.classes[name] ?? rights.default) === "never" && Object.values(rights.projects).every((own) => (own[name] ?? "never") === "never"));
}

/** Whether the button has anything to do: false when the class is `never` already, or the rights file cannot be used. */
export function canTighten(cls: RequestClass, dir?: string): boolean {
  const loaded = loadRights(dir);
  return isTightenableClass(cls) && loaded.ok && !alreadyNever(loaded.rights, classesTightenedWith(cls));
}

export type TightenResult = { readonly ok: true; readonly changed: boolean } | { readonly ok: false; readonly error: string };

/**
 * Set `cls`, and the classes its kind of request also falls in, to `never` for every project. Another writer's change in
 * between is read again once, never overwritten. `load` is a test seam for that race.
 */
export function tightenRight(cls: RequestClass, dir?: string, load: typeof loadRights = loadRights): TightenResult {
  if (!isTightenableClass(cls)) return { ok: false, error: `${String(cls)} is not a class a preference can tighten` };
  const classes = classesTightenedWith(cls);
  for (let attempt = 0; ; attempt += 1) {
    const loaded = load(dir);
    if (!loaded.ok) return { ok: false, error: `the rights file cannot be used (${loaded.reason}): ${loaded.detail}` };
    if (alreadyNever(loaded.rights, classes)) return { ok: true, changed: false };
    const written = replaceRightsFile(JSON.stringify(tightened(loaded.rights, classes)), dir, { expectedRevision: loaded.rights.revision ?? 0 });
    if (written.ok) return { ok: true, changed: true };
    if (written.reason !== "stale" || attempt > 0) return { ok: false, error: written.detail };
  }
}

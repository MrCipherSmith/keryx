import { toolOf } from "./browserRun";
import { patchFiles } from "./patch";
import type { Item } from "./reducer";

/** What the agent is asked after a turn that changed the UI, when the project has the check on. */
export const UI_CHECK =
  "Automatic UI check (turned on in the browser panel): test in the browser panel what you just changed in the UI. browser_serve starts the app if it is not running; do the main steps in one browser_run. Fix what fails and test it again. If this change has no page to open, say so in one line and stop.";

/** A `session/prompt`'s content is the check itself. */
export const isUiCheck = (prompt: unknown) => Array.isArray(prompt) && prompt.some((b) => b?.type === "text" && b.text === UI_CHECK);

const UI_FILE = /\.(tsx|jsx|vue|svelte|astro|css|scss|sass|less|html?)$/i;
const NOT_UI = /(^|[\\/])(__tests__|node_modules|dist|e2e)[\\/]|\.(test|spec|stories)\.\w+$/i;
const LOOKED = /(^|[^a-z])browser_(run|snapshot|screenshot|click)$/;

function changedFiles(item: Extract<Item, { kind: "tool" }>): string[] {
  const input = item.rawInput;
  const arg = (name: string): unknown => (typeof input === "object" && input !== null ? Reflect.get(input, name) : undefined);
  // keryx's own agent edits with `apply_patch`, which names its files only in the patch.
  const patch = arg("patch");
  const patched = typeof patch === "string" ? (patchFiles(patch) ?? []).map((f) => f.path) : [];
  const named = [arg("path"), arg("file_path"), ...patched];
  const diffs = item.content.flatMap((c) => (c.type === "diff" ? [c.path] : []));
  return [...diffs, ...(item.toolKind === "edit" ? named : [])].filter((p): p is string => typeof p === "string");
}

/** The last `turns` turns changed a file of the UI and the agent has not looked at a page since. */
export function wantsUiCheck(items: readonly Item[], turns = 1): boolean {
  let wanted = false;
  const began = items.flatMap((i, at) => (i.kind === "user" ? [at] : [])).at(-turns) ?? -1;
  for (const item of items.slice(began + 1)) {
    if (item.kind !== "tool" || item.status !== "completed") continue;
    if (LOOKED.test(toolOf(item))) wanted = false;
    else if (changedFiles(item).some((f) => UI_FILE.test(f) && !NOT_UI.test(f))) wanted = true;
  }
  return wanted;
}

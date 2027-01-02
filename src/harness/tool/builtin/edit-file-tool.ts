// `edit_file`: change a file by naming the old text and the new text.
//
// It is another way to WRITE an `apply_patch` call, not a second way to change files. The turn loop turns
// the call into the `apply_patch` call that makes the same change before any gate reads it, so the
// approval card with its diff, the patch-risk classes, the hooks, the unattended refusals and the path
// checks are the ones `apply_patch` already has. That is also why it has no roster entry: a session
// that has `apply_patch` has it, and a session that is denied `apply_patch` does not.

import { realpathSync } from "node:fs";
import { relative } from "node:path";
import { newFilePatch, recountPatch, textEditPatch } from "../../../lib/edit-patch";
import { validateAgainstSchemaObject } from "../../../contracts/validator";
import { confineToRoot, type InteractiveTool } from "./interactive-tools";

export const EDIT_FILE_TOOL = "edit_file";
const PATCH_TOOL = "apply_patch";
const MAX_EDIT_FILE_BYTES = 4 * 1024 * 1024;

const EDIT_FILE_SCHEMA = {
  type: "object",
  properties: {
    path: { type: "string" },
    old_string: { type: "string" },
    new_string: { type: "string" },
    replace_all: { type: "boolean" },
  },
  required: ["path", "old_string", "new_string"],
  additionalProperties: false,
} as const;

/** The tool the model is offered next to `apply_patch`. */
function editFileTool(root: string): InteractiveTool {
  return {
    definition: {
      name: EDIT_FILE_TOOL,
      description:
        "Replace text in one project file. Input: { path, old_string, new_string, replace_all? }. Copy old_string exactly from " +
        "the file, without line numbers, with enough lines to occur only once; set replace_all to change every occurrence. " +
        "To create a file, pass an empty old_string and its content as new_string. The simplest way to make a small change; " +
        "use apply_patch to change several files at once or to delete a file. Asks for the same approval as apply_patch.",
      inputSchema: EDIT_FILE_SCHEMA,
      risk: "write",
    },
    workingDirectory: root,
    // Never the way a file is written: a caller that skips the conversion must not skip the gates with it.
    invoke: async () => ({ output: "edit_file runs only as an apply_patch call; use apply_patch", isError: true }),
  };
}

/** `tools` with `edit_file` next to a real `apply_patch`. */
export function withEditFileTool(tools: readonly InteractiveTool[]): InteractiveTool[] {
  if (tools.some((t) => t.definition.name === EDIT_FILE_TOOL)) return [...tools];
  return tools.flatMap((tool) =>
    tool.definition.name === PATCH_TOOL && tool.workingDirectory !== undefined ? [tool, editFileTool(tool.workingDirectory)] : [tool],
  );
}

type Args = { path: string; old_string: string; new_string: string; replace_all?: boolean };

async function editPatch(root: string, args: Args): Promise<{ patch: string } | { problem: string }> {
  const target = confineToRoot(root, args.path);
  if (target === null) return { problem: `path escapes the project root: ${args.path}` };
  // The real path: through a symbolic link the card would name one file and the change would land in another.
  const path = relative(realpathSync(root), target).replaceAll("\\", "/");
  if (path === "" || /[\n\r\t"]/.test(path)) return { problem: `not a file that can be edited: ${args.path}` };
  const file = Bun.file(target);
  if (!(await file.exists())) {
    if (args.old_string !== "") return { problem: `there is no file ${args.path}. To create it, pass an empty old_string` };
    if (args.new_string === "") return { problem: "new_string is empty, so there is nothing to write" };
    return { patch: newFilePatch(path, args.new_string) };
  }
  if (file.size > MAX_EDIT_FILE_BYTES) return { problem: `${args.path} is too large to edit this way; use apply_patch` };
  const bytes = await file.bytes();
  let before: string;
  try {
    before = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return { problem: `${args.path} is not a UTF-8 text file` };
  }
  if (before.includes("\0")) return { problem: `${args.path} is not a text file` };
  if (before === "" && args.old_string === "" && args.new_string !== "") {
    return { patch: newFilePatch(path, args.new_string).replace("--- /dev/null", `--- a/${path}${/\s/.test(path) ? "\t" : ""}`) };
  }
  return textEditPatch(path, before, { oldText: args.old_string, newText: args.new_string, replaceAll: args.replace_all === true });
}

/**
 * The call as the gates and the tool should see it: an `edit_file` call becomes the `apply_patch` call that
 * makes the same change, and an `apply_patch` call gets correct line counts. Any other call, and a call
 * whose arguments do not fit the schema, comes back as it is, for the usual checks to answer.
 */
export async function toPatchCall<C extends { name: string; input: string }>(
  call: C,
  toolByName: ReadonlyMap<string, InteractiveTool>,
): Promise<{ call: C } | { problem: string }> {
  if (call.name !== EDIT_FILE_TOOL && call.name !== PATCH_TOOL) return { call };
  let input: unknown;
  try {
    input = JSON.parse(call.input);
  } catch {
    return { call };
  }
  if (input === null || typeof input !== "object") return { call };
  if (call.name === PATCH_TOOL) {
    const patch = (input as { patch?: unknown }).patch;
    if (typeof patch !== "string") return { call };
    const counted = recountPatch(patch);
    return { call: counted === patch ? call : { ...call, input: JSON.stringify({ ...input, patch: counted }) } };
  }
  const root = toolByName.get(EDIT_FILE_TOOL)?.workingDirectory;
  if (root === undefined || !toolByName.has(PATCH_TOOL) || !validateAgainstSchemaObject(EDIT_FILE_SCHEMA, input).valid) return { call };
  let edit: { patch: string } | { problem: string };
  try {
    edit = await editPatch(root, input as Args);
  } catch (cause) {
    edit = { problem: cause instanceof Error ? cause.message : String(cause) };
  }
  if ("problem" in edit) return { problem: `edit_file: ${edit.problem}. Nothing was changed.` };
  return { call: { ...call, name: PATCH_TOOL, input: JSON.stringify({ patch: edit.patch }) } };
}

// The permission mode the owner chose for the background assistant chat, kept over a restart of its process.
//
// The chat's process holds the mode in memory, and Keryx Desktop sets it only when the owner opens the chat's view. Without
// this file a restart put the chat back in Ask while the owner still counted on Trust, and every session it opened began
// in Ask too. Only the chat hosted by the assistant service uses it: a chat Desktop runs itself gets its mode from Desktop.
// The file lies in the assistant folder, which every agent call that touches it asks the owner for (lib/owner-files.ts).

import path from "node:path";
import { isPermissionMode, type PermissionMode } from "../commands/permission-mode";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantDirPath, ensureAssistantDir } from "./paths";

const chatModePath = (dir: string | undefined): string => path.join(assistantDirPath(dir), "chat-mode");

/** The mode last chosen, or undefined when none was, or the file cannot be read. */
export function readChatMode(dir: string | undefined): PermissionMode | undefined {
  const read = readConfigFile(chatModePath(dir));
  const mode = read.ok ? read.text.trim() : "";
  return isPermissionMode(mode) ? mode : undefined;
}

export function writeChatMode(dir: string | undefined, mode: PermissionMode): void {
  ensureAssistantDir(dir);
  writeOwnerOnlyFileAtomic(chatModePath(dir), `${mode}\n`);
}

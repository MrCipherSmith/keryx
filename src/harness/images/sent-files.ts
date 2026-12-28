// Files the operator sent or attached, which keryx keeps outside the project: the folder of the assistant chat's Telegram
// files, and Desktop's temporary folders for the pictures of a prompt. The model is told their paths, so it may open them.

import { realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assistantWorkspaceDir } from "../../lib/keryx-home";

/** Inside the assistant chat's workspace. */
export const TELEGRAM_FILES_FOLDER = "telegram-files";
/** Made by Desktop (`apps/desktop/src-tauri/src/images.rs`), one folder per picture batch, owner-only. */
const DESKTOP_FOLDER = /^keryx-chat-images-[^/\\]+$/;

/** The real path of `candidate` when it is an existing file in one of those folders; undefined for any other path. */
export function sentFile(candidate: string): string | undefined {
  if (!path.isAbsolute(candidate)) return undefined;
  try {
    const real = realpathSync(candidate);
    const folder = path.dirname(real);
    if (folder === realFolder(path.join(assistantWorkspaceDir(), TELEGRAM_FILES_FOLDER))) return real;
    if (path.dirname(folder) !== realFolder(tmpdir()) || !DESKTOP_FOLDER.test(path.basename(folder))) return undefined;
    // The temporary folder can be shared: another user may have made a folder with this name.
    return statSync(folder).uid === process.getuid?.() ? real : undefined;
  } catch {
    return undefined;
  }
}

function realFolder(folder: string): string | undefined {
  try {
    return realpathSync(folder);
  } catch {
    return undefined;
  }
}

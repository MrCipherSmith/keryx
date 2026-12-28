// Files the operator sends in Telegram: a photo, a document, a video, a GIF or a sticker is downloaded and kept in the
// assistant chat's workspace, where the chat's `read_file` can open it. The chat is told the path (attachment-tag.ts).
//
// The name on disk is keryx's own; of the sender's name only a short plain extension is used. The folder is owner-only.
// Files older than `ATTACHMENT_KEEP_MS`, and the oldest ones above `ATTACHMENTS_MAX_BYTES`, are removed when a new one is saved.

import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ensureAssistantWorkspace } from "../acp/assistant-workspace";
import { TELEGRAM_FILES_FOLDER } from "../harness/images/sent-files";
import { type BotApi, type BotMessage, isBotApiError, TELEGRAM_MAX_DOWNLOAD_BYTES } from "../remote/types";
import type { AttachmentKind, TaggedAttachment } from "./attachment-tag";

export const ATTACHMENT_KEEP_MS = 7 * 24 * 60 * 60_000;
export const ATTACHMENTS_MAX_BYTES = 500 * 1024 * 1024;
const NAME_MAX = 80;

/** A failure with a reason short enough to show the operator as it is. */
export class AttachmentError extends Error {}

export interface IncomingAttachment {
  kind: AttachmentKind;
  fileId: string;
  size?: number;
  name?: string;
  mime?: string;
}

/** The file a message carries. Voice and audio are not here: they are transcribed (voice.ts). */
export function attachmentOf(message: BotMessage): IncomingAttachment | undefined {
  // Telegram lists the same photo in several sizes, the largest last.
  const photo = message.photo?.at(-1);
  if (photo !== undefined) return { kind: "photo", fileId: photo.file_id, mime: "image/jpeg", ...(photo.file_size === undefined ? {} : { size: photo.file_size }) };
  // A GIF also comes as `document`, so it is looked for first.
  const found = (
    [
      ["animation", message.animation],
      ["video", message.video ?? message.video_note],
      ["sticker", message.sticker],
      ["file", message.document],
    ] as const
  ).find(([, file]) => file !== undefined);
  if (found === undefined || found[1] === undefined) return undefined;
  const [kind, file] = found;
  const name = plainFileName(file.file_name);
  return {
    kind,
    fileId: file.file_id,
    ...(file.file_size === undefined ? {} : { size: file.file_size }),
    ...(name === undefined ? {} : { name }),
    ...(file.mime_type === undefined || !/^[\w.+-]{1,60}\/[\w.+-]{1,100}$/.test(file.mime_type) ? {} : { mime: file.mime_type }),
  };
}

/** A file name as it may stand in keryx's own words: letters, digits and a few signs, on one line. */
export function plainFileName(name: string | undefined): string | undefined {
  const plain = (name ?? "").replace(/[^\p{L}\p{N}._ ()-]+/gu, "_").trim();
  if (plain === "") return undefined;
  if (plain.length <= NAME_MAX) return plain;
  const extension = /\.[A-Za-z0-9]{1,8}$/.exec(plain)?.[0] ?? "";
  return `${plain.slice(0, NAME_MAX - extension.length)}${extension}`;
}

/** The extension the file is saved with: the sender's, else that of Telegram's own path. */
function extensionOf(file: IncomingAttachment, telegramPath: string): string {
  for (const name of [file.name, telegramPath]) {
    const found = /\.([A-Za-z0-9]{1,8})$/.exec(name ?? "")?.[1];
    if (found !== undefined) return found.toLowerCase();
  }
  return file.kind === "photo" ? "jpg" : "bin";
}

function attachmentsFolder(workspace: string): string {
  const folder = path.join(ensureAssistantWorkspace(workspace), TELEGRAM_FILES_FOLDER);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // The chat's agent can write in its workspace: a link it left here must not lead the files elsewhere.
  if (!lstatSync(folder).isDirectory()) throw new AttachmentError("the folder for files is not a folder");
  return folder;
}

/** Make room for `incoming` bytes: old files go first, then the oldest until the rest fits. */
function prune(folder: string, incoming: number, now: number): void {
  const files = readdirSync(folder)
    .flatMap((name) => {
      const file = path.join(folder, name);
      const stat = lstatSync(file, { throwIfNoEntry: false });
      return stat?.isFile() === true ? [{ file, at: stat.mtimeMs, bytes: stat.size }] : [];
    })
    .sort((a, b) => a.at - b.at);
  let total = files.reduce((sum, file) => sum + file.bytes, incoming);
  for (const { file, at, bytes } of files) {
    if (now - at <= ATTACHMENT_KEEP_MS && total <= ATTACHMENTS_MAX_BYTES) continue;
    rmSync(file, { force: true });
    total -= bytes;
  }
}

/** Download `file` into the workspace. Throws an `AttachmentError` whose message the operator can be shown. */
export async function saveAttachment(bot: BotApi, workspace: string, file: IncomingAttachment, now: number): Promise<TaggedAttachment> {
  if (file.size !== undefined && file.size > TELEGRAM_MAX_DOWNLOAD_BYTES) throw new AttachmentError("the file is larger than 20 MB, the most a bot can download");
  if (bot.getFile === undefined || bot.downloadFile === undefined) throw new AttachmentError("this bot connection cannot download files");
  let bytes: Uint8Array;
  let telegramPath: string;
  try {
    const info = await bot.getFile({ fileId: file.fileId });
    if (info.file_path === undefined) throw new AttachmentError("Telegram gave no file to download");
    telegramPath = info.file_path;
    bytes = await bot.downloadFile({ filePath: telegramPath });
  } catch (error) {
    if (error instanceof AttachmentError) throw error;
    throw new AttachmentError(isBotApiError(error) && /too big|larger than/i.test(error.message) ? "the file is larger than 20 MB, the most a bot can download" : "the file could not be downloaded");
  }
  try {
    const folder = attachmentsFolder(workspace);
    prune(folder, bytes.length, now);
    const stamp = new Date(now).toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
    const saved = path.join(folder, `${stamp}-${randomBytes(4).toString("hex")}.${extensionOf(file, telegramPath)}`);
    writeFileSync(saved, bytes, { flag: "wx", mode: 0o600 });
    return { kind: file.kind, path: saved, ...(file.name === undefined ? {} : { name: file.name }), ...(file.mime === undefined ? {} : { mime: file.mime }) };
  } catch (error) {
    throw error instanceof AttachmentError ? error : new AttachmentError("the file could not be saved on this machine");
  }
}

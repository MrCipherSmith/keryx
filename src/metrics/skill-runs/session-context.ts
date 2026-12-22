// How large the context of one Claude Code session is now, from the end of its
// main transcript. Read-only: only token counts leave this module.

import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { parseEntry, usageOf } from "./claude-transcript";
import { contextOf } from "./pricing";

export type UnknownContextReason = "no-session-id" | "invalid-session-id" | "no-transcript" | "no-usage" | "unreadable";

export type SessionContextReading =
  | { readonly ok: true; readonly tokens: number }
  | { readonly ok: false; readonly reason: UnknownContextReason };

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** The first piece read from the end; it grows until a message with usage is inside it. */
const FIRST_PIECE_BYTES = 256 * 1024;
const PIECE_GROWTH = 4;

export interface SessionContextOptions {
  readonly configDir: string;
  readonly sessionId: string | undefined;
  /** For tests: a smaller first piece. */
  readonly firstPieceBytes?: number;
}

const isMissing = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR");

/** The session's main transcript in any project folder; the newest when several hold one. */
async function findTranscript(projectsDir: string, sessionId: string): Promise<{ file: string } | { reason: UnknownContextReason }> {
  let folders: string[];
  try {
    folders = await readdir(projectsDir);
  } catch (error) {
    return { reason: isMissing(error) ? "no-transcript" : "unreadable" };
  }
  let found: { file: string; modifiedAt: number } | undefined;
  let unreadable = false;
  for (const folder of folders) {
    const file = path.join(projectsDir, folder, `${sessionId}.jsonl`);
    try {
      const info = await stat(file);
      // A pipe or device in place of a transcript would block the read.
      if (!info.isFile()) unreadable = true;
      else if (found === undefined || info.mtimeMs > found.modifiedAt) found = { file, modifiedAt: info.mtimeMs };
    } catch (error) {
      if (!isMissing(error)) unreadable = true;
    }
  }
  if (found !== undefined) return { file: found.file };
  return { reason: unreadable ? "unreadable" : "no-transcript" };
}

/** The context of the model turn a line records; nothing for any other, sidechain, synthetic or damaged line. */
function contextOfLine(line: string): number | undefined {
  const entry = parseEntry(line);
  if (entry === undefined || entry.type !== "assistant" || entry.isSidechain === true) return undefined;
  const message = entry.message as Record<string, unknown> | null | undefined;
  if (typeof message !== "object" || message === null || message.model === "<synthetic>") return undefined;
  const tokens = contextOf(usageOf(message.usage));
  return tokens > 0 ? tokens : undefined;
}

async function lastContext(file: string, firstPieceBytes: number): Promise<number | undefined> {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    for (let piece = firstPieceBytes; ; piece *= PIECE_GROWTH) {
      const start = Math.max(0, size - piece);
      const buffer = Buffer.alloc(size - start);
      let filled = 0;
      while (filled < buffer.length) {
        const { bytesRead } = await handle.read(buffer, filled, buffer.length - filled, start + filled);
        if (bytesRead === 0) break;
        filled += bytesRead;
      }
      const lines = buffer.toString("utf8", 0, filled).split("\n");
      // A piece that starts inside the file starts inside a line; a larger piece reads that line whole.
      const firstWhole = start > 0 ? 1 : 0;
      for (let at = lines.length - 1; at >= firstWhole; at -= 1) {
        const tokens = contextOfLine(lines[at] as string);
        if (tokens !== undefined) return tokens;
      }
      if (start === 0) return undefined;
    }
  } finally {
    await handle.close();
  }
}

export async function readSessionContext(options: SessionContextOptions): Promise<SessionContextReading> {
  const { sessionId } = options;
  if (sessionId === undefined || sessionId === "") return { ok: false, reason: "no-session-id" };
  // Checked before it becomes part of a path.
  if (!SESSION_ID.test(sessionId)) return { ok: false, reason: "invalid-session-id" };
  const found = await findTranscript(path.join(options.configDir, "projects"), sessionId);
  if ("reason" in found) return { ok: false, reason: found.reason };
  try {
    const tokens = await lastContext(found.file, options.firstPieceBytes ?? FIRST_PIECE_BYTES);
    return tokens === undefined ? { ok: false, reason: "no-usage" } : { ok: true, tokens };
  } catch {
    // The error text would carry the path.
    return { ok: false, reason: "unreadable" };
  }
}

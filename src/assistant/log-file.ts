// The background assistant's log, `<config dir>/assistant/assistant.log`: what it and its chat process write to
// standard error. Owner-only, and cut to its last part when the assistant starts, so it does not grow for ever.

import { chmodSync, closeSync, fstatSync, ftruncateSync, openSync, readSync, writeSync } from "node:fs";
import path from "node:path";
import { assistantDirPath, ensureAssistantDir } from "./paths";

export const ASSISTANT_LOG_FILE = "assistant.log";
export const LOG_MAX_BYTES = 2 * 1024 * 1024;
export const LOG_KEEP_BYTES = 256 * 1024;

export function assistantLogPath(dir?: string): string {
  return path.join(assistantDirPath(dir), ASSISTANT_LOG_FILE);
}

/** Make sure the log exists, is owner-only and is not too large, and return its path. */
export function openAssistantLog(dir?: string): string {
  ensureAssistantDir(dir);
  const file = assistantLogPath(dir);
  closeSync(openSync(file, "a", 0o600));
  chmodSync(file, 0o600);
  trimAssistantLog(dir);
  return file;
}

/** Keep the end of a log over the limit. In place, because the running process already holds the file open to append. */
export function trimAssistantLog(dir?: string, maxBytes = LOG_MAX_BYTES, keepBytes = LOG_KEEP_BYTES): void {
  let fd: number;
  try {
    fd = openSync(assistantLogPath(dir), "r+");
  } catch {
    return;
  }
  try {
    const size = fstatSync(fd).size;
    if (size <= maxBytes) return;
    const tail = Buffer.alloc(keepBytes);
    const read = readSync(fd, tail, 0, keepBytes, size - keepBytes);
    const start = tail.indexOf(0x0a) + 1;
    ftruncateSync(fd, 0);
    writeSync(fd, tail, start, read - start, 0);
  } finally {
    closeSync(fd);
  }
}

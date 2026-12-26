// Per-file results a graph build may reuse, keyed by what they were computed from.
//
// An entry belongs to one path and one content hash and holds only facts that follow from that file alone (its import
// specifiers, its symbols and calls). Whatever depends on the other files — where a specifier resolves, which symbol a
// call lands on — is never cached; the build works it out again every time.
//
// The file is one JSON header line (`key` + sha256 of the rest), then one line per source file:
//   <JSON path> TAB <content hash> TAB <JSON field> [TAB <JSON field> …]
// JSON text holds no raw tab or newline, so the separators are unambiguous. A cache that is missing, damaged, or written
// under another key reads as empty: the build is then a cold one, never one with somebody else's results.

import { createHash, randomUUID } from "node:crypto";
import { closeSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import packageJson from "../../package.json" with { type: "json" };

const FORMAT_VERSION = 1;
const NEWLINE = 0x0a;
const TAB = 0x09;
const WRITE_CHUNK_CHARS = 1 << 16;
/** Rows are garbage once written, but the heap grows by hundreds of MB before the runtime collects them unasked. */
const CHUNKS_PER_COLLECTION = 256;

type Entry = { contentHash: string; fields: readonly Buffer[] };
type Write = (data: string | Buffer) => void;

export interface FileCache {
  /** The fields stored for this path at exactly this content, or null. A hit is kept by the next `save`. */
  get(filePath: string, contentHash: string): readonly Buffer[] | null;
  /** Stores JSON fields and returns them in the form `get` gives. */
  put(filePath: string, contentHash: string, fields: readonly string[]): readonly Buffer[];
  /** Writes the entries this build used, which drops deleted files. Does nothing when they are the ones on disk. */
  save(): Promise<void>;
}

/** `key` names everything besides the content a result depends on: extractor version, grammars, options. */
export async function openFileCache(filePath: string, key: readonly string[]): Promise<FileCache> {
  // The runtime scans the imports and the package ships the extractors, so a change of either starts over.
  const fullKey = JSON.stringify([FORMAT_VERSION, packageJson.version, Bun.version, ...key]);
  const stored = await loadEntries(filePath, fullKey);
  const used = new Map<string, Entry>();
  let added = false;
  return {
    get(sourcePath, contentHash) {
      const entry = stored?.get(sourcePath);
      if (entry?.contentHash !== contentHash) return null;
      used.set(sourcePath, entry);
      return entry.fields;
    },
    put(sourcePath, contentHash, fields) {
      const entry = { contentHash, fields: fields.map((field) => Buffer.from(field, "utf8")) };
      used.set(sourcePath, entry);
      added = true;
      return entry.fields;
    },
    async save() {
      if (stored !== null && !added && used.size === stored.size) return;
      await writeEntries(filePath, fullKey, used);
    },
  };
}

async function loadEntries(filePath: string, key: string): Promise<Map<string, Entry> | null> {
  try {
    const bytes = await readFile(filePath);
    const headerEnd = bytes.indexOf(NEWLINE);
    if (headerEnd < 0) return null;
    const header = JSON.parse(bytes.toString("utf8", 0, headerEnd)) as { key?: unknown; sha256?: unknown };
    const body = bytes.subarray(headerEnd + 1);
    if (header.key !== key || header.sha256 !== createHash("sha256").update(body).digest("hex")) return null;
    return parseBody(body);
  } catch {
    return null;
  }
}

function parseBody(body: Buffer): Map<string, Entry> {
  const entries = new Map<string, Entry>();
  let start = 0;
  while (start < body.length) {
    const end = body.indexOf(NEWLINE, start);
    const parts: Buffer[] = [];
    let from = start;
    let tab = body.indexOf(TAB, from);
    while (tab >= 0 && tab < end) {
      parts.push(body.subarray(from, tab));
      from = tab + 1;
      tab = body.indexOf(TAB, from);
    }
    parts.push(body.subarray(from, end));
    const [sourcePath, contentHash, ...fields] = parts;
    if (sourcePath === undefined || contentHash === undefined) throw new Error("malformed cache line");
    entries.set(JSON.parse(sourcePath.toString("utf8")) as string, { contentHash: contentHash.toString("latin1"), fields });
    start = end + 1;
  }
  return entries;
}

async function writeEntries(filePath: string, key: string, entries: ReadonlyMap<string, Entry>): Promise<void> {
  const tab = Buffer.from("\t");
  const newline = Buffer.from("\n");
  const chunks: Buffer[] = [];
  for (const [sourcePath, entry] of entries) {
    chunks.push(Buffer.from(`${JSON.stringify(sourcePath)}\t${entry.contentHash}`, "utf8"));
    for (const field of entry.fields) chunks.push(tab, field);
    chunks.push(newline);
  }
  const body = Buffer.concat(chunks);
  const header = JSON.stringify({ key, sha256: createHash("sha256").update(body).digest("hex") });
  await replaceFile(filePath, (write) => {
    write(`${header}\n`);
    write(body);
  });
}

/**
 * Writes rows as JSON lines without holding them all: `produce` hands over one row at a time, and the text goes out in
 * chunks. No rows leave a single newline, the form an empty symbol layer has always had.
 */
export async function writeJsonLines(
  filePath: string,
  produce: (row: (value: unknown) => void) => void | Promise<void>,
): Promise<void> {
  await replaceFile(filePath, async (write) => {
    let pending = "";
    let rows = 0;
    let chunks = 0;
    await produce((value) => {
      pending += `${JSON.stringify(value)}\n`;
      rows += 1;
      if (pending.length >= WRITE_CHUNK_CHARS) {
        write(pending);
        pending = "";
        chunks += 1;
        if (chunks % CHUNKS_PER_COLLECTION === 0) Bun.gc(true);
      }
    });
    write(rows === 0 ? "\n" : pending);
  });
}

/** Fills a temporary file beside `filePath`, then renames it over, so a reader never sees a part of it. */
async function replaceFile(filePath: string, fill: (write: Write) => void | Promise<void>): Promise<void> {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`);
  try {
    const descriptor = openSync(temporary, "wx");
    try {
      await fill((data) => {
        const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : data;
        for (let offset = 0; offset < bytes.length; ) offset += writeSync(descriptor, bytes, offset);
      });
    } finally {
      closeSync(descriptor);
    }
    renameSync(temporary, filePath);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

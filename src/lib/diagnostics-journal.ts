/** Bounded synchronous evidence, with no in-memory write queue. */
import { lstatSync, readdirSync, renameSync, unlinkSync } from "node:fs";
import path from "node:path";
import { appendPrivateRecord, ensureKeryxSubdir, keryxConfigDir } from "./config-dir";

export type JournalResult = { ok: true } | { ok: false; error: string };
export interface DiagnosticsJournal { path(): string; write(row: unknown): JournalResult }
export function createDiagnosticsJournal(opts: {
  sessionId: string; configDir?: string | undefined; maxFileBytes?: number | undefined;
}): DiagnosticsJournal {
  const name = opts.sessionId.replace(/[^A-Za-z0-9._-]/g, "_") || "session";
  const file = path.join(keryxConfigDir(opts.configDir), "diagnostics", `${name}.events.ndjson`);
  const cap = opts.maxFileBytes ?? 1_000_000;
  return {
    path: () => file,
    write(row) {
      try {
        const line = JSON.stringify(row);
        if (line === undefined) return { ok: false, error: "ROW_TOO_LARGE" };
        // With the newline `appendPrivateRecord` puts on each side.
        const added = Buffer.byteLength(line) + 2;
        if (added > cap) return { ok: false, error: "ROW_TOO_LARGE" };
        ensureKeryxSubdir(["diagnostics"], opts.configDir);
        let size = 0;
        try {
          const info = lstatSync(file);
          if (!info.isFile() || info.nlink !== 1) return { ok: false, error: "UNSAFE_FILE" };
          size = info.size;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        if (size + added > cap) renameSync(file, `${file}.1`);
        appendPrivateRecord(file, line);
        return { ok: true };
      } catch (error) {
        // Never expose raw filesystem errors, which can contain arbitrary paths/content.
        const code = (error as NodeJS.ErrnoException)?.code;
        return { ok: false, error: typeof code === "string" && /^[A-Z0-9_]+$/.test(code) ? code : "JOURNAL_WRITE_FAILED" };
      }
    },
  };
}

/** How long the diagnostics of a finished `keryx acp` process are kept. */
export const ACP_DIAGNOSTICS_MAX_AGE_MS = 14 * 24 * 60 * 60_000;
/** What one `keryx acp` process writes: its journal, the rotated copy and its stall dumps. */
const ACP_DIAGNOSTICS_FILE = /^acp-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:\.events\.ndjson(?:\.1)?|\.ndjson)$/;

/**
 * Remove the diagnostics files of `keryx acp` processes last written more than
 * {@link ACP_DIAGNOSTICS_MAX_AGE_MS} ago: each process starts its own, so nothing else bounds their number.
 * A running process writes a snapshot every 30 seconds, so its journal is never that old. Only regular files
 * with exactly those names are touched. Best-effort: never throws. Returns how many were removed.
 */
export function pruneAcpDiagnostics(opts: { configDir?: string | undefined; now?: number } = {}): number {
  const oldest = (opts.now ?? Date.now()) - ACP_DIAGNOSTICS_MAX_AGE_MS;
  let removed = 0;
  try {
    const dir = path.join(keryxConfigDir(opts.configDir), "diagnostics");
    for (const name of readdirSync(dir)) {
      if (!ACP_DIAGNOSTICS_FILE.test(name)) continue;
      try {
        const file = path.join(dir, name);
        const info = lstatSync(file);
        if (!info.isFile() || info.mtimeMs >= oldest) continue;
        unlinkSync(file);
        removed += 1;
      } catch {
        // Gone already (another process prunes too) or not removable: the next start tries again.
      }
    }
  } catch {
    // No diagnostics directory yet.
  }
  return removed;
}

/** Only numeric/boolean measurements, never UI text or error messages. */
export function diagnosticMeasurements(input: Record<string, unknown>): Record<string, number | boolean> {
  return Object.fromEntries(Object.entries(input).filter(([key, value]) =>
    /^[a-zA-Z][a-zA-Z0-9]{0,39}$/.test(key) &&
    (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))),
  )) as Record<string, number | boolean>;
}

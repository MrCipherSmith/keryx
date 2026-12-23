import { expect, test } from "bun:test";
import { existsSync, lutimesSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ACP_DIAGNOSTICS_MAX_AGE_MS, createDiagnosticsJournal, pruneAcpDiagnostics } from "./diagnostics-journal";

test("journal writes privately and rotates while retaining recent events", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "diag-journal-"));
  try {
    const journal = createDiagnosticsJournal({ configDir: dir, sessionId: "sess/1", maxFileBytes: 120 });
    for (let n = 0; n < 100; n++) expect(journal.write({ n, text: "ж".repeat(10) }).ok).toBe(true);
    expect(path.basename(journal.path())).toBe("sess_1.events.ndjson");
    const files = readdirSync(path.dirname(journal.path()));
    expect(files).toHaveLength(2);
    for (const file of files) {
      const full = path.join(path.dirname(journal.path()), file);
      expect(statSync(full).size).toBeLessThanOrEqual(120);
      if (process.platform !== "win32") expect(statSync(full).mode & 0o777).toBe(0o600);
      for (const line of readFileSync(full, "utf8").split("\n").filter((row) => row !== "")) expect(() => JSON.parse(line)).not.toThrow();
    }
    expect(readFileSync(journal.path(), "utf8")).toContain('"n":99');
    expect(journal.write({ text: "x".repeat(200) }).ok).toBe(false);
    expect(readFileSync(journal.path(), "utf8")).toContain('"n":99');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("no file passes the cap, whatever a record's length", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "diag-journal-"));
  try {
    for (let cap = 40; cap < 80; cap++) {
      const journal = createDiagnosticsJournal({ configDir: dir, sessionId: `cap${cap}`, maxFileBytes: cap });
      for (let n = 10; n < 30; n++) expect(journal.write({ n }).ok).toBe(true);
      for (const file of [journal.path(), `${journal.path()}.1`]) if (existsSync(file)) expect(statSync(file).size, `cap ${cap}`).toBeLessThanOrEqual(cap);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("journal reports filesystem errors without throwing", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "diag-journal-"));
  try {
    const file = path.join(dir, "file");
    writeFileSync(file, "block");
    const journal = createDiagnosticsJournal({ configDir: file, sessionId: "bad" });
    expect(journal.write({ kind: "start" }).ok).toBe(false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("only acp diagnostics older than 14 days are pruned", () => {
  const root = mkdtempSync(path.join(tmpdir(), "diag-prune-"));
  try {
    expect(pruneAcpDiagnostics({ configDir: root })).toBe(0); // no directory yet
    const dir = path.join(root, "diagnostics");
    mkdirSync(dir);
    const now = Date.now();
    const file = (name: string, ageMs: number): void => {
      writeFileSync(path.join(dir, name), "{}\n");
      utimesSync(path.join(dir, name), new Date(now - ageMs), new Date(now - ageMs));
    };
    const old = ACP_DIAGNOSTICS_MAX_AGE_MS + 60_000;
    const id = "acp-0b0d7ec0-1111-4222-8333-444455556666";
    const recent = "acp-0b0d7ec0-1111-4222-8333-444455557777.events.ndjson";
    file(`${id}.events.ndjson`, old);
    file(`${id}.events.ndjson.1`, old);
    file(`${id}.ndjson`, old);
    file(recent, ACP_DIAGNOSTICS_MAX_AGE_MS - 60_000);
    const kept = ["0b0d7ec0-1111-4222-8333-444455556666.events.ndjson", "acp-notes.txt", `${id}.events.ndjson.bak`, `my-${id}.ndjson`];
    for (const name of kept) file(name, old);
    // A matching name that is not a regular file stays, and does not stop the rest.
    const folder = "acp-00000000-1111-4222-8333-444455558888.ndjson";
    mkdirSync(path.join(dir, folder));
    utimesSync(path.join(dir, folder), new Date(now - old), new Date(now - old));
    const link = "acp-00000000-1111-4222-8333-444455559999.ndjson";
    if (process.platform !== "win32") {
      symlinkSync(path.join(dir, kept[0] as string), path.join(dir, link));
      lutimesSync(path.join(dir, link), new Date(now - old), new Date(now - old));
    }

    expect(pruneAcpDiagnostics({ configDir: root, now })).toBe(3);
    expect(readdirSync(dir).sort()).toEqual([...kept, recent, folder, ...(process.platform === "win32" ? [] : [link])].sort());
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// A continuous session must write before a stall; registry integration is tested separately.
// Rotation uses byte length, not JavaScript string length (the rows above contain Cyrillic).
// An oversized row must not erase the latest evidence.
// A blocked config directory must not take down the observed review.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSession } from "../store";
import { EMPTY_PREFIX_DIGEST, prefixDigestAt } from "./canonical";
import {
  clearSessionSyncState,
  ensureInstallationId,
  InstallationIdUnreadableError,
  readInstallationId,
  readSessionSyncState,
  SESSION_SYNC_STATE_FILE,
  type SessionSyncStateInput,
  clearSessionSyncStop,
  writeSessionSyncState,
  writeSessionSyncStop,
} from "./state";

let base = "";

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-sync-state-")));
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

const INPUT: SessionSyncStateInput = {
  hubUrl: "https://hub.example.test",
  hubProjectId: "proj-1",
  hubSessionId: "sess-1",
  generation: 3,
  seq: 42,
  contextVersion: 7,
  // Digests as the client writes them: 64 hex characters, no prefix.
  prefixDigest: "a".repeat(64),
  contextDigest: "d".repeat(64),
};

function newDir(name = "session"): string {
  const dir = path.join(base, name);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function plant(dir: string, body: unknown): void {
  writeFileSync(path.join(dir, SESSION_SYNC_STATE_FILE), typeof body === "string" ? body : JSON.stringify(body));
}

describe("session sync state", () => {
  test("round-trips every field", () => {
    const dir = newDir();
    const written = writeSessionSyncState(dir, INPUT, () => "2026-12-07T00:00:00.000Z");
    expect(written).toEqual({ schemaVersion: 1, ...INPUT, updatedAt: "2026-12-07T00:00:00.000Z" });
    expect(readSessionSyncState(dir)).toEqual(written);
  });

  test("the optional contextDigest may be absent", () => {
    const dir = newDir();
    const { contextDigest: _omitted, ...without } = INPUT;
    const written = writeSessionSyncState(dir, without);
    expect("contextDigest" in written).toBe(false);
    expect(readSessionSyncState(dir)).toEqual(written);
  });

  test("a second write replaces the first", () => {
    const dir = newDir();
    writeSessionSyncState(dir, INPUT);
    const next = writeSessionSyncState(dir, { ...INPUT, seq: 50 });
    expect(readSessionSyncState(dir)?.seq).toBe(50);
    expect(readSessionSyncState(dir)).toEqual(next);
  });

  test("an absent file reads as undefined", () => {
    expect(readSessionSyncState(newDir())).toBeUndefined();
    expect(readSessionSyncState(path.join(base, "no-such-dir"))).toBeUndefined();
  });

  test("malformed variants read as absent and never throw", () => {
    const valid = { schemaVersion: 1, ...INPUT, updatedAt: "t" };
    const variants: Array<[string, unknown]> = [
      ["invalid JSON", "{not json"],
      ["empty file", ""],
      ["an array", []],
      ["null", "null"],
      ["wrong schema version", { ...valid, schemaVersion: 2 }],
      ["missing schema version", { ...valid, schemaVersion: undefined }],
      ["negative seq", { ...valid, seq: -1 }],
      ["fractional seq", { ...valid, seq: 1.5 }],
      ["string generation", { ...valid, generation: "3" }],
      ["NaN-like contextVersion", { ...valid, contextVersion: null }],
      ["empty hubSessionId", { ...valid, hubSessionId: "" }],
      ["numeric hubProjectId", { ...valid, hubProjectId: 5 }],
      ["empty hubUrl", { ...valid, hubUrl: "" }],
      ["missing prefixDigest", { ...valid, prefixDigest: undefined }],
      ["wrong-typed contextDigest", { ...valid, contextDigest: 1 }],
      ["missing updatedAt", { ...valid, updatedAt: undefined }],
    ];
    for (const [label, body] of variants) {
      const dir = newDir(`v-${label.replaceAll(" ", "-")}`);
      plant(dir, body);
      expect({ label, state: readSessionSyncState(dir) }).toEqual({ label, state: undefined });
    }
  });

  test("a directory in place of the file reads as absent", () => {
    const dir = newDir();
    mkdirSync(path.join(dir, SESSION_SYNC_STATE_FILE));
    expect(readSessionSyncState(dir)).toBeUndefined();
  });

  test("invalid input is refused with a TypeError and nothing is written", () => {
    const dir = newDir();
    const bad: Array<Partial<Record<keyof SessionSyncStateInput, unknown>>> = [
      { seq: -1 },
      { seq: 1.5 },
      { generation: Number.NaN },
      { contextVersion: "1" },
      { hubSessionId: "" },
      { hubProjectId: undefined },
      { hubUrl: 3 },
      { prefixDigest: "" },
      { contextDigest: "" },
    ];
    for (const patch of bad) {
      expect(() => writeSessionSyncState(dir, { ...INPUT, ...patch } as SessionSyncStateInput)).toThrow(TypeError);
    }
    expect(() => writeSessionSyncState(dir, INPUT, () => "")).toThrow(TypeError);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("an atomic write leaves no temporary files behind", () => {
    const dir = newDir();
    for (let seq = 0; seq < 5; seq += 1) writeSessionSyncState(dir, { ...INPUT, seq });
    expect(readdirSync(dir)).toEqual([SESSION_SYNC_STATE_FILE]);
  });

  test("a missing session directory is an error and is not created", () => {
    const dir = path.join(base, "never-created");
    expect(() => writeSessionSyncState(dir, INPUT)).toThrow();
    expect(() => statSync(dir)).toThrow();
  });

  test("the file is owner-only, including when it replaces a looser one", () => {
    if (process.platform === "win32") return;
    const dir = newDir();
    writeSessionSyncState(dir, INPUT);
    expect(statSync(path.join(dir, SESSION_SYNC_STATE_FILE)).mode & 0o777).toBe(0o600);
    writeSessionSyncState(dir, { ...INPUT, seq: 1 });
    expect(statSync(path.join(dir, SESSION_SYNC_STATE_FILE)).mode & 0o777).toBe(0o600);
  });

  test("a write touches no other file of a real session directory", () => {
    const dataDir = path.join(base, "data");
    const project = path.join(base, "project");
    mkdirSync(path.join(project, ".git"), { recursive: true });
    const { dir } = createSession({ cwd: project, dataDir });
    const snapshot = () =>
      Object.fromEntries(
        readdirSync(dir)
          .filter((name) => name !== SESSION_SYNC_STATE_FILE)
          .sort()
          .map((name) => [name, readFileSync(path.join(dir, name)).toString("base64")]),
      );
    const before = snapshot();
    expect(Object.keys(before)).toContain("summary.json");

    writeSessionSyncState(dir, INPUT);
    writeSessionSyncState(dir, { ...INPUT, seq: 43 });

    expect(snapshot()).toEqual(before);
    expect(readdirSync(dir).sort()).toEqual([...Object.keys(before), SESSION_SYNC_STATE_FILE].sort());
  });

  test("clear removes the file and reports whether it did", () => {
    const dir = newDir();
    expect(clearSessionSyncState(dir)).toBe(false);
    writeSessionSyncState(dir, INPUT);
    expect(clearSessionSyncState(dir)).toBe(true);
    expect(readSessionSyncState(dir)).toBeUndefined();
    expect(clearSessionSyncState(dir)).toBe(false);
  });
});

describe("session sync stop record", () => {
  const IDS = { hubUrl: "https://hub.example.test", hubProjectId: "proj-1", hubSessionId: "sess-1" };
  const STOP = { code: "session-deleted", message: "deleted on the server" } as const;
  const T = () => "2026-12-07T01:00:00.000Z";

  test("round-trips through write and read", () => {
    const dir = newDir();
    const stopped = { code: "sync-limit-exceeded", message: "line over 1000", at: "2026-12-07T00:00:00.000Z" } as const;
    const written = writeSessionSyncState(dir, { ...INPUT, stopped });
    expect(readSessionSyncState(dir)).toEqual(written);
    expect(readSessionSyncState(dir)?.stopped).toEqual(stopped);
  });

  test("a file written without it still reads, as not stopped", () => {
    const dir = newDir();
    plant(dir, { schemaVersion: 1, ...INPUT, updatedAt: "t" });
    const state = readSessionSyncState(dir);
    expect(state).toBeDefined();
    expect("stopped" in (state ?? {})).toBe(false);
  });

  test("a present stop record that is not valid reads as stopped, never as absent", () => {
    const valid = { schemaVersion: 1, ...INPUT, updatedAt: "2026-12-07T02:00:00.000Z" };
    const bad: unknown[] = [
      null,
      "deleted",
      [],
      {},
      { code: "other", message: "m", at: "t" },
      { code: "session-deleted", at: "t" },
      { code: "session-deleted", message: 5, at: "t" },
      { code: "session-deleted", message: "m" },
      { code: "session-deleted", message: "m", at: "" },
    ];
    bad.forEach((stopped, index) => {
      const dir = newDir(`bad-stop-${index}`);
      plant(dir, { ...valid, stopped });
      expect({ index, stopped: readSessionSyncState(dir)?.stopped }).toEqual({
        index,
        stopped: { code: "sync-limit-exceeded", message: "unreadable stop record", at: "2026-12-07T02:00:00.000Z" },
      });
    });
  });

  test("invalid stop input is refused on write", () => {
    const dir = newDir();
    expect(() =>
      writeSessionSyncState(dir, { ...INPUT, stopped: { code: "nope", message: "m", at: "t" } } as unknown as SessionSyncStateInput),
    ).toThrow(TypeError);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("stopping keeps the counters of an existing state", () => {
    const dir = newDir();
    writeSessionSyncState(dir, INPUT);
    const stopped = writeSessionSyncStop(dir, STOP, undefined, T);
    expect(stopped).toEqual({ schemaVersion: 1, ...INPUT, stopped: { ...STOP, at: T() }, updatedAt: T() });
    expect(readSessionSyncState(dir)).toEqual(stopped);
  });

  test("stopping with no state file creates one from the identifiers", () => {
    const dir = newDir();
    const stopped = writeSessionSyncStop(dir, STOP, IDS, T);
    expect(stopped).toMatchObject({ ...IDS, generation: 0, seq: 0, contextVersion: 0, stopped: { ...STOP, at: T() } });
    expect(readSessionSyncState(dir)?.stopped).toEqual({ ...STOP, at: T() });
  });

  test("a stop written with no state carries the digest of an empty archive prefix", () => {
    const dir = newDir();
    const stopped = writeSessionSyncStop(dir, STOP, IDS, T);
    expect(stopped.prefixDigest).toBe(EMPTY_PREFIX_DIGEST);
    expect(readSessionSyncState(dir)?.prefixDigest).toBe(EMPTY_PREFIX_DIGEST);
    expect(prefixDigestAt([], 0)).toBe(EMPTY_PREFIX_DIGEST);
  });

  test("stopping with neither a state file nor identifiers is refused and writes nothing", () => {
    const dir = newDir();
    expect(() => writeSessionSyncStop(dir, STOP)).toThrow(TypeError);
    expect(readdirSync(dir)).toEqual([]);
  });

  test("clearing removes only the stop record", () => {
    const dir = newDir();
    expect(clearSessionSyncStop(dir)).toBe(false);
    writeSessionSyncState(dir, INPUT);
    expect(clearSessionSyncStop(dir)).toBe(false);
    writeSessionSyncStop(dir, STOP, undefined, T);
    expect(clearSessionSyncStop(dir, T)).toBe(true);
    const state = readSessionSyncState(dir);
    expect(state).toMatchObject(INPUT);
    expect("stopped" in (state ?? {})).toBe(false);
    expect(clearSessionSyncStop(dir)).toBe(false);
  });

  test("clearing also clears an unreadable stop record, keeping the counters", () => {
    const dir = newDir();
    plant(dir, { schemaVersion: 1, ...INPUT, updatedAt: "t", stopped: 7 });
    expect(clearSessionSyncStop(dir)).toBe(true);
    const state = readSessionSyncState(dir);
    expect(state).toMatchObject(INPUT);
    expect("stopped" in (state ?? {})).toBe(false);
  });
});

describe("installation identifier", () => {
  const dataDirOf = (name: string) => path.join(base, name);
  const fileOf = (dataDir: string) => path.join(dataDir, "sync", "installation.json");

  test("is absent until created, then created once and stable", () => {
    const dataDir = dataDirOf("a");
    expect(readInstallationId(dataDir)).toBeUndefined();
    const first = ensureInstallationId(dataDir);
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(ensureInstallationId(dataDir)).toBe(first);
    expect(readInstallationId(dataDir)).toBe(first);
    const stored = JSON.parse(readFileSync(fileOf(dataDir), "utf8")) as Record<string, unknown>;
    expect(stored.schemaVersion).toBe(1);
    expect(stored.installationId).toBe(first);
    expect(typeof stored.createdAt).toBe("string");
  });

  test("the directory and file are owner-only and no temporary file remains", () => {
    const dataDir = dataDirOf("modes");
    ensureInstallationId(dataDir);
    expect(readdirSync(path.join(dataDir, "sync"))).toEqual(["installation.json"]);
    if (process.platform === "win32") return;
    expect(statSync(path.join(dataDir, "sync")).mode & 0o777).toBe(0o700);
    expect(statSync(fileOf(dataDir)).mode & 0o777).toBe(0o600);
  });

  test("the data directory argument isolates installations", () => {
    const one = ensureInstallationId(dataDirOf("one"));
    const two = ensureInstallationId(dataDirOf("two"));
    expect(one).not.toBe(two);
    expect(readInstallationId(dataDirOf("one"))).toBe(one);
    expect(readInstallationId(dataDirOf("two"))).toBe(two);
  });

  test("concurrent creators in separate processes end with the same identifier", async () => {
    const dataDir = dataDirOf("race");
    const script = path.join(base, "race.ts");
    writeFileSync(
      script,
      `import { ensureInstallationId } from ${JSON.stringify(path.join(import.meta.dir, "state.ts"))};\n` +
        `console.log(ensureInstallationId(${JSON.stringify(dataDir)}));\n`,
    );
    // The runtime running this test, not whichever `bun` is first on PATH.
    const procs = Array.from({ length: 6 }, () => Bun.spawn([process.execPath, script], { stdout: "pipe", stderr: "pipe" }));
    // A child that outlives its budget is killed: its streams then end, the test fails on its
    // exit status, and no process is left behind when the test itself times out.
    const killStragglers = setTimeout(() => {
      for (const proc of procs) proc.kill();
    }, 20_000);
    let outputs: string[];
    try {
      outputs = await Promise.all(
        procs.map(async (proc) => {
          const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
          expect({ exit: await proc.exited, err }).toEqual({ exit: 0, err: "" });
          return out.trim();
        }),
      );
    } finally {
      clearTimeout(killStragglers);
      for (const proc of procs) proc.kill();
    }
    expect(new Set(outputs).size).toBe(1);
    expect(readInstallationId(dataDir)).toBe(outputs[0]!);
    expect(readdirSync(path.join(dataDir, "sync"))).toEqual(["installation.json"]);
  }, 30_000);

  test("a creation that lost the race adopts the winner's identifier", () => {
    const dataDir = dataDirOf("late");
    mkdirSync(path.join(dataDir, "sync"), { recursive: true });
    writeFileSync(
      fileOf(dataDir),
      JSON.stringify({ schemaVersion: 1, installationId: "winner-id", createdAt: "2026-12-07T00:00:00.000Z" }),
    );
    expect(ensureInstallationId(dataDir)).toBe("winner-id");
  });

  test("a malformed file is not replaced: ensure throws a typed error, read returns undefined", () => {
    const bodies = [
      "{not json",
      "",
      "[]",
      JSON.stringify({ schemaVersion: 2, installationId: "x" }),
      JSON.stringify({ schemaVersion: 1 }),
      JSON.stringify({ schemaVersion: 1, installationId: "" }),
      JSON.stringify({ schemaVersion: 1, installationId: 7 }),
    ];
    bodies.forEach((body, index) => {
      const dataDir = dataDirOf(`bad-${index}`);
      mkdirSync(path.join(dataDir, "sync"), { recursive: true });
      writeFileSync(fileOf(dataDir), body);

      expect(readInstallationId(dataDir)).toBeUndefined();
      let caught: unknown;
      try {
        ensureInstallationId(dataDir);
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(InstallationIdUnreadableError);
      expect((caught as InstallationIdUnreadableError).message).toContain(fileOf(dataDir));
      expect((caught as InstallationIdUnreadableError).file).toBe(fileOf(dataDir));
      expect(readFileSync(fileOf(dataDir), "utf8")).toBe(body);
    });
  });

  test("a file another process is still writing is read again, not taken as a damaged identity", () => {
    // On a filesystem without hard links the file exists, empty, before its content is written.
    const body = JSON.stringify({ schemaVersion: 1, installationId: "the-other-process", createdAt: "2026-12-09T00:00:00.000Z" });
    const dataDir = dataDirOf("being-written");
    mkdirSync(path.join(dataDir, "sync"), { recursive: true });
    writeFileSync(fileOf(dataDir), "");
    let pauses = 0;
    const id = ensureInstallationId(dataDir, () => {
      pauses += 1;
      // The other process finishes its write during the second wait.
      if (pauses === 2) writeFileSync(fileOf(dataDir), body);
    });
    expect(id).toBe("the-other-process");
    expect(pauses).toBe(2);
    expect(readFileSync(fileOf(dataDir), "utf8")).toBe(body);

    // A file that stays damaged is still refused, after a bounded number of looks, and is not replaced.
    const damaged = dataDirOf("stays-damaged");
    mkdirSync(path.join(damaged, "sync"), { recursive: true });
    writeFileSync(fileOf(damaged), "");
    let looks = 0;
    expect(() => ensureInstallationId(damaged, () => { looks += 1; })).toThrow(InstallationIdUnreadableError);
    expect(looks).toBe(3);
    expect(readFileSync(fileOf(damaged), "utf8")).toBe("");
  });

  test("a directory in the file's place is refused, not replaced", () => {
    const dataDir = dataDirOf("dir");
    mkdirSync(fileOf(dataDir), { recursive: true });
    expect(readInstallationId(dataDir)).toBeUndefined();
    expect(() => ensureInstallationId(dataDir)).toThrow(InstallationIdUnreadableError);
    expect(statSync(fileOf(dataDir)).isDirectory()).toBe(true);
  });
});

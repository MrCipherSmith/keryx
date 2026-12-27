// Flow 542 (review TST-W4-F-006, f18): a key for a further account that could not
// be written is reported, never taken for saved. The failure is made at the
// boundary — auth.json becomes something the write cannot replace — not by a spy.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addProviderAccount, ownAccountCredential, ProviderAccountError, setProviderAccountKey } from "./provider-accounts";
import { loadShellConfig, saveApiKey, shellConfigPath } from "./shell-config";

const FIRST_KEY = "test-only-first-key";
const SECOND_KEY = "test-only-second-key";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "keryx-account-key-write-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

// A root process writes into a 0o500 directory anyway: nothing to prove there.
// Windows has no POSIX modes to freeze a directory with.
describe.skipIf(process.getuid?.() === 0 || process.platform === "win32")("setProviderAccountKey when auth.json cannot be written", () => {
  test("throws a ProviderAccountError naming the file, and the key is not held afterwards", () => {
    saveApiKey("DEEPSEEK_API_KEY", FIRST_KEY, dir);
    const id = addProviderAccount("deepseek", {}, dir);
    // auth.json becomes a link to a real copy in a directory that takes no new files: the
    // read and the mutation succeed, the atomic write (temp file + rename) cannot.
    const file = shellConfigPath(dir);
    const frozen = join(dir, "frozen");
    mkdirSync(frozen);
    renameSync(file, join(frozen, "auth.json"));
    symlinkSync(join(frozen, "auth.json"), file);
    chmodSync(frozen, 0o500);

    // Restored in finally: a failed assertion must not leave a directory afterEach cannot remove.
    let thrown: unknown;
    try {
      try {
        setProviderAccountKey(id, SECOND_KEY, dir);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ProviderAccountError);
      expect((thrown as Error).message).toContain(`could not save the new key of ${id}`);
      expect((thrown as Error).message).toContain("auth.json");
    } finally {
      chmodSync(frozen, 0o700);
    }
    expect(ownAccountCredential(id, dir)).toBeUndefined();
    expect(loadShellConfig(dir).apiKeys).toEqual({ DEEPSEEK_API_KEY: FIRST_KEY });
  });
});

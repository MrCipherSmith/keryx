import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cachedByFile } from "./file-keyed-cache";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-file-keyed-cache-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** A cached reader of the text of `current.file`, counting its reads. */
function reader(first: string) {
  const current = { file: first };
  const state = { reads: 0 };
  const get = cachedByFile(() => current.file, () => {
    state.reads += 1;
    try {
      return readFileSync(current.file, "utf8");
    } catch {
      return undefined;
    }
  });
  return { current, state, get };
}

test("the file is read once however often the value is asked for", () => {
  const file = path.join(root, "state.json");
  writeFileSync(file, "one");
  const { state, get } = reader(file);

  expect([get(), get(), get()]).toEqual(["one", "one", "one"]);
  expect(state.reads).toBe(1);
});

test("a rewrite by anyone is read again: other content, and the same size at another time", () => {
  const file = path.join(root, "state.json");
  writeFileSync(file, "one");
  const { state, get } = reader(file);
  expect(get()).toBe("one");

  writeFileSync(file, "longer");
  expect(get()).toBe("longer");
  expect(state.reads).toBe(2);

  // Same length, written at another time.
  writeFileSync(file, "sixsix");
  utimesSync(file, new Date("2030-01-01T00:00:00Z"), new Date("2030-01-01T00:00:00Z"));
  expect(get()).toBe("sixsix");
  expect(state.reads).toBe(3);
  expect(get()).toBe("sixsix");
  expect(state.reads).toBe(3);
});

test("a file that is absent, then appears, then goes away is followed", () => {
  const file = path.join(root, "state.json");
  const { state, get } = reader(file);
  expect(get()).toBeUndefined();
  expect(get()).toBeUndefined();
  expect(state.reads).toBe(1);

  writeFileSync(file, "here");
  expect(get()).toBe("here");

  rmSync(file);
  expect(get()).toBeUndefined();
  expect(state.reads).toBe(3);
});

test("another file is another value: the reader follows the file it is pointed at", () => {
  const a = path.join(root, "a.json");
  const b = path.join(root, "b.json");
  writeFileSync(a, "from a");
  writeFileSync(b, "from b");
  const { current, state, get } = reader(a);
  expect(get()).toBe("from a");

  current.file = b;
  expect(get()).toBe("from b");
  current.file = a;
  expect(get()).toBe("from a");
  expect(state.reads).toBe(3);
});

test("a read that throws is not remembered: the next call reads again", () => {
  const file = path.join(root, "state.json");
  writeFileSync(file, "one");
  let fail = true;
  let reads = 0;
  const get = cachedByFile(() => file, () => {
    reads += 1;
    if (fail) throw new Error("not now");
    return readFileSync(file, "utf8");
  });

  expect(() => get()).toThrow("not now");
  fail = false;
  expect(get()).toBe("one");
  expect(get()).toBe("one");
  expect(reads).toBe(2);
});

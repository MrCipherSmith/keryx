import { expect, test } from "bun:test";
import path from "node:path";
import { acquireSlot, slotCount } from "./heavy";

const GB = 1024 ** 3;
const SCRIPT = path.join(import.meta.dir, "heavy.ts");
/** A free port block per test, away from the real slots, so a developer's own heavy command cannot hold it. */
let nextPort = 52_000 + (process.pid % 1000) * 8;
const ports = () => (nextPort += 4);

test("one slot per 8 GB, at least one; CI, a nested command and 0 run without a queue", () => {
  expect(slotCount({}, 16 * GB)).toBe(2);
  expect(slotCount({}, 4 * GB)).toBe(1);
  expect(slotCount({ KERYX_HEAVY_SLOTS: "5" }, 16 * GB)).toBe(5);
  expect(slotCount({ KERYX_HEAVY_SLOTS: "many" }, 16 * GB)).toBe(2);
  expect(slotCount({ KERYX_HEAVY_SLOTS: "0" }, 16 * GB)).toBe(0);
  expect(slotCount({ CI: "true" }, 16 * GB)).toBe(0);
  expect(slotCount({ KERYX_HEAVY_HELD: "1" }, 16 * GB)).toBe(0);
});

test("a command waits while every slot is held and starts when one is released", async () => {
  const firstPort = ports();
  const options = { slots: 2, waitMs: 60_000, pollMs: 5, firstPort };
  const first = await acquireSlot(options);
  const second = await acquireSlot(options);
  let started = false;
  const notes: string[] = [];
  const third = acquireSlot({ ...options, note: (line) => notes.push(line) }).then((release) => { started = true; return release; });
  await Bun.sleep(50);
  expect(started).toBe(false);
  expect(notes).toHaveLength(1);
  first();
  (await third)();
  expect(started).toBe(true);
  second();
});

test("the wait has a limit: the command then runs without a slot", async () => {
  const firstPort = ports();
  const release = await acquireSlot({ slots: 1, waitMs: 1000, pollMs: 5, firstPort });
  const notes: string[] = [];
  await acquireSlot({ slots: 1, waitMs: 20, pollMs: 5, firstPort, note: (line) => notes.push(line) });
  expect(notes.at(-1)).toContain("running anyway");
  release();
});

test("the command keeps its output, exit code and arguments", async () => {
  const child = Bun.spawn([process.execPath, SCRIPT, process.execPath, "-e", "console.log(process.argv.at(-1)); process.exit(7)", "a b"], { env: { ...process.env, KERYX_HEAVY_SLOTS: "0" }, stdout: "pipe", stderr: "pipe" });
  expect((await new Response(child.stdout).text()).trim()).toBe("a b");
  expect(await child.exited).toBe(7);
});

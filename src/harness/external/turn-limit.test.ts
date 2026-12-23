import { expect, test } from "bun:test";
import { TurnLimit } from "./turn-limit";

/** How long the limit took, measured from its start. */
async function took(limit: TurnLimit, during: () => Promise<void> = async () => undefined): Promise<number> {
  const at = performance.now();
  const { expired } = limit.start();
  await Promise.all([expired, during()]);
  return performance.now() - at;
}

test("nobody waits: the limit is the limit", async () => {
  const ms = await took(new TurnLimit(60, 10_000));
  expect(ms).toBeGreaterThanOrEqual(55);
  expect(ms).toBeLessThan(1_000);
});

test("the time a question waits is added, and the rest of the limit goes on after it", async () => {
  const limit = new TurnLimit(100, 10_000);
  const ms = await took(limit, async () => {
    limit.setWaiting(true);
    await Bun.sleep(250);
    limit.setWaiting(false);
  });
  expect(ms).toBeGreaterThanOrEqual(340);
});

test("the standing still is bounded over the whole turn, however many questions there are", async () => {
  const limit = new TurnLimit(50, 100);
  const ms = await took(limit, async () => {
    limit.setWaiting(true);
    await Bun.sleep(60);
    limit.setWaiting(false);
    limit.setWaiting(true);
  });
  expect(ms).toBeGreaterThanOrEqual(140);
  expect(ms).toBeLessThan(2_000);
});

test("a cancelled limit never expires", async () => {
  const limit = new TurnLimit(20, 0);
  const { expired, cancel } = limit.start();
  let ended = false;
  void expired.then(() => (ended = true));
  cancel();
  limit.setWaiting(true);
  await Bun.sleep(60);
  expect(ended).toBe(false);
});

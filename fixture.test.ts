import { expect, test } from "bun:test";

test("the lifecycle marker and health fixture are present", async () => {
  const marker = await Bun.file(new URL("./message.txt", import.meta.url)).text();
  const health = await Bun.file(new URL("./health.txt", import.meta.url)).text();

  expect(marker.trimEnd()).toBe("Desktop Flow lifecycle QA");
  expect(health.trimEnd()).toBe("healthy");
});

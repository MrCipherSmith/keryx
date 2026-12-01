import { expect, test } from "bun:test";

test("the lifecycle marker and health fixture are present", async () => {
  const marker = await Bun.file(new URL("./message.txt", import.meta.url)).text();
  const health = await Bun.file(new URL("./health.txt", import.meta.url)).text();

  // Shell command substitution removes final line feeds and preserves other whitespace.
  expect(marker.replace(/\n+$/, "")).toBe("Desktop Flow lifecycle QA");
  expect(health.replace(/\n+$/, "")).toBe("healthy");
});

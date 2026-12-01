import { expect, test } from "bun:test";

const expectedMarker = "Desktop Flow lifecycle QA";
const expectedHealth = "healthy";

function assertFixtureValues(marker: string, health: string): void {
  expect(marker.replace(/\n+$/, "")).toBe(expectedMarker);
  expect(health.replace(/\n+$/, "")).toBe(expectedHealth);
}

test("fixture assertions accept trailing line feeds", () => {
  assertFixtureValues(`${expectedMarker}\n\n`, `${expectedHealth}\n\n`);
});

test.each([" ", "\t", "\r"])("fixture assertions reject trailing whitespace %j", (suffix) => {
  expect(() => assertFixtureValues(`${expectedMarker}${suffix}\n`, expectedHealth)).toThrow();
  expect(() => assertFixtureValues(expectedMarker, `${expectedHealth}${suffix}\n`)).toThrow();
});

test("the lifecycle marker and health fixture are present", async () => {
  const marker = await Bun.file(new URL("./message.txt", import.meta.url)).text();
  const health = await Bun.file(new URL("./health.txt", import.meta.url)).text();

  assertFixtureValues(marker, health);
});

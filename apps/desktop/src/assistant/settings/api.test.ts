import { readFileSync } from "node:fs";
import { expect, test } from "bun:test";
import { TIMING_CONFIG_KEYS } from "./api";

// Review r1 F-051: the keys the tab sends to `config set` are spelled by hand; keryx refuses any it does not list.
test("every key the settings tab sends to `config set` is one keryx settles", () => {
  const source = readFileSync(new URL("../../../../../src/assistant/config-write.ts", import.meta.url), "utf8");
  const listed = /export const SETTABLE_CONFIG_KEYS = \[([^\]]*)\]/.exec(source)?.[1] ?? "";
  for (const key of TIMING_CONFIG_KEYS) expect(listed).toContain(`"${key}"`);
});

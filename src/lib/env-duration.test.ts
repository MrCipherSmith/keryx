import { expect, test } from "bun:test";
import { parseEnvDurationMs } from "./env-duration";

test("a number is milliseconds, a unit is read, and anything else is no length of time", () => {
  for (const [raw, ms] of [["1500", 1_500], ["0", 0], ["2s", 2_000], [" 30m ", 1_800_000], ["1.5h", 5_400_000], ["250ms", 250], ["5 M", 300_000]] as const) {
    expect(parseEnvDurationMs(raw)).toBe(ms);
  }
  for (const raw of ["", "soon", "-5", "30x", "1h30m", "1e9", "m", "9".repeat(30)]) expect(parseEnvDurationMs(raw)).toBeUndefined();
});

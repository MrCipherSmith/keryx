import { expect, test } from "bun:test";
import { entryAdmitsBusyPolicy } from "./busy-policy";

test("an invocation waits for the idle boundary only when its catalogue entry lets the command wait", () => {
  expect(entryAdmitsBusyPolicy({ busyPolicy: "queue-at-idle" }, "queue-at-idle")).toBe(true);
  for (const busyPolicy of ["reject", "read-only"] as const) expect(entryAdmitsBusyPolicy({ busyPolicy }, "queue-at-idle")).toBe(false);
  // Asking to be refused while busy needs no leave from any entry.
  for (const busyPolicy of ["reject", "read-only", "queue-at-idle"] as const) expect(entryAdmitsBusyPolicy({ busyPolicy }, "reject")).toBe(true);
});

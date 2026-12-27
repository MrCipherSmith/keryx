import { expect, test } from "bun:test";
import { formatAuditLine } from "./audit-log";
import { buildAuditEvent, classifyMutatingOutcome } from "./output-channel-logic";

// --- AC6: mutating-action outcome classification + exactly-one-line shape.

test("classifyMutatingOutcome: exit code 0 is success", () => {
  expect(classifyMutatingOutcome(0)).toBe("success");
});

test("classifyMutatingOutcome: any non-zero exit code is failure", () => {
  expect(classifyMutatingOutcome(1)).toBe("failure");
  expect(classifyMutatingOutcome(127)).toBe("failure");
});

test("AC6: buildAuditEvent + formatAuditLine produce exactly one line for a successful mutating action", () => {
  const event = buildAuditEvent("user", "keryx.init", 0);
  const line = formatAuditLine({ ...event, timestamp: "2026-08-20T22:00:00.000Z" });
  expect(line.split("\n").length).toBe(1);
  expect(line).toContain("action=keryx.init");
  expect(line).toContain("outcome=success");
});

test("AC6: buildAuditEvent + formatAuditLine produce exactly one line for a FAILED mutating action (an error is still one line, never zero)", () => {
  const event = buildAuditEvent("extension", "keryx.init", 1, "exit code 1");
  const line = formatAuditLine({ ...event, timestamp: "2026-08-20T22:00:00.000Z" });
  expect(line.split("\n").length).toBe(1);
  expect(line).toContain("outcome=failure");
  expect(line).toContain("detail=exit code 1");
});

test("AC6: buildAuditEvent omits detail when not provided", () => {
  const event = buildAuditEvent("user", "keryx.refresh", 0);
  expect("detail" in event).toBe(false);
});

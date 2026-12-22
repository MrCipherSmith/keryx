import { test, expect } from "bun:test";
import { assertTransition, canTransition, isTerminalFlowStatus } from "./machine";
import type { FlowStatus } from "./types";

test("allows the canonical lifecycle path", () => {
  expect(canTransition("initializing", "ready")).toBe(true);
  expect(canTransition("ready", "in-progress")).toBe(true);
  expect(canTransition("in-progress", "implemented")).toBe(true);
  expect(canTransition("implemented", "completing")).toBe(true);
  expect(canTransition("completing", "done")).toBe(true);
  expect(canTransition("completing", "in-progress")).toBe(true); // failed gates
});

test("rejects shortcuts and backward jumps", () => {
  expect(canTransition("initializing", "done")).toBe(false);
  expect(canTransition("ready", "implemented")).toBe(false);
  expect(canTransition("in-progress", "done")).toBe(false);
  expect(canTransition("done", "in-progress")).toBe(false);
  expect(() => assertTransition("ready", "done")).toThrow(/Invalid flow transition/);
});

test("blocked is reachable from anywhere except done", () => {
  expect(canTransition("initializing", "blocked")).toBe(true);
  expect(canTransition("completing", "blocked")).toBe(true);
  expect(canTransition("done", "blocked")).toBe(false);
  expect(canTransition("blocked", "blocked")).toBe(false);
});

// Flow 565 (AC3): `closed` is terminal and is entered only by `flow close`, never by `transition()`.
const ALL_STATUSES = ["initializing", "ready", "in-progress", "implemented", "completing", "done", "blocked", "closed"] as const;

test("closed has no way out and no way in through the machine", () => {
  for (const to of ALL_STATUSES) expect(canTransition("closed", to)).toBe(false);
  for (const from of ALL_STATUSES) expect(canTransition(from, "closed")).toBe(false);
  expect(() => assertTransition("in-progress", "closed")).toThrow(/Invalid flow transition/);
  expect(() => assertTransition("blocked", "closed")).toThrow(/Invalid flow transition/);
});

test("blocked is not reachable from closed, and no other source lost it", () => {
  expect(canTransition("closed", "blocked")).toBe(false);
  expect(() => assertTransition("closed", "blocked")).toThrow();
  for (const from of ["initializing", "ready", "in-progress", "implemented", "completing"] as const) {
    expect(canTransition(from, "blocked")).toBe(true);
  }
});

test("only done and closed are terminal", () => {
  // A Record, so a new status fails the type check until it is decided here.
  const terminal: Record<FlowStatus, boolean> = {
    initializing: false, ready: false, "in-progress": false, implemented: false, completing: false, blocked: false, done: true, closed: true,
  };
  for (const [status, expected] of Object.entries(terminal)) expect(isTerminalFlowStatus(status)).toBe(expected);
});

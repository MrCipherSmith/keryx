// The lines a shell prints about a session another instance holds. A session's title may have been
// written by another machine (a session restored from the Team Hub), so it is shown, never acted on.

import { expect, test } from "bun:test";
import { describeLeasedSession, describeSkippedSession } from "./lease-choice";
import type { SessionLeasedError, SkippedSession } from "./lease";

const ESC = "\u001b";
const ID = "0f1e2d3c-4b5a-4978-8695-a4b3c2d1e0f9";
const holder = { pid: 4242, host: "this-host", name: null, acquiredAt: "2026-12-08T12:00:00.000Z" };
const summary = { id: ID, title: `dirtymark${ESC}[2J‮ tail\nSession gone` };

test("the line for a held session shows a title's control sequences as text", () => {
  const line = describeLeasedSession({ summary, holder, state: "live" } as unknown as Pick<SessionLeasedError, "summary" | "holder" | "state">);
  expect(line).toContain("dirtymark\\x1b[2J\\u202e tail\\x0aSession gone");
  expect(line).not.toContain(ESC);
  expect(line).not.toContain("‮");
  expect(line.split("\n")).toHaveLength(1);
  expect(line).not.toContain("(stale)");
});

test("a stale holder is marked on both lines, a live one on neither", () => {
  const plain = { id: ID, title: "Deploy log review" };
  const leased = (state: "live" | "stale"): string =>
    describeLeasedSession({ summary: plain, holder, state } as unknown as Pick<SessionLeasedError, "summary" | "holder" | "state">);
  const skipped = (state: "live" | "stale"): string => describeSkippedSession({ summary: plain, holder, state } as unknown as SkippedSession);

  expect(leased("stale").endsWith(" (stale).")).toBe(true);
  expect(leased("live")).toBe(leased("stale").replace(" (stale).", "."));
  expect(skipped("stale").endsWith(" (stale)\n")).toBe(true);
  expect(skipped("live")).toBe(skipped("stale").replace(" (stale)\n", "\n"));
  expect(leased("live")).not.toContain("stale");
  expect(skipped("live")).not.toContain("stale");
});

test("the line for a skipped session does the same and stays one line", () => {
  const line = describeSkippedSession({ summary, holder, state: "stale" } as unknown as SkippedSession);
  expect(line).toContain("dirtymark\\x1b[2J\\u202e tail\\x0aSession gone");
  expect(line).not.toContain(ESC);
  expect(line).not.toContain("‮");
  expect(line.endsWith("\n")).toBe(true);
  expect(line).toContain("(stale)");
  expect(line.trimEnd().split("\n")).toHaveLength(1);
});

test("an ordinary title is printed as it is", () => {
  const line = describeLeasedSession({ summary: { id: ID, title: "Deploy log review — día 2" }, holder, state: "live" } as unknown as Pick<SessionLeasedError, "summary" | "holder" | "state">);
  expect(line).toContain("· Deploy log review — día 2 is open in");
});

import { expect, test } from "bun:test";
import type { QueueItem } from "./generated/types";
import { queueItemRemovable } from "./queue-item";

test("an operator removes a queued item of any kind and a suspended configuration change, nothing else", () => {
  const states: Record<QueueItem["state"], true> = { queued: true, admitted: true, applied: true, rejected: true, removed: true, suspended: true };
  const kinds: Record<QueueItem["kind"], true> = { message: true, command: true, config: true };
  const removable = (Object.keys(states) as QueueItem["state"][]).flatMap((state) => (Object.keys(kinds) as QueueItem["kind"][]).filter((kind) => queueItemRemovable({ state, kind })).map((kind) => `${state} ${kind}`));
  expect(removable).toEqual(["queued message", "queued command", "queued config", "suspended config"]);
});

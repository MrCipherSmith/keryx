import { expect, test } from "bun:test";
import { ROUTING_AVAILABILITY_TTL_MS } from "../harness/routing/snapshot-adapter";
import { sessionRoutingCatalogue } from "./routing-providers";

const now = Date.parse("2026-12-07T10:00:00.000Z");
const at = (ageMs: number): string => new Date(now - ageMs).toISOString();

test("a session's catalogue is the rows observed within the availability window", () => {
  const rows = [
    { name: "anthropic", models: ["model-a"], observedAt: at(1_000) },
    { name: "ollama", models: ["model-b"], observedAt: at(ROUTING_AVAILABILITY_TTL_MS + 1) },
    { name: "undated", models: ["model-c"] },
    { name: "future", models: ["model-d"], observedAt: at(-1_000) },
  ];
  expect(sessionRoutingCatalogue(rows, "anthropic", now)).toEqual([rows[0]!]);
});

test("the session's own provider is always present: the session is running on it", () => {
  const rows = [{ name: "ollama", models: ["model-b"], observedAt: at(1_000) }];
  expect(sessionRoutingCatalogue(rows, "anthropic", now)).toEqual([{ name: "anthropic", models: [] }, rows[0]!]);
  // A stale row for the session's provider is not served as current; the provider itself still is.
  const stale = [{ name: "anthropic", models: ["old-model"], observedAt: at(ROUTING_AVAILABILITY_TTL_MS + 1) }];
  expect(sessionRoutingCatalogue(stale, "anthropic", now)).toEqual([{ name: "anthropic", models: [] }]);
  // A status row for a provider whose credential was rejected is kept as it is, for routing to exclude by name.
  const failed = [{ name: "anthropic", models: [], authFailed: true, observedAt: at(1_000) }];
  expect(sessionRoutingCatalogue(failed, "anthropic", now)).toEqual(failed);
});

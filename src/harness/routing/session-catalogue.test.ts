import { expect, test } from "bun:test";
import { ROUTING_AVAILABILITY_TTL_MS } from "./snapshot-adapter";
import { ROUTING_CATALOGUE_RETRY_MS, createSessionRoutingCatalogue } from "./session-catalogue";
import type { FlatPickerProvider } from "./table";

const T0 = Date.parse("2026-11-04T00:00:00.000Z");
const at = (ms: number): string => new Date(ms).toISOString();

function harness(answers: Array<readonly FlatPickerProvider[] | Error>) {
  let clock = T0;
  const forced: boolean[] = [];
  let errors = 0;
  const catalogue = createSessionRoutingCatalogue(async (force) => {
    forced.push(force);
    const next = answers.shift();
    if (next === undefined || next instanceof Error) throw next ?? new Error("no answer left");
    return next;
  }, { now: () => clock, onError: () => { errors += 1; } });
  return { catalogue, forced, errors: () => errors, advance: (ms: number) => { clock += ms; } };
}

test("before any load there is nothing to route on", () => {
  expect(harness([]).catalogue.rows("anthropic")).toBeUndefined();
});

test("a loaded catalogue answers with its rows and always carries the session's own provider", async () => {
  const { catalogue } = harness([[{ name: "openrouter", models: ["vendor/model-a"], observedAt: at(T0) }]]);
  await catalogue.refresh();
  expect(catalogue.rows("anthropic")).toEqual([
    { name: "anthropic", models: [] },
    { name: "openrouter", models: ["vendor/model-a"], observedAt: at(T0) },
  ]);
  expect(catalogue.rows("openrouter")).toEqual([{ name: "openrouter", models: ["vendor/model-a"], observedAt: at(T0) }]);
});

test("rows that aged out of the availability window prove nothing for a new route, and a reload restores them", async () => {
  const { catalogue, advance, forced } = harness([
    [{ name: "openrouter", models: ["vendor/model-a"], observedAt: at(T0) }],
    [{ name: "openrouter", models: ["vendor/model-a"], observedAt: at(T0 + ROUTING_AVAILABILITY_TTL_MS) }],
  ]);
  await catalogue.refresh();
  advance(ROUTING_AVAILABILITY_TTL_MS);
  expect(catalogue.rows("anthropic")).toBeUndefined();
  // A route already selected still reads the older rows.
  expect(catalogue.rows("anthropic", { forActiveRoute: true })?.map((row) => row.name)).toEqual(["anthropic", "openrouter"]);
  await catalogue.refresh();
  expect(catalogue.rows("anthropic")?.map((row) => row.name)).toEqual(["anthropic", "openrouter"]);
  expect(forced).toEqual([false, false]);
});

test("concurrent refreshes share one load", async () => {
  const { catalogue, forced } = harness([[{ name: "ollama", models: ["m"], observedAt: at(T0) }]]);
  await Promise.all([catalogue.refresh(), catalogue.refresh(), catalogue.refresh()]);
  expect(forced).toEqual([false]);
});

test("a failed load is reported, not repeated at once, and retried after the pause", async () => {
  const { catalogue, forced, errors, advance } = harness([new Error("offline"), [{ name: "ollama", models: ["m"], observedAt: at(T0 + ROUTING_CATALOGUE_RETRY_MS) }]]);
  await catalogue.refresh();
  expect(errors()).toBe(1);
  await catalogue.refresh();
  expect(forced).toEqual([false]);
  advance(ROUTING_CATALOGUE_RETRY_MS);
  await catalogue.refresh();
  expect(forced).toEqual([false, false]);
  expect(catalogue.rows("ollama")?.[0]?.models).toEqual(["m"]);
});

test("an invalidation drops the rows held and forces the next load past the cache, even right after a failure", async () => {
  const { catalogue, forced } = harness([
    [{ name: "ollama", models: ["old"], observedAt: at(T0) }],
    new Error("offline"),
    [{ name: "ollama", models: ["new"], observedAt: at(T0) }],
  ]);
  await catalogue.refresh();
  catalogue.invalidate();
  expect(catalogue.rows("ollama")).toBeUndefined();
  await catalogue.refresh();
  // The forced load failed: the next one is still forced, and the failure pause does not hold an invalidation back.
  catalogue.invalidate();
  await catalogue.refresh();
  expect(forced).toEqual([false, true, true]);
  expect(catalogue.rows("ollama")?.[0]?.models).toEqual(["new"]);
});

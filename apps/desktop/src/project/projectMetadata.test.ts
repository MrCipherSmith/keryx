import { expect, test } from "bun:test";
import { parseProjectMetadata, recommendedCommands } from "./projectMetadata";

test("recommends separate actions for graph and Wiki drift", () => {
  const metadata = parseProjectMetadata({ schemaVersion: 1, project: "ready", graph: { state: "stale" }, wiki: { state: "stale", pending: true, actionable: 2 } });
  expect(recommendedCommands(metadata).map((item) => item.id)).toEqual(["graph-build", "wiki-freshness"]);
});

test("does not count disabled or unknown checks as recommendations", () => {
  const metadata = parseProjectMetadata({ schemaVersion: 1, project: "ready", graph: { state: "disabled" }, wiki: { state: "unknown" } });
  expect(recommendedCommands(metadata)).toEqual([]);
});

test("an invalid CLI response does not become a clean check", () => {
  expect(() => parseProjectMetadata({ schemaVersion: 2, project: "absent" })).toThrow();
});

test("Wiki pages already flagged by the report need review, not repeated recalculation", () => {
  expect(recommendedCommands(parseProjectMetadata({ schemaVersion: 1, project: "ready", graph: { state: "current" }, wiki: { state: "stale", pending: false, actionable: 2 } }))[0]?.id).toBe("wiki-report");
});

test("expired Wiki evidence needs a new report even when the old report had findings", () => {
  const report = parseProjectMetadata({ schemaVersion: 1, project: "ready", graph: { state: "current" }, wiki: { state: "stale", reportExpired: true, actionable: 2 } });
  expect(recommendedCommands(report)[0]?.id).toBe("wiki-freshness");
});

test("recommends Refresh for generated references and report review for prose", () => {
  const report = parseProjectMetadata({ schemaVersion: 1, project: "ready", graph: { state: "current" }, wiki: { state: "stale", actionable: 3, references: 2 } });
  expect(recommendedCommands(report).map((item) => item.id)).toEqual(["wiki-refresh", "wiki-report"]);
});

test("defers reference refresh until the graph is current without hiding prose review", () => {
  for (const state of ["stale", "missing", "unknown", "disabled"]) {
    const report = parseProjectMetadata({ schemaVersion: 1, project: "ready", graph: { state }, wiki: { state: "stale", actionable: 3, references: 2 } });
    const ids = recommendedCommands(report).map((item) => item.id);
    expect(ids).toEqual(state === "stale" || state === "missing" ? ["graph-build", "wiki-report"] : ["wiki-report"]);
  }
});

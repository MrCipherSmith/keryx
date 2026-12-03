import { expect, test } from "bun:test";
import { parseSyncPreview } from "./SyncPreview";
import { parseSyncResult } from "./SyncResult";

test("preview preserves the decisions per layer and refuses incomplete plans", () => {
  const layers = ["gdgraph", "gdwiki", "memory"].map((module) => ({ module, action: "build", reason: "no-baseline" }));
  const plan = { schemaVersion: 1, status: "planned", head: "a".repeat(40), layers, limitations: [] };
  expect(parseSyncPreview(plan).layers).toEqual(layers);
  expect(() => parseSyncPreview({ ...plan, layers: layers.slice(1) })).toThrow("Incomplete sync plan");
});

test("the terminal footer does not turn a partial or missing result into success", () => {
  expect(parseSyncResult('diagnostics\r\nKERYX_SYNC_RESULT {"schemaVersion":1,"layers":{"gdgraph":"built","gdwiki":"blocked"}}\r\n')).toEqual([
    { module: "gdgraph", detail: "Built" },
    { module: "gdwiki", detail: "Blocked by Wiki source check" },
    { module: "memory", detail: "No result recorded" },
  ]);
  expect(() => parseSyncResult("terminal closed")).toThrow("No structured result");
});

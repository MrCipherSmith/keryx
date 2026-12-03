import type { ProjectMetadata } from "../../../../src/contracts/project-metadata";

type Layer = Extract<ProjectMetadata, { project: "ready" }>["graph"];
export type Recommendation = { id: string; reason?: string };

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function layer(value: unknown): value is Layer {
  return object(value) && typeof value.state === "string" &&
    ["disabled", "missing", "current", "stale", "unknown"].includes(value.state) &&
    (value.reason === undefined || typeof value.reason === "string") &&
    (value.pending === undefined || typeof value.pending === "boolean") &&
    (value.reportExpired === undefined || typeof value.reportExpired === "boolean") &&
    (value.actionable === undefined || (typeof value.actionable === "number" && Number.isSafeInteger(value.actionable) && value.actionable >= 0)) &&
    (value.references === undefined || (typeof value.references === "number" && Number.isSafeInteger(value.references) &&
      value.references >= 0 && typeof value.actionable === "number" && value.references <= value.actionable));
}

export function parseProjectMetadata(value: unknown): ProjectMetadata {
  if (object(value) && value.schemaVersion === 1) {
    if (value.project === "absent") return { schemaVersion: 1, project: "absent" };
    if (value.project === "incomplete" && typeof value.reason === "string") return { schemaVersion: 1, project: "incomplete", reason: value.reason };
    if (value.project === "ready" && layer(value.graph) && layer(value.wiki)) {
      const extra: { health?: Layer; testing?: Layer; memory?: Layer } = {};
      for (const key of ["health", "testing", "memory"] as const) {
        const status = value[key];
        if (status === undefined) continue;
        if (!layer(status)) throw new Error(`Invalid ${key} metadata status.`);
        extra[key] = status;
      }
      return { schemaVersion: 1, project: "ready", graph: value.graph, wiki: value.wiki, ...extra };
    }
  }
  throw new Error("The selected Keryx CLI did not return a compatible metadata status.");
}

export function recommendedCommands(report: ProjectMetadata | undefined): Recommendation[] {
  if (!report) return [];
  if (report.project === "absent") return [{ id: "init", reason: "Metaproject is not initialized." }];
  if (report.project === "incomplete") return [{ id: "update", reason: report.reason }];
  const { graph, wiki } = report;
  const items: Recommendation[] = [];
  if (graph.state === "missing" || graph.state === "stale") items.push({ id: "graph-build", reason: graph.reason });
  if (wiki.state === "missing" || (wiki.state === "stale" && (wiki.pending || wiki.reportExpired || !wiki.actionable))) {
    items.push({ id: "wiki-freshness", reason: wiki.reason });
  } else if (wiki.state === "stale" && wiki.actionable) {
    const references = wiki.references ?? 0;
    const sourceUnavailable = graph.state === "unknown" || graph.state === "disabled";
    const review = sourceUnavailable ? wiki.actionable : wiki.actionable - references;
    if (references > 0 && graph.state === "current") {
      items.push({ id: "wiki-refresh", reason: `${references} Wiki page(s) have stale generated references.` });
    }
    if (review > 0) items.push({ id: "wiki-report", reason: `${review} Wiki page(s) need review.` });
  }
  for (const [id, status] of [["health-run", report.health], ["test-analyze", report.testing], ["memory-index", report.memory]] as const) {
    if (status?.state === "stale" || status?.state === "missing") items.push({ id, reason: status.reason });
  }
  return items;
}

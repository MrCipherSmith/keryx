export type ProjectMetadataLayer = {
  state: "disabled" | "missing" | "current" | "stale" | "unknown";
  reason?: string;
  pending?: boolean;
  actionable?: number;
  references?: number;
  reportExpired?: boolean;
};

export type ProjectMetadata = { schemaVersion: 1 } & (
  | { project: "absent" }
  | { project: "incomplete"; reason: string }
  | { project: "ready"; graph: ProjectMetadataLayer; wiki: ProjectMetadataLayer;
      health?: ProjectMetadataLayer; testing?: ProjectMetadataLayer; memory?: ProjectMetadataLayer }
);

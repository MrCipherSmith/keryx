export type Severity = "error" | "warning" | "info";
export type Priority = "P0" | "P1" | "P2" | "P3";

export type SourceId =
  | "eslint"
  | "oxlint"
  | "typescript"
  | "tests"
  | "coverage"
  | "dependencyAudit"
  | "sonarqube"
  | "complexity";

export type SourceMode = "auto" | "run" | "import" | "disabled";
export type SourceStatus =
  | "available"
  | "missing"
  | "configured-but-failed"
  | "skipped";

export type SourceConfig = { mode: SourceMode; required: boolean };

export type HealthConfig = {
  schemaVersion: number;
  ignore: {
    paths: string[];
  };
  sources: Record<string, SourceConfig>;
  metrics: {
    coverageTarget: number;
    coverageSoftFloor: number;
    complexityThreshold: number;
    churnWindowDays: number;
    // D1: files with hotspot score > threshold are counted as "hot". Inert
    // while `scoring.hotspotWeight` is 0 (the default).
    hotspotThreshold: number;
  };
  scoring: {
    priorityWeights: Record<Priority, number>;
    coverageWeight: number;
    complexityWeight: number;
    normalizePerLoc: number;
    // D1: additive hotspot penalty weight. DEFAULT 0 ⇒ the hotspot term is
    // exactly 0 and the health score stays byte-identical to pre-D1.
    hotspotWeight: number;
  };
  gate: {
    failOnPriorities: Priority[];
    failOnRegressionDrop: number;
    warnOnRegressionDrop: number;
    failOnMissingRequiredSource: boolean;
  };
  /**
   * Set only by `loadHealthConfig` (`config.ts`) when `health.config.json`
   * EXISTS but could not be read as a mergeable object (T59: `null`, a
   * non-object payload, or unparseable JSON) -- never for an absent file.
   * Mirrors `SecurityConfig.configUnreadable` (`src/security/types.ts`, T35/T54)
   * in name, shape, and the condition that sets it. `gate`/`sources[*].required`
   * are already forced to their strictest values in that branch (T59); this
   * flag lets `computeGate` (`gate.ts`) surface a discrete, constant,
   * leak-safe reason for why, rather than leaving that only readable from this
   * loader's source (T64).
   */
  configUnreadable?: boolean;
};

// D1: a single file's git-churn × complexity hotspot record (specification.md
// §7.1). Additive/nullable in artifacts.
export type FileHotspot = {
  file: string;
  churn: number;
  complexity: number;
  score: number;
};

export type FindingScope = {
  project: string;
  module: string | null;
  file: string | null;
  entity: string | null;
  skill: string | null;
};

export type Finding = {
  schemaVersion: number;
  id: string;
  source: string;
  severity: Severity;
  priority: Priority;
  category: string;
  message: string;
  file: string | null;
  line: number | null;
  symbol: string | null;
  scope: FindingScope;
  suggestedAction: string | null;
  provenance: {
    command: string | null;
    toolVersion: string | null;
    rawLog: string | null;
  };
};

export type RawSourceResult = {
  source: string;
  command: string | null;
  toolVersion: string | null;
  exitCode: number | null;
  rawPath: string;
  content: string;
  imported: boolean;
};

export type ScopeKind =
  | "project"
  | "module"
  | "component"
  | "file"
  | "skill";

export type ScopeMetrics = {
  key: string;
  kind: ScopeKind;
  name: string;
  loc: number;
  findingCounts: {
    total: number;
    bySeverity: Record<Severity, number>;
    byPriority: Record<Priority, number>;
    bySource: Record<string, number>;
  };
  coverage: number | null;
  churn: number | null;
  complexity: { max: number; aboveThreshold: number } | null;
  // D1: aggregate hotspot score (sum of member files' churn×complexity).
  // Additive/optional/nullable — `null` when no source files contribute a
  // hotspot, absent from pre-D1 (schemaVersion 1) callers/fixtures.
  hotspot?: number | null;
  health_score: number;
  risk_score: number;
  trend: "improved" | "stable" | "regressed" | "unknown";
  regression_score: number;
};

export type GateStatus = "pass" | "warn" | "incomplete" | "fail";
/**
 * How much of the configured picture this gate actually saw.
 *
 * F-240-03 (flow 240 T7): this used to be derived from broken REQUIRED sources
 * alone, so a `dependencyAudit` that never ran -- the tool absent, or the
 * command unable to produce results -- reported `complete`. A source that ran
 * and found nothing and a source that never ran are different facts, and the
 * gate's own vocabulary has to be able to say which; `partial` is that word.
 *
 * - `complete`   -- every source the config enables ran and parsed.
 * - `partial`    -- every REQUIRED source ran, but at least one enabled
 *                   OPTIONAL source did not produce a result (tool missing,
 *                   excluded by a `--sources` filter, or configured-but-failed).
 *                   Never escalates `status` by itself: whether a missing
 *                   optional source should BLOCK is the question
 *                   `sources[*].required` already answers. It only stops the
 *                   report claiming a completeness it does not have.
 * - `incomplete` -- a REQUIRED source did not run or did not parse. Unchanged;
 *                   `status` is escalated to `incomplete` on the same condition.
 *
 * A source with `mode: "disabled"` is NOT counted against completeness: an
 * operator turning a check off is a configuration fact, not an unmeasured check.
 */
export type CoverageStatus = "complete" | "partial" | "incomplete";
export type GateResult = {
  status: GateStatus;
  reasons: string[];
  /** Optional only so reports written before truthful coverage remain readable. */
  coverage?: CoverageStatus;
};

export type SourceRunInfo = {
  source: string;
  status: SourceStatus;
  mode: SourceMode;
  required: boolean;
  imported: boolean;
  command: string | null;
  toolVersion: string | null;
  findings: number;
  execution?: "completed" | "failed" | "not-run";
  parse?: "parsed" | "failed" | "not-run";
  exitCode?: number | null;
  error?: string;
  /** Copied from the adapter by `runAdapter`; see `SourceCapability`. */
  capability?: SourceCapability;
  /**
   * Set when a `--sources` filter left this source out. A filtered source was
   * not looked at by choice of this run, so the gate never excuses it on a
   * sibling's behalf (a source filter cannot report a clean gate).
   */
  filtered?: true;
};

import type { WikiFreshnessMetric } from "./metrics/wiki-freshness";

export type HealthReport = {
  schemaVersion: number;
  generatedAt: string;
  scope: string;
  strict: boolean;
  gitRef: string | null;
  gate: GateResult;
  /** The verdict over every finding, when `gate` and `findings` cover only the changed files (`health run --changed`). */
  projectGate?: GateResult;
  sources: SourceRunInfo[];
  metrics: ScopeMetrics[];
  findings: Finding[];
  // D1: project-level hotspot ranking (churn×complexity, desc). Additive and
  // nullable — omitted from older (schemaVersion 1) reports.
  hotspots?: FileHotspot[];
  // LWG-15 (flow 228): documentation freshness beside lint, types and tests.
  // Optional and additive, exactly as `hotspots` was: a report written before
  // this field existed loads and renders unchanged. Absent means NOT MEASURED
  // — never "nothing is stale".
  wikiFreshness?: WikiFreshnessMetric;
  /**
   * The sources whose output shaped this report's scores: sources that
   * produced a result, plus coverage whenever its data was applied. The one
   * definition a baseline records, whether written by `health run` or
   * `health baseline update`. Absent in reports written before it existed.
   */
  scoredSources?: string[];
  runId?: string;
  provenance?: {
    commit: string | null;
    branch: string | null;
    worktree: string | null;
    sources: Array<{
      name: string;
      path: string | null;
      timestamp: string | null;
      reliability: "exact" | "estimated" | "unknown";
    }>;
  };
};

export type ScopeSelector =
  | { kind: "project" }
  | { kind: "module"; name: string }
  | { kind: "file"; path: string }
  | { kind: "changed"; since: string | null };

export type HealthContext = {
  cwd: string;
  config: HealthConfig;
  strict: boolean;
  scopeSelector: ScopeSelector;
  changedFiles: string[] | null;
  sourceFiles: string[];
  moduleOf: (file: string) => string | null;
};

/**
 * What a source measures, when more than one tool can measure it. The gate
 * groups sources by this, not by id: `sources.eslint.required` means "this
 * project is linted", and any adapter declaring `"lint"` can satisfy it.
 */
export type SourceCapability = "lint";

export interface SourceAdapter {
  id: SourceId;
  capability?: SourceCapability;
  detect(ctx: HealthContext): Promise<SourceStatus>;
  run(ctx: HealthContext): Promise<RawSourceResult>;
  import(ctx: HealthContext): Promise<RawSourceResult>;
  parse(raw: RawSourceResult, ctx: HealthContext): Finding[];
  validate?(raw: RawSourceResult): { valid: boolean; format?: string; error?: string };
}

export type HealthRunInput = {
  cwd: string;
  scope?: ScopeSelector;
  strict?: boolean;
  sources?: string[];
  runId?: string;
  provenance?: HealthReport["provenance"];
};
export type HealthRunResult = {
  report: HealthReport;
  markdownPath: string;
  jsonPath: string;
};

export type HealthStatusInput = { cwd: string };
export type HealthStatusResult = {
  enabled: boolean;
  lastRunAt: string | null;
  gate: GateStatus | null;
  sources: Array<{ source: string; status: SourceStatus }>;
  projectScore: number | null;
  /** Deprecated compatibility alias for decliningScopes. */
  regressions: number;
  decliningScopes: number;
  regressedScopes: number;
};

export type HealthGateInput = {
  cwd: string;
  strictWarn?: boolean;
  /** Answer for every file, also when the last run was `--changed`: completing a flow must not pass on a narrower run. */
  wholeProject?: boolean;
};
export type HealthGateResult = { status: GateStatus; exitCode: number; reasons: string[] };

export type HealthSourcesInput = { cwd: string };
export type HealthSourcesResult = {
  sources: Array<{
    source: string;
    mode: SourceMode;
    required: boolean;
    status: SourceStatus;
  }>;
};

export type HealthExplainInput = { cwd: string; target: string };
export type HealthExplainResult = {
  target: string;
  found: boolean;
  metrics: ScopeMetrics | null;
  findings: Finding[];
};

export type HealthBaselineInput = { cwd: string; scope?: ScopeSelector };
export type HealthBaselineResult = {
  updated: string[];
  path: string;
  /** Set when nothing was written, with the reason. */
  refused?: string;
};

export interface CodeHealthService {
  run(input: HealthRunInput): Promise<HealthRunResult>;
  status(input: HealthStatusInput): Promise<HealthStatusResult>;
  gate(input: HealthGateInput): Promise<HealthGateResult>;
  sources(input: HealthSourcesInput): Promise<HealthSourcesResult>;
  explain(input: HealthExplainInput): Promise<HealthExplainResult>;
  updateBaseline(input: HealthBaselineInput): Promise<HealthBaselineResult>;
}

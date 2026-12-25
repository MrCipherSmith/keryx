/** What a run of `keryx skills overlay` takes and reports. */
import type { ImportSecurity } from "./import-skills";
import type { SkippedSource } from "./overlay-source";

export type SyncOverlayOptions = {
  projectRoot: string;
  command: "install" | "update";
  /** Required to install; an update without it reads the recorded source. */
  from?: string | undefined;
  ref?: string | undefined;
  path?: string | undefined;
  dryRun?: boolean | undefined;
  /** Replace edited and local packages and rules. */
  force?: boolean | undefined;
  allowFlagged?: boolean | undefined;
  tempRoot?: string | undefined;
};

export type OverlayRowStatus =
  | "installed"
  | "would-install"
  | "updated"
  | "would-update"
  | "removed"
  | "would-remove"
  | "unchanged"
  | "adopted"
  | "modified"
  | "orphaned"
  | "local"
  | "refused"
  | "would-refuse"
  | "skipped";

export type RowOutcome = { status: OverlayRowStatus; reason?: string; security?: ImportSecurity };
export type OverlayPackageRow = { module: string; name: string; path: string } & RowOutcome;
export type OverlayRuleRow = { ref: string; path: string } & RowOutcome;

export type OverlayResult = {
  schemaVersion: 1;
  outcome: "ok" | "refused";
  command: "install" | "update";
  dryRun: boolean;
  force: boolean;
  source: string;
  ref?: string;
  commit?: string;
  path?: string;
  packages: OverlayPackageRow[];
  rules: OverlayRuleRow[];
  skipped: SkippedSource[];
};

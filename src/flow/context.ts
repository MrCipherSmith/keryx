import { readFile } from "node:fs/promises";
import path from "node:path";
import { pathExists } from "../lib/fs";
import { loadMemoryConfig } from "../memory/config";
import { renderProceduralMemoryForScope } from "../memory/inject";
import { acceptedCurrentSearchFilters } from "../memory/relevant";
import { renderMemorySearchReport, renderMemorySearchReportMarkdown } from "../memory/report";
import { searchEntries } from "../memory/search";
import { collectEntries } from "../memory/store";
import type { TrackerAdapter, TrackerRef } from "./types";

/** What stands under Agent Findings until somebody writes there. */
export const AGENT_FINDINGS_PLACEHOLDER = "_(flow-init skill appends here)_";

// Deterministic context collection for `flow init` (spec section 5, D7).
// The flow-init skill layers cognitive work (formalization, brainstorm,
// interview) on top of this.

export async function collectContext(input: {
  cwd: string;
  title: string;
  issueRef: TrackerRef | null;
  issueUrl: string | null;
  tracker: TrackerAdapter | null;
  now: Date;
}): Promise<{ markdown: string; notes: string[]; issueTitle: string | null }> {
  const { cwd, title, issueRef, issueUrl, tracker, now } = input;
  const notes: string[] = [];
  const sections: string[] = [];
  let issueTitle: string | null = null;

  // 1. Issue body via tracker adapter.
  if (issueRef && tracker) {
    const issue = await tracker.fetchIssue(issueRef);
    if (issue) {
      issueTitle = issue.title || null;
      sections.push(
        `## Source Issue\n\n${issueUrl}\n\n### ${issue.title}\n\n${issue.body || "(empty body)"}`,
      );
      notes.push(`issue fetched: ${issueRef.repo}#${issueRef.number}`);
    } else {
      sections.push(`## Source Issue\n\n${issueUrl}\n\n_(could not fetch issue body)_`);
      notes.push("issue fetch failed; add the body manually");
    }
  } else if (issueUrl) {
    sections.push(`## Source Issue\n\n${issueUrl}\n\n_(tracker unavailable; add the body manually)_`);
    notes.push("tracker unavailable (gh missing or unauthenticated)");
  }

  // 2. Related memory (accepted first, deterministic ranking).
  // AFC-25 / AC6: routed through the provenance-preserving report formatter
  // (report.ts renderMemorySearchReport + renderMemorySearchReportMarkdown)
  // instead of building inline markdown straight from scored entries. The
  // report formatter carries claimType, scope, version, confidence,
  // provenance, author, confirmedBy and caveat -- with the explicit
  // "unknown" sentinel when a source is absent -- so the live handoff path
  // preserves the same evidence the compression stage produces, rather than
  // dropping it. This call is pure (no report is written to disk); only its
  // Markdown rendering is used.
  //
  // T20 finding 4 (flow 234 review, MAJOR): rendered with
  // `includeHeader: false` -- the full renderer's `# memory search report:
  // ...` heading nested a top-level heading inside this section's own `##
  // Related Memory`, its `runId` named a run that this pure/no-write call
  // never actually persisted, its `generatedAt` duplicated the timestamp the
  // outer context markdown already states three lines above, and its
  // `query:` line just restated the flow title again. None of that preamble
  // carries information a model reading this document doesn't already have;
  // only the result payload below does.
  try {
    const config = await loadMemoryConfig(cwd);
    const entries = await collectEntries(cwd);
    const filters = acceptedCurrentSearchFilters(now, { limit: 5 });
    const results = searchEntries(entries, title, filters, config, now);
    if (results.length > 0) {
      const report = renderMemorySearchReport({
        runId: "flow-context-related-memory",
        generatedAt: now,
        search: { schemaVersion: 1, query: title, results },
        filters,
      });
      sections.push(
        `## Related Memory\n\n${renderMemorySearchReportMarkdown(report, { includeHeader: false }).trimEnd()}`,
      );
      notes.push(`memory: ${results.length} related entries`);
    }
  } catch {
    // memory module absent - fine
  }

  // 2b. Procedural memory injection (C3, AC-C8): splice accepted/current
  // procedural memory for this task scope into the assembled prompt. Empty
  // scope ⇒ empty block ⇒ the prompt is byte-for-byte unchanged.
  try {
    const proceduralBlock = await renderProceduralMemoryForScope(
      cwd,
      { module: null, target: title, files: [] },
      now,
    );
    if (proceduralBlock.trim().length > 0) {
      sections.push(proceduralBlock.trimEnd());
      notes.push("memory: procedural block injected");
    }
  } catch {
    // memory module absent - fine
  }

  // 3. gdgraph artifacts.
  const graphRefs: string[] = [];
  for (const rel of [
    ".metaproject/data/gdgraph/artifacts/summary.md",
    ".metaproject/data/gdgraph/artifacts/module-map.json",
  ]) {
    if (await pathExists(path.join(cwd, rel))) {
      graphRefs.push(`- \`${rel}\``);
    }
  }
  if (graphRefs.length > 0) {
    sections.push(`## Code Graph\n\n${graphRefs.join("\n")}\n\nUse \`keryx gdgraph affected <file>\` for blast radius.`);
  }

  // 4. Health status.
  const healthLatest = path.join(cwd, ".metaproject", "data", "health", "artifacts", "latest.json");
  if (await pathExists(healthLatest)) {
    try {
      const report = JSON.parse(await readFile(healthLatest, "utf8")) as {
        gate?: { status?: string };
        generatedAt?: string;
      };
      sections.push(
        `## Code Health\n\n- gate: ${report.gate?.status ?? "unknown"} (as of ${report.generatedAt ?? "?"})\n- refresh: \`keryx health run\``,
      );
    } catch {
      // ignore corrupt report
    }
  }

  // 5. Enabled modules.
  const manifestPath = path.join(cwd, ".metaproject", "metaproject.json");
  if (await pathExists(manifestPath)) {
    try {
      const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
        modules?: Record<string, { enabled?: boolean }>;
      };
      const enabled = Object.entries(manifest.modules ?? {})
        .filter(([, config]) => config?.enabled)
        .map(([name]) => name);
      if (enabled.length > 0) {
        sections.push(`## Enabled Metaproject Modules\n\n${enabled.map((name) => `- ${name}`).join("\n")}`);
      }
    } catch {
      // ignore
    }
  }

  const markdown = `# Context

Collected deterministically by \`keryx flow init\` at ${now.toISOString()}.
The flow-init skill enriches this with formalization, brainstorm results, and
interview answers.

${sections.join("\n\n") || "_No deterministic context available yet._"}

## Agent Findings

${AGENT_FINDINGS_PLACEHOLDER}
`;

  return { markdown, notes, issueTitle };
}

// The title bar's Project menu: keryx init / update, the wiki commands, and wiki enrich (its own dialog).

import { useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { Menu, type MenuItem } from "../components/Menu";
import { Dialog } from "../components/ui";
import { SyncPreview } from "./SyncPreview";
import { ProjectCommandDialog, type ParameterCommand } from "./ProjectCommandDialog";
import { SyncResult } from "./SyncResult";
import { commandLine, PROJECT_COMMANDS } from "./projectCommands";
import { recommendedCommands } from "./projectMetadata";
import type { useProjectMetadata } from "./useProjectMetadata";
import type { RunProjectCommand } from "./useProjectRunner";

const QUICK_COMMANDS = new Set(["init", "update", "graph-build", "wiki-status", "wiki-freshness", "wiki-refresh", "wiki-collect"]);

export function ProjectMenu({ run, onEnrich, metadata, recheck, onBrowse, syncPreviewCwd }: {
  run: RunProjectCommand;
  syncPreviewCwd?: string;
  onEnrich: () => void;
  metadata?: ReturnType<typeof useProjectMetadata>["result"];
  recheck?: () => void;
  onBrowse?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [parameter, setParameter] = useState<ParameterCommand>();
  const [syncResult, setSyncResult] = useState<{ code: number | null; tabId: number }>();
  const applySync = () => {
    setSyncOpen(false);
    void run(["sync", "--apply", "--desktop-result"], "keryx sync --apply", (code, tabId) => {
      recheck?.();
      setSyncResult({ code, tabId });
    });
  };

  const btn = useRef<HTMLButtonElement>(null);
  const report = metadata?.report;
  const recommended = recommendedCommands(report);
  const entry = (c: (typeof PROJECT_COMMANDS)[number], reason?: string): MenuItem => ({
    id: c.id,
    label: c.label,
    description: reason || <span className="mono truncate">{commandLine(c.args)}</span>,
    icon: c.group === "Wiki" ? "file" : "play",
    onSelect: () => void run(c.args, commandLine(c.args), recheck),
  });
  const attention = recommended.flatMap(({ id, reason }) => {
    const command = PROJECT_COMMANDS.find((item) => item.id === id);
    return command ? [entry(command, reason)] : [];
  });
  const ordinary = (group: (typeof PROJECT_COMMANDS)[number]["group"]) => PROJECT_COMMANDS
    .filter((c) => c.group === group && (c.quick || QUICK_COMMANDS.has(c.id)))
    .filter((c) => c.id !== "sync-preview" || !syncPreviewCwd)
    .filter((c) => c.id !== "init" || !report || report.project === "absent")
    .filter((c) => !recommended.some((item) => item.id === c.id))
    .map((c) => entry(c));
  const unknown = report?.project === "ready" && [report.graph, report.wiki, report.health, report.testing, report.memory].some((layer) => layer?.state === "unknown");
  const items: MenuItem[] = [
    ...(attention.length ? [{ kind: "header", id: "h-attention", label: "Needs attention" } as const, ...attention] : []),
    ...(metadata?.error || unknown ? [{ id: "metadata-retry", label: "Recheck metadata", description: metadata?.error ?? "Some metadata could not be verified.", onSelect: () => recheck?.() }] : []),
    { kind: "header", id: "h-project", label: "Project" },
    ...ordinary("Project"),
    { id: "sync-apply", label: syncPreviewCwd ? "Preview metadata sync…" : "Apply metadata sync…",
      description: "Review graph, Wiki and memory updates", icon: "play", onSelect: () => setSyncOpen(true) },
    { kind: "header", id: "h-graph", label: "Graph" },
    ...ordinary("Graph"),
    { id: "graph-affected", label: "Analyze file dependencies…", icon: "search", onSelect: () => setParameter("affected") },
    { kind: "separator", id: "s-wiki" },
    { kind: "header", id: "h-wiki", label: "Wiki" },
    ...ordinary("Wiki"),
    { id: "wiki-refresh-page", label: "Refresh a Wiki page…", icon: "file", onSelect: () => setParameter("wiki-page") },
    { id: "wiki-enrich", label: "Wiki enrich…", description: "Fill draft pages with a model: one job or waves", icon: "wand", onSelect: onEnrich },
    { kind: "header", id: "h-quality", label: "Quality and knowledge" },
    ...ordinary("Quality"),
    ...ordinary("Knowledge"),
    ...(onBrowse ? [{ id: "browse-run", label: "Find more commands…", icon: "search" as const, onSelect: onBrowse }] : []),
  ];
  return (
    <>
      <button
        ref={btn}
        className="palette-btn"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        title="Project maintenance commands"
      >
        <Icon name="play" size={13} />
        <span>Run</span>
        {attention.length > 0 && <span className="project-run-badge" aria-label={`${attention.length} actions need attention`}>{attention.length}</span>}
        <Icon name="chevronDown" size={12} />
      </button>
      {open ? <Menu anchor={btn.current} items={items} onClose={() => setOpen(false)} label="Project commands" width={340} /> : null}
      {parameter && <ProjectCommandDialog kind={parameter} onClose={() => setParameter(undefined)} onRun={(args) => {
        setParameter(undefined);
        void run(args, commandLine(args), recheck);
      }} />}
      {syncResult && <SyncResult key={syncResult.tabId} {...syncResult} onClose={() => setSyncResult(undefined)} />}
      {syncOpen && syncPreviewCwd && <SyncPreview cwd={syncPreviewCwd} onClose={() => setSyncOpen(false)} onApply={applySync} />}
      {syncOpen && !syncPreviewCwd && (
        <Dialog title="Apply metadata sync?" onClose={() => setSyncOpen(false)} footer={<>
          <button type="button" className="btn" onClick={() => setSyncOpen(false)}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={() => {
            setSyncOpen(false);
            void run(["sync", "--apply"], "keryx sync --apply", recheck);
          }}>Apply sync</button>
        </>}>
          <p>Update the graph, Wiki and memory artifacts that have drifted. This writes to the current project. It does not run Wiki Enrich.</p>
          <p>Choose Preview metadata sync first if you want to inspect the changes.</p>
        </Dialog>
      )}
    </>
  );
}

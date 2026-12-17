import { useMemo, useState } from "react";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { buildTree, visibleRows, type FileNode } from "../panels/fileTree";
import type { ChangeStatus, CompareFile } from "./types";

const STATUS_TITLE: Record<ChangeStatus, string> = { M: "Modified", A: "Added", D: "Deleted", R: "Renamed", "?": "Untracked" };

/** Every folder path of the tree, each one before the folders inside it. */
function folderPaths(nodes: readonly FileNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (!node.dir) continue;
    out.push(node.path);
    folderPaths(node.children, out);
  }
  return out;
}

export interface ChangedTreeProps {
  files: readonly CompareFile[];
  selectedPath: string | null;
  onSelect: (path: string) => void;
}

/**
 * The changed files of a review as a folder tree. Folders start expanded; a folder button opens or closes it,
 * and the two buttons above the tree open or close every folder at once. Each file row shows its status letter
 * and its added and removed line counts.
 */
export function ChangedTree({ files, selectedPath, onSelect }: ChangedTreeProps) {
  // Folders that are closed. Folders not in this set are open, so a folder that appears later starts open.
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const byPath = useMemo(() => new Map<string, CompareFile>(files.map((f) => [f.path, f])), [files]);
  const tree = useMemo(() => buildTree(files.map((f) => f.path)), [files]);
  const folders = useMemo(() => folderPaths(tree), [tree]);
  const expanded = useMemo(() => new Set(folders.filter((p) => !collapsed.has(p))), [folders, collapsed]);
  const rows = useMemo(() => visibleRows(tree, expanded), [tree, expanded]);

  const toggle = (path: string) =>
    setCollapsed((cur) => {
      const next = new Set(cur);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });

  if (files.length === 0) return <div className="changes-note">No changed files.</div>;

  return (
    <div>
      <div style={{ display: "flex", gap: 6, padding: "4px 8px" }}>
        <Button type="button" size="sm" onClick={() => setCollapsed(new Set())}>
          Expand all
        </Button>
        <Button type="button" size="sm" onClick={() => setCollapsed(new Set(folders))}>
          Collapse all
        </Button>
      </div>
      <ul className="changes-files" aria-label="Changed files tree">
        {rows.map(({ node, depth }) => {
          const indent = { paddingLeft: 8 + depth * 14 };
          if (node.dir) {
            const open = expanded.has(node.path);
            return (
              <li key={node.path}>
                <button
                  type="button"
                  className="changes-file changes-folder"
                  aria-label={`Folder ${node.path}`}
                  aria-expanded={open}
                  style={indent}
                  title={node.path}
                  onClick={() => toggle(node.path)}
                >
                  <Icon name={open ? "folderOpen" : "folder"} size={13} />
                  <span className="changes-path truncate">{node.name}</span>
                </button>
              </li>
            );
          }
          const file = byPath.get(node.path);
          if (!file) return null;
          const letter = file.status === "?" ? "U" : file.status;
          const selected = file.path === selectedPath;
          const added = file.uncounted ? "line count skipped" : `${file.added} added`;
          return (
            <li key={node.path}>
              <button
                type="button"
                className={`changes-file${selected ? " is-active" : ""}`}
                aria-current={selected ? "true" : undefined}
                aria-label={`${file.path}, ${STATUS_TITLE[file.status]}, ${added}, ${file.removed} removed`}
                style={indent}
                title={file.origPath ? `${file.origPath} → ${file.path}` : file.path}
                onClick={() => onSelect(file.path)}
              >
                <span className={`changes-status changes-status-${letter}`}>{letter}</span>
                <span className="changes-path truncate">{node.name}</span>
                <span style={{ flex: "none", fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--ok)" }} title={file.uncounted ? "Line count not taken for this file (too large, too many files, out of time, or not a regular readable file)" : undefined}>
                  {file.uncounted ? "+?" : `+${file.added}`}
                </span>
                <span style={{ flex: "none", fontFamily: "var(--mono)", fontSize: "var(--fs-xs)", color: "var(--danger)" }}>−{file.removed}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

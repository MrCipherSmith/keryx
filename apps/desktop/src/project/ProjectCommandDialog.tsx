import { useState } from "react";
import { Dialog } from "../components/ui";

export type ParameterCommand = "affected" | "wiki-page";

export function buildProjectArgs(kind: ParameterCommand, path: string, preview = true): string[] | undefined {
  const value = path.trim();
  if (!value || /^[-~/\\]/.test(value) || /^[a-z]:/i.test(value) || /[\u0000-\u001f\u007f]/.test(value)) return undefined;
  if (value.split(/[\\/]/).includes("..")) return undefined;
  if (kind === "affected") return ["gdgraph", "affected", value];
  return ["wiki", "refresh", "--page", value, ...(preview ? ["--dry-run"] : [])];
}

export function ProjectCommandDialog({ kind, onClose, onRun }: {
  kind: ParameterCommand; onClose: () => void; onRun: (args: string[]) => void;
}) {
  const [path, setPath] = useState("");
  const [preview, setPreview] = useState(true);
  const wiki = kind === "wiki-page";
  const args = buildProjectArgs(kind, path, preview);
  return <Dialog title={wiki ? "Refresh a Wiki page" : "Analyze file dependencies"} onClose={onClose} footer={<>
    <button type="button" className="btn" onClick={onClose}>Cancel</button>
    <button type="button" className="btn btn-primary" disabled={!args} onClick={() => { if (args) onRun(args); }}>
      {wiki && !preview ? "Refresh page" : wiki ? "Preview changes" : "Analyze dependencies"}
    </button>
  </>}>
    <label>{wiki ? "Path relative to the Wiki" : "File path relative to the project"}
      <input data-autofocus value={path} onChange={(event) => setPath(event.target.value)}
        placeholder={wiki ? "components/service.md" : "src/service.ts"} />
    </label>
    {path && !args && <p role="alert">Enter a relative path without parent traversal.</p>}
    {wiki && <p><label><input type="checkbox" checked={preview} onChange={(event) => setPreview(event.target.checked)} /> Preview only (do not write)</label></p>}
  </Dialog>;
}

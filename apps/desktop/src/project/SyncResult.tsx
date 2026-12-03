import { useEffect, useState } from "react";
import { Dialog } from "../components/ui";
import { ptyTail } from "../platform/panels";

const LABELS: Record<string, string> = {
  built: "Built", updated: "Updated", advanced: "Baseline advanced", skipped: "Skipped: already current",
  "baseline-not-recorded": "Artifacts updated; baseline not recorded", blocked: "Blocked by Wiki source check", unknown: "Could not verify the result",
};
const MODULES = ["gdgraph", "gdwiki", "memory"] as const;
const PREFIX = "KERYX_SYNC_RESULT ";

export function parseSyncResult(text: string): Array<{ module: string; detail: string }> {
  const line = text.split(/\r?\n/).filter((row) => row.startsWith(PREFIX)).at(-1);
  if (!line) throw new Error("No structured result was received. See the terminal output.");
  const payload = JSON.parse(line.slice(PREFIX.length)) as { schemaVersion?: unknown; layers?: Record<string, unknown> } | null;
  if (payload?.schemaVersion !== 1 || !payload.layers || typeof payload.layers !== "object" || Array.isArray(payload.layers)) {
    throw new Error("Invalid sync result. See the terminal output.");
  }
  const layers = payload.layers;
  return MODULES.map((module) => {
    const status = layers[module];
    return { module, detail: typeof status === "string" && Object.hasOwn(LABELS, status) ? LABELS[status] ?? "Unknown result" : "No result recorded" };
  });
}

export function SyncResult({ tabId, code, onClose }: { tabId: number; code: number | null; onClose: () => void }) {
  const [result, setResult] = useState<ReturnType<typeof parseSyncResult>>();
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void ptyTail(tabId, 30).then(({ text }) => parseSyncResult(text)).then((rows) => {
      if (active) setResult(rows);
    }).catch(() => { if (active) setError("The structured result is unavailable. See the terminal output."); });
    return () => { active = false; };
  }, [tabId]);
  return <Dialog title="Metadata sync result" onClose={onClose} footer={<button type="button" className="btn" onClick={onClose}>Close</button>}>
    <p>{code === 0 ? "Command exited. Check each layer below." : code === null ? "The command was interrupted." : `The command exited with code ${code}.`}</p>
    {!result && !error && <p role="status">Reading result…</p>}
    {error && <p role="alert">{error}</p>}
    {result && <ul>{result.map(({ module, detail }) => <li key={module}><strong>{module}</strong> — {detail}</li>)}</ul>}
  </Dialog>;
}

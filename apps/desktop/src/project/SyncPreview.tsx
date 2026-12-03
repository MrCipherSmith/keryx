import { useEffect, useState } from "react";
import { Dialog } from "../components/ui";
import { invoke } from "../platform/backend";

const ACTIONS = { build: "Build", update: "Update", advance: "Advance baseline", skip: "Skip" } as const;
const REASONS: Record<string, string> = {
  "no-baseline": "No recorded baseline",
  "baseline-uncomparable": "Could not compare with the recorded baseline",
  "source-changed": "Source files changed",
  "head-moved-without-source-change": "HEAD moved without source changes",
  "already-current": "No relevant changes",
};

type Layer = { module: string; action: keyof typeof ACTIONS; reason: string };
type Plan = { head: string; layers: Layer[]; limitations: string[] };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function parseSyncPreview(value: unknown): Plan {
  if (!record(value) || value.schemaVersion !== 1) throw new Error("Unsupported sync plan response.");
  if (value.status === "unavailable" && typeof value.reason === "string") throw new Error(value.reason);
  if (value.status !== "planned" || typeof value.head !== "string" || !Array.isArray(value.layers) ||
    !Array.isArray(value.limitations) || !value.limitations.every((item) => typeof item === "string")) {
    throw new Error("Invalid sync plan response.");
  }
  const layers = value.layers.map((layer: unknown): Layer => {
    if (!record(layer) || typeof layer.module !== "string" || typeof layer.action !== "string" ||
      !Object.hasOwn(ACTIONS, layer.action) || typeof layer.reason !== "string") throw new Error("Invalid layer in sync plan.");
    return { module: layer.module, action: layer.action as keyof typeof ACTIONS, reason: layer.reason };
  });
  if (layers.length !== 3 || new Set(layers.map(({ module }) => module)).size !== 3 ||
    layers.some(({ module }) => !["gdgraph", "gdwiki", "memory"].includes(module))) throw new Error("Incomplete sync plan.");
  return { head: value.head, layers, limitations: value.limitations };
}

export function SyncPreview({ cwd, onClose, onApply }: { cwd: string; onClose: () => void; onApply: () => void }) {
  const [result, setResult] = useState<{ cwd: string; plan?: Plan; error?: string }>();
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const plan = parseSyncPreview(await invoke<unknown>("project_metadata", { cwd, syncPreview: true }));
        if (active) setResult({ cwd, plan });
      } catch (error) {
        if (active) setResult({ cwd, error: error instanceof Error ? error.message : String(error) });
      }
    })();
    return () => { active = false; };
  }, [cwd]);
  const current = result?.cwd === cwd ? result : undefined;
  return <Dialog title="Preview metadata sync" onClose={onClose} footer={<>
    <button type="button" className="btn" onClick={onClose}>Cancel</button>
    <button type="button" className="btn btn-primary" disabled={!current?.plan} onClick={onApply}>Apply sync</button>
  </>}>
    {!current && <p role="status">Reading sync plan…</p>}
    {current?.error && <p role="alert">{current.error}</p>}
    {current?.plan && <>
      <p>Advisory plan for <code>{current.plan.head.slice(0, 12)}</code>. Apply rechecks the checkout and can write metadata.</p>
      <ul>{current.plan.layers.map((layer) => <li key={layer.module}><strong>{layer.module}: {ACTIONS[layer.action]}</strong> — {Object.hasOwn(REASONS, layer.reason) ? REASONS[layer.reason] : layer.reason}</li>)}</ul>
      {current.plan.limitations.map((limit) => <p key={limit}>{limit}</p>)}
    </>}
  </Dialog>;
}

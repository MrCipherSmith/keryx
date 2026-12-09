import { useEffect, useMemo, useRef, useState } from "react";
import { ROUTING_MAX_TIER_MODELS, ROUTING_TIER_IDS, type RoutingTier, type TierSettingsSnapshot } from "../../../../src/harness/routing/model-class";
import { COMMAND_METHOD } from "../acp/commands";
import type { CommandResult } from "../acp/types";
import { Spinner } from "../components/ui";
import { useToast } from "../components/Toasts";
import { errMessage } from "../lib/format";
import { ModelTier, type ReviewLaunchModel } from "../review/ReviewLaunchDialog";
import { Segmented } from "./SettingsView";

type Pools = Record<RoutingTier, Pick<ReviewLaunchModel, "provider" | "model">[]>;
type Props = {
  sessionId: string;
  models: readonly ReviewLaunchModel[];
  rpc: <T>(method: string, params?: unknown) => Promise<T>;
};
const tierLabel = { strong: "Strong", middle: "Middle", light: "Light" };
const emptyPools = (): Pools => ({ strong: [], middle: [], light: [] });
const modelChoices = (entries: TierSettingsSnapshot["tiers"][number]["user"]) =>
  entries.map(({ providerId: provider, modelId: model }) => ({ provider, model }));

async function commandText(rpc: Props["rpc"], name: "routing" | "route", sessionId: string, args: string): Promise<string> {
  const result = await rpc<CommandResult>(COMMAND_METHOD, { name, sessionId, args });
  if (result._meta?.keryx?.refused) {
    throw new Error(result.text);
  }
  if (typeof result.text !== "string") throw new Error("Keryx did not return routing settings.");
  return result.text;
}

/** `/route` answers `Route: on|off`; anything else (an older keryx) reads as "not offered". */
async function routeState(rpc: Props["rpc"], sessionId: string, args = ""): Promise<boolean | null> {
  const state = /^Route:\s*(on|off)\b/i.exec(await commandText(rpc, "route", sessionId, args))?.[1];
  return state ? state.toLowerCase() === "on" : null;
}

/** The Routing tab of Settings: the `/route` switch and, while it is off, the model tiers `/routing` edits. */
export function RoutingSettings({ sessionId, models, rpc }: Props) {
  const [settings, setSettings] = useState<TierSettingsSnapshot>();
  const [pools, setPools] = useState<Pools>(emptyPools);
  const [open, setOpen] = useState<RoutingTier>();
  const [error, setError] = useState("");
  // null: this keryx has no `/route`, so only the tiers are offered.
  const [route, setRoute] = useState<boolean | null>(null);
  const [routeError, setRouteError] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [replaceOverrides, setReplaceOverrides] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const busy = useRef(false);
  const active = useRef(false);
  const toast = useToast();
  const available = useMemo(() => new Map(models.map(model => [JSON.stringify([model.provider, model.model]), model])), [models]);
  useEffect(() => {
    let cancelled = false;
    active.current = true;
    setSettings(undefined);
    setOpen(undefined);
    setReplaceOverrides(false);
    setError("");
    setRouteError("");
    void routeState(rpc, sessionId).catch(() => null).then(state => { if (!cancelled) setRoute(state); });
    void commandText(rpc, "routing", sessionId, "tiers").then(text => {
      let snapshot: TierSettingsSnapshot;
      try {
        snapshot = JSON.parse(text);
        if (typeof snapshot.revision !== "string" || !Array.isArray(Reflect.get(snapshot, "tiers"))) throw new Error();
      } catch {
        throw new Error("Keryx returned invalid routing settings.");
      }
      if (cancelled) return;
      const next = emptyPools();
      for (const row of snapshot.tiers) next[row.tier] = modelChoices(row.user);
      setPools(next);
      setEnabled(snapshot.enabled);
      setSettings(snapshot);
    }).catch(reason => { if (!cancelled) setError(errMessage(reason)); });
    return () => { cancelled = true; active.current = false; };
  }, [rpc, sessionId, reload]);

  // Saved at once, like `/route on|off`.
  async function switchRoute(on: boolean) {
    if (busy.current || on === route) return;
    busy.current = true;
    setRouteError("");
    try {
      const state = await routeState(rpc, sessionId, on ? "on" : "off");
      if (active.current) setRoute(state ?? on);
    } catch (reason) {
      if (active.current) setRouteError(errMessage(reason));
    } finally {
      busy.current = false;
    }
  }

  async function save() {
    if (!settings || settings.saveBlocked || busy.current) return;
    busy.current = true;
    setSaving(true);
    setError("");
    try {
      await commandText(rpc, "routing", sessionId, `tiers ${settings.revision} ${JSON.stringify({ modelPools: pools, enabled, replaceOverrides: enabled && replaceOverrides })}`);
      toast({ level: "ok", title: "Routing saved", body: "These tiers are your defaults across projects." });
      // The saved revision replaces the one this form was read at.
      if (active.current) setReload(value => value + 1);
    } catch (reason) {
      if (active.current) setError(errMessage(reason));
    } finally {
      busy.current = false;
      if (active.current) setSaving(false);
    }
  }

  return <>
    {route !== null && <section className="settings-group" aria-labelledby="s-route">
      <h2 id="s-route">Automatic routing</h2>
      <div className="settings-row">
        <div className="settings-row-text">
          <div className="settings-row-title">Route each request by category</div>
          <div className="settings-row-help">
            Keryx sorts each request into a category and runs it on that category's model. The same switch as <code>/route</code>.
          </div>
        </div>
        <Segmented<"on" | "off"> label="Automatic routing" value={route ? "on" : "off"}
          onChange={value => void switchRoute(value === "on")}
          options={[{ id: "on", label: "On" }, { id: "off", label: "Off" }]} />
      </div>
      {routeError && <p className="field-error" role="alert">{routeError}</p>}
    </section>}
    {!route && <section className="settings-group" aria-labelledby="s-tiers">
      <h2 id="s-tiers">Model tiers</h2>
      <div className="review-launch-body">
        {settings ? <>
          <p className="field-hint">These are your defaults across projects. Add models in preference order. Empty tiers use the session model.</p>
          <label className="review-launch-adaptive">
            <input type="checkbox" checked={settings.projectEnabled ?? enabled} disabled={saving || settings.projectEnabled !== null}
              onChange={event => setEnabled(event.currentTarget.checked)} />
            {settings.projectEnabled === null
              ? "Use model tiers for tasks without an explicit routing rule"
              : "Use model tiers for tasks without an explicit routing rule (set by project)"}
          </label>
          {settings.personalOverrides && <label className="review-launch-adaptive">
            <input type="checkbox" checked={enabled && replaceOverrides} disabled={saving || !enabled}
              onChange={event => setReplaceOverrides(event.currentTarget.checked)} />
            Replace previous personal routing overrides with these tiers
          </label>}
          {settings.projectOverrides && <p className="field-hint">This project has approved routing settings. Project overrides take precedence.</p>}
          {settings.notices.map(notice => <p className="field-hint" key={notice}>{notice}</p>)}
          {settings.projectTrustRequired && <p className="field-hint">Use <code>/routing status</code> to inspect project routing and approve changes.</p>}
          {!available.size && <p className="field-hint">Connect a provider in Keryx to add models.</p>}
          {ROUTING_TIER_IDS.map(tier => {
            const project = settings.tiers.find(row => row.tier === tier)?.project;
            return <ModelTier key={tier} label={project ? `${tierLabel[tier]} · Project` : tierLabel[tier]}
              picked={project ? modelChoices(project) : pools[tier]} models={available} readOnly={Boolean(project) || saving} emptyLabel="Use session model" maxModels={ROUTING_MAX_TIER_MODELS}
              open={open === tier && !saving} setOpen={expanded => setOpen(expanded ? tier : undefined)}
              onChange={selected => setPools(previous => ({ ...previous, [tier]: selected }))} />;
          })}
        </> : !error && <div role="status"><Spinner /> Loading routing settings…</div>}
        {error && <div role="alert">
          <p>{error}</p>
          {(!settings || error.includes("revision conflict")) &&
            <button className="btn btn-sm" type="button" onClick={() => setReload(value => value + 1)}>Reload saved settings</button>}
        </div>}
      </div>
      <div className="settings-actions">
        <button className="btn btn-primary" type="button" disabled={!settings || settings.saveBlocked || saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save routing"}
        </button>
      </div>
    </section>}
  </>;
}

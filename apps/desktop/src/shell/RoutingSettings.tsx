import { Button } from "../components/Button";
import { useEffect, useMemo, useRef, useState } from "react";
import { ROUTING_MAX_TIER_MODELS, ROUTING_TIER_IDS, type RoutingTier, type TierSettingsSnapshot } from "../../../../src/harness/routing/model-class";
import { COMMAND_METHOD } from "../acp/commands";
import { ROUTING_GET, ROUTING_SET } from "../acp/providers";
import type { CommandResult } from "../acp/types";
import { Spinner } from "../components/ui";
import { useToast } from "../components/Toasts";
import { errMessage } from "../lib/format";
import { ModelTier, type ReviewLaunchModel } from "../review/ReviewLaunchDialog";
import { Segmented } from "./SettingsView";

type Pools = Record<RoutingTier, Pick<ReviewLaunchModel, "provider" | "model">[]>;
type Rpc = <T>(method: string, params?: unknown) => Promise<T>;
type Props = {
  /** The project whose routing layer is shown beside the user's own. */
  cwd?: string;
  /** Only for a keryx without `_keryx/routing/*`: the session whose `/routing` and `/route` commands stand in. */
  sessionId?: string;
  models: readonly ReviewLaunchModel[];
  rpc: Rpc;
};
type Loaded = { route: boolean | null; tiers: TierSettingsSnapshot };
type TiersChange = { revision: string; modelPools: Pools; enabled: boolean; replaceOverrides: boolean };
/** Where the form reads and saves: routing belongs to the user, so a session is only the older keryx's way in. */
type Store = {
  load: () => Promise<Loaded>;
  /** Answers the switch as saved; null where keryx did not say. */
  setRoute: (on: boolean) => Promise<boolean | null>;
  saveTiers: (tiers: TiersChange) => Promise<Loaded>;
};
const tierLabel = { strong: "Strong", middle: "Middle", light: "Light" };
const emptyPools = (): Pools => ({ strong: [], middle: [], light: [] });
const modelChoices = (entries: TierSettingsSnapshot["tiers"][number]["user"]) =>
  entries.map(({ providerId: provider, modelId: model }) => ({ provider, model }));

function snapshotOf(value: unknown): TierSettingsSnapshot {
  if (!value || typeof value !== "object" || typeof Reflect.get(value, "revision") !== "string" || !Array.isArray(Reflect.get(value, "tiers"))) {
    throw new Error("Keryx returned invalid routing settings.");
  }
  return value as TierSettingsSnapshot;
}

/** `_keryx/routing/get|set`: no session, so a running turn cannot defer the form. */
function directStore(rpc: Rpc, cwd: string | undefined): Store {
  const call = async (method: string, params: Record<string, unknown>): Promise<Loaded> => {
    let result: { route?: unknown; tiers?: unknown };
    try {
      result = await rpc(method, { ...(cwd === undefined ? {} : { cwd }), ...params });
    } catch (reason) {
      // keryx prefixes a refusal with the method's name; the form shows the reason alone.
      throw new Error(errMessage(reason).replace(/^_keryx\/routing\/(get|set):\s*/, ""));
    }
    return { route: result?.route === true, tiers: snapshotOf(result?.tiers) };
  };
  return {
    load: () => call(ROUTING_GET, {}),
    setRoute: async route => (await call(ROUTING_SET, { route })).route,
    saveTiers: tiers => call(ROUTING_SET, { tiers }),
  };
}

/** The `/routing tiers` and `/route` commands of a session, for a keryx older than the requests above. */
function commandStore(rpc: Rpc, sessionId: string): Store {
  const load = async (): Promise<Loaded> => {
    const [route, text] = await Promise.all([
      routeState(rpc, sessionId).catch(() => null), commandText(rpc, "routing", sessionId, "tiers"),
    ]);
    let tiers: unknown;
    try { tiers = JSON.parse(text); } catch { /* reported below */ }
    return { route, tiers: snapshotOf(tiers) };
  };
  return {
    load,
    setRoute: on => routeState(rpc, sessionId, on ? "on" : "off"),
    saveTiers: async ({ revision, ...body }) => {
      await commandText(rpc, "routing", sessionId, `tiers ${revision} ${JSON.stringify(body)}`);
      return load();
    },
  };
}

async function commandText(rpc: Rpc, name: "routing" | "route", sessionId: string, args: string): Promise<string> {
  const result = await rpc<CommandResult>(COMMAND_METHOD, { name, sessionId, args });
  if (result._meta?.keryx?.refused) {
    throw new Error(result.text);
  }
  if (typeof result.text !== "string") throw new Error("Keryx did not return routing settings.");
  return result.text;
}

/** `/route` answers `Route: on|off`; anything else (an older keryx) reads as "not offered". */
async function routeState(rpc: Rpc, sessionId: string, args = ""): Promise<boolean | null> {
  const state = /^Route:\s*(on|off)\b/i.exec(await commandText(rpc, "route", sessionId, args))?.[1];
  return state ? state.toLowerCase() === "on" : null;
}

/** The Routing tab of Settings: the `/route` switch and, while it is off, the model tiers `/routing` edits. */
export function RoutingSettings({ cwd, sessionId, models, rpc }: Props) {
  const store = useMemo(() => (sessionId === undefined ? directStore(rpc, cwd) : commandStore(rpc, sessionId)), [rpc, cwd, sessionId]);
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
  /** Shows what keryx has saved; the form's unsaved picks are replaced by it. */
  function show({ route, tiers }: Loaded) {
    const next = emptyPools();
    for (const row of tiers.tiers) next[row.tier] = modelChoices(row.user);
    setPools(next);
    setEnabled(tiers.enabled);
    setReplaceOverrides(false);
    setSettings(tiers);
    setRoute(route);
  }
  useEffect(() => {
    let cancelled = false;
    active.current = true;
    setSettings(undefined);
    setOpen(undefined);
    setError("");
    setRouteError("");
    void store.load().then(loaded => { if (!cancelled) show(loaded); })
      .catch(reason => { if (!cancelled) setError(errMessage(reason)); });
    return () => { cancelled = true; active.current = false; };
  }, [store, reload]);

  // Saved at once, like `/route on|off`.
  async function switchRoute(on: boolean) {
    if (busy.current || on === route) return;
    busy.current = true;
    setRouteError("");
    try {
      // Tiers being edited stay as the user left them.
      const state = await store.setRoute(on);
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
      const saved = await store.saveTiers({ revision: settings.revision, modelPools: pools, enabled, replaceOverrides: enabled && replaceOverrides });
      toast({ level: "ok", title: "Routing saved", body: "These tiers are your defaults across projects." });
      // The saved revision replaces the one this form was read at.
      if (active.current) show(saved);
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
            On: Keryx sorts each request into a category and runs it on that category's model.
            Off: requests run on the session model, and subagents and reviewers take their models from the tiers below.
            The same switch as <code>/route</code>.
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
          <p className="field-hint">
            Used while automatic routing is off. Most subagents and reviewers run on Middle; Strong takes the hardest checks and Light the small ones.
            Add models in preference order. An empty tier uses the session model. These are your defaults across projects; a review's launch settings can set its own.
          </p>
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
          {!available.size && <p className="field-hint">No models to add yet: open a session, or connect a provider in Keryx.</p>}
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
            <Button size="sm" type="button" onClick={() => setReload(value => value + 1)}>Reload saved settings</Button>}
        </div>}
      </div>
      {settings && <div className="settings-actions">
        <Button variant="primary" type="button" disabled={settings.saveBlocked || saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save routing"}
        </Button>
      </div>}
    </section>}
  </>;
}

// Capability init/update wiring (specification.md §4, §5, §9; AC0-10, AC0-12).
//
// The four-part opt-in mechanism's write side: parse uniform `--<cap>` /
// `--no-<cap>` flags (ceilings default OFF), upsert the enriched capability
// entry into the owning module's `metaproject.json` `capabilities[]` array
// WITHOUT disabling already-enabled modules. Mirrors the `moduleEnabled`
// reconciliation discipline.
//
// Block 0 ships an EMPTY registry (it ships no feature); these functions are the
// substrate A–E instantiate. All logic is pure + independently tested.

// Static description of an opt-in capability (registered by a block).
export interface CapabilityDescriptor {
  id: string; // e.g. "gdgraph.treesitter" — matches ^[a-z0-9-]+\.[a-z0-9-]+$
  flag: string; // CLI flag stem: `--<flag>` / `--no-<flag>`
  module: string; // owning module key in metaproject.json
  kind: "floor" | "ceiling";
  optionalDependency?: string;
  asset?: string;
}

// The enriched manifest entry (specification.md §4).
export interface CapabilityManifestEntry {
  id: string;
  enabled: boolean;
  kind: "floor" | "ceiling";
  optionalDependency?: string;
  asset?: string;
}

export interface CapabilitySelection {
  descriptor: CapabilityDescriptor;
  enabled: boolean;
}

// Build the enriched manifest entry for a descriptor at a chosen enabled state.
export function capabilityManifestEntry(
  descriptor: CapabilityDescriptor,
  enabled: boolean,
): CapabilityManifestEntry {
  return {
    id: descriptor.id,
    enabled,
    kind: descriptor.kind,
    ...(descriptor.optionalDependency !== undefined
      ? { optionalDependency: descriptor.optionalDependency }
      : {}),
    ...(descriptor.asset !== undefined ? { asset: descriptor.asset } : {}),
  };
}

// Parse uniform capability flags. `--<flag>` selects on, `--no-<flag>` selects
// off; a capability with neither flag is omitted (defaults are applied by the
// caller — ceilings default OFF). `--no-` wins if both are present.
export function parseCapabilitySelections(
  args: string[],
  registry: readonly CapabilityDescriptor[],
): CapabilitySelection[] {
  const selections: CapabilitySelection[] = [];
  for (const descriptor of registry) {
    const on = args.includes(`--${descriptor.flag}`);
    const off = args.includes(`--no-${descriptor.flag}`);
    if (!on && !off) {
      continue;
    }
    selections.push({ descriptor, enabled: on && !off });
  }
  return selections;
}

// Upsert a capability entry into a module's `capabilities[]`, preserving all
// other entries (including bare-string floors). Replaces an existing entry with
// the same id. Does NOT touch `module.enabled`.
export function upsertModuleCapability(
  capabilities: unknown[],
  entry: CapabilityManifestEntry,
): unknown[] {
  const next = capabilities.filter((capability) => {
    if (capability && typeof capability === "object") {
      return (capability as { id?: unknown }).id !== entry.id;
    }
    // Preserve bare-string capabilities unless they name the same id.
    return capability !== entry.id;
  });
  next.push(entry);
  return next;
}

// Reconcile one selection into a manifest object in place. When the owning
// module exists it upserts the enriched entry into its `capabilities[]` without
// altering `enabled`. When the module is absent the selection is skipped (a
// capability cannot attach to a module that is not present). Returns whether the
// manifest was modified.
export function reconcileManifestCapability(
  manifest: Record<string, unknown>,
  selection: CapabilitySelection,
): boolean {
  const modules = (manifest.modules ?? {}) as Record<string, unknown>;
  const moduleEntry = modules[selection.descriptor.module];
  if (!moduleEntry || typeof moduleEntry !== "object") {
    return false;
  }
  const moduleObject = moduleEntry as Record<string, unknown>;
  const existing = Array.isArray(moduleObject.capabilities)
    ? (moduleObject.capabilities as unknown[])
    : [];
  moduleObject.capabilities = upsertModuleCapability(
    existing,
    capabilityManifestEntry(selection.descriptor, selection.enabled),
  );
  modules[selection.descriptor.module] = moduleObject;
  manifest.modules = modules;
  return true;
}

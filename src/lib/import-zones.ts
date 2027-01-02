// The zone table (flow 239, AC-20 / AFC-20) — what each top-level segment of
// `src/` IS, for import-direction policy.
//
// This is a DATA CONSTANT, not test logic, and it is shared: `import-policy.ts`
// consumes it to classify a resolved module path, `src/core-package.test.ts`
// consumes it to decide what may appear in the published core graph, and any
// other lane that needs to know "is this core, client, adapter or shared
// primitives" reads it from here rather than re-deriving its own copy.
//
// Source: `.metaproject/flows/239-2026-09-06-agent-first-core-phase-7/context.md`
// §2 ("What 'core' and 'client' mean here, derived from the code"), itself
// derived from `docs/requirements/keryx-agent-first-core/implementation-plan.md`
// ("Выделение Shell") and `specification.md` §2 ("Владельцы не импортируют
// CLI/MCP/Shell... narration и model adapters относятся к клиенту, server
// routing — к своему adapter").
//
// Four zones:
//
//   - "core"    deterministic owners: policies, source-owner writers, output
//               budgets, project-state bookkeeping. Never imports CLI/MCP/Shell
//               (client or adapter). This direction has NO exception.
//   - "client"  model/provider auth+registry, turn loop, session
//               streaming/compaction, vendor-agent orchestration, TUI/readline.
//   - "adapter" the CLI and MCP transports that expose core+client to a caller.
//   - "shared"  independent primitives (types, parsing, hashing, paths) below
//               both core and client. Not itself restricted by this table;
//               nothing here enforces a rule FROM shared, only classifies it as
//               a valid TARGET for anyone.
//
// SEGMENTS, NOT ONLY DIRECTORIES
//
// The table originally named directories only, which left the two top-level
// MODULES — `src/cli.ts` and `src/core.ts` — unclassified. That gap was not
// theoretical: `src/core-package.test.ts::forbiddenIn` carries a hardcoded
// `if (module === "src/cli.ts") return true;` immediately before its `zoneOf`
// call, a special case that exists precisely because this table could not
// answer for that file. Both are named here now, and that special case becomes
// redundant rather than load-bearing (removing it belongs to that file's lane).
//
// WHY THIS TABLE AND `src/sac/core-graph.test.ts` READ DIFFERENTLY
//
// That guard's `CLIENT_ZONES` lists `src/commands/`, `src/mcp/` and `src/cli.ts`
// alongside `src/harness/` and `src/tui/`. That is not a contradiction of this
// table, and neither side should be edited to match the other: the two answer
// different questions. `core-graph.test.ts` asks a BINARY packaging question —
// "is this module part of the model runtime AFC-19 keeps out of the shipped
// core graph?" — for which adapters and clients are one bucket. This table asks
// a DIRECTIONAL question — "may a module in zone A import a module in zone B?" —
// for which an adapter (a transport, above both) and a client (the model
// runtime, beside core) have genuinely different import rights. Under this
// table `src/cli.ts` is an adapter; under that guard's coarser partition it
// falls in the not-core bucket it calls "client". Both are correct for their
// own question; only the shared word "client" collides.
//
// Two directories the spec calls out by name as MISFILED rather than correctly
// classified — `src/lib/narrate.ts` (client narration) and `src/lib/serve-*.ts`
// (adapter server routing) sitting inside the shared-primitives directory — are
// deliberately left mapped to "shared" here, matching their CURRENT location.
// Moving them is Lane A/B's work; this table describes the tree as it is, not
// as the spec says it should end up, so it stays true until that move lands.
// The residue is visible in the measured graph as 8 shared→client and 2
// shared→adapter direct edges.

import { readdirSync } from "node:fs";
import path from "node:path";

export type ImportZone = "core" | "client" | "adapter" | "shared";

export interface ZoneEntry {
  /**
   * The top-level segment directly under `src/` — a directory (`"gdgraph"`) or
   * a module (`"cli.ts"`).
   */
  readonly segment: string;
  readonly zone: ImportZone;
}

export const ZONE_TABLE: readonly ZoneEntry[] = [
  // Adapters — CLI and MCP transports.
  { segment: "commands", zone: "adapter" },
  { segment: "mcp", zone: "adapter" },
  // The Agent Client Protocol server (flow 285): the third transport, beside
  // the CLI and the MCP servers. Adapter for the same reason `mcp` is — an
  // outside process (an IDE) drives keryx through it, it owns no project state,
  // and it will import both core owners and the client turn loop to answer a
  // prompt. It is not client: nothing in it selects a model or runs a turn, it
  // only translates one.
  { segment: "acp", zone: "adapter" },
  // The CLI entry point itself: a transport, not an owner and not the runtime.
  { segment: "cli.ts", zone: "adapter" },
  // Flow 356 (A-2): the CLI's route table and help-rendering, split out of
  // `cli.ts` to break a cycle with `commands/help.ts` (see `cli-registry.ts`'s
  // header). Same zone as `cli.ts` — it imports the same ~60 adapter-zone
  // command modules `cli.ts` used to import directly.
  { segment: "cli-registry.ts", zone: "adapter" },

  // The shipped `bin`'s thin entry and the small bundle it loads for hook commands. Same zone as `cli.ts`.
  { segment: "bin", zone: "adapter" },
  { segment: "cli-hooks.ts", zone: "adapter" },

  // Client — model/provider registry, turn loop, session, TUI, agents.
  { segment: "harness", zone: "client" },
  { segment: "tui", zone: "client" },
  { segment: "session", zone: "client" },
  // Per-turn file snapshots for `/rewind`: a shadow git repository beside the
  // session, driven by the turn loop and the shells. Client like `session`.
  { segment: "rewind", zone: "client" },
  { segment: "mcp-client", zone: "client" },
  // The OUTBOUND consumer of third-party MCP servers. Client for the same
  // reason `mcp-client` is: it exists to put tools in front of the model —
  // `search_tool`/`use_tool` are registered on the interactive tool list, and
  // its approval gate is the model's turn loop asking permission. It is not
  // an adapter: nothing outside keryx speaks to it, and it owns no project
  // state a core module could want.
  { segment: "mcp-servers", zone: "client" },
  // The agent bus (flow 272): presence, event log and pause leases shared by
  // interactive shells of one clone. Client because it sits beside the session
  // store it builds on (`src/session/paths.ts`) and is consumed by the TUI,
  // readline and the turn loop; it is not an owner of project state, and a
  // core zone could not import the session module it needs.
  { segment: "bus", zone: "client" },

  // Shared primitives — independent, below both core and client.
  { segment: "lib", zone: "shared" },
  { segment: "contracts", zone: "shared" },
  { segment: "assets", zone: "shared" },
  { segment: "rules", zone: "shared" },
  // The remote-sessions wire protocol: `protocol.ts`, its generated standalone
  // validators and types, and `owned-controls.ts`. Types, canonical digests and
  // validation shared by both ends of the wire — the Hub (`src/hub/`), the
  // machine bridge (`src/lib/hub-machine/`), the native session host
  // (`src/session/`, client) and `src/commands/hub-machine.ts` (adapter). It
  // imports nothing outside itself, which is the shared-primitive shape, and
  // `scripts/package-team-hub.ts` ships it as the Hub's "neutral validator
  // boundary".
  { segment: "remote-control", zone: "shared" },

  // Core owners — deterministic operations, policies, source owners, budgets.
  { segment: "gdgraph", zone: "core" },
  { segment: "wiki", zone: "core" },
  { segment: "openspec", zone: "core" },
  { segment: "memory", zone: "core" },
  { segment: "health", zone: "core" },
  { segment: "testing", zone: "core" },
  { segment: "ctx", zone: "core" },
  { segment: "security", zone: "core" },
  { segment: "sac", zone: "core" },
  { segment: "flow", zone: "core" },
  { segment: "standard", zone: "core" },
  { segment: "gdskills", zone: "core" },
  { segment: "metrics", zone: "core" },
  { segment: "review", zone: "core" },
  { segment: "capability", zone: "core" },
  { segment: "job", zone: "core" },
  // The recommendation journal (flow 392): a deterministic, append-only record of
  // every agent question with options, what the agent recommended, what the human
  // chose. No model, no provider, no TUI: any agent drives it through the CLI or
  // `src/decisions/service.ts`, and the TUI/commands reach it only by that facade.
  { segment: "decisions", zone: "core" },
  // Added after the original table was written, and unclassified until now —
  // the gap `unclassifiedSegments()` below exists to make impossible to repeat.
  // All three are deterministic project-state bookkeeping with no provider
  // registry, no model selection and no LLM call, and all three are imported by
  // core owners (`src/wiki/staleness.ts` imports `src/sync/provenance.ts`) as
  // well as by adapters, which is the core-zone shape.
  { segment: "eval", zone: "core" },
  { segment: "retention", zone: "core" },
  { segment: "sync", zone: "core" },
  // Cross-layer deletion propagation. Core for the same reason as the three
  // above: deterministic bookkeeping over wiki, memory and graph state with no
  // provider registry and no model call. It was added while this guard was
  // being built and the guard caught it the same day — which is what
  // `unclassifiedSegments()` is for, and worth leaving on the record here
  // rather than quietly registering it as if it had always been named.
  { segment: "forgetting", zone: "core" },
  // Trigger config loading + run resolution/locking (flow 286 T6/T7):
  // deterministic project-state bookkeeping over a hand-authored config file,
  // no provider registry and no model call — same shape as `sync`/
  // `forgetting` above. `src/commands/trigger.ts` (adapter) is what actually
  // dispatches to `sync --apply` / `gdgraph build`; this segment never
  // imports adapter code itself.
  { segment: "trigger", zone: "core" },
  // The published package's one public door (`exports["."]`), which re-exports
  // the eleven declared owner facades (review round 1, REG-1, added
  // `impactEvidence`) and nothing else. It is core BY CONSTRUCTION, and
  // `src/core-package.test.ts` is what proves it stays so.
  { segment: "core.ts", zone: "core" },
  // Flow 291: the governance report's aggregation library — pure readers over
  // flow.json, review manifests and the trigger ledger, with no provider
  // registry, no model selection and no network call. Same shape as
  // `sync`/`forgetting`/`trigger` above; `src/commands/governance.ts`
  // (adapter) is what actually writes the report artifacts and prints.
  { segment: "governance", zone: "core" },
  // Flow 362: the product intent index — a pure reader over flow packages and
  // requirements packages, no provider registry, no model call, no network.
  // `src/commands/product.ts` (adapter) prints and writes the disposable index.
  { segment: "product", zone: "core" },
  // Flow 309, W1 Lane A: deterministic, offline stack detection
  // (`detectStack`) and its persisted `stack.json`. Same shape as
  // `sync`/`forgetting`/`trigger`/`governance` above — project-state
  // bookkeeping over the filesystem, no provider registry, no model
  // selection, no network call. `src/commands/stack.ts` (adapter) is what
  // actually wires it to the CLI verb.
  { segment: "stack", zone: "core" },
  // Flow 305, W5-a: the host-harness surface registry (which harnesses
  // support which hook surfaces, and the JSON walkers that install them).
  // Deterministic project-state bookkeeping over hand-authored settings
  // files, no provider registry and no model call — same shape as
  // `sync`/`forgetting`/`trigger` above. `src/ctx` and `src/security` (both
  // core) were its original importers; flow 310 (W2) adds `src/agents`
  // (also core) as a third — its `export.ts` reads this registry's `agents`
  // surface classification (AC4) and its `agents` surfaces (T7,
  // `surfaces-agents.ts`) call back into `src/agents`'s catalog/export
  // functions, a deliberate two-way core-to-core dependency (see both
  // files' headers) rather than a cycle either segment treats as an
  // accident. `src/commands` reaches this segment only indirectly, through
  // one of those three.
  { segment: "integrations", zone: "core" },
  // Flow 310, W2: the agent-definition catalog (`types`/`schema`/
  // `frontmatter`/`catalog`/`baseline`/`tools`/`policy`/`compile`) —
  // deterministic schema validation, catalog loading and dispatch-input
  // compilation, no provider registry and no model call. RECLASSIFIED from
  // `client` (this segment pre-existed as the home of `bootstrap.ts`, the
  // unrelated `keryx agents bootstrap` global-routing-block installer, which
  // only imports `src/lib` and stays valid under `core`). Deliberately never
  // imports `src/harness/policy/profiles.ts` or
  // `src/harness/child/quarantine.ts` (both `client`): `policy.ts` resolves
  // profile NAMES only, and `baseline.ts` mirrors `quarantine.ts`'s posture
  // in its own constant rather than importing it — see both files' headers.
  // T7 adds `export.ts`, which DOES import `src/integrations` (also core) —
  // see that segment's own comment above for the two-way core-to-core
  // dependency this creates and why it is not a cycle either side treats as
  // accidental.
  { segment: "agents", zone: "core" },
  // Flow 313, W4: the portable bundle export/verify/plan/apply core —
  // deterministic filesystem bookkeeping (manifest schema validation, sha256
  // content-addressing, tar/gzip read+write, scope/path resolution, the
  // applied-state ledger), no provider registry, no model call, no network.
  // Same shape as `sync`/`forgetting`/`trigger`/`governance`/`stack` above.
  // `src/commands/bundle.ts` (adapter, T10) is what wires it to the CLI verb.
  { segment: "bundle", zone: "core" },
  // Flow 312, W3: the self-learning loop's record store (`learned-pattern`
  // records, the confidence model, project identity, the observation/
  // candidate/decision stores). Deterministic project-state bookkeeping over
  // hand-authored JSON files, no provider registry and no model call by
  // default — same shape as `sync`/`forgetting`/`trigger`/`stack` above. It
  // deliberately duplicates `resolveHookHomeDir` (`src/harness/hooks/config.ts`,
  // zone `client`) as a private two-line function in `paths.ts` rather than
  // importing it, since core may never import client (see this table's header
  // comment) — see that file's own comment for why the duplication is safe.
  { segment: "learning", zone: "core" },
  // Worktree readiness (flow 506): create/prepare/promote/remove for a linked
  // checkout — deterministic git and file operations over shared primitives,
  // memory and learning. Core: `ctx` (core) reads its agent lines, the adapter
  // commands and the harness (client) call it, and it imports nothing above.
  { segment: "worktree", zone: "core" },

  // `keryx lab`: Docker, the model server and the way a project goes in and out. Called by `commands/lab.ts` only, and
  // imports nothing outside `lib`.
  { segment: "lab", zone: "core" },
  // Flow 356 (A-1, audit remediation 3): the impact-evidence gate
  // (`computeImpactEvidence`, the session-state log, the provider, the host-
  // delivery status check) — deterministic composition over the gdgraph
  // affected report, the related-tests report and memory caveats, no
  // provider registry and no model call. Moved out from under `src/security/`
  // (where it used to live as `security/impact-evidence/`) specifically to
  // break a cycle: `security/service.ts` re-exported it for its one caller,
  // `commands/security-impact-evidence.ts`, and that re-export closed a loop
  // back through `testing/service.ts`/`metrics/lifecycle.ts` to
  // `security/guard.ts`. It has no `service.ts` of its own — its single
  // adapter caller imports it directly, which is why this is a new
  // FACADELESS core zone rather than a bypass of one.
  { segment: "impact-evidence", zone: "core" },
  // The Team Hub (`keryx hub`: its server, connector, context sync, Git
  // delivery and remote sessions). It owns the Hub's project, Flow, revision,
  // proposal and receipt records and the policies over them (`domain.ts`:
  // human-only gates, an agent never approves its own work), with no provider
  // registry, no model selection and no LLM call. Core because of the direction
  // its imports take: one core primitive (`flow/machine.ts`, the transition
  // table it reuses) and shared modules (`lib/git-revision.ts`,
  // `remote-control/`), never the shell, the CLI or the native session host —
  // the boundary `scripts/package-team-hub.ts` ships it on, as an allowlisted
  // archive holding two `src/flow/` files. Under `adapter` or `client` that one
  // flow edge would be an avoidable facade bypass whose only fix,
  // `flow/service.ts`, bundles 178 modules; under `core`, RULE 1 holds the
  // boundary at zero tolerance instead. Its HTTP, MCP and argv fronts live
  // inside it because the standalone server and client binaries are built from
  // this directory alone. No `service.ts`: `src/commands/hub.ts` (adapter)
  // wires `client-command.ts` to the CLI verb directly, the facadeless shape
  // `impact-evidence` has, and `src/lib/hub-machine/` (shared) reaches its
  // connector, context sync and Git delivery.
  { segment: "hub", zone: "core" },
  // Remote control (flow 376): the serve-side hub that mirrors a shell session
  // into a Telegram forum topic. It reaches the filesystem only through
  // `lib/config-dir` and the network only through its single HTTP client file,
  // and only the shell (`tui/`, `commands/`) imports it, so it is a client-zone leaf.
  { segment: "remote", zone: "client" },
  // The operator assistant (flow 540): a per-machine process that answers or escalates the requests
  // of opted-in sessions. It reads the remote registry, session leases and bus presence and runs one
  // model turn through harness routing, and reaches the filesystem only through `lib/config-dir`.
  // Client for the same reason `remote` is: only the shell and the commands layer import it, and it
  // needs the harness and session modules a core zone may not import.
  { segment: "assistant", zone: "client" },
  // The scheduled digest (flow 389): the serve-side ticker that fires the
  // stored digest schedule, builds its read-only GitHub + product-index report
  // and hands it to the remote hub. It builds ON the flow 295 agent-task and
  // owns no project state of its own beyond its snapshot and delivery files,
  // and only `commands/` and `tui/` import it, so it is a client-zone leaf.
  { segment: "scheduler", zone: "client" },
  // Flow 387: tests that keep the docs in step with the code (the Telegram command lists against
  // `src/remote/command-gateway.ts`). It holds only tests, reads the markdown files, and imports a
  // client-zone module, so it is a client-zone leaf; nothing imports it.
  { segment: "docs", zone: "client" },
  // Work intake (flow 403): the serve-side poller that turns GitHub issues, reviews, CI runs and
  // comments into Telegram cards and runs the card actions. It builds ON the flow 295 agent-task
  // and the remote hub, owns no project state beyond its own cards/ledger/state files, and only
  // `commands/` and `tui/` import it, so it is a client-zone leaf like `scheduler`.
  { segment: "intake", zone: "client" },
];

const ZONE_BY_SEGMENT: ReadonlyMap<string, ImportZone> = new Map(
  ZONE_TABLE.map((entry) => [entry.segment, entry.zone]),
);

/** The top-level segment of `absolutePath` relative to `root`, or `undefined`. */
export function topSegmentOf(root: string, absolutePath: string): string | undefined {
  const relative = absolutePath.startsWith(root) ? absolutePath.slice(root.length) : absolutePath;
  const trimmed = relative.replace(/^[/\\]+/, "");
  const top = trimmed.split(/[/\\]/)[0];
  return top === undefined || top === "" ? undefined : top;
}

/**
 * The zone of a source path, given the `src/`-equivalent root it is under.
 *
 * `root` is deliberately a parameter rather than a hardcoded `src/` constant:
 * a fixture test roots the same table under a fixture directory (see
 * `import-policy.fixtures.test.ts`) so it exercises the identical
 * classification the real tree would get, without needing a second table.
 *
 * Returns `undefined` for a top-level segment this table does not name. That
 * silence is a REPORTABLE STATE, never a clean bill of health: callers must
 * surface it (`import-policy.ts` raises it as an `unclassified-zone` finding)
 * rather than skipping the path. An unclassified module is one this policy has
 * no opinion about, which is not the same as one it has cleared.
 */
export function zoneOf(root: string, absolutePath: string): ImportZone | undefined {
  const top = topSegmentOf(root, absolutePath);
  return top === undefined ? undefined : ZONE_BY_SEGMENT.get(top);
}

/**
 * Every top-level segment that actually exists under `root` and could hold
 * TypeScript source: a directory, or a non-test `.ts`/`.tsx` module.
 *
 * This reads the TREE, on purpose. The table's only previous self-check was
 * `ZONE_TABLE.length > 10`, an assertion that restates the table to itself and
 * therefore cannot notice a directory the table does not cover — which is how
 * `src/eval`, `src/retention` and `src/sync` (the last added by the very commit
 * that wrote the table) stayed unclassified. Deriving the coverage assertion
 * from the filesystem is the difference between a guard that can fail and one
 * that cannot.
 */
export function listZoneSegments(root: string): string[] {
  const segments = new Set<string>();
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      segments.add(entry.name);
      continue;
    }
    const ext = path.extname(entry.name);
    if (ext !== ".ts" && ext !== ".tsx") {
      continue;
    }
    if (/\.(test|smoke|bench)\.tsx?$/.test(entry.name) || entry.name.endsWith(".d.ts")) {
      continue;
    }
    segments.add(entry.name);
  }
  return [...segments].sort();
}

/** Segments present under `root` that `ZONE_TABLE` does not name. */
export function unclassifiedSegments(root: string): string[] {
  return listZoneSegments(root).filter((segment) => !ZONE_BY_SEGMENT.has(segment));
}

/** Segments `ZONE_TABLE` names that no longer exist under `root`. */
export function staleSegments(root: string): string[] {
  const present = new Set(listZoneSegments(root));
  return ZONE_TABLE.map((entry) => entry.segment)
    .filter((segment) => !present.has(segment))
    .sort();
}

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { isCompiledBinaryEntry } from "../lib/self-invocation";
import { optionValue } from "../lib/args";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";
import { runAssetsSubcommand } from "../assets/command";
import { buildGraph } from "../gdgraph/build";
import { bunfigPreloadRoots, getCycles, getOrphans, loadGraph } from "../gdgraph/query";
import { computeAffected, type AffectedResult } from "../gdgraph/affected";
import { buildAffectedReport } from "../gdgraph/service";
import { findCandidates } from "../gdgraph/find";
import { querySymbol, resolveSymbolCandidates, resolveSymbols, transitiveCallers } from "../gdgraph/symbol";
import {
  RANKING_SCORE_LABEL,
  RETRIEVAL_NEXT_ACTIONS,
  formatRankingScore,
  formatRetrievalOutcome,
  retrievalOutcome,
  retrievalStatus,
} from "../lib/retrieval-codes";
import { findPath, labelNode } from "../gdgraph/path";
import { checkGraphStaleness, STALE_NOTE, UNKNOWN_NOTE, type StalenessCheck } from "../gdgraph/staleness";
import { isCapabilityEnabled } from "../capability/seam";
import { loadGdgraphConfig } from "../gdgraph/config";
import { writeRepomap } from "../gdgraph/repomap";
import { requireSymbols, SymbolsUnavailableError } from "../gdgraph/symbols-capability";
import { createTreesitterSpec, type GrammarDiagnosis } from "../gdgraph/treesitter/adapter";
// Through the owner's facade, not its internals — `src/lib/import-policy.ts`.
import { explainAbsentGraphTarget, loadDeletionTrail } from "../forgetting/service";
import { runInteractiveUnderMaintenanceLock } from "../lib/maintenance-lock";

export async function gdgraphCommand(args: string[]): Promise<void> {
  // Flow 290 (AC9/AC10): `build` rewrites the graph, so it runs under the
  // project's maintenance lock — taken HERE, before local-runner delegation,
  // so the delegated child (a copied template that knows nothing about the
  // lock) is covered by its parent. Re-entrant for an in-process caller that
  // already holds it (`sync --apply`, a triggered `rebuild`). The delegated
  // child itself runs with `KERYX_GDGRAPH_LOCAL=1` and never reaches this line.
  if (args[0] === "build" && process.env.KERYX_GDGRAPH_LOCAL !== "1") {
    await runInteractiveUnderMaintenanceLock(process.cwd(), "gdgraph build", () => gdgraphCommandUnlocked(args));
    return;
  }
  await gdgraphCommandUnlocked(args);
}

async function gdgraphCommandUnlocked(args: string[]): Promise<void> {
  if (process.env.KERYX_GDGRAPH_LOCAL !== "1") {
    const delegation = await delegateToLocalRunner(args);
    if (delegation.delegated) {
      // Flow 281 (gdgraph-template-provenance): see the long comment on
      // `delegateToLocalRunner` below for the decision and the rejected
      // alternatives. Short version — the copied local runner
      // (`.metaproject/core/gdgraph/cli.ts`) never calls `recordProvenance`,
      // so this is the ONLY place that can stamp provenance for a delegated
      // `build` without either duplicating provenance logic into the template
      // or waiting on every scaffolded project to run `keryx update`.
      //
      // Gated on the delegated command being exactly "build" (the only
      // delegatable command `SYNCED_MODULES` tracks provenance for — `query`
      // reads the graph, it does not build it) AND on the child having
      // exited successfully. A non-zero exit means the copied runner's own
      // `buildGraph()` call threw (or something else in that process failed)
      // before ever reaching its own success output; recording provenance
      // for a build that did not complete would claim the graph reflects a
      // commit it may not actually reflect.
      if (args[0] === "build" && delegation.exitCode === 0) {
        const { recordProvenance } = await import("../sync/provenance");
        await recordProvenance(process.cwd(), "gdgraph", new Date().toISOString());
      }
      return;
    }
  }

  const command = args[0];

  if (!command || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  if (command === "build") {
    const result = await buildGraph(process.cwd());
    console.log(`gdgraph build complete: ${result.nodes} nodes, ${result.edges} edges`);
    console.log(`summary: ${result.summaryPath}`);
    const { recordProvenance } = await import("../sync/provenance");
    await recordProvenance(process.cwd(), "gdgraph", new Date().toISOString());
    // Flow 280 (the graph-provenance stall): this in-process path already
    // stamps what it built, and that is NOT the chosen fix for the stall —
    // the fix is `../commands/sync.ts`'s per-module loop advancing provenance
    // on an empty diff, so `keryx sync --apply` alone reaches a recordable
    // wiki baseline without requiring a manual build at all.
    //
    // Flow 281 (gdgraph-template-provenance), AC3 (regression test,
    // `gdgraph.test.ts`): this call is exercised only when this branch itself
    // runs — no copied local runner present, or `gdgraph.treesitter` enabled
    // (see `delegateToLocalRunner`'s `treesitterOn` check below), so `build`
    // stays in-process. Flow 280 had found this call UNREACHABLE for a
    // normal (treesitter-off, scaffolded) project, because
    // `delegateToLocalRunner` handed `build` to
    // `.metaproject/core/gdgraph/cli.ts` before this line, and that copied
    // runner's own `build` handler never called `recordProvenance` at all.
    // Flow 281 closed that gap in `gdgraphCommand` itself, right after the
    // delegation call above returns — see the comment there and on
    // `delegateToLocalRunner` for the decision and the two rejected
    // alternatives (adding the call to the template; dropping delegation for
    // `build` entirely).
    return;
  }

  if (command === "query") {
    const asJson = args.includes("--json");
    const query = args
      .slice(1)
      .filter((arg) => !arg.startsWith("--"))
      .join(" ")
      .trim();
    const graph = await loadGraph(process.cwd());

    if (query === "cycles") {
      const cycles = getCycles(graph);
      // W7 AC4: `query cycles`/`query orphans` present the loaded graph's
      // content as current fact and had NO freshness check at all before
      // this fix (neither the printed note nor a JSON field) — the one
      // confirmed call site the spec referenced was elsewhere in this file.
      const freshness = await graphFreshness();
      if (asJson) {
        console.log(JSON.stringify({ query: "cycles", cycles, freshness }, null, 2));
        return;
      }
      if (cycles.length === 0) {
        console.log("No cycles found.");
        await printStaleNote(freshness);
        return;
      }
      for (const cycle of cycles) {
        console.log(cycle.join(" -> "));
      }
      await printStaleNote(freshness);
      return;
    }

    if (query === "orphans") {
      // A-8 (flow 356): a file `bunfig.toml` loads via `preload` (never by an
      // `import` this graph's scan can see) is a root, not a dead file.
      const roots = await bunfigPreloadRoots(process.cwd());
      const orphans = getOrphans(graph, roots);
      const freshness = await graphFreshness();
      if (asJson) {
        console.log(JSON.stringify({ query: "orphans", orphans, freshness }, null, 2));
        return;
      }
      if (orphans.length === 0) {
        console.log("No orphan modules found.");
        await printStaleNote(freshness);
        return;
      }
      for (const orphan of orphans) {
        console.log(orphan);
      }
      await printStaleNote(freshness);
      return;
    }

    console.error(`gdgraph query supports only: cycles, orphans (not "${query || "<empty>"}").`);
    console.error("gdgraph query does not do semantic/natural-language search. Instead:");
    console.error(`  find files by concept:   keryx gdgraph find "${query}"`);
    console.error('  search file contents:    keryx ctx rg "<pattern>"');
    console.error("  then map relationships:  keryx gdgraph affected <file>");
    process.exitCode = 1;
    return;
  }

  if (command === "find") {
    await runFind(args.slice(1));
    return;
  }

  if (command === "symbol") {
    await runSymbol(args.slice(1));
    return;
  }

  if (command === "symbols") {
    await runSymbolsCapability(args.slice(1));
    return;
  }

  if (command === "path") {
    await runPath(args.slice(1));
    return;
  }

  if (command === "affected") {
    await runAffected(args.slice(1));
    return;
  }

  if (command === "repomap") {
    await runRepomap(args.slice(1));
    return;
  }

  if (command === "context") {
    const { graphContext } = await import("../ctx/orient");
    console.log(await graphContext(process.cwd()));
    return;
  }

  if (command === "assets") {
    const result = await runAssetsSubcommand(process.cwd(), "gdgraph", args.slice(1));
    for (const line of result.lines) {
      if (result.exitCode === 0) {
        console.log(line);
      } else {
        console.error(line);
      }
    }
    process.exitCode = result.exitCode;
    return;
  }

  console.error(`Unknown gdgraph command: ${command}`);
  printHelp();
  process.exitCode = 1;
}

async function runPath(rest: string[]): Promise<void> {
  const positional = rest.filter((a) => !a.startsWith("--"));
  const from = positional[0];
  const to = positional[1];
  if (!from || !to) {
    console.error('Usage: keryx gdgraph path "<A>" "<B>"   (A/B: file path or symbol name)');
    process.exitCode = 1;
    return;
  }

  const graph = await loadGraph(process.cwd());
  const result = findPath(graph, from, to);
  const symbolsById = new Map((graph.symbols ?? []).map((s) => [s.id, s]));

  console.log(`# gdgraph path: ${from} -> ${to}`);
  console.log("");
  if (result.fromResolved.length === 0) {
    console.log(`Could not resolve "${from}" to a file or symbol. Try \`keryx gdgraph find\`.`);
    // W7 AC4: every outcome of a query command reports freshness, not only a
    // hit — an unresolved endpoint most needs to know whether the index
    // simply predates the file it could not find.
    await printStaleNote();
    return;
  }
  if (result.toResolved.length === 0) {
    console.log(`Could not resolve "${to}" to a file or symbol. Try \`keryx gdgraph find\`.`);
    await printStaleNote();
    return;
  }
  if (result.nodes.length === 0) {
    console.log("No path found in the graph (they may be in disconnected components).");
    if (!graph.symbols || graph.symbols.length === 0) {
      console.log("Note: symbol layer inactive — only file imports are linked. `keryx gdgraph symbols enable`.");
    }
    await printStaleNote();
    return;
  }

  console.log(`${result.nodes.length} node(s), ${result.nodes.length - 1} hop(s):`);
  result.nodes.forEach((node, i) => {
    console.log(`${i === 0 ? "- " : "  ↓ "}${labelNode(node, symbolsById)}`);
  });
  await printStaleNote();
}

async function runSymbolsCapability(rest: string[]): Promise<void> {
  const action = rest[0] ?? "status";
  const cwd = process.cwd();
  const manifestPath = path.join(cwd, ".metaproject", "metaproject.json");
  const { readFile, writeFile } = await import("node:fs/promises");
  const { setTreesitterEnabled, isTreesitterEnabled } = await import("../gdgraph/symbols-capability");

  if (!existsSync(manifestPath)) {
    console.error("No .metaproject/metaproject.json found (run `keryx init` first).");
    process.exitCode = 1;
    return;
  }
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as Record<string, unknown>;

  if (action === "enable" || action === "disable") {
    const next = setTreesitterEnabled(manifest, action === "enable");
    await writeFile(manifestPath, `${JSON.stringify(next, null, 2)}\n`, "utf8");
    console.log(`# gdgraph symbols ${action}d`);
    console.log("");
    if (action === "enable") {
      console.log("Next:");
      console.log("  1. keryx gdgraph assets pull tree-sitter-typescript tree-sitter-tsx tree-sitter-javascript");
      console.log("  2. keryx gdgraph build        # writes symbols.jsonl / calls.jsonl");
      console.log("  3. keryx gdgraph symbol \"<name>\"");
      console.log("");
      console.log("Requires the `web-tree-sitter` dependency; degrades to file-level if absent.");
    }
    return;
  }

  // status
  const enabled = isTreesitterEnabled(manifest);
  const graph = await loadGraph(cwd);
  console.log("# gdgraph symbols");
  console.log("");
  console.log(`capability: ${enabled ? "enabled" : "disabled"}`);
  console.log(`symbols: ${graph.symbols?.length ?? 0}`);
  console.log(`calls: ${graph.calls?.length ?? 0}`);
  if (enabled && (graph.symbols?.length ?? 0) === 0) {
    console.log("");
    console.log("Enabled but no symbols — run `keryx gdgraph build` (and pull grammars if missing).");
  }
  // W7 AC4: `symbols status` reports the built graph's own symbol/call
  // counts as current fact.
  await printStaleNote();
}

// T19 finding 4 (flow 234 review): a per-language capability probe for
// `requireSymbols()`'s optional `diagnoses` parameter. `capability/seam.ts`'s
// `resolveCapability` and `treesitter/adapter.ts`'s own
// `resolveTreesitterCapability` both discard the adapter (and therefore its
// `GrammarDiagnosis[]`) the instant `isAvailable()` reports false — by
// design, they only ever hand a caller "usable adapter, or null, degrade" —
// so neither can supply the missing-vs-incompatible breakdown AC5 requires.
// This probes the SAME two gates `resolveCapability` does (1: manifest-
// enabled; 2: the lazy optional-dependency import) using only what
// `capability/seam.ts` and `treesitter/adapter.ts` already export
// (`isCapabilityEnabled`, `createTreesitterSpec`, `spec.load`) — neither file
// is edited for this — but keeps the built adapter across gate 4
// (`isAvailable()`) so its `getDiagnoses()` (present on every real
// `TreesitterAdapter`; duck-typed here exactly the way `adapter.ts` itself
// narrows it internally) can be forwarded instead of thrown away. Never
// throws: any failure here degrades to `[]`, which `requireSymbols` already
// treats as "no symbol layer, no diagnoses supplied" (`no-symbol-layer`).
async function probeSymbolDiagnoses(cwd: string): Promise<GrammarDiagnosis[]> {
  try {
    const config = await loadGdgraphConfig(cwd);
    const spec = createTreesitterSpec(cwd, {
      languages: config.treesitter.languages,
      grammarsPath: config.treesitter.grammarsPath,
    });
    if (!(await isCapabilityEnabled(cwd, spec.id))) {
      return [];
    }
    let dep: unknown;
    if (spec.optionalDependency) {
      try {
        dep = await import(spec.optionalDependency);
      } catch {
        dep = undefined;
      }
    }
    const adapter = spec.load({ dep, asset: null }) as unknown as {
      isAvailable(): Promise<boolean>;
      getDiagnoses?: () => GrammarDiagnosis[];
    };
    await adapter.isAvailable().catch(() => false);
    return typeof adapter.getDiagnoses === "function" ? adapter.getDiagnoses() : [];
  } catch {
    return [];
  }
}

/**
 * How many symbol rows `keryx gdgraph symbol` prints. A DISPLAY limit and
 * nothing else: it may never reach a count, a distinct-name tally, or an
 * outcome code. Named rather than inlined so a reader can see that the 25 in
 * the slice and the 25 in the "+N more" line are one decision, which is what
 * made the old `matches.length > 25` check silently unreachable.
 */
const SYMBOL_PAGE_SIZE = 25;

async function runSymbol(rest: string[]): Promise<void> {
  const name = rest.filter((a) => !a.startsWith("--")).join(" ").trim();
  const asJson = rest.includes("--json");
  if (!name) {
    console.error('Usage: keryx gdgraph symbol "<name>" [--json]');
    process.exitCode = 1;
    return;
  }

  const graph = await loadGraph(process.cwd());
  if (!graph.symbols || graph.symbols.length === 0) {
    // T19 finding 4 (flow 234 review, AFC-13/AC5): an EXPLICIT demand for
    // symbol-level capability — `keryx gdgraph symbol` names exactly one
    // symbol, unlike `affected`'s best-effort symbol-aware fallback above —
    // must get a typed, actionable error, not silent prose at exit 0.
    // `requireSymbols`/`SymbolsUnavailableError` already existed
    // (`../gdgraph/symbols-capability.ts`) and were tested, but had no
    // production caller; this is that caller. `probeSymbolDiagnoses` below
    // forwards the per-language `GrammarDiagnosis[]` so the thrown error
    // distinguishes "grammar not installed" from "grammar installed but
    // incompatible with this runtime" (requirement 3) instead of one
    // indistinguishable "unavailable".
    const diagnoses = await probeSymbolDiagnoses(process.cwd());
    try {
      requireSymbols(graph, diagnoses);
      // `graph.symbols` was actually defined (just empty) — not a capability
      // failure, just nothing to look up. Falls through below with an empty
      // symbol set rather than reporting a phantom error.
    } catch (error) {
      if (!(error instanceof SymbolsUnavailableError)) {
        throw error;
      }
      // AC5 (AFC-M03): the norm's cause for this is `capability-unavailable`.
      // `error` keeps the finer-grained `SymbolsUnavailableCode`
      // (`no-symbol-layer` / `grammar-missing` / `grammar-incompatible`),
      // which says WHICH capability failed and how — a strict refinement of
      // the shared code, not a competing spelling for it.
      if (asJson) {
        console.log(
          JSON.stringify(
            {
              schemaVersion: 1,
              code: "capability-unavailable",
              error: error.code,
              message: error.message,
              remedy: error.remedy,
            },
            null,
            2,
          ),
        );
      } else {
        console.error("code: capability-unavailable");
        console.error(error.message);
        console.error(error.remedy);
      }
      process.exitCode = 1;
      return;
    }
  }

  if (!graph.symbols) {
    // Unreachable: `requireSymbols()` above only returns (instead of
    // throwing) when `graph.symbols !== undefined`, so falling through past
    // the guard above without it defined never actually happens — this
    // exists only so TypeScript's narrowing agrees, and as a defensive
    // backstop against that invariant ever changing silently.
    return;
  }

  // SCAN, not page (flow 235 T18 — the fifth instance of the shape T14/T15
  // closed inside `gdgraph find`).
  //
  // `resolveSymbolCandidates`'s `limit` defaults to 25, and this command took
  // that default. Every statement below was then computed from twenty-five
  // rows: the count in the reason, the number of distinct names, and — the one
  // that matters — the OUTCOME CODE. Reproduced on 2026-09-08 against a
  // synthetic built graph of 30 symbols named `handleAlpha` followed by 10
  // named `handleBeta`:
  //
  //   $ keryx gdgraph symbol "handle"
  //   code: ok
  //   ## Definitions (25, matched by name-contains-query)
  //
  // Forty symbols matched under two different names; the ambiguity guard
  // (`insufficient-evidence`) never saw the second name because the slice had
  // already removed it, so a query that cannot be answered was rendered as a
  // confident one. The same slice made the loose-query reason say
  // `"handle" matches 25 symbols across 25 different names` when sixty matched
  // under sixty names — and made the `… +N more` truncation notice below
  // structurally unable to fire, because `matches` had already been cut to 25
  // and `matches.length > 25` is then never true.
  //
  // So the resolve is unlimited and drives the classification and every count;
  // the 25 is applied HERE, once, purely to the rows printed, and is stated.
  const candidates = resolveSymbolCandidates(graph.symbols, name, Number.MAX_SAFE_INTEGER);
  const matches = candidates.map((candidate) => candidate.symbol);
  if (matches.length === 0) {
    // AC5: a completed lookup that found nothing is `no-match` — a real
    // answer, at exit 0 — and it escalates to exactly one bounded next step.
    console.log(`# gdgraph symbol: ${name}`);
    console.log("");
    for (const line of formatRetrievalOutcome(
      retrievalOutcome(
        "no-match",
        `the symbol layer holds ${graph.symbols.length} symbols; none is named "${name}" or contains it.`,
      ),
    )) {
      console.log(line);
    }
    await printStaleNote();
    return;
  }

  // Ambiguity guard: a loose query (e.g. "clone") matches several DIFFERENT
  // names, and unioning their callers/callees/impact is noise. List the matches
  // and ask for an exact name. Same-name overloads (one name, N defs) proceed.
  //
  // AC5: this is exactly `insufficient-evidence` — "кандидаты есть, но
  // недостаточны для заявленного контекста" — and naming it as such is what
  // lets a caller tell it apart from a no-match without parsing the prose.
  const distinctNames = [...new Set(matches.map((m) => m.name))];
  if (distinctNames.length > 1) {
    console.log(`# gdgraph symbol: ${name}`);
    console.log("");
    for (const line of formatRetrievalOutcome(
      retrievalOutcome(
        "insufficient-evidence",
        `"${name}" matches ${matches.length} symbols across ${distinctNames.length} different names — ` +
          "pick an exact one rather than unioning their callers and callees.",
      ),
    )) {
      console.log(line);
    }
    console.log("");
    for (const candidate of candidates.slice(0, SYMBOL_PAGE_SIZE)) {
      const m = candidate.symbol;
      console.log(`- ${m.name} (${m.kind}) — ${m.path}:${m.startLine}  [${candidate.tier}]`);
    }
    if (matches.length > SYMBOL_PAGE_SIZE) {
      console.log(`- … +${matches.length - SYMBOL_PAGE_SIZE} more (a display limit, not the end of the matches)`);
    }
    await printStaleNote();
    return;
  }

  const result = querySymbol(graph, name);

  console.log(`# gdgraph symbol: ${name}`);
  console.log("");
  console.log("code: ok");
  console.log("");
  // AC6 (AFC-M04) — an explainable candidate. The tier is WHY this definition
  // is here: an exact name is an answer, a substring capture may be a
  // coincidence, and the two used to render identically.
  // `querySymbol` resolves through the same 25-row default, so `definitions` is
  // a page whenever one name has more than 25 definitions — measured at 40
  // same-named functions, where this header read "## Definitions (25, matched
  // by exact-name)" with nothing saying fifteen were cut. `matches` is the
  // unlimited scan, so the two counts can be stated apart instead of collapsed.
  const shownDefinitions = result.definitions.length;
  console.log(
    shownDefinitions < matches.length
      ? `## Definitions (showing ${shownDefinitions} of ${matches.length} matched, matched by ${result.matchTier})`
      : `## Definitions (${shownDefinitions}, matched by ${result.matchTier})`,
  );
  if (shownDefinitions < matches.length) {
    console.log(
      `Display limit: ${matches.length - shownDefinitions} further definition(s) of this name are not listed, ` +
        "and the callers/callees below are those of the definitions shown.",
    );
  }
  for (const def of result.definitions) {
    const container = def.container ? ` in ${def.container}` : "";
    console.log(`- ${def.name} (${def.kind})${container} — ${def.path}:${def.startLine}`);
    if (def.signature) {
      console.log(`  ${def.signature}`);
    }
  }
  console.log("");
  console.log(`## Callers (${result.callers.length})`);
  printRefs(result.callers);
  console.log("");
  console.log(`## Callees (${result.callees.length})`);
  printRefs(result.callees);

  if (rest.includes("--impact")) {
    const depthArg = optionValue(rest, "--depth");
    const depth = depthArg !== undefined && Number.isFinite(Number.parseInt(depthArg, 10))
      ? Number.parseInt(depthArg, 10)
      : 3;
    const impact = transitiveCallers(graph, result.definitions.map((d) => d.id), depth);
    console.log("");
    console.log(`## Impact — transitive callers, depth ${depth} (${impact.length})`);
    if (impact.length === 0) {
      console.log("- none");
    }
    for (const node of impact.slice(0, 60)) {
      console.log(`- [hop ${node.hop}] ${node.label}`);
    }
    if (impact.length > 60) {
      console.log(`- … +${impact.length - 60} more`);
    }
  }
  await printDocumentedIn([...new Set(result.definitions.map((d) => d.path))]);
  await printStaleNote();
}

// code -> knowledge: wiki pages that document the given file(s). Best-effort and
// lazy so gdgraph never hard-depends on the wiki; silent when the wiki is empty.
async function printDocumentedIn(files: string[]): Promise<void> {
  try {
    const { wikiPagesForFile } = await import("../wiki/service");
    const cwd = process.cwd();
    const pages = new Set<string>();
    for (const file of files) {
      for (const page of await wikiPagesForFile(cwd, file)) pages.add(page);
    }
    if (pages.size === 0) return;
    console.log("");
    console.log(`## Documented in (wiki, ${pages.size})`);
    for (const page of [...pages].sort()) console.log(`- ${page}`);
  } catch {
    // wiki unavailable ⇒ skip silently.
  }
}

// Flow 237 T6 (AFC-28/AC-28): route through the tri-state result
// (`checkGraphStaleness`) instead of the boolean wrapper (`graphMaybeStale`),
// which collapsed "stale" and "unknown" into the same `STALE_NOTE` wording
// and discarded the reasons entirely. "unknown" (a git failure — staleness
// could not be determined) must never read as the confident "repo moved"
// claim that `STALE_NOTE` makes.
async function printStaleNote(precomputed?: StalenessCheck): Promise<void> {
  const check = precomputed ?? (await checkGraphStaleness(process.cwd()));
  if (check.status === "fresh") {
    return;
  }
  console.log("");
  console.log(check.status === "unknown" ? UNKNOWN_NOTE : STALE_NOTE);
  for (const reason of check.reasons) {
    console.log(`  - ${reason}`);
  }
}

// W7 AC4: the `--json` counterpart of `printStaleNote` — every JSON payload
// that presents graph output as current fact carries the SAME tri-state
// result as a `freshness` field, rather than nothing at all (a printed note
// has no JSON equivalent, so a `--json` caller previously had no way to know
// the graph might predate the working tree). `fresh` still reports as a
// field (`{status:"fresh",reasons:[]}`), not an omitted key — consistent and
// parseable rather than "absent means fresh".
async function graphFreshness(): Promise<StalenessCheck> {
  return checkGraphStaleness(process.cwd());
}

function printRefs(refs: Array<{ label: string; resolved: boolean }>): void {
  if (refs.length === 0) {
    console.log("- none");
    return;
  }
  for (const ref of refs.slice(0, 40)) {
    console.log(`- ${ref.label}${ref.resolved ? "" : "  (unresolved)"}`);
  }
  if (refs.length > 40) {
    console.log(`- … +${refs.length - 40} more`);
  }
}

// AC5 (AFC-M03) + AC6 (AFC-M04), flow 235.
//
// The measured defect: this renderer printed the identical
// "No files or symbols matched" line for a genuine no-match AND for a
// directory with no graph at all — both at exit 0 — and printed a confident
// ranked list for a query whose only matching term was in most of the corpus.
// It also discarded `FindResult.matched`, the reason each candidate was
// chosen, which was computed on every call and never rendered.
//
// `findCandidates` (gdgraph/find.ts) now classifies the outcome and carries
// the reason; this function's job is only to render one or the other.
async function runFind(rest: string[]): Promise<void> {
  const asJson = rest.includes("--json");
  const query = positionals(rest).join(" ").trim() || rest.filter((a) => !a.startsWith("--")).join(" ").trim();

  const graph = await loadGraph(process.cwd());
  const outcome = findCandidates(graph, query);
  // A completed search is exit 0 even when it found nothing: "результат с
  // нулём элементов не стирает coverage". Only `error` — the operation
  // produced no result — is non-zero.
  process.exitCode = retrievalStatus(outcome.code) === "error" ? 1 : 0;

  if (asJson) {
    // W7 AC4: the non-JSON branch below already calls `printStaleNote` on
    // every outcome; the `--json` branch returned before ever computing
    // freshness, so a JSON caller of `find` had no way to know the graph
    // might predate the working tree. Carried as a field, matching `query`.
    const freshness = await graphFreshness();
    console.log(
      JSON.stringify(
        {
          schemaVersion: 1,
          query,
          code: outcome.code,
          reason: outcome.reason,
          nextActions: outcome.nextActions,
          queryTerms: outcome.queryTerms,
          ubiquitousTerms: outcome.ubiquitousTerms,
          // `score` keeps its field name (a caller may already read it); the
          // NOUN for it, wherever it is rendered for a human, is "ranking
          // score" and never a probability (specification.md §3).
          scoreKind: RANKING_SCORE_LABEL,
          symbols: outcome.symbols,
          files: outcome.files,
          freshness,
        },
        null,
        2,
      ),
    );
    return;
  }

  console.log(`# gdgraph find: ${query || "<empty>"}`);
  console.log("");
  for (const line of formatRetrievalOutcome(outcome)) {
    console.log(line);
  }

  // `outcome.files` / `outcome.symbols` are the RANKED PAGE — ballast dropped
  // and sliced to the default 20/15 limits — while `outcome.reason` states what
  // matched and, when the two differ, carries `findCandidates`'s own labelled
  // "Showing N of M" clause. These headers counted the page under a bare noun,
  // so `## Files (20)` sat directly beneath a reason saying forty matched.
  if (outcome.symbols.length > 0) {
    console.log("");
    console.log(`## Symbols (${outcome.symbols.length} shown)`);
    for (const symbol of outcome.symbols) {
      console.log(`- ${symbol.name} (${symbol.kind}) — ${symbol.path}:${symbol.startLine}`);
      console.log(`  ${RANKING_SCORE_LABEL} ${formatRankingScore(symbol.score)} · ${symbol.reason}`);
    }
  }

  if (outcome.files.length > 0) {
    console.log("");
    console.log(`## Files (${outcome.files.length} shown)`);
    for (const result of outcome.files) {
      console.log(`- ${result.path}`);
      console.log(`  ${RANKING_SCORE_LABEL} ${formatRankingScore(result.score)} · ${result.reason}`);
    }
  }

  if (outcome.code === "ok" || outcome.code === "insufficient-evidence") {
    console.log("");
    console.log('Next: keryx gdgraph symbol "<name>" · keryx gdgraph affected <file>');
  }
  // Staleness is reported on EVERY outcome now, not only on a hit: a caller
  // told "nothing matched" most needs to know the index predates the tree.
  await printStaleNote();
}

async function runAffected(rest: string[]): Promise<void> {
  let target = positionals(rest)[0];
  if (!target) {
    console.error("Usage: keryx gdgraph affected <file-or-symbol> [--depth N] [--ranked] [--json] [--data-dir <dir>]");
    process.exitCode = 1;
    return;
  }

  const dataDir = optionValue(rest, "--data-dir");
  const freshnessHere = (): Promise<StalenessCheck> =>
    dataDir === undefined
      ? graphFreshness()
      : Promise.resolve({ status: "unknown", reasons: ["graph read from --data-dir: freshness is recorded in layers.json"] });
  const ranked = rest.includes("--ranked");
  const asJson = rest.includes("--json");
  const depthArg = optionValue(rest, "--depth");
  const parsedDepth = depthArg !== undefined ? Number.parseInt(depthArg, 10) : undefined;

  // Flow 308 (W8, Lane B, T6 / AC9): the `--json` path is now the shared
  // `buildAffectedReport` builder — the same one the impact-evidence
  // provider calls for its "importers" section — so the two are guaranteed
  // to print byte-identical JSON at the same graph state instead of two
  // independently-maintained copies of this logic drifting apart. Output is
  // unchanged: this reproduces the exact three JSON shapes (and the
  // caller-error stderr+exit-1 behavior) the inline version below printed.
  if (asJson) {
    try {
      const report = await buildAffectedReport(process.cwd(), target, {
        ...(parsedDepth !== undefined && Number.isFinite(parsedDepth) ? { depth: parsedDepth } : {}),
        ranked: true,
        ...(dataDir === undefined ? {} : { dataDir }),
      });
      console.log(JSON.stringify(report.json, null, 2));
      process.exitCode = report.exitCode;
    } catch (error) {
      console.error(`gdgraph: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
    return;
  }

  const config = await loadGdgraphConfig(process.cwd());
  const depth = parsedDepth !== undefined && Number.isFinite(parsedDepth) ? parsedDepth : config.affected.defaultDepth;

  const graph = await loadGraph(process.cwd(), dataDir);

  // Symbol-aware: if the target isn't a known file but names a symbol, resolve
  // it to its owning file so `affected "clonePipeline"` just works.
  const isFile = graph.nodes.some((n) => n.kind === "file" && n.path === target);
  let resolutionNote = "";
  if (!isFile && graph.symbols && graph.symbols.length > 0) {
    const hits = resolveSymbols(graph.symbols, target, 5);
    const files = [...new Set(hits.map((s) => s.path))];
    if (files.length > 0) {
      resolutionNote = `resolved symbol "${target}" → ${files[0]}${files.length > 1 ? ` (+${files.length - 1} more file)` : ""}`;
      target = files[0]!;
    }
  }

  // `resolveGraphTarget` refuses an ambiguous suffix rather than guessing, and
  // it refuses by throwing. Uncaught, that reached the user as a raw stack
  // trace, which buries a message that is already precise about what to type
  // instead. It is a caller error like the two below it, so it gets the same
  // shape: the message on stderr, exit 1, no trace.
  let affected: ReturnType<typeof computeAffected>;
  try {
    affected = computeAffected(graph, target, {
      depth: Number.isFinite(depth) ? depth : config.affected.defaultDepth,
      ranked: ranked || asJson,
    });
  } catch (error) {
    console.error(`gdgraph: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  // AFC-10 (flow 234, phase 2, frozen AC3): "an unknown target differs from
  // indexed/no edges." `gdgraph/service.ts`'s `createGdgraphService().affected()`
  // already makes this distinction (throws `UnknownGraphTargetError`), but this
  // command calls `computeAffected()` directly and owns its own symbol-aware
  // pre-resolution above (rewriting `target` to a resolved file when it names a
  // symbol) — behavior the service facade does not perform — so routing through
  // the facade here would mean reloading the graph/config a second time and
  // either dropping that pre-resolution or duplicating it on the facade side.
  // Replicating the membership check locally against the already-loaded graph
  // is the minimal, faithful fix: `affected.target` is the RESOLVED target
  // (exact/suffix match), or — per `target.ts`'s own contract — the normalized
  // input unchanged when nothing matched, so membership in the loaded node set
  // is exactly the signal that distinguishes "never indexed" from "indexed,
  // zero edges".
  // AC5 (AFC-M03, flow 235): "index-incomplete — индекс не позволяет ответить"
  // is a DIFFERENT cause from "target-not-indexed", and it must be checked
  // first. An index with no file nodes has no standing to say a target was
  // never indexed — it cannot say anything about any target. Before this,
  // running `affected` in a directory with no graph reported every target as
  // not-a-node, which reads as "your path is wrong" when the truth is "there
  // is no index here".
  if (graph.nodes.length === 0) {
    const outcome = retrievalOutcome(
      "index-incomplete",
      "the graph index holds no file nodes — it was never built here, or its storage is unreadable. " +
        "No claim is being made about whether this target exists.",
    );
    // W7 AC4: `runAffected` had NO freshness check anywhere in the function —
    // not on this early refusal, not on the target-not-indexed refusal below,
    // and not on the success path — despite `affected` being one of the two
    // subcommands the spec explicitly names as presenting graph output as
    // current fact. Added to every exit point below.
    const freshness = await freshnessHere();
    if (asJson) {
      console.log(
        JSON.stringify(
          {
            schemaVersion: 1,
            code: outcome.code,
            error: outcome.code,
            reason: outcome.reason,
            nextActions: outcome.nextActions,
            target,
            dependencies: [],
            dependents: [],
            freshness,
          },
          null,
          2,
        ),
      );
    } else {
      for (const line of formatRetrievalOutcome(outcome)) {
        console.error(line);
      }
      await printStaleNote(freshness);
    }
    process.exitCode = 1;
    return;
  }

  const isKnownNode = graph.nodes.some((node) => node.path === affected.target);
  if (!isKnownNode) {
    // Flow 242 T9/F3: `target-not-indexed` was the whole answer for a file that
    // was DELETED and for one that never existed — measured on a scratch
    // project, `affected src/billing.ts` (deleted) and `affected
    // src/nonexistent.ts` printed the same code and the same prose.
    //
    // The code stays `target-not-indexed`. It is a closed vocabulary
    // (`src/lib/retrieval-codes.ts`, verbatim from the norm) and inventing a
    // `target-removed` member here would fork it — the exact defect that module
    // exists to prevent. The distinction travels in an ADDITIVE `removal` field
    // instead, which a caller can branch on and a transport can carry, and which
    // no existing consumer of `code`/`error`/`reason` is affected by.
    const absence = explainAbsentGraphTarget(
      graph,
      affected.target,
      await loadDeletionTrail(process.cwd()),
    );
    // A caller error (typo, wrong path, or a new file the graph has not been
    // rebuilt for), not an empty-but-valid answer — exit 1, matching this
    // file's own convention for a bad argument (missing-argument usage above,
    // and the unknown-subcommand / unknown-query-verb paths further up).
    const message =
      `gdgraph: "${target}" is not a node in the built graph (never indexed, or the ` +
      `path/symbol does not exist) — this is not the same as an indexed target with ` +
      `zero edges. Run \`keryx gdgraph build\` if the file is new, or double-check the path.`;
    // T19 finding 6 (flow 234 review): a caller that asked for `--json` got
    // empty stdout and this prose on stderr — a JSON consumer parsing stdout
    // saw nothing at all, not even a machine-readable failure. Matches
    // `commands/modules.ts`'s own convention (its "not-initialized" branch):
    // a structured error object on stdout under `--json`, prose on stderr
    // otherwise — never both for the same failure.
    //
    // AC5 (AFC-M03, flow 235): the DISTINCTION this branch makes was already
    // right; what it lacked was a stable code. `unknown-graph-target` was a
    // spelling private to this file — a caller could not branch on it and a
    // transport could not preserve it, because it is not in the norm's closed
    // vocabulary. `code` is now that vocabulary's `target-not-indexed`;
    // `error` keeps carrying a value for existing consumers, and carries the
    // same one so the two can never disagree.
    const freshness = await freshnessHere();
    if (asJson) {
      console.log(
        JSON.stringify(
          {
            schemaVersion: 1,
            code: "target-not-indexed",
            error: "target-not-indexed",
            reason: message,
            nextActions: RETRIEVAL_NEXT_ACTIONS["target-not-indexed"],
            target,
            dependencies: [],
            dependents: [],
            removal: {
              verdict: absence.verdict,
              reason: absence.reason,
              referencedBy: absence.referencedBy,
              trailPath: absence.removal.path,
            },
            freshness,
          },
          null,
          2,
        ),
      );
    } else {
      console.error("code: target-not-indexed");
      console.error(message);
      console.error(`removal: [${absence.verdict}] ${absence.reason}`);
      await printStaleNote(freshness);
    }
    process.exitCode = 1;
    return;
  }

  if (resolutionNote && !asJson) {
    console.log(`# ${resolutionNote}`);
    console.log("");
  }

  if (asJson) {
    console.log(JSON.stringify({ ...affected, freshness: await freshnessHere() }, null, 2));
    return;
  }

  // Default / --depth 1 output is byte-for-byte identical to the pre-block
  // renderer (Dependencies + Dependents sections, sorted). `--ranked` is
  // strictly additive below.
  console.log(`# Affected context for ${affected.target}`);
  console.log("");
  console.log("## Dependencies");
  printList(affected.dependencies);
  console.log("");
  console.log("## Dependents");
  printList(affected.dependents);

  if (ranked) {
    console.log("");
    console.log("## Blast Radius (ranked)");
    if (affected.ranked.length === 0) {
      console.log("- none");
    } else {
      for (const entry of affected.ranked) {
        console.log(`- ${entry.path} (hop ${entry.hop}, fanIn ${entry.fanIn})`);
      }
    }
  }
  await printStaleNote(dataDir === undefined ? undefined : await freshnessHere());
}

async function runRepomap(rest: string[]): Promise<void> {
  const budgetArg = optionValue(rest, "--budget");
  const budget = budgetArg !== undefined ? Number.parseInt(budgetArg, 10) : undefined;
  const seed = collectSeeds(rest);
  if (rest.includes("--changed")) {
    seed.push(...(await changedFiles()));
  }

  const config = await loadGdgraphConfig(process.cwd());
  const graph = await loadGraph(process.cwd());
  const result = await writeRepomap(process.cwd(), graph, config, {
    ...(budget !== undefined && Number.isFinite(budget) ? { budget } : {}),
    ...(seed.length > 0 ? { seed } : {}),
  });

  // AFC-12 already made `computeRepomap` refuse rather than truncate a required
  // set, and `formatRepomap` (the agent boundary) already renders that refusal.
  // This surface never got it: measured on 2026-09-08, a `--seed` whose
  // required set did not fit printed
  //
  //   gdgraph repomap complete: 0 entries, ~0 tokens
  //   omitted (over budget): 2
  //
  // at exit 0 — the word "complete" applied to a map that was refused, and the
  // seed the caller explicitly asked to protect never named. Same vocabulary as
  // the agent boundary so the two surfaces cannot drift.
  if (result.overflow !== undefined) {
    console.error(
      `gdgraph repomap ${result.overflow.code}: the required entry "${result.overflow.requiredId}" does not fit ` +
        "within the token budget.",
    );
    console.error("No entries were written: a partial required set is never reported as a map.");
    console.error("Raise --budget, or narrow --seed, and retry.");
    process.exitCode = 1;
    return;
  }

  console.log(`gdgraph repomap complete: ${result.entries.length} entries, ~${result.tokens} tokens`);
  if (result.omitted > 0) {
    // `omitted` alone is a scalar a reader cannot check. `omittedOptional`
    // names the paths and has always been on the result; only the agent
    // boundary printed them.
    console.log(`omitted (over budget): ${result.omitted}`);
    for (const path of result.omittedOptional.slice(0, 40)) {
      console.log(`  - ${path}`);
    }
    if (result.omittedOptional.length > 40) {
      console.log(`  - … +${result.omittedOptional.length - 40} more`);
    }
  }
  if (result.entries.length === 0 && result.omitted > 0) {
    console.log(
      "0 entries is a budget decision about this map, not a claim that the graph holds no ranked files.",
    );
  }
  console.log(`repomap: ${result.path}`);
  // W7 AC4: `repomap` ranks and writes real graph content (a seeded file map)
  // as current fact, the same class of output `affected`/`query`/`find`
  // present — it had no freshness check at all.
  await printStaleNote();
}

// Collect free positional arguments, skipping flags + their consumed values.
function positionals(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === "--depth" || arg === "--budget" || arg === "--data-dir") {
      i += 1;
      continue;
    }
    if (arg === "--seed") {
      while (i + 1 < args.length && !args[i + 1]?.startsWith("--")) {
        i += 1;
      }
      continue;
    }
    if (arg?.startsWith("--")) {
      continue;
    }
    if (arg) {
      out.push(arg);
    }
  }
  return out;
}

function collectSeeds(args: string[]): string[] {
  const seeds: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--seed") {
      while (i + 1 < args.length && !args[i + 1]?.startsWith("--")) {
        i += 1;
        const value = args[i];
        if (value) {
          seeds.push(value);
        }
      }
    }
  }
  return seeds;
}

// Best-effort changed-file discovery for `--changed` personalization. Local git
// only; failure ⇒ no seeds (never blocks, never networks).
async function changedFiles(): Promise<string[]> {
  return new Promise((resolve) => {
    try {
      const child = spawn("git", ["diff", "--name-only", "HEAD"], {
        cwd: process.cwd(),
        stdio: ["ignore", "pipe", "ignore"],
      });
      let out = "";
      child.stdout?.on("data", (chunk) => {
        out += String(chunk);
      });
      child.on("error", () => resolve([]));
      child.on("close", () => {
        resolve(out.split("\n").map((line) => line.trim()).filter(Boolean));
      });
    } catch {
      resolve([]);
    }
  });
}

// Flow 281 (gdgraph-template-provenance), T6: the repair for the
// no-provenance-on-delegated-build defect lives in this function's caller
// (`gdgraphCommand`, right after it calls this), not here and not in the
// template `.metaproject/core/gdgraph/cli.ts` is rendered from
// (`renderGdgraphCoreCli`, `src/lib/templates.ts`). Recorded per AC5:
//
// Why this function (delegation) exists at all, read from what it actually
// gates: `.metaproject/core/gdgraph/cli.ts` is a deliberately minimal,
// STANDALONE-invocable copy (`bun .metaproject/core/gdgraph/cli.ts build`
// works with nothing but that one file plus its `GDGRAPH_CORE_SOURCES`
// siblings — no installed keryx package required at all). Delegation makes
// `keryx gdgraph build`/`query` — run through the full, installed CLI —
// exercise that SAME copied code path rather than a second, package-side
// implementation that could silently drift from what the standalone runner
// does (exactly the class of drift `gdgraph/core-sources.test.ts` already
// guards for the source files it copies). `treesitterOn` below is the one
// carve-out: the copy has no capability seam, so a project that turned on
// the symbol layer needs the package's own `build` to run instead.
//
// Two repairs were considered and rejected:
//   - Add `recordProvenance` to the template
//     (`renderGdgraphCoreCli`/`src/lib/templates.ts`): rejected — see the
//     comment on that function. Short form: it would need to duplicate
//     `src/sync/provenance.ts`'s HEAD-resolution logic into the template (the
//     copied runner cannot import package-internal modules), AND it would
//     only reach a project on that project's NEXT `keryx init`/`keryx
//     update` — every already-scaffolded project would stay broken.
//   - Drop delegation for `build` entirely (always run the package's own
//     `buildGraph()` in-process): rejected — it would throw away the
//     standalone-invocability guarantee above (or leave the copied runner's
//     own `build` handler out of step with a package that had since fixed a
//     graph-building bug), for a fix that a simpler, additive change (record
//     provenance in the caller after the delegated child exits) achieves
//     without touching what `build` actually does.
//
// The chosen repair — `gdgraphCommand` calling `recordProvenance` itself once
// this function reports a successful delegated `build` — fixes EVERY existing
// scaffolded project (old or new `.metaproject/core/gdgraph/cli.ts` alike) as
// soon as that project's keryx is upgraded, with no `keryx update` needed:
// the fix lives in package code that ships with the keryx binary, not in
// anything copied into the project.
async function delegateToLocalRunner(
  args: string[],
): Promise<{ delegated: false } | { delegated: true; exitCode: number }> {
  const localRunner = path.join(
    process.cwd(),
    ".metaproject",
    "core",
    "gdgraph",
    "cli.ts",
  );

  // A compiled CLI is not a Bun interpreter; use its built-in graph commands.
  if (isCompiledBinaryEntry(process.argv[1] ?? "") || !existsSync(localRunner)) {
    return { delegated: false };
  }

  // New surfaces (repomap/assets) + affected flags are only implemented in this
  // package runner, not the copied core cli.ts. Delegate legacy commands only.
  const command = args[0];
  // The copied local runner lacks the capability seam, so it can only produce the
  // file-level graph. When `gdgraph.treesitter` is enabled, keep `build` in the
  // package process so `enrichBuildWithSymbols` runs and writes the symbol layer.
  const treesitterOn =
    command === "build" && (await isCapabilityEnabled(process.cwd(), "gdgraph.treesitter"));
  // Only delegate query for the two verbs the local runner actually implements;
  // an unsupported query must reach the package handler so it can redirect to
  // `find` / `ctx rg` / `affected`. `affected` is package-only now so it can be
  // symbol-aware (the package default output stays legacy-identical). `find` /
  // `symbol` / `path` are package-only.
  // `--json` query output is a package-only capability (the copied local runner
  // predates it); keep those in-process so the package handler serves them.
  const delegatable = (command === "build" && !treesitterOn)
    || (command === "query" && !args.includes("--json") && (args[1] === "cycles" || args[1] === "orphans"));
  if (!delegatable) {
    return { delegated: false };
  }

  const exitCode = await new Promise<number>((resolve, reject) => {
    // R1-01: `localRunner` is a `.metaproject/core/gdgraph/cli.ts` keryx
    // itself scaffolded into the project — not a user-authored tool — and it
    // runs with `cwd: process.cwd()`, the same directory a hostile `.env`/
    // `bunfig.toml` could occupy. Same flags as every other bun-entry spawn;
    // see `src/lib/safe-exec.ts`.
    const child = spawn(process.execPath, [...SAFE_BUN_SPAWN_ARGS, localRunner, ...args], {
      cwd: process.cwd(),
      stdio: "inherit",
      env: {
        ...process.env,
        KERYX_GDGRAPH_LOCAL: "1",
      },
    });

    child.on("error", reject);
    child.on("close", (code) => {
      resolve(code ?? 1);
    });
  });

  process.exitCode = exitCode;
  return { delegated: true, exitCode };
}

function printHelp(): void {
  console.log(`keryx gdgraph

Usage:
  keryx gdgraph build
  keryx gdgraph query cycles
  keryx gdgraph query orphans
  keryx gdgraph find "<terms>"
  keryx gdgraph symbol "<name>" [--json]
  keryx gdgraph symbols <enable|disable|status>
  keryx gdgraph path "<A>" "<B>"
  keryx gdgraph affected <file-or-symbol> [--depth N] [--ranked] [--json] [--data-dir <dir>]
  keryx gdgraph repomap [--budget N] [--seed <path>...] [--changed]
  keryx gdgraph context
  keryx gdgraph assets list | verify [<id>] | pull <id>
`);
}

function printList(items: string[]): void {
  if (items.length === 0) {
    console.log("- none");
    return;
  }

  for (const item of items) {
    console.log(`- ${item}`);
  }
}

export type { AffectedResult };

// LWG-11 deterministic refresh, marker migration, and provenance stamping
// (flow 227, phase 2).
//
// NOTHING HERE CALLS A MODEL. That is the point of the phase: the machine half
// of a page is repaired mechanically, and prose — the half that needs
// judgement — is left for phase 3 and for people. AC2 pins it with a provider
// that throws on any call.
//
// The Reference content comes from `collectGraphWikiCandidates`
// (`./service`), the same function `wiki collect` uses. Not an extracted copy
// of its renderer and not a second implementation: one renderer means a change
// to the Reference format reaches `refresh` automatically rather than drifting
// away from it. That is the fourth time in this package that reusing an
// existing read was the right call, after `validModuleNames`,
// `wikiPruneOrphans` and `computePageNodeHash`.

import { readFile } from "node:fs/promises";
import path from "node:path";
import { loadGraph } from "../gdgraph/query";
import { collectPages, computeModuleKeyFiles } from "./collect";
import { resolveDescribeSet } from "./describes";
import { openWikiWriteContext, type WikiWriteContext, writeWikiPage } from "./history";
import { bumpPatch, nextPageVersion } from "./page-invariants";
import {
  findManagedBlock,
  replaceManagedBlock,
  wrapReferenceSection,
} from "./managed-block";
import { computeVerifiedScope, writeProvenance } from "./provenance";
import { collectGraphWikiCandidates } from "./service";
import {
  describeSourceGate,
  resolveWikiSourceGate,
  type StalenessProbe,
  type StalenessStatus,
  type WikiHeadInput,
  type WikiSourceGate,
} from "./staleness";
import type { WikiPage } from "./types";

const DEFAULT_LIMIT = 400;

export type RefreshAction =
  | "refreshed"
  | "unchanged"
  | "conflict"
  | "no-block"
  | "no-source"
  /**
   * The code graph this page would be regenerated from is in error (flow 236
   * T8 / AFC-08). The existing block is preserved and the failure is reported,
   * rather than a page being rewritten from a source that could not be
   * interrogated.
   */
  | "stale-source";

export interface RefreshPageResult {
  path: string;
  action: RefreshAction;
  /** Set when `action` is `conflict`. */
  reason?: string;
  /** Version after the refresh, when one happened. */
  version?: string;
}

export interface RefreshResult {
  pages: RefreshPageResult[];
  refreshed: number;
  unchanged: number;
  conflicts: number;
  /** Pages left alone because the source graph was in error. */
  staleSource: number;
  /**
   * What the run knew about its own input. Carried in the result — and so in
   * `--json` — so a caller cannot mistake a run over a stale graph for a run
   * over a current one.
   */
  source: { status: StalenessStatus; reasons: readonly string[]; stampedAt: string | null };
}

export interface MigrateResult {
  migrated: string[];
  /** Pages with no Reference section — left alone, not given one. */
  skippedNoSection: string[];
  /** Pages already carrying markers. */
  alreadyMigrated: string[];
  /** Pages whose markers or headings are damaged; reported, never rewritten. */
  malformed: Array<{ path: string; reason: string }>;
}

function wikiRoot(cwd: string): string {
  return path.join(cwd, ".metaproject", "wiki");
}

/** Lift the `## Reference` section out of a freshly generated page. */
function referenceSectionOf(generated: string): string | null {
  const lines = generated.split("\n");
  const start = lines.findIndex((line) => /^##\s+Reference\b/i.test(line.trim()));
  if (start < 0) {
    return null;
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if (/^#{1,2}\s/.test(lines[index] ?? "")) {
      end = index;
      break;
    }
  }
  return lines.slice(start, end).join("\n").replace(/\s+$/, "");
}

/**
 * Add markers to an existing corpus. Idempotent, and never authors content:
 * a page without a Reference section is skipped rather than given one, and a
 * damaged page is reported rather than repaired by guesswork.
 */
export async function migrateMarkers(
  cwd: string,
  options: { dryRun?: boolean; history?: WikiWriteContext } = {},
): Promise<MigrateResult> {
  let history = options.history;
  const result: MigrateResult = {
    migrated: [],
    skippedNoSection: [],
    alreadyMigrated: [],
    malformed: [],
  };

  for (const page of await collectPages(cwd)) {
    const content = await readFile(page.absolutePath, "utf8");
    const state = findManagedBlock(content);

    if (state.kind === "present") {
      result.alreadyMigrated.push(page.relativePath);
      continue;
    }
    if (state.kind === "no-reference-section") {
      result.skippedNoSection.push(page.relativePath);
      continue;
    }
    if (state.kind === "malformed") {
      result.malformed.push({ path: page.relativePath, reason: state.reason });
      continue;
    }

    const wrapped = wrapReferenceSection(content);
    if (wrapped === null) {
      result.skippedNoSection.push(page.relativePath);
      continue;
    }
    if (!options.dryRun) {
      history ??= await openWikiWriteContext(cwd, "wiki migrate-markers");
      await writeWikiPage(history, page.absolutePath, wrapped);
    }
    result.migrated.push(page.relativePath);
  }

  return result;
}

/** patch-only bump; a mechanical Reference refresh is never minor or major. */
export { bumpPatch };

export function appendChangelogLine(content: string, line: string): string {
  const lines = content.split("\n");
  const heading = lines.findIndex((entry) => /^##\s+Changelog\s*$/i.test(entry.trim()));
  if (heading < 0) {
    return `${content.replace(/\s+$/, "")}\n\n## Changelog\n\n${line}\n`;
  }
  let insert = heading + 1;
  while (insert < lines.length && (lines[insert] ?? "").trim().length === 0) {
    insert += 1;
  }
  lines.splice(insert, 0, line);
  return lines.join("\n");
}

export interface RefreshInput {
  cwd: string;
  /** Wiki-relative page path; omit to refresh every page carrying a block. */
  page?: string | undefined;
  /** Restrict processing to these Wiki-relative page keys. */
  onlyPages?: ReadonlySet<string> | undefined;
  /** Overwrite a hand-edited block. */
  force?: boolean | undefined;
  dryRun?: boolean | undefined;
  /**
   * What the caller's git could tell it about HEAD. A revision is stamped
   * only when this is `resolved` AND the source graph demonstrably saw it —
   * see `resolveWikiSourceGate`. `failed` (git present, could not answer) is
   * carried through as its own fact rather than flattened into "no head",
   * because the two lead to opposite behaviour here (AFC-22, flow 236 T13).
   */
  head: WikiHeadInput;
  now?: () => Date;
  /** Injection seam for tests; defaults to the real `checkGraphStaleness`. */
  checkStaleness?: StalenessProbe | undefined;
  /** History run page writes are recorded under (flow 367); defaults to `wiki refresh`. */
  history?: WikiWriteContext | undefined;
  /** Read the code graph from this gdgraph data directory instead of the project's own (a review package's). */
  dataDir?: string | undefined;
}

export async function refreshPages(input: RefreshInput): Promise<RefreshResult> {
  const cwd = input.cwd;
  const generatedAt = (input.now ?? (() => new Date()))().toISOString();
  // AFC-08: ask how old the source is BEFORE generating anything from it.
  const gate = await resolveWikiSourceGate(cwd, input.head, input.checkStaleness);
  const graph = await loadGraph(cwd, input.dataDir);
  const keyFilesIndex = computeModuleKeyFiles(graph);
  const knownPaths = new Set(
    graph.nodes.filter((node) => node.kind === "file").map((node) => node.path),
  );

  const candidates = await collectGraphWikiCandidates(cwd, generatedAt, DEFAULT_LIMIT, null, input.dataDir);
  const referenceBySlug = new Map<string, string>();
  for (const candidate of candidates) {
    const section = referenceSectionOf(candidate.content);
    if (section !== null) {
      referenceBySlug.set(candidate.slug, section);
    }
  }

  const pages = (await collectPages(cwd)).filter(
    (page) => (input.page === undefined || page.relativePath === input.page) &&
      (input.onlyPages === undefined || input.onlyPages.has(page.relativePath)),
  );

  const result: RefreshResult = {
    pages: [],
    refreshed: 0,
    unchanged: 0,
    conflicts: 0,
    staleSource: 0,
    source: { status: gate.status, reasons: gate.reasons, stampedAt: gate.stampableHead },
  };

  const history = input.history ?? (await openWikiWriteContext(cwd, input.force ? "wiki refresh --force" : "wiki refresh"));
  for (const page of pages) {
    const outcome = await refreshOne({
      page,
      cwd,
      graph,
      knownPaths,
      keyFilesIndex,
      referenceBySlug,
      force: input.force === true,
      dryRun: input.dryRun === true,
      // NOT `input.head`: only a revision the source actually saw.
      head: gate.stampableHead ?? undefined,
      gate,
      generatedAt,
      history,
    });
    result.pages.push(outcome);
    if (outcome.action === "refreshed") result.refreshed += 1;
    else if (outcome.action === "unchanged") result.unchanged += 1;
    else if (outcome.action === "conflict") result.conflicts += 1;
    else if (outcome.action === "stale-source") result.staleSource += 1;
  }

  return result;
}

async function refreshOne(input: {
  page: WikiPage;
  cwd: string;
  graph: Awaited<ReturnType<typeof loadGraph>>;
  knownPaths: Set<string>;
  keyFilesIndex: ReadonlyMap<string, string[]>;
  referenceBySlug: ReadonlyMap<string, string>;
  force: boolean;
  dryRun: boolean;
  head: string | undefined;
  gate: WikiSourceGate;
  generatedAt: string;
  history: WikiWriteContext;
}): Promise<RefreshPageResult> {
  const { page } = input;
  const content = await readFile(page.absolutePath, "utf8");
  const state = findManagedBlock(content);

  if (state.kind !== "present") {
    return {
      path: page.relativePath,
      action: state.kind === "malformed" ? "conflict" : "no-block",
      ...(state.kind === "malformed" ? { reason: state.reason } : {}),
    };
  }
  if (state.block.handEdited && !input.force) {
    // Refused, not overwritten. See managed-block.ts: a human who edited
    // inside the machine region probably meant to.
    return {
      path: page.relativePath,
      action: "conflict",
      reason: "the managed block was edited by hand; pass --force to overwrite it",
    };
  }

  const slug = page.relativePath.replace(/^.*\//, "").replace(/\.md$/, "");
  const replacement = input.referenceBySlug.get(slug);
  if (replacement === undefined) {
    // The graph no longer produces this page. Saying so is more useful than
    // silently leaving a stale block that looks maintained.
    return { path: page.relativePath, action: "no-source" };
  }

  if (state.block.content.trim() === replacement.trim()) {
    // AC9: an already-current page is not rewritten at all — no version bump,
    // no changelog line, no provenance stamp. Stamping here would assert a
    // verification that never happened.
    return { path: page.relativePath, action: "unchanged" };
  }

  if (input.gate.preserveGenerated) {
    // AFC-08 / wiki-specification.md §7: "Ошибка source сохраняет старый block
    // и видимый stale/unknown result." The block WOULD have changed, and that
    // is exactly why it must not: the replacement was derived from a graph
    // whose freshness we could not establish. Preserve, and say so.
    return {
      path: page.relativePath,
      action: "stale-source",
      reason: describeSourceGate(input.gate),
    };
  }

  let next = replaceManagedBlock(content, replacement);
  if (next === null) {
    return { path: page.relativePath, action: "conflict", reason: "block replacement failed" };
  }

  // One patch above both Version and the newest changelog entry (flow 367), so
  // a page whose Version had fallen behind its changelog is not left behind.
  const version = nextPageVersion(content);
  next = next.replace(/^Version:\s*.+$/m, `Version: ${version}`);

  const describeSet = resolveDescribeSet({
    page: { relativePath: page.relativePath },
    content: next,
    knownPaths: input.knownPaths,
    keyFilesIndex: input.keyFilesIndex,
  });
  const scope = await computeVerifiedScope(input.cwd, describeSet.paths, input.graph);
  next = writeProvenance(next, {
    ...(input.head ? { verifiedAt: input.head } : {}),
    verifiedScope: scope,
  });

  const stamp = input.head ? ` (${input.head.slice(0, 8)})` : "";
  // When the source was stale the page says so in its own changelog. Without
  // this the only difference between a refresh from a current graph and one
  // from a graph six commits behind is an ABSENT `VerifiedAt` line, which is
  // far too quiet a signal to carry the difference.
  const note =
    input.gate.status === "stale" ? " Source graph was stale; VerifiedAt was not advanced." : "";
  next = appendChangelogLine(
    next,
    `- ${version} - Reference refreshed from the code graph${stamp}.${note}`,
  );

  if (!input.dryRun) {
    await writeWikiPage(input.history, page.absolutePath, next);
  }
  return { path: page.relativePath, action: "refreshed", version };
}

/**
 * Stamp provenance without touching content (LWG-4's writing half).
 *
 * This is what "a human looked and confirmed" means, and it is what turns the
 * phase-1 report from all-`unknown` into a real backlog. It deliberately does
 * NOT regenerate anything: verification and repair are different claims.
 *
 * AFC-08 (flow 236 T8): unlike `refreshPages`, this REFUSES on any source that
 * is not fresh rather than doing reduced work. Refresh has honest work left
 * when the graph is old — the block it writes is genuinely what that graph
 * says — but verify's entire product IS the freshness claim. Both of the
 * fields it writes depend on the graph: `VerifiedAt` asserts the page was
 * checked at a revision, and `VerifiedScope` hashes a describe-set that
 * `resolveDescribeSet` derives from the graph's key-file index and node set,
 * so a graph that has not seen a newly added file silently produces a scope
 * NARROWER than the page's real surface — a verification over less than it
 * appears to cover. There is no reduced-but-honest version of that, so the
 * command says what is wrong and stops. The remedy is one cheap command.
 */
export async function verifyPages(input: {
  cwd: string;
  page?: string | undefined;
  /** See `RefreshInput.head`. `failed` is refused outright, below. */
  head: WikiHeadInput;
  /** Injection seam for tests; defaults to the real `checkGraphStaleness`. */
  checkStaleness?: StalenessProbe | undefined;
  /**
   * Stamp every page rather than one. Required for corpus-wide stamping and
   * named `baseline` rather than `all` on purpose: stamping 44 pages at once
   * does NOT mean 44 pages were read. It establishes a starting line so the
   * freshness report can measure drift from somewhere, and the caller has to
   * say that is what they meant.
   */
  baseline?: boolean | undefined;
  /** History run page writes are recorded under (flow 367); defaults to `wiki verify`. */
  history?: WikiWriteContext | undefined;
}): Promise<Array<{ path: string; verifiedAt: string | null; verifiedScope: string }>> {
  if (input.page === undefined && input.baseline !== true) {
    throw new Error(
      "wiki verify: pass --page <path> to record that a page was reviewed, or --baseline to stamp the whole corpus as a measurement starting line. Stamping every page silently would assert a review that did not happen.",
    );
  }

  // AFC-22 (flow 236 T13, F236-02). This refusal comes FIRST and does not
  // consult the gate, because when git breaks the gate itself goes `unknown`
  // for the same reason — and the old condition below then read that as the
  // supported git-free project and stamped anyway. Measured: a repository
  // whose `.git/HEAD` pointed at a missing ref reported "baselined 1 page(s)
  // (no git; scope hash only)" — asserting an absence of git from inside a
  // working git repository, on the same stale graph a healthy git refused.
  if (input.head.kind === "failed") {
    throw new Error(
      `wiki verify: refusing to stamp — this is a git repository, but git could not answer: ${input.head.detail}. ` +
        "A verification stamped now would be recorded as if the project simply had no git, which is a different " +
        "and much weaker claim than the one this command makes. Repair the repository, then verify.",
    );
  }

  const gate = await resolveWikiSourceGate(input.cwd, input.head, input.checkStaleness);
  if (gate.status !== "fresh" && input.head.kind === "resolved") {
    // Conditioned on a revision actually being stampable, because a project
    // with no git at all is supported (`init.no-git.test.ts`): there the gate
    // can only ever say `unknown`, no `VerifiedAt` was ever going to be
    // written, and refusing would remove the scope-hash stamping such
    // projects rely on. A repository with no commits yet (`unborn`) is the
    // same situation for the same reason. The refusal is for the case where a
    // revision WOULD have been stamped on a source that cannot support it.
    throw new Error(
      `wiki verify: refusing to stamp — ${describeSourceGate(gate)}. ` +
        "Stamping VerifiedAt now would record a verification against a revision the code graph never read, " +
        "and VerifiedScope would be computed over a describe-set resolved from that same stale graph. " +
        "Run `keryx gdgraph build` first, then verify.",
    );
  }

  const graph = await loadGraph(input.cwd);
  const keyFilesIndex = computeModuleKeyFiles(graph);
  const knownPaths = new Set(
    graph.nodes.filter((node) => node.kind === "file").map((node) => node.path),
  );

  const stampableHead = input.head.kind === "resolved" ? input.head.commit : null;
  const stamped: Array<{ path: string; verifiedAt: string | null; verifiedScope: string }> = [];
  let history = input.history;
  for (const page of await collectPages(input.cwd)) {
    if (input.page !== undefined && page.relativePath !== input.page) {
      continue;
    }
    const content = await readFile(page.absolutePath, "utf8");
    const describeSet = resolveDescribeSet({
      page: { relativePath: page.relativePath },
      content,
      knownPaths,
      keyFilesIndex,
    });
    if (describeSet.paths.length === 0) {
      // Nothing to verify against; stamping would be an empty claim.
      continue;
    }
    const scope = await computeVerifiedScope(input.cwd, describeSet.paths, graph);
    const next = writeProvenance(content, {
      ...(stampableHead ? { verifiedAt: stampableHead } : {}),
      verifiedScope: scope,
    });
    if (next !== content) {
      history ??= await openWikiWriteContext(input.cwd, input.baseline === true ? "wiki verify --baseline" : "wiki verify");
      await writeWikiPage(history, page.absolutePath, next);
    }
    stamped.push({ path: page.relativePath, verifiedAt: stampableHead, verifiedScope: scope });
  }
  return stamped;
}

export { wikiRoot };

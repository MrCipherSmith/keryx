// What the PACKAGE offers, and what it drags in when someone imports it.
//
// AFC-19 (`docs/requirements/keryx-agent-first-core/specification.md` §30,
// `prd.md` line 42): "В core нет provider registry, выбора модели, credentials,
// LLM-вызовов… его отсутствие не препятствует core-only install/build/smoke."
// AFC-20 (line 43) adds the constraint on the answer: "весь repo на пакеты не
// дробится без пользы" — this repository stays ONE package, and the boundary is
// declared rather than carved out of the file tree.
//
// This file asks four questions the manifest cannot answer by being read:
//
//   1. does the published entry point exist and build client-free?
//   2. does the `exports` map actually close the deep-import surface?
//   3. what does `npm pack` really put in the tarball?
//   4. do the core gate and the client matrix between them run every test?
//
// METHOD, AND WHY IT IS NOT A TEXT SCAN
//
// The shipped-module question goes to the BUNDLER, the same way
// `src/lib/production-graph.test.ts` and `src/sac/core-graph.test.ts` do, and
// for the reason `production-graph.test.ts` records at length: three earlier
// regex/AST guards in this repository were each defeated by a respelling, while
// a bundler RESOLVES specifiers, so a concatenated specifier, a barrel, a
// re-spelled extension or a `createRequire` alias cannot slip past it.
//
// The build flags are DERIVED from `package.json`'s `build` script, not copied
// into a constant here. `core-graph.test.ts` copies them, which is fine for one
// facade; for the package entry it is not, because the whole claim is "the
// artifact the release publishes is client-free" — a copy could drift and this
// file would then be answering about a build nobody ships. The derivation also
// proves, as a side effect, that `src/core.ts` really is an entry point of the
// release build: if it is not, `releaseBuildFor` throws instead of measuring a
// build invented here.
//
// The honest limit is the one those files state for themselves: this proves
// what SHIPS, not what is merely referenced. An import that is tree-shaken out
// passes here. And a module read at runtime by PATH rather than by a resolvable
// specifier is outside static analysis, bundler included — which is exactly how
// `src/gdgraph/*.ts` and `src/gdskills/bundled/**` are used by `init`/`update`,
// and why `exports` can close them to importers without breaking them.
//
// SENTINELS, BECAUSE A BROKEN MEASUREMENT READS AS A CLEAN RESULT
//
// A guard whose only assertion is `expect(violations).toEqual([])` goes green
// when the glob breaks, a directory is renamed, or the graph comes back empty.
// So this file also carries (a) size and content sentinels on every graph and
// file list it reads, and (b) a FORBIDDEN FIXTURE — a generated entry that
// genuinely imports the provider stack, built through the same function with
// the same flags — which the same detector must flag. If the detector ever
// stops firing, that test fails and says so.
//
// WHY THE ZONE TABLE IS IMPORTED RATHER THAN RESTATED
//
// `src/lib/import-zones.ts` is the shared data constant for "what is this
// top-level directory". Restating it here would create the second copy that
// file was written to prevent. The six `src/session/` state modules are the
// one documented exception, and they are listed BY NAME below with the reason.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Glob } from "bun";
import { zoneOf } from "./lib/import-zones";

const ROOT = path.resolve(import.meta.dir, "..");
const SRC = path.join(ROOT, "src");

/** The module `exports["."]` publishes — the one door into core. */
const CORE_ENTRY = "src/core.ts";

/**
 * The ten declared public facades the core entry re-exports whose module
 * lives at `src/<facade>/service.ts` — every one EXCEPT
 * {@link IMPACT_EVIDENCE_FACADE}, whose module is named and shaped
 * differently (see below), so it is checked separately rather than folded
 * into this array and its `service.ts` assumption.
 */
const FACADES = [
  "flow",
  "gdgraph",
  "health",
  "job",
  "memory",
  "sac",
  "security",
  "standard",
  "testing",
  "wiki",
] as const;

/**
 * Review round 1, REG-1: the eleventh published facade, added when A-1
 * (flow 356) removed `security/service.ts`'s re-export of the
 * impact-evidence module's public door without giving it a replacement —
 * silently dropping `core.security.readLogRecords` and six siblings from
 * the published surface with no compile-time warning. Named separately from
 * {@link FACADES}: its module is `src/impact-evidence/index.ts` (its own
 * public door, per that module's header), not a `service.ts` at
 * `src/impactEvidence/`.
 *
 * `IMPACT_EVIDENCE_ENTRY` names `provider.ts`, not `index.ts`, for the
 * shipped-graph presence check below: `index.ts` is a PURE named-re-export
 * facade with no runtime statements of its own (measured directly — a
 * release build of `src/core.ts` never attributes any sourcemap segment to
 * it, unlike the ten `service.ts` facades above, which all carry real code
 * alongside their re-exports and so do appear). `provider.ts` is a real leaf
 * module `index.ts` re-exports from, so its presence proves the same thing
 * the ten facades' `service.ts` presence proves.
 */
const IMPACT_EVIDENCE_FACADE = "impactEvidence";
const IMPACT_EVIDENCE_ENTRY = "src/impact-evidence/provider.ts";

/** Every published facade name, core-graph-`service.ts` ones and the impact-evidence one together — the full `Object.keys(core)` surface. */
const ALL_FACADES = [...FACADES, IMPACT_EVIDENCE_FACADE] as const;

/**
 * Six `src/session/` modules that are in the core graph ON PURPOSE.
 *
 * `src/lib/import-zones.ts` classifies the whole `src/session/` directory as
 * "client", and at directory granularity that is right: session streaming and
 * compaction are client concerns. These six are not that. They are
 * deterministic session-state storage — JSON and file locks over the session
 * directory — with no provider registry, no model selection, no credential read
 * and no LLM call, and three of them are re-exported by `src/sac/service.ts` so
 * another surface reaches SAC through one door instead of into `src/session/`
 * internals (`src/mcp/boundary.test.ts`'s M-3 rule); the other three arrive
 * underneath them. Preservation adds only local hashed/fsynced storage, not a provider. `src/sac/core-graph.test.ts` allowlists the same six for
 * the same reason.
 *
 * They are named individually rather than by prefix, so a SEVENTH session module
 * appearing in the core entry's graph fails this file. Reclassifying them in
 * the zone table proper, or relocating them below both consumers, needs a lane
 * that owns `src/lib/import-zones.ts` and `src/session/` — neither is this one,
 * so the exception is recorded here where it is enforced.
 */
const SESSION_STATE_ALLOWLIST = [
  "src/session/external-slate.ts",
  "src/session/paths.ts",
  "src/session/preservation.ts",
  "src/session/slate-course.ts",
  "src/session/slate.ts",
  "src/session/store.ts",
];

interface Manifest {
  readonly main?: string;
  readonly types?: string;
  readonly exports?: Record<string, string>;
  readonly bin?: Record<string, string>;
  readonly files?: string[];
  readonly scripts: Record<string, string>;
}

function manifest(): Manifest {
  return JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as Manifest;
}

interface ReleaseBuild {
  /** The full `bun build` argv, with `--outdir` redirected and a map requested. */
  readonly tokens: string[];
  /**
   * That step's flags with the runner, the entry positionals and the `--outdir`
   * pair removed — what is left is the part that decides what the artifact IS
   * (target, externals, sourcemap), so two steps can be compared and a second
   * build can be given the same treatment.
   */
  readonly flags: string[];
}

/**
 * The release build step that builds `entry`, with its outdir redirected.
 *
 * Deliberately smaller than `production-graph.test.ts`'s parser: that one has to
 * classify EVERY step of the script (and refuses steps it cannot classify, for
 * reasons its header records). This one is looking for one known entry, so an
 * unrecognised step is simply not the step it wants, and the failure mode is a
 * loud "no release build step builds …" rather than a silent skip.
 */
function releaseBuildFor(entry: string, outDir: string): ReleaseBuild {
  const script = manifest().scripts.build;
  if (script === undefined) {
    throw new Error("package.json has no build script; this guard has nothing to ask about");
  }
  for (const command of script.split("&&")) {
    let tokens = command.trim().split(/\s+/).filter((t) => t.length > 0);
    while (tokens.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[0] as string)) {
      tokens = tokens.slice(1);
    }
    let i = 1;
    while (i < tokens.length && (tokens[i] as string).startsWith("-")) {
      i += 1;
    }
    if (path.basename(tokens[0] ?? "") !== "bun" || tokens[i] !== "build") {
      continue;
    }
    const argv = [tokens[0] as string, "build", ...tokens.slice(i + 1)];
    const positionals = argv.filter((t, at) => at > 1 && t.endsWith(".ts"));
    if (!positionals.some((p) => path.resolve(ROOT, p) === path.join(ROOT, entry))) {
      continue;
    }
    const outAt = argv.findIndex((t) => t === "--outdir" || t.startsWith("--outdir="));
    if (outAt === -1) {
      throw new Error(`the build step for ${entry} has no --outdir to redirect: ${command.trim()}`);
    }
    const rewritten = [...argv];
    if ((argv[outAt] as string).startsWith("--outdir=")) {
      rewritten[outAt] = `--outdir=${outDir}`;
    } else {
      rewritten[outAt + 1] = outDir;
    }
    rewritten.push("--sourcemap=external");
    const outdirIsJoined = (argv[outAt] as string).startsWith("--outdir=");
    const dropped = new Set(outdirIsJoined ? [outAt] : [outAt, outAt + 1]);
    const flags = rewritten.filter(
      (token, at) => at > 1 && !dropped.has(at) && !token.endsWith(".ts") && !token.startsWith("--entry-naming="),
    );
    return { tokens: rewritten, flags };
  }
  throw new Error(
    `no \`bun build\` step in package.json's build script builds ${entry}; ` +
      "the package entry point is therefore not part of the release build",
  );
}

/**
 * Run one build and return every module the bundler put in the artifact,
 * repo-relative.
 *
 * Maps are ENUMERATED from the outdir rather than named, so a second emitted
 * graph cannot go unread, and `sources` resolve against the OUTDIR ROOT rather
 * than the map's own directory — the resolution `production-graph.test.ts`
 * documents and pins with its own test.
 */
async function shippedGraph(tokens: readonly string[], outDir: string): Promise<string[]> {
  const proc = Bun.spawn([...tokens], { cwd: ROOT, stdout: "pipe", stderr: "pipe" });
  const [, err] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const exit = await proc.exited;
  if (exit !== 0) {
    throw new Error(`build failed (exit ${exit}): ${err.slice(0, 400)}`);
  }
  const modules = new Set<string>();
  let maps = 0;
  for (const map of new Glob("**/*.js.map").scanSync(outDir)) {
    maps += 1;
    const parsed = JSON.parse(readFileSync(path.join(outDir, map), "utf8")) as { sources: string[] };
    for (const source of parsed.sources) {
      modules.add(path.relative(ROOT, path.resolve(outDir, source)));
    }
  }
  if (maps === 0) {
    throw new Error(`build of ${tokens.join(" ")} emitted no sourcemap in ${outDir}`);
  }
  return [...modules].sort();
}

/**
 * Every module in `graph` a core-only artifact must not contain: anything the
 * shared zone table calls client or adapter, plus the CLI entry itself (which
 * sits at `src/` root and so has no zone), minus the six session-state modules
 * documented above.
 */
function forbiddenIn(graph: readonly string[]): string[] {
  return graph.filter((module) => {
    if (SESSION_STATE_ALLOWLIST.includes(module)) {
      return false;
    }
    if (module === "src/cli.ts") {
      return true;
    }
    const zone = zoneOf(SRC, path.join(ROOT, module));
    return zone === "client" || zone === "adapter";
  });
}

/** `bun test <filter>` matches a test file whose path CONTAINS the filter. */
function filtersOf(script: string): string[] {
  return script
    .trim()
    .split(/\s+/)
    .filter((token) => token.startsWith("src/"));
}

let root = "";
let coreGraph: string[] = [];
let coreFlags: string[] = [];
let cliFlags: string[] = [];
let fixtureGraph: string[] = [];

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-core-package-"));

  const coreBuild = releaseBuildFor(CORE_ENTRY, path.join(root, "core"));
  coreFlags = coreBuild.flags;
  cliFlags = releaseBuildFor("src/cli.ts", path.join(root, "core")).flags;
  coreGraph = await shippedGraph(coreBuild.tokens, path.join(root, "core"));

  // The forbidden fixture: an entry that genuinely reaches the provider stack,
  // built by the same function with the same release flags. Generated rather
  // than committed so production code can never import it by accident, and
  // written outside `src/` so no repo-wide source scan and no typecheck sees it.
  const fixtureDir = path.join(root, "fixture-src");
  mkdirSync(fixtureDir, { recursive: true });
  const fixtureEntry = path.join(fixtureDir, "forbidden-entry.ts");
  writeFileSync(
    fixtureEntry,
    [
      "// Generated fixture: proves the detector in core-package.test.ts fires.",
      `import { runModelTurn } from ${JSON.stringify(path.join(ROOT, "src/harness/provider/single-turn.ts"))};`,
      "export const probe = runModelTurn;",
      "",
    ].join("\n"),
    { encoding: "utf8" },
  );
  const fixtureOut = path.join(root, "fixture");
  fixtureGraph = await shippedGraph(
    ["bun", "build", fixtureEntry, "--outdir", fixtureOut, ...coreFlags],
    fixtureOut,
  );
}, 300_000);

afterAll(() => {
  if (root !== "") {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the core entry is built by the release, with the same flags the CLI ships with", () => {
  // Derived from `package.json`, never copied into this file: if the core entry
  // stops being part of the release build, `releaseBuildFor` throws in
  // `beforeAll` rather than letting this file measure a build nobody publishes.
  // Comparing the two steps' flags is what keeps `dist/core.js` and
  // `dist/cli.js` the same KIND of artifact — same target, same externals — so
  // "the CLI runs with no optional dependencies installed" and "the library
  // imports with no optional dependencies installed" are one property.
  expect(coreFlags.length).toBeGreaterThan(4);
  expect(coreFlags).toEqual(cliFlags);
});

test("the release builds the review worker beside the CLI", async () => {
  const entry = "src/commands/review-agents-runtime/keryx-general-worker-entry.ts";
  const outDir = path.join(root, "review-worker");
  const build = releaseBuildFor(entry, outDir);
  const graph = await shippedGraph(build.tokens, outDir);
  expect(build.flags).toEqual(cliFlags);
  expect(graph).toContain(entry);
  expect(await Bun.file(path.join(outDir, "keryx-general-worker-entry.js")).exists()).toBe(true);
}, 30_000);

test("the core entry's shipped graph was really read (sentinel against an empty measurement)", () => {
  expect(coreGraph.length).toBeGreaterThan(100);
  // Proven by its DEPENDENCIES, not by its own name: whether an entry module
  // appears among its own sourcemap's `sources` depends on the shape of the
  // entry (measured: a named-re-export facade like `src/sac/service.ts` does
  // not appear; an `export * as` entry does), so asserting the entry's own name
  // would be asserting a bundler detail. All eleven declared facades
  // appearing is the property that says the right thing was built.
  for (const facade of FACADES) {
    expect({ facade, shipped: coreGraph.includes(`src/${facade}/service.ts`) }).toEqual({
      facade,
      shipped: true,
    });
  }
  expect({
    facade: IMPACT_EVIDENCE_FACADE,
    shipped: coreGraph.includes(IMPACT_EVIDENCE_ENTRY),
  }).toEqual({ facade: IMPACT_EVIDENCE_FACADE, shipped: true });
});

test("review round 1, REG-1: core.security and core.impactEvidence member names are pinned", async () => {
  // A-1 (flow 356) removed `security/service.ts`'s re-export of the
  // impact-evidence module's public door with NOTHING in this file
  // asserting on `core.security`'s member list — the break shipped with
  // every other test green. Pinning both namespaces' exact runtime member
  // names here means a future accidental removal (from either namespace)
  // fails loudly instead of silently narrowing the published surface again.
  const security = await import("./security/service");
  const impactEvidence = await import("./impact-evidence");

  expect(Object.keys(security).sort()).toEqual([
    "EXTERNAL_ENV_DENY",
    "EXTERNAL_ENV_PREFIX_SWEEPS",
    "addBaselineEntry",
    "analyze",
    "appendIncident",
    "applyAuditProposal",
    "applyRedaction",
    "auditGate",
    "createSecurityService",
    "defaultBaselinePath",
    "detectEntropy",
    "detectPii",
    "detectSecrets",
    "isDeniedForMcpChild",
    "isEntropyBackendEnabled",
    "loadSecurityConfig",
    "looksLikeSecret",
    "looksSecretShaped",
    "looksSecretShapedIn",
    "memoizeResolved",
    "redactSensitiveLines",
    "redactSensitiveText",
    "repositoryIgnoredPaths",
    "resetEntropyGateForTests",
    "resolveImpactEvidenceConfig",
    "resolveImpactEvidenceConfigTrusted",
    "runGate",
    "runHarnessAudit",
    "runReport",
    "runScan",
    "runScanPath",
    "scanContent",
    "setEntropyBackendEnabledForTests",
    "sourceForFileRead",
    "validateSerializedOutput",
    "verifyConfigChecksum",
  ]);
  // None of the seven functions BREAKING (core API) moved off `core.security`.
  for (const moved of [
    "appendLogRecord",
    "computeImpactEvidence",
    "createImpactEvidenceProvider",
    "hostDeliveryStatus",
    "normalizeRequestFiles",
    "readLogRecords",
    "renderEvidenceBlock",
  ]) {
    expect(Object.keys(security)).not.toContain(moved);
  }

  expect(Object.keys(impactEvidence).sort()).toEqual([
    "IMPACT_EVIDENCE_HOOK_ID",
    "appendLogRecord",
    "computeImpactEvidence",
    "createImpactEvidenceProvider",
    "hostDeliveryStatus",
    "impactEvidenceDataRoot",
    "impactEvidenceHookClass",
    "loadSessionState",
    "logPath",
    "normalizeRequestFiles",
    "readLogRecords",
    "renderEvidenceBlock",
    "sanitizeSessionId",
    "saveSessionState",
  ]);
});

test("the core entry ships no provider registry, model selection, credential read or LLM call (AFC-19)", () => {
  expect(forbiddenIn(coreGraph)).toEqual([]);
});

test("no session module beyond the six allowlisted state stores reaches the core entry", () => {
  const session = coreGraph.filter((module) => module.startsWith("src/session/"));
  expect(session.filter((module) => !SESSION_STATE_ALLOWLIST.includes(module))).toEqual([]);
  // And the allowlist names files that exist, so a rename cannot quietly widen it.
  for (const module of SESSION_STATE_ALLOWLIST) {
    expect({ module, exists: Bun.file(path.join(ROOT, module)).size > 0 }).toEqual({
      module,
      exists: true,
    });
  }
});

test("the detector fires on a forbidden fixture that really does import the provider stack", () => {
  const violations = forbiddenIn(fixtureGraph);
  expect(violations).toContain("src/harness/provider/single-turn.ts");
  expect(violations).toContain("src/harness/provider/make-provider.ts");
  expect(violations).toContain("src/commands/providers.ts");
  // Same function, same release flags, same sourcemap read as the core-entry
  // test above — so a green core-entry test means the boundary holds, not that
  // the measurement stopped working.
  expect(violations.length).toBeGreaterThan(5);
});

test("the package declares one door, and the door is a built artifact", () => {
  const pkg = manifest();
  expect(pkg.main).toBe("./dist/core.js");
  expect(pkg.exports?.["."]).toBe("./dist/core.js");
  // `bin` is untouched: the CLI is reached by running it, not by importing it.
  expect(pkg.bin?.keryx).toBe("./dist/cli.js");
});

test("the exports map closes the accidental deep-import surface", () => {
  const pkg = manifest();
  const targets = Object.values(pkg.exports ?? {});
  expect(targets.length).toBeGreaterThan(0);
  // Nothing under `src/` is importable any more. Those trees still SHIP —
  // `init`/`update` copy `src/gdgraph/*.ts` and `src/gdskills/bundled/**` by
  // path at runtime — but a consumer can no longer reach private core internals
  // through `@mrciphersmith/keryx/src/...`, which is what `files` had made
  // public by accident in the absence of an `exports` map.
  expect(targets.filter((target) => target.includes("/src/"))).toEqual([]);
  // The CLI bundle is deliberately NOT exported: importing it would run the CLI.
  expect(targets.filter((target) => target.endsWith("/cli.js"))).toEqual([]);
  // Every target is a real path in the package's own file list.
  const files = pkg.files ?? [];
  expect(
    targets.filter((target) => {
      const relative = target.replace(/^\.\//, "");
      return !files.some((f) => relative === f || relative.startsWith(`${f}/`));
    }),
  ).toEqual([]);
});

/**
 * Locate npm's own JSON array inside `stdout` and parse it.
 *
 * MEASURED (CI run 34317596649, `typecheck-and-tests`): `npm pack --dry-run
 * --ignore-scripts --json` was assumed to put ONLY that JSON on stdout, on
 * the strength of `--ignore-scripts` skipping the package's `prepare` script
 * (`"prepare": "bun run build"`). Locally that held (npm 11.17.0: the
 * captured stdout was the 1552-line JSON array, byte for byte, nothing else).
 * On the CI runner's npm, `--ignore-scripts` did not stop `prepare` from
 * running before pack computed its own output, and `prepare`'s three `bun
 * build` invocations write their own summary to the SAME stdout stream
 * (`Bundled 522 modules in 103ms`, `Bundled 171 modules in 40ms`, `Bundled 3
 * modules in 3ms`, reproduced verbatim with `bun run build` here) ahead of
 * npm's JSON — hence `JSON Parse error: Unexpected identifier "Bundled"`.
 *
 * The fix keeps asking npm (the point of this test, stated below) rather
 * than falling back to re-implementing `files`/ignore semantics, but no
 * longer assumes stdout IS the JSON: it locates the payload and accepts
 * either the legacy array or the package-keyed object emitted by newer npm.
 * Each package file list and path is checked before use. Genuinely
 * broken JSON — from npm itself, or from contamination that happens to
 * follow rather than precede the array — still throws, with the raw stream
 * attached, rather than being silently swallowed.
 */
function parseNpmPackJson(stdout: string): Array<{ files: Array<{ path: string }> }> {
  const start = stdout.search(/\[|{/);
  try {
    if (start === -1) throw new Error("missing JSON payload");
    const payload: unknown = JSON.parse(stdout.slice(start));
    const entries: unknown[] = Array.isArray(payload)
      ? payload
      : payload !== null && typeof payload === "object"
        ? Object.values(payload)
        : [];
    if (entries.length === 0) throw new Error("empty package list");
    for (const entry of entries) {
      if (entry === null || typeof entry !== "object" || !("files" in entry) || !Array.isArray(entry.files)) {
        throw new Error("invalid package files");
      }
      for (const file of entry.files) {
        if (file === null || typeof file !== "object" || typeof file.path !== "string") {
          throw new Error("invalid package file path");
        }
      }
    }
    return entries as Array<{ files: Array<{ path: string }> }>;
  } catch (cause) {
    throw new Error(
      `Invalid npm pack JSON output: ${JSON.stringify(stdout.slice(0, 400))}`,
      { cause },
    );
  }
}

test("npm pack JSON accepts package-keyed output after a build preamble", () => {
  const entry = { files: [{ path: "package.json" }] };
  expect(parseNpmPackJson(`Bundled 3 modules\n${JSON.stringify({ pkg: entry })}`)).toEqual([entry]);
  expect(parseNpmPackJson(JSON.stringify([entry]))).toEqual([entry]);
});

test("npm pack JSON rejects invalid file entries and trailing contamination", () => {
  for (const stdout of ['[{"files":[{"path":4}]}]', '{"pkg":{"files":[]}} trailing']) {
    expect(() => parseNpmPackJson(stdout)).toThrow();
  }
});

test("npm pack ships no test file — asked of npm, not of the manifest", () => {
  // The repository's own method for "what is in the tarball" is `npm pack`
  // (`.github/workflows/release.yml`), so this asks npm rather than
  // re-implementing its `files`/ignore semantics — which is precisely the
  // reading that missed 22 shipped test files in the first place.
  // `--ignore-scripts` skips the `prepare` build on npm versions that honour
  // it for `pack`; where it does not (see `parseNpmPackJson` above), the
  // question this test asks is still which files npm SELECTS, not what its
  // `prepare` script printed on the way there.
  const proc = Bun.spawnSync(["npm", "pack", "--dry-run", "--ignore-scripts", "--json"], {
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    throw new Error(
      `\`npm pack --dry-run\` failed (exit ${proc.exitCode}). npm is required for this guard, ` +
        `because it is the tool the release uses to build the tarball: ${proc.stderr.toString().slice(0, 400)}`,
    );
  }
  const packed = parseNpmPackJson(proc.stdout.toString());
  const files = (packed[0]?.files ?? []).map((f) => f.path);

  // Numerator first: an empty or unreadable file list must not read as clean.
  expect(files.length).toBeGreaterThan(100);
  expect(files).toContain("package.json");
  expect(files.some((f) => f.startsWith("src/gdgraph/"))).toBe(true);

  expect(files.filter((f) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(f))).toEqual([]);
  // Spawning npm and letting it walk the tree takes a couple of seconds idle
  // and crossed bun's five-second default under a full parallel run — it was
  // measured failing at 5052ms while passing alone. A guard that is only green
  // when the machine is quiet is not evidence, and every acceptance gate here
  // rests on the full run being green. Stated as a number, following the
  // budget the compile-spawning test in this same file already carries, so a
  // real regression in pack cost stays visible against it.
}, 120_000);

test("the gates package.json declares are the gates CI actually runs", () => {
  // Defect class this repository keeps recording: a capability that lives in a
  // helper nothing calls. A `test:client:*` script no CI leg names, or a
  // core test inventory no job runs, would look exactly like a working gate — and the
  // coverage assertion below would happily count its filters as covered while
  // nothing executed them. So the two enumerations are compared rather than
  // maintained in parallel and hoped about.
  const pkg = manifest();
  const workflow = Bun.YAML.parse(
    readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8"),
  ) as { jobs: Record<string, { strategy?: { matrix?: { leg?: string[] } }; steps?: Array<{ run?: string }> }> };

  const declared = Object.keys(pkg.scripts)
    .filter((name) => name.startsWith("test:client:"))
    .map((name) => name.slice("test:client:".length))
    .sort();
  const inMatrix = [...(workflow.jobs["client-matrix"]?.strategy?.matrix?.leg ?? [])].sort();
  expect(inMatrix.length).toBeGreaterThan(2);
  expect(inMatrix).toEqual(declared);

  // `test:client` runs every leg, so one command reproduces the whole matrix
  // locally and cannot silently fall behind it.
  const chained = pkg.scripts["test:client"] ?? "";
  expect(declared.filter((leg) => !chained.includes(`test:client:${leg}`))).toEqual([]);

  const partitionRuns = workflow.jobs["ac8-full-suite"]?.steps?.map((step) => step.run ?? "").join("\n") ?? "";
  expect(partitionRuns).toContain('bun scripts/ci-test-plan.ts "$TEST_PART"');
  expect(partitionRuns).toContain("mapfile -t files < artifacts/ac8/files.txt");
  expect(partitionRuns).toContain('args+=("${files[@]}")');
  const clientRuns = workflow.jobs["client-matrix"]?.steps?.map((step) => step.run ?? "").join("\n") ?? "";
  expect(clientRuns).toContain("bun run test:client:");
});

test("a consumer reaches the ten doors and nothing else — the exports map, resolved", () => {
  // The end-to-end half of AFC-19's "core-only … smoke без клиента/ключей".
  // The manifest tests above read the map; this one makes a real resolver obey
  // it, offline and with no install: a synthetic `node_modules` entry carrying
  // the REAL `name`/`main`/`exports`/`type` fields (copied from `package.json`,
  // not restated) plus the core bundle this file already built.
  //
  // The private module the deep-import probe names is WRITTEN INTO the package
  // first, on purpose. Without it, "the deep import failed" would be satisfied
  // by a missing file and would prove nothing about encapsulation. With it, the
  // only thing that can refuse the import is the exports map.
  //
  // `bun`, not `node`: `dist/*.js` are `--target bun` bundles that import `bun:`
  // builtins, so Node's ESM loader rejects them (measured:
  // ERR_UNSUPPORTED_ESM_URL_SCHEME). That is a real limit of this package — the
  // library entry is importable from Bun, which is what `engines` requires and
  // what `bin/keryx` has always needed — and it is stated here rather than left
  // to be discovered by a Node consumer.
  const pkg = manifest() as Manifest & { name: string; version: string; type: string };
  const home = path.join(root, "consumer");
  const installed = path.join(home, "node_modules", pkg.name);
  mkdirSync(path.join(installed, "dist"), { recursive: true });
  mkdirSync(path.join(installed, "src", "gdgraph"), { recursive: true });
  writeFileSync(
    path.join(installed, "package.json"),
    JSON.stringify(
      { name: pkg.name, version: pkg.version, type: pkg.type, main: pkg.main, exports: pkg.exports },
      null,
      2,
    ),
  );
  writeFileSync(
    path.join(installed, "dist", "core.js"),
    readFileSync(path.join(root, "core", "core.js")),
  );
  writeFileSync(path.join(installed, "src", "gdgraph", "query.ts"), "export const present = true;\n");

  // "без ключей" is part of the criterion, so the probe runs with every
  // provider credential REMOVED from its environment rather than merely unused.
  const keyless = { ...process.env };
  for (const name of Object.keys(keyless)) {
    if (name.endsWith("_API_KEY") || name.endsWith("_API_TOKEN")) {
      delete keyless[name];
    }
  }
  const probe = (source: string): { exitCode: number; out: string } => {
    const proc = Bun.spawnSync(["bun", "-e", source], {
      cwd: home,
      stdout: "pipe",
      stderr: "pipe",
      env: keyless,
    });
    return { exitCode: proc.exitCode, out: `${proc.stdout.toString()}${proc.stderr.toString()}` };
  };

  const door = probe(
    `const core = await import(${JSON.stringify(pkg.name)});\n` +
      "console.log(Object.keys(core).sort().join(','));",
  );
  expect({ exitCode: door.exitCode, out: door.out.trim() }).toEqual({
    exitCode: 0,
    out: [...ALL_FACADES].sort().join(","),
  });

  const deep = probe(
    `await import(${JSON.stringify(`${pkg.name}/src/gdgraph/query.ts`)});\n` +
      "console.log('RESOLVED');",
  );
  expect({ exitCode: deep.exitCode !== 0, resolved: deep.out.includes("RESOLVED") }).toEqual({
    exitCode: true,
    resolved: false,
  });
});

test("the core gate and the client matrix between them run every test in src/", () => {
  const pkg = manifest();
  const core = filtersOf(pkg.scripts["test:core"] ?? "");
  const legs = Object.entries(pkg.scripts)
    .filter(([name]) => name.startsWith("test:client:"))
    .map(([name, script]) => [name, filtersOf(script)] as const);

  expect(core.length).toBeGreaterThan(10);
  expect(legs.length).toBeGreaterThan(2);

  const tests = [...new Glob("src/**/*.test.ts").scanSync(ROOT)].map((f) => f.split(path.sep).join("/"));
  expect(tests.length).toBeGreaterThan(400);

  // No gap. A test file matched by neither gate would run in NEITHER CI job —
  // the silent-coverage-loss this split could otherwise introduce.
  const all = [...core, ...legs.flatMap(([, filters]) => filters)];
  expect(tests.filter((file) => !all.some((filter) => file.includes(filter)))).toEqual([]);

  // EVERY filter, not every script, really selects something. `bun test` exits
  // non-zero when any one filter matches nothing ("The following filters did not
  // match any test files"), so a directory that loses its last test, or is
  // renamed, breaks CI — this states which filter and which script, where the
  // reason is legible, instead of leaving it as a bare CI failure. Asserting at
  // script level instead would let a dead filter hide behind its live siblings.
  for (const [script, filters] of [["test:core", core] as const, ...legs]) {
    for (const filter of filters) {
      expect({ script, filter, matches: tests.some((file) => file.includes(filter)) }).toEqual({
        script,
        filter,
        matches: true,
      });
    }
  }

  // The core gate stays model-free by construction: it selects nothing from a
  // zone the table calls client. (`src/commands/` is an ADAPTER, not a client
  // zone, and stays in the core gate; the client legs re-select the handful of
  // client-facing command files on purpose, so those behaviours report
  // independently. That overlap is deliberate and costs CI time, not honesty.)
  const clientZoned = tests.filter((file) => zoneOf(SRC, path.join(ROOT, file)) === "client");
  expect(clientZoned.length).toBeGreaterThan(100);
  expect(clientZoned.filter((file) => core.some((filter) => file.includes(filter)))).toEqual([]);
});

# Slop catalog

For auditing a TypeScript/Bun CLI and agent harness, React apps, Rust (Tauri) and a VS Code extension.

**Reviewer rules**
- A category match is a candidate, not a verdict. Every finding needs path, line range, category ID and evidence from this codebase.
- Record one primary ID per line range (the most specific one). Put others under "also", so no line is counted twice.
- Count NET lines: subtract the surviving copy, added imports and replacement code.
- Class tag per category: **DEL** = lines can go. **FIX** = repair or merge; may save few or no lines. **BUG** = report as a possible bug first, savings second. **ZERO** = 0 lines saved.
- Ask of a test: "which production edit turns this red?" Ask of code: "what changes for whom if this goes?"
- Imports are not the only callers. See "Do not flag" at the end before writing anything up.
- Most candidates may turn out to be needed: one cleanup inlined only 2 of 9 single-call forwarders (W1 source); another cut 90 findings to 32 after challenge (D1 source).

**Source marks**: links are to pages opened during research, read through a summarising fetch tool, so do not quote them verbatim. `[S]` = seen only as a search snippet; the page was NOT read. Sources show the pattern exists; most do not prove an LLM wrote the code. Examples are reduced or illustrative unless marked "real".

## T: Tests

### T1 Test that cannot fail (DEL)
- **Is:** the assertion holds whatever production does: literal vs itself, value set and read back in the test, no assertion, existence check on an import, or a repeat of the assert above. **Ex:** `const c = { port: 1 }; expect(c.port).toBe(1)` / `expect(createClient).toBeDefined()` on an import
- **Spot:** trace each asserted value back to a production call; no path = tautology. Search `expect(true)`, literal-vs-literal, tests with no assertion.
- **Not:** deliberate "does not throw" or load smoke tests, type-level tests, helpers that assert inside, public-export contract tests.
- **Src:** [frak-id/wallet 307](https://github.com/frak-id/wallet/pull/307), [opensky 121](https://github.com/TejasKoripella/opensky/pull/121), [arXiv 2606.18168](https://arxiv.org/html/2606.18168v1) [S]
### T2 Asserting on the mock (DEL or FIX)
- **Is:** the test checks the value it stubbed, or only that a stub was called; no real production code runs in between. **Ex:** `repo.get = mock(async () => ({ id: 1 })); expect(await repo.get(1)).toEqual({ id: 1 })`
- **Spot:** compare asserted values with the stub's return value; check whether an unmocked production function lies between. Prove each case: studies disagree on how common this is.
- **Not:** call checks where the side effect is the contract (no network in dry-run, exact argv to a subprocess, retry count); fakes at true external boundaries.
- **Src:** [arXiv 2602.00409](https://arxiv.org/html/2602.00409v1) [S], counterpoint [arXiv 2612.22284](https://arxiv.org/html/2612.22284) [S]
### T3 Test re-implements production logic (FIX)
- **Is:** the test defines its own copy of the function or rule, or computes the expected value with the same formula, so production can break unseen. **Ex:** `function bucketByPhase(items) { /* copy */ } expect(bucketByPhase(data)).toEqual(...)`
- **Spot:** test files importing nothing from production; functions in tests sharing a name or body with production functions.
- **Not:** independent oracles for differential/property tests, hand-worked literals, builders and fixtures, black-box tests that spawn the CLI or a server.
- **Src:** [LyraCore 860](https://github.com/LyraCoreProject/LyraCore/pull/860), [Marvel-nexus 529](https://github.com/anubhavaanand/Marvel-nexus/issues/529) [S]
### T4 Assertion swallowed or conditionally skipped (FIX, BUG)
- **Is:** the failure is caught and ignored, or the assert sits in a catch, `if`, early return or loop that may never execute. **Ex:** `try { parse(bad) } catch (e) { expect(e.message).toMatch(/x/) }` passes if nothing throws; `for (const f of findings) expect(f.path).toBeTruthy()` passes on `[]`
- **Spot:** try/catch, `.catch(`, `if`, `&&`, `return` in test bodies; loops with no prior length check. Can the branch be false in CI?
- **Not:** try/finally cleanup, capture-then-assert outside the catch, a catch that rethrows, narrowing after an unconditional assert, explicit `skipIf` reported as skipped, statically non-empty tables.
- **Src:** [jest no-conditional-expect](https://github.com/jest-community/eslint-plugin-jest/blob/main/docs/rules/no-conditional-expect.md) [S], [arXiv 2608.20167](https://arxiv.org/html/2608.20167) [S]
### T5 Check that never runs (FIX, BUG)
- **Is:** an async assertion neither awaited nor returned; a test named after a function it never calls; a suite no script or CI job picks up. **Ex:** `it('rejects', () => { expect(load('nope')).rejects.toThrow() })`
- **Spot:** `.resolves`/`.rejects` without `await`/`return`; `expect` in `.then(`; async callback in `forEach`; compare test globs with files on disk. Check how the runner in use treats it before claiming a false pass.
- **Not:** promises awaited later or via `Promise.all`; suites run by a separate documented command.
- **Src:** [VinuFinance 33](https://github.com/VinuChain/VinuFinance-Backend/issues/33), [Vitest expect](https://vitest.dev/api/expect) [S]
### T6 Source-text or private-structure pinning (DEL or FIX)
- **Is:** the test reads production source and asserts its spelling, private names, file layout or dependency list instead of its behaviour. **Ex:** `expect(readFileSync('src/runner.ts','utf8')).toContain('private flushQueue(')`
- **Spot:** `readFileSync`/`Bun.file`/`readFile` in tests with a path under src or scripts, then `toContain`/`toMatch`. Could the behaviour be executed instead?
- **Not:** text that is itself shipped (templates, prompts, skills, generated or installed files), import-boundary and security guards, cross-file sync checks, packaging contracts.
- **Src:** [openclaw 121085](https://github.com/openclaw/openclaw/pull/121085), [claude-jacked 268](https://github.com/jackneil/claude-jacked/issues/268) [S]
### T7 Change detector restating a constant (DEL)
- **Is:** the test copies a constant, label, count or static table; it fails on every deliberate edit and finds no defect. **Ex:** `expect(WIDTH).toBe(765)` / `expect(COMMANDS).toHaveLength(42)`
- **Spot:** one side is a literal, the other only imported constants; expected arrays duplicating a production list.
- **Not:** wire formats, schema versions, exit codes, published IDs, user-relied defaults, security limits, relations between constants, cross-file sync.
- **Src:** [ilo 2201](https://github.com/MartinPTielemans/ilo/pull/2201) [S]
### T8 Snapshot-only test (FIX)
- **Is:** the only matcher records whatever came out, so regenerating turns any regression green. **Ex:** `it('renders', () => { expect(render(cfg)).toMatchSnapshot() })`
- **Spot:** sole snapshot matcher; large or orphaned `.snap` entries; home-made goldens with an UPDATE flag.
- **Not:** small reviewed inline snapshots; goldens for generators, formatters or CLI help where exact text is the contract; compatibility fixtures.
- **Src:** [Rocket.Chat 42977](https://github.com/RocketChat/Rocket.Chat/pull/42977) [S]
### T9 Near-identical tests (DEL or FIX)
- **Is:** three or more tests differing only in an input production does not branch on, or the same behaviour asserted at several levels with no added wiring proof. **Ex:** `accepts red`, `accepts blue`, `accepts green`, each a separate `it` hitting one `Set.has`
- **Spot:** normalise literals and compare siblings; read production. Different branch per input = make a table; same branch = delete extras.
- **Not:** boundary values, inputs on different branches, regressions for distinct past bugs, integration tests proving wiring. Compare assertions before and after any merge.
- **Src:** [token-max 400](https://github.com/kixel-ai/token-max/pull/400) [S]
### T10 Tombstone or stale negative assertion (DEL)
- **Is:** the test asserts absence of a string, flag or method that nothing can produce any more. **Ex:** `expect(help()).not.toContain('--legacy-flag')` long after its removal
- **Spot:** for every `not.toContain`/`not.toHaveBeenCalled`, search production and fixtures for the needle and look for a positive control.
- **Not:** secret/PII redaction, injection and path-escape checks, dry-run "does not write", migrations stripping old keys, needles an input fixture still supplies.
- **Src:** [agri-saas 1419](https://github.com/RodnaPamet/agri-saas/issues/1419) [S]
### T11 Assertion too weak to catch a wrong result (FIX)
- **Is:** real code runs, but only truthy/defined/length > 0 is checked, or both success and failure are accepted. **Ex:** `expect([0, 1]).toContain(exitCode)`
- **Spot:** compare the test title with what is asserted. Strengthen rather than delete; it may hide a bug.
- **Not:** a guard before stronger asserts, functions that return a boolean, nondeterministic output, labelled smoke tests.
- **Src:** [arXiv 2612.22284](https://arxiv.org/html/2612.22284) [S]

## W: Wrappers and needless abstraction

### W1 Pass-through wrapper (DEL)
- **Is:** a function only calls another with the same arguments, or re-normalises something already normalised. **Ex:** `const parseRun = (v: unknown) => RunSchema.parse(v)` with one caller
- **Spot:** body is one `return callee(sameArgs)`; count callers with tests separate; read the callee before claiming redundancy.
- **Not:** type narrowing, changed arity/`this`/async/error behaviour, interface conformance, public names, a name that carries domain meaning. Low value when only a line or two is saved.
- **Src:** [xum 4090](https://github.com/coder/xum/pull/4090), [opencode 70175](https://github.com/anomalyco/opencode/pull/70175)
### W2 Interface with one implementation (DEL)
- **Is:** an interface or abstract class for one concrete class, often with an unused mock. **Ex:** `interface Ruler {...22 methods}` + `class Rules implements Ruler` + an unused `MockRuler`
- **Spot:** count `implements`/`extends`, structurally matching objects and fakes in use.
- **Not:** a fake really uses it, third parties implement it, two real adapters exist, or it only names a data shape. Rust: traits required by a framework or generic bound.
- **Src:** [graphql-linter 98](https://github.com/schubergphilis/graphql-linter/issues/98)
### W3 Registry, factory or dispatch with one product (DEL)
- **Is:** selection machinery with exactly one entry. The loop may also hide a wrong fall-through. **Ex:** `const validators = [validateGitHub]; for (const v of validators) if (v(ctx)) return ok`
- **Spot:** count entries in every registry, handler array, factory switch and plugin loader.
- **Not:** entries added at runtime, by config, plugins, directory scan, users or forks; a specified second implementation in progress.
- **Src:** [fullsend-ai 901](https://github.com/fullsend-ai/agents/issues/901)
### W4 Single-use helper layer (DEL)
- **Is:** a private helper of 1-3 lines, one caller, that scatters linear logic and names nothing useful. **Ex:** `function readProjection(v: unknown) { return normalizeNullableString(v) }`
- **Spot:** non-exported functions with one reference; one-function modules with one importer. Would the inlined version be as clear and shorter?
- **Not:** named steps of a long algorithm, separately tested tricky logic, recursion, stable callback identity (React), security boundaries, overridable methods. One caller alone is not enough.
- **Src:** [openclaw 164707](https://github.com/openclaw/openclaw/pull/164707)
### W5 Options nobody sets (DEL)
- **Is:** option fields, optional parameters or env vars no caller supplies, plus their defaulting code. **Ex:** `opts.readinessAttempts ?? 3` where nothing ever sets `readinessAttempts`
- **Spot:** search writers as well as readers: literals, spreads, CLI parsing, config, env, docs, templates. Read-never-written = make it a constant; written-never-read = delete.
- **Not:** documented user configuration, anything settable through config/env/CLI, passed by spread, used by tests.
- **Src:** [DobbyVPN 661](https://github.com/DobbyVPN/DobbyVPN/issues/661)
### W6 Injection seam production never overrides (DEL or FIX)
- **Is:** a `deps` object or function parameter production always leaves at its default. **Ex:** `run(wf, { startFn = realStart } = {})` never passed `startFn` outside tests
- **Spot:** split call sites into production and test. No override anywhere = delete. Test-only override = trade-off, not dead code; report separately with no line saving.
- **Not:** seams tests use for network, clock, filesystem, spawn or randomness.
- **Src:** [vouchington 4937](https://github.com/vouchington/vouchington/pull/4937), [ai-office 645](https://github.com/toshio1822/ai-office/pull/645) [S]
### W7 Unused barrel, re-export or shim file (DEL)
- **Is:** `export ... from` lines or whole files forwarding symbols nobody imports through that path, including "moved" leftovers. **Ex:** real: `export { darkColors as colors }; // For backward compatibility` with zero importers
- **Spot:** knip including entry exports, then check every importer, `import * as ns`, `export *` chains and dynamic `import()`. Repeat in rounds.
- **Not:** package `exports`/`main`/`bin`/`types`, paths external users import, files breaking an import cycle or isolating a heavy dependency.
- **Src:** [agent-afk 3202](https://github.com/griffinwork40/agent-afk/pull/3202), [dotagents 235](https://github.com/getsentry/dotagents/pull/235), [vidcut 2183](https://github.com/oittaa/vidcut/pull/2183), [Auralis 4593](https://github.com/matiaszanolli/Auralis/issues/4593)
### W8 Second name for the same type (DEL)
- **Is:** an alias that only renames another type. **Ex:** `export type RouteShape = Route`
- **Spot:** `type A = B` with B a plain reference; count uses of each name.
- **Not:** published API, real domain meaning, insulation from a third-party type.
- **Src:** [opencode 60781](https://github.com/anomalyco/opencode/pull/60781)

## C: Comments

### C1 Restates the next line (DEL)
- **Is:** says in English what the code below already says. **Ex:** `// Initialize the result variable` above `const result = []`
- **Spot:** short comment opening with an imperative verb or "This function", "First we", "Now we", whose nouns recur in the next statement.
- **Not:** a reason, unit, order, library quirk or an explanation of an empty catch. Trim mixed comments down to the "why".
- **Src:** [deslop](https://github.com/dabit3/deslop), [claude-code 65961](https://github.com/anthropics/claude-code/issues/65961)
### C2 Change history and removal tombstones (DEL)
- **Is:** describes what the code used to be, what it replaced, or that something was removed. **Ex:** `// Replaces the former defaults module` / `// removed: old theme support`
- **Spot:** previously, used to, no longer, was moved/renamed, originally, "the old". Does it make sense to someone who never saw the old version?
- **Not:** the old form still exists on disk, in config or in flags; migrations; a warning why the obvious approach fails; "no longer" about runtime state.
- **Src:** [claude-code 85130](https://github.com/anthropics/claude-code/issues/85130), [prompt capture, unofficial](https://gist.github.com/chigkim/1f37bb2be98d97c952fd79cbb3efb1c6)
### C3 Plan IDs and chat leakage (DEL or FIX)
- **Is:** cites sprint/task/phase/review IDs the reader cannot open, or addresses the user or reviewer. **Ex:** `// The user asked for it gone.` / `// MetricCard now reads useDataTypes() itself (Task 8)`
- **Spot:** Phase/Step/Task/Sprint + number, `FR-\d+`, `AC\d+`, `§`, "as requested", "per your", "reviewer". Also in test titles.
- **Not:** issue links explaining a workaround, maintained in-repo specs or ADRs, IDs read by tooling, numbered steps of a real algorithm, "user" meaning the end user, prompt text shipped as product.
- **Src:** [aimx 152](https://github.com/uzyn/aimx/pull/152), [claude-code 65961](https://github.com/anthropics/claude-code/issues/65961)
### C4 Banners and signposts (DEL, low value)
- **Is:** dividers, section headers, "This file contains...", "used by X" that repeat file names or imports and go stale. **Ex:** `// ========== HELPERS ==========`
- **Spot:** runs of 6+ `-=*#`; "used by", "called from", "see below". Check that the title still matches the code below it.
- **Not:** established file convention, navigation in long files, managed-block or codegen markers, "keep in step with X", and named callers that imports do not show (those are evidence that code is needed).
- **Src:** [exploding_kittens 101](https://github.com/yongsin91/exploding_kittens/issues/101), [aislop patterns](https://raw.githubusercontent.com/scanaislop/aislop/HEAD/src/engines/ai-slop/narrative-comments-patterns.ts)
### C5 JSDoc echoing the signature (DEL)
- **Is:** `@param`/`@returns` lines or doc blocks that only repeat names and types. **Ex:** `@param userId - The user ID`
- **Spot:** remove words already in the name and type; nothing left = slop. Start with non-exported functions.
- **Not:** units, ranges, sentinels, `@throws`, side effects, `@deprecated`, checkJs files, docs feeding generated references, published typings or CLI help.
- **Src:** [Pane 2017](https://github.com/greenfield-inc/Pane/pull/2017)
### C6 Comment that is wrong or in the wrong place (FIX, BUG)
- **Is:** the comment contradicts the code, or documents a different declaration than the one below it. **Ex:** "graceful SIGTERM first, then SIGKILL" above code that sends only SIGKILL
- **Spot:** test every always/never/only, order, default, version, limit and name against the code; look for doc blocks naming another symbol.
- **Not:** do not just delete: decide which side is wrong. File overviews may precede an unrelated declaration.
- **Src:** [fullsend-ai 915](https://github.com/fullsend-ai/agents/issues/915), [jas-agent 364](https://github.com/jasonli0226/jas-agent/issues/364)
### C7 Essay or repeated explanation (FIX)
- **Is:** many lines of rationale for a few lines of code, or one rule explained near-verbatim at several sites. **Ex:** a 20-line block above a 3-line cache lookup, one sentence of which matters
- **Spot:** 5+ prose lines, or longer than the code governed; distinctive phrases recurring across files. Count only trimmable lines.
- **Not:** security invariants, race/ordering notes, platform quirks, measured numbers, format specs, licence headers, short warnings at each dangerous call. Length alone is no defect.
- **Src:** [claude-code 65961](https://github.com/anthropics/claude-code/issues/65961), [jas-agent 364](https://github.com/jasonli0226/jas-agent/issues/364)
### C8 Already-done TODO or NOTE (DEL)
- **Is:** describes a gap the code has since closed. **Ex:** `// TODO: AWS keys are not redacted` where redaction exists
- **Spot:** test every TODO/FIXME/HACK/"for now"/"not yet" against current code.
- **Not:** a still-real gap (report it), one tied to an open issue, TODO text in templates or fixtures.
- **Src:** [coding-agent-automation 4540](https://github.com/Chemsorly/coding-agent-automation/issues/4540)
### C9 Commented-out code (DEL)
- **Is:** old statements disabled in comments; git already has them. **Ex:** `// console.log('...')`
- **Spot:** comment bodies that parse as code.
- **Not:** doc usage examples, commented defaults in config templates, tool directives, expected-output snippets.
- **Src:** [Pane 2017](https://github.com/greenfield-inc/Pane/pull/2017), [pro-workflow deslop](https://github.com/rohitg00/pro-workflow/blob/main/skills/deslop/SKILL.md) [S]

## L: Legacy and compatibility

Deciding question: did any RELEASED version write, expose or document the old form? Check tags, changelog, docs and installed templates. If you cannot tell, say so and rate it risky.

### L1 Alias or deprecated delegate with no users (DEL)
- **Is:** an old command, function or prop forwarding to the new one, though nobody has the old name. **Ex:** `/** @deprecated */ export const classifyError = (e) => ProviderError.classify(e)`
- **Spot:** legacy, deprecated, alias, compat, "old name"; count callers outside the definition and its tests.
- **Not:** released CLI or library names, names written into users' hooks, scripts or config, a same-named method that is the live one.
- **Src:** [volute 732](https://github.com/mimsy/volute/issues/732), [claude-code 2488](https://github.com/anthropics/claude-code/issues/2488), [agno 9593](https://github.com/agno-agi/agno/pull/9593)
### L2 Reading an old key, shape or format (DEL)
- **Is:** the reader accepts new and old forms, but no released writer produced the old one, or the branch changes nothing. **Ex:** `const n = cfg.maxTurns ?? cfg.legacyMaxTurns`
- **Spot:** `new ?? old`, `'old' in cfg`, several accepted shapes; find the writer in git history.
- **Not:** data written by a shipped version. Silent loss of user data is the test: agno restored such a shim in review.
- **Src:** [agno 9593](https://github.com/agno-agi/agno/pull/9593), [sharecut-studio 198](https://github.com/calebn/sharecut-studio/pull/198)
### L3 Finished or never-needed migration (DEL)
- **Is:** one-off migration or backfill still in startup or the repo, for a state no user has. **Ex:** `await migrateSetupCompleted()` on every start
- **Spot:** migrate*, backfill*, upgrade*, cutover*, normalizeLegacy*; find which version wrote the source state.
- **Not:** installed tools can upgrade from any old release; reusable backfills; documented templates.
- **Src:** [teak 737](https://github.com/praveenjuge/teak/pull/737)
### L4 Switch that switches nothing (DEL, BUG if security)
- **Is:** a flag or config field accepted but never acted on, or permanently one value with a dead other branch. **Ex:** `const USE_NEW = true; return USE_NEW ? parseNew(s) : parseOld(s)`
- **Spot:** separate schema/parsing/docs from readers that change behaviour; look for any place that sets the other value. Tests alone are not a user.
- **Not:** opt-outs, kill switches, platform/build flags, remote config, fields released clients require. An inert security option is a bug: it promises protection it does not give.
- **Src:** [aisim 1253](https://github.com/ai-dynamo/aisim/pull/1253), [ReiClaw 212](https://github.com/kckylechen1/ReiClaw/issues/212), [dev.to feature flags](https://dev.to/tacoda/feature-flags-that-forgot-to-leave-4a0o) [S]
### L5 Old implementation beside its replacement (DEL, check BUG)
- **Is:** a rewrite landed and the old version stayed, sometimes as `_v2`, `_new` or `_old`, often with its own test. **Ex:** `cli/_convert.py` (no importers, drifted) beside `daemon/violation_convert.py` (live)
- **Spot:** same function name in two modules; reachability from real entry points; version-like suffixes. Diff the copies for a fix made on one side only.
- **Not:** real API/protocol/schema versions, versioned fixtures, copies shipped into user projects or isolated runtimes, implementations that differ on purpose.
- **Src:** [apme 834](https://github.com/ansible/apme/issues/834), [versioned files page, unvetted](https://ddaekeu3-cyber.github.io/synapse-ai/solutions/general/agent-creates-new-file-instead-of-editing-existing) [S]

## D: Defensive code

### D1 Guard for an impossible case (DEL)
- **Is:** null check, `?.`, `Array.isArray`, `typeof` or branch on a value whose type and every caller rule the case out. **Ex:** `function bar(arg: string) { return arg?.length }`
- **Spot:** look up the declared type; list all callers; check that the type is honest. Judge each site alone, not by resemblance to another.
- **Not:** types that can lie: indexing without `noUncheckedIndexedAccess`, `JSON.parse`, `as T`, `any`, JS callers. States from init order, async races, partial setup or a crash. Invariant asserts that fail loudly.
- **Src:** [no-unnecessary-condition](https://raw.githubusercontent.com/typescript-eslint/typescript-eslint/main/packages/eslint-plugin/docs/rules/no-unnecessary-condition.mdx), [FLIP 2038](https://github.com/londonaicentre/FLIP/pull/2038), [chatgpt2api-cf 3](https://github.com/6Kmfi6HP/chatgpt2api-cf/pull/3), wrongly removed guard: [claude-code 8267](https://github.com/anthropics/claude-code/issues/8267)
### D2 Re-validating validated data (DEL)
- **Is:** the same property is checked or schema-parsed again in inner layers after the edge already did. **Ex:** `run(ConfigSchema.parse(raw))`, then `run` parses `cfg` again
- **Spot:** follow one value from entry and count checks. Redundant only if EVERY caller passes the first check.
- **Not:** the first parse at any boundary, state re-read from disk, exports with outside callers, time-of-check/time-of-use rechecks, repeated path-containment or authorization checks.
- **Src:** [guide gist](https://gist.github.com/tigawanna/4714693664b9dec4a854e31e1a8feb63), [cursor deslop](https://github.com/cursor/plugins/blob/main/cursor-team-kit/skills/deslop/SKILL.md)
### D3 Swallowed error (BUG)
- **Is:** a broad catch turns any failure into null, false, `[]` or a log line, so the caller cannot tell "failed" or "corrupt" from "empty" or "missing". **Ex:** `try { return JSON.parse(read(f)) } catch { return undefined }` makes a corrupt file look absent
- **Spot:** empty or log-only catch, `.catch(() => {})`, neutral return values. Which errors are expected, and can the caller tell?
- **Not:** top-level boundaries, best-effort cleanup/telemetry/cache, one expected error such as ENOENT, fail-closed security checks. Changing it alters behaviour.
- **Src:** [code-slop rule](https://raw.githubusercontent.com/AsyrafHussin/agent-skills/main/skills/code-slop/rules/defensive-generic-catch.md), [superai 5](https://github.com/freeoxide/superai/pull/5)
### D4 Fallback that hides failure (BUG)
- **Is:** when the main path fails, a weaker alternative or default is silently used. **Ex:** `try { body = encrypt(data) } catch { body = data }` sends plaintext
- **Spot:** alternative in a catch, `?? default` on required values, "just in case". What does the user see when the first path fails?
- **Not:** documented defaults for optional config, visible or tested degradation, platform and tool-version fallbacks.
- **Src:** [claude-code 31890](https://github.com/anthropics/claude-code/issues/31890), [claude-code 41957](https://github.com/anthropics/claude-code/issues/41957)
### D5 Missing or failed check reported as fine (BUG)
- **Is:** a missing tool, input or exit status becomes skip, warn, exit 0 or empty output. **Ex:** `gh api ... 2>/dev/null` reads HTTP 422 as "no results"
- **Spot:** skip/warn/`exit 0` beside existence checks, `|| true`, `set +e`, `2>/dev/null`, spawn results whose status is never read, gates that pass when input is absent.
- **Not:** skips visible as skipped, probes whose exit code is checked, idempotent cleanup, hooks that by contract must not block the host.
- **Src:** [claude-code 37061](https://github.com/anthropics/claude-code/issues/37061), [claude-code 28466](https://github.com/anthropics/claude-code/issues/28466)
### D6 Catch that only rethrows (DEL)
- **Is:** `catch (e) { throw e }`, or a rewrap that loses type, code and stack. **Ex:** `catch (e) { throw new Error(e.message) }`
- **Spot:** catch bodies that are a single throw; try around code that cannot throw.
- **Not:** added context with `{ cause }`, mapping to an error callers switch on, rollback, `return await` with a meaningful catch or finally.
- **Src:** [no-useless-catch](https://raw.githubusercontent.com/eslint/eslint/main/docs/src/rules/no-useless-catch.md)
### D7 No-op cast or type silencing (ZERO; BUG if it hides an error)
- **Is:** `as T` or `!` that changes nothing, or `any`/`@ts-ignore` used to pass the compiler. **Ex:** `(user as any).name as string` where `name` is already a string
- **Spot:** `as any`, `as unknown as`, `@ts-ignore`, unused lint disables. A no-op is confirmed only by compiling without it.
- **Not:** `as const`, literal widening, casts undoing wrong narrowing, untyped-library boundaries with a reason, partial test doubles, brand types.
- **Src:** [no-unnecessary-type-assertion](https://raw.githubusercontent.com/typescript-eslint/typescript-eslint/main/packages/eslint-plugin/docs/rules/no-unnecessary-type-assertion.mdx), [cursor deslop](https://github.com/cursor/plugins/blob/main/cursor-team-kit/skills/deslop/SKILL.md)
### D8 Unreachable neutral default (DEL)
- **Is:** a default returning a made-up value after every union member is handled; it also hides a new member from the compiler. **Ex:** `switch (mode) { case 'read': ...; case 'write': ...; default: return 0 }`
- **Spot:** compare cases with the union type.
- **Not:** `never`/`assertNever` checks, open types such as string, runtime values that may not match the type.
- **Src:** [switch-exhaustiveness-check](https://raw.githubusercontent.com/typescript-eslint/typescript-eslint/main/packages/eslint-plugin/docs/rules/switch-exhaustiveness-check.mdx)
### D9 Resilience in the wrong place (DEL; missing timeout = BUG)
- **Is:** retry or timeout around deterministic local code, while real network or child-process calls have none. **Ex:** retrying `JSON.parse(text)` three times with a sleep
- **Spot:** what can change between attempts? If nothing, flag. The retry-on-local half is inference, with no documented LLM case.
- **Not:** file locks, SQLite busy, Windows EPERM/EBUSY renames, watchers, polling another process, time budgets on untrusted input.
- **Src:** [code-slop rule](https://raw.githubusercontent.com/AsyrafHussin/agent-skills/main/skills/code-slop/rules/defensive-missing-real.md)

## U: Duplication

Diff variants on null, empty, array, non-ASCII and invalid input before calling them the same. Report a repeated helper as ONE group listing every site.

### U1 Small helper redefined per file (DEL, check BUG)
- **Is:** private copies of the same helper under the same or similar names, often drifting apart. **Ex:** real: one `isRecord` accepts arrays, another adds `&& !Array.isArray(value)`
- **Spot:** names such as isRecord, asRecord, errorMessage, sleep, clamp, truncate, escapeRegExp, readJson, sha256, isExecutable, findRoot, atomicWrite. Check for an existing shared one.
- **Not:** real import boundaries (standalone scripts, hooks, separate packages, dependency-free leaves); different semantics callers rely on; ANSI- or width-aware variants.
- **Src:** [trustheader 143](https://github.com/trustheader/trustheader/issues/143), [ai-git-bot 622](https://github.com/tmseidel/ai-git-bot/pull/622), [shiba 826](https://github.com/opentoolsorg/shiba/pull/826), [loom 13531](https://github.com/rjwalters/loom/issues/13531)
### U2 Inline idiom bypassing an existing helper (FIX, check BUG)
- **Is:** the same expression everywhere although a helper exists. **Ex:** `err instanceof Error ? err.message : String(err)`; write to a fixed `.tmp` name then rename
- **Spot:** count the regex; check temp-name collisions, abort-aware sleeps, env booleans parsed differently.
- **Not:** a lone inline in a standalone script; sites needing fsync, recheck or special abort behaviour. Usually ZERO lines saved.
- **Src:** [hybridclaw 1794](https://github.com/HybridAIOne/hybridclaw/issues/1794)
### U3 Hand-written platform function (DEL)
- **Is:** custom code for something the runtime or an installed dependency ships. **Ex:** `JSON.stringify(a) === JSON.stringify(b)` instead of `isDeepStrictEqual`
- **Spot:** deepEqual, deepClone, uniq, groupBy, extname, toQueryString, parseArgs, manual loops. Check the minimum runtime in `engines`.
- **Not:** the oldest supported runtime lacks it, or it differs on empty input, encoding, order, bundle weight or hot-path cost.
- **Src:** [github-settings-as-code 414](https://github.com/Vivswan/github-settings-as-code/pull/414), unsafe swaps: [morphic 825](https://github.com/dexpace/morphic/pull/825)
### U4 Test setup pasted across test files (DEL)
- **Is:** the same helper, mock or setup shape in 3+ test files. **Ex:** a 20-line `makeFakeGL()` in 7 files
- **Spot:** make*, create*, build*, mock*, fake*, setup*, tmp*, run* in test files; compare bodies with literals stripped.
- **Not:** short readable literals, intentionally different defaults, hoisted module mocks, suites that must be self-contained.
- **Src:** [klayout-tools 2337](https://github.com/2AMLogic/klayout-tools/issues/2337), [slop-scan mock setup](https://github.com/modem-dev/slop-scan/blob/main/src/rules/duplicate-mock-setup/README.md)
### U5 Same logic under other names (DEL)
- **Is:** functions or whole per-command/per-provider files with the same behaviour but different identifiers or syntax. **Ex:** `normalizeUser`, `normalizeTeam`, `normalizeAccount` with one body
- **Spot:** compare parallel directories; group functions by purpose, since text tools miss these.
- **Not:** adapters with a fixed interface, domains expected to diverge, pairs of only two, one-liners, functions differing on order, duplicates or missing values.
- **Src:** [slop-scan functions](https://github.com/modem-dev/slop-scan/blob/main/src/rules/duplicate-function-signatures/README.md), [superpowers-lab](https://github.com/obra/superpowers-lab/blob/main/skills/finding-duplicate-functions/SKILL.md), [arXiv 2601.21276](https://arxiv.org/html/2601.21276) [S], [GitClear](https://www.gitclear.com/ai_assistant_code_quality_2025_research) [S]
### U6 Fix applied to one copy only (BUG)
- **Is:** two copies disagree because only one got a fix. **Ex:** one copy tests `is not None`, the other truthiness, so id 0 is mishandled
- **Spot:** diff near-identical pairs, then use git log/blame on the differing lines.
- **Not:** a difference backed by a comment, test or caller.
- **Src:** [lif-core 1248](https://github.com/LIF-Initiative/lif-core/issues/1248)
### U7 Lists, constants and paths copied by hand (FIX, check BUG)
- **Is:** the same enumeration, path, URL or limit spelled out in code, CI, docs, installers or templates, with members missing. **Ex:** 12 images in the build, 6 in the gate, 9 in the release notes
- **Spot:** pick each concept (commands, providers, hook events, modules) and compare every place it is listed.
- **Not:** equal values with different meanings, tests pinning a contract, generated files, deliberate subsets, import cycles.
- **Src:** [owlat 878](https://github.com/wolvesdotink/owlat/pull/878), [claude-code 37137](https://github.com/anthropics/claude-code/issues/37137)
### U8 Type or schema redeclared (DEL)
- **Is:** a shape written again instead of imported, picked or inferred from its schema. **Ex:** `mobileAppSchema.parse(item) as MobileApp` beside a hand-written `MobileApp`
- **Spot:** same type name in several files; an interface beside a schema; `as T` after parse; "keep in sync".
- **Not:** coincidental shape, wire or stored format kept apart from the domain type, package/process boundaries, small structural types at the consumer.
- **Src:** [prism 1006](https://github.com/irfndi/prism-liquidity-agent/pull/1006), [claude-code 10170](https://github.com/anthropics/claude-code/issues/10170)
### U9 Shell and script helpers copied (FIX, check BUG)
- **Is:** private die/warn/json/lock helpers in every script or hook, with different exit codes or limits. **Ex:** stale-lock limits of 10, 10 and 60 minutes in three copies
- **Spot:** group functions in `*.sh`, `*.mjs` and templates by name; diff bodies, exit codes and prefixes.
- **Not:** hooks that must fail closed without a library, single-file scripts installed in other repos, any merge that changes an exit code or message.
- **Src:** [gaia 3845](https://github.com/gaia-harness/gaia/issues/3845)

## X: Dead code

### X1 Unreachable or unread code (DEL)
- **Is:** no production path reaches it: unused functions, fields written but never read, branches on values no longer produced, one half of a save/load pair, `_unused` parameters. **Ex:** `saveConfig()` left after the CLI stopped writing that file
- **Spot:** knip/tsc, then text search incl. strings, scripts, CI, `package.json`, docs. Follow the chain; each removal exposes more. For cross-language IPC, search the command name on both sides.
- **Not:** a kept reader for existing files, underscore params forced by position, platform or `cfg` gates, anything in "Do not flag".
- **Src:** [E2B 1569](https://github.com/e2b-dev/E2B/pull/1569), [mux 3058](https://github.com/coder/mux/pull/3058)
### X2 Production code only tests use (DEL)
- **Is:** functions, fields or whole paths whose only callers are tests, so tools stay silent. Count code and its tests together. **Ex:** `scopeGranted()` called only by its test while production uses another function
- **Spot:** compute references without test files; check whether the test patches the thing it claims to test.
- **Not:** module-state reset hooks, documented extension points, helpers shared by suites. Port useful assertions to the live path first.
- **Src:** [ai-yappa 97](https://github.com/skrishnan22/ai-yappa/pull/97), [MFGArchon 1919](https://github.com/derrring/MFGArchon/issues/1919)
### X3 Needless `export` keyword (ZERO)
- **Is:** the symbol is used only in its own file; the keyword is surplus, the code is not dead. **Ex:** `export const STATUS_TIMEOUT_MS = 5000` used only below
- **Spot:** search the exact word in the file before calling a knip hit dead.
- **Not:** package entry points, types needed for declaration output, dynamic imports.
- **Src:** [hydra 6035](https://github.com/gaberoo322/hydra/issues/6035), [arkwarden 47](https://github.com/arkwarden-io/arkwarden-refactor/pull/47)

## O: Other

### O1 Stub posing as a feature (BUG)
- **Is:** hard-coded success from an unfinished function, or a public "not implemented" item with a test that it throws. **Ex:** `return { status: 'ok' } // TODO integrate with real provider`
- **Spot:** "in production", "for now", "placeholder", "simplified", `unimplemented!()`, enum values with no producer.
- **Not:** test doubles, dry-run, honest "unsupported" results, scaffolds users fill in. Never remove only the comment.
- **Src:** [claude-code 2345](https://github.com/anthropics/claude-code/issues/2345), [nanna-coder 349](https://github.com/DominicBurkart/nanna-coder/pull/349)
### O2 Unrequested report documents (DEL)
- **Is:** session summaries, fix reports and dated plans left in the repo. **Ex:** `SESSION_SUMMARY_2026-01-22.md`
- **Spot:** SUMMARY/REPORT/FIXES/PLAN or a date in the name; no inbound links; one commit.
- **Not:** release notes, ADRs, runbooks, workflow state or docs a tool reads, globs, indexes or packages.
- **Src:** [claude-code 20109](https://github.com/anthropics/claude-code/issues/20109)
### O3 Debug leftovers (DEL)
- **Is:** temporary logging left behind. **Ex:** `console.log('DEBUG user', user)`
- **Spot:** console.log/debug, `dbg!`, `println!` outside intended output; check for secrets in it.
- **Not:** output that is the CLI's product, structured logging, opt-in debug modes.
- **Src:** [VinuFinance 33](https://github.com/VinuChain/VinuFinance-Backend/issues/33), [frak-id/wallet 307](https://github.com/frak-id/wallet/pull/307)

## Do not flag

1. **Trust boundaries.** Validation of network, CLI args, env, files, IPC/webview messages, model output, plugin input, subprocess output. Security checks repeated next to the dangerous operation, and fail-closed defaults.
2. **Persisted data from versions actually released.** Readers, migrations and aliases for config, state or generated files on users' machines or read by older installed clients.
3. **Public package API.** `package.json` exports/main/bin/types/files, documented CLI commands and flags, exit codes, output others parse, VS Code `contributes`, Tauri commands.
4. **Dynamic loading and hidden callers.** `import()`, string-keyed registries, directory scans, reflection, hooks, CI, Dockerfiles, build scripts, generators, tsconfig includes, installers, templates, and files others install or fork.
5. **Exhaustiveness checks.** `const _x: never = v`, `assertNever`, Rust matches without a wildcard.
6. **Comments that explain why.** Reasons, constraints, units, ordering, races, platform quirks, workaround links; also directives, SAFETY notes, licence headers and managed-block or codegen markers.
7. **Generated, vendored or deliberately mirrored files.** Flag the generator or source, once. Do not count the output as removable by hand.
8. **Shipped text and fixtures.** Prompts, skills, templates and fixtures are product or data, even when they look like slop. A fixture may contain slop on purpose.
9. **Size or age alone.** Large, old or oddly named is no finding, nor is "only one caller" or "a tool said unused".

If a case fits here but still looks wrong, report it as a bug or question, not as removable lines.

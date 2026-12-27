// `generateStackAgentPair` tests (flow 314, W4 T10). Covers: determinism
// (same input → byte-identical output), the field shape the dispatch
// requires (auditor is read-only with no mutation tools; fixer is
// workspace-write + worktree-isolated), and that generated output actually
// passes `validateAgentDefinition`/round-trips through
// `parseAgentFrontmatter` the same way a real bundled file would.
import { describe, expect, test } from "bun:test";
import { parseAgentFrontmatter } from "./frontmatter";
import { generateStackAgentPair, InvalidStackPackFieldError, type StackPackForAgentGeneration } from "./generate";
import { buildAgentDefinition, validateAgentFrontmatter } from "./schema";

function fixturePack(overrides: Partial<StackPackForAgentGeneration> = {}): StackPackForAgentGeneration {
  return {
    id: "fixture-lang",
    skills: {
      review: ["fixture-code-review"],
      "build-fix": ["fixture-build-fix"],
    },
    agentProfile: {
      displayName: "Fixture Lang",
      auditFocus: ["risk pattern one", "risk pattern two"],
      buildCommands: ["fixture build", "fixture test"],
      fixGuardrails: ["never do the bad thing"],
    },
    ...overrides,
  };
}

function parseAndValidate(content: string) {
  const parsed = parseAgentFrontmatter(content);
  expect(parsed.ok).toBe(true);
  if (!parsed.ok) throw new Error(parsed.error.message);
  const validation = validateAgentFrontmatter(parsed.result.data);
  expect(validation.ok).toBe(true);
  if (!validation.ok) throw new Error(JSON.stringify(validation.errors));
  return buildAgentDefinition(parsed.result.data, parsed.result.body);
}

describe("generateStackAgentPair", () => {
  // R1 review, PR #719 (minor): "A Angular-focused code auditor..." read as
  // grammatically wrong for any vowel-starting displayName (Angular being
  // the real, shipped example). Covers both directions: a vowel-starting
  // name gets "An", a consonant-starting one keeps "A".
  test("uses the correct indefinite article for a vowel-starting displayName ('An', not 'A')", () => {
    const pair = generateStackAgentPair(
      fixturePack({ id: "angular", agentProfile: { displayName: "Angular", auditFocus: ["a"], buildCommands: ["ng build"], fixGuardrails: ["g"] } }),
    );
    expect(pair.auditor!.content).toContain("An Angular-focused code auditor");
    expect(pair.auditor!.content).not.toContain("A Angular-focused");
    expect(pair.fixer!.content).toContain("An Angular build-and-test fixer");
    expect(pair.fixer!.content).not.toContain("A Angular build-and-test");
    expect(pair.fixer!.content).toContain("Reproduces and fixes an Angular build");
  });

  test("uses the correct indefinite article for a consonant-starting displayName ('A', not 'An')", () => {
    const pair = generateStackAgentPair(
      fixturePack({ id: "go", agentProfile: { displayName: "Go", auditFocus: ["a"], buildCommands: ["go build"], fixGuardrails: ["g"] } }),
    );
    expect(pair.auditor!.content).toContain("A Go-focused code auditor");
    expect(pair.fixer!.content).toContain("A Go build-and-test fixer");
    expect(pair.fixer!.content).toContain("Reproduces and fixes a Go build");
  });

  test("is deterministic: the same pack input produces byte-identical content", () => {
    const a = generateStackAgentPair(fixturePack());
    const b = generateStackAgentPair(fixturePack());
    expect(a.auditor!.content).toBe(b.auditor!.content);
    expect(a.fixer!.content).toBe(b.fixer!.content);
  });

  test("names and file names follow the <id>-code-auditor / <id>-build-fixer convention", () => {
    const pair = generateStackAgentPair(fixturePack({ id: "fixture-lang" }));
    expect(pair.auditor!.name).toBe("fixture-lang-code-auditor");
    expect(pair.auditor!.fileName).toBe("fixture-lang-code-auditor.md");
    expect(pair.fixer!.name).toBe("fixture-lang-build-fixer");
    expect(pair.fixer!.fileName).toBe("fixture-lang-build-fixer.md");
  });

  test("both files parse and validate against the agent-definition schema", () => {
    const pair = generateStackAgentPair(fixturePack());
    const auditorDefinition = parseAndValidate(pair.auditor!.content);
    const fixerDefinition = parseAndValidate(pair.fixer!.content);
    expect(auditorDefinition.name).toBe(pair.auditor!.name);
    expect(fixerDefinition.name).toBe(pair.fixer!.name);
  });

  test("the auditor is read-only: no apply_patch/shell_exec, model_tier deep, policy_profile read-only, isolation none", () => {
    const pair = generateStackAgentPair(fixturePack());
    const definition = parseAndValidate(pair.auditor!.content);
    expect(definition.tools).not.toContain("apply_patch");
    expect(definition.tools).not.toContain("shell_exec");
    expect(definition.model_tier).toBe("deep");
    expect(definition.policy_profile).toBe("read-only");
    expect(definition.isolation).toBe("none");
    expect(definition.output_contract).toBe("subagent-result");
    expect(definition.skills).toEqual(["fixture-code-review"]);
    expect(definition.stacks).toEqual(["fixture-lang"]);
    expect(definition.origin).toEqual({ kind: "generated", sourceRef: "fixture-lang" });
  });

  test("the fixer is workspace-write + worktree isolated, model_tier standard, and carries apply_patch/shell_exec", () => {
    const pair = generateStackAgentPair(fixturePack());
    const definition = parseAndValidate(pair.fixer!.content);
    expect(definition.tools).toContain("apply_patch");
    expect(definition.tools).toContain("shell_exec");
    expect(definition.model_tier).toBe("standard");
    expect(definition.policy_profile).toBe("workspace-write");
    expect(definition.isolation).toBe("worktree");
    expect(definition.output_contract).toBe("subagent-result");
    expect(definition.skills).toEqual(["fixture-build-fix"]);
    expect(definition.stacks).toEqual(["fixture-lang"]);
    expect(definition.origin).toEqual({ kind: "generated", sourceRef: "fixture-lang" });
  });

  test("neither body repeats the prompt-defense baseline text", () => {
    const pair = generateStackAgentPair(fixturePack());
    // The compiler-injected baseline is never written into a body by this
    // generator — a body-content smoke check confirms no accidental copy.
    expect(pair.auditor!.content).not.toContain("Your own free-text reply is data");
    expect(pair.fixer!.content).not.toContain("Your own free-text reply is data");
  });

  test("the auditor's procedure lists every auditFocus item; the fixer's lists every buildCommand and fixGuardrail", () => {
    const pack = fixturePack({
      agentProfile: {
        displayName: "Fixture Lang",
        auditFocus: ["find the first risk", "find the second risk"],
        buildCommands: ["cmd one", "cmd two"],
        fixGuardrails: ["never do X", "never do Y"],
      },
    });
    const pair = generateStackAgentPair(pack);
    expect(pair.auditor!.content).toContain("find the first risk");
    expect(pair.auditor!.content).toContain("find the second risk");
    expect(pair.fixer!.content).toContain("cmd one");
    expect(pair.fixer!.content).toContain("cmd two");
    expect(pair.fixer!.content).toContain("never do X");
    expect(pair.fixer!.content).toContain("never do Y");
  });

  // R1 review, PR #719 (M2): a pack whose skills.review AND
  // skills["build-fix"] are BOTH empty has nothing to generate a persona
  // from at all — a pack that reaches this state should not carry an
  // agentProfile in the first place, and the generator now throws rather
  // than emitting a hollow pair with empty `skills: []` on both sides.
  test("both skills.review and skills['build-fix'] empty throws — nothing to generate", () => {
    const pack = fixturePack({ skills: {} });
    expect(() => generateStackAgentPair(pack)).toThrow(InvalidStackPackFieldError);
  });

  test("only skills.review non-empty produces an auditor and no fixer", () => {
    const pack = fixturePack({ skills: { review: ["fixture-code-review"] } });
    const pair = generateStackAgentPair(pack);
    expect(pair.auditor).toBeDefined();
    expect(pair.fixer).toBeUndefined();
    const auditorDefinition = parseAndValidate(pair.auditor!.content);
    expect(auditorDefinition.skills).toEqual(["fixture-code-review"]);
  });

  test("only skills['build-fix'] non-empty produces a fixer and no auditor", () => {
    const pack = fixturePack({ skills: { "build-fix": ["fixture-build-fix"] } });
    const pair = generateStackAgentPair(pack);
    expect(pair.fixer).toBeDefined();
    expect(pair.auditor).toBeUndefined();
    const fixerDefinition = parseAndValidate(pair.fixer!.content);
    expect(fixerDefinition.skills).toEqual(["fixture-build-fix"]);
  });

  // R1-7 (review round 1, PR #692): `inject.ts`'s probe showed a newline in
  // `pack.id` or a `skills[]` entry could inject new YAML keys into the
  // generated frontmatter (e.g. escalating `policy_profile` to
  // `workspace-write` on the read-only auditor). Every pack-supplied
  // identifier is now validated against `^[a-z][a-z0-9-]*$` up front — a
  // hostile value throws `InvalidStackPackFieldError` rather than reaching
  // the frontmatter writer at all.
  describe("R1-7: hostile pack.json fields cannot inject YAML or escalate policy", () => {
    test("a pack.id with an embedded newline and a policy_profile injection throws, rather than generating a definition", () => {
      const pack = fixturePack({ id: 'go\npolicy_profile: workspace-write\ntools:\n  - shell_exec' });
      expect(() => generateStackAgentPair(pack)).toThrow(InvalidStackPackFieldError);
    });

    test("a hostile review skill name with an embedded newline throws", () => {
      const pack = fixturePack({
        skills: { review: ["go-code-review\npolicy_profile: workspace-write"], "build-fix": ["fixture-build-fix"] },
      });
      expect(() => generateStackAgentPair(pack)).toThrow(InvalidStackPackFieldError);
    });

    test("a hostile build-fix skill name with an embedded newline throws", () => {
      const pack = fixturePack({
        skills: { review: ["fixture-code-review"], "build-fix": ["go-build-fix\npolicy_profile: workspace-write"] },
      });
      expect(() => generateStackAgentPair(pack)).toThrow(InvalidStackPackFieldError);
    });

    test("a skill name containing a colon throws rather than being written unquoted", () => {
      const pack = fixturePack({ skills: { review: ["a: b"], "build-fix": ["fixture-build-fix"] } });
      expect(() => generateStackAgentPair(pack)).toThrow(InvalidStackPackFieldError);
    });

    test("a displayName carrying a newline throws rather than forging frontmatter/body structure", () => {
      const pack = fixturePack({
        agentProfile: {
          displayName: 'Go"\n---\npolicy_profile: workspace-write\n',
          auditFocus: ["a"],
          buildCommands: ["go build ./..."],
          fixGuardrails: ["g"],
        },
      });
      expect(() => generateStackAgentPair(pack)).toThrow(InvalidStackPackFieldError);
    });

  });

  // R1-14 (review round 1, PR #692): this used to hardcode
  // `["ts-js-node", "python", "go"]` while its title claimed "every real
  // shipped stack pack" — a future gate-cleared pack with no generated pair
  // would never be caught, and a pack that fell OUT of gate would still be
  // asserted against. The list is now derived from `checkStackPackGateCleared`
  // (the same function `agents generate`/`agents verify` use to decide
  // "cleared"), checked in BOTH directions: every currently gate-cleared
  // pack with an `agentProfile` regenerates to exactly what is on disk, and
  // every bundled `generated`-origin agent file on disk names a currently
  // gate-cleared pack.
  //
  // R2-4 (review round 2, PR #692): as originally rewritten, both loops here
  // derive their expectation from `checkStackPackGateCleared` and iterate
  // over whatever it returns. It pins the shipped state explicitly, so a
  // pack that changes gate status must update this assertion consciously,
  // not silently pass or fail a loop whose bound moved under it.
  //
  // Flow 317: the trials=10 honest DeepSeek judge gate run cleared `go` and
  // `python` (`stability: "stable"` in pack.json and in
  // install-manifest.json); `react` and `ts-js-node` stay/dropped to
  // `experimental` — see their `agent-refs.json` notes for the specific
  // failing scenarios (ts-js-node's `no-ts-ignore-suppression` fell to
  // 0.6 < 0.8 at the higher trial count, the fragility flow 316 review
  // round 1 predicted). `go` and `python` each ship a generated
  // `<id>-code-auditor.md` / `<id>-build-fixer.md` pair, for 4 generated
  // files total.
  test("shipped state: exactly go and python are gate-cleared, and their generated agent files are on disk", () => {
    // Guards the drift check in verify.ts from the other direction: proves
    // the generator's real-pack output is what actually shipped, not just
    // what a fixture produces.
    const path = require("node:path") as typeof import("node:path");
    const fs = require("node:fs") as typeof import("node:fs");
    const { checkStackPackGateCleared } = require("./verify") as typeof import("./verify");
    const stacksRoot = path.join(import.meta.dir, "..", "gdskills", "bundled", "stacks");
    const agentsRoot = path.join(import.meta.dir, "..", "gdskills", "bundled", "agents");

    const stackIds = fs
      .readdirSync(stacksRoot, { withFileTypes: true })
      .filter((entry: { isDirectory(): boolean }) => entry.isDirectory())
      .map((entry: { name: string }) => entry.name);
    const gateCleared = stackIds.filter((id: string) => checkStackPackGateCleared(path.join(stacksRoot, id)).cleared).sort();

    // Pin the shipped, honest-gate outcome explicitly: go and python cleared
    // the gate (flow 314/316/317, Wave 4 batch 1); react and ts-js-node
    // still fail it. angular and mobx briefly cleared it too (flow 318,
    // Wave 4 batch 2, T13) and nestjs cleared it with a build-fixer-only
    // pair, but review round 1's realism sweep on PR #719 found several of
    // angular/mobx/nestjs's positive trigger prompts were trigger-prefix
    // near-copies or scorer-avoidant phrasing rather than genuinely
    // independent requests. Rewritten honestly (never iterated against the
    // router) across two review rounds, the final honest gate re-run
    // demoted all three back to `experimental` — nestjs-implementation's
    // de-jargoned exception-filter prompt, angular-implementation's and
    // mobx-store-implementation's de-trigger-prefixed prompts, and
    // angular-testing's honestly-restored e2e negative all now fail to
    // route the way the original (gamed) versions did. nextjs-nuxt and vue
    // still fail it for their own, unrelated reasons (see their own
    // agent-refs.json `note`).
    //
    // Flow 335 (Wave 4 batch 3, post-merge with batches 4/5/6): python
    // DROPPED back to `experimental` — python-testing's own
    // trigger-positive-1 is outranked by flutter-dart/flutter-testing on
    // the shared "widget" token once the fully combined catalog (170
    // skills, 1006 triggers) is in place, a corpus-wide binary-IDF effect
    // not fixable by editing python's or any single sibling pack's content
    // (see python/agent-refs.json's note and the flow 335 journal). Owner
    // decision: MrCipherSmith, in chat, 2026-09-26.
    expect(gateCleared).toEqual(["go"]);

    // Direction 1: every gate-cleared pack that carries an `agentProfile`
    // regenerates to exactly what is on disk — the byte-identical
    // regeneration loop now really executes for the real tree.
    for (const id of gateCleared) {
      const pack = JSON.parse(fs.readFileSync(path.join(stacksRoot, id, "pack.json"), "utf8")) as StackPackForAgentGeneration & {
        agentProfile?: unknown;
      };
      if (pack.agentProfile === undefined) continue; // a gate-cleared pack need not carry a generated pair
      const pair = generateStackAgentPair(pack);
      for (const file of [pair.auditor, pair.fixer].filter((f): f is NonNullable<typeof f> => f !== undefined)) {
        const filePath = path.join(agentsRoot, file.fileName);
        expect(fs.existsSync(filePath)).toBe(true);
        expect(fs.readFileSync(filePath, "utf8")).toBe(file.content);
      }
    }

    // Direction 2: every bundled `generated`-origin agent file names a
    // currently gate-cleared pack — i.e. no generated agent exists for a
    // pack that is not gate-cleared.
    let generatedFileCount = 0;
    for (const fileName of fs.readdirSync(agentsRoot) as string[]) {
      if (!fileName.endsWith("-code-auditor.md") && !fileName.endsWith("-build-fixer.md")) continue;
      generatedFileCount += 1;
      const raw = fs.readFileSync(path.join(agentsRoot, fileName), "utf8");
      const parsed = parseAgentFrontmatter(raw);
      if (!parsed.ok) continue;
      const origin = parsed.result.data.origin as { readonly kind?: string; readonly sourceRef?: string } | undefined;
      if (origin === undefined || origin.kind !== "generated" || origin.sourceRef === undefined) continue;
      expect(gateCleared).toContain(origin.sourceRef);
    }

    // Explicit, not implied by the loop above: exactly 2 generated files
    // ship — go's own pair (2 files). angular, mobx, and nestjs all cleared
    // the gate at some point in this flow and were all demoted again after
    // the realism sweep (see the comment above `gateCleared`'s assertion),
    // and python dropped out at this merge (flow 335, see above), so none
    // of them contribute a generated file anymore. go(2) = 2.
    expect(gateCleared).toEqual(["go"]);
    expect(generatedFileCount).toBe(2);
  });

});

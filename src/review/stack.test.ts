import { expect, test } from "bun:test";
import {
  detectProjectStack,
  extractStackRequiresField,
  parseStackRequires,
  renderStackScopingMarkdown,
  scopeReviewerByStack,
  STACK_TAGS,
  type DetectedStack,
  type StackTag,
} from "./stack";

function readFileFrom(files: Record<string, string>): (path: string) => Promise<string> {
  return async (path: string) => {
    const content = files[path];
    if (content === undefined) {
      throw new Error(`ENOENT: ${path}`);
    }
    return content;
  };
}

// ---------------------------------------------------------------------------
// AC13 — deterministic detection, and the fail-open direction
// ---------------------------------------------------------------------------

test("AC13: detects nestjs from an @nestjs/ scoped dependency", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({
      "/proj/package.json": JSON.stringify({ dependencies: { "@nestjs/core": "^10.0.0", "@nestjs/common": "^10.0.0" } }),
    }),
  });
  expect(detected.uncertain).toBe(false);
  expect(detected.tags.nestjs).toBe(true);
  expect(detected.tags.react).toBe(false);
  expect(detected.tags.mobx).toBe(false);
  expect(detected.tags.prisma).toBe(false);
  expect(detected.matched).toContain("@nestjs/core");
});

test("AC13: detects react, mobx, and prisma from exact dependency names", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({
      "/proj/package.json": JSON.stringify({
        dependencies: { react: "^18", "react-dom": "^18", mobx: "^6", "mobx-react-lite": "^4" },
        devDependencies: { prisma: "^5" },
      }),
    }),
  });
  expect(detected.tags.react).toBe(true);
  expect(detected.tags.mobx).toBe(true);
  expect(detected.tags.prisma).toBe(true);
  expect(detected.tags.nestjs).toBe(false);
  expect(detected.tags.playwright).toBe(false);
  expect(detected.tags.sql).toBe(true); // prisma also satisfies the broader sql tag
  expect(detected.tags["http-server"]).toBe(false);
});

test("AC13: detects playwright from @playwright/test or the plain playwright package", async () => {
  const viaTestPackage = await detectProjectStack("/proj", {
    readFile: readFileFrom({
      "/proj/package.json": JSON.stringify({ devDependencies: { "@playwright/test": "^1.40.0" } }),
    }),
  });
  expect(viaTestPackage.tags.playwright).toBe(true);
  expect(viaTestPackage.matched).toContain("@playwright/test");

  const viaPlainPackage = await detectProjectStack("/proj", {
    readFile: readFileFrom({
      "/proj/package.json": JSON.stringify({ dependencies: { playwright: "^1.40.0" } }),
    }),
  });
  expect(viaPlainPackage.tags.playwright).toBe(true);
});

test("AC13: does not detect playwright when neither package is declared", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ "/proj/package.json": JSON.stringify({ dependencies: { zod: "^3" } }) }),
  });
  expect(detected.tags.playwright).toBe(false);
});

test.each([
  ["prisma"],
  ["@prisma/client"],
  ["typeorm"],
  ["sequelize"],
  ["knex"],
  ["drizzle-orm"],
  ["pg"],
  ["mysql2"],
  ["better-sqlite3"],
  ["kysely"],
])("AC13: detects sql from %s", async (dep) => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ "/proj/package.json": JSON.stringify({ dependencies: { [dep]: "^1.0.0" } }) }),
  });
  expect(detected.tags.sql).toBe(true);
});

test("AC13: does not detect sql when no matching database dependency is declared", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ "/proj/package.json": JSON.stringify({ dependencies: { react: "^18" } }) }),
  });
  expect(detected.tags.sql).toBe(false);
});

test.each([["express"], ["fastify"], ["koa"], ["hono"], ["@nestjs/core"], ["@hapi/hapi"]])(
  "AC13: detects http-server from %s",
  async (dep) => {
    const detected = await detectProjectStack("/proj", {
      readFile: readFileFrom({ "/proj/package.json": JSON.stringify({ dependencies: { [dep]: "^1.0.0" } }) }),
    });
    expect(detected.tags["http-server"]).toBe(true);
  },
);

test("AC13: does not detect http-server when no matching server framework is declared", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ "/proj/package.json": JSON.stringify({ dependencies: { react: "^18" } }) }),
  });
  expect(detected.tags["http-server"]).toBe(false);
});

test("AC13: @nestjs/core sets both nestjs and http-server", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ "/proj/package.json": JSON.stringify({ dependencies: { "@nestjs/core": "^10.0.0" } }) }),
  });
  expect(detected.tags.nestjs).toBe(true);
  expect(detected.tags["http-server"]).toBe(true);
});

test("AC13: a clean package.json naming none of the tags reports all false, not uncertain", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ "/proj/package.json": JSON.stringify({ dependencies: { zod: "^3" } }) }),
  });
  expect(detected.uncertain).toBe(false);
  for (const tag of STACK_TAGS) {
    expect(detected.tags[tag]).toBe(false);
  }
});

/**
 * The monorepo shape, which is where the fail-open direction inverted.
 *
 * `{"name":"x","workspaces":["packages/*"]}` parses cleanly, so detection
 * reported `uncertain: false` and every stack tag `false` — and excluded
 * `review-frontend`, `review-frontend-conventions`, `review-backend` and
 * `code-mobx-store-review` (since removed) from a React monorepo. A root manifest that declares
 * no dependency has not told us the repository has none; it has told us nothing.
 */
test("AC13: a package.json with no dependency block anywhere is uncertain, not `no stack`", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ "/proj/package.json": JSON.stringify({ name: "workspace-root", private: true }) }),
  });
  expect(detected.uncertain).toBe(true);
  for (const tag of STACK_TAGS) {
    expect(detected.tags[tag]).toBe(true);
  }
  expect(detected.reason).toMatch(/declares no dependencies/);
});

test("AC13: an explicitly empty dependency block is uncertain for the same reason", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ "/proj/package.json": JSON.stringify({ dependencies: {}, devDependencies: {} }) }),
  });
  expect(detected.uncertain).toBe(true);
});

test("AC13: a workspace root is uncertain even when it declares its own dependencies", async () => {
  // The common React monorepo: tooling at the root, `react` in `packages/web`.
  // The root manifest is a complete and accurate statement about the root, and
  // says nothing at all about the code the reviewers will read.
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({
      "/proj/package.json": JSON.stringify({
        workspaces: ["packages/*", "apps/*"],
        devDependencies: { typescript: "^5", eslint: "^9" },
      }),
    }),
  });
  expect(detected.uncertain).toBe(true);
  expect(detected.tags.react).toBe(true);
  expect(detected.reason).toMatch(/workspaces/);
  expect(detected.reason).toContain("packages/*");
});

test("AC13: the npm object form of `workspaces` is recognised too", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({
      "/proj/package.json": JSON.stringify({
        workspaces: { packages: ["libs/*"], nohoist: [] },
        dependencies: { zod: "^3" },
      }),
    }),
  });
  expect(detected.uncertain).toBe(true);
  expect(detected.reason).toContain("libs/*");
});

test("AC13: an empty `workspaces` list is not a workspace root", async () => {
  // `"workspaces": []` enumerates no sub-package, so there is nothing unread.
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({
      "/proj/package.json": JSON.stringify({ workspaces: [], dependencies: { zod: "^3" } }),
    }),
  });
  expect(detected.uncertain).toBe(false);
  expect(detected.tags.react).toBe(false);
});

test("AC13: a monorepo root that DOES declare the dependency is still uncertain, never excluded", async () => {
  // Belt and braces on the direction: even the case where the root happens to
  // name `react`, the sub-packages remain unread, so nothing is concluded
  // against them.
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({
      "/proj/package.json": JSON.stringify({ workspaces: ["packages/*"], dependencies: { react: "^18" } }),
    }),
  });
  expect(detected.uncertain).toBe(true);
  expect(scopeReviewerByStack("review-frontend", ["react", "mobx"], detected).include).toBe(true);
});

test("AC13: a missing package.json fails open — uncertain, every tag true", async () => {
  const detected = await detectProjectStack("/proj", { readFile: readFileFrom({}) });
  expect(detected.uncertain).toBe(true);
  for (const tag of STACK_TAGS) {
    expect(detected.tags[tag]).toBe(true);
  }
  expect(detected.reason.length).toBeGreaterThan(0);
});

test("AC13: unparsable JSON fails open", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ "/proj/package.json": "{ not json" }),
  });
  expect(detected.uncertain).toBe(true);
  expect(detected.tags.react).toBe(true);
});

test("AC13: a package.json that is not a JSON object fails open", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ "/proj/package.json": "[1,2,3]" }),
  });
  expect(detected.uncertain).toBe(true);
});

test("AC13: a trailing slash in cwd does not produce a doubled path", async () => {
  const detected = await detectProjectStack("/proj/", {
    readFile: readFileFrom({ "/proj/package.json": JSON.stringify({ dependencies: { react: "^18" } }) }),
  });
  expect(detected.uncertain).toBe(false);
  expect(detected.tags.react).toBe(true);
});

// ---------------------------------------------------------------------------
// Monorepo: the nearest package.json of each scope file joins the root's
// ---------------------------------------------------------------------------

const MONOREPO = {
  "/proj/package.json": JSON.stringify({ devDependencies: { typescript: "^5", eslint: "^9" } }),
  "/proj/apps/web/package.json": JSON.stringify({ dependencies: { react: "^18" }, peerDependencies: { mobx: "^6" } }),
  "/proj/services/api/package.json": JSON.stringify({ dependencies: { "@nestjs/core": "^10" } }),
};

test("monorepo: a scope file under apps/web adds apps/web/package.json to the union", async () => {
  const detected = await detectProjectStack("/proj", { readFile: readFileFrom(MONOREPO), files: ["apps/web/src/deep/Orders.tsx"] });
  expect(detected.uncertain).toBe(false);
  expect(detected.tags.react).toBe(true);
  expect(detected.tags.mobx).toBe(true);
  expect(detected.tags.nestjs).toBe(false);
  expect(detected.reason).toBe("detected from /proj/package.json, /proj/apps/web/package.json (4 declared dependencies)");
  expect(scopeReviewerByStack("review-frontend", ["react", "mobx"], detected).include).toBe(true);
});

test("monorepo: files in two packages read both manifests", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom(MONOREPO),
    files: ["apps/web/src/a.tsx", "services/api/src/orders.controller.ts", "apps/web/src/b.tsx"],
  });
  expect(detected.tags.react).toBe(true);
  expect(detected.tags.nestjs).toBe(true);
  expect(detected.reason).toContain("/proj/services/api/package.json");
});

test("monorepo: a scope of root files only is judged by the root manifest and still excludes", async () => {
  const detected = await detectProjectStack("/proj", { readFile: readFileFrom(MONOREPO), files: ["src/cli.ts", "README.md"] });
  expect(detected.uncertain).toBe(false);
  expect(detected.tags.react).toBe(false);
  expect(detected.reason).toBe("detected from /proj/package.json (2 declared dependencies)");
  const decision = scopeReviewerByStack("review-frontend", ["react", "mobx"], detected);
  expect(decision.include).toBe(false);
  expect(decision.reason).toBe("none of [react, mobx] detected in package.json (detected from /proj/package.json (2 declared dependencies))");
});

test("monorepo: a file outside the root contributes nothing", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ ...MONOREPO, "/other/package.json": JSON.stringify({ dependencies: { react: "^18" } }) }),
    files: ["/other/src/a.tsx", "../other/src/b.tsx"],
  });
  expect(detected.tags.react).toBe(false);
});

test("monorepo: a broken sub-package manifest fails open", async () => {
  const detected = await detectProjectStack("/proj", {
    readFile: readFileFrom({ ...MONOREPO, "/proj/apps/web/package.json": "{ not json" }),
    files: ["apps/web/src/a.tsx"],
  });
  expect(detected.uncertain).toBe(true);
  expect(detected.reason).toContain("/proj/apps/web/package.json");
});

test("monorepo: a workspace root with known scope files is answered by their manifests", async () => {
  const files = { ...MONOREPO, "/proj/package.json": JSON.stringify({ workspaces: ["apps/*"], devDependencies: { typescript: "^5" } }) };
  const withScope = await detectProjectStack("/proj", { readFile: readFileFrom(files), files: ["apps/web/src/a.tsx"] });
  expect(withScope.uncertain).toBe(false);
  expect(withScope.tags.react).toBe(true);
  const withoutScope = await detectProjectStack("/proj", { readFile: readFileFrom(files) });
  expect(withoutScope.uncertain).toBe(true);
});

// ---------------------------------------------------------------------------
// Frontmatter extraction
// ---------------------------------------------------------------------------

test("extractStackRequiresField reads metadata.stack_requires", () => {
  const skillMd = [
    "---",
    "name: review-backend",
    "description: x",
    "metadata:",
    "  author: someone",
    "  version: \"1.0.0\"",
    "  stack_requires: \"nestjs,prisma\"",
    "license: MIT",
    "---",
    "",
    "# body",
  ].join("\n");
  expect(extractStackRequiresField(skillMd)).toBe("nestjs,prisma");
});

test("extractStackRequiresField returns undefined when the field is absent", () => {
  const skillMd = ["---", "name: review-logic", "description: x", "metadata:", "  version: \"1.0.0\"", "---", "", "# body"].join(
    "\n",
  );
  expect(extractStackRequiresField(skillMd)).toBeUndefined();
});

test("extractStackRequiresField returns undefined for a missing/malformed frontmatter block, never throws", () => {
  expect(extractStackRequiresField("# just a heading, no frontmatter")).toBeUndefined();
  expect(extractStackRequiresField("---\nname: broken\n")).toBeUndefined(); // no closing ---
  expect(extractStackRequiresField("")).toBeUndefined();
});

test("parseStackRequires parses a CSV, lowercases, dedupes, and drops unknown tokens", () => {
  expect(parseStackRequires("nestjs,Prisma,nestjs, bogus-tag ")).toEqual(["nestjs", "prisma"]);
  expect(parseStackRequires(undefined)).toEqual([]);
  expect(parseStackRequires("")).toEqual([]);
});

// ---------------------------------------------------------------------------
// Scoping decisions — the asymmetry AC13 requires
// ---------------------------------------------------------------------------

const CERTAIN_NONE: DetectedStack = {
  tags: { nestjs: false, react: false, mobx: false, prisma: false, playwright: false, sql: false, "http-server": false },
  uncertain: false,
  reason: "detected from /proj/package.json (1 declared dependency)",
  matched: [],
};

const CERTAIN_REACT: DetectedStack = {
  tags: { nestjs: false, react: true, mobx: false, prisma: false, playwright: false, sql: false, "http-server": false },
  uncertain: false,
  reason: "detected from /proj/package.json (2 declared dependencies)",
  matched: ["react"],
};

const UNCERTAIN: DetectedStack = {
  tags: { nestjs: true, react: true, mobx: true, prisma: true, playwright: true, sql: true, "http-server": true },
  uncertain: true,
  reason: "package.json not found at /proj/package.json",
  matched: [],
};

test("AC13: a reviewer with no declared requirement is always included (generic reviewer)", () => {
  const decision = scopeReviewerByStack("review-logic", [], CERTAIN_NONE);
  expect(decision.include).toBe(true);
  expect(decision.reason).toMatch(/no stack requirement declared/);
});

test("AC13: uncertain detection always includes a stack-gated reviewer — the failure mode is to include, never to skip", () => {
  const decision = scopeReviewerByStack("review-backend", ["nestjs", "prisma"], UNCERTAIN);
  expect(decision.include).toBe(true);
  expect(decision.reason).toMatch(/uncertain/);
});

test("AC13: a declared requirement that is detected present is included", () => {
  const decision = scopeReviewerByStack("review-frontend", ["react", "mobx"], CERTAIN_REACT);
  expect(decision.include).toBe(true);
  expect(decision.reason).toMatch(/react/);
});

test("AC13: the ONLY case that excludes — clean detection, none of the declared tags present", () => {
  const decision = scopeReviewerByStack("review-frontend", ["react", "mobx"], CERTAIN_NONE);
  expect(decision.include).toBe(false);
  expect(decision.reason).toMatch(/none of \[react, mobx\] detected/);
});

test("renderStackScopingMarkdown lists every decision and names exclusions explicitly", () => {
  const markdown = renderStackScopingMarkdown(CERTAIN_NONE, [
    scopeReviewerByStack("review-logic", [], CERTAIN_NONE),
    scopeReviewerByStack("review-frontend", ["react", "mobx"], CERTAIN_NONE),
  ]);
  expect(markdown).toContain("## Stack scoping");
  expect(markdown).toContain("review-logic");
  expect(markdown).toContain("review-frontend");
  expect(markdown).toContain("Excluded (never run this round): review-frontend");
});

test("renderStackScopingMarkdown says explicitly when nothing was excluded", () => {
  const markdown = renderStackScopingMarkdown(CERTAIN_REACT, [scopeReviewerByStack("review-frontend", ["react"], CERTAIN_REACT)]);
  expect(markdown).toContain("No reviewer was excluded by stack scoping.");
});

test("renderStackScopingMarkdown shows a control character or a line break of a value as an escape", () => {
  const decision = { ...scopeReviewerByStack("review-frontend", ["react"], CERTAIN_REACT), reviewer: "review-x\u001b[2K", reason: "why\nFORGED" };
  expect(renderStackScopingMarkdown(CERTAIN_REACT, [decision])).toContain("| review-x\\x1b[2K | react | yes | why\\x0aFORGED |");
});

test("renderStackScopingMarkdown on uncertain detection says so and never claims a tag list", () => {
  const markdown = renderStackScopingMarkdown(UNCERTAIN, [scopeReviewerByStack("review-backend", ["nestjs"], UNCERTAIN)]);
  expect(markdown).toContain("uncertain");
  expect(markdown).toContain("Every stack-gated reviewer is included");
});

// ---------------------------------------------------------------------------
// Round-1 finding T-004(b): the eight stack-specific bundled CORE RULES
// (as opposed to bundled SKILLs, which `extractStackRequiresField` above
// already covers via `metadata.stack_requires`) declare `stack_requires` as
// a TOP-LEVEL frontmatter key, e.g. `stack_requires: "nestjs"` — not nested
// under a `metadata:` key the way a SKILL.md does. `extractStackRequiresField`
// only recognises the nested `metadata.stack_requires` shape (it requires a
// line indented under a `metadata:` top-level key), so it returns
// `undefined` for every one of these rule files; reusing it here would
// silently test nothing. `extractRuleTopLevelStackRequires` below is a
// small rule-frontmatter-shaped counterpart, written for this test only —
// no such extractor existed for rule files anywhere in the codebase at the
// time this test was added. `parseStackRequires` itself (the part that
// turns a raw CSV string into `StackTag[]`) is the same exported function
// SKILL.md parsing uses; only the frontmatter shape it is fed differs.
// ---------------------------------------------------------------------------

const BUNDLED_CORE_RULES_DIR = new URL("../gdskills/bundled/rules/core/", import.meta.url);

/**
 * Extract a TOP-LEVEL `stack_requires:` frontmatter value from a bundled
 * rule's raw `.mdc` content (e.g. `src/gdskills/bundled/rules/core/nestjs-dto.mdc`).
 * Unlike `extractStackRequiresField` (SKILL.md shape: nested under
 * `metadata:`), a rule's `stack_requires` sits at the top level of the
 * frontmatter block, alongside `description`/`alwaysApply`/`globs`.
 */
function extractRuleTopLevelStackRequires(mdcContent: string): string | undefined {
  if (!mdcContent.startsWith("---")) {
    return undefined;
  }
  const end = mdcContent.indexOf("\n---", 3);
  if (end === -1) {
    return undefined;
  }
  const frontmatterLines = mdcContent.slice(3, end).split("\n");
  for (const line of frontmatterLines) {
    const match = /^stack_requires:\s*(.+)$/.exec(line);
    if (match?.[1] !== undefined) {
      const raw = match[1].trim();
      return raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
    }
  }
  return undefined;
}

// Every bundled core rule this dispatch names as stack-specific, and the
// exact tag set it must declare and parse to. A missing or misspelled tag
// (e.g. "moxb" instead of "mobx", or an unrecognised STACK_TAGS token) means
// `parseStackRequires` silently drops it — the resulting array would come
// back shorter than expected, which is exactly what these assertions pin.
// ADR-0001 P4: the stack-specific ones ship in their pack, `<pack>/rules/<name>`.
const EXPECTED_STACK_RULE_TAGS: Record<string, StackTag[]> = {
  "../../stacks/mobx/rules/mobx-store-template.mdc": ["mobx"],
  "../../stacks/react/rules/code-style-patterns.mdc": ["react", "mobx"],
  "frontend-assistant.mdc": ["react", "mobx"],
  "../../stacks/nestjs/rules/nestjs-dto.mdc": ["nestjs"],
  "../../stacks/storybook/rules/storybook-guidelines.mdc": ["react"],
  "../../stacks/playwright/rules/playwright-testing.mdc": ["playwright"],
  "database-patterns.mdc": ["sql"],
  "api-contracts.mdc": ["http-server"],
};

for (const [fileName, expectedTags] of Object.entries(EXPECTED_STACK_RULE_TAGS)) {
  test(`bundled rule ${fileName} declares stack_requires that parses to ${JSON.stringify(expectedTags)}`, async () => {
    const content = await Bun.file(new URL(fileName, BUNDLED_CORE_RULES_DIR)).text();
    const rawField = extractRuleTopLevelStackRequires(content);
    expect(rawField).toBeDefined();
    const parsed = parseStackRequires(rawField);
    expect(parsed).toEqual(expectedTags);
    // Every parsed tag must also be a currently-known STACK_TAGS member —
    // parseStackRequires already drops unknown tokens, so this doubles as a
    // guard that nothing here silently shrank below what's expected above.
    for (const tag of parsed) {
      expect(STACK_TAGS).toContain(tag);
    }
  });
}

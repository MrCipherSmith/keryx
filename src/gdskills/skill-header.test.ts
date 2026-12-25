import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { skillsCommand } from "../commands/skills";
import { collectReviewers } from "../review/reviewers";
import { exportPluginSkill } from "./export-plugin";
import { updateProjectSkills } from "./import-skills";
import { applyLearningProposal, type LearningProposal } from "./learn";
import {
  importedBody,
  importHeaderValue,
  installedHashOf,
  replaceImportHeaderValue,
  stampImportHeader,
  stripImportHeader,
  withInstalledHash,
  withLastVerified,
} from "./project-skills";
import { verifyProjectSkill } from "./verify";

// The header of a SKILL.md: what each command reads from it, and that what
// `keryx skills verify` writes there changes none of those answers.
const PKG = ".metaproject/project-skills/review/review-house";
const LABELS = ["Origin", "Origin Hash", "Imported At", "Installed Hash", "Version", "Target", "Module", "Status"] as const;
type Values = Partial<Record<(typeof LABELS)[number], string>>;

const start = process.cwd();
let root: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-skill-header-"));
  await put("source.md", "---\nname: review-house\n---\n# House\n\nnew body\n");
  const entry = { kind: "skill", module: "review", name: "review-house", target: "registered", path: PKG, version: "9.9.9", status: "active" };
  await put(".metaproject/metaproject.json", JSON.stringify({ modules: { gdskills: { projectSkillRegistry: [entry] } } }));
  await put(`${PKG}/skill-changelog.md`, "# Changelog\n");
});

afterEach(async () => {
  process.chdir(start);
  await rm(root, { recursive: true, force: true });
});

async function put(relative: string, content: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
  await writeFile(path.join(root, relative), content);
}

const installed = (): Promise<string> => readFile(path.join(root, PKG, "SKILL.md"), "utf8");

async function inspect(): Promise<{ version?: string; status?: string }> {
  const printed: string[] = [];
  const spy = spyOn(console, "log").mockImplementation((text: unknown) => void printed.push(String(text)));
  process.chdir(root);
  try {
    await skillsCommand(["inspect", "review/review-house", "--json"]);
  } finally {
    spy.mockRestore();
    process.chdir(start);
  }
  return JSON.parse(printed.join("\n"));
}

/** Every answer a command gives from the header, `Last Verified` left out. */
async function answers() {
  const content = await installed();
  const { version, status } = await inspect();
  const [row] = (await updateProjectSkills({ projectRoot: root, skill: "review/review-house", dryRun: true })).imported;
  const reviewer = (await collectReviewers(root)).project[0];
  const report = await verifyProjectSkill(root, { input: "review/review-house", dryRun: true });
  return {
    header: Object.fromEntries(
      LABELS.flatMap((label) => {
        const value = importHeaderValue(content, label);
        return value === undefined ? [] : [[label, value]];
      }),
    ),
    installedHash: installedHashOf(content),
    inspect: { version, status },
    update: { status: row?.status, origin: row?.origin },
    reviewer: { origin: reviewer?.origin, copyState: reviewer?.copyState },
    verify: {
      target: report.target,
      module: report.module,
      signals: report.signals
        .filter(({ name }) => name === "metadata:version" || name === "metadata:target")
        .map(({ status: signal, message }) => [signal, message]),
    },
  };
}

const AUTHOR = "---\nname: review-house\ndescription: d\nmetadata:\n  category: review\nOrigin: frontmatter.md\nStatus: frontmatter\n---\n";
const ORIGIN = "Origin: source.md\nOrigin Hash: sha256:x\nImported At: 2026-01-01T00:00:00Z\n";
const SCAFFOLD = "Version: 1.2.3\nTarget: house\nModule: review\nStatus: active\nLast Verified: never\n";
const FULL = `Version: 1.2.3\nTarget: house\nModule: review\n${ORIGIN}Installed Hash: sha256:y\nStatus: active\nLast Verified: never\n`;
const REPORT = "\n## Report\n\nStatus: <status>\nLast Verified: <date>\n";
const origins: Values = { Origin: "source.md", "Origin Hash": "sha256:x", "Imported At": "2026-01-01T00:00:00Z" };
const scaffold: Values = { Version: "1.2.3", Target: "house", Module: "review", Status: "active" };

const SHAPES: [string, string, Values][] = [
  ["a full header after the frontmatter", `${AUTHOR}${FULL}\n# House\n${REPORT}`, { ...origins, ...scaffold, "Installed Hash": "sha256:y" }],
  ["origin lines after it, the rest under the title", `${AUTHOR}${ORIGIN}\n# House\n\n${SCAFFOLD}${REPORT}`, { ...origins, ...scaffold }],
  ["a scaffold's header under the title", `${AUTHOR}\n# House\n\n${SCAFFOLD}${REPORT}`, scaffold],
  ["origin lines after a blank line", `${AUTHOR}\n${ORIGIN}\n# House\n${REPORT}`, { ...origins, Status: "<status>" }],
  ["origin lines by hand under the title", `${AUTHOR}\n# House\n\n${ORIGIN}\nbody\n`, origins],
  ["Version only below the first section", `${AUTHOR}\n# House\n\n## About\n\nVersion: 4.0.0\n`, { Version: "4.0.0" }],
  ["no frontmatter, the header under the title", `# House\n\n${FULL}\nbody\n`, { ...origins, ...scaffold }],
  ["no frontmatter, the header at the top", `${FULL}\n# House\n`, { ...origins, ...scaffold, "Installed Hash": "sha256:y" }],
  ["no frontmatter, the labels in a section", `# House\n\nbody\n\n## Metadata\n\n${SCAFFOLD}\n## Rules\n\nbody\n`, scaffold],
  ["no frontmatter, the labels in a section without Last Verified", "# House\n\n## Metadata\n\nVersion: 1.2.3\nStatus: active\n\n## Rules\n", { Version: "1.2.3", Status: "active" }],
  ["Last Verified above the other labels under the title", `${AUTHOR}\n# House\n\nLast Verified: never\nVersion: 1.2.3\nTarget: house\n${REPORT}`, { Version: "1.2.3", Target: "house", Status: "<status>" }],
  ["the same without frontmatter", "# House\n\nLast Verified: never\n\nVersion: 1.2.3\n", { Version: "1.2.3" }],
  ["no header", `${AUTHOR}\n# House\n\nbody\n`, {}],
  ["a lone Last Verified of an earlier verify", `${AUTHOR}Last Verified: 2026-01-02T00:00:00Z\n\n# House\n\n${ORIGIN}\n${SCAFFOLD}`, { ...origins, ...scaffold }],
];

const crlf = (text: string): string => text.replaceAll("\n", "\r\n");
const ENCODINGS: [string, (text: string) => string][] = [
  ["LF", (text) => text],
  ["CRLF", crlf],
  ["a BOM", (text) => `\ufeff${text}`],
  ["a BOM and CRLF", (text) => `\ufeff${crlf(text)}`],
];

test.each(SHAPES.flatMap(([shape, text, values]) => ENCODINGS.map(([name, encode]) => [`${shape}, ${name}`, encode(text), values] as const)))(
  "verify changes the answer to no later question: %s",
  async (_label, content, values) => {
    await put(`${PKG}/SKILL.md`, content);
    const before = await answers();
    expect(before).toMatchObject({
      header: values,
      // Without one in the file, inspect shows what the registry has.
      inspect: { version: values.Version ?? "9.9.9", status: values.Status ?? "active" },
      update: values.Origin === undefined ? { status: "skipped", origin: "" } : { status: "would-overwrite", origin: "source.md" },
      reviewer: { origin: values.Origin },
      verify: { target: values.Target ?? "registered", module: "review" },
    });
    expect(Object.keys(before.header).sort()).toEqual(Object.keys(values).sort());
    expect(before.verify.signals.map(([signal]) => signal)).toEqual([values.Version === undefined ? "fail" : "pass", "pass"]);

    for (const _run of [1, 2]) {
      const { verifiedAt } = await verifyProjectSkill(root, { input: "review/review-house" });
      expect(await answers()).toEqual(before);
      expect(importHeaderValue(await installed(), "Last Verified")).toBe(verifiedAt);
    }
  },
);

describe("the reading order", () => {
  test("in a skill an import stamped, a section is the author's text and a line above it is not", () => {
    const text = `${AUTHOR}${ORIGIN}\n# House\n\nModule: above\n\n## Report\n\nVersion: <version>\nTarget: <path>\n`;
    expect(LABELS.slice(4, 7).map((label) => importHeaderValue(text, label))).toEqual([undefined, undefined, "above"]);
    expect(importHeaderValue(`${AUTHOR}${ORIGIN}## Report\nVersion: <version>\n`, "Version")).toBeUndefined();
  });

  test("the header wins over the text, and a label with no value counts as absent", () => {
    expect(importHeaderValue(`${AUTHOR}Origin: top.md\n\n# House\n\nOrigin: body.md\n`, "Origin")).toBe("top.md");
    expect(importHeaderValue(`${AUTHOR}Origin: \nStatus: active\n\n# House\n\nOrigin: body.md\n`, "Origin")).toBe("body.md");
  });
});

test("a label with nothing after its colon ends the header, so it stays in the text that is hashed", () => {
  expect(stripImportHeader(`${AUTHOR}Version: 1.0.0\nStatus:\nModule: x\n`)).toBe(`${AUTHOR}Status:\nModule: x\n`);
});

test("a value is read without the spaces around it, a hash without what follows it", () => {
  const text = `${AUTHOR}Version: \t 1.0.0 \t\r\nInstalled Hash: sha256:y edited\r\n`;
  expect(importHeaderValue(text, "Version")).toBe("1.0.0");
  expect(installedHashOf(text)).toBe("sha256:y");
});

test("a header is stamped on its own line after a closing fence that ends the file", () => {
  expect(stampImportHeader("---\nname: x\n---", "Status: active\n")).toBe("---\nname: x\n---\nStatus: active\n");
});

describe("where Last Verified is written", () => {
  const line = "Last Verified: now";
  const section = "\n# House\n\n## Report\n\nVersion: <version>\nStatus: <status>\n";
  test.each([
    ["a closing fence that ends the file", AUTHOR.trimEnd(), `${AUTHOR}${line}\n`],
    ["a header that ends the file", `${AUTHOR}Version: 1.0.0`, `${AUTHOR}Version: 1.0.0\n${line}\n`],
    ["a Last Verified that ends the file", `${AUTHOR}Last Verified: never`, `${AUTHOR}${line}`],
    ["neither frontmatter nor a header", "# House\n\nbody\n", "# House\n\nbody\n"],
    ["no frontmatter, a label in a section", "# House\n\n## About\n\nStatus: active\n\nbody\n", `# House\n\n## About\n\nStatus: active\n${line}\n\nbody\n`],
    ["no frontmatter, the labels in two sections", "# House\n\n## A\n\nStatus: active\n\n## B\n\nLast Verified: never\n", `# House\n\n## A\n\nStatus: active\n\n## B\n\n${line}\n`],
    ["labels only in a section", `${AUTHOR}${section}`, `${AUTHOR}${line}\n${section}`],
    ["the author's own line above the sections", `${AUTHOR}\n# House\n\nLast Verified: by hand\n`, `${AUTHOR}${line}\n\n# House\n\nLast Verified: by hand\n`],
  ])("%s", (_label, before, after) => {
    expect(withLastVerified(before, "now")).toBe(after);
    expect(withLastVerified(`\ufeff${crlf(before)}`, "now")).toBe(`\ufeff${crlf(after)}`);
  });
});

describe("the other users of Version", () => {
  const skill = `---\nname: review-house\nVersion: 7.0.0\n---\n${ORIGIN}\n# House\n\nVersion: 1.2.3\nTarget: house\n`;

  test("a learned lesson bumps the version that is read, after a verify too, and touches no other", async () => {
    await put(`${PKG}/SKILL.md`, crlf(skill));
    await verifyProjectSkill(root, { input: "review/review-house" });
    const before = await installed();
    const proposal: LearningProposal = {
      schemaVersion: 1,
      proposalId: "p",
      sourceType: "test",
      sourcePath: "report.md",
      skill: { module: "review", name: "review-house", path: PKG, target: "house" },
      confidence: "high",
      lessons: ["Prefer atomic writes."],
      suggestedSections: ["Testing Rules"],
      proposalPath: "p.json",
      createdAt: "2026-01-01T00:00:00Z",
      dryRun: false,
    };
    await put("p.json", JSON.stringify(proposal));
    expect(await applyLearningProposal(root, "p.json")).toMatchObject({ previousVersion: "1.2.3", nextVersion: "1.2.4" });
    expect(await installed()).toStartWith(before.replace("1.2.3", "1.2.4").trimEnd());
  });

  test("a text without the label is left as it is", () => {
    expect(replaceImportHeaderValue("# House\n", "Version", "2.0.0")).toBe("# House\n");
  });

  async function exported(content: string): Promise<{ version: string; description: string }> {
    await put(`${PKG}/SKILL.md`, content);
    const outputRoot = path.join(root, "out");
    await exportPluginSkill({ packageRoot: path.join(root, PKG), module: "review", name: "review-house", projectRoot: root, outputRoot });
    return JSON.parse(await readFile(path.join(outputRoot, ".claude-plugin/plugin.json"), "utf8"));
  }

  test("a plugin export carries the version of the header, and the default without one", async () => {
    expect((await exported(skill)).version).toBe("1.2.3");
    expect((await exported("---\nname: x\nVersion: 7.0.0\n---\n# House\n")).version).toBe("0.1.0");
  });

  test.each([
    ["the frontmatter's own", `${AUTHOR}${FULL}\n# House\n\nbody\n`, "d"],
    ["without one, the first line of text", `---\nname: x\n---\n${ORIGIN}\n# House\n\n${SCAFFOLD}\nbody\n`, "body"],
    ["the same in a file without frontmatter", `# House\n\nType: x\n${FULL}\nbody\n`, "body"],
    ["a file with neither", "# House\n", "Metaproject project skill: House"],
  ])("a plugin export describes the skill by %s", async (_label, content, description) => {
    for (const [, encode] of ENCODINGS) expect((await exported(encode(content))).description).toBe(description);
  });
});

test("Installed Hash is written once, after Origin Hash; a carriage return alone starts no line", () => {
  const recorded = withInstalledHash(`${AUTHOR}Origin Hash: sha256:x\nInstalled Hash: a\nInstalled Hash: b\nStatus: active\n\n# House\n`);
  expect(recorded).toMatch(/---\nOrigin Hash: sha256:x\nInstalled Hash: sha256:[0-9a-f]{64}\nStatus: active\n\n# House\n$/);
  // No whole line to put it after.
  expect(withInstalledHash(`${AUTHOR}Origin Hash: sha256:x`)).toBe(`${AUTHOR}Origin Hash: sha256:x`);
  const crafted = "Status: x\rInstalled Hash: y\n# House\n";
  expect(withInstalledHash(crafted)).toBe(crafted);
});

describe("no header function takes more than linear time on a crafted file", () => {
  const filled = (line: string): string => line.repeat(Math.ceil(640_000 / line.length));
  const crafted = [
    filled("Installed Hash:\r"),
    `Status: x${filled("\rInstalled Hash:")}`,
    `Status: x${filled("\rOrigin Hash:")}`,
    filled("Installed Hash: x\n"),
    filled("Origin Hash: x\n"),
    filled("Version: \n"),
    `Version:${filled(" ")}\r`,
    `---\n${filled("---x\n")}`,
    `# x\n${filled("\n##")}`,
  ];
  test.each<[string, (text: string) => unknown]>([
    ["importHeaderValue", (text) => LABELS.map((label) => importHeaderValue(text, label))],
    ["replaceImportHeaderValue", (text) => replaceImportHeaderValue(text, "Version", "1")],
    ["installedHashOf", installedHashOf],
    ["withLastVerified", (text) => withLastVerified(text, "now")],
    ["withInstalledHash", withInstalledHash],
    ["stampImportHeader", (text) => stampImportHeader(text, "Status: active\n")],
    ["stripImportHeader", stripImportHeader],
    ["importedBody", importedBody],
  ])("%s", (_name, call) => {
    for (const text of crafted) {
      const began = performance.now();
      call(text);
      // The quadratic form took over four seconds, this one takes milliseconds.
      expect(performance.now() - began).toBeLessThan(1_500);
    }
  });
});

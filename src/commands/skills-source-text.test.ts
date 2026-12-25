import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { importProjectRules } from "../gdskills/import-rules";
import { reviewCommand } from "./review";
import { skillsCommand } from "./skills";

// Skills and rules come from somebody else. What a command prints of them must
// not act on the terminal, and a command it prints for copying must not run
// what a name holds.
const EVIL = "\u001b[2K\u202e";
const SHOWN = "\\x1b[2K\\u202e";
const start = process.cwd();
const startExitCode = process.exitCode;

let base: string;
let project: string;
let printed: string[];
let spies: { mockRestore(): void }[];

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "keryx-source-text-"));
  project = path.join(base, "project");
  const skill = { kind: "skill", module: "review", name: "review-house", target: `house${EVIL}`, path: ".metaproject/project-skills/review/review-house", version: "1", status: "active" };
  await put(project, ".metaproject/metaproject.json", JSON.stringify({ modules: { gdskills: { projectSkillRegistry: [skill] } } }));
  await put(
    project,
    `${skill.path}/SKILL.md`,
    `---\nname: review-house\ndescription: house${EVIL}\nmetadata:\n  paths: src/${EVIL}/**\nStatus: from-frontmatter\n---\nVersion: 1${EVIL}\nTarget: house${EVIL}\nOrigin: s3cret-value@example.invalid:a.git${EVIL}\nOrigin Hash: sha256:x\nStatus: active${EVIL}\n\n# House\n`,
  );
  process.chdir(project);
  printed = [];
  const keep = (...parts: unknown[]): void => void printed.push(parts.join(" "));
  spies = [spyOn(console, "log").mockImplementation(keep), spyOn(console, "error").mockImplementation(keep)];
});

afterEach(async () => {
  for (const spy of spies) spy.mockRestore();
  process.chdir(start);
  process.exitCode = startExitCode ?? 0;
  await rm(base, { recursive: true, force: true });
});

async function put(root: string, relative: string, content: string): Promise<void> {
  await mkdir(path.dirname(path.join(root, relative)), { recursive: true });
  await writeFile(path.join(root, relative), content);
}

function expectShown(): string {
  const text = printed.join("\n");
  expect(text).toContain(SHOWN);
  // eslint-disable-next-line no-control-regex -- control characters are what must be absent.
  expect(text).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u202e]/);
  return text;
}

test.each([
  ["skills", ["inspect", "review/review-house"]],
  ["skills", ["list"]],
  ["skills", ["route", "house"]],
  ["skills", ["verify", "review/review-house", "--dry-run"]],
  ["review", ["reviewers"]],
])("keryx %s %p prints values of a SKILL.md with control characters made visible", async (area, args) => {
  await (area === "skills" ? skillsCommand(args) : reviewCommand(args));
  expect(expectShown()).not.toContain("s3cret-value");
});

test("inspect reads the header, not the frontmatter, and --json prints it as data", async () => {
  await skillsCommand(["inspect", "review/review-house", "--json"]);
  expect(JSON.parse(printed.join("\n"))).toMatchObject({ status: `active${EVIL}`, version: `1${EVIL}` });
});

test("resolve-context prints rule names and warnings with control characters made visible", async () => {
  await put(project, `.metaproject/rules/project/a${EVIL}.mdc`, "---\nalwaysApply: true\n---\n# a\n");
  const rules = path.join(base, "rules");
  await put(rules, `b${EVIL}.mdc`, "---\nalwaysApply: true\n---\n# b\n");
  await importProjectRules({ projectRoot: project, from: rules, link: true });
  await put(rules, `b${EVIL}.mdc`, "changed\n");
  await skillsCommand(["resolve-context", "--files", "src/a.ts", "--for", "implement"]);
  const text = expectShown();
  expect(text).toContain(`a${SHOWN}.mdc`);
  expect(text).toMatch(/^warning: .*b\\x1b/m);
});

const review = (name: string): string => `---\nname: ${name}\nmetadata:\n  category: review\n---\n# x\n`;

test.each([
  ["skills", ["import"]],
  ["review", ["import"]],
])("keryx %s import refuses a tree with an example no name of the source can run", async (area, args) => {
  const tree = path.join(base, "tree");
  for (const name of ["a'$(touch x)'", `b${EVIL}`]) await put(tree, `skills/${name}/SKILL.md`, review("review-x"));
  await (area === "skills" ? skillsCommand : reviewCommand)([...args, "--from", tree]);
  const example = expectShown().split("Example:")[1] ?? "";
  expect(example).toContain("--only '<name>'");
  expect(example).not.toContain("touch");
});

test("a package directory with no name of its own is refused with its name made visible", async () => {
  await put(base, "tree/skills/_\n\u001b\u202e/SKILL.md", review("review-x"));
  await skillsCommand(["import", "--from", path.join(base, "tree")]);
  expect(printed.join("\n")).toContain("package directory _\\x0a\\x1b\\u202e has no letter or digit");
});

test("update --rules lists the imported refs with control characters made visible", async () => {
  await put(base, `rules/b\n${EVIL}.mdc`, "# b\n");
  await importProjectRules({ projectRoot: project, from: path.join(base, "rules") });
  await skillsCommand(["update", "--rules", "no-such.mdc"]);
  expect(expectShown()).toContain(`Imported: b\\x0a${SHOWN}.mdc`);
});

test("a destination outside the project is refused with its name on one line", async () => {
  const from = path.join(base, "tree/skills/review-x");
  await put(from, "SKILL.md", review("review-x"));
  await put(from, `templates/a\n${EVIL}.md`, "x\n");
  await put(project, ".metaproject/project-skills/review/review-x/SKILL.md", "x\n");
  await symlink(base, path.join(project, ".metaproject/project-skills/review/review-x/templates"));
  await skillsCommand(["import", "--from", from]);
  expect(expectShown()).toContain(`a\\x0a${SHOWN}.md`);
});

test.each([
  ["skills", ["verify", `review/no${EVIL}`]],
  ["review", ["import", "--from", `/no${EVIL}`]],
])("a failure of keryx %s %p names its input with control characters made visible", async (area, args) => {
  await (area === "skills" ? skillsCommand : reviewCommand)(args);
  expect(expectShown()).toContain(`no${SHOWN}`);
});

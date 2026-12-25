import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

// Text on its way to the terminal goes through src/lib/terminal-print.ts. This
// test reads the sources of `keryx skills`, `keryx learn` and `keryx review` and
// refuses a direct print, unless what it prints is a literal or one whole
// `JSON.stringify`. It says nothing about which printer was chosen, about a
// module outside these files, or about the values: terminal-output-guard.test.ts
// runs the commands on hostile ones.

const ROOT = path.join(import.meta.dir, "..", "..");
const OLDER = "older than this branch, not converted";

/** Files that may print on their own, each with its reason. A file that no longer needs its entry fails the test. */
const EXEMPT: Readonly<Record<string, string>> = {
  "src/commands/review-accounts.ts": OLDER,
  "src/commands/review-advance.ts": OLDER,
  "src/commands/review-agents.ts": OLDER,
  "src/commands/review-agents-serve.ts": OLDER,
  "src/commands/review-board.ts": OLDER,
  "src/commands/review-bot.ts": OLDER,
  "src/commands/review-catch-up.ts": OLDER,
  "src/commands/review-checkouts.ts": OLDER,
  "src/commands/review-desk-publish.ts": OLDER,
  "src/commands/review-desk-run.ts": OLDER,
  "src/commands/review-doctor.ts": OLDER,
  "src/commands/review-jev-contract.ts": OLDER,
  "src/commands/review-jev-docs.ts": OLDER,
  "src/commands/review-jev-edit-guard.ts": OLDER,
  "src/commands/review-jev-profile.ts": OLDER,
  "src/commands/review-jev-risk.ts": OLDER,
  "src/commands/review-jev-scenarios.ts": OLDER,
  "src/commands/review-jev-triage.ts": OLDER,
  "src/commands/review-layers.ts": OLDER,
  "src/commands/review-pr-context.ts": OLDER,
  "src/commands/review-reviews.ts": OLDER,
  "src/commands/review-rules.ts": OLDER,
  "src/commands/review-run.ts": OLDER,
  "src/commands/review-session-context.ts": OLDER,
  "src/commands/review-state.ts": OLDER,
  "src/commands/review-watch.ts": OLDER,
};

const PRINTS = new Set(["log", "error", "warn", "info", "debug"]);
/** `process.stdout` and `process.stderr` may be asked about; writing and handing them on is a print. */
const STREAM_FACTS = new Set(["isTTY", "columns", "rows"]);
/** The printers of src/lib/ui.ts, which escape nothing. */
const UI_PRINTERS = new Set(["banner", "heading", "statusLine", "nextSteps", "note", "helpTitle", "helpUsage", "helpOptions"]);

const isLiteral = (node: ts.Node): boolean => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
const isNamed = (node: ts.Node, name: string): boolean => ts.isIdentifier(node) && node.text === name;

function isWholeJson(node: ts.Node): boolean {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && isNamed(node.expression.expression, "JSON") && node.expression.name.text === "stringify";
}

function harmless(call: ts.CallExpression): boolean {
  const [first] = call.arguments;
  return call.arguments.every(isLiteral) || (call.arguments.length === 1 && first !== undefined && isWholeJson(first));
}

/** `line: source` of every print in `text` that does not go through terminal-print. */
function directPrints(text: string, fileName = "sample.ts"): string[] {
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true);
  const uiPrinters = new Set<string>();
  const found: string[] = [];
  const report = (node: ts.Node): void => {
    const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
    found.push(`${line}: ${node.getText().replace(/\s+/g, " ").slice(0, 100)}`);
  };
  /** The function `node` names is called with harmless arguments; anything else about it is reported. */
  const judge = (node: ts.Expression): void => {
    const call = node.parent;
    if (!ts.isCallExpression(call) || call.expression !== node) report(node);
    else if (!harmless(call)) report(call);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const from = node.moduleSpecifier.text;
      if (/^(node:)?readline(\/promises)?$/.test(from) || /\/lib\/prompt$/.test(from)) report(node);
      if (/\/lib\/ui$/.test(from) && node.importClause?.namedBindings !== undefined) {
        if (ts.isNamespaceImport(node.importClause.namedBindings)) report(node);
        else for (const name of node.importClause.namedBindings.elements) if (UI_PRINTERS.has((name.propertyName ?? name.name).text)) uiPrinters.add(name.name.text);
      }
      return;
    }
    if (ts.isIdentifier(node) && node.text === "console" && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
      const access = node.parent;
      if (!ts.isPropertyAccessExpression(access)) report(access);
      else if (PRINTS.has(access.name.text)) judge(access);
    } else if (ts.isPropertyAccessExpression(node) && isNamed(node.expression, "process") && (node.name.text === "stdout" || node.name.text === "stderr")) {
      const use = node.parent;
      if (ts.isPropertyAccessExpression(use) && use.expression === node) {
        if (use.name.text === "write") judge(use);
        else if (!STREAM_FACTS.has(use.name.text)) report(use);
      } else if (!(ts.isCallExpression(use) && isNamed(use.expression, "askInTerminal"))) report(use);
    } else if (ts.isVariableDeclaration(node) && node.initializer !== undefined && isNamed(node.initializer, "process")) {
      report(node);
    } else if (ts.isPropertyAccessExpression(node) && node.name.text === "question" && ts.isCallExpression(node.parent) && node.parent.expression === node) {
      report(node.parent);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && /readline/.test(node.arguments[0]?.getText() ?? "")) {
      report(node);
    } else if (ts.isIdentifier(node) && uiPrinters.has(node.text) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node) && !ts.isPropertyAssignment(node.parent)) {
      judge(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The sources that print for `keryx skills`, `keryx learn` and `keryx review`. The bundled skills are content, not code of keryx. */
function guardedFiles(): string[] {
  const commands = readdirSync(path.join(ROOT, "src/commands")).filter((name) => /^(skills|learn|review)[\w.-]*\.ts$/.test(name));
  const gdskills = readdirSync(path.join(ROOT, "src/gdskills"), { recursive: true, encoding: "utf8" })
    .map((name) => name.split(path.sep).join("/"))
    .filter((name) => name.endsWith(".ts") && !name.startsWith("bundled/"));
  // The store of `keryx learn` warns on its own.
  const learning = readdirSync(path.join(ROOT, "src/learning"), { recursive: true, encoding: "utf8" })
    .map((name) => name.split(path.sep).join("/"))
    .filter((name) => name.endsWith(".ts"));
  return [
    ...commands.map((name) => `src/commands/${name}`),
    ...gdskills.map((name) => `src/gdskills/${name}`),
    ...learning.map((name) => `src/learning/${name}`),
  ].filter((name) => !/\.(test|test-helpers)\.ts$/.test(name)).sort();
}

const printsOf = (file: string): string[] => directPrints(readFileSync(path.join(ROOT, file), "utf8"), file);

test("no file of keryx skills, learn or review prints past src/lib/terminal-print.ts, the exempt ones apart", () => {
  const files = guardedFiles();
  expect(files).toContain("src/commands/skills.ts");
  expect(files).toContain("src/commands/learn-probe.ts");
  expect(files).toContain("src/commands/review.ts");
  expect(files).toContain("src/gdskills/remove-skill.ts");
  expect(files).toContain("src/learning/store.ts");
  const offenders = files.filter((file) => !Object.hasOwn(EXEMPT, file)).flatMap((file) => printsOf(file).map((print) => `${file}:${print}`));
  expect(offenders).toEqual([]);
});

test("every exemption is still needed, has a reason, and none covers keryx skills or keryx learn", () => {
  const files = new Set(guardedFiles());
  expect(Object.keys(EXEMPT).filter((file) => !files.has(file) || printsOf(file).length === 0)).toEqual([]);
  expect(Object.values(EXEMPT).filter((reason) => reason.trim() === "")).toEqual([]);
  expect(Object.keys(EXEMPT).filter((file) => !/^src\/commands\/review[\w.-]*\.ts$/.test(file))).toEqual([]);
});

test.each([
  ["a value", "console.log(value);"],
  ["a template with a hole", "console.error(`note: ${value}`);"],
  ["a constant, which may hold anything", "console.log(USAGE);"],
  ["console.warn", "console.warn(value);"],
  ["console.info", "console.info(value);"],
  ["a second argument", 'console.log("note:", value);'],
  ["a ternary of JSON and text", "console.log(json ? JSON.stringify(value) : text);"],
  ["text around JSON", "console.log(`x ${JSON.stringify(value)}`);"],
  ["an escape of its own", "console.log(terminalSafe(value).text);"],
  ["process.stdout.write", "process.stdout.write(value);"],
  ["process.stderr.write", "process.stderr.write(`${value}`);"],
  ["a handed-on stream", "createInterface({ output: process.stdout });"],
  ["a question", "await rl.question(value);"],
  ["a literal question, whose answer line belongs to the helper too", 'await rl.question("ok? ");'],
  ["readline", 'import { createInterface } from "node:readline/promises";'],
  ["a readline loaded late", 'await import("node:readline/promises");'],
  ["a local wrapper", "const out = (line: string): void => console.log(line);"],
  ["the function as a default", "const out = deps.stdout ?? console.log;"],
  ["an alias", "const { log } = console;"],
  ["an alias of the object", "const c = console;"],
  ["an element access", 'console["log"](value);'],
  ["an alias of the stream", "const { stdout } = process;"],
  ["a printer of ui.ts", 'import { note } from "../lib/ui"; note(value);'],
  ["a renamed printer of ui.ts", 'import { note as say } from "../lib/ui"; say(value);'],
])("the source guard refuses %s", (_name, text) => {
  expect(directPrints(text)).not.toEqual([]);
});

test.each([
  ["a literal", 'console.log("nothing to do"); console.log(`two\nlines`); console.log("");'],
  ["nothing", "console.log();"],
  ["whole JSON", "console.log(JSON.stringify(value, null, 2));"],
  ["the printers", 'import { printLine } from "../lib/terminal-print"; printLine(value);'],
  ["a question about the terminal", "const tty = process.stdout.isTTY === true;"],
  ["the question helper on another stream", "await askInTerminal(value, process.stderr);"],
  ["a property called question", "const text = finding.question;"],
  ["a literal through ui.ts", 'import { heading, style } from "../lib/ui"; heading("Locations"); printRow([style.red, value]);'],
])("the source guard accepts %s", (_name, text) => {
  expect(directPrints(text)).toEqual([]);
});

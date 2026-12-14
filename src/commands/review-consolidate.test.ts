import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { consolidateRaws, runConsolidate } from "./review-consolidate";
import { buildLedger, type RawFile } from "../review/ledger";
import { loadRaws } from "./review-ledger";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "consolidate-"));
  await mkdir(path.join(dir, "raw"), { recursive: true });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const reply = (reviewer: string, findings: unknown[], followUps: string[] = []): string =>
  `notes\n\n\`\`\`REVIEW_RESULT\n${JSON.stringify({ status: "DONE", reviewer, findings, follow_ups: followUps })}\n\`\`\`\n`;

const finding = (id: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({ id, severity: "minor", title: "Null deref in parse", file: "src/a.ts", line: 10, ...over });
const deps = { rejectUnknownFlags: () => undefined, get cwd() { return dir; } };

test("consolidate refuses output paths outside the project", async () => {
  const outside = path.join(path.dirname(dir), "outside-findings.json");
  await expect(runConsolidate(["--package", dir, "--out", outside, "--force"], deps)).rejects.toThrow("outside the project root");
});

test("consolidate refuses a raw reply that points outside the project", async () => {
  const outside = await mkdtemp(path.join(tmpdir(), "consolidate-sibling-"));
  try {
    const file = path.join(outside, "reply.txt");
    await writeFile(file, reply("review-logic", []));
    await symlink(file, path.join(dir, "raw", "review-logic-w1.txt"));
    await expect(runConsolidate(["--package", dir], deps)).rejects.toThrow("outside the project root");
  } finally {
    await rm(outside, { recursive: true, force: true });
  }
});

async function buildFromOutputs() {
  const { raws } = await loadRaws(dir, { files: new Set(), reviewers: [] });
  const canonical = JSON.parse(await readFile(path.join(dir, "findings.json"), "utf8"));
  const dispositions = JSON.parse(await readFile(path.join(dir, "dispositions.json"), "utf8"));
  return buildLedger({ mode: "all", selected: [], payloadSlices: {}, ruleFiles: {}, raws, retry: { schemaVersion: 1, reviewers: {} }, canonical, dispositions });
}

test("duplicates are merged into one canonical finding with unique ids and the highest severity", async () => {
  await writeFile(path.join(dir, "raw", "review-logic-w1.txt"), reply("review-logic", [finding("F-001"), finding("F-002", { title: "Other", line: 99 })]));
  await writeFile(path.join(dir, "raw", "review-core-w1.txt"), reply("review-core", [finding("F-001", { severity: "major", title: "null  deref in parse!" })]));
  const out = path.join(dir, "findings.json");
  await runConsolidate(["--package", dir], deps);
  const findings = JSON.parse(await readFile(out, "utf8")) as Array<Record<string, unknown>>;
  expect(findings.map((f) => f.id)).toEqual(["review-core-w1:F-001", "review-logic-w1:F-002"]);
  expect(findings[0]).toMatchObject({ severity: "major", reported_by: ["review-core", "review-logic"], merged_from: ["review-logic-w1:F-001"] });
  expect(new Set(findings.map((f) => f.id)).size).toBe(findings.length);
  expect(findings.every((f) => !String(f.id).includes("#"))).toBe(true);
});

test("a parent follow-up remains unresolved even with the legacy --close-follow-ups flag", async () => {
  await writeFile(path.join(dir, "raw", "review-logic-w1.txt"), reply("review-logic", [], ["run the migration test"]));
  for (const flags of [[], ["--close-follow-ups"]]) {
    await rm(path.join(dir, "dispositions.json"), { force: true });
    await runConsolidate(["--package", dir, ...flags], deps);
    expect(JSON.parse(await readFile(path.join(dir, "dispositions.json"), "utf8"))).toEqual([]);
    const { ledger } = await buildFromOutputs();
    expect(ledger.obligations).toMatchObject([{ id: "review-logic-w1:fu1", status: "unresolved" }]);
    expect(ledger.rawReconciled).toBe(false);
  }
});

test("existing operator dispositions are preserved byte-for-byte while findings refresh, even with --force", async () => {
  const raw = path.join(dir, "raw", "review-logic-w1.txt");
  const dispositions = path.join(dir, "dispositions.json");
  const edited = JSON.stringify([{ id: "review-logic-w1:fu1", status: "refuted", evidence: "ran it", reason: "no defect", consolidated_by: "keryx review consolidate" }], null, 4);
  await writeFile(dispositions, edited);
  await writeFile(raw, reply("review-logic", [finding("F-001")]));
  await runConsolidate(["--package", dir], deps);
  expect(await readFile(dispositions, "utf8")).toBe(edited);
  await writeFile(raw, reply("review-logic", [finding("F-002")]));
  await runConsolidate(["--package", dir, "--force"], deps);
  expect(await readFile(dispositions, "utf8")).toBe(edited);
  expect(JSON.parse(await readFile(path.join(dir, "findings.json"), "utf8"))[0].id).toBe("review-logic-w1:F-002");
});

test("--force cannot overwrite dispositions by pointing findings at the same file", async () => {
  const dispositions = path.join(dir, "dispositions.json");
  const edited = '[{"id":"review-logic:fu1","status":"refuted"}]';
  await writeFile(dispositions, edited);
  await expect(runConsolidate(["--package", dir, "--out", dispositions, "--force"], deps)).rejects.toThrow("must be distinct");
  expect(await readFile(dispositions, "utf8")).toBe(edited);
});

test("findings that follow the schema (line null, a verbatim quote) are merged by file and quote, and the higher severity brings its own reasoning", async () => {
  const quote = "if (deps.hasPendingUserInput?.() === true) {";
  await writeFile(path.join(dir, "raw", "review-a-w1.txt"), reply("review-a", [{ id: "F-001", severity: "minor", file: "src/a.ts", line: null, quote, problem: "Pending input skips cleanup", evidence: "trace A" }]));
  await writeFile(path.join(dir, "raw", "review-b-w1.txt"), reply("review-b", [{ id: "F-007", severity: "major", file: "src/a.ts", line: null, quote: `  ${quote} `, problem: "Pending input skips cleanup on exit", evidence: "trace B", class_scope: { sites: ["x"], enumeration_method: "grep" } }]));
  await runConsolidate(["--package", dir], deps);
  const findings = JSON.parse(await readFile(path.join(dir, "findings.json"), "utf8")) as Array<Record<string, unknown>>;
  expect(findings).toHaveLength(1);
  expect(findings[0]).toMatchObject({ id: "review-a-w1:F-001", severity: "major", problem: "Pending input skips cleanup on exit", reviewer: "review-b", reported_by: ["review-b", "review-a"], merged_from: ["review-b-w1:F-007"] });
  expect(findings[0]?.class_scope).toBeDefined();
  expect(String(findings[0]?.evidence)).toContain("trace A");
  const { ledger } = await buildFromOutputs();
  expect(ledger.obligations).toMatchObject([
    { id: "review-a-w1:F-001", status: "finding", finding: "review-a-w1:F-001" },
    { id: "review-b-w1:F-007", status: "finding", finding: "review-a-w1:F-001" },
  ]);
});

test("shared dedupe keeps a different mechanism at the same quote, the same reviewer, and other files distinct", async () => {
  const base = { line: null, quote: "if (ready) return;", problem: "Early return skips cleanup", dedupe_key: "cleanup" };
  await writeFile(path.join(dir, "raw", "review-a-w1.txt"), reply("review-a", [finding("F-001", base), finding("F-002", base)]));
  await writeFile(path.join(dir, "raw", "review-b-w1.txt"), reply("review-b", [
    finding("F-001", { ...base, dedupe_key: "audit", problem: "Early return drops audit event" }),
    finding("F-002", { ...base, file: "src/other.ts" }),
  ]));
  await runConsolidate(["--package", dir], deps);
  expect(JSON.parse(await readFile(path.join(dir, "findings.json"), "utf8")).map((f: { id: string }) => f.id)).toEqual([
    "review-a-w1:F-001", "review-a-w1:F-002", "review-b-w1:F-001", "review-b-w1:F-002",
  ]);
});

test("a findings.json that consolidate did not write is not overwritten without --force", async () => {
  await writeFile(path.join(dir, "raw", "review-logic-w1.txt"), reply("review-logic", [finding("F-001")]));
  await writeFile(path.join(dir, "findings.json"), JSON.stringify([{ id: "from-ingest" }]));
  await expect(runConsolidate(["--package", dir], deps)).rejects.toThrow("was not written by `keryx review consolidate`");
  await runConsolidate(["--package", dir, "--force"], deps);
  await runConsolidate(["--package", dir], deps);
  expect(JSON.parse(await readFile(path.join(dir, "findings.json"), "utf8"))[0].consolidated_by).toBe("keryx review consolidate");
});

test("a reply with no result is listed, not turned into findings", () => {
  const raws = [{ name: "raw/x.txt", hash: "h", mtimeMs: 0, empty: false, diagnosis: "no parseable REVIEW_RESULT block" }] as RawFile[];
  const done = consolidateRaws(raws);
  expect(done.findings).toEqual([]);
  expect(done.skipped[0]).toContain("raw/x.txt");
});

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { consolidateRaws, runConsolidate } from "./review-consolidate";
import type { RawFile } from "../review/ledger";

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
const deps = { rejectUnknownFlags: () => undefined };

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

test("a parent follow-up gets no default closure; --close-follow-ups records it as narrowed open work", async () => {
  await writeFile(path.join(dir, "raw", "review-logic-w1.txt"), reply("review-logic", [], ["run the migration test"]));
  await runConsolidate(["--package", dir], deps);
  expect(JSON.parse(await readFile(path.join(dir, "dispositions.json"), "utf8"))).toEqual([]);
  await runConsolidate(["--package", dir, "--close-follow-ups"], deps);
  const rows = JSON.parse(await readFile(path.join(dir, "dispositions.json"), "utf8")) as Array<Record<string, unknown>>;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: "review-logic-w1:fu1", status: "narrowed", remains: "run the migration test" });
});

test("a re-run keeps an edited dispositions.json and refuses before writing either file", async () => {
  await writeFile(path.join(dir, "raw", "review-logic-w1.txt"), reply("review-logic", [finding("F-001")]));
  await runConsolidate(["--package", dir], deps);
  const edited = [{ id: "review-logic-w1:fu1", status: "refuted", evidence: "ran it", reason: "no defect" }];
  await writeFile(path.join(dir, "dispositions.json"), JSON.stringify(edited));
  const before = await readFile(path.join(dir, "findings.json"), "utf8");
  await expect(runConsolidate(["--package", dir], deps)).rejects.toThrow("holds rows this command did not write");
  expect(JSON.parse(await readFile(path.join(dir, "dispositions.json"), "utf8"))).toEqual(edited);
  expect(await readFile(path.join(dir, "findings.json"), "utf8")).toBe(before);
});

test("findings that follow the schema (line null, a verbatim quote) are merged by file and quote, and the higher severity brings its own reasoning", async () => {
  const quote = "if (deps.hasPendingUserInput?.() === true) {";
  await writeFile(path.join(dir, "raw", "review-a-w1.txt"), reply("review-a", [{ id: "F-001", severity: "minor", file: "src/a.ts", line: null, quote, problem: "p-a" }]));
  await writeFile(path.join(dir, "raw", "review-b-w1.txt"), reply("review-b", [{ id: "F-007", severity: "major", file: "src/a.ts", line: null, quote: `  ${quote} `, problem: "p-b", class_scope: { sites: ["x"], enumeration_method: "grep" } }]));
  await runConsolidate(["--package", dir], deps);
  const findings = JSON.parse(await readFile(path.join(dir, "findings.json"), "utf8")) as Array<Record<string, unknown>>;
  expect(findings).toHaveLength(1);
  expect(findings[0]).toMatchObject({ id: "review-a-w1:F-001", severity: "major", problem: "p-b", reviewer: "review-b", reported_by: ["review-a", "review-b"], merged_from: ["review-b-w1:F-007"] });
  expect(findings[0]?.class_scope).toBeDefined();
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

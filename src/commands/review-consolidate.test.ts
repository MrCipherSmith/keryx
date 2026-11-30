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

test("a parent follow-up gets a default narrowed disposition that keeps it as open work", async () => {
  await writeFile(path.join(dir, "raw", "review-logic-w1.txt"), reply("review-logic", [], ["run the migration test"]));
  await runConsolidate(["--package", dir], deps);
  const rows = JSON.parse(await readFile(path.join(dir, "dispositions.json"), "utf8")) as Array<Record<string, unknown>>;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ id: "review-logic-w1:fu1", status: "narrowed", remains: "run the migration test" });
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

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { originDeps } from "../origin.test-helpers";
import { createFlowService } from "../service";
import type { FlowInitResult } from "../types";
import { createFlowFromDraft } from "./create";
import type { DraftChange } from "./model";
import { changeDraft, draftFolioPath, draftPath, listDrafts, readDraft, renderProjectDraft } from "./store";

let cwd: string;
const now = () => new Date("2026-12-29T10:00:00.000Z");
const service = () => createFlowService({ ...originDeps(), now });

const READY: DraftChange[] = [
  { op: "title", text: "Scheduled runs" },
  { op: "request", text: "Every 10 minutes,\nonly at work", source: "Desktop chat, 2026-12-29" },
  { op: "text", section: "problem", text: "A window needs cron." },
  { op: "text", section: "outcome", text: "The form takes a window." },
  { op: "text", section: "observe", text: "The check runs 9 to 21." },
  { op: "decide", text: "The form takes a window", why: "cron is hard", rejected: ["cron only"], by: "user" },
  { op: "decide", text: "Reports stay 30 days", why: "as now", by: "assumption" },
  { op: "fact", text: "The limit is 256", ref: "src/a.ts:1" },
  { op: "criterion", text: "to be removed", verify: "judged" },
  { op: "criterion", text: "A window is saved", verify: "exec `bun test src/scheduler`" },
  { op: "remove", id: "AC1" },
  { op: "task", text: "Form | step", kind: "implement" },
  { op: "task", text: "Tests", kind: "test", after: ["T1"] },
];

beforeEach(async () => {
  cwd = await mkdtemp(path.join(tmpdir(), "keryx-flow-draft-"));
  await mkdir(path.join(cwd, ".metaproject"));
  await mkdir(path.join(cwd, "src"));
  await writeFile(path.join(cwd, "src/a.ts"), "");
});
afterEach(() => rm(cwd, { recursive: true, force: true }));

const flows = async () => readdir(path.join(cwd, ".metaproject/flows")).catch(() => []);
const read = (made: FlowInitResult, file: string) => readFile(path.join(cwd, made.dir, file), "utf8");

test("a ready draft becomes a filled flow with frozen criteria that is not started", async () => {
  await changeDraft(cwd, "scheduled-runs", READY, now);
  const made = await createFlowFromDraft(service(), "scheduled-runs", { cwd, owner: "Dana" });

  expect(made.flow).toMatchObject({
    title: "Scheduled runs", slug: "scheduled-runs", status: "ready", owner: { value: "Dana" },
    origin: { kind: "human-request", quote: "Every 10 minutes,\nonly at work", source: "Desktop chat, 2026-12-29" },
  });
  expect(made.flow.acChecksum).toStartWith("sha256:");
  // The draft's id is kept: the chat already called this criterion AC2.
  expect(made.flow.acKinds).toMatchObject({ AC2: { kind: "exec", check: "bun test src/scheduler" } });
  expect(made.flow.tasks.map(({ id, title, kind, dependsOn }) => ({ id, title, kind, dependsOn: dependsOn ?? [] }))).toEqual([
    { id: "T1", title: "Form | step", kind: "implement", dependsOn: [] },
    { id: "T2", title: "Tests", kind: "test", dependsOn: ["T1"] },
    { id: "T3", title: "Self-review and prepare draft PR", kind: "review", dependsOn: [] },
  ]);
  const description = await read(made, "description.md");
  expect(description).toContain("## Problem\n\nA window needs cron.");
  expect(description).toContain("The check runs 9 to 21.");
  expect(await read(made, "context.md")).toContain("- The limit is 256 (`src/a.ts:1`)");
  const plan = await read(made, "plan.md");
  expect(plan).toContain("- Rejected: cron only\n- Decided by: the person");
  expect(plan).toContain("- Assumption D2, confirm or correct it: Reports stay 30 days");
  expect(await read(made, "tasks.md")).toContain("| T1 | implement | Form \\| step |");
  expect(await read(made, "discussion.html")).toContain("Flow 001");
  for (const file of ["description.md", "plan.md", "context.md", "acceptance-criteria.md"]) {
    expect(await read(made, file)).not.toMatch(/<replace with|Describe the problem precisely|Chosen approach and why|appends here/);
  }
  expect((await readDraft(cwd, "scheduled-runs")).flow).toBe(path.basename(made.dir));
  expect(await listDrafts(cwd)).toEqual([{ slug: "scheduled-runs", title: "Scheduled runs", flow: path.basename(made.dir), ready: false }]);
});

test("one draft makes one flow, also when it is asked for twice at once", async () => {
  await changeDraft(cwd, "scheduled-runs", READY, now);
  const results = await Promise.allSettled([1, 2].map(() => createFlowFromDraft(service(), "scheduled-runs", { cwd })));
  expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  expect(await flows()).toHaveLength(1);
});

test("a draft with a gap or a file that is not there creates nothing", async () => {
  await changeDraft(cwd, "scheduled-runs", [...READY, { op: "ask", text: "Skip?" }], now);
  await expect(createFlowFromDraft(service(), "scheduled-runs", { cwd })).rejects.toThrow("Q1 is open: Skip?");
  await changeDraft(cwd, "scheduled-runs", [{ op: "answer", id: "Q1", text: "Yes" }, { op: "fact", text: "x", ref: "src/gone.ts:4" }], now);
  await expect(createFlowFromDraft(service(), "scheduled-runs", { cwd })).rejects.toThrow("F2 names src/gone.ts, which is not in the project");
  expect(await flows()).toEqual([]);
});

test("the page follows the draft, and a hand edit is read back", async () => {
  await expect(changeDraft(cwd, "a", [{ op: "risk", text: "x" }], now)).rejects.toThrow("start it with a title change");
  await expect(changeDraft(cwd, "../a", READY, now)).rejects.toThrow("a draft's name is");
  await changeDraft(cwd, "a", [{ op: "title", text: "First" }], now);
  const file = path.join(cwd, draftPath("a"));
  await writeFile(file, (await readFile(file, "utf8")).replace("# First", "# Second"));
  await renderProjectDraft(cwd, "a");
  expect(await readFile(path.join(cwd, draftFolioPath("a")), "utf8")).toContain("<title>Second</title>");
});

test("changes sent at the same time are all kept", async () => {
  await changeDraft(cwd, "a", [{ op: "title", text: "First" }], now);
  await Promise.all([1, 2, 3, 4].map((n) => changeDraft(cwd, "a", [{ op: "risk", text: `risk ${n}` }], now)));
  expect((await readDraft(cwd, "a")).risks.map((risk) => risk.id)).toEqual(["R1", "R2", "R3", "R4"]);
});

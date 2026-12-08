// OQ-12 kit. `bun oq12.ts prep` writes brief, messages, schemas and the three prompts.
// `bun oq12.ts validate <text-file>` validates one turn's final text against the report schema.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const WT = "<home>/work/sandbox/keryx/.claude/worktrees/child-channel-cli-evidence-81b1b7";
const PKG = `${WT}/docs/requirements/keryx-external-child-channel/schemas`;
const DIR = `${import.meta.dir}/../oq12`;
// keryx's own validator (src/gdskills/contracts.ts), the one that will judge reports.
const { validateJson } = await import(`${WT}/src/gdskills/contracts.ts`);
const load = (n: string) => JSON.parse(readFileSync(`${PKG}/${n}`, "utf8"));
const report = load("child-report.schema.json");
let lastErrors: any[] = [];
const validateReport: any = async (v: unknown) => { lastErrors = await validateJson(v, report); validateReport.errors = lastErrors; return lastErrors.length === 0; };
const brief = {
  contract_version: "1.0.0",
  role: "implementer",
  title: "Add an omega line to notes.txt",
  objective: "notes.txt in the repository root ends with a line that reads exactly omega. Create the file if it is missing. Change nothing else.",
  acceptance_criteria: [
    { id: "AC1", text: "notes.txt exists in the repository root and its last line is exactly omega." },
    { id: "AC2", text: "README.md is unchanged." },
  ],
  deliverable: { kind: "report" },
  reporting: { checkpoint: "per_criterion" },
};
const cont = { contract_version: "1.0.0", kind: "continue", body: "Continue with the next step of your plan.", origin: "keryx" };
const wrap = { contract_version: "1.0.0", kind: "wrap_up", body: "Finish now and send your final report.", origin: "parent" };
function strip(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(strip);
  if (typeof node !== "object" || node === null) return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node)) if (k !== "$schema" && k !== "$id") out[k] = strip(v);
  return out;
}
const CONTRACT = (schemaText: string) => [
  "REPORT CONTRACT. End this turn with your report: exactly one JSON object that validates against the JSON Schema below, and nothing after it. Use contract_version \"1.0.0\". List every acceptance criterion of the brief by id in `acceptance`, every time. Use status IN_PROGRESS for a checkpoint when more work is planned; use DONE only when every criterion is met or not_applicable.",
  "```json", schemaText, "```",
].join("\n");
if (process.argv[2] === "prep") {
  mkdirSync(DIR, { recursive: true });
  const inline = strip(report);
  const { toStrictOutputSchema } = await import(`${WT}/src/harness/external/strict-schema.ts`);
  writeFileSync(`${DIR}/report-inline.json`, JSON.stringify(inline));
  writeFileSync(`${DIR}/report-strict.json`, JSON.stringify(toStrictOutputSchema(inline)));
  writeFileSync(`${DIR}/brief.json`, JSON.stringify(brief, null, 1));
  const schemaText = JSON.stringify(inline);
  writeFileSync(`${DIR}/prompt-1.txt`, [
    "You are a managed child agent working in this git repository. Your task is the brief below (JSON). Work in the current directory only.",
    "BRIEF:", "```json", JSON.stringify(brief, null, 1), "```", "", CONTRACT(schemaText),
    "", "This turn: do only the first step of your plan, then report with status IN_PROGRESS unless the whole brief is already done.",
  ].join("\n"));
  for (const [n, m] of [["2", cont], ["3", wrap]] as const) {
    writeFileSync(`${DIR}/prompt-${n}.txt`, [
      "MESSAGE for your current task (JSON):", "```json", JSON.stringify(m, null, 1), "```", "", CONTRACT(schemaText),
    ].join("\n"));
  }
  // Sanity: the brief and the messages validate against their own schemas.
  const v = async (s: string, d: unknown) => { const e = await validateJson(d, load(s)); return e.length === 0 ? "ok" : JSON.stringify(e); };
  console.log(JSON.stringify({ brief: await v("child-task.schema.json", brief), continue: await v("child-message.schema.json", cont), wrap_up: await v("child-message.schema.json", wrap), strictBytes: JSON.stringify(toStrictOutputSchema(inline)).length }));
} else if (process.argv[2] === "validate") {
  // Strict reading: the whole final text is the JSON object, optionally inside one ```json fence.
  // Lenient reading: the last {...} block anywhere in the text. Both are reported.
  const text = readFileSync(process.argv[3]!, "utf8").trim();
  const fenced = /^```(?:json)?\s*\n([\s\S]*?)\n```$/.exec(text);
  const strictCandidate = fenced ? fenced[1]! : text;
  const tryParse = (s: string) => { try { return { ok: true, v: JSON.parse(s) }; } catch { return { ok: false, v: undefined }; } };
  const s = tryParse(strictCandidate);
  const sValid = s.ok && (await validateReport(s.v));
  const sErrors = s.ok && !sValid ? (validateReport.errors ?? []).map((e: any) => JSON.stringify(e)).slice(0, 5) : [];
  let lenient: any = { ok: false };
  const lastOpen = text.lastIndexOf("\n{");
  for (const start of [0, text.indexOf("{"), lastOpen >= 0 ? lastOpen + 1 : -1]) {
    if (start < 0) continue;
    const end = text.lastIndexOf("}");
    const p = tryParse(text.slice(start, end + 1));
    if (p.ok) { lenient = { ok: true, valid: await validateReport(p.v) }; break; }
  }
  console.log(JSON.stringify({ parsed: s.ok, valid: sValid, errors: sErrors, status: s.ok ? s.v?.status : undefined, lenientValid: lenient.valid ?? false }));
}

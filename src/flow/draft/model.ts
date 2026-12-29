// A flow draft: the document a person and an agent build while they discuss a
// problem, before a flow exists. One Markdown file with fixed sections,
// `.keryx/flow-drafts/<slug>.md`; `keryx flow init --draft <slug>` turns it into
// a flow package without a model.
//
// Pure: parse, render, change, check. No filesystem, no clock, no model.

import { parseAcKindText } from "../ac-kinds";
import type { TaskKind } from "../types";

export const DRAFT_TASK_KINDS: readonly TaskKind[] = ["context", "implement", "test", "verify", "review", "docs"];

/** Who settled it: the person said so, or the agent assumed it and the person has not. */
export const DRAFT_AUTHORS = ["user", "assumption"] as const;
export type DraftAuthor = (typeof DRAFT_AUTHORS)[number];

export const DRAFT_TEXTS = ["problem", "outcome", "observe", "approach"] as const;
export type DraftText = (typeof DRAFT_TEXTS)[number];

export interface DraftDecision {
  id: string;
  text: string;
  why?: string;
  rejected: string[];
  by?: DraftAuthor;
}
export interface DraftQuestion {
  id: string;
  text: string;
  recommend?: string;
  answer?: string;
}
export interface DraftFact {
  id: string;
  text: string;
  /** Where it was read: a project path (`src/a.ts:12`), a flow or a link. */
  ref?: string;
}
export interface DraftCriterion {
  id: string;
  text: string;
  /** The payload of the `[verify: …]` marker. */
  verify?: string;
}
export interface DraftTask {
  id: string;
  title: string;
  kind: TaskKind;
  after: string[];
}
export interface DraftNote {
  id: string;
  text: string;
}

export interface FlowDraft {
  title: string;
  created: string;
  updated: string;
  /** The flow package made from this draft; a draft with one takes no more changes. */
  flow?: string;
  request?: { quote: string; source?: string };
  problem?: string;
  outcome?: string;
  observe?: string;
  approach?: string;
  decisions: DraftDecision[];
  questions: DraftQuestion[];
  excluded: DraftNote[];
  facts: DraftFact[];
  criteria: DraftCriterion[];
  tasks: DraftTask[];
  risks: DraftNote[];
}

export function newDraft(title: string, at: string): FlowDraft {
  return {
    title: line(title, "title"),
    created: at,
    updated: at,
    decisions: [],
    questions: [],
    excluded: [],
    facts: [],
    criteria: [],
    tasks: [],
    risks: [],
  };
}

// ---- values ----

const MAX_LINE = 2_000;
const MAX_TEXT = 20_000;
const MAX_ITEMS = 200;
// eslint-disable-next-line no-control-regex -- control characters are exactly what is refused here.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g;

/** One line of prose: line breaks become spaces, because an item is one Markdown list line. */
function line(value: unknown, what: string): string {
  if (typeof value !== "string") throw new Error(`${what} must be text`);
  const text = value.replace(CONTROL, " ").replace(/\s+/g, " ").trim();
  if (text === "") throw new Error(`${what} is empty`);
  if (text.length > MAX_LINE) throw new Error(`${what} is longer than ${MAX_LINE} characters`);
  return text;
}

/** Several lines, kept as written. */
function block(value: unknown, what: string): string {
  if (typeof value !== "string") throw new Error(`${what} must be text`);
  const text = value.replace(/\r\n?/g, "\n").replace(CONTROL, "").replace(/^\n+|\s+$/g, "");
  if (text.trim() === "") throw new Error(`${what} is empty`);
  if (text.length > MAX_TEXT) throw new Error(`${what} is longer than ${MAX_TEXT} characters`);
  return text;
}

function sectionText(value: unknown, what: string): string {
  const text = block(value, what);
  if (/^#{1,2}(\s|$)/m.test(text)) throw new Error(`${what} must not hold a level 1 or 2 heading: those separate the draft's sections`);
  return text;
}

function optional(value: unknown, what: string): string | undefined {
  return value === undefined || value === null ? undefined : line(value, what);
}

function lines(value: unknown, what: string): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${what} must be a list`);
  return value.map((entry) => line(entry, what));
}

function author(value: unknown): DraftAuthor | undefined {
  if (value === undefined || value === null) return undefined;
  if (!(DRAFT_AUTHORS as readonly unknown[]).includes(value)) throw new Error(`by must be one of: ${DRAFT_AUTHORS.join(", ")}`);
  return value as DraftAuthor;
}

function taskKind(value: unknown): TaskKind {
  if (value === undefined || value === null) return "implement";
  if (!(DRAFT_TASK_KINDS as readonly unknown[]).includes(value)) throw new Error(`kind must be one of: ${DRAFT_TASK_KINDS.join(", ")}`);
  return value as TaskKind;
}

/** The marker payload, accepted with or without its `[verify: …]` wrapper. */
function verifyPayload(value: unknown): string | undefined {
  const text = optional(value, "verify");
  if (text === undefined) return undefined;
  const payload = /^\[verify:\s*([\s\S]*)\]$/.exec(text)?.[1]?.trim() ?? text;
  const parsed = parseAcKindText(`x [verify: ${payload}]`);
  if (parsed.record.kind === "unclassified") throw new Error(`verify: ${parsed.error ?? "not understood"}`);
  return payload;
}

// ---- changes ----

export const DRAFT_OPS = [
  "title", "request", "text", "decide", "ask", "answer", "fact", "exclude", "criterion", "task", "risk", "remove",
] as const;
export type DraftOp = (typeof DRAFT_OPS)[number];

/** One change as it arrives from the tool or the CLI: unknown shape until {@link applyChanges} reads it. */
export type DraftChange = Readonly<Record<string, unknown>>;

type Lists = "decisions" | "questions" | "excluded" | "facts" | "criteria" | "tasks" | "risks";
const LISTS: Record<Lists, string> = {
  decisions: "D", questions: "Q", excluded: "N", facts: "F", criteria: "AC", tasks: "T", risks: "R",
};

function listOf(id: string): Lists | undefined {
  const prefix = /^([A-Z]+)\d+$/.exec(id)?.[1];
  return (Object.keys(LISTS) as Lists[]).find((name) => LISTS[name] === prefix);
}

const itemId = (value: unknown): string => line(value, "id").toUpperCase();

/** Adds `item`, or replaces the one named by `id`. Returns the item's id. */
function put<T extends { id: string }>(draft: FlowDraft, list: Lists, id: unknown, make: (id: string, old: T | undefined) => T): string {
  const items = draft[list] as unknown as T[];
  if (id !== undefined && id !== null) {
    const wanted = itemId(id);
    const at = items.findIndex((item) => item.id === wanted);
    if (at === -1) throw new Error(`there is no ${wanted}; leave out id to add a new item`);
    items[at] = make(wanted, items[at]);
    return wanted;
  }
  if (items.length >= MAX_ITEMS) throw new Error(`the draft already has ${MAX_ITEMS} ${list}`);
  // Numbers are never given twice within a list's current maximum, so a chat that says "D3" keeps meaning it.
  const next = items.reduce((max, item) => Math.max(max, Number(item.id.slice(LISTS[list].length))), 0) + 1;
  const fresh = `${LISTS[list]}${next}`;
  items.push(make(fresh, undefined));
  return fresh;
}

function answerQuestion(draft: FlowDraft, id: unknown, answer: string): string {
  const wanted = itemId(id);
  const question = draft.questions.find((entry) => entry.id === wanted);
  if (question === undefined) throw new Error(`there is no question ${wanted}`);
  question.answer = answer;
  return wanted;
}

function applyChange(draft: FlowDraft, change: DraftChange): string[] {
  const op = change.op;
  switch (op) {
    case "title":
      draft.title = line(change.text, "text");
      return ["title"];
    case "request": {
      const source = optional(change.source, "source");
      draft.request = { quote: block(change.text, "text"), ...(source === undefined ? {} : { source }) };
      return ["request"];
    }
    case "text": {
      const section = change.section;
      if (!(DRAFT_TEXTS as readonly unknown[]).includes(section)) throw new Error(`section must be one of: ${DRAFT_TEXTS.join(", ")}`);
      draft[section as DraftText] = sectionText(change.text, "text");
      return [section as string];
    }
    case "decide": {
      const text = line(change.text, "text");
      const id = put<DraftDecision>(draft, "decisions", change.id, (key, old) => {
        const why = optional(change.why, "why") ?? old?.why;
        const by = author(change.by) ?? old?.by;
        return {
          id: key,
          text,
          ...(why === undefined ? {} : { why }),
          rejected: change.rejected === undefined ? (old?.rejected ?? []) : lines(change.rejected, "rejected"),
          ...(by === undefined ? {} : { by }),
        };
      });
      return change.question === undefined || change.question === null ? [id] : [id, answerQuestion(draft, change.question, `${id}: ${text}`)];
    }
    case "ask":
      return [put<DraftQuestion>(draft, "questions", change.id, (id) => {
        const recommend = optional(change.recommend, "recommend");
        return { id, text: line(change.text, "text"), ...(recommend === undefined ? {} : { recommend }) };
      })];
    case "answer":
      return [answerQuestion(draft, change.id, line(change.text, "text"))];
    case "fact":
      return [put<DraftFact>(draft, "facts", change.id, (id) => {
        const ref = optional(change.ref, "ref");
        return { id, text: line(change.text, "text"), ...(ref === undefined ? {} : { ref }) };
      })];
    case "exclude":
      return [put<DraftNote>(draft, "excluded", change.id, (id) => ({ id, text: line(change.text, "text") }))];
    case "risk":
      return [put<DraftNote>(draft, "risks", change.id, (id) => ({ id, text: line(change.text, "text") }))];
    case "criterion": {
      const verify = verifyPayload(change.verify);
      const text = line(change.text, "text");
      if (text.includes("[verify:")) throw new Error("give the check in `verify`, not inside the criterion's text");
      return [put<DraftCriterion>(draft, "criteria", change.id, (id, old) => {
        const check = verify ?? old?.verify;
        return { id, text, ...(check === undefined ? {} : { verify: check }) };
      })];
    }
    case "task":
      return [put<DraftTask>(draft, "tasks", change.id, (id, old) => {
        const after = change.after === undefined ? (old?.after ?? []) : lines(change.after, "after").map((entry) => entry.toUpperCase());
        return { id, title: line(change.text, "text"), kind: change.kind === undefined && old ? old.kind : taskKind(change.kind), after };
      })];
    case "remove": {
      const id = itemId(change.id);
      const list = listOf(id);
      const items = list === undefined ? [] : (draft[list] as { id: string }[]);
      const at = items.findIndex((item) => item.id === id);
      if (at === -1) throw new Error(`there is no ${id}`);
      items.splice(at, 1);
      return [];
    }
    default:
      throw new Error(`op must be one of: ${DRAFT_OPS.join(", ")}`);
  }
}

/**
 * The draft with every change applied, and the keys of what changed (item ids and section names).
 * All or nothing: a refused change leaves `draft` as it was and names its position.
 */
export function applyChanges(draft: FlowDraft, changes: readonly DraftChange[], at: string): { draft: FlowDraft; changed: string[] } {
  if (draft.flow !== undefined) throw new Error(`this draft became flow ${draft.flow}; change the flow instead, or start a new draft`);
  const next = structuredClone(draft);
  const changed = new Set<string>();
  changes.forEach((change, index) => {
    try {
      for (const key of applyChange(next, change)) changed.add(key);
    } catch (error) {
      throw new Error(`change ${index + 1}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
  });
  next.updated = at;
  return { draft: next, changed: [...changed] };
}

// ---- readiness ----

export interface DraftReadiness {
  ready: boolean;
  /** Each one stops the flow from being created. */
  problems: string[];
  /** Worth a look, never in the way. */
  notes: string[];
  openQuestions: number;
  assumptions: number;
}

export function checkDraft(draft: FlowDraft): DraftReadiness {
  const problems: string[] = [];
  const notes: string[] = [];
  if (draft.flow !== undefined) problems.push(`flow ${draft.flow} was already created from this draft`);
  if (draft.request === undefined) problems.push("the person's request is not recorded word for word");
  else if (draft.request.source === undefined) problems.push("the request has no source (the chat and date it came from)");
  if (draft.problem === undefined) problems.push("Problem is empty");
  if (draft.outcome === undefined) problems.push("Expected result is empty");
  if (draft.observe === undefined) problems.push("How we will see it is empty: what to look at afterwards to know this helped");
  if (draft.facts.length === 0) problems.push("no fact about the project is recorded: what its wiki, code graph, memory or past flows say about this, or that they say nothing");
  if (draft.decisions.length === 0) problems.push("no decision is recorded");
  for (const decision of draft.decisions) {
    if (decision.why === undefined) problems.push(`${decision.id} has no reason`);
    if (decision.by === undefined) problems.push(`${decision.id} does not say who decided: user or assumption`);
    if (decision.rejected.length === 0) notes.push(`${decision.id} names no rejected option`);
  }
  const open = draft.questions.filter((question) => question.answer === undefined);
  for (const question of open) problems.push(`${question.id} is open: ${question.text}`);
  if (draft.criteria.length === 0) problems.push("there is no acceptance criterion");
  for (const criterion of draft.criteria) {
    if (criterion.verify === undefined) problems.push(`${criterion.id} does not say how it is checked`);
  }
  const ids = new Set(draft.tasks.map((task) => task.id));
  for (const task of draft.tasks) {
    for (const before of task.after) if (!ids.has(before)) problems.push(`${task.id} waits for ${before}, which is not in the draft`);
  }
  const looped = taskCycle(draft.tasks);
  if (looped !== undefined) problems.push(`tasks wait for each other in a circle: ${looped.join(", ")}`);
  if (draft.excluded.length === 0) notes.push("Out of scope is empty");
  for (const fact of draft.facts) if (fact.ref === undefined) notes.push(`${fact.id} does not say where it was read`);
  if (draft.tasks.length === 0) notes.push("no task is recorded; the flow gets the default checklist");
  if (draft.criteria.length > 0 && draft.criteria.every((criterion) => /^(judged|none)/.test(criterion.verify ?? ""))) {
    notes.push("no criterion is checked by a command");
  }
  return {
    ready: problems.length === 0,
    problems,
    notes,
    openQuestions: open.length,
    assumptions: draft.decisions.filter((decision) => decision.by === "assumption").length,
  };
}

/** The tasks left once every task whose predecessors are done is taken away, or undefined when none are. */
function taskCycle(tasks: readonly DraftTask[]): string[] | undefined {
  let left = [...tasks];
  for (;;) {
    const waiting = new Set(left.map((task) => task.id));
    const rest = left.filter((task) => task.after.some((id) => waiting.has(id)));
    if (rest.length === 0) return undefined;
    if (rest.length === left.length) return rest.map((task) => task.id);
    left = rest;
  }
}

// ---- Markdown ----

const HEADINGS = {
  request: "Request",
  problem: "Problem",
  outcome: "Expected result",
  observe: "How we will see it",
  approach: "Approach",
  decisions: "Decisions",
  questions: "Questions",
  excluded: "Out of scope",
  facts: "Facts",
  criteria: "Acceptance criteria",
  tasks: "Tasks",
  risks: "Risks",
} as const;
type Section = keyof typeof HEADINGS;
const SECTIONS = Object.keys(HEADINGS) as Section[];

export function renderDraft(draft: FlowDraft): string {
  const out: string[] = [
    `# ${draft.title}`,
    "",
    `<!-- keryx flow draft 1; created ${draft.created}; updated ${draft.updated}${draft.flow === undefined ? "" : `; flow ${draft.flow}`} -->`,
  ];
  const section = (name: Section, body: string[]) => out.push("", `## ${HEADINGS[name]}`, ...(body.length === 0 ? [] : ["", ...body]));
  const item = (id: string, text: string, details: readonly (readonly [string, string | undefined])[] = []) => [
    `- ${id}: ${text}`,
    ...details.filter((entry): entry is readonly [string, string] => entry[1] !== undefined).map(([key, value]) => `  - ${key}: ${value}`),
  ];
  const text = (name: DraftText) => section(name, draft[name] === undefined ? [] : draft[name].split("\n"));

  section("request", draft.request === undefined ? [] : [
    ...draft.request.quote.split("\n").map((entry) => (entry === "" ? ">" : `> ${entry}`)),
    ...(draft.request.source === undefined ? [] : ["", `Source: ${draft.request.source}`]),
  ]);
  text("problem");
  text("outcome");
  text("observe");
  text("approach");
  section("decisions", draft.decisions.flatMap((d) => item(d.id, d.text, [
    ["Why", d.why], ...d.rejected.map((entry) => ["Rejected", entry] as const), ["By", d.by],
  ])));
  section("questions", draft.questions.flatMap((q) => item(q.id, q.text, [["Recommend", q.recommend], ["Answer", q.answer]])));
  section("excluded", draft.excluded.flatMap((n) => item(n.id, n.text)));
  section("facts", draft.facts.flatMap((f) => item(f.id, f.text, [["Where", f.ref]])));
  section("criteria", draft.criteria.flatMap((c) => item(c.id, c.text, [["Verify", c.verify]])));
  section("tasks", draft.tasks.flatMap((t) => item(t.id, t.title, [["Kind", t.kind], ["After", t.after.length === 0 ? undefined : t.after.join(", ")]])));
  section("risks", draft.risks.flatMap((r) => item(r.id, r.text)));
  return `${out.join("\n")}\n`;
}

interface Item { id: string; text: string; details: [string, string][]; at: number }

/**
 * Reads a draft back. Strict on purpose: the file may be edited by hand and is written again after every change,
 * so a line this cannot place is an error with its number, never dropped.
 */
export function parseDraft(markdown: string): FlowDraft {
  const rows = markdown.replace(/\r\n?/g, "\n").split("\n");
  const fail = (index: number, why: string): never => {
    throw new Error(`the draft cannot be read, line ${index + 1}: ${why}`);
  };
  const first = rows.findIndex((row) => row.trim() !== "");
  const title = /^#\s+(.+)$/.exec(rows[first] ?? "")?.[1]?.trim();
  if (title === undefined) return fail(Math.max(first, 0), "expected `# <title>`");
  const meta = first + 1 + rows.slice(first + 1).findIndex((row) => row.trim() !== "");
  const stamp = /^<!-- keryx flow draft 1; created (\S+); updated (\S+?)(?:; flow (.+?))? -->$/.exec((rows[meta] ?? "").trim());
  if (stamp === null) return fail(meta, "expected the `<!-- keryx flow draft 1; … -->` line");

  const draft: FlowDraft = { ...newDraft(title, stamp[1]!), updated: stamp[2]!, ...(stamp[3] === undefined ? {} : { flow: stamp[3] }) };
  const bodies = new Map<Section, { at: number; rows: string[] }>();
  let current: { at: number; rows: string[] } | undefined;
  for (let index = meta + 1; index < rows.length; index++) {
    const row = rows[index]!;
    const heading = /^##\s+(.+?)\s*$/.exec(row)?.[1];
    if (heading !== undefined) {
      const name = SECTIONS.find((key) => HEADINGS[key].toLowerCase() === heading.toLowerCase());
      if (name === undefined) return fail(index, `unknown section "${heading}"; sections are: ${Object.values(HEADINGS).join(", ")}`);
      if (bodies.has(name)) return fail(index, `section "${heading}" is there twice`);
      current = { at: index + 1, rows: [] };
      bodies.set(name, current);
    } else if (current !== undefined) current.rows.push(row);
    else if (row.trim() !== "") return fail(index, "text before the first section");
  }

  const items = (name: Section, keys: readonly string[]): Item[] => {
    const body = bodies.get(name);
    const found: Item[] = [];
    body?.rows.forEach((row, offset) => {
      const at = body.at + offset;
      if (row.trim() === "") return;
      const top = /^[-*]\s+([A-Za-z]+\d+):\s+(.+?)\s*$/.exec(row);
      if (top) {
        const id = top[1]!.toUpperCase();
        if (LISTS[name as Lists] !== /^[A-Z]+/.exec(id)![0]) fail(at, `ids in "${HEADINGS[name]}" start with ${LISTS[name as Lists]}`);
        if (found.some((entry) => entry.id === id)) fail(at, `${id} is there twice`);
        found.push({ id, text: top[2]!, details: [], at });
        return;
      }
      const sub = /^\s+[-*]\s+([A-Za-z]+):\s+(.+?)\s*$/.exec(row);
      const key = sub === null ? undefined : keys.find((entry) => entry.toLowerCase() === sub[1]!.toLowerCase());
      const owner = found.at(-1);
      if (sub === null || key === undefined || owner === undefined) {
        fail(at, `expected \`- ${LISTS[name as Lists]}<number>: <text>\`${keys.length === 0 ? "" : ` or one of its lines: ${keys.join(", ")}`}`);
      } else owner.details.push([key, sub[2]!]);
    });
    return found;
  };
  const one = (item: Item, key: string) => item.details.find(([name]) => name === key)?.[1];
  const guard = <T>(at: number, read: () => T): T => {
    try {
      return read();
    } catch (error) {
      return fail(at, error instanceof Error ? error.message : String(error));
    }
  };

  const request = bodies.get("request");
  if (request !== undefined) {
    const quote: string[] = [];
    let source: string | undefined;
    request.rows.forEach((row, offset) => {
      const quoted = /^> ?(.*)$/.exec(row);
      if (quoted) quote.push(quoted[1]!);
      else if (/^source:/i.test(row)) source = row.slice("source:".length).trim() || undefined;
      else if (row.trim() !== "") fail(request.at + offset, "expected `> <quote>` or `Source: <where>`");
    });
    if (quote.length > 0) draft.request = { quote: quote.join("\n"), ...(source === undefined ? {} : { source }) };
  }
  for (const name of DRAFT_TEXTS) {
    const body = bodies.get(name);
    if (body !== undefined && body.rows.some((row) => row.trim() !== "")) draft[name] = guard(body.at, () => sectionText(body.rows.join("\n"), HEADINGS[name]));
  }
  draft.decisions = items("decisions", ["Why", "Rejected", "By"]).map((item) => {
    const [why, by] = [one(item, "Why"), guard(item.at, () => author(one(item, "By")))];
    return {
      id: item.id, text: item.text, ...(why === undefined ? {} : { why }),
      rejected: item.details.filter(([key]) => key === "Rejected").map(([, value]) => value), ...(by === undefined ? {} : { by }),
    };
  });
  draft.questions = items("questions", ["Recommend", "Answer"]).map((item) => {
    const [recommend, answer] = [one(item, "Recommend"), one(item, "Answer")];
    return { id: item.id, text: item.text, ...(recommend === undefined ? {} : { recommend }), ...(answer === undefined ? {} : { answer }) };
  });
  draft.excluded = items("excluded", []).map(({ id, text }) => ({ id, text }));
  draft.risks = items("risks", []).map(({ id, text }) => ({ id, text }));
  draft.facts = items("facts", ["Where"]).map((item) => {
    const ref = one(item, "Where");
    return { id: item.id, text: item.text, ...(ref === undefined ? {} : { ref }) };
  });
  draft.criteria = items("criteria", ["Verify"]).map((item) => {
    const verify = guard(item.at, () => verifyPayload(one(item, "Verify")));
    return { id: item.id, text: item.text, ...(verify === undefined ? {} : { verify }) };
  });
  draft.tasks = items("tasks", ["Kind", "After"]).map((item) => ({
    id: item.id, title: item.text, kind: guard(item.at, () => taskKind(one(item, "Kind"))),
    after: (one(item, "After") ?? "").split(",").map((entry) => entry.trim().toUpperCase()).filter((entry) => entry !== ""),
  }));
  return draft;
}

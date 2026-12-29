// The page a person reads beside the chat: one fixed template, filled from the draft. No model writes HTML here, so
// a change costs nothing and the page never drifts from the draft. Self-contained, as every folio is.

import { parseAcKindText } from "../ac-kinds";
import { type DraftReadiness, type DraftText, type FlowDraft } from "./model";

const EN = {
  draft: "Flow draft", made: "Flow", ready: "Ready to create the flow", notReady: "Not ready yet",
  open: (n: number) => `${n} open ${n === 1 ? "question" : "questions"}`,
  assumptions: (n: number) => `${n} ${n === 1 ? "assumption" : "assumptions"} to confirm`,
  problem: "Problem", outcome: "Expected result", observe: "How we will see it", approach: "Approach",
  decisions: "Decisions", questions: "Open questions", criteria: "Acceptance criteria", tasks: "Tasks",
  excluded: "Out of scope", facts: "What we found", risks: "Risks", answered: "Answered questions",
  empty: "Nothing here yet", rejected: "Rejected", recommend: "Suggested", noWhy: "No reason yet",
  user: "your answer", assumption: "assumption", nobody: "not decided by anyone yet",
  judged: "checked by a person", noCheck: "No check yet", none: "not checked", after: "after",
};
const RU: typeof EN = {
  draft: "Черновик flow", made: "Flow", ready: "Можно создавать flow", notReady: "Пока не готов",
  open: (n) => `Открытых вопросов: ${n}`,
  assumptions: (n) => `Предположений: ${n}`,
  problem: "Проблема", outcome: "Ожидаемый результат", observe: "Как увидим эффект", approach: "Подход",
  decisions: "Решения", questions: "Открытые вопросы", criteria: "Критерии готовности", tasks: "Задачи",
  excluded: "Не делаем", facts: "Что выяснили", risks: "Риски", answered: "Вопросы с ответами",
  empty: "Пока пусто", rejected: "Отклонили", recommend: "Предложение", noWhy: "Причина не указана",
  user: "ваш ответ", assumption: "предположение", nobody: "никто ещё не решил",
  judged: "проверяет человек", noCheck: "Проверка не указана", none: "не проверяется", after: "после",
};

function escape(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

/** Escaped text with `code` and **strong**; everything else stays as typed. */
function inline(text: string): string {
  return text.split(/(`[^`]+`)/).map((part, index) => index % 2 === 1
    ? `<code>${escape(part.slice(1, -1))}</code>`
    : escape(part).replace(/\*\*(\S(?:.*?\S)?)\*\*/g, "<strong>$1</strong>")).join("");
}

/** Paragraphs and flat lists: what a section of a draft holds. */
function prose(text: string): string {
  const out: string[] = [];
  let list: string[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) out.push(`<p>${paragraph.map(inline).join("<br>")}</p>`);
    if (list.length > 0) out.push(`<ul>${list.map((item) => `<li>${inline(item)}</li>`).join("")}</ul>`);
    paragraph = [];
    list = [];
  };
  for (const row of text.split("\n")) {
    const item = /^\s*(?:[-*]|\d+[.)])\s+(.*)$/.exec(row)?.[1];
    if (item !== undefined) {
      if (paragraph.length > 0) flush();
      list.push(item);
    } else if (row.trim() === "") flush();
    else {
      if (list.length > 0) flush();
      paragraph.push(row.trim().replace(/^#{3,6}\s+/, ""));
    }
  }
  flush();
  return out.join("\n");
}

/** `changed` holds the item ids and section names the last change touched; they are marked on the page. */
export function renderDraftFolio(draft: FlowDraft, readiness: DraftReadiness, changed: readonly string[] = []): string {
  const written = [draft.title, draft.request?.quote, draft.problem].join(" ");
  const russian = /[а-яё]/i.test(written);
  const t = russian ? RU : EN;
  const marks = new Set(changed);
  const mark = (key: string) => (marks.has(key) ? ` data-new` : "");
  const gap = (text: string) => `<p class="gap">${text}</p>`;
  const section = (name: string, title: string, body: string) => `<section${mark(name)}><h2>${title}</h2>\n${body}</section>`;
  const text = (name: DraftText) => {
    const value = draft[name];
    if (value === undefined) return name === "approach" ? "" : section(name, t[name], gap(t.empty));
    return section(name, t[name], prose(value));
  };
  const rows = (name: string, title: string, items: readonly string[]) => section(name, title, `<div class="rows">${items.join("\n")}</div>`);
  const row = (id: string, main: string, side: string, tone = "") =>
    `<div class="row" id="${id}"${mark(id)}><span class="id">${id}</span><div>${main}</div><div class="side${tone}">${side}</div></div>`;

  const decisions = draft.decisions.map((d) => row(d.id, [
    `<strong>${inline(d.text)}</strong>`,
    d.why === undefined ? gap(t.noWhy) : `<p>${inline(d.why)}</p>`,
    d.rejected.length === 0 ? "" : `<p class="quiet">${t.rejected}: ${d.rejected.map(inline).join("; ")}</p>`,
  ].join(""), d.by === undefined ? t.nobody : t[d.by], d.by === "user" ? "" : " warn"));

  const open = draft.questions.filter((q) => q.answer === undefined).map((q) =>
    `<div class="question" id="${q.id}"${mark(q.id)}><span class="id">${q.id}</span> ${inline(q.text)}${q.recommend === undefined ? "" : `<p class="quiet">${t.recommend}: ${inline(q.recommend)}</p>`}</div>`);
  const answered = draft.questions.filter((q) => q.answer !== undefined);

  const criteria = draft.criteria.map((c) => {
    if (c.verify === undefined) return row(c.id, inline(c.text), t.noCheck, " warn");
    const { record } = parseAcKindText(`x [verify: ${c.verify}]`);
    const side = record.kind === "exec" || record.kind === "invariant" ? `<code>${escape(record.check)}</code>`
      : record.kind === "none" ? `${t.none}: ${inline(record.reason)}` : t.judged;
    return row(c.id, inline(c.text), side);
  });
  const tasks = draft.tasks.map((task) =>
    row(task.id, inline(task.title), `${task.kind}${task.after.length === 0 ? "" : `, ${t.after} ${task.after.map(escape).join(", ")}`}`));
  const plain = (items: readonly { id: string; text: string; ref?: string }[]) => `<ul>${items.map((item) =>
    `<li id="${item.id}"${mark(item.id)}>${inline(item.text)}${item.ref === undefined ? "" : ` <code class="ref">${escape(item.ref)}</code>`}</li>`).join("\n")}</ul>`;

  const status = draft.flow !== undefined ? `<span class="chip good">${t.made} ${escape(draft.flow.slice(0, 3))}</span>`
    : readiness.ready ? `<span class="chip good">${t.ready}</span>`
      : `<span class="chip warn">${readiness.openQuestions > 0 ? t.open(readiness.openQuestions) : t.notReady}</span>`;

  return `<!doctype html>
<html lang="${russian ? "ru" : "en"}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(draft.title)}</title>
<style>${CSS}</style>
<main>
<header>
<p class="status">${t.draft} ${status}${readiness.assumptions === 0 ? "" : ` <span class="chip warn">${t.assumptions(readiness.assumptions)}</span>`}</p>
<h1${mark("title")}>${inline(draft.title)}</h1>
${draft.request === undefined ? "" : `<blockquote${mark("request")}>${escape(draft.request.quote).replaceAll("\n", "<br>")}</blockquote>`}
</header>
${[
    text("problem"),
    text("outcome"),
    open.length === 0 ? "" : section("questions", t.questions, open.join("\n")),
    decisions.length === 0 ? section("decisions", t.decisions, gap(t.empty)) : rows("decisions", t.decisions, decisions),
    criteria.length === 0 ? section("criteria", t.criteria, gap(t.empty)) : rows("criteria", t.criteria, criteria),
    text("observe"),
    draft.excluded.length === 0 ? "" : section("excluded", t.excluded, plain(draft.excluded)),
    text("approach"),
    tasks.length === 0 ? "" : rows("tasks", t.tasks, tasks),
    draft.facts.length === 0 ? "" : section("facts", t.facts, plain(draft.facts)),
    draft.risks.length === 0 ? "" : section("risks", t.risks, plain(draft.risks)),
    answered.length === 0 ? "" : `<details${answered.some((q) => marks.has(q.id)) ? " data-new" : ""}><summary>${t.answered}: ${answered.length}</summary><dl>${answered.map((q) =>
      `<dt id="${q.id}">${q.id}. ${inline(q.text)}</dt><dd>${inline(q.answer ?? "")}</dd>`).join("\n")}</dl></details>`,
  ].filter((part) => part !== "").join("\n")}
</main>
<script>${SCRIPT}</script>
</html>
`;
}

// The viewer loads a changed page at a new address. A frame keeps its window.name across that, so the page puts the
// reader back where they were. Storage is not available to a folio.
const SCRIPT = `(()=>{const key="keryx-draft-scroll:";
if(window.name.startsWith(key))scrollTo(0,Number(window.name.slice(key.length))||0);
addEventListener("scroll",()=>{window.name=key+Math.round(scrollY)},{passive:true});})();`;

const CSS = `
:root{color-scheme:light dark;--ground:#fff;--ink:#1b2622;--muted:#56665f;--line:#dfe6e2;--new:#e3f0e9;--good:#1f5a48;--warn:#855404;--warn-ground:#fdf5e7}
@media screen and (prefers-color-scheme:dark){:root{--ground:#141917;--ink:#e6ece9;--muted:#9baba4;--line:#2c3531;--new:#1d332a;--good:#86cdb2;--warn:#e3b566;--warn-ground:#2b2415}}
*,::before,::after{box-sizing:border-box}
html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--ground);color:var(--ink);font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{max-width:52rem;margin:0 auto;padding:1.75rem 2rem 4rem}
h1{font-size:1.75rem;line-height:1.2;margin:.5rem 0;text-wrap:balance}
h2{font-size:1.0625rem;margin:0 0 .375rem}
p{margin:0 0 .375rem}p:last-child{margin-bottom:0}
ul{margin:0;padding-inline-start:1.125rem}li+li{margin-top:.25rem}
section,details{margin-top:1.625rem}
blockquote{margin:0;color:var(--muted)}
code{font:.875em ui-monospace,SFMono-Regular,Menlo,monospace}
.ref,.quiet,.id{color:var(--muted)}
.status{color:var(--muted);font-size:.875rem;display:flex;flex-wrap:wrap;gap:.25rem .75rem}
.chip{font-weight:600}.good{color:var(--good)}.warn,.gap{color:var(--warn)}
.row{display:grid;grid-template-columns:2.5rem minmax(0,1fr) minmax(0,11rem);gap:.75rem;padding:.5rem 0;border-top:1px solid var(--line)}
.id{font-size:.8125rem;line-height:1.7;font-variant-numeric:tabular-nums}
.side{color:var(--muted);font-size:.875rem;text-align:end}.side.warn{color:var(--warn)}
.question{background:var(--warn-ground);border-radius:6px;padding:.5rem .75rem}.question+.question{margin-top:.375rem}
[data-new]{background:var(--new);border-radius:6px;box-shadow:0 0 0 .5rem var(--new)}
.row[data-new]{border-color:transparent;box-shadow:-.5rem 0 var(--new),.5rem 0 var(--new)}
.question[data-new]{box-shadow:none}li[data-new]{box-shadow:none;border-radius:4px;padding-inline:.375rem;margin-inline:-.375rem}
summary{cursor:default;font-weight:600}dt{margin-top:.5rem}dd{margin:0;color:var(--muted)}
:focus-visible{outline:2px solid currentColor;outline-offset:3px}
@media screen and (max-width:34rem){main{padding:1.25rem 1rem 3rem}.row{grid-template-columns:2.25rem minmax(0,1fr);row-gap:0}.side{grid-column:2;text-align:start}}
@page{size:A4;margin:16mm 15mm 18mm}
@media print{main{max-width:none;padding:0}[data-new]{background:none;box-shadow:none}.row,li,.question{break-inside:avoid}h2{break-after:avoid}details::details-content{content-visibility:visible;block-size:auto;opacity:1}}
`;

// What a flow package holds when it is made from a draft: each document filled
// from the draft's sections, nothing written by a model.

import { DEFAULT_TASKS } from "../default-tasks";
import { FORMALIZATION_LABEL, OBSERVE_LABEL, REQUEST_LABEL } from "../origin";
import type { FlowPackageContent } from "../types";
import type { DraftDecision, FlowDraft } from "./model";

/** An inline `code` span for a path or a command that may itself hold a backtick. */
function code(text: string): string {
  return text.includes("`") ? `\`\` ${text} \`\`` : `\`${text}\``;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

function bullets(items: readonly string[], none: string): string {
  return items.length === 0 ? none : items.map((item) => `- ${item}`).join("\n");
}

function decisionText(decision: DraftDecision): string {
  return [
    `### ${decision.id}. ${decision.text}`,
    "",
    ...(decision.why === undefined ? [] : [`- Why: ${decision.why}`]),
    ...decision.rejected.map((entry) => `- Rejected: ${entry}`),
    `- Decided by: ${decision.by === "user" ? "the person" : "assumption, not confirmed by the person"}`,
  ].join("\n");
}

/** Call only with a draft `checkDraft` finds ready. */
export function packageFromDraft(draft: FlowDraft, slug: string): FlowPackageContent {
  const from = `Status: from discussion draft \`${slug}\``;
  const [quote = "", ...quoteRest] = (draft.request?.quote ?? "").split("\n");
  const request = [`- ${REQUEST_LABEL}: «${quote}`, ...quoteRest.map((entry) => `    ${entry}`)].join("\n");
  const assumptions = draft.decisions.filter((decision) => decision.by === "assumption");

  // The draft's own tasks, then the default test and review rows when it has none of that kind: a flow without a
  // review row would close without one.
  const own = draft.tasks.map((task) => ({ id: task.id, title: task.title, kind: task.kind, dependsOn: task.after }));
  let number = own.reduce((max, task) => Math.max(max, Number(task.id.slice(1))), 0);
  const tasks = own.length === 0 ? undefined : [
    ...own,
    ...DEFAULT_TASKS.filter((task) => (task.kind === "test" || task.kind === "review") && !own.some((entry) => entry.kind === task.kind))
      .map((task) => ({ id: `T${++number}`, title: task.title, kind: task.kind, origin: task.origin })),
  ];

  return {
    description: `# ${draft.title}

${from}
Source: ${draft.request?.source ?? "discussion"}

## Problem

${draft.problem ?? ""}

## Expected Outcome

${draft.outcome ?? ""}

## Outcome criteria

${request}» (source: ${draft.request?.source ?? "discussion"})
- ${FORMALIZATION_LABEL}: ${oneLine(draft.outcome ?? "")}
- ${OBSERVE_LABEL}: ${oneLine(draft.observe ?? "")}

## Out of Scope

${bullets(draft.excluded.map((entry) => entry.text), "Nothing was excluded in the discussion.")}
`,
    context: `### Facts from the discussion

${bullets(draft.facts.map((fact) => `${fact.text}${fact.ref === undefined ? "" : ` (${code(fact.ref)})`}`), "None recorded.")}

### Questions asked

${bullets(draft.questions.map((question) => `${question.text} ${question.answer === undefined ? "" : `Answer: ${question.answer}`}`.trim()), "None.")}`,
    plan: `# Implementation Plan

${from}

## Approach

${draft.approach ?? "See the decisions below."}

## Decisions

${draft.decisions.map(decisionText).join("\n\n")}

## Steps

${draft.tasks.length === 0 ? "See the tasks in flow.json." : draft.tasks.map((task, index) => `${index + 1}. ${task.id} (${task.kind}): ${task.title}${task.after.length === 0 ? "" : `; after ${task.after.join(", ")}`}`).join("\n")}

## Risks

${bullets([
    ...draft.risks.map((entry) => entry.text),
    ...assumptions.map((decision) => `Assumption ${decision.id}, confirm or correct it: ${decision.text}`),
  ], "None recorded.")}
`,
    // The draft's own ids: the chat and the folio already call them that.
    criteria: draft.criteria.map((criterion) => `- ${criterion.id}: ${criterion.text} [verify: ${criterion.verify ?? "judged"}]`),
    ...(tasks === undefined ? {} : { tasks }),
  };
}

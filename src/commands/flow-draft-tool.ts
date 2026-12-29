// `flow_draft`: how an agent keeps the flow draft while it talks with a person. It sends what changed, never the
// document; keryx writes the draft and its folio (`src/flow/draft/`).

import {
  assertDraftSlug, changeDraft, checkProjectDraft, DRAFT_AUTHORS, DRAFT_OPS, DRAFT_TASK_KINDS, DRAFT_TEXTS, draftExists, draftFolioPath, projectContext, readDraft,
  renderDraft, type ContextPort, type DraftChange,
} from "../flow/draft/service";
import type { InteractiveTool } from "../harness/tool/builtin/interactive-tools";

const text = (description: string) => ({ type: "string", minLength: 1, description }) as const;

/**
 * `risk: "read"`, as `workspace_create` and the Slate tools are: it writes two files whose names it builds itself, under
 * `.keryx/`, and runs nothing. A card for every answer would stop the conversation it exists for. It is in
 * `DURABLE_READ_TOOL_NAMES`, so a turn that read untrusted text still asks before it writes.
 */
export function flowDraftTool(cwd: string, port: ContextPort, now: () => Date = () => new Date()): InteractiveTool {
  return {
    definition: {
      name: "flow_draft",
      description:
        "Keep the draft of a new flow while you discuss it with the person (follow the flow-draft skill). Send only what changed; " +
        "keryx rewrites the draft and the page the person reads beside the chat. Send everything one answer settled in one call. " +
        "Without `changes` it returns the whole draft. The result says what is still missing before `keryx flow init --draft <draft>`. " +
        "Changes: title{text}; request{text: the person's words, verbatim, source}; text{section, text}; " +
        "decide{text, why, rejected, by, question: the Q id it settles}; ask{text, recommend}; answer{id, text} for a question that needs no decision; " +
        "fact{text, ref}; exclude{text}; criterion{text, verify}; task{text, kind, after}; risk{text}; remove{id}. " +
        "Give `id` to change an existing item. A new draft needs a title change and `look`: keryx answers with what the project's wiki, code graph, " +
        "memory and past flows hold about it. Send `look` again, alone or with changes, when the talk moves to another part of the project.",
      inputSchema: {
        type: "object",
        properties: {
          draft: { type: "string", pattern: "^[a-z0-9][a-z0-9-]{0,39}$", description: "short English name, for example scheduled-runs" },
          look: text("what to look up in the project, in the words its code and wiki use, usually English: scheduled runs cron time window"),
          changes: {
            type: "array",
            maxItems: 50,
            items: {
              type: "object",
              properties: {
                op: { type: "string", enum: [...DRAFT_OPS] },
                id: text("an item: D1, Q2, AC3, T1, F1, N1 (out of scope), R1"),
                section: { type: "string", enum: [...DRAFT_TEXTS] },
                text: text("in the person's language"),
                why: text("the reason for a decision"),
                rejected: { type: "array", items: { type: "string", minLength: 1 }, description: "each option not taken, with why" },
                by: { type: "string", enum: [...DRAFT_AUTHORS], description: "user only when the person said it; assumption when you chose" },
                question: text("the open question a decision settles"),
                recommend: text("the option you suggest, and why"),
                source: text("where the request was made, for example: Desktop chat, 2026-12-29"),
                ref: text("where a fact was read: src/a.ts:12, a wiki page, flow 123"),
                verify: text("exec `<command>` | invariant `<command>` | judged | none — <reason>"),
                kind: { type: "string", enum: [...DRAFT_TASK_KINDS] },
                after: { type: "array", items: { type: "string", minLength: 1 }, description: "task ids that come first" },
              },
              required: ["op"],
              additionalProperties: false,
            },
          },
        },
        required: ["draft"],
        additionalProperties: false,
      },
      risk: "read",
    },
    invoke: async (input) => {
      try {
        const slug = assertDraftSlug(input.draft);
        const changes = Array.isArray(input.changes) ? (input.changes as DraftChange[]) : [];
        const look = typeof input.look === "string" && input.look.trim() !== "" ? input.look : undefined;
        if (look === undefined && changes.length > 0 && !(await draftExists(cwd, slug))) {
          throw new Error("a new draft needs `look`: name what the idea touches, in the words the project uses, so that the talk starts from what the project already has");
        }
        const known = look === undefined ? "" : `\n\n${await projectContext(port, look)}\n\nRead what matters here (read_wiki, graph_affected, read_file) before you offer options, and record what limits the choice with \`fact\` and its \`ref\`.`;
        if (changes.length === 0 && look !== undefined) return { output: known.trim(), isError: false };
        if (changes.length === 0) {
          const draft = await readDraft(cwd, slug);
          return { output: `${renderDraft(draft)}\n${readinessText(slug, await checkProjectDraft(cwd, draft))}`, isError: false };
        }
        const { changed, readiness } = await changeDraft(cwd, slug, changes, now);
        return { output: `Saved: ${changed.join(", ") || "removed"}. Page: ${draftFolioPath(slug)}\n${readinessText(slug, readiness)}${known}`, isError: false };
      } catch (error) {
        return { output: `flow_draft: ${error instanceof Error ? error.message : String(error)}. Nothing was changed.`, isError: true };
      }
    },
  };
}

function readinessText(slug: string, readiness: { ready: boolean; problems: string[]; notes: string[] }): string {
  const list = (items: readonly string[]) => items.map((item) => `- ${item}`).join("\n");
  const notes = readiness.notes.length === 0 ? "" : `\nWorth a look:\n${list(readiness.notes)}`;
  return readiness.ready
    ? `Ready. When the person agrees: keryx flow init --draft ${slug}${notes}`
    : `Still missing:\n${list(readiness.problems)}${notes}`;
}

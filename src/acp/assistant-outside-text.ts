// Whose text each tool of the assistant chat returns (assistant v2 P4, AV-4.4).
//
// The chat stands above every project, so what its tools read back is mostly text somebody else wrote: a project's
// files and flows, another session's words, a command's output, a web page. Such a result carries the harness's one
// mark, `InteractiveToolResult.untrusted`: the agent loop puts its banner before the text and latches the turn, so a
// later call that is not a read asks the operator, in `trust` and `auto` too.
//
// The rule is fail-closed. A tool that is not named below has EVERY result marked, errors and refusals included, so a
// tool added to the roster later is marked without anyone remembering to. Two lists say otherwise, each with its reason:
//
//   own          the result is keryx's, the operator's or the chat's own text;
//   marks-itself the tool marks the branches that carry outside text and leaves keryx's own sentences unmarked, so a
//                refusal for a bad input does not make the rest of the turn ask.
//
// `assistant-outside-text.test.ts` pins both lists against the roster the chat is really offered and feeds every
// `marks-itself` tool of the assistant text from outside in each field it can come in.

import type { InteractiveTool, InteractiveToolResult } from "../harness/tool/builtin/interactive-tools";

export type ToolTextSource = "own" | "marks-itself" | "outside";

/** Tools whose results are never marked by {@link markOutsideText}, and why. */
export const ASSISTANT_TOOL_TEXT: Readonly<Record<string, { readonly source: Exclude<ToolTextSource, "outside">; readonly why: string }>> = {
  get_cwd: { source: "own", why: "the chat's own folder" },
  ask_user: { source: "own", why: "the operator's answer" },
  apply_patch: { source: "own", why: "what the chat's own patch changed" },
  prepare_review: { source: "own", why: "keryx's fixed sentences" },
  slate_read: { source: "own", why: "the chat's own notes" },
  slate_write_seed: { source: "own", why: "the chat's own notes" },
  slate_note: { source: "own", why: "the chat's own notes" },
  slate_trail: { source: "own", why: "the chat's own notes" },
  plan_set: { source: "own", why: "the chat's own plan" },
  plan_update: { source: "own", why: "the chat's own plan" },
  plan_get: { source: "own", why: "the chat's own plan" },
  // The operator registered or opened these folders (owner decision 2026-12-16, F-082).
  projects_list: { source: "own", why: "the operator's own list of projects" },
  // Every text they return was confirmed by the operator on a card; one changed since is named by its id only (ADR-0006).
  preferences_list: { source: "own", why: "texts the operator confirmed, checked against what they confirmed" },
  preference_save: { source: "own", why: "keryx's sentences and the text the operator just confirmed" },
  preference_remove: { source: "own", why: "keryx's sentences" },
  errand_start: { source: "own", why: "keryx's sentences and the text the operator just confirmed" },
  errand_note: { source: "own", why: "keryx's sentences; the note itself is not echoed" },
  errand_finish: { source: "own", why: "keryx's sentences; the summary itself is not echoed" },

  search_tool: { source: "marks-itself", why: "mcp-servers/tools.ts marks what a server said" },
  use_tool: { source: "marks-itself", why: "mcp-servers/tools.ts marks what a server said, failures included" },
  sessions_list: { source: "marks-itself", why: "assistant-tools.ts" },
  project_session_send: { source: "marks-itself", why: "assistant-tools.ts" },
  project_session_set_model: { source: "marks-itself", why: "assistant-tools.ts" },
  project_requests_list: { source: "marks-itself", why: "assistant-tools.ts" },
  project_request_answer: { source: "marks-itself", why: "assistant-tools.ts" },
  project_session_ask: { source: "marks-itself", why: "assistant-session-control.ts" },
  project_session_stop: { source: "marks-itself", why: "assistant-session-control.ts" },
  keryx_query: { source: "marks-itself", why: "assistant-keryx.ts" },
  errand_status: { source: "marks-itself", why: "assistant-errands.ts marks an errand with a note or an end written after outside text" },
};

export function toolTextSource(name: string): ToolTextSource {
  return Object.hasOwn(ASSISTANT_TOOL_TEXT, name) ? (ASSISTANT_TOOL_TEXT[name]?.source ?? "outside") : "outside";
}

/** `result` with the untrusted mark. */
export function fromOutside(result: InteractiveToolResult): InteractiveToolResult {
  return { ...result, untrusted: true };
}

/** An id as keryx mints them. A client's "id" of any other shape is free text, so the result that shows it is marked. */
const PLAIN_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;

export function isPlainId(id: string | undefined): boolean {
  return id === undefined || PLAIN_ID.test(id);
}

/**
 * `tool` as the assistant chat is offered it: every result marked untrusted, unless {@link ASSISTANT_TOOL_TEXT} names
 * the tool. A `shell_exec` that never started has no output, only keryx's reason, and stays unmarked, and so does a
 * result whose tool states `untrusted: false` (a web search with no hits); leaving the field out states nothing. What a card
 * could not be built from (`confirmation`'s error) is read from the project's state, so it is marked as well.
 */
export function markOutsideText(tool: InteractiveTool): InteractiveTool {
  if (toolTextSource(tool.definition.name) !== "outside") return tool;
  const { refuseBeforeApproval, confirmation } = tool;
  return {
    ...tool,
    invoke: async (input, ctx) => {
      const result = await tool.invoke(input, ctx);
      return result.shellRun?.status === "not-started" || (result.untrusted === false && !result.isError) ? result : fromOutside(result);
    },
    ...(refuseBeforeApproval === undefined
      ? {}
      : {
          refuseBeforeApproval: (input, ctx) => {
            const refused = refuseBeforeApproval(input, ctx);
            return refused === undefined ? undefined : fromOutside(refused);
          },
        }),
    ...(confirmation === undefined
      ? {}
      : {
          confirmation: async (input, ctx) => {
            const card = await confirmation(input, ctx);
            return "error" in card ? { ...card, untrusted: true as const } : card;
          },
        }),
  };
}

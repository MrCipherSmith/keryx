// What each action of the assistant IS, declared once (assistant v2 P4, AV-4.1 and AV-4.2; ADR-0004).
//
// Three capabilities, from the assistant's side:
//
//   read              it may do this itself, unasked: it changes nothing in a project, in Keryx or outside them;
//   change-with-card  it changes something: the operator confirms it on a card first (the chat's own approval card,
//                     or for a project session's request the operator's answer relayed through that card);
//   never             the assistant never does it, nor answers it for a project session: the operator does, on their
//                     own surface. This is the never-auto floor.
//
// The inventory has four parts: the chat's operator tools (by name), its operator cards (every tool built from an
// `OperatorConfirmSpec`, the keryx cards included: a card by construction, so `change-with-card`; the caller passes
// their names, this module imports no tool), the keryx verbs `keryx_query` runs (each spec in keryx-allowlist.ts
// declares its own, and the verbs it leaves out are listed there), and the classes of project-session requests.
// `keryx assistant capabilities` prints all four. Tests hold the inventory complete: an operator tool the chat is
// offered, a verb `keryx_query` runs or a request class without a capability fails them.
//
// The chat's general agent tools (`shell_exec`, the file tools, `spawn_subagent`) are not in the inventory: the chat's
// permission mode gates them, as it gates every agent session (ADR-0004, open question).
//
// The capability decides whether the assistant may answer a project session's request itself only behind
// the `capabilities` switch (switches.ts; `capabilityApprovalEnabled`; request-answer.ts `assistantMayAnswer`); off by default,
// where shell-answerable.ts still reads the command's text.
//
// No I/O but the switch, read once from config.json.

import { isAskRow } from "./escalation";
import { KERYX_QUERY_LEFT_OUT, KERYX_QUERY_VERBS } from "./keryx-allowlist";
import { effectiveClass } from "./answer-provider";
import { assistantSwitchOn } from "./switches";
import { REQUEST_CLASSES, type AssistantRequest, type RequestClass } from "./types";

export type Capability = "read" | "change-with-card" | "never";
export const CAPABILITIES: readonly Capability[] = ["read", "change-with-card", "never"];

/** What each capability lets the assistant do, as `keryx assistant capabilities` says it. */
export const CAPABILITY_MEANING: Readonly<Record<Capability, string>> = {
  read: "the assistant does it itself, unasked; nothing changes",
  "change-with-card": "it changes something: the operator confirms it on a card first",
  never: "the assistant never does it; the operator does, on their own surface",
};

/** Whether capabilities decide the assistant's answers to project sessions' requests: the `capabilities` switch. */
export function capabilityApprovalEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return assistantSwitchOn("capabilities", env);
}

export interface DeclaredCapability {
  readonly capability: Capability;
  /** Why it has that capability, in one line. */
  readonly why: string;
}

/**
 * The assistant chat's operator tools (src/acp/assistant-tools.ts, and `keryx_query` in assistant-keryx.ts). A `read`
 * tool is declared `risk: "read"` and a `change-with-card` tool `risk: "write"` (src/acp/assistant-capabilities.test.ts
 * holds both, and that every tool the chat is offered is here).
 */
export const CHAT_TOOL_CAPABILITIES: Readonly<Record<string, DeclaredCapability>> = {
  projects_list: { capability: "read", why: "lists the projects the operator registered or opened" },
  sessions_list: { capability: "read", why: "lists the machine's live sessions" },
  project_requests_list: { capability: "read", why: "lists the pending requests of the sessions the chat sent work to" },
  keryx_query: { capability: "read", why: "runs only the keryx verbs below, each a read" },
  project_session_send: { capability: "change-with-card", why: "sends work to a project's session, which then acts on it" },
  project_session_set_model: { capability: "change-with-card", why: "switches a project session onto another model" },
  project_session_ask: { capability: "read", why: "asks a project session a Side question; it never starts or stops a turn" },
  project_session_stop: { capability: "change-with-card", why: "stops a project session's running turn; the operator always sees its card" },
  project_request_answer: {
    capability: "change-with-card",
    why: "answers a project session's request: itself when the request allows it, else the operator's answer on a card",
  },
  preferences_list: { capability: "read", why: "lists the preferences the owner confirmed (not with KERYX_ASSISTANT_PREFERENCES=0)" },
  preference_save: { capability: "change-with-card", why: "saves one preference to the owner's memory; the operator always sees its card with the exact text (not with KERYX_ASSISTANT_PREFERENCES=0)" },
  preference_remove: { capability: "change-with-card", why: "takes a preference out of use; the operator always sees its card (not with KERYX_ASSISTANT_PREFERENCES=0)" },
  errand_status: { capability: "read", why: "shows the assistant's errands (not with KERYX_ASSISTANT_ERRANDS=0)" },
  errand_start: { capability: "change-with-card", why: "starts an errand; the operator always sees its card with the exact goal (not with KERYX_ASSISTANT_ERRANDS=0)" },
  errand_note: { capability: "read", why: "changes only the assistant's own record of an errand (not with KERYX_ASSISTANT_ERRANDS=0)" },
  errand_finish: { capability: "read", why: "ends the assistant's own errand; the operator gets its report (not with KERYX_ASSISTANT_ERRANDS=0)" },
  schedule_list: { capability: "read", why: "lists a project's schedules" },
  schedule_editor: { capability: "read", why: "opens the app's task editor filled in; only the operator saves the task there" },
  schedule_create: { capability: "change-with-card", why: "adds a schedule to a project; the operator always sees its card" },
  schedule_edit: { capability: "change-with-card", why: "changes a schedule of a project; the operator always sees its card" },
};

/** An operator card (`OperatorConfirmSpec`): the operator confirms each on its own card, so every one is `change-with-card`. */
export const OPERATOR_CARD_CAPABILITY: DeclaredCapability = { capability: "change-with-card", why: "an operator card: it runs only after the operator's yes on it" };

/**
 * Each class of project-session request (classifier.ts). `never` is the floor: every class the assistant never
 * answers (`ASSISTANT_NEVER_ANSWERS`) and every floor class. A shell command or an edit changes the project, so it is
 * `change-with-card`: nothing reads a command's text to call it a read.
 */
export const REQUEST_CLASS_CAPABILITIES: Readonly<Record<RequestClass, DeclaredCapability>> = {
  "read-only-tool": { capability: "read", why: "a read or a search inside the project" },
  "question-clarify": { capability: "read", why: "a bounded clarifying question; answering it changes nothing by itself" },
  "review-confirm": { capability: "change-with-card", why: "confirms a review decision" },
  "project-write": { capability: "change-with-card", why: "edits project files" },
  "project-shell": { capability: "change-with-card", why: "runs a command in the project; its text is not read to call it a read" },
  "agent-launch-unbounded": { capability: "never", why: "launches an agent with no bound" },
  publish: { capability: "never", why: "publishes (git push and the like)" },
  destructive: { capability: "never", why: "deletes or forces" },
  "escalated-by-permission-layer": { capability: "never", why: "the permission layer escalated it (credentials, a hook, a foreign root, untrusted content)" },
  "self-request": { capability: "never", why: "the assistant's own request" },
  unknown: { capability: "never", why: "keryx cannot place it; a question unknown only for its shape is answered as a read" },
};

/**
 * The capability of a project session's request: its effective class's (answer-provider.ts `effectiveClass`), with two
 * refinements. Any `shell_exec` is at least `change-with-card`, whatever class it came with. A question classed
 * `unknown` only for its shape (free-form, or an option count outside the bounded list) is a `read`, as
 * `assistantMayAnswer` has always treated it; it still refuses one asked after untrusted content.
 */
export function requestCapability(request: AssistantRequest): Capability {
  const cls = effectiveClass(request);
  const declared = REQUEST_CLASS_CAPABILITIES[cls].capability;
  if (cls === "unknown" && isAskRow(request)) return "read";
  if (request.tool === "shell_exec" && declared === "read") return "change-with-card";
  return declared;
}

/** One row of the printed inventory. */
export interface CapabilityRow {
  readonly kind: "chat-tool" | "operator-card" | "keryx-verb" | "request-class";
  readonly name: string;
  readonly capability: Capability;
  readonly why: string;
}

/**
 * Everything `keryx assistant capabilities` prints, in that order: chat tools, operator cards (`cards`, their tool
 * names), keryx verbs, request classes.
 */
export function capabilityInventory(cards: readonly string[] = []): CapabilityRow[] {
  const rows: CapabilityRow[] = [];
  for (const [name, declared] of Object.entries(CHAT_TOOL_CAPABILITIES)) rows.push({ kind: "chat-tool", name, ...declared });
  for (const name of [...new Set(cards)].filter((card) => !Object.hasOwn(CHAT_TOOL_CAPABILITIES, card)).sort()) {
    rows.push({ kind: "operator-card", name, ...OPERATOR_CARD_CAPABILITY });
  }
  for (const verb of KERYX_QUERY_VERBS) rows.push({ kind: "keryx-verb", name: `keryx ${verb.words.join(" ")}`, capability: verb.capability, why: "keryx_query runs it: no write, no network, no model" });
  for (const verb of KERYX_QUERY_LEFT_OUT) {
    const why = verb.card === undefined ? `${verb.why}; keryx_query refuses it` : `${verb.why}; keryx_query refuses it, the ${verb.card} card runs it`;
    rows.push({ kind: "keryx-verb", name: `keryx ${verb.words.join(" ")}`, capability: verb.capability, why });
  }
  for (const cls of REQUEST_CLASSES) rows.push({ kind: "request-class", name: cls, ...REQUEST_CLASS_CAPABILITIES[cls] });
  return rows;
}

const KIND_HEADINGS: Readonly<Record<CapabilityRow["kind"], string>> = {
  "chat-tool": "The assistant chat's tools",
  "operator-card": "Operator cards the chat may raise (per project)",
  "keryx-verb": "keryx commands in a project",
  "request-class": "Project-session requests the assistant may answer",
};

/** The text `keryx assistant capabilities` prints. */
export function renderCapabilityInventory(rows: readonly CapabilityRow[], enabled: boolean): string {
  const lines: string[] = ["Capabilities:"];
  for (const capability of CAPABILITIES) lines.push(`  ${capability.padEnd(16)} ${CAPABILITY_MEANING[capability]}`);
  for (const kind of ["chat-tool", "operator-card", "keryx-verb", "request-class"] as const) {
    const ofKind = rows.filter((row) => row.kind === kind);
    if (ofKind.length === 0) continue;
    lines.push("", `${KIND_HEADINGS[kind]}:`);
    const width = Math.max(...ofKind.map((row) => row.name.length));
    for (const row of ofKind) lines.push(`  ${row.name.padEnd(width)}  ${row.capability.padEnd(16)} ${row.why}`);
  }
  lines.push(
    "",
    enabled
      ? `switches.capabilities is on: the capability decides which project-session requests the assistant answers itself.`
      : `switches.capabilities is off: the assistant still reads a shell command's text to decide (shell-answerable); keryx assistant config set switches.capabilities on decides by capability from the next start.`,
  );
  return `${lines.join("\n")}\n`;
}

// Follow-up messages to a managed child (specification §5.3, §5.7, §6.2):
// validation with the `origin` keryx stamps, the two messages keryx sends by
// itself (`continue` and `repair`), the criteria an `extend` changes, and the
// rendering of a message into the text of the child's next prompt.

import {
  CHILD_CONTRACT_VERSION,
  checkChildContract,
  duplicateIds,
  type AcceptanceCriterion,
  type ChildMessage,
  type ChildMessageKind,
  type ChildMessageOrigin,
  type ContractCheck,
} from "./contract";

/** The longest `body` the message schema allows. */
export const MESSAGE_BODY_MAX = 6000;

/** What a sender other than keryx may send. `repair` is keryx's alone. */
export const SENDER_MESSAGE_KINDS: readonly ChildMessageKind[] = ["continue", "correct", "answer", "extend", "wrap_up"];

export interface ValidateMessageOptions {
  /** Who sends it. keryx stamps this; whatever `origin` the value carries is replaced. */
  readonly origin: ChildMessageOrigin;
  /**
   * The child's current acceptance criteria. When given, an `extend` is checked
   * against them: it may not drop an id the child does not have, add one it
   * already has, or leave the child with none.
   */
  readonly criteria?: readonly AcceptanceCriterion[];
}

/**
 * Validate a follow-up message: the `child-message` schema, a known version,
 * the sender's right to its kind (`repair` only from keryx), unique ids in
 * `answers` and in `acceptance_criteria`, and, with `criteria`, an `extend`
 * that applies. The value returned carries `origin` as keryx stamped it.
 *
 * A failure is what `child_send` refuses with `invalid-message`.
 */
export async function validateChildMessage(value: unknown, options: ValidateMessageOptions): Promise<ContractCheck<ChildMessage>> {
  const stamped = isPlainObject(value) ? { ...value, origin: options.origin } : value;
  const checked = await checkChildContract<ChildMessage>("child-message", stamped);
  if (!checked.ok) return checked;
  const message = checked.value;
  const errors: string[] = [];
  if (options.origin !== "keryx" && message.kind === "repair") {
    errors.push(`$.kind: repair is sent only by keryx, not by the ${options.origin}`);
  }
  for (const id of duplicateIds((message.answers ?? []).map((a) => a.question_id))) {
    errors.push(`$.answers: question ${id} is answered more than once`);
  }
  const add = message.acceptance_criteria?.add ?? [];
  const drop = message.acceptance_criteria?.drop ?? [];
  for (const id of duplicateIds(add.map((c) => c.id))) errors.push(`$.acceptance_criteria.add: id ${id} is added more than once`);
  for (const id of add.map((c) => c.id).filter((id) => drop.includes(id))) {
    errors.push(`$.acceptance_criteria: id ${id} is both added and dropped`);
  }
  if (errors.length === 0 && options.criteria !== undefined && message.kind === "extend") {
    const applied = applyMessageToCriteria(options.criteria, message);
    if (!applied.ok) errors.push(...applied.errors);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: message };
}

/**
 * The criteria after `message`: unchanged unless it is an `extend`, which drops
 * and then adds. Refused when it drops an id that is not there, adds one that
 * is, or leaves none (a brief has at least one criterion, and so does a child).
 */
export function applyMessageToCriteria(
  criteria: readonly AcceptanceCriterion[],
  message: ChildMessage,
): ContractCheck<readonly AcceptanceCriterion[]> {
  if (message.kind !== "extend" || message.acceptance_criteria === undefined) return { ok: true, value: criteria };
  const errors: string[] = [];
  const have = new Set(criteria.map((c) => c.id));
  const drop = message.acceptance_criteria.drop ?? [];
  const add = message.acceptance_criteria.add ?? [];
  for (const id of drop) if (!have.has(id)) errors.push(`$.acceptance_criteria.drop: the child has no criterion ${id}`);
  for (const c of add) {
    if (drop.includes(c.id)) errors.push(`$.acceptance_criteria: id ${c.id} is both added and dropped; give the new criterion a new id`);
    else if (have.has(c.id)) errors.push(`$.acceptance_criteria.add: the child already has criterion ${c.id}`);
  }
  const next = [...criteria.filter((c) => !drop.includes(c.id)), ...add];
  if (errors.length === 0 && next.length === 0) errors.push("$.acceptance_criteria: the change leaves the child with no criterion");
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: next };
}

/** keryx's automatic `continue` after a turn no escalation rule fired on (§6.2, AC31). */
export function keryxContinueMessage(inReplyToTurn: number): ChildMessage {
  return {
    contract_version: CHILD_CONTRACT_VERSION,
    kind: "continue",
    body: "Your last report was received. Continue with your plan.",
    in_reply_to_turn: inReplyToTurn,
    origin: "keryx",
  };
}

/**
 * keryx's `continue` after a turn ended by a denied action (D-22, AC41): it
 * names the action and says it is not available to this child, so the child
 * can finish another way. The action is cut so the body fits the schema.
 */
export function keryxDeniedActionContinueMessage(inReplyToTurn: number, deniedAction: string): ChildMessage {
  const action = deniedAction.trim().length > 0 ? deniedAction.trim() : "an action";
  const shown = action.length > 1000 ? `${action.slice(0, 1000)} …[cut]` : action;
  return {
    contract_version: CHILD_CONTRACT_VERSION,
    kind: "continue",
    body:
      `Your last turn ended because this action was denied: ${shown}\n` +
      "It is not available to you in this task, and asking again will be denied again. Continue with your plan without it; if the task cannot be finished without it, end the turn with status BLOCKED and say why in `blockers`.",
    in_reply_to_turn: inReplyToTurn,
    origin: "keryx",
  };
}

/**
 * keryx's request to re-emit a report that did not validate (§5.7), carrying
 * the validation errors. The body is cut to fit the schema's limit.
 */
export function keryxRepairMessage(inReplyToTurn: number, errors: readonly string[]): ChildMessage {
  const head =
    "Your last answer was not a valid report. Send the report of that turn again, as one JSON object that validates against the report schema you were given, without doing more work. What was wrong:";
  const lines: string[] = [head];
  let length = head.length;
  for (const error of errors) {
    const line = `- ${error}`;
    if (length + 1 + line.length > MESSAGE_BODY_MAX - 40) {
      lines.push(`- … ${errors.length - (lines.length - 1)} more`);
      break;
    }
    lines.push(line);
    length += 1 + line.length;
  }
  return {
    contract_version: CHILD_CONTRACT_VERSION,
    kind: "repair",
    body: lines.join("\n"),
    in_reply_to_turn: inReplyToTurn,
    origin: "keryx",
  };
}

const KIND_TEXT: Record<ChildMessageKind, string> = {
  continue: "Continue with your plan.",
  correct: "Your last turn went wrong. Do what follows instead.",
  answer: "Here are answers to your questions.",
  extend: "The task changes as follows.",
  wrap_up: "Stop working now and send your final report: status DONE, DONE_WITH_CONCERNS or FAILED, with `next` empty.",
  repair: "Send your last report again in the schema, without doing more work.",
};

const ORIGIN_TEXT: Record<ChildMessageOrigin, string> = {
  parent: "the agent that started you",
  operator: "the human operator",
  keryx: "keryx",
};

/**
 * Render a follow-up message into the text of the child's next prompt (AC28,
 * later turns). `criteria` are the child's criteria after the message is
 * applied; the prompt ends by restating the ids the report must answer, since
 * an `extend` may have changed them.
 */
export function renderFollowUpPrompt(message: ChildMessage, criteria: readonly AcceptanceCriterion[]): string {
  const out: string[] = [];
  const from = ORIGIN_TEXT[message.origin ?? "parent"];
  const turn = message.in_reply_to_turn === undefined ? "" : ` about your turn ${message.in_reply_to_turn}`;
  out.push(`Message (${message.kind}) from ${from}${turn}.`);
  out.push(KIND_TEXT[message.kind]);
  if (message.body.trim().length > 0) {
    out.push("");
    out.push(message.body);
  }
  if (message.answers?.length) {
    out.push("");
    out.push("Answers:");
    for (const a of message.answers) out.push(`- ${a.question_id}: ${a.answer}`);
  }
  const change = message.acceptance_criteria;
  if (change?.drop?.length) {
    out.push("");
    out.push(`Criteria dropped: ${change.drop.join(", ")}.`);
  }
  if (change?.add?.length) {
    out.push("");
    out.push("Criteria added:");
    for (const c of change.add) out.push(`- ${c.id}: ${c.text}${c.check === undefined ? "" : ` (check: \`${c.check}\`)`}`);
  }
  out.push("");
  out.push(
    `End this turn with a report in the same JSON schema as before, with one \`acceptance\` entry for each of: ${criteria.map((c) => c.id).join(", ")}.`,
  );
  return out.join("\n");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

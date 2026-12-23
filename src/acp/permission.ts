// The permission mapping between ACP's `session/request_permission` and
// keryx's approval gate (flow 285, T9 — AC3).
//
// Two shapes have to meet here and they do not agree on anything:
//
//   ACP     `outcome: { outcome: "selected", optionId } | { outcome: "cancelled" }`,
//           where a DENIAL is a selected option whose `kind` is `reject_once` /
//           `reject_always`. There is no boolean and no `"denied"` outcome
//           (context.md F-2), and `cancelled` is not an answer at all.
//   keryx   `ApprovalResponse = boolean | { approved, fingerprint? }`
//           (`src/commands/agent.ts`), checked by `isApprovalFor` — an object
//           form must echo the fingerprint it was asked about or it counts as a
//           denial.
//
// The mapping, pinned by `permission.test.ts`:
//
//   allow_once    -> true
//   allow_always  -> { approved: true, fingerprint }   (the only kind with one)
//   reject_once   -> false
//   reject_always -> false
//   cancelled     -> false
//   an optionId keryx never offered -> false
//
// Everything that is not an explicit allow is a denial. That is the whole
// safety property of this file: there is no path from an unrecognised,
// malformed or absent answer to an executed tool call.
//
// Pure: importing this reads nothing and spawns nothing.

import type { WorkOrigin } from "../harness/tool/builtin/work-origin";
import type { ApprovalMeta, ApprovalResponse } from "../commands/agent";
import type {
  AcpPermissionOption,
  AcpPermissionOptionId,
  AcpPermissionOptionKind,
  AcpRequestPermissionOutcome,
  AcpRequestPermissionResponse,
} from "./protocol";

/**
 * Option ids keryx offers.
 *
 * Deliberately equal to the ACP `kind` they carry. The id is opaque to the
 * spec and a client may only echo it back, so making it readable costs nothing
 * and makes a transcript of this wire legible without a lookup table. The
 * mapping below still keys on the `kind` of the option the id resolves to,
 * never on the id's text — a client that echoes a string keryx did not send is
 * denied even if the string looks like an allow.
 */
export const ACP_PERMISSION_OPTION_IDS = {
  allowOnce: "allow_once",
  allowAlways: "allow_always",
  rejectOnce: "reject_once",
  rejectAlways: "reject_always",
} as const;

const OPTION_ALLOW_ONCE: AcpPermissionOption = Object.freeze({
  optionId: ACP_PERMISSION_OPTION_IDS.allowOnce,
  name: "Allow once",
  kind: "allow_once" as AcpPermissionOptionKind,
});

const OPTION_ALLOW_ALWAYS: AcpPermissionOption = Object.freeze({
  optionId: ACP_PERMISSION_OPTION_IDS.allowAlways,
  name: "Always allow",
  kind: "allow_always" as AcpPermissionOptionKind,
});

/** Trust grant for an MCP tool, for the rest of the session (the shell's `trustMcpTool`). */
const OPTION_ALLOW_SESSION: AcpPermissionOption = Object.freeze({
  optionId: ACP_PERMISSION_OPTION_IDS.allowAlways,
  name: "Allow for this session",
  kind: "allow_always" as AcpPermissionOptionKind,
});

const OPTION_REJECT_ONCE: AcpPermissionOption = Object.freeze({
  optionId: ACP_PERMISSION_OPTION_IDS.rejectOnce,
  name: "Reject",
  kind: "reject_once" as AcpPermissionOptionKind,
});

const OPTION_REJECT_ALWAYS: AcpPermissionOption = Object.freeze({
  optionId: ACP_PERMISSION_OPTION_IDS.rejectAlways,
  name: "Always reject",
  kind: "reject_always" as AcpPermissionOptionKind,
});

/**
 * True when this call must never be offered an "always" answer.
 *
 * `ApprovalMeta`'s escalation flags are keryx's standing rule for its own
 * approvers: a destructive command, one that touches the agent's own
 * credentials, one under a `git-publish` pause lease, and one authored after
 * untrusted external content entered the turn are "always prompt, never
 * auto-approve from a saved allowlist, never offer always" (ADR-0009, and
 * `ApprovalMeta`'s own doc comments). An ACP client remembers an
 * `allow_always` answer ITSELF and stops asking, which is exactly the saved
 * allowlist that rule forbids — so the option is not offered at all rather
 * than offered and then quietly ignored.
 *
 * Flow 306 fix (review finding 5): `meta.hookAsk` joins the same floor —
 * `ApprovalMeta.hookAsk`'s own doc comment already commits a `PreToolUse`
 * hook's tightened `ask` to "never satisfied from a saved/session allowlist
 * or an 'always allow' grant", the same posture `publishLease` gets here.
 */
export function permissionIsEscalated(meta?: ApprovalMeta): boolean {
  return (
    meta?.destructive === true ||
    meta?.credentials === true ||
    meta?.publishLease === true ||
    meta?.untrustedOrigin === true ||
    meta?.hookAsk === true ||
    // A subagent's call in a linked project: a client's `allow_always` would answer for that repository.
    meta?.foreignRoot !== undefined ||
    // Flow 486: an `hc run` of an agent is granted per session by the agent loop, never by the client, and
    // `alwaysAsk` is a call only a person may confirm (`hc keys`, `flow confirm`).
    meta?.hcLaunch !== undefined ||
    meta?.alwaysAsk === true ||
    meta?.ownerRisk !== undefined
  );
}

/**
 * Why keryx asks about one call, as the shell profile sends it on the
 * permission request (`toolCall._meta.keryx.reasons`, PR #1213 review
 * security-code-w7 SEC-W7R3-001). Only the reasons that hold are present; an
 * empty object is a routine ask (a gated call in `ask` mode).
 */
export interface AcpPermissionReasons {
  untrustedOrigin?: true;
  credentials?: true;
  destructive?: true;
  publishLease?: true;
  /** `held by @name — "reason"`, when the lease's holder is known. */
  publishLeaseDetail?: string;
  hcLaunch?: true;
  hookAsk?: true;
  alwaysAsk?: true;
  /** What the call risks, as a verb phrase: why it asks its owner in every mode (`ApprovalMeta.ownerRisk`). */
  ownerRisk?: string;
  /** The linked-project folder a subagent's call runs in (`ApprovalMeta.foreignRoot`). */
  foreignRoot?: string;
  /** The work began outside this session's own prompt, so it asks whatever the mode is (`work-origin.ts`). */
  startedFrom?: Exclude<WorkOrigin, "session">;
}

/**
 * A card's second yes (`ApprovalMeta.cardChoice`). Of kind `allow_once`, and offered AFTER the plain one: a client or a
 * remote leg that knows no second button takes the first `allow_once` and gives the plain yes.
 */
export const CARD_CHOICE_OPTION_ID = "allow_once_choice";

/** The reason `origin` gives for asking: none for work of the session's own prompt. */
export function startedFromReason(origin: WorkOrigin | undefined): Pick<AcpPermissionReasons, "startedFrom"> {
  return origin === undefined || origin === "session" ? {} : { startedFrom: origin };
}

/** The escalation reasons `meta` carries — the same fields {@link permissionIsEscalated} reads. */
export function acpPermissionReasons(meta?: ApprovalMeta, origin?: WorkOrigin): AcpPermissionReasons {
  const reasons: AcpPermissionReasons = startedFromReason(origin);
  if (meta === undefined) return reasons;
  if (meta.untrustedOrigin === true) reasons.untrustedOrigin = true;
  if (meta.credentials === true) reasons.credentials = true;
  if (meta.destructive) reasons.destructive = true;
  if (meta.publishLease === true) {
    reasons.publishLease = true;
    if (meta.publishLeaseDetail !== undefined && meta.publishLeaseDetail.length > 0) {
      reasons.publishLeaseDetail = meta.publishLeaseDetail;
    }
  }
  if (meta.hcLaunch !== undefined) reasons.hcLaunch = true;
  if (meta.hookAsk === true) reasons.hookAsk = true;
  if (meta.alwaysAsk === true) reasons.alwaysAsk = true;
  if (meta.ownerRisk !== undefined) reasons.ownerRisk = meta.ownerRisk;
  if (meta.foreignRoot !== undefined) reasons.foreignRoot = meta.foreignRoot;
  return reasons;
}

/**
 * An operator-confirmed card as the shell profile sends it on the permission request
 * (`toolCall._meta.keryx.card`): the yes/no question and the decision lines, exactly as keryx built them from the
 * state on disk. A client that declared `operatorCards` shows this text, not the model's arguments.
 */
export interface AcpOperatorCard {
  title: string;
  lines: string[];
}

/** `ApprovalMeta.card` (title first when it leads the lines) as an {@link AcpOperatorCard}. */
export function acpOperatorCard(card: readonly string[], title?: string): AcpOperatorCard {
  const heading = title ?? card[0] ?? "";
  return { title: heading, lines: card[0] === heading ? card.slice(1) : [...card] };
}

/**
 * The options keryx offers the client for one gated call.
 *
 * Always at least one allow and one reject: a client that can only cancel has
 * no way to say yes, and a request with no options is unrenderable.
 */
export function permissionOptionsFor(meta?: ApprovalMeta): readonly AcpPermissionOption[] {
  // An MCP call keryx may trust for the session (`mcpTrustAvailable`: trust
  // mode, no untrusted content, not annotated destructive) offers that grant.
  // keryx keeps it (`trustedMcpTools`), bound to the tool's definition; the
  // client remembers nothing.
  if (meta?.mcpTrustAvailable === true) {
    return [OPTION_ALLOW_ONCE, OPTION_ALLOW_SESSION, OPTION_REJECT_ONCE, OPTION_REJECT_ALWAYS];
  }
  if (meta?.card !== undefined && meta.cardChoice !== undefined) {
    const choice: AcpPermissionOption = { optionId: CARD_CHOICE_OPTION_ID, name: meta.cardChoice.label, kind: "allow_once" };
    return [OPTION_ALLOW_ONCE, choice, OPTION_REJECT_ONCE, OPTION_REJECT_ALWAYS];
  }
  return permissionIsEscalated(meta)
    ? [OPTION_ALLOW_ONCE, OPTION_REJECT_ONCE, OPTION_REJECT_ALWAYS]
    : [OPTION_ALLOW_ONCE, OPTION_ALLOW_ALWAYS, OPTION_REJECT_ONCE, OPTION_REJECT_ALWAYS];
}

/** The `kind` of the offered option this id names, or `undefined` if keryx never offered it. */
function kindOf(
  optionId: AcpPermissionOptionId,
  options: readonly AcpPermissionOption[],
): AcpPermissionOptionKind | undefined {
  return options.find((option) => option.optionId === optionId)?.kind;
}

/**
 * Turns one client answer into the `ApprovalResponse` keryx's gate understands.
 *
 * `fingerprint` is the one `ApprovalMeta` carried for this exact call. It is
 * echoed back only on `allow_always`, which is the single kind that means
 * "this decision outlives the call": binding it to the action is what stops a
 * stale or mis-routed answer from authorising a different command
 * (`isApprovalFor`). `allow_once` answers with a bare `true` — the historical
 * contract, and there is nothing to bind it to beyond the call it is already
 * inline with.
 *
 * NOTE on what keryx does NOT do with `allow_always`: it stores nothing. The
 * "always" lives in the CLIENT, which answers the next identical request
 * without prompting its user. keryx persisting its own allowlist entry from
 * this wire would recreate the exact pattern
 * `memory/lessons/allowlist-not-a-boundary` records — a remembered glob that
 * reads as a grant — for an answer keryx never showed a human itself.
 */
export function approvalFromPermissionResponse(
  response: AcpRequestPermissionResponse,
  options: readonly AcpPermissionOption[],
  fingerprint?: string,
  /** The call offered the MCP session grant: `allow_always` then means `trustMcpTool`. */
  mcpTrustOffered = false,
): ApprovalResponse {
  // Typed as `unknown` first on purpose: this value came off a wire, and the
  // declared type is what keryx HOPES arrived, not what it can rely on. A
  // client that sends `{}` or `{ outcome: null }` must be denied, not crash
  // the turn with a property read on undefined.
  const raw: unknown = response.outcome;
  if (typeof raw !== "object" || raw === null) {
    return false;
  }
  const outcome = raw as AcpRequestPermissionOutcome;
  if (outcome.outcome !== "selected") {
    // `cancelled` — and anything else that is not a selection.
    return false;
  }
  switch (kindOf(outcome.optionId, options)) {
    case "allow_once":
      return true;
    case "allow_always":
      if (mcpTrustOffered && fingerprint !== undefined) return { approved: true, fingerprint, trustMcpTool: true };
      return fingerprint === undefined ? true : { approved: true, fingerprint };
    default:
      // Both rejections, and an `optionId` keryx never offered: a client that
      // answers with a string of its own invention has not selected an allow,
      // so it gets the same answer as a rejection. Never a pass.
      return false;
  }
}

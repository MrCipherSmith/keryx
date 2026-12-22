import type { AcpClientRequestOutcome } from "./client-requests";
import type { AcpPermissionOption, AcpRequestPermissionResponse } from "./protocol";
import type { PressedApproval } from "../remote/client";
import type { LiveShellDecision } from "../remote-control/live-shell";
import { ProjectedDecision, type DecisionSource } from "./telegram-decision";
import { DESKTOP_ANSWERED } from "./assistant-leg";
import { CARD_CHOICE_OPTION_ID } from "./permission";

/**
 * Race projections of the same host-vetted, one-shot permission request: the desktop's own request, and
 * a Telegram topic and/or a shared Hub session when the caller projects it there. A remote answer can
 * claim only the `allow_once` or the `reject_once` option; the first valid claim settles the decision.
 */
export async function raceProjectedApproval(options: {
  desktop: () => Promise<AcpClientRequestOutcome>;
  /**
   * The desktop's request is closed: `settledBy` names who answered instead, absent when nobody did (`kind` says why);
   * `optionId`, the option that answer picked.
   */
  cancelDesktop: (settledBy: Exclude<DecisionSource, "desktop"> | undefined, kind: "answered" | "expired" | "cancelled", optionId?: string) => void;
  /**
   * The desktop's own request ended with `outcome`; `used` says whether it is the decision's answer (its claim won).
   * Called after the claim, so a caller that records the outcome records what the tool got: an answer that came after
   * the decision settled (elsewhere, past its deadline, the turn gone) is not used.
   */
  desktopSettled?: (outcome: AcpClientRequestOutcome, used: boolean) => void;
  /**
   * Records an answer before it becomes the decision (ADR-0001, review r2): false refuses it, so an answer the request
   * registry did not take (another process settled the record first, the journal could not be read) never runs the tool.
   */
  admit?: (source: DecisionSource, response: AcpRequestPermissionResponse) => boolean;
  /** Telegram projection. Its signal aborts when the decision settles any other way. */
  project?: (signal: AbortSignal, claim: (answer: PressedApproval) => boolean) => boolean;
  /** Hub projection. Its signal aborts as soon as the decision settles, whoever settled it. */
  projectHub?: (signal: AbortSignal, claim: (decision: LiveShellDecision) => boolean) => void;
  /**
   * Assistant leg (flow 540): present only for a session that opted in. The operator's answer arrives through the
   * assistant's broker and may claim only `allow_once` or `reject_once`, like any other remote answer; `choice` marks
   * an allow given with the card's second yes, an `allow_once` of its own. Its signal aborts as soon as the decision
   * settles, whoever settled it.
   */
  assistant?: (signal: AbortSignal, claim: (answer: { decision: "allow" | "deny"; choice?: true }) => boolean) => void;
  current: (source: DecisionSource) => boolean;
  turnSignal: AbortSignal;
  choices: readonly AcpPermissionOption[];
  /** Absent: the decision waits as long as the desktop request does. */
  timeoutMs?: number;
  now?: () => number;
}): Promise<AcpRequestPermissionResponse | undefined> {
  if (options.turnSignal.aborted) return undefined;
  const projection = new AbortController();
  const hubProjection = new AbortController();
  const assistantProjection = new AbortController();
  const isResponse = (value: unknown): value is AcpRequestPermissionResponse => {
    if (typeof value !== "object" || value === null) return false;
    const outcome = (value as { outcome?: unknown }).outcome;
    if (typeof outcome !== "object" || outcome === null) return false;
    const candidate = outcome as { outcome?: unknown; optionId?: unknown };
    return candidate.outcome === "cancelled" || (candidate.outcome === "selected" && options.choices.some((choice) => choice.optionId === candidate.optionId));
  };
  const now = options.now ?? Date.now;
  const decision = new ProjectedDecision<AcpRequestPermissionResponse>({
    deadline: options.timeoutMs === undefined ? Number.POSITIVE_INFINITY : now() + options.timeoutMs,
    now,
    current: options.current,
    validate: isResponse,
    ...(options.admit === undefined ? {} : { admit: options.admit }),
    onSettled: (outcome) => {
      hubProjection.abort();
      // The assistant leg is told when the desktop's card selected an option (flow 541: "answered in the chat").
      const desktopSelected = outcome.kind === "answered" && outcome.source === "desktop" && outcome.value.outcome.outcome === "selected";
      assistantProjection.abort(desktopSelected ? DESKTOP_ANSWERED : undefined);
      if (outcome.kind !== "answered" || outcome.source !== "telegram") {
        // "shell" is what the topic is told for an answer given at the desktop, and it says so in the topic.
        // An answer the operator gave through the assistant (flow 540) was also given elsewhere, not cancelled:
        // its reason is "assistant". remote/client.ts closeByFor knows only "cancelled" and "shell" and turns any
        // other reason into "shell", so the session topic closes it with "Answered in the shell at <time>." (the
        // close text in src/remote/http-surface.ts), not with a text of its own for the assistant.
        // An answer given in the Hub was not given there: its close is the plain one, which claims no origin.
        // The Hub and the session topic never project the same tool (server.ts, the call of this race), but the
        // assistant leg can run beside the session topic for the same ask.
        const source = outcome.kind === "answered" ? outcome.source : undefined;
        projection.abort(source === "desktop" ? "shell" : source === "assistant" ? "assistant" : "cancelled");
      }
      if (outcome.kind !== "answered") options.cancelDesktop(undefined, outcome.kind);
      else if (outcome.source !== "desktop") {
        const picked = outcome.value.outcome;
        options.cancelDesktop(outcome.source, "answered", picked.outcome === "selected" ? picked.optionId : undefined);
      }
    },
  });
  /** The one option a remote answer may select; no other option kind is reachable remotely. */
  const remoteChoice = (allow: boolean): AcpRequestPermissionResponse | undefined => {
    const choice = options.choices.find((item) => item.kind === (allow ? "allow_once" : "reject_once"));
    return choice === undefined ? undefined : { outcome: { outcome: "selected", optionId: choice.optionId } };
  };
  const abort = (): void => decision.cancel();
  options.turnSignal.addEventListener("abort", abort, { once: true });
  if (options.turnSignal.aborted) {
    decision.cancel();
    options.turnSignal.removeEventListener("abort", abort);
    return undefined;
  }
  const desktop = options.desktop();
  void desktop.then((outcome) => {
    const used = outcome.kind === "result" && decision.claim("desktop", outcome.result);
    if (!used) decision.cancel();
    options.desktopSettled?.(outcome, used);
  }, () => decision.cancel());
  options.project?.(projection.signal, (answer) => {
    if (!Number.isSafeInteger(answer.fromId) || (answer.fromId ?? 0) <= 0 || (answer.decision !== "allow" && answer.decision !== "deny")) return false;
    const response = remoteChoice(answer.decision === "allow");
    return response !== undefined && decision.claim("telegram", response);
  });
  options.projectHub?.(hubProjection.signal, (answer) => {
    if (answer !== "allow" && answer !== "deny") return false;
    const response = remoteChoice(answer === "allow");
    return response !== undefined && decision.claim("hub", response);
  });
  options.assistant?.(assistantProjection.signal, (answer) => {
    if (answer.decision !== "allow" && answer.decision !== "deny") return false;
    const second = answer.decision === "allow" && answer.choice === true;
    // A second yes the ask does not offer claims nothing: it is never taken for the plain one.
    if (second && !options.choices.some((item) => item.optionId === CARD_CHOICE_OPTION_ID && item.kind === "allow_once")) return false;
    const response: AcpRequestPermissionResponse | undefined = second
      ? { outcome: { outcome: "selected", optionId: CARD_CHOICE_OPTION_ID } }
      : remoteChoice(answer.decision === "allow");
    return response !== undefined && decision.claim("assistant", response);
  });
  const result = await decision.result;
  options.turnSignal.removeEventListener("abort", abort);
  return result.kind === "answered" ? result.value : undefined;
}

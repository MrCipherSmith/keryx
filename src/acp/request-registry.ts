// Owner-facing client requests through the request registry (assistant v2 P2;
// docs/decisions/assistant-v2/ADR-0001-request-registry.md).
//
// Always on since AV-2.6 (ADR-0001): no other close path is left. Slice 1 wired the assistant chat's own `ask_user`; slice 2 wires every profile's
// `_keryx/ask_user` and `session/request_permission`: the assistant chat's records are `assistant-chat`, every other
// profile's (a project session in Keryx Desktop) are `project-session`. The server tells this bridge when it mints a
// request id (`opened`, `openedPermission`), how the client request ended (`settleFromOutcome`), and when it closes the
// request itself (`close`). Every one of those is one registry transition; the registry's
// `settled` event, not the call site, is what reaches the client: one `_keryx/request` session update the Desktop view
// drops its card on. A Desktop answer that arrives after the close is offered to the registry, which refuses it with
// the state and where it was settled; the bridge hands that text to `refused` and nothing else.

import { ASK_USER_CANCEL, type AskUserRequest } from "../harness/tool/builtin/ask-user-tool";
import { askUserAnswerFromResult } from "./ask-user";
import type { AcpClientRequestOutcome, LateAnswerListener } from "./client-requests";
import { KERYX_REQUEST_UPDATE, type AcpPermissionOption, type AcpRequestRegistryState, type AcpSessionUpdate } from "./protocol";
import {
  fileRequestStore,
  RequestRegistry,
  type RequestDecision,
  type RequestRecord,
  type RequestStore,
  type SettleActor,
  type SettledState,
  type SettleResult,
} from "../assistant/request-registry";

/** Whether the process named by an owner `<pid>/<instance>` is still running. */
export function ownerProcessAlive(owner: string): boolean {
  const pid = Number(owner.split("/")[0]);
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Running under another user: alive, only not ours to signal.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The source kinds whose requests live in one ACP process: nothing can answer them once that process has ended. */
export const IN_PROCESS_SOURCE_KINDS = ["assistant-chat", "project-session"] as const;
export type ClientRequestSourceKind = (typeof IN_PROCESS_SOURCE_KINDS)[number];

export interface ClientRequestBridgeOptions {
  readonly registry: RequestRegistry;
  /** What this connection's requests are: the assistant chat's own, or a project session's. */
  readonly sourceKind?: ClientRequestSourceKind;
  /** Sends one session update to the client. */
  readonly sendUpdate: (sessionId: string, update: AcpSessionUpdate) => void;
  /** A late answer was refused: `message` names the state and where it was settled. */
  readonly refused: (sessionId: string, message: string) => void;
  /**
   * Withdraws the client request still pending under `clientRequestId` (ACP's `$/cancel_request`, with `late` hearing an
   * answer that crosses it). False when it is no longer pending. Absent: the bridge records closes and withdraws nothing.
   */
  readonly withdraw?: (clientRequestId: string, reason: string, late: LateAnswerListener | undefined) => boolean;
}

type Tracked =
  | { readonly kind: "question"; readonly recordId: string; readonly sessionId: string; readonly request: AskUserRequest }
  | {
      readonly kind: "permission";
      readonly recordId: string;
      readonly sessionId: string;
      /** Each offered option's id → what picking it decides (slice 5). */
      readonly decisions: ReadonlyMap<string, RequestDecision>;
    };

/** How a transition is recorded; a permission answer may name the option picked, which the bridge turns into a decision. */
export type BridgeSettleActor = SettleActor & { readonly optionId?: string };

/** What picking an ACP permission option of `kind` decides: `allow_*` allows, `reject_*` denies, anything else says nothing. */
export function permissionDecision(kind: string | undefined): RequestDecision | undefined {
  if (kind?.startsWith("allow") === true) return "allow";
  if (kind?.startsWith("reject") === true) return "deny";
  return undefined;
}

/** The record's state as the `_keryx/request` update and the `_keryx/requests` answer carry it. */
export function registryState(record: RequestRecord): AcpRequestRegistryState {
  const settled = record.state === "open" ? undefined : record.history.at(-1);
  return { id: record.id, kind: record.kind, state: record.state, ...(settled !== undefined ? { settled } : {}) };
}

/** The most client request ids one `_keryx/requests` call may name (a view holds a handful of cards). */
export const REQUEST_QUERY_MAX_IDS = 200;

/** A permission answer that picked an option: an answer, whichever option it was (a reject is an answer too). */
function selectedOption(result: unknown): string | undefined {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return undefined;
  const outcome = (result as { outcome?: unknown }).outcome;
  if (typeof outcome !== "object" || outcome === null) return undefined;
  const { outcome: kind, optionId } = outcome as { outcome?: unknown; optionId?: unknown };
  return kind === "selected" && typeof optionId === "string" ? optionId : undefined;
}

/**
 * What became of an answer offered to a request's record (`ClientRequestBridge.answer`): `recorded` (or nothing to
 * record), `not-pending` (a remote answer that found the client request already answered, so it was not taken), or
 * `refused` with the words the session was told.
 */
export type BridgeAnswer = { readonly kind: "recorded" } | { readonly kind: "not-pending" } | { readonly kind: "refused"; readonly message: string };

export class ClientRequestBridge {
  /** Open records by the client request id they were raised with; an entry goes when its record settles. */
  private readonly tracked = new Map<string, Tracked>();
  private readonly unsubscribe: () => void;
  readonly sourceKind: ClientRequestSourceKind;

  constructor(private readonly options: ClientRequestBridgeOptions) {
    const { registry } = options;
    const sourceKind = (this.sourceKind = options.sourceKind ?? "assistant-chat");
    this.unsubscribe = registry.subscribe((event) => {
      const { record } = event;
      const clientRequestId = record.source.clientRequestId;
      if (event.type !== "settled" || record.source.kind !== sourceKind || record.owner !== registry.owner || clientRequestId === undefined) return;
      // Still tracked: the record was settled by another process (read from the journal), not through this bridge. The
      // client request it raised is withdrawn here, so the card and the tool both follow the record.
      const tracked = this.tracked.get(clientRequestId);
      if (tracked?.recordId === record.id) {
        const late = this.lateAnswer(clientRequestId);
        this.tracked.delete(clientRequestId);
        options.withdraw?.(clientRequestId, record.history.at(-1)?.reason ?? `the request was ${record.state} elsewhere`, late);
      }
      options.sendUpdate(record.source.sessionId, { sessionUpdate: KERYX_REQUEST_UPDATE, requestId: clientRequestId, request: registryState(record) });
    });
  }

  get registry(): RequestRegistry {
    return this.options.registry;
  }

  private get openedBy(): { by: string; where: string } {
    return this.sourceKind === "assistant-chat" ? { by: "assistant", where: "assistant-chat" } : { by: "keryx", where: "project-session" };
  }

  /** The session raised `_keryx/ask_user` `clientRequestId` for `request`: one open record. */
  opened(sessionId: string, clientRequestId: string, request: AskUserRequest, project?: string): void {
    const record = this.options.registry.open({
      source: { kind: this.sourceKind, sessionId, clientRequestId, ...(project ? { project } : {}) },
      kind: "question",
      question: { text: request.question, options: request.options.map((option) => ({ id: option.id, label: option.label })) },
      ...this.openedBy,
    });
    this.tracked.set(clientRequestId, { kind: "question", recordId: record.id, sessionId, request });
  }

  /**
   * The session raised `session/request_permission` `clientRequestId` for the call titled `title`, offering `options`:
   * one open record. The options are kept in memory so an answer is recorded with what it decided.
   */
  openedPermission(sessionId: string, clientRequestId: string, title: string, project?: string, options: readonly Pick<AcpPermissionOption, "optionId" | "kind">[] = []): void {
    const record = this.options.registry.open({
      source: { kind: this.sourceKind, sessionId, clientRequestId, ...(project ? { project } : {}) },
      kind: "permission",
      permission: { title },
      ...this.openedBy,
    });
    const decisions = new Map<string, RequestDecision>();
    for (const option of options) {
      const decision = permissionDecision(option.kind);
      if (decision !== undefined) decisions.set(option.optionId, decision);
    }
    this.tracked.set(clientRequestId, { kind: "permission", recordId: record.id, sessionId, decisions });
  }

  /** The registry id of the open record raised as `clientRequestId`: a broker row the session posts for it links to it. */
  recordIdOf(clientRequestId: string): string | undefined {
    return this.tracked.get(clientRequestId)?.recordId;
  }

  /** Whether `clientRequestId` names a record this bridge opened and that is still open. */
  tracks(clientRequestId: string): boolean {
    return this.tracked.has(clientRequestId);
  }

  /**
   * The one transition of the record behind `clientRequestId`. False when nothing open is tracked under it. A
   * permission answered with `actor.optionId` is recorded with what that option decides (allow / deny).
   */
  settle(clientRequestId: string, to: SettledState, actor: BridgeSettleActor): boolean {
    return this.settleTracked(clientRequestId, to, actor)?.ok === true;
  }

  /** `settle`, with the registry's answer (undefined when nothing open is tracked under `clientRequestId`). */
  private settleTracked(clientRequestId: string, to: SettledState, actor: BridgeSettleActor): SettleResult | undefined {
    const tracked = this.tracked.get(clientRequestId);
    if (tracked === undefined) return undefined;
    this.tracked.delete(clientRequestId);
    return this.options.registry.settle(tracked.recordId, to, this.recorded(tracked, to, actor));
  }

  /**
   * keryx closes the client request `clientRequestId` itself (settled elsewhere, its wait ran out, the turn stopped):
   * the client request is withdrawn first and the record then takes its one transition, whose event is the one word to
   * the client. False, with nothing recorded, when nothing open is tracked under it or the client request is no longer
   * pending (its answer is already on the way and is recorded from the outcome).
   */
  close(clientRequestId: string, to: SettledState, actor: BridgeSettleActor, withdrawReason: string): boolean {
    if (!this.tracked.has(clientRequestId)) return false;
    const { withdraw } = this.options;
    if (withdraw !== undefined && !withdraw(clientRequestId, withdrawReason, this.lateAnswer(clientRequestId))) return false;
    this.settle(clientRequestId, to, actor);
    return true;
  }

  /**
   * An answer is about to become the decision of the client request `clientRequestId` (a raced ask, ADR-0001 review
   * r2): the record takes it first, and the caller uses the answer only when it is `recorded` (also when nothing open
   * is tracked under it: nothing to arbitrate). A remote answer (`withdrawReason` given) withdraws the client request
   * first; `not-pending` when it is no longer pending (Desktop's own answer is on the way and is recorded instead). A refused answer is
   * told to the session (`refused`); a record left open because its journal could not be read is withdrawn, so no
   * surface keeps a card for a request nobody can answer any more.
   */
  answer(clientRequestId: string, actor: BridgeSettleActor, withdrawReason?: string): BridgeAnswer {
    const tracked = this.tracked.get(clientRequestId);
    if (tracked === undefined) return { kind: "recorded" };
    const { withdraw } = this.options;
    if (withdrawReason !== undefined && withdraw !== undefined && !withdraw(clientRequestId, withdrawReason, this.lateAnswer(clientRequestId))) return { kind: "not-pending" };
    const result = this.settleTracked(clientRequestId, "answered", actor);
    if (result === undefined || result.ok) return { kind: "recorded" };
    this.options.refused(tracked.sessionId, result.message);
    if (result.code === "unreadable") this.options.registry.settle(tracked.recordId, "withdrawn", { by: "keryx", where: "keryx", reason: "the request journal could not be read" });
    return { kind: "refused", message: result.message };
  }

  /** `actor` as the registry records it: the option id becomes a decision, on an answered permission only. */
  private recorded(tracked: Tracked, to: SettledState, actor: BridgeSettleActor): SettleActor {
    const { optionId, ...rest } = actor;
    const decision = to === "answered" && tracked.kind === "permission" && optionId !== undefined ? tracked.decisions.get(optionId) : undefined;
    return decision === undefined ? rest : { ...rest, decision };
  }

  /**
   * `_keryx/requests` (slice 5): the registry state of this connection's requests `clientRequestIds` raised on
   * `sessionId`, for a view that was not attached when they settled. Only records this process opened answer: a client
   * request id is per process, so the same id from an earlier process is another request. Ids nothing is known of are
   * left out; open ones are answered too, so the view can tell "still open" from "not known".
   */
  states(sessionId: string, clientRequestIds: readonly string[]): { readonly requestId: string; readonly request: AcpRequestRegistryState }[] {
    const wanted = new Set(clientRequestIds);
    const { registry } = this.options;
    return registry
      .list()
      .filter((record) => record.owner === registry.owner && record.source.kind === this.sourceKind && record.source.sessionId === sessionId)
      .filter((record) => record.source.clientRequestId !== undefined && wanted.has(record.source.clientRequestId))
      .map((record) => ({ requestId: record.source.clientRequestId as string, request: registryState(record) }));
  }

  /** Whether a client result for `tracked` is a real answer (not a decline or a dismissal). */
  private isAnswer(tracked: Tracked, result: unknown): boolean {
    return tracked.kind === "question" ? askUserAnswerFromResult(result, tracked.request) !== ASK_USER_CANCEL : selectedOption(result) !== undefined;
  }

  /**
   * How the client request ended, as a transition, and the outcome the caller must act on. A record already settled
   * (closed by keryx first) is left as it is and the outcome passes through. A Desktop answer the registry refuses
   * (another process settled the record first, or the journal could not be read) is not delivered: `refused` hears
   * why, and the caller gets a `closed` outcome, so a permission is denied and a question declined.
   * `unused`: the caller could not use a Desktop answer (the decision it raced in had settled or gone stale), so the
   * record is closed as `unused` says instead of `answered`: it follows what the tool got, not what Desktop sent.
   */
  settleFromOutcome(clientRequestId: string, outcome: AcpClientRequestOutcome, unused?: SettleActor): AcpClientRequestOutcome {
    const tracked = this.tracked.get(clientRequestId);
    if (tracked === undefined) return outcome;
    if (outcome.kind === "result") {
      if (this.isAnswer(tracked, outcome.result)) {
        if (unused !== undefined) this.settleTracked(clientRequestId, "withdrawn", unused);
        else {
          const optionId = tracked.kind === "permission" ? selectedOption(outcome.result) : undefined;
          const answered = this.answer(clientRequestId, { by: "owner", where: "desktop", ...(optionId !== undefined ? { optionId } : {}) });
          if (answered.kind === "refused") return { kind: "closed", reason: answered.message };
        }
      }
      // Desktop answers a declined card and one its own view dropped alike (ADR-0001, open question 1).
      else this.settle(clientRequestId, "withdrawn", { by: "owner", where: "desktop", reason: "declined or dismissed in Desktop" });
    } else if (outcome.kind === "error") {
      this.settle(clientRequestId, "withdrawn", { by: "desktop", where: "desktop", reason: `refused by the client (${outcome.error.code})` });
    } else {
      this.settle(clientRequestId, "withdrawn", { by: "keryx", where: "keryx", reason: outcome.reason });
    }
    return outcome;
  }

  /**
   * The listener for a client answer that crosses the withdrawal of `clientRequestId`: a real answer is offered to the
   * registry and refused there (the record is no longer open), and `refused` hears why. A decline is not an answer.
   */
  lateAnswer(clientRequestId: string): LateAnswerListener | undefined {
    const tracked = this.tracked.get(clientRequestId);
    if (tracked === undefined) return undefined;
    return (outcome) => {
      if (outcome.kind !== "result" || !this.isAnswer(tracked, outcome.result)) return;
      const result = this.options.registry.settle(tracked.recordId, "answered", { by: "owner", where: "desktop" });
      if (!result.ok) this.options.refused(tracked.sessionId, result.message);
    };
  }

  dispose(): void {
    this.unsubscribe();
    this.stopFollowing?.();
    this.tracked.clear();
  }

  /** Stops tailing the journal (set by `startClientRequestBridge`). */
  stopFollowing: (() => void) | undefined;
}

/**
 * The bridge over the journal in `dir` (the `keryxConfigDir` seam), with the open in-process requests (chat and project
 * session alike) of processes that have ended expired first: nothing can answer them any more. Journal problems go to
 * `logError`.
 */
export function startClientRequestBridge(input: {
  readonly dir?: string;
  readonly store?: RequestStore;
  readonly sourceKind?: ClientRequestSourceKind;
  readonly sendUpdate: ClientRequestBridgeOptions["sendUpdate"];
  readonly refused: ClientRequestBridgeOptions["refused"];
  readonly withdraw?: ClientRequestBridgeOptions["withdraw"];
  readonly logError: (message: string) => void;
  readonly isLive?: (owner: string) => boolean;
}): ClientRequestBridge {
  const { registry, problems } = RequestRegistry.load(input.store ?? fileRequestStore(input.dir), { onJournalError: input.logError });
  for (const problem of problems) input.logError(`request registry: ${problem}`);
  registry.expireOrphans(IN_PROCESS_SOURCE_KINDS, input.isLive ?? ownerProcessAlive);
  const bridge = new ClientRequestBridge({
    registry,
    ...(input.sourceKind !== undefined ? { sourceKind: input.sourceKind } : {}),
    sendUpdate: input.sendUpdate,
    refused: input.refused,
    ...(input.withdraw !== undefined ? { withdraw: input.withdraw } : {}),
  });
  // Other processes' transitions reach this one as they are written (AV-2.3), not at the next restart.
  bridge.stopFollowing = registry.follow();
  return bridge;
}

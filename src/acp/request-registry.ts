// The assistant chat's own `ask_user` through the request registry (assistant v2 P2, slice 1;
// docs/decisions/assistant-v2/ADR-0001-request-registry.md).
//
// Behind `KERYX_REQUEST_REGISTRY=1`, for the `assistant` profile only. The server tells this bridge when it mints a
// `_keryx/ask_user` id (`opened`), how the client request ended (`settleFromOutcome`), and when it closes the request
// itself (`settle`, from `closeClientRequest`). Every one of those is one registry transition; the registry's
// `settled` event, not the call site, is what reaches the client: one `_keryx/request` session update the assistant
// chat in Desktop drops its card on. A Desktop answer that arrives after the close is offered to the registry, which
// refuses it with the state and where it was settled; the bridge hands that text to `refused` and nothing else.

import { ASK_USER_CANCEL, type AskUserRequest } from "../harness/tool/builtin/ask-user-tool";
import { askUserAnswerFromResult } from "./ask-user";
import type { AcpClientRequestOutcome, LateAnswerListener } from "./client-requests";
import { KERYX_REQUEST_UPDATE, type AcpSessionUpdate } from "./protocol";
import { fileRequestStore, RequestRegistry, type RequestStore, type SettleActor, type SettledState } from "../assistant/request-registry";

/** The flag that turns the registry on (ADR-0001, migration). Only the exact value `1` counts. */
export const REQUEST_REGISTRY_ENV = "KERYX_REQUEST_REGISTRY";

export function requestRegistryEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[REQUEST_REGISTRY_ENV]?.trim() === "1";
}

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

export interface AskUserRequestBridgeOptions {
  readonly registry: RequestRegistry;
  /** Sends one session update to the client. */
  readonly sendUpdate: (sessionId: string, update: AcpSessionUpdate) => void;
  /** A late answer was refused: `message` names the state and where it was settled. */
  readonly refused: (sessionId: string, message: string) => void;
}

interface Tracked {
  readonly recordId: string;
  readonly sessionId: string;
  readonly request: AskUserRequest;
}

export class AskUserRequestBridge {
  /** Open records by the client request id they were raised with; an entry goes when its record settles. */
  private readonly tracked = new Map<string, Tracked>();
  private readonly unsubscribe: () => void;

  constructor(private readonly options: AskUserRequestBridgeOptions) {
    const { registry } = options;
    this.unsubscribe = registry.subscribe((event) => {
      const { record } = event;
      const clientRequestId = record.source.clientRequestId;
      if (event.type !== "settled" || record.source.kind !== "assistant-chat" || record.owner !== registry.owner || clientRequestId === undefined) return;
      const settled = record.history.at(-1);
      options.sendUpdate(record.source.sessionId, {
        sessionUpdate: KERYX_REQUEST_UPDATE,
        requestId: clientRequestId,
        request: { id: record.id, kind: record.kind, state: record.state, ...(settled !== undefined ? { settled } : {}) },
      });
    });
  }

  get registry(): RequestRegistry {
    return this.options.registry;
  }

  /** The chat raised `_keryx/ask_user` `clientRequestId` for `request`: one open record. */
  opened(sessionId: string, clientRequestId: string, request: AskUserRequest): void {
    const record = this.options.registry.open({
      source: { kind: "assistant-chat", sessionId, clientRequestId },
      kind: "question",
      question: { text: request.question, options: request.options.map((option) => ({ id: option.id, label: option.label })) },
      by: "assistant",
      where: "assistant-chat",
    });
    this.tracked.set(clientRequestId, { recordId: record.id, sessionId, request });
  }

  /** Whether `clientRequestId` names a record this bridge opened and that is still open. */
  tracks(clientRequestId: string): boolean {
    return this.tracked.has(clientRequestId);
  }

  /** The one transition of the record behind `clientRequestId`. False when nothing open is tracked under it. */
  settle(clientRequestId: string, to: SettledState, actor: SettleActor): boolean {
    const tracked = this.tracked.get(clientRequestId);
    if (tracked === undefined) return false;
    this.tracked.delete(clientRequestId);
    return this.options.registry.settle(tracked.recordId, to, actor).ok;
  }

  /** How the client request ended, as a transition. A record already settled (closed by keryx first) is left as it is. */
  settleFromOutcome(clientRequestId: string, outcome: AcpClientRequestOutcome): void {
    const tracked = this.tracked.get(clientRequestId);
    if (tracked === undefined) return;
    if (outcome.kind === "result") {
      if (askUserAnswerFromResult(outcome.result, tracked.request) !== ASK_USER_CANCEL) this.settle(clientRequestId, "answered", { by: "owner", where: "desktop" });
      // Desktop answers a declined card and one its own view dropped alike (ADR-0001, open question 1).
      else this.settle(clientRequestId, "withdrawn", { by: "owner", where: "desktop", reason: "declined or dismissed in Desktop" });
    } else if (outcome.kind === "error") {
      this.settle(clientRequestId, "withdrawn", { by: "desktop", where: "desktop", reason: `refused by the client (${outcome.error.code})` });
    } else {
      this.settle(clientRequestId, "withdrawn", { by: "keryx", where: "keryx", reason: outcome.reason });
    }
  }

  /**
   * The listener for a client answer that crosses the withdrawal of `clientRequestId`: a real answer is offered to the
   * registry and refused there (the record is no longer open), and `refused` hears why. A decline is not an answer.
   */
  lateAnswer(clientRequestId: string): LateAnswerListener | undefined {
    const tracked = this.tracked.get(clientRequestId);
    if (tracked === undefined) return undefined;
    return (outcome) => {
      if (outcome.kind !== "result" || askUserAnswerFromResult(outcome.result, tracked.request) === ASK_USER_CANCEL) return;
      const result = this.options.registry.settle(tracked.recordId, "answered", { by: "owner", where: "desktop" });
      if (!result.ok) this.options.refused(tracked.sessionId, result.message);
    };
  }

  dispose(): void {
    this.unsubscribe();
    this.tracked.clear();
  }
}

/**
 * The bridge over the journal in `dir` (the `keryxConfigDir` seam), with the open chat questions of processes that
 * have ended expired first: nothing can answer them any more. Journal problems go to `logError`.
 */
export function startAskUserRequestBridge(input: {
  readonly dir?: string;
  readonly store?: RequestStore;
  readonly sendUpdate: AskUserRequestBridgeOptions["sendUpdate"];
  readonly refused: AskUserRequestBridgeOptions["refused"];
  readonly logError: (message: string) => void;
  readonly isLive?: (owner: string) => boolean;
}): AskUserRequestBridge {
  const { registry, problems } = RequestRegistry.load(input.store ?? fileRequestStore(input.dir), { onJournalError: input.logError });
  for (const problem of problems) input.logError(`request registry: ${problem}`);
  registry.expireOrphans(["assistant-chat"], input.isLive ?? ownerProcessAlive);
  return new AskUserRequestBridge({ registry, sendUpdate: input.sendUpdate, refused: input.refused });
}

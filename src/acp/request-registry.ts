// Owner-facing client requests through the request registry (assistant v2 P2;
// docs/decisions/assistant-v2/ADR-0001-request-registry.md).
//
// On by default (`KERYX_REQUEST_REGISTRY=0` turns it off). Slice 1 wired the assistant chat's own `ask_user`; slice 2 wires every profile's
// `_keryx/ask_user` and `session/request_permission`: the assistant chat's records are `assistant-chat`, every other
// profile's (a project session in Keryx Desktop) are `project-session`. The server tells this bridge when it mints a
// request id (`opened`, `openedPermission`), how the client request ended (`settleFromOutcome`), and when it closes the
// request itself (`settle`, from `closeClientRequest`). Every one of those is one registry transition; the registry's
// `settled` event, not the call site, is what reaches the client: one `_keryx/request` session update the Desktop view
// drops its card on. A Desktop answer that arrives after the close is offered to the registry, which refuses it with
// the state and where it was settled; the bridge hands that text to `refused` and nothing else.

import { ASK_USER_CANCEL, type AskUserRequest } from "../harness/tool/builtin/ask-user-tool";
import { askUserAnswerFromResult } from "./ask-user";
import type { AcpClientRequestOutcome, LateAnswerListener } from "./client-requests";
import { KERYX_REQUEST_UPDATE, type AcpSessionUpdate } from "./protocol";
import { fileRequestStore, RequestRegistry, type RequestStore, type SettleActor, type SettledState } from "../assistant/request-registry";

/**
 * The registry's switch (ADR-0001, migration). On by default; only the exact value `0` turns it off, the way back to
 * the v1 close paths while they still exist.
 */
export const REQUEST_REGISTRY_ENV = "KERYX_REQUEST_REGISTRY";

export function requestRegistryEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env[REQUEST_REGISTRY_ENV]?.trim() !== "0";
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
}

type Tracked =
  | { readonly kind: "question"; readonly recordId: string; readonly sessionId: string; readonly request: AskUserRequest }
  | { readonly kind: "permission"; readonly recordId: string; readonly sessionId: string };

/** A permission answer that picked an option: an answer, whichever option it was (a reject is an answer too). */
function selectedOption(result: unknown): string | undefined {
  if (typeof result !== "object" || result === null || Array.isArray(result)) return undefined;
  const outcome = (result as { outcome?: unknown }).outcome;
  if (typeof outcome !== "object" || outcome === null) return undefined;
  const { outcome: kind, optionId } = outcome as { outcome?: unknown; optionId?: unknown };
  return kind === "selected" && typeof optionId === "string" ? optionId : undefined;
}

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

  /** The session raised `session/request_permission` `clientRequestId` for the call titled `title`: one open record. */
  openedPermission(sessionId: string, clientRequestId: string, title: string, project?: string): void {
    const record = this.options.registry.open({
      source: { kind: this.sourceKind, sessionId, clientRequestId, ...(project ? { project } : {}) },
      kind: "permission",
      permission: { title },
      ...this.openedBy,
    });
    this.tracked.set(clientRequestId, { kind: "permission", recordId: record.id, sessionId });
  }

  /** The registry id of the open record raised as `clientRequestId`: a broker row the session posts for it links to it. */
  recordIdOf(clientRequestId: string): string | undefined {
    return this.tracked.get(clientRequestId)?.recordId;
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

  /** Whether a client result for `tracked` is a real answer (not a decline or a dismissal). */
  private isAnswer(tracked: Tracked, result: unknown): boolean {
    return tracked.kind === "question" ? askUserAnswerFromResult(result, tracked.request) !== ASK_USER_CANCEL : selectedOption(result) !== undefined;
  }

  /**
   * How the client request ended, as a transition. A record already settled (closed by keryx first) is left as it is.
   * `unused`: the caller could not use a Desktop answer (the decision it raced in had settled or gone stale), so the
   * record is closed as `unused` says instead of `answered`: it follows what the tool got, not what Desktop sent.
   */
  settleFromOutcome(clientRequestId: string, outcome: AcpClientRequestOutcome, unused?: SettleActor): void {
    const tracked = this.tracked.get(clientRequestId);
    if (tracked === undefined) return;
    if (outcome.kind === "result") {
      if (this.isAnswer(tracked, outcome.result)) this.settle(clientRequestId, unused === undefined ? "answered" : "withdrawn", unused ?? { by: "owner", where: "desktop" });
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
      if (outcome.kind !== "result" || !this.isAnswer(tracked, outcome.result)) return;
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
  readonly logError: (message: string) => void;
  readonly isLive?: (owner: string) => boolean;
}): ClientRequestBridge {
  const { registry, problems } = RequestRegistry.load(input.store ?? fileRequestStore(input.dir), { onJournalError: input.logError });
  for (const problem of problems) input.logError(`request registry: ${problem}`);
  registry.expireOrphans(IN_PROCESS_SOURCE_KINDS, input.isLive ?? ownerProcessAlive);
  return new ClientRequestBridge({
    registry,
    ...(input.sourceKind !== undefined ? { sourceKind: input.sourceKind } : {}),
    sendUpdate: input.sendUpdate,
    refused: input.refused,
  });
}

import { LIMITS, validateControl, type Control } from "../../remote-control/protocol";
import { fail } from "../domain";
import type { QueueRow, StoredCommand } from "./model";
import type { RemoteRepository } from "./storage";

/** A queue item's request with the control shape it has. */
export type ParsedQueueRequest = { shape: "MessageSubmit"; request: Control["MessageSubmit"] } | { shape: "ConfigChange"; request: Control["ConfigChange"] }
  | { shape: "CommandInvoke"; request: Control["CommandInvoke"] };

/** The control shape each queue item kind is delivered with. */
const OWN_SHAPE = { message: "MessageSubmit", config: "ConfigChange", command: "CommandInvoke" } as const;

/** The request of a queue item, read as whichever queue request shape it has (the shapes are disjoint). */
export function parseQueueRequest(request: unknown): ParsedQueueRequest | undefined {
  const message = validateControl("MessageSubmit", request); if (message.ok) return { shape: "MessageSubmit", request: message.value };
  const config = validateControl("ConfigChange", request); if (config.ok) return { shape: "ConfigChange", request: config.value };
  const command = validateControl("CommandInvoke", request); if (command.ok) return { shape: "CommandInvoke", request: command.value };
  return undefined;
}

/**
 * Review r5 root B: whether a projected queue item's request is not of its own kind's shape. A machine before the RR-201 host
 * fix lowered a `reasoning`, `model` or routing CommandInvoke sent with `queue-at-idle` and queued it as a `config` item. The
 * Hub projects such an item with the request its operation holds, so the queue lists it and the operator can remove it. It is
 * never delivered under its kind (the drain reads a head's request as its own kind's shape, which refuses it), never edited,
 * and it fences the queue behind it, as it does on the machine, until it is removed.
 */
export function misfiledQueueRow(row: Pick<QueueRow, "item" | "request">): boolean {
  return parseQueueRequest(row.request)?.shape !== OWN_SHAPE[row.item.kind];
}

/** The items the machine still holds, queued and suspended alike: what the host counts against its own queue limit (host.ts pendingQueueCount). */
export function queueBacklog(repo: RemoteRepository, sessionId: string): QueueRow[] {
  return repo.all<QueueRow>("remote_queue", { sessionId }).filter((row) => row.item.state === "queued" || row.item.state === "suspended");
}
/** Review r7: a full queue is refused here, before a command is sent that the host could only refuse. */
export function requireQueueRoom(backlog: readonly QueueRow[]): void {
  if (backlog.length >= LIMITS.pendingSessionItems) fail(413, "quota-exceeded", "Session queue is full");
}
/**
 * Review r7: whether an item's admission is still in flight. A command that has ended no longer claims its item, whatever its outcome, so
 * a session an earlier release left with a dead claim at its queue head can be cleared by removing that item.
 */
export function claimedQueueRow(repo: RemoteRepository, row: Pick<QueueRow, "admissionCommandId">): boolean {
  if (row.admissionCommandId === undefined) return false;
  const status = repo.get<StoredCommand>("remote_command", row.admissionCommandId)?.status;
  return status === undefined || !["applied", "not-applied", "rejected", "expired-unconfirmed"].includes(status);
}

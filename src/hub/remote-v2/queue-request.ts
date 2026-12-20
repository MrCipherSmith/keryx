import { validateControl, type Control } from "../../remote-control/protocol";
import type { QueueRow } from "./model";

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

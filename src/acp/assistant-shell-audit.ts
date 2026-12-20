// The assistant chat's `shell_exec`, and its subagents', written to the shell audit journal (assistant v2 P4; ADR-0003).
//
// A tap on one turn's ACP io (`createAcpAgentIo`): `onToolCall` notes a `shell_exec`, the approval hooks say how it was
// let run (`onAutoApproved`: by the permission mode; `requestApproval`: answered on a card, whose client request id the
// server's permission asker reports through `cardRaised`), and `onToolResult` closes it. The journal gets a `start`
// line when the command is let run and an `end` line with its result; a card the owner refused gets both at once, as
// `refused`. Every original hook still runs, first and unchanged: the tap only listens, and a journal failure is
// logged by the journal, never thrown into the turn.
//
// A `general` subagent runs under the chat's gate: its asks reach this io's approval hooks marked `meta.subagent` (with
// its worker id, `meta.subagentId`), but its own calls and results go to the child's io. `spawn_subagent` reports those
// to `subagents` (the gate's `observeTool`, handed in by `withSubagentToolObserver`), so a child's command is recorded
// like the chat's own, with the child named on the record.
//
// Calls are paired the way `agent-io.ts` pairs them (its F-3 note): by tool name and the exact argument string, oldest
// first; a subagent's, also by the child that made it.

import type { ApprovalResponse } from "../commands/agent";
import type { InteractiveTool, InteractiveToolResult, ShellRunFacts, SubagentIdentity, SubagentToolObserver } from "../harness/tool/builtin/interactive-tools";
import type { ShellAuditApproval, ShellAuditJournal, ShellAuditStatus, ShellAuditSubagent } from "../assistant/shell-audit";
import type { AcpAgentIo } from "./agent-io";
import type { AcpRequestRegistryState } from "./protocol";

const SHELL_TOOL = "shell_exec";

export interface ShellAuditTapOptions {
  readonly journal: ShellAuditJournal;
  readonly sessionId: string;
  /** The chat turn this io serves, written on every record of the turn (its subagents' too). */
  readonly turnId?: string;
  /** The folder the session's `shell_exec` runs in. */
  readonly cwd: () => string;
  /** The registry record of the card raised as client request `requestId`, in any state; undefined with the registry off. */
  readonly cardRecord: (requestId: string) => AcpRequestRegistryState | undefined;
}

interface PendingShellCall {
  readonly input: string;
  /** Adopted by `onToolCall`; an entry an approval opened first waits for it (agent-io.ts, F-3). */
  claimed: boolean;
  /** The subagent that made the call; absent for the chat's own. */
  who?: SubagentIdentity;
  /** The audit id, once the command was let run. */
  auditId?: string;
  /** The card's client request id, when one was raised. */
  requestId?: string;
  /** The card as read at start, to tell at the end whether it settled since. */
  approval?: ShellAuditApproval;
  /** Refused on its card: already written in full, and its result is dropped. */
  refused?: boolean;
}

export interface ShellAuditTap {
  /** The server's permission asker raised a card as client request `requestId` for `tool` with `input`. */
  cardRaised(tool: string, input: string, requestId: string): void;
  /** Wraps `io`'s tool and approval hooks in place. */
  attach(io: AcpAgentIo): void;
  /** What the turn's subagents report of their own calls (`parentGate.observeTool`). */
  readonly subagents: SubagentToolObserver;
}

function approvedOf(response: ApprovalResponse): boolean {
  return typeof response === "boolean" ? response : response.approved;
}

function commandOf(input: string): string {
  try {
    const parsed = JSON.parse(input) as unknown;
    if (typeof parsed === "object" && parsed !== null && typeof (parsed as { command?: unknown }).command === "string") return (parsed as { command: string }).command;
  } catch {
    // Not JSON: the raw argument string is still what was asked for.
  }
  return input;
}

/** The card as the registry has it now: where and by whom it was settled, and what it decided. */
function cardApproval(requestId: string | undefined, record: AcpRequestRegistryState | undefined): ShellAuditApproval {
  const settled = record?.settled;
  return {
    via: "card",
    ...(requestId !== undefined ? { requestId } : {}),
    ...(record !== undefined ? { recordId: record.id } : {}),
    ...(settled !== undefined
      ? { by: settled.by, where: settled.where, at: settled.at, ...(settled.decision !== undefined ? { decision: settled.decision } : {}) }
      : {}),
  };
}

function statusOf(run: ShellRunFacts | undefined, isError: boolean): ShellAuditStatus {
  if (run !== undefined) return run.status;
  // A result without facts: a tool that threw (the loop's own error result) or a runner that reports none.
  return isError ? "unknown" : "exited";
}

function subagentOf(who: SubagentIdentity): ShellAuditSubagent {
  return { id: who.id, label: who.label, mode: who.mode, ...(who.spawnToolCallId !== undefined ? { spawnToolCallId: who.spawnToolCallId } : {}) };
}

/**
 * `spawn_subagent`, handing `observer` to the children it starts under the parent's gate. A server re-wraps its tools
 * every turn, so an observer an outer (newer) wrapper already set is left in place: the current turn's tap wins.
 */
export function withSubagentToolObserver(tool: InteractiveTool, observer: SubagentToolObserver): InteractiveTool {
  return {
    ...tool,
    invoke: (input, ctx) => {
      const gate = ctx?.parentGate;
      return tool.invoke(input, gate === undefined || gate.observeTool !== undefined ? ctx : { ...ctx, parentGate: { ...gate, observeTool: observer } });
    },
  };
}

export function createShellAuditTap(options: ShellAuditTapOptions): ShellAuditTap {
  /** The chat's own calls, and its subagents', kept apart: a child's call never closes the chat's, nor the reverse. */
  const chat: PendingShellCall[] = [];
  const children: PendingShellCall[] = [];
  /** Card request ids by argument string, oldest first, until an approval takes them. */
  const cards = new Map<string, string[]>();
  let modeOf = (): string => "ask";

  const openEntry = (list: PendingShellCall[], input: string, claimed: boolean, who?: SubagentIdentity): PendingShellCall => {
    const entry: PendingShellCall = { input, claimed, ...(who !== undefined ? { who } : {}) };
    list.push(entry);
    return entry;
  };

  /**
   * The entry an approval of `input` belongs to: one not let run yet (a subagent's: of the child that asked), else a
   * new one ahead of its `onToolCall`.
   */
  const entryForApproval = (input: string, subagentId: string | undefined, subagent: boolean): PendingShellCall => {
    const list = subagent ? children : chat;
    const found = list.find((entry) => entry.input === input && entry.auditId === undefined && entry.refused !== true &&
      (subagentId === undefined || entry.who === undefined || entry.who.id === subagentId));
    if (found !== undefined) return found;
    // A child's ask always follows its own `onToolCall`; one that did not is still recorded, under the id it gave.
    const who = subagent ? { id: subagentId ?? "unknown", label: subagentId ?? "unknown", mode: "unknown", cwd: options.cwd() } : undefined;
    return openEntry(list, input, false, who);
  };

  const takeCard = (input: string): string | undefined => {
    const queue = cards.get(input);
    const requestId = queue?.shift();
    if (queue !== undefined && queue.length === 0) cards.delete(input);
    return requestId;
  };

  const start = (entry: PendingShellCall, approval: ShellAuditApproval): string =>
    options.journal.start({
      sessionId: options.sessionId,
      ...(options.turnId !== undefined ? { turnId: options.turnId } : {}),
      ...(entry.who !== undefined ? { subagent: subagentOf(entry.who) } : {}),
      command: commandOf(entry.input),
      cwd: entry.who?.cwd ?? options.cwd(),
      mode: modeOf(),
      approval,
    });

  const noteCall = (list: PendingShellCall[], input: string, who?: SubagentIdentity): void => {
    const ahead = list.find((entry) => !entry.claimed && entry.input === input && (who === undefined || entry.who?.id === who.id));
    if (ahead !== undefined) ahead.claimed = true;
    else openEntry(list, input, true, who);
  };

  const finish = (entry: PendingShellCall | undefined, result: InteractiveToolResult): void => {
    if (entry === undefined || entry.auditId === undefined || entry.refused === true) return;
    const run = result.shellRun;
    // A card still open at start (it settles right after the race claims it) is read again now.
    const later = entry.approval?.via === "card" && entry.approval.where === undefined && entry.requestId !== undefined
      ? cardApproval(entry.requestId, options.cardRecord(entry.requestId))
      : undefined;
    options.journal.end(entry.auditId, {
      status: statusOf(run, result.isError),
      isError: result.isError,
      output: result.spill?.full ?? result.output,
      ...(run?.outputBytes !== undefined ? { outputBytes: run.outputBytes } : {}),
      ...(run?.exitCode !== undefined ? { exitCode: run.exitCode } : {}),
      ...(run?.killReason !== undefined ? { killReason: run.killReason } : {}),
      ...(run?.taskId !== undefined ? { taskId: run.taskId } : {}),
      ...(later?.where !== undefined ? { approval: later } : {}),
    });
  };

  return {
    cardRaised: (tool, input, requestId) => {
      if (tool !== SHELL_TOOL) return;
      const queue = cards.get(input) ?? [];
      queue.push(requestId);
      cards.set(input, queue);
    },
    subagents: {
      onToolCall: (name, input, who) => {
        if (name === SHELL_TOOL) noteCall(children, input, who);
      },
      onToolResult: (name, result, who) => {
        if (name !== SHELL_TOOL) return;
        // The child's oldest call seen start; with none claimed, its oldest entry (refused before its onToolCall).
        const claimed = children.findIndex((entry) => entry.claimed && entry.who?.id === who.id);
        const index = claimed >= 0 ? claimed : children.findIndex((entry) => entry.who?.id === who.id);
        if (index < 0) return;
        const [entry] = children.splice(index, 1);
        finish(entry, result);
      },
    },
    attach: (io) => {
      modeOf = () => io.permissionMode?.() ?? "ask";
      const onToolCall = io.onToolCall;
      io.onToolCall = (name, input) => {
        onToolCall?.(name, input);
        if (name === SHELL_TOOL) noteCall(chat, input);
      };

      const onAutoApproved = io.onAutoApproved;
      if (onAutoApproved !== undefined) {
        io.onAutoApproved = (tool, input, meta) => {
          onAutoApproved(tool, input, meta);
          if (tool !== SHELL_TOOL) return;
          const entry = entryForApproval(input, meta?.subagentId, meta?.subagent === true);
          entry.approval = { via: "mode" };
          entry.auditId = start(entry, entry.approval);
        };
      }

      const requestApproval = io.requestApproval;
      if (requestApproval !== undefined) {
        io.requestApproval = async (tool, input, meta) => {
          const response = await requestApproval(tool, input, meta);
          if (tool !== SHELL_TOOL) return response;
          const subagent = meta?.subagent === true;
          const requestId = takeCard(input);
          const entry = entryForApproval(input, meta?.subagentId, subagent);
          if (requestId !== undefined) entry.requestId = requestId;
          entry.approval = cardApproval(requestId, requestId === undefined ? undefined : options.cardRecord(requestId));
          entry.auditId = start(entry, entry.approval);
          // A child runs its call only on a plain yes (spawn-subagent-tool.ts, `childApprove`).
          if (subagent ? response !== true : !approvedOf(response)) {
            // Nothing runs: the record is complete now, and the refusal the loop reports next is dropped.
            entry.refused = true;
            options.journal.end(entry.auditId, { status: "refused", isError: true, output: "" });
          }
          return response;
        };
      }

      const onToolResult = io.onToolResult;
      io.onToolResult = (name, result, hostTool) => {
        onToolResult?.(name, result, hostTool);
        if (name !== SHELL_TOOL) return;
        // The oldest call seen start, as agent-io.ts closes it; with none claimed, the head (refused before onToolCall).
        const claimed = chat.findIndex((entry) => entry.claimed);
        const [entry] = chat.splice(claimed >= 0 ? claimed : 0, 1);
        finish(entry, result);
      };
    },
  };
}

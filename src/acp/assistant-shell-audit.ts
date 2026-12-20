// The assistant chat's `shell_exec`, written to the shell audit journal (assistant v2 P4, AV-4.3; ADR-0003).
//
// A tap on one turn's ACP io (`createAcpAgentIo`): `onToolCall` notes a `shell_exec`, the approval hooks say how it was
// let run (`onAutoApproved`: by the permission mode; `requestApproval`: answered on a card, whose client request id the
// server's permission asker reports through `cardRaised`), and `onToolResult` closes it. The journal gets a `start`
// line when the command is let run and an `end` line with its result; a card the owner refused gets both at once, as
// `refused`. Every original hook still runs, first and unchanged: the tap only listens, and a journal failure is
// logged by the journal, never thrown into the turn.
//
// Calls are paired the way `agent-io.ts` pairs them (its F-3 note): by tool name and the exact argument string, oldest
// first. A subagent's calls (`meta.subagent`) are not this turn's: their results go to the child's own io, so they are
// left out (ADR-0003, "subagents").

import type { ApprovalResponse } from "../commands/agent";
import type { ShellRunFacts } from "../harness/tool/builtin/interactive-tools";
import type { ShellAuditApproval, ShellAuditJournal, ShellAuditStatus } from "../assistant/shell-audit";
import type { AcpAgentIo } from "./agent-io";
import type { AcpRequestRegistryState } from "./protocol";

const SHELL_TOOL = "shell_exec";

export interface ShellAuditTapOptions {
  readonly journal: ShellAuditJournal;
  readonly sessionId: string;
  /** The folder the session's `shell_exec` runs in. */
  readonly cwd: () => string;
  /** The registry record of the card raised as client request `requestId`, in any state; undefined with the registry off. */
  readonly cardRecord: (requestId: string) => AcpRequestRegistryState | undefined;
}

interface PendingShellCall {
  readonly input: string;
  /** Adopted by `onToolCall`; an entry an approval opened first waits for it (agent-io.ts, F-3). */
  claimed: boolean;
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

export function createShellAuditTap(options: ShellAuditTapOptions): ShellAuditTap {
  const pending: PendingShellCall[] = [];
  /** Card request ids by argument string, oldest first, until an approval takes them. */
  const cards = new Map<string, string[]>();

  const openEntry = (input: string, claimed: boolean): PendingShellCall => {
    const entry: PendingShellCall = { input, claimed };
    pending.push(entry);
    return entry;
  };

  /** The entry an approval of `input` belongs to: one not let run yet, else a new one ahead of its `onToolCall`. */
  const entryForApproval = (input: string): PendingShellCall =>
    pending.find((entry) => entry.input === input && entry.auditId === undefined && entry.refused !== true) ?? openEntry(input, false);

  const takeCard = (input: string): string | undefined => {
    const queue = cards.get(input);
    const requestId = queue?.shift();
    if (queue !== undefined && queue.length === 0) cards.delete(input);
    return requestId;
  };

  const start = (entry: PendingShellCall, mode: string, approval: ShellAuditApproval): string =>
    options.journal.start({ sessionId: options.sessionId, command: commandOf(entry.input), cwd: options.cwd(), mode, approval });

  return {
    cardRaised: (tool, input, requestId) => {
      if (tool !== SHELL_TOOL) return;
      const queue = cards.get(input) ?? [];
      queue.push(requestId);
      cards.set(input, queue);
    },
    attach: (io) => {
      const modeOf = (): string => io.permissionMode?.() ?? "ask";
      const onToolCall = io.onToolCall;
      io.onToolCall = (name, input) => {
        onToolCall?.(name, input);
        if (name !== SHELL_TOOL) return;
        const ahead = pending.find((entry) => !entry.claimed && entry.input === input);
        if (ahead !== undefined) ahead.claimed = true;
        else openEntry(input, true);
      };

      const onAutoApproved = io.onAutoApproved;
      if (onAutoApproved !== undefined) {
        io.onAutoApproved = (tool, input, meta) => {
          onAutoApproved(tool, input, meta);
          if (tool !== SHELL_TOOL || meta?.subagent === true) return;
          const entry = entryForApproval(input);
          entry.approval = { via: "mode" };
          entry.auditId = start(entry, modeOf(), entry.approval);
        };
      }

      const requestApproval = io.requestApproval;
      if (requestApproval !== undefined) {
        io.requestApproval = async (tool, input, meta) => {
          const response = await requestApproval(tool, input, meta);
          if (tool !== SHELL_TOOL || meta?.subagent === true) return response;
          const requestId = takeCard(input);
          const entry = entryForApproval(input);
          if (requestId !== undefined) entry.requestId = requestId;
          entry.approval = cardApproval(requestId, requestId === undefined ? undefined : options.cardRecord(requestId));
          entry.auditId = start(entry, modeOf(), entry.approval);
          if (!approvedOf(response)) {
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
        const claimed = pending.findIndex((entry) => entry.claimed);
        const [entry] = pending.splice(claimed >= 0 ? claimed : 0, 1);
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
    },
  };
}

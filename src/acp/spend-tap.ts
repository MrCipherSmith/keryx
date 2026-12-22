// The ACP server's side of the spend ledger (assistant v2, AV-6.2; ADR-0006 §2). The server names the call it is in; what
// a line holds, and that a failed write never reaches a turn, is `src/assistant/spend-ledger.ts`.

import { recordDrivenSession, recordSpend, type SpendLedgerOptions } from "../assistant/spend-ledger";
import type { AgentIO } from "../commands/agent";
import type { NormalizedUsage } from "../harness/provider/types";

export interface AcpSpendOptions extends SpendLedgerOptions {
  /** The assistant profile's calls are the assistant's own (`assistant-chat`); any other session's are `acp`. */
  readonly assistant: boolean;
  /** The assistant's config folder seam, where `driven.jsonl` goes. */
  readonly brokerDir?: string | undefined;
}

/** Which session a call belongs to, and the turn it was made in (none for a call outside any turn). */
export interface AcpSpendSession {
  readonly sessionId: string;
  readonly projectRoot: string;
  readonly turnId?: string;
}

/** The model a call ran on, read at the call: a turn can move to another model half way. */
export interface AcpSpendModel {
  readonly providerId: string;
  readonly modelId: string;
}

export interface AcpSpend {
  /** Records every model call of the turn `io` runs, after what already listens to its usage. */
  tap(io: AgentIO, session: AcpSpendSession, model: AcpSpendModel): void;
  /** Records one call the session made outside its turn loop (a side question, a voice recap). */
  call(session: AcpSpendSession, model: AcpSpendModel, usage: NormalizedUsage): void;
  /** Records one provider request of a native subagent the session started. */
  subagent(session: AcpSpendSession, call: { readonly provider: string; readonly model: string; readonly usage: NormalizedUsage }): void;
  /** Records one turn of an external agent the session started: only a cost it reported is known. */
  child(session: AcpSpendSession, turn: { readonly agent: string; readonly model: string | undefined; readonly costUsd: number | null }): void;
  /** The assistant's send at `at` reached `sessionId` of `project`. */
  driven(at: Date, sessionId: string, project: string): void;
}

export function createAcpSpend(options: AcpSpendOptions): AcpSpend {
  // Said once per connection: a full disk would otherwise log a line for every model call.
  let reported = false;
  const ledger: SpendLedgerOptions = {
    ...options,
    onError: (message) => {
      if (reported) return;
      reported = true;
      options.onError?.(message);
    },
  };
  const surface = options.assistant ? "assistant-chat" : "acp";
  const call: AcpSpend["call"] = (session, model, usage) => recordSpend({ ...session, surface, provider: model.providerId, model: model.modelId, usage }, ledger);
  const asChild = { surface: "child", parentSurface: surface } as const;
  return {
    call,
    tap: (io, session, model) => {
      const shown = io.onUsage?.bind(io);
      io.onUsage = (usage) => {
        shown?.(usage);
        call(session, model, usage);
      };
    },
    subagent: (session, child) => recordSpend({ ...session, ...asChild, ...child }, ledger),
    child: (session, turn) =>
      recordSpend(
        {
          ...session,
          ...asChild,
          provider: turn.agent,
          model: turn.model ?? "default",
          usage: turn.costUsd === null ? undefined : { cost: { amount: turn.costUsd, currency: "USD" } },
          estimate: false,
        },
        ledger,
      ),
    driven: (at, sessionId, project) => recordDrivenSession({ at, sessionId, project }, { ...ledger, dir: options.brokerDir }),
  };
}

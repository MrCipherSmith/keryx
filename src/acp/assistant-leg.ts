// The seam between an ACP session and the operator assistant (flow 540, task T6, plan A1.1).
//
// A session that opted in gains one more leg in the races the server already runs: the permission
// race (`raceProjectedApproval`) and the `_keryx/ask_user` question. The leg hands the request to the
// assistant's inbox (src/assistant/broker.ts) and resolves when the OPERATOR's answer arrives there.
// In this phase the assistant never answers by itself, so the leg is one more place a human can answer
// from, next to the desktop and Telegram legs. It says nothing at a deadline or on any failure, and the
// human legs carry on exactly as they did.
//
// Opt-in is a flag, `KERYX_ASSISTANT=1`, read ONCE when the server starts (one ACP server serves one
// client connection, so this is per connection and, in practice, per session). A session without it
// gets `createAssistantSeam() === undefined`: the server builds no leg, makes no call into the
// assistant and touches no file of it. The race is then the code that was there before.
//
// What a leg may claim: for a permission, `allow_once` or `reject_once` only (the race enforces it, a
// remote answer can never reach `allow_always`). For a question, an option the operator named, or the
// recommended one when the operator pressed allow. Anything else is not claimed.

import { randomBytes } from "node:crypto";
import type { ApprovalMeta } from "../commands/agent";
import { askViaAssistant } from "../assistant/answer-provider";
import { resolveRequest } from "../assistant/broker";
import { classifyRequest } from "../assistant/classifier";
import type { AssistantRequest } from "../assistant/types";
import type { AskUserAnswer, AskUserRequest } from "../lib/ask-user-contract";
import { toolKindFor } from "./agent-io";

export const ASSISTANT_ENV_FLAG = "KERYX_ASSISTANT";

export interface AcpAssistantOptions {
  /** Test seam for the environment the flag is read from. `process.env` otherwise. */
  readonly env?: Record<string, string | undefined>;
  /** Test seam for the assistant directory seam (`keryxConfigDir(dir)`). */
  readonly dir?: string;
  /** Test seam: how long a leg waits. The assistant's configured deadline otherwise. */
  readonly deadlineMs?: number;
  readonly pollMs?: number;
}

export function assistantOptedIn(env: Record<string, string | undefined>): boolean {
  const value = env[ASSISTANT_ENV_FLAG]?.trim().toLowerCase();
  return value === "1" || value === "true" || value === "on";
}

let turnCounter = 0;
const turnRefs = new WeakMap<object, string>();
/** A stable reference to "this turn of this session", for `sessionStateRef`: a new turn is a new state. */
export function stateRefOf(sessionId: string, turn: object | undefined): string {
  if (turn === undefined) return `${sessionId}:idle`;
  let ref = turnRefs.get(turn);
  if (ref === undefined) {
    turnCounter += 1;
    ref = `${sessionId}:turn-${turnCounter}`;
    turnRefs.set(turn, ref);
  }
  return ref;
}

export interface ApprovalLegContext {
  sessionId: string;
  project: string;
  sessionName?: string;
  tool: string;
  input: string;
  meta?: ApprovalMeta;
  reason: string;
  stateRef: string;
}

export type ApprovalLeg = (signal: AbortSignal, claim: (answer: { decision: "allow" | "deny" }) => boolean) => void;

export interface AskLegContext {
  sessionId: string;
  project: string;
  sessionName?: string;
  request: AskUserRequest;
  stateRef: string;
}

export interface AssistantSeam {
  approvalLeg(context: ApprovalLegContext): ApprovalLeg;
  askLeg(context: AskLegContext): (signal: AbortSignal) => Promise<AskUserAnswer | undefined>;
}

/** Ids are at most 40 bytes of `[A-Za-z0-9_-]` (store.ts). */
function newRequestId(): string {
  return `ast${randomBytes(15).toString("hex")}`;
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) : text;
}

/** The seam for a session that opted in, or `undefined` for one that did not. Reads the flag once. */
export function createAssistantSeam(options: AcpAssistantOptions = {}): AssistantSeam | undefined {
  const env = options.env ?? process.env;
  if (!assistantOptedIn(env)) return undefined;
  const base = {
    optedIn: true as const,
    ...(options.dir === undefined ? {} : { dir: options.dir }),
    ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
    ...(options.pollMs === undefined ? {} : { pollMs: options.pollMs }),
  };

  /** A request nobody is waiting for any more must not stay pending for the operator. */
  const closeWhenSettledElsewhere = (id: string, signal: AbortSignal): void => {
    const close = (): void => {
      try {
        resolveRequest(id, { status: "dropped", reason: "settled-by-session" }, options.dir);
      } catch {
        // The row stays pending; the operator's press then finds nobody waiting. Never worse than that.
      }
    };
    if (signal.aborted) close();
    else signal.addEventListener("abort", close, { once: true });
  };

  return {
    approvalLeg(context) {
      return (signal, claim) => {
        const kind = toolKindFor(context.tool);
        const request: AssistantRequest = {
          id: newRequestId(),
          sessionId: context.sessionId,
          project: context.project,
          class: classifyRequest({
            tool: context.tool,
            kind,
            project: context.project,
            ...(context.meta === undefined ? {} : { meta: context.meta }),
            ...(context.tool === "shell_exec" ? { command: context.input } : {}),
          }),
          kind,
          tool: context.tool,
          args: clip(context.input, 16_000),
          reason: clip(context.reason, 1_000),
          raisedAt: new Date().toISOString(),
          sessionStateRef: context.stateRef,
          ...(context.sessionName === undefined ? {} : { sessionName: context.sessionName }),
        };
        void askViaAssistant(request, { ...base, signal }).then((result) => {
          if (result.kind !== "answered" || signal.aborted) return;
          const decision = result.answer.decision;
          if (decision === "allow" || decision === "deny") claim({ decision });
        }).catch(() => undefined);
        closeWhenSettledElsewhere(request.id, signal);
      };
    },

    askLeg(context) {
      return async (signal) => {
        const { request: ask } = context;
        const request: AssistantRequest = {
          id: newRequestId(),
          sessionId: context.sessionId,
          project: context.project,
          class: classifyRequest({
            tool: "_keryx/ask_user",
            kind: "ask",
            project: context.project,
            askUser: {
              options: ask.options.length,
              allowFreeform: ask.allowFreeform === true,
              irreversible: ask.irreversible === true,
              untrustedContent: ask.untrustedContent === true,
            },
          }),
          kind: "ask",
          tool: "_keryx/ask_user",
          args: { question: clip(ask.question, 2_000), options: ask.options.map((o) => ({ id: o.id, label: clip(o.label, 200), description: clip(o.description, 500) })) },
          reason: clip(ask.question, 1_000),
          raisedAt: new Date().toISOString(),
          sessionStateRef: context.stateRef,
          ...(context.sessionName === undefined ? {} : { sessionName: context.sessionName }),
        };
        const pending = askViaAssistant(request, { ...base, signal });
        closeWhenSettledElsewhere(request.id, signal);
        const result = await pending;
        if (result.kind !== "answered" || signal.aborted) return undefined;
        const answer = result.answer;
        if (answer.decision === "other") {
          const text = answer.text.trim();
          return ask.options.find((o) => o.id === text)?.id ?? ask.options.find((o) => o.label === text)?.id;
        }
        if (answer.decision === "allow") {
          const recommended = ask.options.filter((o) => o.recommended === true);
          return recommended.length === 1 ? recommended[0]?.id : undefined;
        }
        return undefined;
      };
    },
  };
}

export type AssistantRace<D> = { from: "desktop"; value: D } | { from: "assistant"; answer: AskUserAnswer };

/**
 * The desktop's question raced against the assistant leg. The desktop's own outcome wins unless the
 * assistant leg yields an answer first; an assistant leg that yields nothing never ends the wait.
 */
export async function raceWithAssistant<D>(options: {
  desktop: Promise<D>;
  assistant: (signal: AbortSignal) => Promise<AskUserAnswer | undefined>;
  cancelDesktop: () => void;
}): Promise<AssistantRace<D>> {
  const controller = new AbortController();
  const assistant = options.assistant(controller.signal).catch(() => undefined).then((answer) =>
    answer === undefined ? new Promise<AssistantRace<D>>(() => undefined) : ({ from: "assistant", answer } as AssistantRace<D>),
  );
  const desktop = options.desktop.then((value): AssistantRace<D> => ({ from: "desktop", value }));
  try {
    const first = await Promise.race([desktop, assistant]);
    if (first.from === "assistant") {
      options.cancelDesktop();
      // The desktop request settles as cancelled; its late result is dropped.
      void desktop.catch(() => undefined);
    }
    return first;
  } finally {
    controller.abort();
  }
}

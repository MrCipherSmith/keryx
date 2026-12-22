// The shell profile's opt-in live share of one session to the Team Hub: the same transport the terminal
// uses (`LiveShellShare`), with a host built from the agent server's own session and turn state.
// Nothing here is built, kept or sent until `/remote-control hub on` is entered for a session.

import { randomUUID } from "node:crypto";
import type { ApprovalMeta } from "../commands/agent";
import { approvalCauseLine, causeOfMeta } from "../commands/approval-cause";
import type { NormalizedMessage } from "../harness/provider/types";
import { touchesHumanConfirmation } from "../lib/command-risk";
import type { LiveShellHost, LiveShellShare, LiveShellShareState, LiveShellStoredCopy } from "../lib/hub-machine/live-shell-share";
import { extractPatchText } from "../lib/patch-risk";
import { parseShellExecCommand } from "../lib/shell-permissions";
import { SHELL_TOOL_NAMES } from "../lib/shell-tool-names";
import { liveShellLimits, type LiveShellContext, type LiveShellDecision } from "../remote-control/live-shell";
import { type LiveShellTurnOrigin } from "../remote-control/live-shell-origin";
import { hubShareMessages } from "../tui/remote-control-text";
import type { AcpPermissionOption } from "./protocol";

type Transport = typeof import("../lib/hub-machine/live-shell-share");
type HubApproval = NonNullable<LiveShellContext["approval"]>;

/** How long a session release waits for the Hub to take the share's removal. */
const RELEASE_WAIT_MS = 2000;

function timerBound(ms: number, expire: () => void): () => void {
  const timer = setTimeout(expire, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
}

/** The part of a running turn the share reads. `hubTurnId` is absent on a slot that is not a model turn. */
export interface AcpHubShareTurn {
  readonly hubTurnId?: string;
  /** Assistant message text streamed since the last tool call; never reasoning text. */
  hubPreview?: string;
  readonly cancelled: boolean;
  /** Set on a turn a Telegram message started: nobody is at the desktop for it. */
  readonly telegramGeneration?: string;
  /**
   * What started the turn, when the server says so; it wins over what the share infers. A turn nobody typed that
   * arrives as a prompt (a child-channel wake, the client handing back terminal results) is `automatic`, and only
   * the server can tell it apart.
   */
  readonly hubTurnOrigin?: LiveShellTurnOrigin;
  /** This turn's open client requests: permission asks and questions. */
  readonly permissionRequestIds: ReadonlySet<string>;
}

export interface AcpHubShareDeps {
  readonly configDir?: string | undefined;
  /** Test seam for the transport's poll interval. */
  readonly pollMs?: number | undefined;
  /**
   * Test seam for the release wait: asked for the bound (`ms`) and the function to call when it expires;
   * returns the cancel. The default is a timer that does not keep the process alive.
   */
  readonly releaseBound?: ((ms: number, expire: () => void) => () => void) | undefined;
  /** The held session, or `undefined` once it is released. `lease` identifies this hold. */
  session(sessionId: string): {
    readonly cwd: string;
    readonly history: readonly NormalizedMessage[];
    readonly lease: unknown;
    /** The session's stored copy on a Hub, if it has one. */
    readonly storedCopy?: () => LiveShellStoredCopy | undefined;
  } | undefined;
  /** Whether this connection still holds the session under `lease` and may persist it. */
  owns(sessionId: string, lease: unknown): boolean;
  turn(sessionId: string): AcpHubShareTurn | undefined;
  opening(sessionId: string): boolean;
  stopping(): boolean;
  /** Starts a turn from a Hub message, as a client prompt would. Settles when the turn ends. */
  submit(sessionId: string, text: string): Promise<unknown>;
  stop(sessionId: string, turn: AcpHubShareTurn): void;
  sendState(sessionId: string, state: LiveShellShareState): void;
  logError(line: string): void;
}

/** One pending permission request as the Hub sees it. */
export interface HubApprovalProjection {
  /** The Hub may answer it: the caller must race `project` against the desktop's own request. */
  readonly answerable: boolean;
  /** Lets the Hub claim the decision until `signal` aborts. */
  project(signal: AbortSignal, claim: (decision: LiveShellDecision) => boolean): void;
  /** The ask is settled: the Hub no longer sees it. */
  close(): void;
}

interface PendingApproval {
  readonly prompt: HubApproval;
  answer?: (decision: LiveShellDecision) => boolean;
}

interface Entry {
  share?: LiveShellShare;
  readonly lease: unknown;
  /** In ask order. */
  readonly approvals: Set<PendingApproval>;
  /** A Hub message was accepted and its turn has not ended. */
  starting: boolean;
}

/** The approval the Hub is shown: the oldest it may answer, else the oldest pending. */
function presented(entry: Entry): PendingApproval | undefined {
  let first: PendingApproval | undefined;
  for (const pending of entry.approvals) {
    if (pending.answer !== undefined) return pending;
    first ??= pending;
  }
  return first;
}

export class AcpHubShares {
  readonly #entries = new Map<string, Entry>();
  /** Sessions whose `on` is loading the transport; `aborted` when `off` or a release arrived meanwhile. */
  readonly #opening = new Map<string, { aborted: boolean }>();
  #transport: Transport | undefined;
  readonly #text = hubShareMessages("desktop");

  constructor(private readonly deps: AcpHubShareDeps) {}

  state(sessionId: string): LiveShellShareState {
    return this.#entries.get(sessionId)?.share?.state ?? "off";
  }

  status(sessionId: string): string {
    const state = this.state(sessionId);
    if (state === "shared") return this.#text.on;
    return state === "off" && this.#opening.get(sessionId)?.aborted !== false ? this.#text.off : this.#text.connecting;
  }

  /** `/remote-control hub on`: the answer text. The state stays `off` when the folder cannot be shared. */
  async on(sessionId: string): Promise<string> {
    // An open that `off` or a release already aborted is not one to wait for: the last command wins.
    if (this.#entries.has(sessionId) || this.#opening.get(sessionId)?.aborted === false) return this.status(sessionId);
    const session = this.deps.session(sessionId);
    if (session === undefined || !this.deps.owns(sessionId, session.lease)) return this.#text.leaseLost;
    const pending = { aborted: false };
    this.#opening.set(sessionId, pending);
    try {
      // Loaded on the first opt-in only: a connection that never shares does not load the Hub client.
      const transport = (this.#transport ??= await import("../lib/hub-machine/live-shell-share"));
      if (pending.aborted) return this.#text.off;
      if (this.deps.stopping() || this.deps.session(sessionId)?.lease !== session.lease || !this.deps.owns(sessionId, session.lease)) {
        return this.#text.leaseLost;
      }
      const entry: Entry = { lease: session.lease, approvals: new Set(), starting: false };
      let share: LiveShellShare;
      try {
        share = transport.LiveShellShare.open(session.cwd, this.#host(sessionId, entry), {
          configDir: this.deps.configDir,
          pollMs: this.deps.pollMs,
        });
      } catch {
        // Not enrolled, ambiguous, or unreadable credentials: one answer, as in the terminal.
        return this.#text.notEnrolled;
      }
      entry.share = share;
      this.#entries.set(sessionId, entry);
      this.deps.sendState(sessionId, share.state);
      share.start();
      return this.#text.starting;
    } finally {
      // Only its own marker: a later `on` may have replaced an aborted one.
      if (this.#opening.get(sessionId) === pending) this.#opening.delete(sessionId);
    }
  }

  /** `/remote-control hub off`. */
  off(sessionId: string): string {
    void this.release(sessionId);
    return this.#text.turnedOff;
  }

  /** Sends the current state again, for a client that loaded a session whose share is alive. */
  resend(sessionId: string): void {
    const state = this.state(sessionId);
    if (state !== "off") this.deps.sendState(sessionId, state);
  }

  /**
   * Ends the session's share, if any. The state turns `off` at once; the returned promise waits, briefly,
   * for the Hub to take the removal and never rejects. A Hub that does not answer retires the share by
   * its own heartbeat timeout.
   */
  release(sessionId: string): Promise<void> {
    const opening = this.#opening.get(sessionId);
    if (opening !== undefined) opening.aborted = true;
    const share = this.#entries.get(sessionId)?.share;
    if (share === undefined) return Promise.resolve();
    const closed = share.close().catch(() => undefined);
    return new Promise((resolve) => {
      const cancel = (this.deps.releaseBound ?? timerBound)(RELEASE_WAIT_MS, resolve);
      void closed.then(() => {
        cancel();
        resolve();
      });
    });
  }

  /** Server stop: every share ends. */
  async closeAll(): Promise<void> {
    await Promise.all([...this.#entries.keys()].map((sessionId) => this.release(sessionId)));
  }

  /**
   * Shows one pending permission request to the session's active share. `undefined`: the session is not
   * shared, so nothing about the ask leaves the machine.
   */
  present(
    sessionId: string,
    turn: AcpHubShareTurn,
    request: { readonly tool: string; readonly input: string; readonly meta?: ApprovalMeta | undefined; readonly options: readonly AcpPermissionOption[] },
  ): HubApprovalProjection | undefined {
    const entry = this.#entries.get(sessionId);
    const transport = this.#transport;
    if (entry?.share?.active !== true || transport === undefined) return undefined;
    const exact = exactSummary(transport, request.tool, request.input, request.meta);
    const remoteOptions = (["allow_once", "reject_once"] as const).every((kind) => request.options.some((option) => option.kind === kind));
    const answerable = exact !== undefined && remoteOptions && turn.hubTurnId !== undefined && this.deps.turn(sessionId) === turn;
    const pending: PendingApproval = {
      prompt: {
        id: randomUUID(),
        tool: request.tool,
        summary: answerable ? exact : this.#text.localApproval,
        reason: approvalCauseLine(causeOfMeta(request.tool, request.meta)),
        canAnswer: answerable,
      },
    };
    entry.approvals.add(pending);
    const close = (): void => {
      delete pending.answer;
      entry.approvals.delete(pending);
    };
    return {
      answerable,
      project: (signal, claim) => {
        if (!answerable || signal.aborted) return;
        pending.answer = (decision) =>
          !signal.aborted && !turn.cancelled && this.deps.turn(sessionId) === turn && claim(decision);
        signal.addEventListener("abort", close, { once: true });
      },
      close,
    };
  }

  #host(sessionId: string, entry: Entry): LiveShellHost {
    const { deps } = this;
    const owned = (): boolean => deps.session(sessionId)?.lease === entry.lease && deps.owns(sessionId, entry.lease);
    const current = (): boolean => this.#entries.get(sessionId) === entry && owned();
    const busy = (): boolean => deps.turn(sessionId) !== undefined || deps.opening(sessionId) || entry.starting;
    return {
      // The transport retires a share whose session id changed: a lost lease ends it at the next poll.
      sessionId: () => (owned() ? sessionId : ""),
      title: () => `Keryx desktop · ${sessionId.slice(0, 8)}`,
      history: () => deps.session(sessionId)?.history ?? [],
      storedCopy: () => deps.session(sessionId)?.storedCopy?.(),
      isBusy: busy,
      turnId: () => deps.turn(sessionId)?.hubTurnId,
      // A turn from a Hub message or a Telegram message has nobody at the desktop; any other model turn the server
      // does not name is taken as the client's own prompt, typed there.
      turnOrigin: () => {
        const turn = deps.turn(sessionId);
        if (turn?.hubTurnId === undefined) return undefined;
        if (turn.hubTurnOrigin !== undefined) return turn.hubTurnOrigin;
        return entry.starting || turn.telegramGeneration !== undefined ? "automatic" : "operator";
      },
      preview: () => {
        const turn = deps.turn(sessionId);
        return turn === undefined || turn.cancelled ? undefined : turn.hubPreview;
      },
      submit: (text) => {
        if (!current() || deps.stopping() || busy()) return false;
        entry.starting = true;
        void deps
          .submit(sessionId, text)
          // The poll loop is not the place a turn's failure is handled: the client was told the turn ended.
          .catch((error: unknown) => deps.logError(`acp: a turn started from Team Hub failed: ${error instanceof Error ? error.message : String(error)}`))
          .finally(() => {
            entry.starting = false;
          });
        return true;
      },
      stop: (turnId) => {
        const turn = deps.turn(sessionId);
        if (!current() || turn === undefined || turn.hubTurnId !== turnId) return false;
        deps.stop(sessionId, turn);
        return true;
      },
      inspect: () => {
        const approval = presented(entry)?.prompt;
        const waiting = approval !== undefined || (deps.turn(sessionId)?.permissionRequestIds.size ?? 0) > 0;
        const phase = waiting ? "waiting-input" : busy() ? "working" : undefined;
        return { ...(approval !== undefined ? { approval } : {}), ...(phase !== undefined ? { phase } : {}) };
      },
      answerApproval: (approvalId, decision) => {
        const pending = presented(entry);
        return current() && entry.share?.active === true && pending?.prompt.id === approvalId && pending.answer?.(decision) === true;
      },
      // The client is told the state, not the transport's terminal wording; nothing goes to stdout.
      notice: () => undefined,
      onState: (state) => {
        if (state === "off" && this.#entries.get(sessionId) === entry) this.#entries.delete(sessionId);
        deps.sendState(sessionId, state);
      },
    };
  }
}

/** Turns whose current message began while the session was not shared: it gets no preview, not a partial one. */
const previewWithheld = new WeakSet<AcpHubShareTurn>();

/**
 * Keeps a turn's preview: the assistant text streamed since the last tool call (`boundary`), with lookahead
 * for redaction at the byte limit. `shared` is false while the share is `off`: no text is kept then, and a
 * message that began then is not previewed after an opt-in either; the preview starts again at the next
 * boundary. A share that is `connecting` or `lost` keeps the text: nothing is sent before a poll succeeds,
 * and the preview is whole when it does.
 */
export function trackHubPreview(turn: AcpHubShareTurn, shared: boolean, update: { readonly boundary: true } | { readonly text: string }): void {
  if ("boundary" in update) {
    previewWithheld.delete(turn);
    if (shared) turn.hubPreview = "";
    else delete turn.hubPreview;
    return;
  }
  if (!shared) {
    previewWithheld.add(turn);
    delete turn.hubPreview;
    return;
  }
  if (previewWithheld.has(turn)) return;
  const kept = turn.hubPreview ?? "";
  const remaining = liveShellLimits.messageBytes + 512 - kept.length;
  turn.hubPreview = remaining > 0 ? kept + update.text.slice(0, remaining) : kept;
}

/**
 * The exact action text the Hub may show and answer for an ask, by the rule the terminal shares approvals
 * with: a patch as its whole text or a shell command as the exact command, never a subagent's call. The agent
 * server also keeps an ask a hook raised to itself.
 */
function exactSummary(transport: Transport, tool: string, input: string, meta: ApprovalMeta | undefined): string | undefined {
  // A hook's ask is the machine operator's own policy: like a subagent's call, it is answered at the desktop only.
  if (meta === undefined || meta.subagent === true || meta.hookAsk === true) return undefined;
  const floors = { destructive: meta.destructive, credentials: meta.credentials, publishLease: meta.publishLease };
  let summary: string;
  if (tool === "apply_patch") {
    if (!transport.hubApprovalKindEligible("patch", floors)) return undefined;
    summary = extractPatchText(input);
  } else if (SHELL_TOOL_NAMES.has(tool)) {
    summary = parseShellExecCommand(input);
    const eligible = transport.hubApprovalKindEligible("shell", {
      ...floors,
      humanConfirmation: touchesHumanConfirmation(summary),
      hcLaunch: meta.hcLaunch !== undefined,
      foreignRoot: meta.foreignRoot !== undefined,
    });
    if (!eligible) return undefined;
  } else {
    return undefined;
  }
  return transport.hubApprovalAnswerable(summary, { alwaysAsk: meta.alwaysAsk, untrustedOrigin: meta.untrustedOrigin }) ? summary : undefined;
}

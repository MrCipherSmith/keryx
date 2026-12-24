import { redactSensitiveText } from "../security/service";
import type { ApprovalAnswer, ChoiceAnswer, ChoiceClaim, ClientStatus, InboundMeta, PressedApproval } from "../remote/client";
/** Desktop Telegram session-control contract. The server must not advertise this
 * capability until delegated actor, turn, and decision handling are implemented. */
export const ACP_TELEGRAM_SESSION_METHOD = "_keryx/telegram/session";
const MAX_PENDING_MIRROR_REPLIES = 16;
const FAILURE_DETAIL_MAX = 200;

/** What the topic is told when the turn's model call failed: one short line, with anything secret-shaped taken out. */
export function modelFailureNotice(message: string): string {
  const detail = redactSensitiveText(message).replace(/\s+/g, " ").trim();
  const short = detail.length > FAILURE_DETAIL_MAX ? `${detail.slice(0, FAILURE_DETAIL_MAX - 1).trimEnd()}…` : detail;
  return `The turn stopped: the model call failed.${short === "" ? "" : ` ${short}`}`;
}

export type TelegramSessionRequest =
  | { operation: "status"; sessionId: string }
  | { operation: "detach"; sessionId: string }
  | { operation: "attach"; sessionId: string; topicName?: string };

export type TelegramSessionReason =
  | "serve-unavailable" | "connection-lost" | "pairing-required" | "bot-not-running" | "capability-unavailable"
  | "lease-lost" | "topic-archived" | "operation-failed";

export type TelegramSessionState =
  | { sessionId: string; state: "active"; topicUrl?: string }
  | { sessionId: string; state: "detached" | "attaching" | "reconnecting" | "unavailable"; reason?: TelegramSessionReason };

/** Parse the closed schema before looking up a session or doing any work. */
export function parseTelegramSessionRequest(value: unknown): TelegramSessionRequest | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const request = value as Record<string, unknown>;
  if (Object.keys(request).some((key) => key !== "operation" && key !== "sessionId" && key !== "topicName")) return undefined;
  if (typeof request.sessionId !== "string" || request.sessionId.length === 0) return undefined;
  if (request.operation === "attach") {
    if (request.topicName !== undefined && (typeof request.topicName !== "string" || request.topicName.length === 0 || request.topicName.length > 100)) return undefined;
    return { operation: "attach", sessionId: request.sessionId, ...(request.topicName === undefined ? {} : { topicName: request.topicName }) };
  }
  if ((request.operation === "status" || request.operation === "detach") && request.topicName === undefined) {
    return { operation: request.operation, sessionId: request.sessionId };
  }
  return undefined;
}

/** Explicitly fail closed until the complete delegated execution boundary exists. */
export function unavailableTelegramSession(sessionId: string): TelegramSessionState {
  return { sessionId, state: "unavailable", reason: "capability-unavailable" };
}

export interface TelegramBindingClient {
  start(): Promise<{ ok: true; threadId: number; topicUrl?: string } | { ok: false; message: string }>;
  close(): Promise<void>;
  reply(text: string): Promise<boolean>;
  askApproval?(prompt: string, timeoutMs: number, options: { denyOnly?: boolean; openInDesktop?: boolean; inDesktop?: boolean; signal: AbortSignal; claim: (answer: PressedApproval) => boolean }): Promise<ApprovalAnswer>;
  /** The background service can show a Desktop session's approval questions; an older one cannot. */
  readonly desktopApprovals?: boolean;
  askChoice?(text: string, rows: string[][], timeoutMs: number, options: { own?: boolean; openInDesktop?: boolean; inDesktop?: boolean; signal: AbortSignal; claim: ChoiceClaim }): Promise<ChoiceAnswer>;
}

export interface TelegramBindingDependencies {
  /** Resolves only a live session held by this ACP connection. */
  held(sessionId: string): { project: string; lease: object } | undefined;
  /** Checks that this exact hold still owns its lease. */
  owns(sessionId: string, lease: object): boolean;
  create(input: { sessionId: string; project: string; topicName?: string; owner: { kind: "desktop"; incarnation: string; generation: string }; onLine: (text: string, meta: InboundMeta) => Promise<void>; onStatus: (status: ClientStatus) => void; onChannelRevoked: (cutoverId: string) => boolean; hubLink: () => string | undefined }): TelegramBindingClient;
  /** The address of a session in the Hub web application, when its history is stored on a Hub. Asked again each time the client reports it. */
  hubLink?(sessionId: string): string | undefined;
  onStop(sessionId: string, generation: string): boolean;
  isBusy?(sessionId: string): boolean;
  onInput(input: { sessionId: string; generation: string; text: string; actorId: number; updateId: number }): Promise<"accepted" | "busy" | "refused">;
  generation(): string;
  incarnation: string;
  onState?(state: TelegramSessionState): void;
}

interface Binding {
  lease: object;
  generation: string;
  client: TelegramBindingClient;
  state: TelegramSessionState;
  pending?: Promise<TelegramSessionState>;
  threadId?: number;
  topicUrl?: string;
  seen: Set<number>;
  mirrorTail: Promise<boolean>;
  pendingMirrors: number;
}

/** Manages only binding lifetimes; it does not admit turns or advertise ACP capability. */
export class TelegramSessionBindings {
  private readonly bindings = new Map<string, Binding>();
  constructor(private readonly deps: TelegramBindingDependencies) {}

  status(sessionId: string): TelegramSessionState {
    const held = this.deps.held(sessionId);
    if (held === undefined || !this.deps.owns(sessionId, held.lease)) return { sessionId, state: "unavailable", reason: "lease-lost" };
    const binding = this.bindings.get(sessionId);
    if (binding !== undefined && binding.lease !== held.lease) return { sessionId, state: "unavailable", reason: "lease-lost" };
    return binding?.state ?? { sessionId, state: "detached" };
  }

  attach(sessionId: string, topicName?: string): Promise<TelegramSessionState> {
    const held = this.deps.held(sessionId);
    if (held === undefined || !this.deps.owns(sessionId, held.lease)) return Promise.resolve({ sessionId, state: "unavailable", reason: "lease-lost" });
    const existing = this.bindings.get(sessionId);
    if (existing !== undefined) {
      if (existing.lease !== held.lease) return Promise.resolve({ sessionId, state: "unavailable", reason: "lease-lost" });
      return existing.pending ?? Promise.resolve(existing.state);
    }
    const generation = this.deps.generation();
    const client = this.deps.create({ sessionId, project: held.project, ...(topicName === undefined ? {} : { topicName }), owner: { kind: "desktop", incarnation: this.deps.incarnation, generation },
      onLine: (text, meta) => this.receive(sessionId, generation, text, meta),
      onStatus: (status) => this.connectionChanged(sessionId, generation, status),
      onChannelRevoked: () => this.revoke(sessionId, generation),
      hubLink: () => this.deps.hubLink?.(sessionId),
    });
    const binding: Binding = {
      lease: held.lease, generation, client, state: { sessionId, state: "attaching" }, seen: new Set(),
      mirrorTail: Promise.resolve(true), pendingMirrors: 0,
    };
    this.bindings.set(sessionId, binding);
    this.deps.onState?.(binding.state);
    binding.pending = this.finishAttach(sessionId, binding);
    return binding.pending;
  }

  private async finishAttach(sessionId: string, binding: Binding): Promise<TelegramSessionState> {
    let started: Awaited<ReturnType<TelegramBindingClient["start"]>>;
    try { started = await binding.client.start(); } catch { started = { ok: false, message: "connection failed" }; }
    if (this.bindings.get(sessionId) !== binding || !this.deps.owns(sessionId, binding.lease)) {
      if (this.bindings.get(sessionId) === binding) this.bindings.delete(sessionId);
      await binding.client.close().catch(() => undefined);
      return { sessionId, state: "unavailable", reason: "lease-lost" };
    }
    if (!started.ok) {
      this.bindings.delete(sessionId);
      await binding.client.close().catch(() => undefined);
      const failed: TelegramSessionState = { sessionId, state: "unavailable", reason: "operation-failed" };
      if (!this.bindings.has(sessionId) && this.deps.owns(sessionId, binding.lease)) this.deps.onState?.(failed);
      return failed;
    }
    binding.threadId = started.threadId;
    if (started.topicUrl !== undefined) binding.topicUrl = started.topicUrl;
    binding.state = { sessionId, state: "active", ...(started.topicUrl === undefined ? {} : { topicUrl: started.topicUrl }) };
    delete binding.pending;
    this.deps.onState?.(binding.state);
    return binding.state;
  }

  /** Called before the transport acknowledges a different-bot cutover. */
  private revoke(sessionId: string, generation: string): boolean {
    const binding = this.bindings.get(sessionId);
    if (binding === undefined || binding.generation !== generation || !this.deps.owns(sessionId, binding.lease)) return false;
    this.bindings.delete(sessionId);
    this.deps.onStop(sessionId, generation);
    this.deps.onState?.({ sessionId, state: "detached" });
    return true;
  }

  private connectionChanged(sessionId: string, generation: string, status: ClientStatus): void {
    const binding = this.bindings.get(sessionId);
    if (binding === undefined || binding.generation !== generation || binding.state.state === "attaching" || !this.deps.owns(sessionId, binding.lease)) return;
    if (status.state === "disconnected" || status.state === "stopped") {
      binding.state = { sessionId, state: status.state === "stopped" ? "unavailable" : "reconnecting", reason: "connection-lost" };
      this.deps.onState?.(binding.state);
    } else if (status.state === "connected" && binding.threadId !== undefined && binding.state.state === "reconnecting") {
      binding.state = { sessionId, state: "active", ...(binding.topicUrl === undefined ? {} : { topicUrl: binding.topicUrl }) };
      this.deps.onState?.(binding.state);
    }
  }

  /** Asks `card` in the topic; the options are those of `projectApproval`. False when the topic cannot take it. */
  projectQuestion(
    sessionId: string,
    generation: string,
    card: { readonly text: string; readonly rows: string[][]; readonly own: boolean },
    options: { timeoutMs: number; outlives: boolean; signal: AbortSignal; claim: ChoiceClaim; undelivered: () => void },
  ): boolean {
    const client = this.bindings.get(sessionId)?.client;
    if (client?.askChoice === undefined || !this.isCurrent(sessionId, generation)) return false;
    const { signal, claim, undelivered } = options;
    void client.askChoice(card.text, card.rows, options.timeoutMs, { inDesktop: true, ...(card.own ? { own: true } : {}), ...(options.outlives ? { openInDesktop: true } : {}), signal, claim }).then(
      (answer) => { if (answer.refusal !== undefined && !signal.aborted) undelivered(); },
      () => { if (!signal.aborted) undelivered(); },
    );
    return true;
  }

  /** Whether the topic of this attachment can show an approval question. */
  canAskApproval(sessionId: string, generation: string): boolean {
    const client = this.bindings.get(sessionId)?.client;
    return this.isCurrent(sessionId, generation) && client?.askApproval !== undefined && client.desktopApprovals === true;
  }

  /**
   * Asks `card` in the topic. The buttons live for `timeoutMs`; `outlives`: the request stays open in Desktop after that.
   * `undelivered` hears that the topic never got it.
   */
  projectApproval(
    sessionId: string,
    generation: string,
    card: { readonly prompt: string; readonly denyOnly: boolean },
    options: { timeoutMs: number; outlives: boolean; signal: AbortSignal; claim: (answer: PressedApproval) => boolean; undelivered: () => void },
  ): boolean {
    const client = this.bindings.get(sessionId)?.client;
    if (client?.askApproval === undefined || !this.canAskApproval(sessionId, generation)) return false;
    const { signal, undelivered } = options;
    // A card with only Deny takes no Allow, whatever the service passes on.
    const claim = (answer: PressedApproval): boolean => !(card.denyOnly && answer.decision !== "deny") && options.claim(answer);
    void client.askApproval(card.prompt, options.timeoutMs, { inDesktop: true, ...(options.outlives ? { openInDesktop: true } : {}), ...(card.denyOnly ? { denyOnly: true } : {}), signal, claim }).then(
      (answer) => { if (answer.undelivered === true && !signal.aborted) undelivered(); },
      () => { if (!signal.aborted) undelivered(); },
    );
    return true;
  }

  async send(sessionId: string, generation: string, text: string): Promise<boolean> {
    const binding = this.bindings.get(sessionId);
    if (binding === undefined || !this.isCurrent(sessionId, generation)) return false;
    return binding.client.reply(text);
  }

  /** Order mirrored messages across turns without holding the ACP turn slot. */
  async enqueueMirror(sessionId: string, generation: string, text: string): Promise<boolean> {
    const binding = this.bindings.get(sessionId);
    if (binding === undefined || !this.isCurrent(sessionId, generation) ||
        binding.pendingMirrors >= MAX_PENDING_MIRROR_REPLIES) return false;
    binding.pendingMirrors++;
    const queued = binding.mirrorTail.then(() => this.send(sessionId, generation, text)).catch(() => false);
    binding.mirrorTail = queued;
    try {
      return await queued;
    } finally {
      binding.pendingMirrors--;
    }
  }

  currentGeneration(sessionId: string): string | undefined {
    const binding = this.bindings.get(sessionId);
    return binding !== undefined && this.isCurrent(sessionId, binding.generation) ? binding.generation : undefined;
  }

  isCurrent(sessionId: string, generation: string): boolean {
    const binding = this.bindings.get(sessionId);
    return binding !== undefined && binding.generation === generation && binding.state.state === "active" && this.deps.owns(sessionId, binding.lease);
  }

  private async receive(sessionId: string, generation: string, text: string, meta: InboundMeta): Promise<void> {
    const binding = this.bindings.get(sessionId);
    if (binding === undefined || binding.generation !== generation || binding.state.state !== "active" ||
        !this.deps.owns(sessionId, binding.lease) || binding.threadId !== meta.threadId) return;
    if (!Number.isSafeInteger(meta.fromId) || meta.fromId <= 0 || !Number.isSafeInteger(meta.updateId) || meta.updateId < 0 || typeof text !== "string" || !text.trim()) {
      await binding.client.reply("Input refused: invalid sender or message.");
      return;
    }
    if (binding.seen.has(meta.updateId)) {
      await binding.client.reply("Input refused: this update was already received.");
      return;
    }
    binding.seen.add(meta.updateId);
    if (binding.seen.size > 1000) binding.seen.delete(binding.seen.values().next().value as number);
    const command = text.trim().toLowerCase();
    if (command === "/status") {
      await binding.client.reply(this.deps.isBusy?.(sessionId) === true ? "Connected. A turn is running." : "Connected. The session is idle.");
      return;
    }
    if (command === "/stop") {
      const stopped = this.deps.onStop(sessionId, generation);
      await binding.client.reply(stopped ? "Stopping the Telegram turn." : "No Telegram turn is running for this attachment.");
      return;
    }
    if (text.trimStart().startsWith("/")) {
      const history = /^\/history(?:\s|$)/.test(command);
      await binding.client.reply(`${history ? "/history works only for a session of keryx shell. Read this session's history in Keryx Desktop." : "Keryx Desktop does not take commands from here."} In this topic you can send /status, /stop or a message.`);
      return;
    }
    const result = await this.deps.onInput({ sessionId, generation, text, actorId: meta.fromId, updateId: meta.updateId });
    if (result !== "accepted" && this.bindings.get(sessionId) === binding && this.deps.owns(sessionId, binding.lease)) {
      await binding.client.reply(result === "busy" ? "Input refused: this session is busy." : "Input refused.");
    }
  }

  async detach(sessionId: string): Promise<TelegramSessionState> {
    const held = this.deps.held(sessionId);
    if (held === undefined || !this.deps.owns(sessionId, held.lease)) return { sessionId, state: "unavailable", reason: "lease-lost" };
    const binding = this.bindings.get(sessionId);
    if (binding !== undefined && binding.lease !== held.lease) return { sessionId, state: "unavailable", reason: "lease-lost" };
    if (binding !== undefined) {
      this.deps.onStop(sessionId, binding.generation);
      this.bindings.delete(sessionId);
      await binding.client.close().catch(() => undefined);
    }
    if (!this.deps.owns(sessionId, held.lease)) return { sessionId, state: "unavailable", reason: "lease-lost" };
    if (this.bindings.has(sessionId)) return this.status(sessionId);
    const state: TelegramSessionState = { sessionId, state: "detached" };
    this.deps.onState?.(state);
    return state;
  }

  /** The person archived the session: its topic, when this connection shares it, ends with a closing note. */
  async archived(sessionId: string): Promise<void> {
    if (this.bindings.has(sessionId)) await this.detach(sessionId);
  }

  /** Called by the owning ACP connection on release or shutdown, without a new lease lookup. */
  async release(sessionId: string, lease: object): Promise<void> {
    const binding = this.bindings.get(sessionId);
    if (binding === undefined || binding.lease !== lease) return;
    this.deps.onStop(sessionId, binding.generation);
    this.bindings.delete(sessionId);
    await binding.client.close().catch(() => undefined);
  }
}

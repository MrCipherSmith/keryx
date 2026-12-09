import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import type { NormalizedMessage } from "../../harness/provider/types";
import { HISTORY_SECRET_PLACEHOLDER, qualifyingHistory } from "../../remote/history";
import { canShowExactApproval, liveShellContextHeader, liveShellLimits, liveShellStreamHeader, liveShellSyncedHeader, type LiveShellCommand, type LiveShellContext, type LiveShellDecision, type LiveShellMessage, type LiveShellUpdate } from "../../remote-control/live-shell";
import { liveShellTurnOriginHeader, type LiveShellOriginUpdate, type LiveShellTurnOrigin } from "../../remote-control/live-shell-origin";
import { parseClosedJson } from "../../remote-control/protocol";
import { looksLikeSecret, redactSensitiveText } from "../../security/service";
import { keryxConfigDir } from "../config-dir";
import { hubAccessHeaders } from "./access";
import { readBoundedResponse } from "./client";
import { listEnrollments, readMachineSecret } from "./config";
import { MachineError, machineFailure } from "./errors";

/**
 * The stored copy of a live session on a Hub: where it lives and which session it is. The host reads it
 * from the session's sync state; this port keeps its own shape, so the share needs nothing from there.
 */
export type LiveShellStoredCopy = { hubUrl: string; hubProjectId: string; hubSessionId: string };

export interface LiveShellHost {
  sessionId(): string;
  isBusy(): boolean;
  turnId(): string | undefined;
  history(): readonly NormalizedMessage[];
  preview?(): string | undefined;
  submit(text: string): boolean;
  stop(turnId: string): boolean;
  notice(text: string): void;
  inspect?(): LiveShellContext;
  invoke?(name: string): { output?: string } | false | Promise<{ output?: string } | false>;
  selectModel?(candidateId: string): boolean | Promise<boolean>;
  answerApproval?(approvalId: string, decision: LiveShellDecision): boolean;
  /**
   * What started the current turn, when the host knows: a person at the terminal (`operator`) or nothing a person
   * did there (`automatic`). When the host does not say, a turn this share started from a Hub message is `automatic`
   * and any other turn is left to the Hub to infer. A throwing reader counts as not saying.
   */
  turnOrigin?(): LiveShellTurnOrigin | undefined;
  /** The session's stored copy on a Hub, if it has one. A throwing reader counts as none. */
  storedCopy?(): LiveShellStoredCopy | undefined;
  /** Title shown in Hub; defaults to `Keryx shell · <first 8 of session id>`. */
  title?(): string;
  /** Called only when the share state changes. A throwing observer never stops polling. */
  onState?(state: LiveShellShareState): void;
}

export type LiveShellShareState = "connecting" | "shared" | "lost" | "off";

// The approval policy lives in ./approval-policy. This re-export is kept only for src/acp/hub-share.ts, which still reads it
// from this module; import the policy from ./approval-policy in new code.
export { hubApprovalAnswerable, hubApprovalKindEligible } from "./approval-policy";

type Registration = {
  url: string;
  /** The enrollment's Hub address. Absent: no stored copy is ever reported. */
  hubUrl?: string;
  headers: Record<string, string>;
  projectId: string;
  checkoutId: string;
};

function registrationFor(cwd: string, shellId: string, configDir: string): Registration {
  const actualCwd = realpathSync(cwd);
  const matches = listEnrollments(configDir).flatMap((enrollment) =>
    enrollment.mappings.filter((mapping) => mapping.cwd === actualCwd).map((mapping) => ({ enrollment, mapping })),
  );
  if (matches.length !== 1) {
    throw new MachineError(matches.length === 0 ? "hub-checkout-not-enrolled" : "hub-checkout-ambiguous");
  }
  const { enrollment, mapping } = matches[0]!;
  return {
    url: `${enrollment.hubUrl}/hub/v2/machines/${encodeURIComponent(enrollment.machineId)}/live-shells/${shellId}`,
    hubUrl: enrollment.hubUrl,
    headers: { ...hubAccessHeaders(enrollment.hubUrl), Authorization: `Bearer ${readMachineSecret(enrollment)}` },
    projectId: mapping.projectId,
    checkoutId: mapping.checkoutId,
  };
}

/** A Hub address in the form two spellings of it share: origin, then the path without trailing slashes. Absent when it does not parse. */
function hubAddressKey(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  // An opaque origin serialises as "null" for every such address, so it identifies none of them.
  return url.origin === "null" ? undefined : `${url.origin}${url.pathname.replace(/\/+$/u, "")}`;
}

/**
 * Whether two spellings name one Hub. The enrollment keeps a URL origin, the sync state keeps what the
 * user typed when binding, so host case, an explicit default port and a trailing slash must not matter.
 * An address that does not parse matches nothing.
 */
function sameHubAddress(left: string, right: string): boolean {
  const key = hubAddressKey(left);
  return key !== undefined && key === hubAddressKey(right);
}

/** Refused stored-copy identifiers one share remembers; past this it reports none rather than forget one and ask again. */
const refusedSyncedLimit = 64;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const operationIdPattern = /^[0-9a-f]{64}$/;
const commandNamePattern = /^[a-z][a-z0-9-]{0,63}$/;
const candidateIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const pollMs = 1500;
const streamPollMs = 500;
const fullRefreshMs = 10_000;
const requestTimeoutMs = 4000;

function sharedText(input: string, max: number): string {
  const safe = looksLikeSecret(input) ? HISTORY_SECRET_PLACEHOLDER : redactSensitiveText(input);
  // eslint-disable-next-line no-control-regex -- preserve whitespace but remove terminal control bytes from shared text
  const text = safe.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/gu, "");
  const encoded = encoder.encode(text);
  return encoded.length > max
    ? `${decoder.decode(encoded.subarray(0, max - 8)).replace(/\ufffd$/u, "")}…`
    : text;
}

function sharedPreview(input: string): string | undefined {
  // Keep the last word until it has a following word. A token split across
  // provider chunks must be checked as a whole before the Hub can see it.
  const lastWord = input.search(/(?:^|\s)\S+\s*$/u);
  if (lastWord <= 0) return undefined;
  const prefix = input.slice(0, lastWord);
  return sharedText(prefix, liveShellLimits.messageBytes);
}

function sharedContext(context: LiveShellContext): LiveShellContext {
  const { commands, model, approval } = context;
  const safe: LiveShellContext = { ...context };
  if (commands) safe.commands = commands.slice(0, liveShellLimits.commandCount).map(entry => ({
    name: entry.name,
    description: sharedText(entry.description, liveShellLimits.descriptionBytes),
  }));
  if (model) safe.model = { ...model, candidates: model.candidates.slice(0, liveShellLimits.candidateCount).map(entry => ({
    id: entry.id,
    label: sharedText(entry.label, liveShellLimits.descriptionBytes),
  })) };
  if (approval) {
    const tool = sharedText(approval.tool, liveShellLimits.titleBytes);
    const summary = sharedText(approval.summary, liveShellLimits.approvalSummaryBytes);
    const reason = sharedText(approval.reason, liveShellLimits.descriptionBytes);
    safe.approval = {
      ...approval, tool, summary, reason,
      canAnswer: approval.canAnswer && canShowExactApproval(summary) &&
        tool === approval.tool && summary === approval.summary && reason === approval.reason,
    };
  }
  return safe;
}

export function liveShellHistory(history: readonly NormalizedMessage[], turnRunning: boolean): LiveShellMessage[] {
  const items = qualifyingHistory(history.slice(-1000), { turnRunning });
  const result: LiveShellMessage[] = [];
  let bytes = 2;
  for (let i = items.length - 1; i >= 0 && result.length < liveShellLimits.messages; i--) {
    const item = items[i]!;
    const text = sharedText(item.text, liveShellLimits.messageBytes);
    if (text.trim().length === 0) continue;
    const message: LiveShellMessage = { role: item.role === "agent" ? "assistant" : "user", text };
    bytes += Buffer.byteLength(JSON.stringify(message)) + 1;
    if (bytes > liveShellLimits.historyBytes) break;
    result.push(message);
  }
  return result.reverse();
}

function replyCommand(value: unknown, supportsContext: boolean): LiveShellCommand | null {
  if (value === null || typeof value !== "object" || !Object.hasOwn(value, "command")) throw new MachineError("invalid-live-shell-reply");
  const command = (value as { command: unknown }).command;
  if (command === null) return null;
  if (typeof command !== "object" || Array.isArray(command)) throw new MachineError("invalid-live-shell-reply");
  const fields = command as Record<string, unknown>;
  if (typeof fields.id === "string" && operationIdPattern.test(fields.id)) {
    if (fields.kind === "message" && typeof fields.text === "string" && fields.text.trim() && Buffer.byteLength(fields.text) <= liveShellLimits.messageBytes) {
      return { id: fields.id, kind: "message", text: fields.text };
    }
    if (fields.kind === "stop" && typeof fields.turnId === "string" && uuidPattern.test(fields.turnId)) {
      return { id: fields.id, kind: "stop", turnId: fields.turnId };
    }
    if (supportsContext) {
      if (fields.kind === "invoke" && typeof fields.name === "string" && commandNamePattern.test(fields.name)) {
        return { id: fields.id, kind: "invoke", name: fields.name };
      }
      if (fields.kind === "select-model" && typeof fields.candidateId === "string" && candidateIdPattern.test(fields.candidateId)) {
        return { id: fields.id, kind: "select-model", candidateId: fields.candidateId };
      }
      if (fields.kind === "answer-approval" && typeof fields.approvalId === "string" &&
          uuidPattern.test(fields.approvalId) && (fields.decision === "allow" || fields.decision === "deny")) {
        return { id: fields.id, kind: "answer-approval", approvalId: fields.approvalId, decision: fields.decision };
      }
    }
  }
  throw new MachineError("invalid-live-shell-reply");
}

type Ack = NonNullable<LiveShellUpdate["ack"]>;

/** A short-lived remote projection of one native shell, with a fresh identity for every opt-in. */
export class LiveShellShare {
  readonly #sessionId: string;
  readonly #seen = new Map<string, Ack>();
  readonly #outputs: Ack[] = [];
  #active = true;
  #connected = false;
  #supportsContext = false;
  #supportsStream = false;
  /** The Hub announced it accepts `syncedSessionId`. */
  #supportsSynced = false;
  /** Identifiers the Hub refused with a 400: none of them is sent again during this opt-in; another one is. */
  readonly #syncedRefused = new Set<string>();
  /** The Hub announced it accepts `turnOrigin`. */
  #supportsTurnOrigin = false;
  /**
   * A Hub message was submitted and the turn it starts has not been seen yet; `before` is the turn that ran then,
   * if any. The next other turn a poll sees is that message's turn. A poll that sees the shell idle ends the wait:
   * the turn, if any, already came and went.
   */
  #hubTurnAwaited: { before: string | undefined } | undefined;
  /** The turn a Hub message started, once a poll saw it. */
  #hubTurnId: string | undefined;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #inFlight: Promise<void> | undefined;
  #closing: Promise<void> | undefined;
  #applying = false;
  #ack: Ack | undefined;
  #lastHistory = "";
  #lastFullAt = 0;
  #lastFailure: string | undefined;
  #state: LiveShellShareState = "connecting";

  readonly #pollMs: number;

  constructor(
    private readonly host: LiveShellHost,
    private readonly registration: Registration,
    options: { pollMs?: number | undefined } = {},
  ) {
    this.#sessionId = host.sessionId();
    this.#pollMs = options.pollMs ?? pollMs;
  }

  /** `pollMs` is a test seam: production keeps the default interval. */
  static open(
    cwd: string,
    host: LiveShellHost,
    options: { configDir?: string | undefined; pollMs?: number | undefined } = {},
  ): LiveShellShare {
    const id = randomUUID();
    return new LiveShellShare(host, registrationFor(cwd, id, options.configDir ?? keryxConfigDir()), { pollMs: options.pollMs });
  }

  get active(): boolean { return this.#active && this.host.sessionId() === this.#sessionId; }
  get connected(): boolean { return this.active && this.#connected; }
  get state(): LiveShellShareState { return this.#state; }

  #setState(next: LiveShellShareState): void {
    if (this.#state === next) return;
    this.#state = next;
    try {
      this.host.onState?.(next);
    } catch {
      // An observer must not break polling.
    }
  }

  start(): void {
    if (!this.#active || this.#inFlight !== undefined || this.#timer !== undefined) return;
    if (!this.active) { void this.close(); return; }
    this.#inFlight = this.#poll().catch((cause: unknown) => {
      if (!this.active) return;
      this.#connected = false;
      this.#setState("lost");
      const { code } = machineFailure(cause, "hub-unreachable");
      if (this.#lastFailure !== code) this.host.notice(`◇ Hub sharing could not connect (${code}).`);
      this.#lastFailure = code;
    }).finally(() => {
      this.#inFlight = undefined;
      // The host no longer owns the session and the poll failed: retire the share here, as a poll that
      // succeeds does, or nothing would ever report `off` or tell the Hub.
      if (!this.active) { if (this.#active) void this.close(); return; }
      const streaming = this.#supportsStream && this.host.turnId() !== undefined && this.host.preview?.();
      this.#timer = setTimeout(() => {
        this.#timer = undefined;
        this.start();
      }, streaming ? Math.min(streamPollMs, this.#pollMs) : this.#pollMs);
      this.#timer.unref?.();
    });
  }

  close(): Promise<void> {
    if (this.#closing !== undefined) return this.#closing;
    this.#active = false;
    this.#setState("off");
    clearTimeout(this.#timer);
    this.#timer = undefined;
    this.#closing = this.#detach();
    return this.#closing;
  }

  #title(): string {
    const custom = this.host.title?.();
    return custom !== undefined
      ? sharedText(custom, liveShellLimits.titleBytes)
      : `Keryx shell · ${this.#sessionId.slice(0, 8)}`;
  }

  /** The stored copy's Hub session id, only for a Hub that announced support and a copy that belongs to this registration. */
  #syncedSessionId(): string | undefined {
    if (!this.#supportsSynced || this.#syncedRefused.size >= refusedSyncedLimit) return undefined;
    const { hubUrl, projectId } = this.registration;
    if (hubUrl === undefined) return undefined;
    let copy: LiveShellStoredCopy | undefined;
    try {
      copy = this.host.storedCopy?.();
    } catch {
      return undefined;
    }
    return copy !== undefined && copy.hubProjectId === projectId &&
      !this.#syncedRefused.has(copy.hubSessionId) && sameHubAddress(copy.hubUrl, hubUrl)
      ? copy.hubSessionId
      : undefined;
  }

  /** What started the turn `turnId` names, as far as this share or its host knows. Tracks the Hub's turn on every poll. */
  #turnOrigin(turnId: string | undefined, busy: boolean): LiveShellTurnOrigin | undefined {
    const awaited = this.#hubTurnAwaited;
    if (awaited !== undefined && turnId !== undefined && turnId !== awaited.before) {
      this.#hubTurnId = turnId;
      this.#hubTurnAwaited = undefined;
    } else if (awaited !== undefined && !busy && turnId === undefined) {
      this.#hubTurnAwaited = undefined;
    }
    if (turnId === undefined) return undefined;
    let origin: LiveShellTurnOrigin | undefined;
    try {
      origin = this.host.turnOrigin?.();
    } catch {
      origin = undefined;
    }
    if (origin === "operator" || origin === "automatic") return origin;
    return turnId === this.#hubTurnId ? "automatic" : undefined;
  }

  async #poll(): Promise<void> {
    const { url, headers, projectId, checkoutId } = this.registration;
    const turnId = this.host.turnId();
    const busy = this.host.isBusy();
    const knownOrigin = this.#turnOrigin(turnId, busy);
    const turnOrigin = this.#supportsTurnOrigin ? knownOrigin : undefined;
    const rawPreview = this.#supportsStream && busy && turnId !== undefined ? this.host.preview?.() : undefined;
    const preview = rawPreview ? sharedPreview(rawPreview) : undefined;
    const messages = liveShellHistory(this.host.history(), turnId !== undefined);
    const snapshot = JSON.stringify(messages);
    const now = Date.now();
    const publish = snapshot !== this.#lastHistory || now - this.#lastFullAt >= fullRefreshMs;
    const ack = this.#ack;
    const context = this.#supportsContext ? this.host.inspect?.() : undefined;
    const wireAck = ack && !this.#supportsContext ? { id: ack.id, status: ack.status } : ack;
    const syncedSessionId = this.#syncedSessionId();
    const update: LiveShellOriginUpdate = {
      projectId, checkoutId, title: this.#title(), busy,
      ...(turnId !== undefined ? { turnId } : {}),
      ...(turnOrigin !== undefined ? { turnOrigin } : {}),
      ...(preview ? { preview } : {}),
      ...(publish ? { messages } : {}),
      ...(context !== undefined ? { context: sharedContext(context) } : {}),
      ...(wireAck !== undefined ? { ack: wireAck } : {}),
      ...(syncedSessionId !== undefined ? { syncedSessionId } : {}),
    };
    const response = await fetch(url, {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(update),
      redirect: "error", signal: AbortSignal.timeout(requestTimeoutMs),
    });
    if (!response.ok) {
      await response.body?.cancel();
      // A downgraded Hub rejects the extra fields. An intermittent network
      // error does not drop capability or discard an undelivered result.
      if (response.status === 400 && (context !== undefined || wireAck?.output !== undefined)) {
        this.#supportsContext = false;
      }
      if (response.status === 400 && preview !== undefined) this.#supportsStream = false;
      // A Hub that no longer takes the origin (a downgrade behind the same address) announces support again if it does.
      if (response.status === 400 && turnOrigin !== undefined) this.#supportsTurnOrigin = false;
      // Blame the stored-copy identifier only when no other optional field rode along: the Hub answers 400 for
      // any malformed part, and those siblings were just dropped above, so the next poll isolates the identifier.
      const otherOptional = context !== undefined || wireAck?.output !== undefined || preview !== undefined || turnOrigin !== undefined;
      if (response.status === 400 && syncedSessionId !== undefined && !otherOptional) this.#syncedRefused.add(syncedSessionId);
      if ([401, 403, 404, 410].includes(response.status) && this.active) {
        this.host.notice(`◇ Hub sharing ended (HTTP ${response.status}).`);
        void this.close();
        return;
      }
      throw new MachineError(`hub-http-${response.status}`);
    }
    const maxReplyBytes = liveShellLimits.updateBytes;
    const parsed = parseClosedJson(await readBoundedResponse(response, maxReplyBytes), maxReplyBytes);
    if (!parsed.ok) throw new MachineError("invalid-live-shell-reply");
    const supportsContext = response.headers.get(liveShellContextHeader) === "1";
    const command = replyCommand(parsed.value, supportsContext);
    if (!this.active) {
      void this.close();
      return;
    }
    if (!this.#connected) this.host.notice("◇ This shell is available in Team Hub. Use /remote-control hub off to disconnect it.");
    this.#connected = true;
    this.#setState("shared");
    this.#supportsContext = supportsContext;
    this.#supportsStream = response.headers.get(liveShellStreamHeader) === "1";
    this.#supportsSynced = response.headers.get(liveShellSyncedHeader) === "1";
    this.#supportsTurnOrigin = response.headers.get(liveShellTurnOriginHeader) === "1";
    this.#lastFailure = undefined;
    if (publish) {
      this.#lastHistory = snapshot;
      this.#lastFullAt = now;
    }
    if (this.#ack === ack) this.#ack = undefined;
    if (command !== null) this.#accept(command);
  }

  #accept(command: LiveShellCommand): void {
    const known = this.#seen.get(command.id);
    if (known !== undefined) {
      this.#ack = known;
      return;
    }
    // A model change can wait on provider setup. Keep heartbeats and lease
    // checks flowing, but allow only one local operation in flight.
    if (this.#applying) return;
    // Never evict ids during this opt-in: an unconfirmed command must not run twice.
    if (this.#seen.size >= 10_000) {
      this.#ack = { id: command.id, status: "rejected" };
      return;
    }
    this.#applying = true;
    const ack: Ack = { id: command.id, status: "rejected" };
    void this.#apply(command).then(result => {
      if (result === false) return;
      ack.status = "applied";
      if (result.output !== undefined) {
        ack.output = sharedText(result.output, liveShellLimits.outputBytes);
        this.#outputs.push(ack);
        if (this.#outputs.length > liveShellLimits.outputCount) {
          const oldest = this.#outputs.shift();
          if (oldest) delete oldest.output;
        }
      }
    }).catch(() => {
      ack.status = "rejected";
    }).finally(() => {
      this.#seen.set(command.id, ack);
      this.#ack = ack;
      this.#applying = false;
    });
  }

  async #apply(command: LiveShellCommand): Promise<{ output?: string } | false> {
    switch (command.kind) {
      case "message": {
        if (this.host.isBusy()) return false;
        const before = this.host.turnId();
        if (!this.host.submit(command.text)) return false;
        this.#hubTurnAwaited = { before };
        return {};
      }
      case "stop":
        return this.host.turnId() === command.turnId && this.host.stop(command.turnId) ? {} : false;
      case "invoke":
        if (this.host.isBusy() || !this.host.inspect?.().commands?.some(entry => entry.name === command.name)) return false;
        return await this.host.invoke?.(command.name) ?? false;
      case "select-model":
        if (this.host.isBusy() || !this.host.inspect?.().model?.candidates.some(entry => entry.id === command.candidateId)) return false;
        return await this.host.selectModel?.(command.candidateId) ? {} : false;
      case "answer-approval": {
        const context = this.host.inspect?.();
        const approval = context && sharedContext(context).approval;
        return approval?.id === command.approvalId && approval.canAnswer &&
          this.host.answerApproval?.(command.approvalId, command.decision) ? {} : false;
      }
    }
  }

  async #detach(): Promise<void> {
    // A request already in flight must finish before DELETE or it can recreate the advertisement.
    await this.#inFlight;
    try {
      const response = await fetch(this.registration.url, {
        method: "DELETE", headers: this.registration.headers, redirect: "error", signal: AbortSignal.timeout(requestTimeoutMs),
      });
      await response.body?.cancel();
    } catch {
      // The server's heartbeat timeout also retires the advertisement.
    }
  }
}

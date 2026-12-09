import {
  canShowExactApproval,
  liveShellLimits as limits,
  type LiveShellCommand,
  type LiveShellContext,
  type LiveShellDelivery,
  type LiveShellControl,
  type LiveShellDetail,
  type LiveShellMessage,
  type LiveShellReply,
  type LiveShellSummary,
  type LiveShellUpdate,
  type LiveShellUsage,
} from "../../remote-control/live-shell";
import type { FrameOf } from "../../remote-control/protocol";
import { fail, sha256 } from "../domain";
import { operator, scoped } from "./guards";
import { decideSessionAccess, sessionTarget } from "../session-sync/authorization";
import type { RemotePorts } from "./index";
import type { HumanAuthority, MachineRecord, SessionRow } from "./model";
import { redact } from "./results";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const operationIdPattern = /^[0-9a-f]{64}$/;
const bindingId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const commandName = /^[a-z][a-z0-9-]{0,63}$/;

/** A Hub that sends this header on a poll reply accepts `turnOrigin` on later updates. */
export const liveShellTurnOriginHeader = "Keryx-Live-Shell-Turn-Origin";
/**
 * What started the turn an update names, as the terminal says it: a person at
 * the terminal, or the terminal itself (a finished background task, a message
 * from another agent, a line from a messenger). A terminal that does not say
 * leaves the Hub to infer it, as before the field existed.
 */
export type LiveShellTurnOrigin = "operator" | "automatic";
type ShellUpdate = LiveShellUpdate & { turnOrigin?: LiveShellTurnOrigin };

/** Push triggers one machine may cause in a row before the rest are dropped. */
export const LIVE_SHELL_TRANSITION_BURST = 30;
/** One more trigger is allowed again after this long, so a machine sustains thirty a minute. */
export const LIVE_SHELL_TRANSITION_REFILL_MS = 2_000;
const record = (value: unknown, keys: string[]): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      Object.keys(value).some(key => !keys.includes(key))) {
    fail(400, "invalid-arguments", "Invalid live shell payload");
  }
  return value as Record<string, unknown>;
};
function text(value: unknown, max: number): string {
  if (typeof value !== "string" || Buffer.byteLength(value) > max) {
    fail(400, "invalid-arguments", "Invalid live shell text");
  }
  return value;
}
function displayText(value: unknown, max: number): string {
  return redact(text(value, max));
}
const identifier = (value: unknown, format: RegExp): string => {
  if (typeof value !== "string" || !format.test(value)) {
    fail(400, "invalid-arguments", "Invalid live shell identifier");
  }
  return value;
};

function usage(value: unknown): LiveShellUsage {
  const keys = ["tokensIn", "tokensOut", "cacheRead", "cacheWrite", "activeMs"] as const;
  const raw = record(value, [...keys]);
  const count = (key: typeof keys[number]): number => {
    const amount = raw[key];
    if (typeof amount !== "number" || !Number.isSafeInteger(amount) || amount < 0) {
      fail(400, "invalid-arguments", "Invalid live shell usage");
    }
    return amount;
  };
  return {
    tokensIn: count("tokensIn"), tokensOut: count("tokensOut"),
    cacheRead: count("cacheRead"), cacheWrite: count("cacheWrite"), activeMs: count("activeMs"),
  };
}

function boundedList<T>(value: unknown, max: number, parse: (entry: unknown) => T): T[] {
  if (!Array.isArray(value) || value.length > max) {
    fail(400, "invalid-arguments", "Invalid live shell catalogue");
  }
  return value.map(parse);
}

function parseContext(value: unknown): LiveShellContext {
  const raw = record(value, ["model", "commands", "usage", "approval", "phase"]);
  const context: LiveShellContext = {};
  if (raw.model !== undefined) {
    const model = record(raw.model, ["currentId", "candidates"]);
    const candidates = boundedList(model.candidates, limits.candidateCount, value => {
      const candidate = record(value, ["id", "label"]);
      return { id: identifier(candidate.id, bindingId), label: displayText(candidate.label, limits.descriptionBytes) };
    });
    if (new Set(candidates.map(candidate => candidate.id)).size !== candidates.length) {
      fail(400, "invalid-arguments", "Duplicate live shell model");
    }
    context.model = { currentId: identifier(model.currentId, bindingId), candidates };
  }
  if (raw.commands !== undefined) {
    const commands = boundedList(raw.commands, limits.commandCount, value => {
      const command = record(value, ["name", "description"]);
      return { name: identifier(command.name, commandName), description: displayText(command.description, limits.descriptionBytes) };
    });
    if (new Set(commands.map(command => command.name)).size !== commands.length) {
      fail(400, "invalid-arguments", "Duplicate live shell command");
    }
    context.commands = commands;
  }
  if (raw.usage !== undefined) {
    const counts = record(raw.usage, ["turn", "session"]);
    context.usage = { turn: usage(counts.turn), session: usage(counts.session) };
  }
  if (raw.approval !== undefined) {
    const approval = record(raw.approval, ["id", "tool", "summary", "reason", "canAnswer"]);
    if (typeof approval.canAnswer !== "boolean") fail(400, "invalid-arguments", "Invalid live shell approval");
    const tool = displayText(approval.tool, limits.titleBytes);
    const summary = displayText(approval.summary, limits.approvalSummaryBytes);
    const reason = displayText(approval.reason, limits.descriptionBytes);
    context.approval = {
      id: identifier(approval.id, uuid), tool, summary, reason,
      canAnswer: approval.canAnswer && canShowExactApproval(summary) &&
        tool === approval.tool && summary === approval.summary && reason === approval.reason,
    };
  }
  if (raw.phase !== undefined) {
    if (raw.phase !== "thinking" && raw.phase !== "working" && raw.phase !== "waiting-input") {
      fail(400, "invalid-arguments", "Invalid live shell phase");
    }
    context.phase = raw.phase;
  }
  return context;
}

function parseUpdate(value: unknown): ShellUpdate {
  const raw = record(value, ["projectId", "checkoutId", "title", "busy", "turnId", "turnOrigin", "preview", "messages", "context", "ack", "syncedSessionId"]);
  const projectId = identifier(raw.projectId, bindingId);
  const checkoutId = identifier(raw.checkoutId, bindingId);
  const title = redact(text(raw.title, limits.titleBytes)).trim();
  const busy = raw.busy;
  if (!title || typeof busy !== "boolean" || (!busy && raw.turnId !== undefined)) {
    fail(400, "invalid-arguments", "Invalid live shell status");
  }
  const update: ShellUpdate = { projectId, checkoutId, title, busy };
  if (raw.turnId !== undefined) update.turnId = identifier(raw.turnId, uuid);
  if (raw.turnOrigin !== undefined) {
    if (update.turnId === undefined || (raw.turnOrigin !== "operator" && raw.turnOrigin !== "automatic")) {
      fail(400, "invalid-arguments", "Invalid live shell turn origin");
    }
    update.turnOrigin = raw.turnOrigin;
  }
  if (raw.preview !== undefined) {
    if (!busy || !update.turnId) fail(400, "invalid-arguments", "Live shell preview requires an active turn");
    update.preview = displayText(raw.preview, limits.messageBytes);
  }
  if (raw.messages !== undefined) {
    if (!Array.isArray(raw.messages) || raw.messages.length > limits.messages) {
      fail(400, "invalid-arguments", "Invalid live shell history");
    }
    let bytes = 0;
    update.messages = raw.messages.map(entry => {
      const message = record(entry, ["role", "text"]);
      if (message.role !== "user" && message.role !== "assistant") {
        fail(400, "invalid-arguments", "Invalid live shell message role");
      }
      const safe = redact(text(message.text, limits.messageBytes));
      bytes += Buffer.byteLength(safe);
      if (bytes > limits.historyBytes) fail(413, "quota-exceeded", "Live shell history exceeds quota");
      return { role: message.role, text: safe };
    });
  }
  if (raw.context !== undefined) update.context = parseContext(raw.context);
  // The Hub mints stored session ids as random UUIDs, so only that shape can name one.
  if (raw.syncedSessionId !== undefined) update.syncedSessionId = identifier(raw.syncedSessionId, uuid);
  if (raw.ack !== undefined) {
    const ack = record(raw.ack, ["id", "status", "output"]);
    if (ack.status !== "applied" && ack.status !== "rejected") {
      fail(400, "invalid-arguments", "Invalid live shell acknowledgement");
    }
    update.ack = { id: identifier(ack.id, operationIdPattern), status: ack.status };
    if (ack.output !== undefined && ack.status === "applied") {
      update.ack.output = displayText(ack.output, limits.outputBytes);
    }
  }
  return update;
}

type Lease = { generation: object; actor: string; actorId: string; clientId: string; expiresAt: number };
type Operation = { actor: string; digest: string; delivery: LiveShellDelivery; offered: boolean; approvalId?: string };
type Pending = {
  command: LiveShellCommand;
  authority: HumanAuthority;
  leaseGeneration: Lease["generation"];
  operation: Operation;
  expiresAt: number;
};
type LiveShell = {
  summary: LiveShellSummary;
  /** The stored session the machine says this shell belongs to; never part of `summary`, which every reader gets. */
  syncedSessionId: string | undefined;
  projectId: string;
  machineId: string;
  heartbeatAt: number;
  turnId: string | undefined;
  preview: string | undefined;
  context: LiveShellContext | undefined;
  messages: LiveShellMessage[];
  lease?: Lease;
  operations: Map<string, Operation>;
  outputOperations: Operation[];
  pending?: Pending;
  /**
   * When a message sent through the Hub was applied and the turn it starts has
   * not been seen yet. The mark is for that one turn and for a short time: it
   * goes when a turn is seen to start, when the shell is seen idle (the turn is
   * then already over), and one heartbeat interval after the acknowledgement.
   */
  hubMessageAppliedAt?: number;
  /** The approval the last applied answer sent through the Hub was for. */
  hubAnsweredApprovalId?: string;
  /** A stop sent through the Hub was applied: an approval that goes away with the turn was not answered at the terminal. */
  hubStopApplied?: boolean;
  /** The waiting state whose notice was held back because the shell was in use at its terminal; offered again on later updates while it lasts. */
  heldWaiting?: string;
};

/** What a person waiting on a live shell wants to hear about. */
export type LiveShellTransition = {
  type: "approval-waiting" | "question-waiting" | "turn-finished" | "share-lost";
  projectId: string;
  shellId: string;
  /**
   * Set on a transition that asks somebody to act on the shell (`approval-waiting`, `question-waiting`): the one
   * person who may control it, and so the only one who is told. Absent on a transition that only informs
   * (`turn-finished`, `share-lost`): everyone who may open the project is told.
   */
  onlyFor?: string;
};
/** What became of a transition: it was offered to whoever it is for, or nobody was told because the shell is in use at its terminal. */
export type LiveShellTransitionOutcome = "offered" | "held-at-terminal";
/**
 * Why nobody may control a live shell from the Hub, as stable codes for a client to show. Each is answered with 403
 * to everyone, the person at the terminal included; reading the shell is not affected.
 */
export const LIVE_SHELL_CONTROL_REFUSALS = {
  "machine-pairing-required": "This machine was paired before the Hub recorded who paired it. Pair the machine again to control its sessions from the Hub",
  "session-author-unknown": "This Hub does not hold the stored session this shell names, so nobody can control it from the Hub",
  "session-author-mismatch": "The stored session this shell names belongs to another person than the one who paired this machine, so nobody can control it from the Hub",
} as const;
export type LiveShellControlRefusal = keyof typeof LIVE_SHELL_CONTROL_REFUSALS;

/**
 * Told what happens to live shells, as it happens. Calls are synchronous, on
 * the path of the machine's poll, after the shell's state is updated: an
 * implementation returns at once and does not throw.
 */
export type LiveShellObserver = {
  /**
   * The shell started waiting for an approval or a question, its turn finished, or its share was lost while a turn ran.
   * A turn that ended is reported before the activity of a turn that replaced it in the same update.
   * A waiting state that was held at the terminal is offered again on the shell's later updates while it lasts.
   */
  transition(event: LiveShellTransition): LiveShellTransitionOutcome;
  /** A turn started with no Hub message acknowledged just before it, or an approval was answered with nothing sent through the Hub: somebody is at the terminal. */
  localActivity(event: { projectId: string; shellId: string }): void;
  /** A transition was not offered because its machine is over its allowance: nobody was told. */
  throttled?(event: LiveShellTransition): void;
};
/** What the shell waits for: an approval the Hub can answer, or an answer only the person at the machine can give. */
type Waiting = { type: "approval-waiting" | "question-waiting"; key: string };
const QUESTION = "question";
function waitingOf(context: LiveShellContext | undefined): Waiting | undefined {
  const approval = context?.approval;
  // An approval the terminal did not share with the Hub is, for the Hub, a question: the answer is needed at the machine.
  if (approval) return { type: approval.canAnswer ? "approval-waiting" : "question-waiting", key: `approval:${approval.id}` };
  return context?.phase === "waiting-input" ? { type: "question-waiting", key: QUESTION } : undefined;
}
/**
 * The part of a shell's state the next update is compared with. A turn is the
 * terminal's `turnId`, not `busy`: a terminal is also busy for an open overlay,
 * a queue that is not empty and a held lease, none of which is a turn.
 */
type Observed = { busy: boolean; turnId: string | undefined; approvalId: string | undefined; waiting: Waiting | undefined };
const observed = (shell: LiveShell): Observed => ({ busy: shell.summary.busy, turnId: shell.turnId, approvalId: shell.context?.approval?.id, waiting: waitingOf(shell.context) });
const actorKey = (auth: HumanAuthority) => sha256(JSON.stringify([auth.actor.id, auth.sessionDigest]));

function parseCommand(action: string, args: Record<string, unknown>, id: string): LiveShellCommand {
  switch (action) {
    case "message": {
      const message = text(args.text, limits.messageBytes);
      if (!message.trim()) fail(400, "invalid-arguments", "Enter a message");
      return { id, kind: "message", text: message };
    }
    case "stop":
      return { id, kind: "stop", turnId: identifier(args.turnId, uuid) };
    case "invoke":
      return { id, kind: "invoke", name: identifier(args.name, commandName) };
    case "select-model":
      return { id, kind: "select-model", candidateId: identifier(args.candidateId, bindingId) };
    case "answer-approval": {
      const { decision } = args;
      if (decision !== "allow" && decision !== "deny") fail(400, "invalid-arguments", "Invalid live shell decision");
      return { id, kind: "answer-approval", approvalId: identifier(args.approvalId, uuid), decision };
    }
    default:
      fail(404, "not-found", "Route not found");
  }
}

const actionKeys: Record<string, string[]> = {
  message: ["text"], stop: ["turnId"], invoke: ["name"],
  "select-model": ["candidateId"], "answer-approval": ["approvalId", "decision"],
};

function commandCurrent(shell: LiveShell, command: LiveShellCommand): boolean {
  switch (command.kind) {
    case "message":
      return true; // The shell itself accepts or rejects message delivery.
    case "stop":
      return shell.turnId === command.turnId;
    case "invoke":
      return !shell.summary.busy && !!shell.context?.commands?.some(entry => entry.name === command.name);
    case "select-model":
      return !shell.summary.busy && !!shell.context?.model?.candidates.some(entry => entry.id === command.candidateId);
    case "answer-approval":
      return shell.context?.approval?.id === command.approvalId && shell.context.approval.canAnswer;
  }
}

function discardPending(shell: LiveShell, pending: Pending): void {
  pending.operation.delivery.status = pending.operation.offered ? "unconfirmed" : "rejected";
  delete shell.pending;
}

export function createLiveShells(
  ports: Pick<RemotePorts, "store" | "authorityValid">,
  online: (id: string) => boolean,
  options: { observer?: LiveShellObserver; now?: () => number } = {},
) {
  const shells = new Map<string, LiveShell>();
  const { observer } = options;
  const clock = options.now ?? Date.now;
  /** Per machine: the triggers it may still cause and when that was counted. A machine at its full allowance has no entry. */
  const allowances = new Map<string, { left: number; at: number }>();

  /**
   * Offers a transition to the observer, within the machine's allowance. A machine reports its own state, so the
   * number of people it can have told is bounded here, per machine and not per shell: a new shell id does not
   * start a new count. `dropped`: the machine is over its allowance and nobody was told.
   */
  function offer(machineId: string, event: LiveShellTransition): LiveShellTransitionOutcome | "dropped" {
    if (!observer) return "offered";
    const now = clock();
    const held = allowances.get(machineId);
    const left = held ? Math.min(LIVE_SHELL_TRANSITION_BURST, held.left + Math.floor((now - held.at) / LIVE_SHELL_TRANSITION_REFILL_MS)) : LIVE_SHELL_TRANSITION_BURST;
    // Whole refill steps only: the remainder of a step stays counted towards the next one.
    const at = held && left < LIVE_SHELL_TRANSITION_BURST ? held.at + Math.floor((now - held.at) / LIVE_SHELL_TRANSITION_REFILL_MS) * LIVE_SHELL_TRANSITION_REFILL_MS : now;
    if (left <= 0) {
      observer.throttled?.(event);
      return "dropped";
    }
    const outcome = observer.transition(event);
    // Held at the terminal: nobody was told, so nothing is used up.
    const remaining = outcome === "offered" ? left - 1 : left;
    if (remaining >= LIVE_SHELL_TRANSITION_BURST) allowances.delete(machineId);
    else allowances.set(machineId, { left: remaining, at });
    return outcome;
  }

  /**
   * The one person who may control a shell from the Hub, or why nobody may.
   *
   * The author of a shell is the person who paired its machine: that is the only identity the Hub itself recorded,
   * with a person signed in. The stored session a machine names (`syncedSessionId`) is the machine's own word and is
   * rewritten on every update, so it can never give control to anybody: it can only confirm the pairing person or
   * take control away. So when a shell gains a stored session in the middle of its life, the pairing person stays
   * the author if that session is theirs, and nobody is the author if it is somebody else's or is not on this Hub.
   * A machine cannot hand a shell to another person by naming that person's session.
   *
   * There is no fallback to "any operator of the project": a machine with no recorded pairing person (enrolled
   * before the Hub recorded it) is controlled by nobody until it is paired again.
   */
  function controllerOf(shell: LiveShell): { author: string } | { refusal: LiveShellControlRefusal } {
    const author = ports.store.remote.get<MachineRecord>("remote_machine", shell.machineId)?.pairedBy;
    if (author === undefined) return { refusal: "machine-pairing-required" };
    if (!shell.syncedSessionId) return { author };
    const target = sessionTarget(ports.store.sessionSync.get(shell.syncedSessionId, shell.projectId));
    if (target.kind === "none") return { refusal: "session-author-unknown" };
    return target.ownerId === author ? { author } : { refusal: "session-author-mismatch" };
  }
  /**
   * Only the author of a live shell controls it from the Hub: claims its lease, sends it messages and answers its
   * approvals. Every other operator of the project reads.
   */
  function authorOnly(shell: LiveShell, auth: HumanAuthority): void {
    const controller = controllerOf(shell);
    if ("refusal" in controller) fail(403, controller.refusal, LIVE_SHELL_CONTROL_REFUSALS[controller.refusal]);
    if (controller.author !== auth.actor.id) fail(403, "session-author-required", "Only the author of this session can control it from the Hub");
  }

  /** What a reader is told up front about controlling the shell: the same decision `authorOnly` makes on a write. */
  function controlFor(shell: LiveShell, auth: HumanAuthority): LiveShellControl {
    const controller = controllerOf(shell);
    if ("refusal" in controller) return { allowed: false, reason: controller.refusal };
    // A reviewer reads and never controls; the client knows the reader's role, so the author rule's code serves both.
    const mayWrite = auth.actor.kind === "human" && auth.actor.role === "operator" && controller.author === auth.actor.id;
    return mayWrite ? { allowed: true } : { allowed: false, reason: "session-author-required" };
  }
  /**
   * Offers a transition that asks for an action to the one person who may take it. While nobody may control the
   * shell nobody is asked, nothing is used up, and the wait is offered again on a later update (`held-at-terminal`).
   */
  function ask(shell: LiveShell, event: LiveShellTransition): LiveShellTransitionOutcome | "dropped" {
    const controller = controllerOf(shell);
    if ("refusal" in controller) return "held-at-terminal";
    return offer(shell.machineId, { ...event, onlyFor: controller.author });
  }

  function visible(shell: LiveShell, projectId: string): boolean {
    if (shell.projectId !== projectId || !online(shell.machineId)) return false;
    const machine = ports.store.remote.get<MachineRecord>("remote_machine", shell.machineId);
    return !!machine && !machine.revoked && machine.projectIds.includes(projectId);
  }
  /** Retires what is out of time. `polling` is the shell whose own poll is being answered: a poll that arrives proves the share is not lost. */
  function expire(polling?: string) {
    const now = clock();
    for (const [id, shell] of shells) {
      if (id !== polling && now - shell.heartbeatAt >= limits.heartbeatMs) {
        shells.delete(id);
        // A terminal that went silent in the middle of a turn: the share is lost. One with no turn just ended.
        if (shell.turnId !== undefined) offer(shell.machineId, { type: "share-lost", projectId: shell.projectId, shellId: id });
        continue;
      }
      if (shell.lease && shell.lease.expiresAt <= now) delete shell.lease;
      const pending = shell.pending;
      if (pending && (pending.expiresAt <= now || shell.lease?.generation !== pending.leaseGeneration ||
          !ports.authorityValid(pending.authority, shell.projectId))) {
        discardPending(shell, pending);
      }
    }
  }

  function checkoutShared(machineId: string, projectId: string, checkoutId: string): boolean {
    expire();
    return [...shells.values()].some(shell => shell.machineId === machineId &&
      shell.projectId === projectId && shell.summary.checkoutId === checkoutId);
  }

  /**
   * Compares the shell's state before and after one update and reports what
   * changed. `applied` is the command this update acknowledged as applied.
   * A new shell has no state before: a turn it already runs did not start here.
   * `origin` is what the terminal says started the turn this update names, when it says.
   */
  function report(shell: LiveShell, shellId: string, before: Observed | undefined, applied: Operation | undefined, origin: LiveShellTurnOrigin | undefined): void {
    if (!observer) return;
    const after = observed(shell);
    const target = { projectId: shell.projectId, shellId };
    const turnStarted = after.turnId !== undefined && after.turnId !== before?.turnId;
    const turnFinished = before?.turnId !== undefined && before.turnId !== after.turnId;
    if (applied?.approvalId !== undefined) shell.hubAnsweredApprovalId = applied.approvalId;
    if (applied?.delivery.kind === "stop") shell.hubStopApplied = true;
    // A terminal may take a message and name its turn one update later, so the acknowledgement marks the next turn
    // as the Hub's. The mark is bounded three ways so that it cannot pass to a turn typed at the terminal after the
    // Hub's turn came and went unseen: a turn seen to start uses it up, an idle shell ends it, and it lasts one
    // heartbeat interval. Inside that interval the two cases cannot be told apart, and the turn is taken for the Hub's.
    if (applied?.delivery.kind === "message") shell.hubMessageAppliedAt = clock();
    const hubStarted = shell.hubMessageAppliedAt !== undefined && clock() - shell.hubMessageAppliedAt <= limits.heartbeatMs;
    // A turn the terminal started by itself has nobody at the terminal: it holds no push back. A terminal that
    // does not say what started the turn is taken at the inference: no Hub message, so a person typed it.
    const startedLocally = before !== undefined && turnStarted && !hubStarted && origin !== "automatic";
    if (turnStarted || !after.busy) delete shell.hubMessageAppliedAt;
    const answeredLocally = before?.approvalId !== undefined && before.approvalId !== after.approvalId && shell.hubAnsweredApprovalId !== before.approvalId && !shell.hubStopApplied;
    if (turnFinished || before?.approvalId !== after.approvalId) shell.hubStopApplied = false;
    // The order is the order things happened in. An approval answered at the terminal belongs to the turn that
    // was running, so it is marked before that turn's finish is offered. A turn that starts in this update started
    // after the one it replaced ended, so its mark comes after that finish and before what the new turn waits for.
    if (answeredLocally) observer.localActivity(target);
    if (turnFinished) offer(shell.machineId, { type: "turn-finished", ...target });
    if (startedLocally) observer.localActivity(target);
    const waiting = after.waiting;
    // Each wait is announced once: an approval by its id, a question from the moment the shell starts waiting for
    // one until it stops. A wait that follows another directly is a new wait, with a hold-back of its own.
    const waitingStarted = waiting !== undefined && waiting.key !== before?.waiting?.key;
    if (waiting !== undefined && (waitingStarted || shell.heldWaiting === waiting.key)) {
      // Held at the terminal, or the machine is over its allowance: nobody was told, so the same wait is offered again
      // on the next update. Offered: nobody is told twice.
      if (ask(shell, { type: waiting.type, ...target }) === "offered") delete shell.heldWaiting;
      else shell.heldWaiting = waiting.key;
    } else delete shell.heldWaiting;
  }

  function forMachine(machine: MachineRecord, shellId: string, method: string, input: unknown): LiveShellReply {
    // The shell's own poll does not retire it, however long it was silent: the others are judged as usual.
    expire(shells.get(shellId)?.machineId === machine.machineId ? shellId : undefined);
    identifier(shellId, uuid);
    let shell = shells.get(shellId);
    if (shell && shell.machineId !== machine.machineId) fail(404, "not-found", "Live shell not found");
    if (method === "DELETE") {
      shells.delete(shellId);
      return { command: null };
    }
    if (method !== "POST") fail(404, "not-found", "Route not found");
    const update = parseUpdate(input);
    const inventory = ports.store.remote.get<FrameOf<"inventory">["payload"]>("remote_inventory", machine.machineId);
    if (!machine.projectIds.includes(update.projectId)) {
      fail(403, "scope-denied", "Live shell requires an enrolled machine and a mapped checkout");
    }
    if (!online(machine.machineId) || machine.inventoryEpoch !== machine.epoch ||
        !inventory || inventory.inventoryVersion !== machine.inventoryVersion) {
      fail(409, "machine-offline", "Wait for the machine inventory to reconnect");
    }
    const checkout = inventory.checkouts.find(item => item.projectId === update.projectId && item.checkoutId === update.checkoutId);
    if (!checkout) {
      fail(403, "scope-denied", "Live shell requires an enrolled machine and a mapped checkout");
    }
    if (shell && (shell.projectId !== update.projectId || shell.summary.checkoutId !== update.checkoutId)) {
      fail(409, "payload-conflict", "Live shell cannot change its project or checkout");
    }
    const before = shell && observed(shell);
    const summary: LiveShellSummary = {
      id: shellId, machineName: machine.displayName, checkoutId: update.checkoutId,
      title: update.title, busy: update.busy, stopTurnId: update.turnId ?? null,
    };
    if (!shell) {
      if (checkout.busy || checkoutShared(machine.machineId, update.projectId, update.checkoutId) ||
          ports.store.remote.all<SessionRow>("remote_session", { machineId: machine.machineId, projectId: update.projectId })
            .some(row => row.record.checkoutId === update.checkoutId &&
              (row.record.state !== "closed" || row.resumingOperationId))) {
        fail(409, "machine-busy", "A session already uses this checkout");
      }
      if (shells.size >= limits.sessions) fail(429, "quota-exceeded", "Too many shared shells");
      shell = { summary, syncedSessionId: update.syncedSessionId, projectId: update.projectId, machineId: machine.machineId,
        heartbeatAt: clock(), turnId: update.turnId, context: update.context, preview: update.preview,
        messages: [], operations: new Map(), outputOperations: [] };
      shells.set(shellId, shell);
    }
    shell.summary = summary;
    shell.syncedSessionId = update.syncedSessionId;
    shell.turnId = update.turnId;
    shell.preview = update.preview;
    shell.context = update.context;
    shell.heartbeatAt = clock();
    if (update.messages) shell.messages = update.messages;
    // A lease taken before the machine named the stored session, or before that session changed hands, does not
    // outlive it: control is the author's alone from the update that names the session. A session the Hub does not
    // hold has no known author, so every lease ends there, whoever holds it.
    if (shell.lease) {
      const controller = controllerOf(shell);
      if ("refusal" in controller || controller.author !== shell.lease.actorId) {
        delete shell.lease;
        if (shell.pending) discardPending(shell, shell.pending);
      }
    }
    let applied: Operation | undefined;
    if (update.ack) {
      const operation = shell.operations.get(update.ack.id);
      if (operation?.offered && (operation.delivery.status === "pending" || operation.delivery.status === "unconfirmed")) {
        operation.delivery.status = update.ack.status;
        if (update.ack.status === "applied") applied = operation;
        if (operation.delivery.kind === "invoke" && update.ack.output !== undefined) {
          operation.delivery.output = update.ack.output;
          shell.outputOperations.push(operation);
          if (shell.outputOperations.length > limits.outputCount) {
            const oldest = shell.outputOperations.shift();
            if (oldest) delete oldest.delivery.output;
          }
        }
      }
      if (shell.pending?.command.id === update.ack.id) delete shell.pending;
    }
    report(shell, shellId, before, applied, update.turnOrigin);
    const pending = shell.pending;
    if (!pending) return { command: null };
    if (!commandCurrent(shell, pending.command)) {
      discardPending(shell, pending);
      return { command: null };
    }
    pending.operation.offered = true;
    return { command: pending.command };
  }

  /**
   * The summary one reader gets. The machine names the stored session and cannot be trusted to name only
   * its own, so the identifier goes out only when the library would let this reader read that session:
   * the decision is the library's own read decision, taken on what the store holds for that id in this
   * project. Otherwise the key is absent, so the answer is the same as for a shell with no stored copy.
   */
  function summaryFor(shell: LiveShell, auth: HumanAuthority): LiveShellSummary {
    const id = shell.syncedSessionId;
    if (!id) return shell.summary;
    const target = sessionTarget(ports.store.sessionSync.get(id, shell.projectId));
    const decision = decideSessionAccess({ principal: auth.actor, projectId: shell.projectId, action: "read", target });
    return decision.allow ? { ...shell.summary, syncedSessionId: id } : shell.summary;
  }

  function read(projectId: string, shellId: string | undefined, auth: HumanAuthority, operationId: string | null): { shells: LiveShellSummary[] } | LiveShellDetail {
    scoped(auth, projectId, ports.store.load());
    expire();
    if (!shellId) return { shells: [...shells.values()].filter(shell => visible(shell, projectId)).map(shell => summaryFor(shell, auth)) };
    const shell = shells.get(shellId);
    if (!shell || !visible(shell, projectId)) fail(404, "not-found", "Live shell not found");
    const actor = actorKey(auth);
    const operation = operationId
      ? shell.operations.get(identifier(operationId, operationIdPattern))
      : [...shell.operations.values()].reverse().find(operation => operation.actor === actor);
    const delivery = operation?.actor === actor ? operation.delivery : null;
    return {
      shell: summaryFor(shell, auth), messages: shell.messages, controllerHeld: !!shell.lease, control: controlFor(shell, auth), delivery,
      ...(shell.context === undefined ? {} : { context: shell.context }),
      ...(shell.preview ? { preview: shell.preview } : {}),
    };
  }

  function mutate(projectId: string, shellId: string, action: string, auth: HumanAuthority, key: string, input: unknown) {
    operator(auth);
    scoped(auth, projectId, ports.store.load());
    expire();
    const shell = shells.get(shellId);
    if (!shell || !visible(shell, projectId)) fail(404, "not-found", "Live shell not found");
    authorOnly(shell, auth);
    const args = record(input, ["clientId", ...(Object.hasOwn(actionKeys, action) ? actionKeys[action]! : [])]);
    const clientId = identifier(args.clientId, uuid);
    const actor = actorKey(auth);
    const lease = shell.lease;
    const ownLease = lease?.actor === actor && lease.clientId === clientId ? lease : undefined;
    if (action === "claim" || action === "renew") {
      if (action === "renew" && !ownLease) fail(409, "controller-expired", "Live shell controller expired");
      if (shell.lease && !ownLease) fail(409, "controller-conflict", "Another client controls this shell");
      shell.lease = { generation: ownLease?.generation ?? {}, actor, actorId: auth.actor.id, clientId, expiresAt: clock() + limits.controlMs };
      return { ok: true };
    }
    if (action === "release") {
      if (ownLease) delete shell.lease;
      expire();
      return { ok: true };
    }
    const operationId = sha256(JSON.stringify([actor, projectId, shellId, action, key]));
    const command = parseCommand(action, args, operationId);
    const digest = sha256(JSON.stringify([clientId, command]));
    const previous = shell.operations.get(operationId);
    if (previous) {
      if (previous.digest !== digest) fail(409, "payload-conflict", "Live shell operation changed");
      return { operationId };
    }
    if (!ownLease) fail(409, "controller-conflict", "Current live shell controller required");
    if (shell.pending) fail(409, "session-busy", "The shell has not confirmed the previous command");
    if (shell.operations.size >= limits.operations) fail(429, "quota-exceeded", "Share the shell again to accept more commands");
    if (!commandCurrent(shell, command)) fail(409, "stale-reference", "The requested shell action is no longer available");
    const operation: Operation = {
      actor, digest, delivery: { id: operationId, kind: command.kind, status: "pending" }, offered: false,
      ...(command.kind === "answer-approval" ? { approvalId: command.approvalId } : {}),
    };
    shell.operations.set(operationId, operation);
    shell.pending = {
      command, authority: auth, leaseGeneration: ownLease.generation, operation,
      expiresAt: clock() + limits.deliveryMs,
    };
    return { operationId };
  }

  return {
    forMachine, read, mutate, expire: () => expire(), checkoutShared,
    close: () => { shells.clear(); allowances.clear(); },
  };
}

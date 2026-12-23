import { expect, test } from "bun:test";
import type { AgentIO, ApproverProvenance } from "../commands/agent";
import {
  createForegroundAgentIoFacade,
  type TurnScopedIo,
  createForegroundForceHandoff,
  createForegroundOperationOwner,
  finalizeWikiForegroundOperation,
  forceForegroundQueueItem,
  runAfterForegroundSettlement,
  settleForegroundOperation,
  withTurnScopedIo,
} from "./foreground-operation";

// Two Force presses arriving while one operation is still settling.
//
// This is the case review reached by deleting `if (!ownsSettlement) return;`
// from the shell: all four source-text assertions kept passing and the whole
// 101-test file stayed green, because those assertions read tui-shell.ts as
// TEXT and never ran it. The guard now lives in a function a test can call,
// and these tests call it.
//
// The invariant is the owner's: `begin()` throws when an operation is already
// active. A second waiter dispatching into the operation the first has
// re-opened is therefore not a silent mis-order — it is an exception thrown
// out of a floating promise, which is how it reached review twice before.
test("flow 219: a second Force during settlement does not open a second dispatch", async () => {
  const owner = createForegroundOperationOwner();
  const handoff = createForegroundForceHandoff<string>();
  const runs: string[] = [];

  const token = owner.begin();
  // `run` re-opens the operation exactly as `runLine` does in the shell, which
  // is what makes a second concurrent dispatch throw rather than merely
  // duplicate.
  const run = (item: string): void => {
    runs.push(item);
    owner.begin();
  };

  const first = forceForegroundQueueItem(owner, handoff, "q1", { run });
  const second = forceForegroundQueueItem(owner, handoff, "q2", { run });

  owner.settle(token);
  await Promise.all([first, second]);

  expect(runs).toEqual(["q1"]);
  expect(handoff.hasPending).toBe(true);
});

test("flow 219: the deferred press keeps its place for the next finalizer", async () => {
  // The second item is not lost, only deferred: it stays at the head of the
  // queue for the following foreground finalizer to drain in FIFO order.
  const owner = createForegroundOperationOwner();
  const handoff = createForegroundForceHandoff<string>();
  const runs: string[] = [];

  const token = owner.begin();
  await Promise.all([
    forceForegroundQueueItem(owner, handoff, "q1", { run: (i) => void runs.push(i) }),
    forceForegroundQueueItem(owner, handoff, "q2", { run: (i) => void runs.push(i) }),
    Promise.resolve().then(() => owner.settle(token)),
  ]);

  expect(runs).toEqual(["q1"]);
  expect(handoff.takeNext()).toBe("q2");
});

test("flow 219: forcing announces and cancels even when it does not own the settlement", async () => {
  // The deferred press must still cancel and still tell the operator, or the
  // second Ctrl-key press looks like it did nothing.
  const owner = createForegroundOperationOwner();
  const handoff = createForegroundForceHandoff<string>();
  const announced: number[] = [];

  const token = owner.begin();
  const signal = owner.signal;

  await Promise.all([
    forceForegroundQueueItem(owner, handoff, "q1", { run: () => {}, announce: () => void announced.push(1) }),
    forceForegroundQueueItem(owner, handoff, "q2", { run: () => {}, announce: () => void announced.push(2) }),
    Promise.resolve().then(() => owner.settle(token)),
  ]);

  expect(announced).toEqual([1, 2]);
  expect(signal.aborted).toBe(true);
});

test("flow 219: a Force-style handoff runs exactly once after the active operation settles", async () => {
  const owner = createForegroundOperationOwner();
  const operation = owner.begin();
  let runs = 0;

  const handoff = runAfterForegroundSettlement(owner, () => {
    runs += 1;
  });

  owner.cancel("forced queue item");
  owner.settle(operation);
  owner.settle(operation); // a stale duplicate finalizer must not run the handoff again
  await handoff;

  expect(runs).toBe(1);
});

test("flow 219: Force handoffs preserve every pre-settlement selection in order", async () => {
  const owner = createForegroundOperationOwner();
  const operation = owner.begin();
  const handoff = createForegroundForceHandoff<string>();
  const dispatched: string[] = [];

  expect(handoff.enqueue("first")).toBe(true);
  expect(handoff.enqueue("second")).toBe(false);

  const settleFirst = runAfterForegroundSettlement(owner, () => {
    const next = handoff.takeAfterSettlement();
    if (next !== undefined) dispatched.push(next);
  });

  owner.cancel("first item forced");
  owner.settle(operation);
  await settleFirst;

  const next = handoff.takeNext();
  if (next !== undefined) dispatched.push(next);

  expect(dispatched).toEqual(["first", "second"]);
  expect(handoff.takeNext()).toBeUndefined();
});

test("flow 219: disposal before settlement suppresses a deferred Force handoff", async () => {
  const owner = createForegroundOperationOwner();
  const operation = owner.begin();
  let runs = 0;
  const handoff = runAfterForegroundSettlement(owner, () => {
    runs += 1;
  });

  owner.dispose();
  owner.settle(operation);
  await handoff;

  expect(runs).toBe(0);
});

test("flow 219: wiki finalization clears live abort busy state without rendering or draining", () => {
  const events: string[] = [];
  const callbacks = {
    stopBusy: () => events.push("stopBusy"),
    complete: () => events.push("render-and-drain"),
  };

  expect(finalizeWikiForegroundOperation({ aborted: true, disposed: false }, callbacks)).toBe("aborted");
  expect(events).toEqual(["stopBusy"]);

  events.length = 0;
  expect(finalizeWikiForegroundOperation({ aborted: true, disposed: true }, callbacks)).toBe("disposed");
  expect(events).toEqual([]);
});

test("flow 219: a stale or disposed foreground AgentIO facade suppresses every callback and defaults approvals to deny", async () => {
  const owner = createForegroundOperationOwner();
  const operation = owner.begin();
  const received: string[] = [];
  const io: AgentIO = {
    write: (text) => received.push(`write:${text}`),
    onHistoryChange: (kind) => received.push(`history:${kind}`),
    onAssistantText: (text) => received.push(`assistant:${text}`),
    onReasoning: (text) => received.push(`reasoning:${text}`),
    onReasoningDelta: (delta) => received.push(`reasoning-delta:${delta.text ?? ""}`),
    onReasoningEnd: (info) => received.push(`reasoning-end:${info.text}`),
    onSystem: (text) => received.push(`system:${text}`),
    onAutoApproved: (tool) => received.push(`auto:${tool}`),
    requestApproval: async (tool) => {
      received.push(`approval:${tool}`);
      return true;
    },
  };
  const stale = createForegroundAgentIoFacade(owner, operation, io);

  stale.write("before");
  expect(await stale.requestApproval?.("shell_exec", "{}", undefined)).toBe(true);
  owner.settle(operation);
  const current = owner.begin();

  stale.write("late");
  stale.onHistoryChange?.("assistant_final");
  stale.onAssistantText?.("late");
  stale.onReasoning?.("late");
  stale.onReasoningDelta?.({ text: "late" });
  stale.onReasoningEnd?.({ text: "late", redacted: false });
  stale.onSystem?.("late");
  stale.onAutoApproved?.("shell_exec", "{}", { destructive: false, credentials: false });
  expect(await stale.requestApproval?.("shell_exec", "{}", undefined)).toBe(false);

  owner.dispose();
  const disposed = createForegroundAgentIoFacade(owner, current, io);
  disposed.write("after dispose");
  expect(await disposed.requestApproval?.("shell_exec", "{}", undefined)).toBe(false);

  expect(received).toEqual(["write:before", "approval:shell_exec"]);
});

test("flow 268 T17: an accepted foreground facade forwards onReasoningDelta and onReasoningEnd unchanged", () => {
  const owner = createForegroundOperationOwner();
  const operation = owner.begin();
  const received: string[] = [];
  const io: AgentIO = {
    write: () => {},
    onReasoningDelta: (delta) => received.push(`delta:${delta.text ?? ""}:${delta.redacted ?? false}`),
    onReasoningEnd: (info) => received.push(`end:${info.text}:${info.redacted}:${info.durationMs ?? "-"}:${info.tokens ?? "-"}`),
  };
  const facade = createForegroundAgentIoFacade(owner, operation, io);

  facade.onReasoningDelta?.({ text: "chunk one" });
  facade.onReasoningDelta?.({ text: "chunk two", redacted: false });
  facade.onReasoningEnd?.({ text: "chunk one chunk two", redacted: false, durationMs: 1200, tokens: 18 });

  expect(received).toEqual([
    "delta:chunk one:false",
    "delta:chunk two:false",
    "end:chunk one chunk two:false:1200:18",
  ]);
});

test("withTurnScopedIo lays a turn's hooks over the shell io, leaves the shell io alone and reads the rest live", () => {
  const received: string[] = [];
  const io: AgentIO = { write: (text) => received.push(`write:${text}`), permissionMode: () => "auto" };
  const scoped = withTurnScopedIo(io, { permissionMode: () => "ask", mcpGrantsApply: () => false });

  expect(scoped.permissionMode?.()).toBe("ask");
  expect(scoped.mcpGrantsApply?.()).toBe(false);
  expect(io.permissionMode?.()).toBe("auto");
  expect(io.mcpGrantsApply).toBeUndefined();

  scoped.write("a");
  io.onSystem = (text) => received.push(`system:${text}`);
  scoped.onSystem?.("late");
  expect(received).toEqual(["write:a", "system:late"]);
});

test("a self-answered question reaches the shell while the turn is current and never after it settled", () => {
  const owner = createForegroundOperationOwner();
  const operation = owner.begin();
  const received: string[] = [];
  const io: AgentIO = { write: () => {}, onQuestionSelfAnswered: (question, label) => received.push(`${question}->${label}`) };
  const facade = createForegroundAgentIoFacade(owner, operation, io);

  facade.onQuestionSelfAnswered?.("Which scope?", "Full");
  owner.settle(operation);
  owner.begin();
  facade.onQuestionSelfAnswered?.("Which scope?", "Small");

  expect(received).toEqual(["Which scope?->Full"]);
});

test("the facade's approver says whether its turn is still current, so a displaced turn's no is not a person's refusal", () => {
  const owner = createForegroundOperationOwner();
  const operation = owner.begin();
  const facade = createForegroundAgentIoFacade(owner, operation, { write: () => {}, requestApproval: async () => false });
  const { current } = facade.requestApproval as unknown as ApproverProvenance;

  expect(typeof current).toBe("function");
  expect(current?.()).toBe(true);
  owner.settle(operation);
  owner.begin();
  expect(current?.()).toBe(false);
});

test("flow 219: an approval resolved after disposal remains denied", async () => {
  const owner = createForegroundOperationOwner();
  const operation = owner.begin();
  let resolveApproval!: (approved: boolean) => void;
  const approval = new Promise<boolean>((resolve) => {
    resolveApproval = resolve;
  });
  const io: AgentIO = { write: () => {}, requestApproval: async () => approval };
  const facade = createForegroundAgentIoFacade(owner, operation, io);

  const result = facade.requestApproval?.("shell_exec", "{}", undefined);
  owner.dispose();
  resolveApproval(true);

  expect(await result).toBe(false);
});


test("foreground facade shares MCP grants but denies their use after losing ownership", () => {
  const owner = createForegroundOperationOwner();
  const operation = owner.begin();
  const trustedMcpTools = new Map([["playwright__snapshot", "fp-1"]]);
  const mcpToolFingerprint = (fqn: string): string | undefined => (fqn === "playwright__snapshot" ? "fp-1" : undefined);
  const io: AgentIO = { write: () => {}, trustedMcpTools, mcpToolFingerprint, permissionMode: () => "trust", readOnly: () => false };
  const facade = createForegroundAgentIoFacade(owner, operation, io);
  expect(facade.trustedMcpTools).toBe(trustedMcpTools);
  expect(facade.mcpToolFingerprint).toBe(mcpToolFingerprint);
  expect(facade.permissionMode?.()).toBe("trust");
  expect(facade.readOnly?.()).toBe(false);
  owner.settle(operation);
  expect(facade.readOnly?.()).toBe(true);
  expect(facade.permissionMode?.()).toBe("ask");
});

test("flow 396: the hooks of a Telegram turn reach that turn's facade only, never the shell's own io or another turn", async () => {
  const owner = createForegroundOperationOwner();
  const operation = owner.begin();
  const asked: string[] = [];
  const auto: string[] = [];
  // The shell's io is the typed-turn behaviour: ask in the dock, mode ask, MCP grants apply.
  const io: AgentIO = {
    write: () => {},
    permissionMode: () => "ask",
    mcpGrantsApply: () => true,
    requestApproval: async (tool) => {
      asked.push(`dock:${tool}`);
      return false;
    },
    onAutoApproved: (tool) => auto.push(`typed:${tool}`),
  };
  const telegram: TurnScopedIo = {
    permissionMode: () => "trust",
    mcpGrantsApply: () => false,
    requestApproval: async (tool) => {
      asked.push(`topic:${tool}`);
      return true;
    },
    onAutoApproved: (tool) => auto.push(`telegram:${tool}`),
  };

  const telegramTurn = createForegroundAgentIoFacade(owner, operation, io, telegram);
  expect(telegramTurn.permissionMode?.()).toBe("trust");
  expect(telegramTurn.mcpGrantsApply?.()).toBe(false);
  expect(await telegramTurn.requestApproval?.("shell_exec", "{}", undefined)).toBe(true);
  telegramTurn.onAutoApproved?.("shell_exec", "{}", { destructive: false, credentials: false });

  // The shell's io, and a facade made without the hooks, are untouched by the Telegram turn running beside them.
  expect(io.permissionMode?.()).toBe("ask");
  expect(io.mcpGrantsApply?.()).toBe(true);
  expect(await io.requestApproval?.("shell_exec", "{}", undefined)).toBe(false);
  const typedTurn = createForegroundAgentIoFacade(owner, operation, io);
  expect(typedTurn.permissionMode?.()).toBe("ask");
  expect(typedTurn.mcpGrantsApply?.()).toBe(true);
  expect(await typedTurn.requestApproval?.("shell_exec", "{}", undefined)).toBe(false);
  typedTurn.onAutoApproved?.("shell_exec", "{}", { destructive: false, credentials: false });

  expect(asked).toEqual(["topic:shell_exec", "dock:shell_exec", "dock:shell_exec"]);
  expect(auto).toEqual(["telegram:shell_exec", "typed:shell_exec"]);

  // Losing ownership still wins over the hooks: a stale Telegram turn is a deny and mode ask.
  owner.settle(operation);
  expect(telegramTurn.permissionMode?.()).toBe("ask");
  expect(await telegramTurn.requestApproval?.("shell_exec", "{}", undefined)).toBe(false);
});


test("ordinary cancellation still accepts stopped callbacks and finalization", () => {
  const owner = createForegroundOperationOwner();
  const token = owner.begin();
  const painted: string[] = [];
  const facade = createForegroundAgentIoFacade(owner, token, { write: () => {}, onSystem: s => painted.push(s) });
  owner.cancel("user interruption");
  facade.onSystem?.("[stopped]");
  expect(painted).toEqual(["[stopped]"]);
  expect(settleForegroundOperation(owner, token)).toBe(true);
});

test("a settlement handoff cannot dispatch into a replacement session", async () => {
  const owner = createForegroundOperationOwner();
  const token = owner.begin();
  let dispatched = 0;
  const pending = runAfterForegroundSettlement(owner, () => { dispatched += 1; });
  owner.invalidateSession();
  owner.settle(token);
  await pending;
  expect(dispatched).toBe(0);
});


test("session switch parks old Force selections and permits a fresh settlement handoff", async () => {
  const owner = createForegroundOperationOwner();
  const token = owner.begin();
  const handoff = createForegroundForceHandoff<string>();
  const dispatched: string[] = [];
  const requeued: string[] = [];
  const old = forceForegroundQueueItem(owner, handoff, "old", {
    run: item => dispatched.push(item),
    requeue: items => requeued.push(...items),
  });
  owner.invalidateSession();
  // The session switch takes the parked line back (the shell re-queues it)
  // instead of clearing it — clearing is what made the operator's message vanish.
  expect(handoff.drainPending()).toEqual(["old"]);
  expect(handoff.isAwaitingSettlement).toBe(false);
  owner.settle(token);
  const freshToken = owner.begin();
  const fresh = forceForegroundQueueItem(owner, handoff, "fresh", { run: item => dispatched.push(item) });
  await old;
  expect(requeued).toEqual([]);
  expect(handoff.pendingCount).toBe(1);
  owner.settle(freshToken);
  await fresh;
  expect(dispatched).toEqual(["fresh"]);
  expect(handoff.hasPending).toBe(false);
  expect(handoff.isAwaitingSettlement).toBe(false);
});

test("flow 441: pendingCount is the number of deferred forced items, and falls as they are taken", () => {
  const handoff = createForegroundForceHandoff<string>();
  expect(handoff.pendingCount).toBe(0);
  handoff.enqueue("q1");
  handoff.enqueue("q2");
  expect(handoff.pendingCount).toBe(2);
  expect(handoff.takeNext()).toBe("q1");
  expect(handoff.pendingCount).toBe(1);
});

test("a model call of a turn that was cancelled still reaches the spend ledger's hook", () => {
  const owner = createForegroundOperationOwner();
  const operation = owner.begin();
  const calls: unknown[] = [];
  const facade = createForegroundAgentIoFacade(owner, operation, { write: () => {}, onUsage: () => calls.push("shown"), onModelCall: (call) => calls.push(call) });
  owner.settle(operation);
  const call = { provider: "p", model: "m", usage: undefined };
  facade.onUsage?.({});
  facade.onModelCall?.(call);
  expect(calls).toEqual([call]);
});

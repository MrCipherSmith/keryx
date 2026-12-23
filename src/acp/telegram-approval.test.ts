import { expect, test } from "bun:test";
import { raceProjectedApproval } from "./telegram-approval";
import type { LiveShellDecision } from "../remote-control/live-shell";
import type { AcpClientRequestOutcome } from "./client-requests";
import type { PressedApproval } from "../remote/client";

const choices = [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" as const }, { optionId: "reject_once", name: "Reject", kind: "reject_once" as const }];
function setup() {
  let resolveDesktop!: (outcome: AcpClientRequestOutcome) => void;
  const desktop = new Promise<AcpClientRequestOutcome>((resolve) => { resolveDesktop = resolve; });
  let claim!: (answer: PressedApproval) => boolean;
  let projectionSignal!: AbortSignal;
  let cancelled = 0;
  const turn = new AbortController();
  let current = true;
  const result = raceProjectedApproval({ desktop: () => desktop, cancelDesktop: () => { cancelled++; },
    project: (signal, accept) => { projectionSignal = signal; claim = accept; return true; },
    current: () => current, choices, turnSignal: turn.signal, timeoutMs: 1000 });
  return { result, resolveDesktop, claim: (answer: PressedApproval) => claim(answer), projectionSignal: () => projectionSignal, cancelled: () => cancelled, turn, stale: () => { current = false; } };
}

test("Telegram wins once and closes Desktop, invalid and late presses cannot win", async () => {
  const s = setup();
  expect(s.claim({ decision: "allow" })).toBe(false);
  expect(s.claim({ decision: "always", fromId: 42 })).toBe(false);
  expect(s.claim({ decision: "allow", fromId: 42 })).toBe(true);
  expect(s.claim({ decision: "deny", fromId: 42 })).toBe(false);
  expect(await s.result).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
  expect(s.cancelled()).toBe(1);
  expect(s.projectionSignal().aborted).toBe(false);
});

test("Desktop winner closes Telegram projection and stale answers fail", async () => {
  const s = setup();
  s.resolveDesktop({ kind: "result", result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
  expect(await s.result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
  expect(s.projectionSignal().aborted).toBe(true);
  expect(s.claim({ decision: "allow", fromId: 42 })).toBe(false);
  const stale = setup();
  stale.stale();
  expect(stale.claim({ decision: "allow", fromId: 42 })).toBe(false);
  stale.turn.abort();
  expect(await stale.result).toBeUndefined();
});

test("turn cancellation settles both sides closed", async () => {
  const s = setup();
  s.turn.abort();
  expect(await s.result).toBeUndefined();
  expect(s.cancelled()).toBe(1);
  expect(s.claim({ decision: "allow", fromId: 42 })).toBe(false);
});

test("slice 5: a remote winner hands cancelDesktop the option it picked", async () => {
  const closes: (string | undefined)[][] = [];
  let claim!: (answer: PressedApproval) => boolean;
  const result = raceProjectedApproval({ desktop: () => new Promise(() => {}), cancelDesktop: (by, kind, optionId) => { closes.push([by, kind, optionId]); },
    project: (_signal, accept) => { claim = accept; return true; }, current: () => true, choices, turnSignal: new AbortController().signal, timeoutMs: 1000 });
  expect(claim({ decision: "deny", fromId: 42 })).toBe(true);
  expect(await result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
  expect(closes).toEqual([["telegram", "answered", "reject_once"]]);
});

test("slice 5: the Desktop outcome is reported after the claim: used when it won, not used when the decision had settled", async () => {
  const reports: [string, boolean][] = [];
  const order: string[] = [];
  const race = (current: () => boolean) => {
    let resolveDesktop!: (outcome: AcpClientRequestOutcome) => void;
    let claim!: (answer: PressedApproval) => boolean;
    const turn = new AbortController();
    const result = raceProjectedApproval({ desktop: () => new Promise((resolve) => { resolveDesktop = resolve; }),
      cancelDesktop: (_by, kind) => { order.push(`cancel:${kind}`); },
      desktopSettled: (outcome, used) => { order.push("desktop"); reports.push([outcome.kind === "result" ? JSON.stringify(outcome.result) : outcome.kind, used]); },
      project: (_signal, accept) => { claim = accept; return true; }, current, choices, turnSignal: turn.signal, timeoutMs: 1000 });
    return { result, resolveDesktop: (o: AcpClientRequestOutcome) => resolveDesktop(o), claim: (a: PressedApproval) => claim(a), turn };
  };
  const won = race(() => true);
  won.resolveDesktop({ kind: "result", result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
  expect(await won.result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
  expect(reports.at(-1)).toEqual([JSON.stringify({ outcome: { outcome: "selected", optionId: "reject_once" } }), true]);

  // The turn ended by itself between the Desktop answer and the claim: the answer is not used, the call is denied, and
  // the report comes after the decision's own close, so the record follows what the tool got.
  let live = true;
  const stale = race(() => live);
  live = false;
  order.length = 0;
  stale.resolveDesktop({ kind: "result", result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  expect(await stale.result).toBeUndefined();
  await Promise.resolve();
  expect(reports.at(-1)).toEqual([JSON.stringify({ outcome: { outcome: "selected", optionId: "allow_once" } }), false]);
  expect(order).toEqual(["cancel:cancelled", "desktop"]);

  // Telegram won first: the Desktop answer that follows is reported unused.
  const late = race(() => true);
  expect(late.claim({ decision: "deny", fromId: 42 })).toBe(true);
  late.resolveDesktop({ kind: "result", result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  await late.result;
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(reports.at(-1)?.[1]).toBe(false);
});

test("deadline expires the shared decision and refuses later callbacks", async () => {
  let claim!: (answer: PressedApproval) => boolean;
  let closed = 0;
  let now = 100;
  const result = raceProjectedApproval({ desktop: () => new Promise(() => {}), cancelDesktop: () => { closed++; },
    project: (_signal, accept) => { claim = accept; return true; }, current: () => true,
    choices, turnSignal: new AbortController().signal, timeoutMs: 1000, now: () => now });
  now += 1000;
  expect(claim({ decision: "allow", fromId: 42 })).toBe(false);
  expect(await result).toBeUndefined();
  expect(claim({ decision: "allow", fromId: 42 })).toBe(false);
  expect(closed).toBe(1);
});

// A third source: a shared Hub session. The desktop is offered more options than a remote answer can reach.
const desktopChoices = [{ optionId: "always", name: "Always allow", kind: "allow_always" as const }, ...choices, { optionId: "never", name: "Never", kind: "reject_always" as const }];
function hubSetup(withTelegram = false, options: readonly (typeof desktopChoices)[number][] = desktopChoices) {
  let resolveDesktop!: (outcome: AcpClientRequestOutcome) => void;
  const desktop = new Promise<AcpClientRequestOutcome>((resolve) => { resolveDesktop = resolve; });
  let hubClaim!: (decision: LiveShellDecision) => boolean;
  let hubSignal!: AbortSignal;
  let telegramClaim: ((answer: PressedApproval) => boolean) | undefined;
  let telegramSignal: AbortSignal | undefined;
  let cancelled = 0;
  const turn = new AbortController();
  const sources: string[] = [];
  const result = raceProjectedApproval({ desktop: () => desktop, cancelDesktop: () => { cancelled++; },
    ...(withTelegram ? { project: (signal: AbortSignal, accept: (answer: PressedApproval) => boolean) => { telegramSignal = signal; telegramClaim = accept; return true; }, timeoutMs: 1000 } : {}),
    projectHub: (signal, accept) => { hubSignal = signal; hubClaim = accept; },
    current: (source) => { sources.push(source); return true; }, choices: options, turnSignal: turn.signal });
  return { result, resolveDesktop, hubClaim: (decision: LiveShellDecision) => hubClaim(decision), hubSignal: () => hubSignal,
    telegramClaim: (answer: PressedApproval) => telegramClaim?.(answer), telegramSignal: () => telegramSignal, cancelled: () => cancelled, turn, sources };
}

test("Hub allow selects exactly allow-once, closes Desktop, and no second answer wins", async () => {
  const s = hubSetup();
  expect(s.hubClaim("always" as LiveShellDecision)).toBe(false);
  expect(s.hubClaim("allow")).toBe(true);
  expect(s.hubClaim("deny")).toBe(false);
  s.resolveDesktop({ kind: "result", result: { outcome: { outcome: "selected", optionId: "always" } } });
  expect(await s.result).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
  expect(s.cancelled()).toBe(1);
  expect(s.hubSignal().aborted).toBe(true);
  expect(s.sources).toEqual(["hub"]);
});

test("Hub deny selects exactly reject-once", async () => {
  const s = hubSetup();
  expect(s.hubClaim("deny")).toBe(true);
  expect(await s.result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
});

test("a Hub answer cannot settle a request that offers no one-time option", async () => {
  const s = hubSetup(false, desktopChoices.filter((choice) => choice.kind === "allow_always" || choice.kind === "reject_always"));
  expect(s.hubClaim("allow")).toBe(false);
  expect(s.hubClaim("deny")).toBe(false);
  s.turn.abort();
  expect(await s.result).toBeUndefined();
});

test("Desktop winner keeps its own option, closes the Hub projection, and a later Hub answer fails", async () => {
  const s = hubSetup();
  s.resolveDesktop({ kind: "result", result: { outcome: { outcome: "selected", optionId: "always" } } });
  expect(await s.result).toEqual({ outcome: { outcome: "selected", optionId: "always" } });
  expect(s.hubSignal().aborted).toBe(true);
  expect(s.hubClaim("allow")).toBe(false);
  expect(s.cancelled()).toBe(0);
});

test("turn cancellation closes Desktop and the Hub projection and denies", async () => {
  const s = hubSetup();
  s.turn.abort();
  expect(await s.result).toBeUndefined();
  expect(s.cancelled()).toBe(1);
  expect(s.hubSignal().aborted).toBe(true);
  expect(s.hubClaim("allow")).toBe(false);
});

test("three sources race on one decision: the Hub winner closes Telegram and Desktop", async () => {
  const s = hubSetup(true);
  expect(s.hubClaim("allow")).toBe(true);
  expect(s.telegramClaim({ decision: "deny", fromId: 42 })).toBe(false);
  expect(await s.result).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
  expect(s.telegramSignal()?.aborted).toBe(true);
  // Review SEC-W16-001: the topic is told where it was answered, never that the Hub's answer was Desktop's.
  expect(s.telegramSignal()?.reason).toBe("hub");
  expect(s.cancelled()).toBe(1);
  const desktopFirst = hubSetup(true);
  desktopFirst.resolveDesktop({ kind: "result", result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  expect(await desktopFirst.result).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
  expect(desktopFirst.telegramSignal()?.reason).toBe("desktop");
  const telegramFirst = hubSetup(true);
  expect(telegramFirst.telegramClaim({ decision: "deny", fromId: 42 })).toBe(true);
  expect(telegramFirst.hubClaim("allow")).toBe(false);
  expect(await telegramFirst.result).toEqual({ outcome: { outcome: "selected", optionId: "reject_once" } });
  expect(telegramFirst.hubSignal().aborted).toBe(true);
});

test("a Hub-only race has no deadline of its own", async () => {
  let now = 100;
  let hubClaim!: (decision: LiveShellDecision) => boolean;
  const result = raceProjectedApproval({ desktop: () => new Promise(() => {}), cancelDesktop: () => {},
    projectHub: (_signal, accept) => { hubClaim = accept; }, current: () => true,
    choices, turnSignal: new AbortController().signal, now: () => now });
  now += 10 * 60 * 60 * 1000;
  // Review DEGRADATION-W15-002: a timer given the infinite deadline would fire at once and expire the decision,
  // so the timer queue runs before the claim.
  await new Promise<void>((resolve) => { setTimeout(resolve, 5); });
  expect(hubClaim("allow")).toBe(true);
  expect(await result).toEqual({ outcome: { outcome: "selected", optionId: "allow_once" } });
});

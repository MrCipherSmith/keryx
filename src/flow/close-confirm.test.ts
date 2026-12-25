// Flow 565, AC4: only the operator closes or reopens a flow.
//
// - `confirmOperatorAction` is the shared terminal and host-question path (extracted from
//   `confirmCompletionExceptions`); it refuses every unattended shape and anything but a plain yes.
// - The `flow_close` and `flow_reopen` cards are built like `flow_complete_exceptions`; `flow_close` refuses in
//   `apply` when what the operator saw is no longer true.
// - Both verbs are on the unattended floor and the approval floor.
import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { touchesFlowConfirm, touchesHumanConfirmation } from "../lib/command-risk";
import { ENV_AUTONOMOUS_ANSWERS_FILE } from "../review/autonomous-answers";
import { RUN_PROFILE_FILE } from "../review/run-profile";
import { OPERATOR_CONFIRM_TOOL_NAMES, isUnattendedExcludedTool, unattendedRefusal } from "../trigger/unattended";
import { confirmOperatorAction } from "../commands/flow-completion-confirm";
import { signerIdentityArgs } from "../commands/flow";
import { flowCloseSpec, flowReopenSpec } from "../commands/operator-confirm-flow-close";
import { operatorConfirmSpecs, operatorConfirmToolNames } from "../commands/operator-confirm-tools";
import type { FlowService } from "./types";

// Owned and outside any git checkout, so the cards read no HEAD.
const PROJECT = mkdtempSync(path.join(tmpdir(), "keryx-close-confirm-"));
afterAll(() => rmSync(PROJECT, { recursive: true, force: true }));

const QUESTION = 'Close flow 469 as abandoned without completing it? Failing gates: tasks. Reason: vendor left. Context: {"head":null,"pr":null,"gates":"0123456789ab"}';
const DETAILS = ["Failing gates:", "- tasks: 2 open", "- owner: no owner set", "Transition: in-progress -> completing"];
const hostArgs = (question = QUESTION, answer = "да", by = "codex:q469") => [
  "469", "--kind", "abandoned", "--reason", "vendor left", "--answered-by", by, "--answer-text", answer, "--question-text", question,
];
const OPTIONS = { question: QUESTION, cwd: PROJECT, label: "flow close" };

describe("confirmOperatorAction: terminal", () => {
  test("asks the exact question and keeps the operator's words", async () => {
    for (const word of ["yes", "y", "да", "Да", "YES", " yes "]) {
      let asked = "";
      const result = await confirmOperatorAction({ ...OPTIONS, args: [] }, {
        env: {}, isTerminal: true, readAnswer: async (q: string) => { asked = q; return word; },
      });
      expect(asked).toContain(QUESTION);
      expect(result).toEqual({ operatorWords: word, confirmedVia: "terminal" });
    }
  });

  test("any other answer is a no, and records nothing", async () => {
    for (const word of ["", "no", "нет", "yes please", "yes, but", "maybe", "yesss"]) {
      const result = await confirmOperatorAction({ ...OPTIONS, args: [] }, { env: {}, isTerminal: true, readAnswer: async () => word });
      expect(result).toBeUndefined();
    }
  });

  test("refuses, without asking, under KERYX_TOOL_CALL, KERYX_UNATTENDED, an autonomous run and without a terminal", async () => {
    const shapes: Array<{ env: Record<string, string>; isTerminal: boolean }> = [
      { env: { KERYX_TOOL_CALL: "1" }, isTerminal: true },
      { env: { KERYX_UNATTENDED: "1" }, isTerminal: true },
      { env: { [ENV_AUTONOMOUS_ANSWERS_FILE]: "/tmp/answers.json" }, isTerminal: true },
      { env: {}, isTerminal: false },
    ];
    for (const seams of shapes) {
      let asked = 0;
      await expect(
        confirmOperatorAction({ ...OPTIONS, args: [] }, { ...seams, readAnswer: async () => { asked++; return "yes"; } }),
      ).rejects.toThrow();
      expect(asked).toBe(0);
    }
  });

  test("refuses a question that holds hidden characters, without asking", async () => {
    for (const hidden of ["‮", "​", "\u001b[2J", "\u0007", "\n"]) {
      let asked = 0;
      await expect(
        confirmOperatorAction({ ...OPTIONS, question: QUESTION.replace("vendor left", `vendor${hidden} left`), args: [] }, {
          env: {}, isTerminal: true, readAnswer: async () => { asked++; return "yes"; },
        }),
      ).rejects.toThrow();
      expect(asked).toBe(0);
    }
  });
});

describe("confirmOperatorAction: the details beside the question", () => {
  test("the terminal prints them above the question, one per line", async () => {
    let asked = "";
    await confirmOperatorAction({ ...OPTIONS, details: DETAILS, args: [] }, { env: {}, isTerminal: true, readAnswer: async (q: string) => { asked = q; return "yes"; } });
    expect(asked.startsWith(`${DETAILS.join("\n")}\n\n${QUESTION}\n`)).toBe(true);
  });

  test("with nobody to ask, the refusal carries the details, the exact question and the three host flags", async () => {
    for (const seams of [{ env: { KERYX_TOOL_CALL: "1" }, isTerminal: true }, { env: {}, isTerminal: false }]) {
      const refusal = await confirmOperatorAction({ ...OPTIONS, details: DETAILS, args: [] }, seams).catch((error: Error) => error.message);
      const lines = String(refusal).split("\n");
      expect(lines[0]).toBe("flow close needs the operator's terminal, a host question or the flow_close card; nothing was written.");
      for (const line of [...DETAILS, QUESTION]) expect(lines).toContain(line);
      for (const flag of ["--answered-by", "--answer-text", `--question-text '${QUESTION}'`]) expect(lines.at(-1)).toContain(flag);
      // The printed line is accepted as it stands.
      const question = lines.find((line) => line.startsWith("Close flow"))!;
      expect(await confirmOperatorAction({ ...OPTIONS, details: DETAILS, args: hostArgs(question) }, { env: {} })).toMatchObject({ confirmedVia: "host-question" });
    }
  });

  test("a host answer to an older question is refused with the current one", async () => {
    const old = QUESTION.replace("0123456789ab", "ba9876543210");
    // The command already carries the three flags: added a second time, the old ones would be read again.
    const refusal = String(await confirmOperatorAction({ ...OPTIONS, details: DETAILS, args: hostArgs(old) }, { env: {} }).catch((error: Error) => error.message));
    expect(refusal).toContain("verbatim");
    for (const line of [...DETAILS, QUESTION]) expect(refusal.split("\n")).toContain(line);
    expect(refusal).not.toContain("ba9876543210");
    expect(refusal).toContain("in place of any earlier --answered-by, --answer-text and --question-text");
    expect(refusal).not.toContain("added");
  });

  test("where a host answer is always refused, the refusal offers none and sends the operator to a terminal", async () => {
    const unattended = mkdtempSync(path.join(tmpdir(), "keryx-close-unattended-"));
    try {
      writeFileSync(path.join(unattended, RUN_PROFILE_FILE), JSON.stringify({ schemaVersion: 1, operatorGate: 1, mode: "unattended", declaredVia: "--unattended" }));
      const shapes: Array<{ env: Record<string, string>; cwd?: string }> = [
        { env: { KERYX_UNATTENDED: "1" } },
        { env: { KERYX_UNATTENDED: "1", KERYX_TOOL_CALL: "1" } },
        { env: { [ENV_AUTONOMOUS_ANSWERS_FILE]: "/tmp/answers.json" } },
        { env: {}, cwd: unattended },
      ];
      for (const { env, cwd } of shapes) {
        const options = { ...OPTIONS, details: DETAILS, args: [], ...(cwd === undefined ? {} : { cwd }) };
        const refusal = String(await confirmOperatorAction(options, { env, isTerminal: true }).catch((error: Error) => error.message));
        expect(refusal).toMatch(/^flow close is refused in an unattended run/);
        expect(refusal).toContain("An operator must run it at a terminal");
        expect(refusal).toContain("nothing was written");
        expect(refusal).not.toContain("--answered-by");
        expect(refusal).not.toContain(QUESTION);
      }
    } finally {
      rmSync(unattended, { recursive: true, force: true });
    }
  });

  test("the printed command escapes an apostrophe in the question for the shell", async () => {
    const question = "Close flow 469 as abandoned? Reason: it's over.";
    const refusal = String(await confirmOperatorAction({ ...OPTIONS, question, args: [] }, { env: {}, isTerminal: false }).catch((error: Error) => error.message));
    expect(refusal.endsWith("--question-text 'Close flow 469 as abandoned? Reason: it'\\''s over.'")).toBe(true);
  });

  test("a detail with hidden characters is refused on every channel, and never offered as a question", async () => {
    const options = { ...OPTIONS, details: [...DETAILS, "- health: ok\u202e"] };
    let asked = 0;
    const terminal = { env: {}, isTerminal: true, readAnswer: async () => { asked++; return "yes"; } };
    await expect(confirmOperatorAction({ ...options, args: [] }, terminal)).rejects.toThrow(/zero-width characters/);
    await expect(confirmOperatorAction({ ...options, args: hostArgs() }, terminal)).rejects.toThrow(/zero-width characters/);
    expect(asked).toBe(0);
    const refusal = String(await confirmOperatorAction({ ...options, args: [] }, { env: {}, isTerminal: false }).catch((error: Error) => error.message));
    expect(refusal).toContain("needs the operator's terminal");
    expect(refusal).not.toContain("\u202e");
    expect(refusal).not.toContain(QUESTION);
    // An outdated host question does not bring it out either: its answer would be refused.
    const outdated = hostArgs(QUESTION.replace("0123456789ab", "ba9876543210"));
    const stale = String(await confirmOperatorAction({ ...options, args: outdated }, terminal).catch((error: Error) => error.message));
    expect(stale).toContain("zero-width characters");
    expect(stale).not.toContain(QUESTION);
    // The unattended refusal still comes first.
    await expect(confirmOperatorAction({ ...options, args: outdated }, { env: { KERYX_UNATTENDED: "1" } })).rejects.toThrow(/unattended run/);
  });
});

describe("confirmOperatorAction: host question", () => {
  /** A terminal that would say yes: a host answer that is refused must never fall back to asking it. */
  async function refusedByHost(args: string[], refusal: RegExp, options = OPTIONS, env: Record<string, string> = {}): Promise<void> {
    let asked = 0;
    await expect(
      confirmOperatorAction({ ...options, args }, { env, isTerminal: true, readAnswer: async () => { asked++; return "yes"; } }),
    ).rejects.toThrow(refusal);
    expect(asked).toBe(0);
  }

  test("accepts the verbatim question with a plain yes and returns the host's record", async () => {
    const result = await confirmOperatorAction({ ...OPTIONS, args: hostArgs() }, { env: {} });
    expect(result).toMatchObject({
      operatorWords: "да", confirmedVia: "host-question",
      hostQuestion: { source: "codex", ref: "q469", questionText: QUESTION, answerText: "да" },
    });
  });

  test("refuses a question that is not the current one, verbatim", async () => {
    const wrong = [
      "Close it?",
      QUESTION.replace("abandoned", "landed"),
      QUESTION.replace("vendor left", "something else"),
      QUESTION.replace("Failing gates: tasks", "Failing gates: owner"),
      // A detail or the transition changed since the operator was asked: only the digest says so.
      QUESTION.replace("0123456789ab", "ba9876543210"),
      `${QUESTION} `,
      QUESTION.toLowerCase(),
      "Keep flow 469 open rather than close it? Failing gates: tasks. Reason: vendor left.",
    ];
    for (const question of wrong) {
      await refusedByHost(hostArgs(question), /verbatim/);
    }
  });

  test("refuses an answer that is not a plain yes", async () => {
    for (const answer of ["no", "yes but not now", "maybe", "yes run it", "нет"]) {
      await refusedByHost(hostArgs(QUESTION, answer), /plain yes/);
    }
    await refusedByHost(hostArgs(QUESTION, ""), /--answer-text/);
  });

  test("refuses hidden characters in the question, the answer and the host reference", async () => {
    const hiddenQuestion = QUESTION.replace("vendor left", "vendor‮ left");
    await refusedByHost(hostArgs(hiddenQuestion), /hidden or control characters/, { ...OPTIONS, question: hiddenQuestion });
    // trim() removes these two, so only the hidden-character check stands between them and the record.
    for (const answer of ["да\ufeff", "yes\n"]) await refusedByHost(hostArgs(QUESTION, answer), /hidden or control characters/);
    // trim() keeps a zero-width space: that answer is not a plain yes.
    await refusedByHost(hostArgs(QUESTION, "да\u200b"), /plain yes/);
    await refusedByHost(hostArgs(QUESTION, "да", "codex:q‮469"), /hidden or control characters|--answered-by/);
  });

  test("refuses a nested agent shell, an unattended run and an autonomous run", async () => {
    for (const env of [{ KERYX_TOOL_CALL: "1" }, { KERYX_UNATTENDED: "1" }, { [ENV_AUTONOMOUS_ANSWERS_FILE]: "/tmp/answers.json" }]) {
      await refusedByHost(hostArgs(), /refused in a nested agent shell or unattended run/, OPTIONS, env as Record<string, string>);
    }
  });

  test("refuses missing or malformed host references and texts", async () => {
    // A half-given host answer, one flag at a time: refused, never asked at the terminal instead.
    await refusedByHost(["--answer-text", "yes", "--question-text", QUESTION], /--answered-by/);
    await refusedByHost(["--answer-text", "yes"], /--answered-by/);
    await refusedByHost(["--question-text", QUESTION], /--answered-by/);
    await refusedByHost(["--answered-by", "codex:q1", "--answer-text", "yes"], /--question-text/);
    await refusedByHost(["--answered-by", "codex:q1", "--question-text", QUESTION], /--answer-text/);
    await refusedByHost(hostArgs(QUESTION, "yes", "no-colon"), /--answered-by/);
  });
});

const CLOSURE = { kind: "abandoned", reason: "paused", fromStatus: "in-progress", closedAt: "2026-12-22T10:00:00.000Z" };

/**
 * `shown` is what `checkComplete` said when the card was built; `later` is what the service reads under the lock and
 * hands to `confirm`, the way `close` and `reopen` do.
 */
function cardService(
  shown: Record<string, unknown>,
  later: Record<string, unknown> = shown,
  status = "implemented",
  under: { head?: string | null; closure?: Record<string, unknown>; tasks?: unknown[]; noClosure?: boolean; throws?: Error } = {},
) {
  const calls = { checks: 0, closed: 0, reopened: 0, confirmAnswers: [] as unknown[], closeInput: undefined as Record<string, unknown> | undefined, reopenInput: undefined as Record<string, unknown> | undefined };
  const service = {
    get: async () => ({ id: "469", status, tasks: under.tasks ?? [], closure: status === "closed" && !under.noClosure ? CLOSURE : undefined }),
    checkComplete: async () => { calls.checks++; return shown; },
    close: async (input: Record<string, unknown> & { confirm: (q: string, snapshot: unknown) => Promise<unknown> }) => {
      calls.closeInput = input;
      if (under.throws) throw under.throws;
      calls.confirmAnswers.push(await input.confirm("Close flow 469 as abandoned without completing it?", { check: later, head: under.head ?? null }));
      calls.closed++;
      return { id: "469", status: "closed" };
    },
    reopen: async (input: Record<string, unknown> & { confirm: (q: string, closure: unknown) => Promise<unknown> }) => {
      calls.reopenInput = input;
      if (under.throws) throw under.throws;
      calls.confirmAnswers.push(await input.confirm("Reopen flow 469?", under.closure ?? CLOSURE));
      calls.reopened++;
      return { id: "469", status: "in-progress" };
    },
  } as unknown as FlowService;
  return { service, calls };
}

/** What `completionCheck` says of a blocked flow. */
const BLOCKED_TRANSITION = '"blocked" cannot move to completing; complete runs from "implemented" (or "in-progress" with a merged commit)';
// The card checks without a merged commit, so only an `implemented` flow has an allowed transition (`completionCheck`).
const CHECK = {
  status: "implemented",
  exceptionContext: { head: "a".repeat(40), acChecksum: "criteria", prUrl: null, baseBranch: "main", mergedCommit: null },
  transition: { allowed: true, detail: "implemented → completing" },
  gates: [
    { name: "tasks", status: "fail", detail: "2 open" },
    { name: "acceptance-criteria", status: "fail", detail: "0 of 2 confirmed" },
    { name: "health", status: "pass", detail: "ok" },
  ],
  passed: false,
};
const ctx = { projectRoot: PROJECT, env: {}, now: () => new Date() };
const CLOSE_INPUT = { flow_id: "469", kind: "abandoned", reason: "vendor left" };

describe("the flow_close card", () => {
  test("shows the failing gates, the transition and the reason; the name is flow_close", async () => {
    const { service } = cardService(CHECK);
    const spec = flowCloseSpec(async () => service);
    expect(spec.name).toBe("flow_close");
    const card = await spec.buildCard(CLOSE_INPUT, ctx);
    if ("refusal" in card) throw new Error(card.refusal);
    const text = [card.title, card.subject, ...card.lines].join("\n");
    for (const part of ["469", "abandoned", "vendor left", "tasks", "2 open", "acceptance-criteria", "implemented → completing"]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain("health: ok");
    // One gate per line, and the digest the question carries.
    expect(card.lines).toContain("- tasks: 2 open");
    expect(card.lines).toContain("- acceptance-criteria: 0 of 2 confirmed");
    expect(card.lines).toContain("Transition: implemented → completing");
    expect(card.lines.at(-1)).toMatch(/^Context: \{"head":null,"pr":null,"gates":"[0-9a-f]{12}"\}$/);
  });

  test("builds the same refusals as the verb: bad arguments, hidden characters, a flow that passes its gates", async () => {
    const spec = flowCloseSpec(async () => cardService(CHECK).service);
    const refused = async (input: Record<string, unknown>, service = cardService(CHECK).service) => {
      const result = await flowCloseSpec(async () => service).buildCard(input, ctx);
      return "refusal" in result ? result.refusal : undefined;
    };
    expect(spec).toBeDefined();
    expect(await refused({ kind: "abandoned", reason: "why" })).toBeTruthy();
    expect(await refused({ flow_id: "469", reason: "why" })).toBeTruthy();
    expect(await refused({ flow_id: "469", kind: "finished", reason: "why" })).toBeTruthy();
    expect(await refused({ flow_id: "469", kind: "abandoned" })).toBeTruthy();
    expect(await refused({ flow_id: "469", kind: "abandoned", reason: "one\ntwo" })).toBeTruthy();
    expect(await refused({ flow_id: "469", kind: "abandoned", reason: "vendor‮ left" })).toBeTruthy();
    expect(await refused({ flow_id: "469", kind: "abandoned", reason: "why", superseded_by: "566" })).toBeTruthy();
    expect(await refused({ flow_id: "469", kind: "superseded", reason: "why" })).toBeTruthy();
    const passing = { ...CHECK, passed: true, gates: CHECK.gates.map((g) => ({ ...g, status: "pass" })) };
    expect(await refused(CLOSE_INPUT, cardService(passing).service)).toMatch(/flow complete/);
    // A skipped gate is not a failing one.
    const skipping = { ...passing, gates: passing.gates.map((g, i) => (i === 0 ? { ...g, status: "skipped" } : g)) };
    expect(await refused(CLOSE_INPUT, cardService(skipping).service)).toMatch(/flow complete/);
    // Only the token is missing: the flow can complete normally.
    const tokenless = { ...passing, confirmationRequired: true, gates: [...passing.gates, { name: "confirmation", status: "fail", detail: "missing" }] };
    expect(await refused(CLOSE_INPUT, cardService(tokenless).service)).toMatch(/flow confirm 469, then keryx flow complete 469/);
    for (const status of ["done", "closed"]) {
      expect(await refused(CLOSE_INPUT, cardService(CHECK, CHECK, status).service)).toMatch(new RegExp(`already "${status}"`));
    }
    // Passing gates do not refuse a flow that cannot start completing, e.g. a blocked one.
    const blocked = { ...passing, status: "blocked", transition: { allowed: false, detail: BLOCKED_TRANSITION } };
    expect(await refused(CLOSE_INPUT, cardService(blocked, blocked, "blocked").service)).toBeUndefined();
  });

  test("apply closes with the operator's answer and the card's channel, not the rendered question", async () => {
    const { service, calls } = cardService(CHECK);
    const spec = flowCloseSpec(async () => service);
    const card = await spec.buildCard(CLOSE_INPUT, ctx);
    if ("refusal" in card) throw new Error(card.refusal);
    const result = await spec.apply({}, ctx, { answer: "yes", quote: "Close flow 469?: yes" } as never, card.prepared);
    expect(result.isError).toBe(false);
    expect(calls.closed).toBe(1);
    expect(calls.confirmAnswers).toEqual([{ operatorWords: "yes", confirmedVia: "shell-card" }]);

    const desktop = cardService(CHECK);
    const desktopSpec = flowCloseSpec(async () => desktop.service);
    const desktopCard = await desktopSpec.buildCard(CLOSE_INPUT, ctx);
    if ("refusal" in desktopCard) throw new Error(desktopCard.refusal);
    await desktopSpec.apply({}, ctx, { answer: "yes", confirmedVia: "desktop-card" } as never, desktopCard.prepared);
    expect(desktop.calls.confirmAnswers).toEqual([{ operatorWords: "yes", confirmedVia: "desktop-card" }]);
  });

  test("apply records the signer the CLI records, and evaluates no gate a second time", async () => {
    const saved = process.env["KERYX_ACTOR"];
    process.env["KERYX_ACTOR"] = "Dana";
    try {
      const { service, calls } = cardService(CHECK);
      const spec = flowCloseSpec(async () => service);
      const card = await spec.buildCard(CLOSE_INPUT, ctx);
      if ("refusal" in card) throw new Error(card.refusal);
      await spec.apply({}, ctx, { answer: "yes" } as never, card.prepared);
      expect(calls.closeInput).toMatchObject(await signerIdentityArgs(PROJECT, undefined));
      expect(calls.closeInput?.["signedByEnv"]).toBe("Dana");
      expect(calls.checks).toBe(1);
    } finally {
      if (saved === undefined) delete process.env["KERYX_ACTOR"];
      else process.env["KERYX_ACTOR"] = saved;
    }
  });

  const drift: Array<[string, Record<string, unknown>, (string | null)?]> = [
    ["HEAD", { ...CHECK, exceptionContext: { ...CHECK.exceptionContext, head: "b".repeat(40) } }],
    ["the failing-gate set", { ...CHECK, gates: CHECK.gates.filter((g) => g.name !== "tasks") }],
    ["a failing gate's detail", { ...CHECK, gates: CHECK.gates.map((g) => (g.name === "tasks" ? { ...g, detail: "1 open" } : g)) }],
    ["whether completion may start", { ...CHECK, transition: { ...CHECK.transition, allowed: false } }],
    ["the transition's detail", { ...CHECK, transition: { ...CHECK.transition, detail: BLOCKED_TRANSITION } }],
    ["the working tree's HEAD", CHECK, "c".repeat(40)],
  ];
  for (const [what, later, head] of drift) {
    test(`apply refuses when ${what} changed after the card was shown, and closes nothing`, async () => {
      const { service, calls } = cardService(CHECK, later, "implemented", { head: head ?? null });
      const spec = flowCloseSpec(async () => service);
      const card = await spec.buildCard(CLOSE_INPUT, ctx);
      if ("refusal" in card) throw new Error(card.refusal);
      // A result, not a throw: the tool wrapper tells the agent never to retry after a throw, and here a new card works.
      const result = await spec.apply({}, ctx, { answer: "yes" } as never, card.prepared);
      expect(result.isError).toBe(true);
      expect(result.output).toMatch(/Gates changed; ask again\..*flow_close again/);
      expect(calls.closed).toBe(0);
    });
  }

  test("shows the PR with its state, what supersedes the flow and every open attempt, and apply hands the service what it showed", async () => {
    const tasks = [
      { id: "T1", title: "one", kind: "implement", status: "todo", attempts: { count: 1, log: [{ at: "2026-12-22T09:00:00.000Z", outcome: "started" }] } },
      { id: "T2", title: "two", kind: "test", status: "todo" },
    ];
    const { service, calls } = cardService(CHECK, CHECK, "implemented", { tasks });
    const asked: string[] = [];
    const spec = flowCloseSpec(async () => service, async (url) => { asked.push(url); return { url, state: "open" }; });
    const pr = "https://github.com/acme/app/pull/1";
    const card = await spec.buildCard({ flow_id: "469", kind: "superseded", reason: "folded", pr, superseded_by: "https://example.com/flows/566" }, ctx);
    if ("refusal" in card) throw new Error(card.refusal);
    expect(asked).toEqual([pr]);
    expect(card.lines).toContain(`PR: ${pr} (open)`);
    expect(card.lines.filter((line) => line.startsWith("PR: "))).toHaveLength(1);
    expect(card.lines).toContain("Superseded by: https://example.com/flows/566");
    expect(card.lines).toContain("- T1: started 2026-12-22T09:00:00.000Z, no end recorded");
    expect(card.lines.join("\n")).not.toContain("- T2");
    expect(card.lines.at(-1)).toContain(`"pr":"${pr}"`);
    expect((await spec.apply({}, ctx, { answer: "yes" } as never, card.prepared)).isError).toBe(false);
    expect(calls.closeInput).toMatchObject({ id: "469", kind: "superseded", reason: "folded", pr, supersededBy: "https://example.com/flows/566" });
  });

  test("apply passes on an error that is not about a stale card, and does not offer a new card", async () => {
    const { service, calls } = cardService(CHECK, CHECK, "implemented", { throws: new Error("flow close: flow 469 is already done") });
    const spec = flowCloseSpec(async () => service);
    const card = await spec.buildCard(CLOSE_INPUT, ctx);
    if ("refusal" in card) throw new Error(card.refusal);
    await expect(spec.apply({}, ctx, { answer: "yes" } as never, card.prepared)).rejects.toThrow(/^flow close: flow 469 is already done$/);
    expect(calls.closed).toBe(0);
  });

  test("apply without a prepared card closes nothing", async () => {
    const { service, calls } = cardService(CHECK);
    const result = await flowCloseSpec(async () => service).apply({}, ctx, { answer: "yes" } as never, undefined);
    expect(result.isError).toBe(true);
    expect(calls.closed).toBe(0);
  });
});

describe("the flow_reopen card", () => {
  test("is named flow_reopen and shows the flow and the reason of a closed flow", async () => {
    const { service } = cardService(CHECK, CHECK, "closed");
    const spec = flowReopenSpec(async () => service);
    expect(spec.name).toBe("flow_reopen");
    const card = await spec.buildCard({ flow_id: "469", reason: "the vendor is back" }, ctx);
    if ("refusal" in card) throw new Error(card.refusal);
    const text = [card.title, card.subject, ...card.lines].join("\n");
    expect(text).toContain("469");
    expect(text).toContain("the vendor is back");
  });

  test("refuses a flow that is not closed, a missing or hidden reason and a missing flow id", async () => {
    const refused = async (input: Record<string, unknown>, status = "closed") => {
      const result = await flowReopenSpec(async () => cardService(CHECK, CHECK, status).service).buildCard(input, ctx);
      return "refusal" in result ? result.refusal : undefined;
    };
    expect(await refused({ flow_id: "469", reason: "why" }, "in-progress")).toBeTruthy();
    expect(await refused({ flow_id: "469" })).toBeTruthy();
    expect(await refused({ flow_id: "469", reason: "  " })).toBeTruthy();
    expect(await refused({ flow_id: "469", reason: "vendor‮ back" })).toBeTruthy();
    expect(await refused({ reason: "why" })).toBeTruthy();
  });

  test("refuses a closed flow that has no closure record", async () => {
    const { service } = cardService(CHECK, CHECK, "closed", { noClosure: true });
    const card = await flowReopenSpec(async () => service).buildCard({ flow_id: "469", reason: "why" }, ctx);
    expect("refusal" in card ? card.refusal : undefined).toMatch(/^flow reopen: flow 469 is closed but has no closure record/);
  });

  test("apply passes on an error that is not about a stale card, and does not offer a new card", async () => {
    const { service, calls } = cardService(CHECK, CHECK, "closed", { throws: new Error("flow reopen: the flow file is locked") });
    const spec = flowReopenSpec(async () => service);
    const card = await spec.buildCard({ flow_id: "469", reason: "back" }, ctx);
    if ("refusal" in card) throw new Error(card.refusal);
    await expect(spec.apply({}, ctx, { answer: "yes" } as never, card.prepared)).rejects.toThrow(/^flow reopen: the flow file is locked$/);
    expect(calls.reopened).toBe(0);
  });

  test("apply refuses when the flow was closed again since the card was shown, and reopens nothing", async () => {
    for (const closure of [{ ...CLOSURE, kind: "landed" }, { ...CLOSURE, fromStatus: "blocked" }, { ...CLOSURE, closedAt: "2026-12-22T11:00:00.000Z" }]) {
      const { service, calls } = cardService(CHECK, CHECK, "closed", { closure });
      const spec = flowReopenSpec(async () => service);
      const card = await spec.buildCard({ flow_id: "469", reason: "back" }, ctx);
      if ("refusal" in card) throw new Error(card.refusal);
      const result = await spec.apply({}, ctx, { answer: "yes" } as never, card.prepared);
      expect(result.isError).toBe(true);
      expect(result.output).toMatch(/Closure changed; ask again\..*flow_reopen again/);
      expect(calls.reopened).toBe(0);
    }
  });

  test("apply hands the service the signer the CLI records", async () => {
    const saved = process.env["KERYX_ACTOR"];
    try {
      for (const actor of ["Dana", undefined]) {
        if (actor === undefined) delete process.env["KERYX_ACTOR"];
        else process.env["KERYX_ACTOR"] = actor;
        const { service, calls } = cardService(CHECK, CHECK, "closed");
        const spec = flowReopenSpec(async () => service);
        const card = await spec.buildCard({ flow_id: "469", reason: "back" }, ctx);
        if ("refusal" in card) throw new Error(card.refusal);
        await spec.apply({}, ctx, { answer: "yes" } as never, card.prepared);
        // The same three inputs, present even when nobody is known: the service then writes `unknown`.
        const { signedBy, signedByEnv, gitIdentity } = calls.reopenInput ?? {};
        expect({ signedBy, signedByEnv, gitIdentity }).toEqual(await signerIdentityArgs(PROJECT, undefined));
        expect(signedByEnv).toBe(actor);
        expect(calls.reopenInput).toHaveProperty("gitIdentity");
      }
    } finally {
      if (saved === undefined) delete process.env["KERYX_ACTOR"];
      else process.env["KERYX_ACTOR"] = saved;
    }
  });

  test("apply reopens with the operator's answer", async () => {
    const { service, calls } = cardService(CHECK, CHECK, "closed");
    const spec = flowReopenSpec(async () => service);
    const card = await spec.buildCard({ flow_id: "469", reason: "back" }, ctx);
    if ("refusal" in card) throw new Error(card.refusal);
    const result = await spec.apply({}, ctx, { answer: "да" } as never, card.prepared);
    expect(result.isError).toBe(false);
    expect(calls.reopened).toBe(1);
    expect(calls.reopenInput).toMatchObject({ id: "469", reason: "back" });
    expect(calls.confirmAnswers).toEqual([{ operatorWords: "да", confirmedVia: "shell-card" }]);
  });
});

describe("the floors: both verbs and both cards", () => {
  const COMMANDS = [
    "keryx flow close 469 --kind abandoned --reason x",
    "keryx flow reopen 469 --reason x",
    "bun run src/cli.ts flow  close 469 --kind landed --reason x",
    "KERYX FLOW\tREOPEN 469",
  ];

  test("the unattended floor refuses `flow close` and `flow reopen`", () => {
    for (const command of COMMANDS) expect(unattendedRefusal("shell_exec", { command })).toMatch(/flow\s+(close|reopen)/i);
  });

  test("the verbs are word-bounded: lookalikes and neighbouring verbs pass", () => {
    for (const command of ["echo workflow closed", "echo overflow reopened", "keryx flow closed-list", "keryx flow status 469", "keryx flow list"]) {
      expect(unattendedRefusal("shell_exec", { command })).toBeUndefined();
    }
  });

  test("touchesFlowConfirm and the approval floor match both commands and nothing near them", () => {
    for (const command of COMMANDS) {
      expect(touchesFlowConfirm(command)).toBe(true);
      expect(touchesHumanConfirmation(command)).toBe(true);
    }
    expect(touchesFlowConfirm("keryx flow confirm 469")).toBe(true);
    expect(touchesFlowConfirm("echo workflow closed")).toBe(false);
    expect(touchesFlowConfirm("echo overflow reopened")).toBe(false);
    expect(touchesFlowConfirm("keryx flow status 469")).toBe(false);
  });

  test("flow_close and flow_reopen are operator-confirm cards, excluded from unattended runs", () => {
    for (const name of ["flow_close", "flow_reopen"]) {
      expect(OPERATOR_CONFIRM_TOOL_NAMES).toContain(name);
      expect(operatorConfirmToolNames()).toContain(name);
      expect(operatorConfirmSpecs().map((spec) => spec.name)).toContain(name);
      expect(isUnattendedExcludedTool(name)).toBe(true);
    }
  });

  test("exception confirmation for `flow complete` is untouched", () => {
    expect(OPERATOR_CONFIRM_TOOL_NAMES).toContain("flow_complete_exceptions");
    expect(OPERATOR_CONFIRM_TOOL_NAMES).toContain("flow_confirm");
    expect(unattendedRefusal("shell_exec", { command: "keryx flow complete 469 --accept-gate health --reason x" })).toMatch(/flow complete/);
  });
});

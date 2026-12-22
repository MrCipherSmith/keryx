// Flow 565, AC4: only the operator closes or reopens a flow.
//
// - `confirmOperatorAction` is the shared terminal and host-question path (extracted from
//   `confirmCompletionExceptions`); it refuses every unattended shape and anything but a plain yes.
// - The `flow_close` and `flow_reopen` cards are built like `flow_complete_exceptions`; `flow_close` refuses in
//   `apply` when what the operator saw is no longer true.
// - Both verbs are on the unattended floor and the approval floor.
import { describe, expect, test } from "bun:test";
import { touchesFlowConfirm, touchesHumanConfirmation } from "../lib/command-risk";
import { ENV_AUTONOMOUS_ANSWERS_FILE } from "../review/autonomous-answers";
import { OPERATOR_CONFIRM_TOOL_NAMES, isUnattendedExcludedTool, unattendedRefusal } from "../trigger/unattended";
import { confirmOperatorAction } from "../commands/flow-completion-confirm";
import { flowCloseSpec, flowReopenSpec } from "../commands/operator-confirm-flow-close";
import { operatorConfirmSpecs, operatorConfirmToolNames } from "../commands/operator-confirm-tools";
import type { FlowService } from "./types";

const QUESTION = 'Close flow 469 as abandoned without completing it? Failing gates: tasks: 2 open. Transition: in-progress -> completing. Reason: vendor left. Context: {"head":null,"pr":null}';
const hostArgs = (question = QUESTION, answer = "да", by = "codex:q469") => [
  "469", "--kind", "abandoned", "--reason", "vendor left", "--answered-by", by, "--answer-text", answer, "--question-text", question,
];
const OPTIONS = { question: QUESTION, cwd: "/tmp", label: "flow close" };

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

describe("confirmOperatorAction: host question", () => {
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
      QUESTION.replace("tasks: 2 open", "tasks: 1 open"),
      `${QUESTION} `,
      QUESTION.toLowerCase(),
      "Keep flow 469 open rather than close it? Failing gates: tasks: 2 open. Reason: vendor left.",
    ];
    for (const question of wrong) {
      await expect(confirmOperatorAction({ ...OPTIONS, args: hostArgs(question) }, { env: {} })).rejects.toThrow();
    }
  });

  test("refuses an answer that is not a plain yes", async () => {
    for (const answer of ["no", "yes but not now", "maybe", "yes run it", "нет", ""]) {
      await expect(confirmOperatorAction({ ...OPTIONS, args: hostArgs(QUESTION, answer) }, { env: {} })).rejects.toThrow();
    }
  });

  test("refuses hidden characters in the question, the answer and the host reference", async () => {
    const hiddenQuestion = QUESTION.replace("vendor left", "vendor‮ left");
    await expect(confirmOperatorAction({ ...OPTIONS, question: hiddenQuestion, args: hostArgs(hiddenQuestion) }, { env: {} })).rejects.toThrow();
    await expect(confirmOperatorAction({ ...OPTIONS, args: hostArgs(QUESTION, "да​") }, { env: {} })).rejects.toThrow();
    await expect(confirmOperatorAction({ ...OPTIONS, args: hostArgs(QUESTION, "да", "codex:q‮469") }, { env: {} })).rejects.toThrow();
  });

  test("refuses a nested agent shell, an unattended run and an autonomous run", async () => {
    for (const env of [{ KERYX_TOOL_CALL: "1" }, { KERYX_UNATTENDED: "1" }, { [ENV_AUTONOMOUS_ANSWERS_FILE]: "/tmp/answers.json" }]) {
      await expect(confirmOperatorAction({ ...OPTIONS, args: hostArgs() }, { env })).rejects.toThrow();
    }
  });

  test("refuses missing or malformed host references and texts", async () => {
    // Drops `--answered-by <host:ref>` (index 5 and 6); the answer and question texts are left without a host reference.
    await expect(confirmOperatorAction({ ...OPTIONS, args: hostArgs().slice(7) }, { env: {} })).rejects.toThrow();
    await expect(confirmOperatorAction({ ...OPTIONS, args: ["--answered-by", "codex:q1", "--answer-text", "yes"] }, { env: {} })).rejects.toThrow();
    await expect(confirmOperatorAction({ ...OPTIONS, args: hostArgs(QUESTION, "yes", "no-colon") }, { env: {} })).rejects.toThrow();
  });
});

// A service whose first `checkComplete` is what the operator was shown and whose later ones are what is true at apply.
function cardService(
  shown: Record<string, unknown>,
  later: Record<string, unknown> = shown,
  status = "in-progress",
): { service: FlowService; calls: { closed: number; reopened: number; confirmAnswers: unknown[] } } {
  const calls = { closed: 0, reopened: 0, confirmAnswers: [] as unknown[] };
  let checks = 0;
  const service = {
    get: async () => ({ id: "469", status, closure: status === "closed" ? { kind: "abandoned", reason: "paused", fromStatus: "in-progress" } : undefined }),
    checkComplete: async () => (checks++ === 0 ? shown : later),
    close: async (input: { confirm: (q: string) => Promise<unknown> }) => {
      calls.confirmAnswers.push(await input.confirm("Close flow 469 as abandoned without completing it?"));
      calls.closed++;
      return { id: "469", status: "closed" };
    },
    reopen: async (input: { confirm: (q: string) => Promise<unknown> }) => {
      calls.confirmAnswers.push(await input.confirm("Reopen flow 469?"));
      calls.reopened++;
      return { id: "469", status: "in-progress" };
    },
  } as unknown as FlowService;
  return { service, calls };
}

const CHECK = {
  status: "in-progress",
  exceptionContext: { head: "a".repeat(40), acChecksum: "criteria", prUrl: null, baseBranch: "main", mergedCommit: null },
  transition: { allowed: true, detail: "in-progress -> completing" },
  gates: [
    { name: "tasks", status: "fail", detail: "2 open" },
    { name: "acceptance-criteria", status: "fail", detail: "0 of 2 confirmed" },
    { name: "health", status: "pass", detail: "ok" },
  ],
  passed: false,
};
const ctx = { projectRoot: "/tmp", env: {}, now: () => new Date() };
const CLOSE_INPUT = { flow_id: "469", kind: "abandoned", reason: "vendor left" };

describe("the flow_close card", () => {
  test("shows the failing gates, the transition and the reason; the name is flow_close", async () => {
    const { service } = cardService(CHECK);
    const spec = flowCloseSpec(async () => service);
    expect(spec.name).toBe("flow_close");
    const card = await spec.buildCard(CLOSE_INPUT, ctx);
    if ("refusal" in card) throw new Error(card.refusal);
    const text = [card.title, card.subject, ...card.lines].join("\n");
    for (const part of ["469", "abandoned", "vendor left", "tasks", "2 open", "acceptance-criteria", "in-progress -> completing"]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain("health: ok");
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

  const drift: Array<[string, Record<string, unknown>]> = [
    ["HEAD", { ...CHECK, exceptionContext: { ...CHECK.exceptionContext, head: "b".repeat(40) } }],
    ["the failing-gate set", { ...CHECK, gates: CHECK.gates.filter((g) => g.name !== "tasks") }],
    ["a failing gate's detail", { ...CHECK, gates: CHECK.gates.map((g) => (g.name === "tasks" ? { ...g, detail: "1 open" } : g)) }],
    ["the transition", { ...CHECK, transition: { allowed: false, detail: "blocked flows cannot complete" } }],
  ];
  for (const [what, later] of drift) {
    test(`apply refuses when ${what} changed after the card was shown, and closes nothing`, async () => {
      const { service, calls } = cardService(CHECK, later);
      const spec = flowCloseSpec(async () => service);
      const card = await spec.buildCard(CLOSE_INPUT, ctx);
      if ("refusal" in card) throw new Error(card.refusal);
      await expect(spec.apply({}, ctx, { answer: "yes" } as never, card.prepared)).rejects.toThrow(/Gates changed; ask again\./);
      expect(calls.closed).toBe(0);
    });
  }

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

  test("apply reopens with the operator's answer", async () => {
    const { service, calls } = cardService(CHECK, CHECK, "closed");
    const spec = flowReopenSpec(async () => service);
    const card = await spec.buildCard({ flow_id: "469", reason: "back" }, ctx);
    if ("refusal" in card) throw new Error(card.refusal);
    const result = await spec.apply({}, ctx, { answer: "да" } as never, card.prepared);
    expect(result.isError).toBe(false);
    expect(calls.reopened).toBe(1);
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

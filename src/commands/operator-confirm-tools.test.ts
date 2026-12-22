// Flow 456 (AC1): the operator-confirm framework, driven through the REAL agent loop with a
// tiny gate built by the helper. The model is scripted. The card must be asked in every
// permission mode (auto included), never answered by review-auto or a session grant, denied
// with no approver (an unattended run), and its token must apply the effect at most once.

import { afterEach, describe, expect, test } from "bun:test";
import { runAgentTurn, type AgentDeps, type AgentIO, type ApprovalMeta, type ApprovalResponse } from "./agent";
import {
  REMOTE_CARD_TTL_MS,
  operatorConfirmTool,
  operatorConfirmToolNames,
  operatorConfirmTools,
  type OperatorConfirmation,
  type OperatorConfirmSpec,
} from "./operator-confirm-tools";
import type { NormalizedEvent, NormalizedMessage, NormalizedRequest, ProviderDescription, ProviderPort, StreamOptions } from "../harness/provider/types";
import { reviewAutoGrants, setReviewSystem } from "../review/review-system";
import { isUnattendedExcludedTool, unattendedRefusal } from "../trigger/unattended";
import { buildUnattendedRoster } from "./trigger-dispatch";
import { operatorCardDialog } from "../tui/tui-shell";
import { initialChoiceSelection } from "../tui/composer-choice";

const DESCRIPTION: ProviderDescription = {
  capabilities: {
    streaming: true,
    toolCalls: true,
    parallelToolCalls: false,
    structuredOutput: false,
    reasoningMetadata: false,
    promptCaching: false,
    vision: false,
    tokenCounting: false,
    modelListing: false,
  },
  descriptor: { providerId: "scripted" },
};

function scripted(toolName: string, input: Record<string, unknown>): ProviderPort {
  let call = 0;
  return {
    describe: () => DESCRIPTION,
    stream: (_request: NormalizedRequest, opts: StreamOptions) => {
      const round: Partial<NormalizedEvent>[] =
        call === 0
          ? [
              { kind: "tool_call_start", toolCallId: "c1", toolName },
              { kind: "tool_call_end", toolCallId: "c1", input: JSON.stringify(input) },
              { kind: "model_end" },
            ]
          : [{ kind: "text_delta", text: "ok" }, { kind: "model_end" }];
      call += 1;
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const partial of round) yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
      })();
    },
  };
}

const NOW = new Date("2026-10-15T18:30:00.000Z");
const ALLOWED = [446593035];
const PRESSED_AT = "2026-10-15T18:30:00.000Z";

/** The test gate: lifts a counter's ceiling. Its card reads "state" the test controls. */
function testGate(
  state: { ceiling: number; refuse?: string },
  binding: { allowedUserIds?: () => readonly number[] | undefined; now?: () => Date; localVia?: "tui-card" | "desktop-card" } = {},
  autoModeGrant = false,
  autoModeLimit?: string,
) {
  const applied: { input: Record<string, unknown>; confirmation: OperatorConfirmation; prepared: { ceiling: number } | undefined }[] = [];
  const spec: OperatorConfirmSpec<{ ceiling: number }> = {
    name: "test_lift_ceiling",
    description: "Lift the test ceiling.",
    ...(autoModeGrant ? { autoModeGrant: true } : {}),
    ...(autoModeLimit === undefined ? {} : { autoModeLimit: () => autoModeLimit }),
    inputSchema: {
      type: "object",
      properties: { to: { type: "integer" } },
      required: ["to"],
      additionalProperties: false,
    },
    buildCard: async (input) => {
      if (state.refuse !== undefined) return { refusal: state.refuse };
      const to = input["to"] as number;
      return {
        title: `Lift the test ceiling from ${state.ceiling} to ${to}?`,
        lines: [`current ceiling: ${state.ceiling}`, `new ceiling: ${to}`],
        subject: "package pkg-1",
        prepared: { ceiling: state.ceiling },
      };
    },
    apply: async (input, _ctx, confirmation, prepared) => {
      applied.push({ input, confirmation, prepared });
      return { output: `ceiling lifted to ${String(input["to"])}` };
    },
  };
  return { spec, applied, tool: operatorConfirmTool(spec, { projectRoot: "/nonexistent-root", now: () => NOW, ...binding }) };
}

const CARD = ["Lift the test ceiling from 25 to 31?", "current ceiling: 25", "new ceiling: 31", "subject: package pkg-1"];

async function turn(options: {
  mode: "ask" | "trust" | "auto";
  answer?: (meta: ApprovalMeta | undefined) => ApprovalResponse;
  /** Leave the approver out: an unattended run. */
  unattended?: boolean;
  state?: { ceiling: number; refuse?: string };
  trustedMcpTools?: Map<string, string>;
  allowedUserIds?: readonly number[];
  autoModeGrant?: boolean;
  autoModeLimit?: string;
}) {
  const gate = testGate(options.state ?? { ceiling: 25 }, { allowedUserIds: () => options.allowedUserIds ?? ALLOWED }, options.autoModeGrant, options.autoModeLimit);
  const asked: { tool: string; meta: ApprovalMeta | undefined }[] = [];
  const autoApproved: string[] = [];
  const history: NormalizedMessage[] = [];
  const deps: AgentDeps = {
    provider: scripted("test_lift_ceiling", { to: 31 }),
    providerId: "scripted",
    modelId: "m",
    tools: [gate.tool],
    systemInstruction: "test",
    idSeq: (() => {
      let n = 0;
      return () => `id${n++}`;
    })(),
  };
  const io: AgentIO = {
    write: () => {},
    permissionMode: () => options.mode,
    readOnly: () => false,
    ...(options.unattended === true
      ? {}
      : {
          requestApproval: async (tool: string, _input: string, meta?: ApprovalMeta) => {
            asked.push({ tool, meta });
            return options.answer?.(meta) ?? false;
          },
        }),
    onAutoApproved: (tool) => {
      autoApproved.push(tool);
    },
    ...(options.trustedMcpTools !== undefined ? { trustedMcpTools: options.trustedMcpTools } : {}),
  };
  await runAgentTurn(io, deps, history, "lift the ceiling to 31");
  const toolOutput = history.filter((m) => m.role === "tool").map((m) => m.content).join("\n");
  return { asked, autoApproved, toolOutput, applied: gate.applied };
}

const yes = (meta: ApprovalMeta | undefined): ApprovalResponse => ({ approved: true, fingerprint: meta!.fingerprint });
const remoteYes = (meta: ApprovalMeta | undefined, pressedBy: number = ALLOWED[0]!): ApprovalResponse => ({
  approved: true,
  fingerprint: meta!.fingerprint,
  via: "remote",
  pressedBy,
  pressedAt: PRESSED_AT,
});

afterEach(() => {
  setReviewSystem("inherit");
});

describe("AC1: the driver asks for an operator-confirm card in every mode (a card without autoModeGrant)", () => {
  for (const mode of ["auto", "trust", "ask"] as const) {
    test(`under "${mode}" the card is asked, never auto-approved, and "no" applies nothing`, async () => {
      const result = await turn({ mode, answer: () => false });
      expect(result.autoApproved).toEqual([]);
      expect(result.asked).toHaveLength(1);
      const meta = result.asked[0]!.meta!;
      expect(meta.alwaysAsk).toBe(true);
      expect(meta.card).toEqual(CARD);
      expect(meta.cardTitle).toBe("Lift the test ceiling from 25 to 31?");
      expect(result.applied).toEqual([]);
      expect(result.toolOutput).toContain("test_lift_ceiling not confirmed by the operator");
    });
  }

  test("yes applies the effect once, with the confirmation record and what the card prepared", async () => {
    const result = await turn({ mode: "auto", answer: yes });
    expect(result.applied).toHaveLength(1);
    const applied = result.applied[0]!;
    expect(applied.input).toEqual({ to: 31 });
    expect(applied.prepared).toEqual({ ceiling: 25 });
    expect(applied.confirmation).toEqual({
      quote: "Lift the test ceiling from 25 to 31?: yes",
      answer: "yes",
      at: NOW.toISOString(),
      confirmedVia: "tui-card",
      subject: "package pkg-1",
      card: CARD,
    });
    expect(result.toolOutput).toContain("ceiling lifted to 31");
  });

  test("a yes answered in the remote topic is recorded as remote-card, with who pressed and when", async () => {
    const result = await turn({ mode: "ask", answer: remoteYes });
    expect(result.applied).toHaveLength(1);
    const confirmation = result.applied[0]!.confirmation;
    expect(confirmation.confirmedVia).toBe("remote-card");
    expect(confirmation.pressedBy).toBe(ALLOWED[0]);
    expect(confirmation.pressedAt).toBe(PRESSED_AT);
  });

  test("a yes pressed in this shell records neither pressedBy nor pressedAt", async () => {
    const result = await turn({ mode: "ask", answer: yes });
    const confirmation = result.applied[0]!.confirmation;
    expect(confirmation.confirmedVia).toBe("tui-card");
    expect("pressedBy" in confirmation).toBe(false);
    expect("pressedAt" in confirmation).toBe(false);
  });

  test("a remote yes from an id outside the allowed list applies nothing and says why", async () => {
    const result = await turn({ mode: "ask", answer: (meta) => remoteYes(meta, 1234), allowedUserIds: ALLOWED });
    expect(result.applied).toEqual([]);
    expect(result.toolOutput).toContain("Telegram user 1234 is not on the allowed list — nothing was changed");
  });

  test("a remote yes with no allowed list bound applies nothing", async () => {
    const result = await turn({ mode: "ask", answer: remoteYes, allowedUserIds: [] });
    expect(result.applied).toEqual([]);
    expect(result.toolOutput).toContain("not on the allowed list");
  });

  test("a yes for a different call (fingerprint mismatch) is a no", async () => {
    const result = await turn({ mode: "auto", answer: () => ({ approved: true, fingerprint: "someone-else" }) });
    expect(result.applied).toEqual([]);
    expect(result.toolOutput).toContain("not confirmed by the operator");
  });

  test("a card that cannot be built refuses without asking", async () => {
    const result = await turn({ mode: "auto", answer: yes, state: { ceiling: 25, refuse: "the package has no estimate yet" } });
    expect(result.asked).toEqual([]);
    expect(result.applied).toEqual([]);
    expect(result.toolOutput).toContain("test_lift_ceiling refused: the package has no estimate yet");
  });
});

describe("Auto mode answers a card that allows it, and only that card, only in auto", () => {
  test("auto mode applies an autoModeGrant card without asking, recorded as auto-mode", async () => {
    const result = await turn({ mode: "auto", autoModeGrant: true, answer: () => false });
    expect(result.asked).toEqual([]);
    expect(result.autoApproved).toEqual(["test_lift_ceiling"]);
    expect(result.applied).toHaveLength(1);
    expect(result.applied[0]!.confirmation).toMatchObject({
      quote: "Lift the test ceiling from 25 to 31?: yes (Auto mode)", answer: "yes", confirmedVia: "auto-mode", card: CARD,
    });
    expect(result.toolOutput).toContain("ceiling lifted to 31");
  });

  for (const mode of ["trust", "ask"] as const) {
    test(`under "${mode}" the same card is still asked`, async () => {
      const result = await turn({ mode, autoModeGrant: true, answer: () => false });
      expect(result.asked).toHaveLength(1);
      expect(result.applied).toEqual([]);
    });
  }

  test("a card past the tool's own limit is put to the operator in auto mode, with the reason", async () => {
    const refused = await turn({ mode: "auto", autoModeGrant: true, autoModeLimit: "31 is more than 30", answer: () => false });
    expect(refused.asked).toHaveLength(1);
    expect(refused.asked[0]!.meta?.card).toEqual([...CARD, "Auto mode leaves this to you: 31 is more than 30"]);
    expect(refused.autoApproved).toEqual([]);
    expect(refused.applied).toEqual([]);
    expect(refused.toolOutput).toContain("test_lift_ceiling not confirmed by the operator");
    const confirmed = await turn({ mode: "auto", autoModeGrant: true, autoModeLimit: "31 is more than 30", answer: yes });
    expect(confirmed.applied.map((entry) => entry.confirmation.confirmedVia)).toEqual(["tui-card"]);
  });

  test("such a card nobody answered applies nothing and does not read as the operator's no", async () => {
    const result = await turn({ mode: "auto", autoModeGrant: true, autoModeLimit: "31 is more than 30", answer: () => ({ approved: false, unanswered: "30 min" }) });
    expect(result.asked).toHaveLength(1);
    expect(result.applied).toEqual([]);
    expect(result.toolOutput).toContain("nobody answered its approval within 30 min");
    expect(result.toolOutput).toContain("The operator did not refuse it");
    expect(result.toolOutput).not.toContain("not confirmed by the operator");
  });

  test("an invoke marked as answered by Auto mode applies nothing past the limit either", async () => {
    const gate = testGate({ ceiling: 25 }, {}, true, "31 is more than 30");
    const confirmation = await gate.tool.confirmation!({ to: 31 });
    if ("error" in confirmation) throw new Error(confirmation.error);
    const result = await gate.tool.invoke({ to: 31 }, { confirmationToken: confirmation.token!, confirmationVia: "auto" });
    expect(result.isError).toBe(true);
    expect(gate.applied).toEqual([]);
  });

  test("an invoke marked as answered by Auto mode applies nothing for a card that does not allow it", async () => {
    const gate = testGate({ ceiling: 25 });
    const confirmation = await gate.tool.confirmation!({ to: 31 });
    if ("error" in confirmation) throw new Error(confirmation.error);
    const result = await gate.tool.invoke({ to: 31 }, { confirmationToken: confirmation.token!, confirmationVia: "auto" });
    expect(result.isError).toBe(true);
    expect(result.output).toContain("Auto mode does not answer this card");
    expect(gate.applied).toEqual([]);
  });

  test("of the review cards, the GitHub writes and what says the review is not whole keep asking in auto mode", () => {
    const review = operatorConfirmTools({ projectRoot: "/nonexistent-root" }).filter((tool) => tool.definition.name.startsWith("review_"));
    const asking = review.filter((tool) => tool.autoModeGrant !== true).map((tool) => tool.definition.name).sort();
    expect(asking).toEqual(["review_comments_reply", "review_override_reviewers", "review_publish", "review_waive_readiness"]);
    expect(review.length).toBeGreaterThan(asking.length);
  });
});

describe("AC1: nothing but the operator answers the card", () => {
  test("review-auto never grants it: the human is still asked", async () => {
    setReviewSystem("review-auto");
    const result = await turn({ mode: "auto", answer: yes });
    expect(result.asked).toHaveLength(1);
    expect(result.autoApproved).toEqual([]);
    expect(result.applied).toHaveLength(1);
    expect(reviewAutoGrants("test_lift_ceiling", result.asked[0]!.meta)).toBe(false);
  });

  test("a saved session grant for the tool's name does not answer it", async () => {
    const result = await turn({ mode: "trust", answer: () => false, trustedMcpTools: new Map([["test_lift_ceiling", "fp"]]) });
    expect(result.asked).toHaveLength(1);
    expect(result.autoApproved).toEqual([]);
    expect(result.applied).toEqual([]);
  });

  test("an unattended run (no approver) is denied and applies nothing", async () => {
    for (const mode of ["auto", "trust"] as const) {
      const result = await turn({ mode, unattended: true });
      expect(result.applied).toEqual([]);
      expect(result.autoApproved).toEqual([]);
      expect(result.toolOutput).toContain("not confirmed by the operator");
    }
  });

  test("every registered gate is excluded from unattended runs, derived from the registry", () => {
    for (const name of operatorConfirmToolNames()) {
      expect(isUnattendedExcludedTool(name)).toBe(true);
      expect(unattendedRefusal(name, {})).toContain("is not offered to an unattended run");
    }
    const names = buildUnattendedRoster("/nonexistent-root").map((t) => t.definition.name);
    for (const name of operatorConfirmToolNames()) expect(names).not.toContain(name);
    expect(operatorConfirmTools({ projectRoot: "/nonexistent-root" }).map((t) => t.definition.name)).toEqual([...operatorConfirmToolNames()]);
  });
});

describe("AC1: the card's token is single-use and bound to the input", () => {
  test("invoke without the card's token applies nothing", async () => {
    const gate = testGate({ ceiling: 25 });
    const result = await gate.tool.invoke({ to: 31 }, {});
    expect(result.isError).toBe(true);
    expect(result.output).toContain("no operator-confirmed card for this request — nothing was changed");
    expect(gate.applied).toEqual([]);
  });

  test("a confirmed token applies once; a replay is refused", async () => {
    const gate = testGate({ ceiling: 25 });
    const confirmation = await gate.tool.confirmation!({ to: 31 });
    if ("error" in confirmation) throw new Error(confirmation.error);
    expect(confirmation.card).toEqual(CARD);
    expect(confirmation.title).toBe("Lift the test ceiling from 25 to 31?");
    const first = await gate.tool.invoke({ to: 31 }, { confirmationToken: confirmation.token!, confirmationVia: "local" });
    expect(first).toEqual({ output: "ceiling lifted to 31", isError: false });
    const replay = await gate.tool.invoke({ to: 31 }, { confirmationToken: confirmation.token! });
    expect(replay.isError).toBe(true);
    expect(gate.applied).toHaveLength(1);
  });

  test("a token issued for another input applies nothing, and is spent", async () => {
    const gate = testGate({ ceiling: 25 });
    const confirmation = await gate.tool.confirmation!({ to: 31 });
    if ("error" in confirmation) throw new Error(confirmation.error);
    expect((await gate.tool.invoke({ to: 99 }, { confirmationToken: confirmation.token! })).isError).toBe(true);
    expect((await gate.tool.invoke({ to: 31 }, { confirmationToken: confirmation.token! })).isError).toBe(true);
    expect(gate.applied).toEqual([]);
  });

  test("a declined card's token is dropped", async () => {
    const gate = testGate({ ceiling: 25 });
    const confirmation = await gate.tool.confirmation!({ to: 31 });
    if ("error" in confirmation) throw new Error(confirmation.error);
    gate.tool.confirmationDeclined!(confirmation.token!);
    expect((await gate.tool.invoke({ to: 31 }, { confirmationToken: confirmation.token! })).isError).toBe(true);
    expect(gate.applied).toEqual([]);
  });

  test("the tool is write-risk and tells the model it cannot confirm", () => {
    const gate = testGate({ ceiling: 25 });
    expect(gate.tool.definition.risk).toBe("write");
    expect(gate.tool.definition.description).toContain("you cannot confirm it");
  });
});

describe("AC2: a remote answer is accepted only for this question, once, within an hour", () => {
  const remote = (token: string, extra: { pressedBy?: number } = {}) => ({
    confirmationToken: token,
    confirmationVia: "remote" as const,
    confirmationPressedBy: extra.pressedBy ?? ALLOWED[0]!,
    confirmationPressedAt: PRESSED_AT,
  });
  const issue = async (gate: ReturnType<typeof testGate>, to = 31) => {
    const confirmation = await gate.tool.confirmation!({ to });
    if ("error" in confirmation) throw new Error(confirmation.error);
    return confirmation.token!;
  };

  test("an allowed id, this question's token, unused, inside the hour is accepted", async () => {
    const gate = testGate({ ceiling: 25 }, { allowedUserIds: () => ALLOWED });
    const result = await gate.tool.invoke({ to: 31 }, remote(await issue(gate)));
    expect(result.isError).toBe(false);
    expect(gate.applied).toHaveLength(1);
  });

  test("an id that is not allowed is refused, says why, and changes nothing", async () => {
    const gate = testGate({ ceiling: 25 }, { allowedUserIds: () => ALLOWED });
    const result = await gate.tool.invoke({ to: 31 }, remote(await issue(gate), { pressedBy: 777 }));
    expect(result.isError).toBe(true);
    expect(result.output).toContain("Telegram user 777 is not on the allowed list — nothing was changed");
    expect(gate.applied).toEqual([]);
  });

  test("with no allowed-id list to check (the provider returns undefined) a remote answer is refused and the token is spent", async () => {
    const gate = testGate({ ceiling: 25 }, { allowedUserIds: () => undefined });
    const token = await issue(gate);
    const result = await gate.tool.invoke({ to: 31 }, remote(token));
    expect(result.isError).toBe(true);
    expect(result.output).toContain("is not on the allowed list — nothing was changed");
    expect(gate.applied).toEqual([]);
    expect((await gate.tool.invoke({ to: 31 }, remote(token))).output).toContain("no operator-confirmed card");
  });

  test("with no allowed-id provider bound at all a remote answer is refused", async () => {
    const gate = testGate({ ceiling: 25 });
    const result = await gate.tool.invoke({ to: 31 }, remote(await issue(gate)));
    expect(result.isError).toBe(true);
    expect(result.output).toContain("is not on the allowed list — nothing was changed");
    expect(gate.applied).toEqual([]);
  });

  test("another question's token is refused, changes nothing, and is spent", async () => {
    const gate = testGate({ ceiling: 25 }, { allowedUserIds: () => ALLOWED });
    const token = await issue(gate, 31);
    const result = await gate.tool.invoke({ to: 99 }, remote(token));
    expect(result.isError).toBe(true);
    expect(result.output).toContain("no operator-confirmed card for this request — nothing was changed");
    expect(gate.applied).toEqual([]);
    expect((await gate.tool.invoke({ to: 31 }, remote(token))).isError).toBe(true);
  });

  test("a replay of a used token is refused", async () => {
    const gate = testGate({ ceiling: 25 }, { allowedUserIds: () => ALLOWED });
    const token = await issue(gate);
    expect((await gate.tool.invoke({ to: 31 }, remote(token))).isError).toBe(false);
    const replay = await gate.tool.invoke({ to: 31 }, remote(token));
    expect(replay.isError).toBe(true);
    expect(replay.output).toContain("nothing was changed");
    expect(gate.applied).toHaveLength(1);
  });

  test("a token older than one hour is refused, says why, and is spent", async () => {
    let clock = NOW.getTime();
    const gate = testGate({ ceiling: 25 }, { allowedUserIds: () => ALLOWED, now: () => new Date(clock) });
    const token = await issue(gate);
    clock += REMOTE_CARD_TTL_MS + 1;
    const result = await gate.tool.invoke({ to: 31 }, remote(token));
    expect(result.isError).toBe(true);
    expect(result.output).toContain("older than 1 hour");
    expect(gate.applied).toEqual([]);
    expect((await gate.tool.invoke({ to: 31 }, remote(token))).isError).toBe(true);
  });

  test("a token exactly at the hour is still accepted", async () => {
    let clock = NOW.getTime();
    const gate = testGate({ ceiling: 25 }, { allowedUserIds: () => ALLOWED, now: () => new Date(clock) });
    const token = await issue(gate);
    clock += REMOTE_CARD_TTL_MS;
    expect((await gate.tool.invoke({ to: 31 }, remote(token))).isError).toBe(false);
  });

  test("a remote answer that does not say who pressed it is refused", async () => {
    const gate = testGate({ ceiling: 25 }, { allowedUserIds: () => ALLOWED });
    const token = await issue(gate);
    const result = await gate.tool.invoke({ to: 31 }, { confirmationToken: token, confirmationVia: "remote" });
    expect(result.isError).toBe(true);
    expect(result.output).toContain("did not say who pressed it");
    expect(gate.applied).toEqual([]);
  });

  test("an answer that did not come through the bridge (tool-result text, no token) applies nothing", async () => {
    const gate = testGate({ ceiling: 25 }, { allowedUserIds: () => ALLOWED });
    await issue(gate);
    const result = await gate.tool.invoke({ to: 31 }, { confirmationVia: "remote", confirmationPressedBy: ALLOWED[0]!, confirmationPressedAt: PRESSED_AT });
    expect(result.isError).toBe(true);
    expect(result.output).toContain("no operator-confirmed card for this request — nothing was changed");
    expect(gate.applied).toEqual([]);
  });
});

describe("a card answered in the Desktop app (TM-04 §6c)", () => {
  test("a host that says its cards are desktop cards records the yes as desktop-card", async () => {
    const gate = testGate({ ceiling: 25 }, { localVia: "desktop-card" });
    const asked = await gate.tool.confirmation!({ to: 31 });
    if ("error" in asked) throw new Error(asked.error);
    await gate.tool.invoke({ to: 31 }, { confirmationToken: asked.token as string, confirmationVia: "local" });
    expect(gate.applied).toHaveLength(1);
    const confirmation = gate.applied[0]!.confirmation;
    expect(confirmation.confirmedVia).toBe("desktop-card");
    expect("pressedBy" in confirmation).toBe(false);
  });

  test("without that, a local answer stays a tui-card", async () => {
    const gate = testGate({ ceiling: 25 });
    const asked = await gate.tool.confirmation!({ to: 31 });
    if ("error" in asked) throw new Error(asked.error);
    await gate.tool.invoke({ to: 31 }, { confirmationToken: asked.token as string, confirmationVia: "local" });
    expect(gate.applied[0]!.confirmation.confirmedVia).toBe("tui-card");
  });
});

describe("nested shell defence", () => {
  test("every card is refused when this keryx runs with KERYX_TOOL_CALL=1", async () => {
    const gate = testGate({ ceiling: 25 });
    const nested = operatorConfirmTool(gate.spec, { projectRoot: "/nonexistent-root", now: () => NOW, env: { KERYX_TOOL_CALL: "1" } });
    const result = await nested.confirmation!({ to: 31 });
    expect("error" in result && result.error).toContain("KERYX_TOOL_CALL=1");
    expect((await nested.invoke({ to: 31 }, { confirmationToken: "anything" })).isError).toBe(true);
    expect(gate.applied).toEqual([]);
  });
  test("a shell outside an agent's shell_exec still asks", async () => {
    const gate = testGate({ ceiling: 25 });
    const plain = operatorConfirmTool(gate.spec, { projectRoot: "/nonexistent-root", now: () => NOW, env: {} });
    expect("card" in (await plain.confirmation!({ to: 31 }))).toBe(true);
  });
});
describe("AC1: the TUI dialog wording", () => {
  test("No is the default selection, so an Enter typed as the dock opens declines", () => {
    const dialog = operatorCardDialog("Lift the test ceiling from 25 to 31?");
    expect(initialChoiceSelection([dialog.yes, dialog.no])).toBe(1);
    expect(initialChoiceSelection([dialog.yes, dialog.no])).toBe([dialog.yes, dialog.no].findIndex((o) => o.id === dialog.no.id));
  });
  test("an operator-confirm card asks its own title with a plain yes/no", () => {
    const dialog = operatorCardDialog("Lift the test ceiling from 25 to 31?");
    expect(dialog.title).toBe("Lift the test ceiling from 25 to 31?");
    expect([dialog.yes.label, dialog.no.label]).toEqual(["Yes", "No"]);
    expect(dialog.declined).toContain("nothing changed");
  });

  test("a card without a title keeps schedule_create's wording", () => {
    expect(operatorCardDialog(undefined).title).toBe("Create this schedule and install its background timer?");
  });
});

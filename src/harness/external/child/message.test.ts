// Message validation, including `repair` and `origin`; the two messages keryx
// sends itself; an `extend` applied to the criteria; a message rendered into
// the next prompt (AC28, later turns).

import { describe, expect, test } from "bun:test";
import { checkChildContract, type AcceptanceCriterion, type ChildMessage } from "./contract";
import {
  MESSAGE_BODY_MAX,
  applyMessageToCriteria,
  keryxContinueMessage,
  keryxRepairMessage,
  renderFollowUpPrompt,
  validateChildMessage,
} from "./message";

const CRITERIA: AcceptanceCriterion[] = [
  { id: "AC1", text: "one" },
  { id: "AC2", text: "two" },
];
const msg = (fields: Partial<ChildMessage> & Pick<ChildMessage, "kind">): Record<string, unknown> => ({
  contract_version: "1.0.0",
  body: "",
  ...fields,
});

describe("validateChildMessage", () => {
  test("stamps the origin keryx knows, replacing the one the sender wrote", async () => {
    const result = await validateChildMessage(msg({ kind: "continue", origin: "keryx" }), { origin: "parent" });
    expect(result).toEqual({ ok: true, value: { contract_version: "1.0.0", kind: "continue", body: "", origin: "parent" } });
  });

  test("repair is accepted from keryx and refused from the parent and the operator", async () => {
    const repair = msg({ kind: "repair", body: "again" });
    expect((await validateChildMessage(repair, { origin: "keryx" })).ok).toBe(true);
    for (const origin of ["parent", "operator"] as const) {
      const result = await validateChildMessage(repair, { origin });
      expect(result).toEqual({ ok: false, errors: [`$.kind: repair is sent only by keryx, not by the ${origin}`] });
    }
  });

  test("schema refusals come back as errors (invalid-message)", async () => {
    const result = await validateChildMessage(msg({ kind: "answer" }), { origin: "parent" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors).toContain("$.answers: Missing required property");
    const long = await validateChildMessage(msg({ kind: "correct", body: "x".repeat(MESSAGE_BODY_MAX + 1) }), { origin: "parent" });
    expect(long.ok).toBe(false);
  });

  test("a question answered twice is refused", async () => {
    const result = await validateChildMessage(
      msg({ kind: "answer", answers: [{ question_id: "Q1", answer: "a" }, { question_id: "Q1", answer: "b" }] }),
      { origin: "parent" },
    );
    expect(result).toEqual({ ok: false, errors: ["$.answers: question Q1 is answered more than once"] });
  });

  test("an extend is checked against the child's criteria when they are given", async () => {
    const dropUnknown = msg({ kind: "extend", body: "x", acceptance_criteria: { drop: ["AC7"] } });
    expect((await validateChildMessage(dropUnknown, { origin: "parent" })).ok).toBe(true);
    expect(await validateChildMessage(dropUnknown, { origin: "parent", criteria: CRITERIA })).toEqual({
      ok: false,
      errors: ["$.acceptance_criteria.drop: the child has no criterion AC7"],
    });
    const addAndDrop = msg({ kind: "extend", body: "x", acceptance_criteria: { add: [{ id: "AC3", text: "t" }], drop: ["AC3"] } });
    expect((await validateChildMessage(addAndDrop, { origin: "parent" })).ok).toBe(false);
  });
});

describe("applyMessageToCriteria", () => {
  const extend = (change: NonNullable<ChildMessage["acceptance_criteria"]>): ChildMessage => ({
    contract_version: "1.0.0",
    kind: "extend",
    body: "x",
    acceptance_criteria: change,
  });

  test("drops, then adds", () => {
    const result = applyMessageToCriteria(CRITERIA, extend({ drop: ["AC1"], add: [{ id: "AC3", text: "three" }] }));
    expect(result).toEqual({ ok: true, value: [{ id: "AC2", text: "two" }, { id: "AC3", text: "three" }] });
  });

  test("refuses adding an id the child has, and leaving it with none", () => {
    expect(applyMessageToCriteria(CRITERIA, extend({ add: [{ id: "AC2", text: "dup" }] })).ok).toBe(false);
    expect(applyMessageToCriteria(CRITERIA, extend({ drop: ["AC1", "AC2"] }))).toEqual({
      ok: false,
      errors: ["$.acceptance_criteria: the change leaves the child with no criterion"],
    });
  });

  test("an id is not reused within one change: a replaced criterion takes a new id", () => {
    const result = applyMessageToCriteria(CRITERIA, extend({ drop: ["AC2"], add: [{ id: "AC2", text: "two, sharper" }] }));
    expect(result).toEqual({
      ok: false,
      errors: ["$.acceptance_criteria: id AC2 is both added and dropped; give the new criterion a new id"],
    });
  });

  test("any other kind leaves the criteria as they are", () => {
    const keep = applyMessageToCriteria(CRITERIA, { contract_version: "1.0.0", kind: "continue", body: "" });
    expect(keep).toEqual({ ok: true, value: CRITERIA });
  });
});

describe("keryx's own messages", () => {
  test("continue is of origin keryx and validates", async () => {
    const message = keryxContinueMessage(4);
    expect(message).toMatchObject({ kind: "continue", origin: "keryx", in_reply_to_turn: 4 });
    expect((await checkChildContract("child-message", message)).ok).toBe(true);
  });

  test("repair carries the validation errors and validates", async () => {
    const message = keryxRepairMessage(2, ["$.status: Missing required property", "$.acceptance: criterion AC2 is not answered"]);
    expect(message).toMatchObject({ kind: "repair", origin: "keryx", in_reply_to_turn: 2 });
    expect(message.body).toContain("- $.status: Missing required property");
    expect(message.body).toContain("- $.acceptance: criterion AC2 is not answered");
    expect((await validateChildMessage(message, { origin: "keryx" })).ok).toBe(true);
  });

  test("repair fits the body limit however many errors there are", async () => {
    const message = keryxRepairMessage(2, Array.from({ length: 200 }, (_, i) => `$.x${i}: ${"y".repeat(280)}`));
    expect(message.body.length).toBeLessThanOrEqual(MESSAGE_BODY_MAX);
    expect(message.body).toMatch(/- … \d+ more$/);
    expect((await checkChildContract("child-message", message)).ok).toBe(true);
  });
});

describe("renderFollowUpPrompt (AC28, later turns)", () => {
  test("an answer renders who sent it, the answers, and the criteria the report must cover", () => {
    const text = renderFollowUpPrompt(
      {
        contract_version: "1.0.0",
        kind: "answer",
        body: "Go with v2.",
        in_reply_to_turn: 3,
        answers: [{ question_id: "Q1", answer: "v2" }],
        origin: "parent",
      },
      CRITERIA,
    );
    expect(text).toContain("Message (answer) from the agent that started you about your turn 3.");
    expect(text).toContain("Go with v2.");
    expect(text).toContain("- Q1: v2");
    expect(text).toContain("one `acceptance` entry for each of: AC1, AC2.");
  });

  test("an extend renders the change and the criteria after it", () => {
    const message: ChildMessage = {
      contract_version: "1.0.0",
      kind: "extend",
      body: "Cover Windows too.",
      acceptance_criteria: { drop: ["AC1"], add: [{ id: "AC3", text: "Backslashes work", check: "bun test win" }] },
      origin: "operator",
    };
    const after = applyMessageToCriteria(CRITERIA, message);
    if (!after.ok) throw new Error("extend did not apply");
    const text = renderFollowUpPrompt(message, after.value);
    expect(text).toContain("from the human operator");
    expect(text).toContain("Criteria dropped: AC1.");
    expect(text).toContain("- AC3: Backslashes work (check: `bun test win`)");
    expect(text).toContain("for each of: AC2, AC3.");
  });

  test("wrap_up asks for the final report", () => {
    const text = renderFollowUpPrompt({ contract_version: "1.0.0", kind: "wrap_up", body: "", origin: "parent" }, CRITERIA);
    expect(text).toContain("send your final report");
  });
});

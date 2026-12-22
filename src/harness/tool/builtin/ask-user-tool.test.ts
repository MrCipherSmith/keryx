import { expect, test } from "bun:test";
import { ASK_USER_CANCEL, ASK_USER_NO_HOST, createAskUserTool, selfAnswerAskUser } from "./ask-user-tool";

test("ask_user returns chosen option from host callback", async () => {
  const tool = createAskUserTool(async (req) => {
    expect(req.question).toContain("scope");
    expect(req.options.length).toBe(2);
    return req.options[0]!.id;
  });
  const result = await tool.invoke({
    question: "What is the scope?",
    options: [
      { id: "a", label: "MVP", description: "Smallest ship", recommended: true },
      { id: "b", label: "Full", description: "Everything" },
    ],
  });
  expect(result.isError).toBe(false);
  expect(result.output).toContain('id="a"');
  expect(result.output).toContain("recommended");
});

test("ask_user rejects bad input", async () => {
  const tool = createAskUserTool(async () => "x");
  expect((await tool.invoke({ question: "", options: [] })).isError).toBe(true);
  expect(
    (
      await tool.invoke({
        question: "q",
        options: [{ id: "only", label: "One" }],
      })
    ).isError,
  ).toBe(true);
});

test("ask_user surfaces cancel", async () => {
  const tool = createAskUserTool(async () => "__cancel__");
  const result = await tool.invoke({
    question: "Continue?",
    options: [
      { id: "y", label: "Yes", description: "" },
      { id: "n", label: "No", description: "" },
    ],
  });
  expect(result.isError).toBe(true);
  expect(result.output).toMatch(/cancel/i);
});

test("ask_user passes the irreversible flag and the action tag to the host (flow 392, round 3)", async () => {
  const seen: Array<{ action?: string; irreversible?: boolean }> = [];
  const tool = createAskUserTool(async (req) => {
    seen.push({
      ...(req.action === undefined ? {} : { action: req.action }),
      ...(req.irreversible === undefined ? {} : { irreversible: req.irreversible }),
    });
    return req.options[0]!.id;
  });
  const options = [
    { id: "a", label: "Yes", description: "" },
    { id: "b", label: "No", description: "" },
  ];
  await tool.invoke({ question: "Go?", options, action: "  release  ", irreversible: true });
  await tool.invoke({ question: "Go?", options });
  await tool.invoke({ question: "Go?", options, action: "   ", irreversible: false });
  expect(seen).toEqual([{ action: "release", irreversible: true }, {}, {}]);
});

test("the ask_user definition describes irreversible and action without telling the agent how an arm is chosen", () => {
  const { definition } = createAskUserTool(async () => "x");
  expect(definition.description).toMatch(/irreversible: true means the question decides something that cannot be undone/);
  expect(definition.description).not.toMatch(/blind|arm|MUST set irreversible/i);
  for (const word of ["release", "publish", "deploy", "delete", "push"]) expect(definition.description).toContain(word);
  const properties = (definition.inputSchema as { properties: Record<string, { type: string }> }).properties;
  expect(properties["action"]?.type).toBe("string");
  expect(properties["irreversible"]?.type).toBe("boolean");
});

test("ask_user tells the model that nobody was asked when the surface has no host, not that the user cancelled", async () => {
  const tool = createAskUserTool(async () => ASK_USER_NO_HOST);
  const result = await tool.invoke({
    question: "Continue?",
    options: [
      { id: "y", label: "Yes", description: "" },
      { id: "n", label: "No", description: "" },
    ],
  });
  expect(result.isError).toBe(true);
  expect(result.output).toMatch(/no one was asked/i);
  expect(result.output).not.toMatch(/cancel/i);
});

test("a dismissal is still reported as one", async () => {
  const tool = createAskUserTool(async () => ASK_USER_CANCEL);
  const result = await tool.invoke({
    question: "Continue?",
    options: [
      { id: "y", label: "Yes", description: "" },
      { id: "n", label: "No", description: "" },
    ],
  });
  expect(result.output).toMatch(/cancelled/i);
});

test("selfAnswerAskUser picks the recommended option, else the first, and says no one was asked", () => {
  const recommended = selfAnswerAskUser({ question: "q", options: [{ id: "a", label: "A", description: "" }, { id: "b", label: "B", description: "", recommended: true }] });
  expect(recommended.option.id).toBe("b");
  expect(recommended.result.output).toContain("[auto mode] chose this without asking the user");
  expect(recommended.result.output).toContain('(recommended). The user did not answer this question.');
  // `auto` must not interrupt anyway: the model is told to act on the choice, not to re-ask it in prose.
  expect(recommended.result.output).toContain("do not put the same question to the user again");
  expect(recommended.result.output).toContain("a choice made for them that they can overrule");
  expect(recommended.result.isError).toBe(false);
  const plain = selfAnswerAskUser({ question: "q", options: [{ id: "a", label: "A", description: "" }, { id: "b", label: "B", description: "" }] });
  expect(plain.option.id).toBe("a");
  expect(plain.result.output).toContain("The user did not answer this question.");
  expect(plain.result.output).not.toContain("(recommended)");
  expect(plain.result.isError).toBe(false);
});

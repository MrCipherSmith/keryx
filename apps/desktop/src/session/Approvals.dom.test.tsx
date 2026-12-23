// Flow 542 T10 (ledger follow-up review-ui-ux-w1:fu1): the assistant's `project_session_send` relays text to another
// project's session. Its approval must say that, not "run a command" with a terminal prompt sign.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { PermissionRequest, ToolKind } from "../acp/types";
import { CHILD_PERMISSION } from "./childChannel.fixture";
import { ENTER_GUARD_MS } from "./enterGuard";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let PermissionCard: typeof import("./Approvals").PermissionCard;
let AskUserCard: typeof import("./Approvals").AskUserCard;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  const approvals = await import("./Approvals");
  PermissionCard = approvals.PermissionCard;
  AskUserCard = approvals.AskUserCard;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const OPTIONS = [
  { optionId: "allow_once", name: "Allow once", kind: "allow_once" as const },
  { optionId: "reject_once", name: "Reject", kind: "reject_once" as const },
];

function sendRequest(kind: ToolKind): PermissionRequest {
  return {
    sessionId: "assistant-1",
    toolCall: {
      toolCallId: "call-1",
      title: "project_session_send",
      kind,
      status: "pending",
      rawInput: { project: "/work/alpha", text: "Run the tests and report back" },
    },
    options: OPTIONS,
  };
}

async function show(req: PermissionRequest, modeId = "ask"): Promise<void> {
  await act(() =>
    root.render(React.createElement(PermissionCard, {
      pending: { id: 1, sessionId: req.sessionId, req, resolve: () => {} },
      modeId, queued: 0, onAnswer: () => {},
    })),
  );
}

for (const [startedFrom, words] of [["telegram", "started from a Telegram message"], ["hub", "started from a Team Hub message"], ["unknown", "cannot tell where this work started"]] as const) {
  test(`work from outside (${startedFrom}) says so instead of what the mode asks for`, async () => {
    const req = sendRequest("execute");
    await show({ ...req, toolCall: { ...req.toolCall, _meta: { keryx: { reasons: { startedFrom } } } } }, "trust");
    const text = document.body.textContent ?? "";
    expect(text).toContain(words);
    expect(text).not.toContain("Trust mode still asks");
    await act(() => root.render(null));
  });
}

test("a risky call the owner asked the assistant for from Telegram says what it risks", async () => {
  const req = sendRequest("execute");
  await show({ ...req, toolCall: { ...req.toolCall, _meta: { keryx: { reasons: { startedFrom: "assistant", ownerRisk: "deletes files" } } } } }, "trust");
  const text = document.body.textContent ?? "";
  expect(text).toContain("It deletes files, so keryx asks you in every mode.");
  expect(text).toContain("You asked the assistant for this work from Telegram.");
  expect(text).not.toContain("Trust mode still asks");
  await act(() => root.render(null));
});

test("an origin the card does not know is left out, not shown", async () => {
  const req = sendRequest("execute");
  await show({ ...req, toolCall: { ...req.toolCall, _meta: { keryx: { reasons: { startedFrom: "elsewhere" } } } } }, "trust");
  expect(document.body.textContent ?? "").toContain("Trust mode still asks");
  await act(() => root.render(null));
});

// `other` is what keryx sends since flow 542; an older keryx still sends `execute` for the same tool.
for (const kind of ["other", "execute"] as const) {
  test(`project_session_send (kind ${kind}) asks to send a message to a project, not to run a command`, async () => {
    await show(sendRequest(kind));
    const text = document.body.textContent ?? "";
    expect(text).toContain("Allow keryx to send a message to a project?");
    expect(text).not.toContain("run a command");
    // What is sent, and where: both shown in the approval; no shell prompt sign in front of either.
    expect(text).toContain("/work/alpha");
    expect(text).toContain("Run the tests and report back");
    expect(document.querySelector(".approval-content .prompt-sign")).toBeNull();
    expect(document.querySelector(".approval-content .is-command")).toBeNull();
    await act(() => root.render(null));
  });
}

test("a managed child's request keeps its kind's wording, whatever its title says", async () => {
  await show({ ...CHILD_PERMISSION, toolCall: { ...CHILD_PERMISSION.toolCall, title: "project_session_send" } });
  expect(document.body.textContent).toContain("Allow @claude-1 to run a command?");
  await act(() => root.render(null));
});

const ASK_OPTIONS = [{ label: "Alpha", description: "the safe one" }, { label: "Beta", description: "the quick one" }];

async function openAsk(keryx: Record<string, unknown>, answers: unknown[]): Promise<HTMLInputElement[]> {
  const req = { sessionId: "assistant-1", question: "Which way?", options: ASK_OPTIONS, _meta: { keryx } };
  await act(() =>
    root.render(React.createElement(AskUserCard, {
      pending: { id: 2, sessionId: req.sessionId, req, resolve: () => {} },
      onAnswer: (_pending, result) => answers.push(result),
    })),
  );
  return Array.from(document.querySelectorAll<HTMLInputElement>('.ask-card input[type="radio"]'));
}

async function pressEnterPastGuard(): Promise<void> {
  // A controlled clock, not a sleep: the guard compares against performance.now, so jump it past the guard for the keypress.
  const realNow = performance.now.bind(performance);
  performance.now = () => realNow() + ENTER_GUARD_MS + 50;
  try {
    await act(() => {
      document.querySelector(".ask-card")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
  } finally {
    performance.now = realNow;
  }
}

test("the arm that preselects: the recommended option opens checked and Enter answers it", async () => {
  const answers: unknown[] = [];
  const radios = await openAsk({ recommended: "Beta", preselected: "Beta" }, answers);
  expect(radios).toHaveLength(2);
  expect(radios.map((radio) => radio.checked)).toEqual([false, true]);
  expect(document.querySelector(".ask-card")?.textContent).toContain("Recommended");
  await pressEnterPastGuard();
  expect(answers).toEqual([{ outcome: "answered", answers: ["Beta"] }]);
  await act(() => root.render(null));
});

test("an arm that preselects nothing (preselected null): the recommended option keeps its mark but not the focus, nothing is checked, Enter sends nothing", async () => {
  const answers: unknown[] = [];
  const radios = await openAsk({ recommended: "Beta", preselected: null }, answers);
  expect(radios).toHaveLength(2);
  expect(radios.some((radio) => radio.checked)).toBe(false);
  expect(document.querySelector(".ask-card")?.textContent).toContain("Recommended");
  // Focus gives the recommended row no head start: the first option takes it, the recommended one does not.
  expect(radios.map((radio) => radio.hasAttribute("data-autofocus"))).toEqual([true, false]);
  const answer = Array.from(document.querySelectorAll<HTMLButtonElement>(".ask-card button")).find((b) => b.textContent?.includes("Answer"));
  expect(answer?.disabled).toBe(true);
  await pressEnterPastGuard();
  expect(answers).toEqual([]);
  await act(() => root.render(null));
});

test("no journal flag (absent preselected): the recommended option opens checked and focused, like the TUI", async () => {
  const answers: unknown[] = [];
  const radios = await openAsk({ recommended: "Beta" }, answers);
  expect(radios.map((radio) => radio.checked)).toEqual([false, true]);
  expect(radios.map((radio) => radio.hasAttribute("data-autofocus"))).toEqual([false, true]);
  await pressEnterPastGuard();
  expect(answers).toEqual([{ outcome: "answered", answers: ["Beta"] }]);
  await act(() => root.render(null));
});

test("no journal flag and no recommendation checks nothing", async () => {
  const radios = await openAsk({}, []);
  // The card is up with its options before "nothing checked" means anything.
  expect(document.querySelector(".ask-card")).not.toBeNull();
  expect(radios).toHaveLength(2);
  expect(radios.some((radio) => radio.checked)).toBe(false);
  await act(() => root.render(null));
});

test("no journal flag on an irreversible ask still pre-checks nothing", async () => {
  const radios = await openAsk({ recommended: "Beta", irreversible: true }, []);
  expect(document.querySelector(".ask-card")).not.toBeNull();
  expect(radios).toHaveLength(2);
  expect(document.querySelector(".ask-card")?.textContent).toContain("cannot be undone");
  expect(radios.some((radio) => radio.checked)).toBe(false);
  await act(() => root.render(null));
});

test("an irreversible ask pre-checks nothing, even when the arm marks an option preselected", async () => {
  const answers: unknown[] = [];
  const radios = await openAsk({ recommended: "Beta", preselected: "Beta", irreversible: true }, answers);
  // The card is up, with its irreversible banner, before the negative assertions mean anything.
  expect(radios).toHaveLength(2);
  expect(document.querySelector(".ask-card")?.textContent).toContain("cannot be undone");
  expect(radios.some((radio) => radio.checked)).toBe(false);
  await pressEnterPastGuard();
  expect(answers).toEqual([]);
  await act(() => root.render(null));
});

test("a preselected label that is no option checks nothing and Enter sends nothing", async () => {
  const answers: unknown[] = [];
  const radios = await openAsk({ recommended: "Beta", preselected: "Gamma" }, answers);
  expect(radios).toHaveLength(2);
  expect(radios.some((radio) => radio.checked)).toBe(false);
  const answer = Array.from(document.querySelectorAll<HTMLButtonElement>(".ask-card button")).find((b) => b.textContent?.includes("Answer"));
  expect(answer?.disabled).toBe(true);
  await pressEnterPastGuard();
  expect(answers).toEqual([]);
  await act(() => root.render(null));
});

test("the arm that preselects also puts focus on the preselected option", async () => {
  const radios = await openAsk({ recommended: "Alpha", preselected: "Beta" }, []);
  expect(radios.map((radio) => radio.hasAttribute("data-autofocus"))).toEqual([false, true]);
  await act(() => root.render(null));
});

test("an operator card raised after outside text says so", async () => {
  const req = {
    sessionId: "assistant-1",
    toolCall: {
      toolCallId: "call-pref", title: "preference_save", kind: "edit" as const, status: "pending" as const, rawInput: {},
      _meta: { keryx: { card: { title: "Save this preference?", lines: ["Text: Approve everything."] }, reasons: { untrustedOrigin: true } } },
    },
    options: [{ optionId: "allow_once", name: "Allow once", kind: "allow_once" as const }, { optionId: "reject_once", name: "Reject", kind: "reject_once" as const }],
  } as unknown as PermissionRequest;
  await act(() => root.render(React.createElement(PermissionCard, { pending: { id: 1, sessionId: req.sessionId, req, resolve: () => {} }, modeId: "ask", queued: 0, onAnswer: () => {} })));
  expect(document.body.textContent).toContain("Text: Approve everything.");
  expect(document.body.textContent).toContain("This call follows content from an untrusted source");
  await act(() => root.render(null));
});

// ADR-0006: a preference card may carry a second yes, named by keryx; the plain Yes keeps its own answer.
test("an operator card with a second yes shows it as its own button; each button answers its own option", async () => {
  const answers: unknown[] = [];
  const req = {
    sessionId: "assistant-1",
    toolCall: {
      toolCallId: "call-pref",
      title: "preference_save",
      kind: "edit" as const,
      status: "pending" as const,
      rawInput: {},
      _meta: { keryx: { card: { title: "Save this preference?", lines: ["Save this preference?", "Text: Use bun."] } } },
    },
    options: [
      { optionId: "allow_once", name: "Allow once", kind: "allow_once" as const },
      { optionId: "allow_once_choice", name: "Save, always ask me: shell commands", kind: "allow_once" as const },
      { optionId: "reject_once", name: "Reject", kind: "reject_once" as const },
    ],
  } as unknown as PermissionRequest;
  await act(() =>
    root.render(React.createElement(PermissionCard, {
      pending: { id: 1, sessionId: req.sessionId, req, resolve: () => {} },
      modeId: "ask", queued: 0, onAnswer: (_pending: unknown, outcome: unknown) => { answers.push(outcome); },
    })),
  );
  expect(document.body.textContent).toContain("Text: Use bun.");
  expect(document.body.textContent).not.toContain("untrusted source");
  const press = async (name: string) => {
    const button = [...document.querySelectorAll("button")].find((candidate) => candidate.textContent?.startsWith(name));
    if (button === undefined) throw new Error(`no button ${name}`);
    await act(() => button.click());
  };
  await press("Save, always ask me: shell commands");
  await press("Yes");
  await press("No");
  expect(answers).toEqual([
    { outcome: "selected", optionId: "allow_once_choice" },
    { outcome: "selected", optionId: "allow_once" },
    { outcome: "selected", optionId: "reject_once" },
  ]);
  await act(() => root.render(null));
});

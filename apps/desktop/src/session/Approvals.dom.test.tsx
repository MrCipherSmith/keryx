// Flow 542 T10 (ledger follow-up review-ui-ux-w1:fu1): the assistant's `project_session_send` relays text to another
// project's session. Its approval must say that, not "run a command" with a terminal prompt sign.
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { PermissionRequest, ToolKind } from "../acp/types";
import { CHILD_PERMISSION } from "./childChannel.fixture";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let React: typeof import("react");
let PermissionDialog: typeof import("./Approvals").PermissionDialog;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  PermissionDialog = (await import("./Approvals")).PermissionDialog;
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

async function show(req: PermissionRequest): Promise<void> {
  await act(() =>
    root.render(React.createElement(PermissionDialog, {
      pending: { id: 1, sessionId: req.sessionId, req, resolve: () => {} },
      modeId: "ask", queued: 0, onAnswer: () => {},
    })),
  );
}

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

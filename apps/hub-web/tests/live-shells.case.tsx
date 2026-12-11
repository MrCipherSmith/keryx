import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useState } from "react";
import type { LiveShellDelivery, LiveShellDetail, LiveShellSummary } from "../../../src/remote-control/live-shell";
import { resetClient } from "../src/api/client";
import { HubContext, type HubContextValue } from "../src/app/hub-context";
import { LiveShells } from "../src/features/remote/live-shells";
import i18n from "../src/i18n";
import { navigate, resetNavigation, useLocation } from "../src/app/navigation";
import { useDraftStore } from "../src/state/drafts";
import { renderHub } from "./hub-render";

const projectId = "p";
const listPath = "/hub/v2/projects/p/live-shells";
const shell: LiveShellSummary = {
  id: "shell", title: "Terminal conversation", machineName: "geekom",
  checkoutId: "fixture", busy: false, stopTurnId: null,
};
const context: HubContextValue = {
  projectId, scopeKey: 1,
  principal: { id: "human:test", kind: "human", role: "operator" },
  location: { tab: "sessions", projectId },
  navigate: () => undefined, refresh: async () => undefined,
};

let detail: LiveShellDetail;
let sends: string[];
let reads: (string | null)[];
let releases: number;
let loseReceipt: boolean;
let messageStatus: LiveShellDelivery["status"];
let operations: Map<string, LiveShellDelivery>;
let claims: string[];
let owner: string | null;
let stops: { key: string; turnId: string }[];
let chatOperations: Array<{ route: string; payload: unknown }>;
/** When set, every write but a release is refused with this code, as a Hub that limits control to the author does. */
let refuseWith: string | null;
/** When set, the next shell read takes its answer now and gives it only when the gate opens. */
let readGate: Promise<void> | null;
let heldReadServed: boolean;
/** The page parsed the held answer. */
let heldReadConsumed: boolean;

beforeEach(async () => {
  resetClient();
  useDraftStore.getState().clearAll();
  await i18n.changeLanguage("en");
  detail = {
    shell, controllerHeld: false, delivery: null,
    messages: [{ role: "user", text: "Already said in the terminal" }, { role: "assistant", text: "Previously answered here" }],
  };
  sends = [];
  reads = [];
  releases = 0;
  loseReceipt = false;
  messageStatus = "applied";
  operations = new Map();
  claims = [];
  owner = null;
  stops = [];
  chatOperations = [];
  refuseWith = null;
  readGate = null;
  heldReadServed = false;
  heldReadConsumed = false;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = new URL(String(input), "https://hub.invalid");
    const path = url.pathname;
    if (path === listPath) return Response.json({ shells: [detail.shell] });
    if (path === listPath + "/shell") {
      const id = url.searchParams.get("operationId");
      reads.push(id);
      const answer = { ...detail, controllerHeld: !!owner, delivery: id ? operations.get(id) ?? null : detail.delivery };
      if (readGate) {
        const gate = readGate;
        readGate = null;
        await gate;
        heldReadServed = true;
        // The signal that the page took the held answer: it reads the body. A test waits on this, not on a delay.
        const held = Response.json(answer);
        const parse = held.json.bind(held);
        held.json = async () => {
          const parsed = await parse();
          heldReadConsumed = true;
          return parsed;
        };
        return held;
      }
      return Response.json(answer);
    }
    const body = JSON.parse(String(init?.body)) as { clientId: string; text?: string; turnId?: string };
    if (refuseWith && path !== listPath + "/shell/release") return Response.json({ error: { code: refuseWith } }, { status: 403 });
    if (path === listPath + "/shell/claim") {
      claims.push(body.clientId);
      if (owner && owner !== body.clientId) return Response.json({ error: { code: "controller-conflict" } }, { status: 409 });
      owner = body.clientId;
      return Response.json({ ok: true });
    }
    if (path === listPath + "/shell/release") {
      releases++;
      if (owner === body.clientId) owner = null;
      return Response.json({ ok: true });
    }
    if (path === listPath + "/shell/message") {
      if (owner !== body.clientId) return Response.json({ error: { code: "controller-conflict" } }, { status: 409 });
      const key = new Headers(init?.headers).get("Idempotency-Key")!;
      const operationId = "operation-" + key;
      if (!operations.has(operationId)) {
        detail.delivery = { id: operationId, kind: "message", status: messageStatus };
        operations.set(operationId, detail.delivery);
        if (messageStatus === "applied") detail.messages = [...detail.messages, { role: "user", text: body.text! }];
      }
      sends.push(key);
      if (loseReceipt && sends.length === 1) throw new TypeError("connection lost after acceptance");
      return Response.json({ operationId });
    }
    if (path === listPath + "/shell/stop") {
      const key = new Headers(init?.headers).get("Idempotency-Key")!;
      stops.push({ key, turnId: body.turnId! });
      const operationId = "operation-" + key;
      if (!operations.has(operationId)) {
        expect(body.turnId).toBe(detail.shell.stopTurnId);
        detail.delivery = { id: operationId, kind: "stop", status: "applied" };
        operations.set(operationId, detail.delivery);
      }
      if (loseReceipt && stops.length === 1) {
        detail.shell = { ...shell, busy: true, stopTurnId: "turn-B" };
        throw new TypeError("connection lost after acceptance");
      }
      return Response.json({ operationId });
    }
    const route = path.slice((listPath + "/shell/").length);
    if (route === "invoke" || route === "select-model" || route === "answer-approval") {
      if (owner !== body.clientId) return Response.json({ error: { code: "controller-conflict" } }, { status: 409 });
      const key = new Headers(init?.headers).get("Idempotency-Key")!;
      const operationId = "operation-" + key;
      chatOperations.push({ route, payload: body });
      const output = route === "invoke" ? "Command output from terminal" : undefined;
      detail.delivery = { id: operationId, kind: route, status: "applied", ...(output ? { output } : {}) };
      operations.set(operationId, detail.delivery);
      if (route === "select-model" && detail.context?.model) detail.context.model.currentId = "next-model";
      if (route === "answer-approval" && detail.context) delete detail.context.approval;
      return Response.json({ operationId });
    }
    return Response.json({}, { status: 404 });
  });
});

function ShellBrowser({ scopeKey = context.scopeKey }: { scopeKey?: number }) {
  const [location, setLocation] = useState(context.location);
  return <HubContext.Provider value={{
    ...context, scopeKey, location,
    navigate: patch => setLocation(previous => ({ ...previous, ...patch })),
  }}>
    <LiveShells projectId={projectId} />
  </HubContext.Provider>;
}

async function openWithControl() {
  renderHub(<ShellBrowser />, context);
  fireEvent.click(await screen.findByRole("button", { name: "Connect to Terminal conversation" }));
  expect(await screen.findByText("Already said in the terminal")).toBeInTheDocument();
  expect(screen.getByText("Previously answered here")).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button", { name: "Claim control" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Claim control" })).not.toBeInTheDocument());
  return screen.getByRole("textbox", { name: "Message" });
}

test("connects to the existing terminal history and releases only the browser on disconnect", async () => {
  const composer = await openWithControl();
  fireEvent.change(composer, { target: { value: "From Hub" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByText("From Hub", { selector: "pre" })).toBeInTheDocument();
  await waitFor(() => expect(composer).toHaveValue(""));
  expect(reads).toContain("operation-" + sends[0]);
  fireEvent.click(screen.getByLabelText("Session actions"));
  fireEvent.click(screen.getByRole("button", { name: "Disconnect from shell" }));
  expect(await screen.findByRole("button", { name: "Connect to Terminal conversation" })).toBeInTheDocument();
  expect(releases).toBe(1);
});

test("updates one assistant preview and replaces it with one completed reply", async () => {
  await openWithControl();
  detail.shell = { ...shell, busy: true, stopTurnId: "stream-turn" };
  detail.preview = "First words";
  const partial = await screen.findByText("First words", {}, { timeout: 2_500 });
  expect(partial.closest("li")).toHaveAttribute("data-chat-stream", "true");
  detail.preview = "First words and more";
  const extended = await screen.findByText("First words and more", {}, { timeout: 2_500 });
  expect(extended.closest("li")).toBe(partial.closest("li"));
  detail.shell = shell;
  delete detail.preview;
  detail.messages = [...detail.messages, { role: "assistant", text: "First words and more, done." }];
  const final = await screen.findByText("First words and more, done.", {}, { timeout: 2_500 });
  expect(final.closest("li")).not.toHaveAttribute("data-chat-stream");
  expect(screen.queryByText("First words and more")).not.toBeInTheDocument();
});

test("retries an uncertain send with the same operation key and clears the draft only after acknowledgement", async () => {
  loseReceipt = true;
  const composer = await openWithControl();
  fireEvent.change(composer, { target: { value: "One message only" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByRole("button", { name: "Retry the same request" })).toBeEnabled();
  expect(composer).toHaveValue("One message only");
  fireEvent.click(screen.getByRole("button", { name: "Retry the same request" }));
  await waitFor(() => expect(composer).toHaveValue(""));
  expect(sends).toHaveLength(2);
  expect(sends[0]).toBe(sends[1]);
  expect(detail.messages.filter(message => message.text === "One message only")).toHaveLength(1);
});

test("keeps rejected text editable once the shell reports it was rejected", async () => {
  messageStatus = "rejected";
  const composer = await openWithControl();
  fireEvent.change(composer, { target: { value: "Keep this draft" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByText("The shell rejected the request.")).toBeInTheDocument();
  await waitFor(() => expect(composer).not.toHaveAttribute("readonly"));
  expect(composer).toHaveValue("Keep this draft");
  expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled();
});

test("only the matching operation acknowledgement can clear the draft", async () => {
  messageStatus = "pending";
  const composer = await openWithControl();
  fireEvent.change(composer, { target: { value: "My own pending message" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByText("Waiting for the shell to accept the request.")).toBeInTheDocument();
  const id = "operation-" + sends[0];
  detail.delivery = { id: "another-tabs-operation", kind: "message", status: "applied" };
  await waitFor(() => expect(reads.filter(value => value === id).length).toBeGreaterThan(1), { timeout: 2_500 });
  expect(composer).toHaveValue("My own pending message");
  expect(screen.queryByText("The shell accepted the request.")).not.toBeInTheDocument();
  operations.set(id, { id, kind: "message", status: "applied" });
  await waitFor(() => expect(composer).toHaveValue(""), { timeout: 2_500 });
  expect(screen.getByText("The shell accepted the request.")).toBeInTheDocument();
});

test("another browser using the same operator can read history and claim after release", async () => {
  await openWithControl();
  const other = renderHub(<ShellBrowser scopeKey={2} />, context);
  const browser = within(other.container);
  fireEvent.click(await browser.findByRole("button", { name: "Connect to Terminal conversation" }));
  expect(await browser.findByText("Previously answered here")).toBeInTheDocument();
  expect(browser.getByRole("button", { name: "Claim control" })).toBeDisabled();
  fireEvent.change(browser.getByRole("textbox", { name: "Message" }), { target: { value: "Keep in other browser" } });
  expect(browser.getByRole("button", { name: "Send message" })).toBeDisabled();
  fireEvent.click(screen.getAllByLabelText("Session actions")[0]);
  fireEvent.click(screen.getByRole("button", { name: "Release control" }));
  await waitFor(() => expect(browser.getByRole("button", { name: "Claim control" })).toBeEnabled(), { timeout: 2_500 });
  fireEvent.click(browser.getByRole("button", { name: "Claim control" }));
  await waitFor(() => expect(browser.queryByRole("button", { name: "Claim control" })).not.toBeInTheDocument());
  expect(browser.getByRole("button", { name: "Send message" })).toBeEnabled();
  expect(claims).toHaveLength(2);
  expect(claims[0]).not.toBe(claims[1]);
});

test("retries a lost Stop receipt for the original turn even when the shell has started another", async () => {
  detail.shell = { ...shell, busy: true, stopTurnId: "turn-A" };
  loseReceipt = true;
  await openWithControl();
  fireEvent.click(screen.getByRole("button", { name: "Stop response" }));
  fireEvent.click(await screen.findByRole("button", { name: "Retry the same request" }));
  expect(await screen.findByText("The shell accepted the request.")).toBeInTheDocument();
  expect(stops).toEqual([
    { key: expect.any(String), turnId: "turn-A" },
    { key: stops[0]?.key, turnId: "turn-A" },
  ]);
});

test("slash commands return output to history, models change on acknowledgement and usage shows measured counts", async () => {
  const usage = { tokensIn: 1234, tokensOut: 24, cacheRead: 200, cacheWrite: 10, activeMs: 3500 };
  detail.context = {
    model: { currentId: "current-model", candidates: [
      { id: "current-model", label: "Provider / current" },
      { id: "next-model", label: "Provider / next" },
    ] },
    commands: [{ name: "status", description: "Show terminal status" }],
    usage: { turn: usage, session: usage },
  };
  const composer = await openWithControl();
  fireEvent.keyDown(composer, { key: "/" });
  expect(screen.getByRole("searchbox", { name: "Search Keryx commands" })).toHaveFocus();
  fireEvent.click(screen.getByRole("button", { name: /\/status/ }));
  expect(await within(screen.getByRole("region", { name: "History" })).findByText("Command output from terminal")).toBeVisible();
  expect(composer).toHaveValue("");
  const model = screen.getByRole("combobox", { name: "Model" });
  fireEvent.change(model, { target: { value: "next-model" } });
  await waitFor(() => expect(model).toHaveValue("next-model"));
  fireEvent.click(screen.getByText("Usage"));
  expect(screen.getAllByText("1,234")).toHaveLength(2);
  expect(screen.getAllByText("3.5 s")).toHaveLength(2);
  expect(chatOperations).toEqual([
    { route: "invoke", payload: { clientId: expect.any(String), name: "status" } },
    { route: "select-model", payload: { clientId: expect.any(String), candidateId: "next-model" } },
  ]);
});

test("the pending shell approval sits above the composer and answers the exact question", async () => {
  detail.context = { phase: "waiting-input", approval: {
    id: "approval-A", tool: "shell_exec", summary: "pwd", reason: "Command execution needs approval", canAnswer: true,
  } };
  detail.shell = { ...shell, busy: true, stopTurnId: "turn-A" };
  const composer = await openWithControl();
  const dock = composer.closest(".chat-dock") as HTMLElement;
  expect(within(dock).getByText("Command execution needs approval")).toBeVisible();
  const approve = within(dock).getByRole("button", { name: "Allow once" });
  expect(approve.compareDocumentPosition(composer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(approve);
  await waitFor(() => expect(within(dock).queryByRole("button", { name: "Allow once" })).not.toBeInTheDocument());
  expect(chatOperations).toEqual([{
    route: "answer-approval", payload: { clientId: expect.any(String), approvalId: "approval-A", decision: "allow" },
  }]);
});

// The address is module state of app/navigation.ts: it goes back to the start even when an assertion above failed.
afterEach(() => resetNavigation());

function AddressedBrowser() {
  const location = useLocation();
  return <HubContext.Provider value={{ ...context, location, navigate }}>
    <LiveShells projectId={projectId} />
  </HubContext.Provider>;
}

async function openAddressed() {
  window.history.replaceState({}, "", "/?project=p&view=sessions&shell=shell");
  window.dispatchEvent(new PopStateEvent("popstate"));
  renderHub(<AddressedBrowser />, context);
  expect(await screen.findByText("Already said in the terminal")).toBeInTheDocument();
}

test("a shell that carries a stored copy offers Open in session library, which opens that session in the library", async () => {
  detail.shell = { ...shell, syncedSessionId: "hub-session-9" };
  await openAddressed();
  fireEvent.click(await screen.findByRole("button", { name: "Open in session library" }));
  expect(window.location.search).toBe("?project=p&view=library&synced=hub-session-9");
});

test("a shell without a stored copy offers no Open in session library", async () => {
  await openAddressed();
  expect(screen.queryByRole("button", { name: "Open in session library" })).not.toBeInTheDocument();
});

test("Open in session library disappears when a later read no longer carries the stored copy", async () => {
  detail.shell = { ...shell, syncedSessionId: "hub-session-9" };
  await openAddressed();
  expect(await screen.findByRole("button", { name: "Open in session library" })).toBeInTheDocument();
  detail.shell = shell;
  await waitFor(() => expect(screen.queryByRole("button", { name: "Open in session library" })).not.toBeInTheDocument(), { timeout: 2_500 });
});

test("Open in session library releases held control before it leaves for the library", async () => {
  detail.shell = { ...shell, syncedSessionId: "hub-session-9" };
  await openAddressed();
  fireEvent.click(await screen.findByRole("button", { name: "Claim control" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Claim control" })).not.toBeInTheDocument());
  expect(owner).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Open in session library" }));
  await waitFor(() => expect(releases).toBe(1));
  expect(owner).toBeNull();
  expect(window.location.search).toBe("?project=p&view=library&synced=hub-session-9");
});

const refusals = [
  ["session-author-required", "Only the author of this shell, the person who paired its machine, can control it from the Hub."],
  ["machine-pairing-required", "Pair the machine again to control its shells from here."],
  ["session-author-unknown", "This Hub does not hold the stored session this shell names"],
  ["session-author-mismatch", "belong to different people, so nobody can control this shell from the Hub"],
] as const;

for (const [reason, words] of refusals) {
  test(`a shell the Hub refuses control of (${reason}) is read-only: no claim, no composer, no approval answer`, async () => {
    detail.control = { allowed: false, reason };
    detail.context = { phase: "waiting-input", approval: {
      id: "approval-A", tool: "shell_exec", summary: "pwd", reason: "Command execution needs approval", canAnswer: true,
    } };
    await openAddressed();
    expect(await screen.findByText(new RegExp(words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeInTheDocument();
    expect(screen.getByText("Previously answered here")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Claim control" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Message" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Allow once" })).not.toBeInTheDocument();
    expect(screen.getByText("Command execution needs approval")).toBeInTheDocument();
    expect(claims).toEqual([]);
  });
}

test("in Russian a shell of a machine paired before the change says to pair the machine again", async () => {
  await i18n.changeLanguage("ru");
  detail.control = { allowed: false, reason: "machine-pairing-required" };
  await openAddressed();
  expect(await screen.findByText(/Подключите машину заново/)).toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

test("a shell the Hub allows control of keeps the claim, the composer and the approval answer, as a read without the field does", async () => {
  detail.control = { allowed: true };
  detail.context = { phase: "waiting-input", approval: {
    id: "approval-A", tool: "shell_exec", summary: "pwd", reason: "Command execution needs approval", canAnswer: true,
  } };
  const composer = await openWithControl();
  expect(composer).toBeEnabled();
  expect(screen.getByRole("button", { name: "Allow once" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Deny" })).toBeInTheDocument();
});

test("a Hub without the field that refuses the claim turns the page read-only with the reason, not an error", async () => {
  refuseWith = "machine-pairing-required";
  await openAddressed();
  fireEvent.click(await screen.findByRole("button", { name: "Claim control" }));
  expect(await screen.findByText(/Pair the machine again/)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Claim control" })).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Message" })).not.toBeInTheDocument();
  expect(screen.queryByText("machine-pairing-required")).not.toBeInTheDocument();
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

test("a send refused because the author changed ends control and leaves the page read-only", async () => {
  const composer = await openWithControl();
  // The Hub of this test sends no `control` field: only the 403 of the send tells the page.
  refuseWith = "session-author-mismatch";
  fireEvent.change(composer, { target: { value: "From Hub" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByText(/belong to different people, so nobody can control this shell/)).toBeInTheDocument();
  await waitFor(() => expect(screen.queryByRole("textbox", { name: "Message" })).not.toBeInTheDocument());
  expect(screen.queryByRole("button", { name: "Claim control" })).not.toBeInTheDocument();
});

test("a poll that started before a refused send does not bring control back when it answers after it", async () => {
  const composer = await openWithControl();
  detail.control = { allowed: true };
  // The next poll takes the Hub's answer of now, allowed, and is held until after the refusal.
  let open: () => void = () => undefined;
  readGate = new Promise<void>((resolve) => (open = resolve));
  const before = reads.length;
  await waitFor(() => expect(reads.length).toBeGreaterThan(before), { timeout: 2_500 });
  // From now on the Hub refuses, and every read that starts from now says so; only the held one says allowed.
  refuseWith = "session-author-mismatch";
  detail.control = { allowed: false, reason: "session-author-mismatch" };
  fireEvent.change(composer, { target: { value: "From Hub" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByText(/nobody can control this shell/)).toBeInTheDocument();
  open();
  await waitFor(() => expect(heldReadServed).toBe(true));
  await waitFor(() => expect(heldReadConsumed).toBe(true));
  // The page has the stale answer; let the state it sets and the effects it runs settle, without a delay.
  await act(async () => undefined);
  await act(async () => undefined);
  expect(screen.queryByRole("button", { name: "Claim control" })).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox", { name: "Message" })).not.toBeInTheDocument();
});

test("leaving a shell after a refusal still releases the lease this page held", async () => {
  const composer = await openWithControl();
  refuseWith = "session-author-mismatch";
  fireEvent.change(composer, { target: { value: "From Hub" } });
  fireEvent.click(screen.getByRole("button", { name: "Send message" }));
  expect(await screen.findByText(/nobody can control this shell/)).toBeInTheDocument();
  expect(releases).toBe(0);
  fireEvent.click(screen.getByLabelText("Session actions"));
  fireEvent.click(screen.getByRole("button", { name: "Disconnect from shell" }));
  await waitFor(() => expect(releases).toBe(1));
  expect(owner).toBeNull();
});

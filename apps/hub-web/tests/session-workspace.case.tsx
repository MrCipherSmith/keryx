import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";
import { beforeEach, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import { HubContext, type HubContextValue } from "../src/app/hub-context";
import { SessionSurface } from "../src/features/remote/sessions";
import type { RunRecord } from "../../../src/remote-control/protocol";
import type { Control } from "../src/api/remote";
import { sessionFixture, machineFixture } from "./remote-fixtures";
import { resetClient } from "../src/api/client";
import { useDraftStore } from "../src/state/drafts";
import { parseCssRules, selectorAlternatives } from "./css-rules";
const navigate = vi.fn();
const context: HubContextValue = {
  projectId: "p",
  principal: { id: "human:test", kind: "human", role: "reviewer" },
  scopeKey: 13,
  location: { projectId: "p", tab: "sessions", sessionId: "s" },
  navigate,
  refresh: async () => {},
};
function show(record: Control["SessionRecord"] = sessionFixture) {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <HubContext.Provider value={context}>
        <SessionSurface record={record} />
      </HubContext.Provider>
    </QueryClientProvider>,
  );
}
beforeEach(async () => {
  vi.restoreAllMocks();
  navigate.mockClear();
  resetClient();
  useDraftStore.getState().clearAll();
  await act(() => i18n.changeLanguage("en"));
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const path = String(input);
    if (path.includes("/machines?"))
      return Response.json({ machines: [machineFixture] });
    if (path.endsWith("/sessions?after=0"))
      return Response.json({
        sessions: [
          sessionFixture,
          {
            ...sessionFixture,
            sessionId: "second",
            title: "Second copy",
            checkoutId: "copy-two",
          },
        ],
        cursor: 2,
        hasMore: false,
      });
    if (path.includes("/history?before=2"))
      return Response.json({
        messages: [
          {
            messageId: "msg1",
            sessionId: "s",
            historyCursor: 1,
            role: "human",
            text: "First message",
            createdAt: "2026-10-31T00:00:00Z",
            turnId: null,
            runId: null,
          },
        ],
        cursor: 1,
        hasMore: false,
        historyVersion: 1,
        retainedFromCursor: 0,
        gap: false,
      });
    if (path.includes("/history?before=latest"))
      return Response.json({
        messages: [
          {
            messageId: "msg2",
            sessionId: "s",
            historyCursor: 2,
            role: "assistant",
            text: "Reply from agent",
            createdAt: "2026-10-31T00:01:00Z",
            turnId: null,
            runId: "finished-run",
          },
        ],
        cursor: 2,
        hasMore: true,
        historyVersion: 1,
        retainedFromCursor: 0,
        gap: false,
      });
    if (path.endsWith("/routing"))
      return Response.json({
        candidates: [
          {
            candidateId: "local",
            providerId: "local-provider",
            modelId: "actual-model",
            reasoningEfforts: ["medium"],
            available: true,
            reason: "none",
            privacyClass: "local",
            costClass: "local",
          },
        ],
        profileIds: [],
      });
    if (path.endsWith("/flows")) return Response.json({ flows: [] });
    if (path.endsWith("/queue"))
      return Response.json({ items: [], queueVersion: 0 });
    if (path.endsWith("/commands")) return Response.json({ entries: [] });
    return Response.json({ error: { code: "not-found" } }, { status: 404 });
  });
});
test("navigator shows checkout groups and opens exact session within project", async () => {
  show();
  const navigator = screen.getByRole("complementary", {
    name: "Project sessions",
  });
  fireEvent.click(
    await within(navigator).findByRole("button", { name: /Second copy/ }),
  );
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId: "p",
      tab: "sessions",
      sessionId: "second",
      runId: undefined,
    }),
  );
  expect(
    await screen.findByRole("option", { name: "local-provider / actual-model" }),
  ).toBeInTheDocument();
});
test("history opens at the latest page, then prepends earlier messages with explicit roles", async () => {
  show();
  const history = screen.getByRole("region", { name: "History" });
  expect(await within(history).findByText("Reply from agent")).toBeVisible();
  expect(within(history).queryByText("First message")).not.toBeInTheDocument();
  const older = within(history).getByRole("button", { name: "Older messages" });
  older.focus();
  fireEvent.click(older);
  expect(await within(history).findByText("First message")).toBeVisible();
  expect(within(history).getByRole("button", { name: "No older messages" })).toHaveFocus();
  expect(within(history).getByText("First message")).toBeVisible();
  expect(within(history).getByText("Human")).toBeVisible();
  fireEvent.click(within(history).getByRole("button", { name: "Open run" }));
  expect(navigate).toHaveBeenCalledWith({
    tab: "runs",
    runId: "finished-run",
    sessionId: undefined,
  });
});
test("inspector tabs support keyboard navigation and keep observer controls disabled", async () => {
  show();
  await screen.findByText("Reply from agent");
  const contextTab = screen.getByRole("tab", { name: "Context" });
  contextTab.focus();
  fireEvent.keyDown(contextTab, { key: "End" });
  const settingsTab = screen.getByRole("tab", { name: "Settings" });
  expect(settingsTab).toHaveAttribute("aria-selected", "true");
  expect(settingsTab).toHaveFocus();
  expect(screen.getByRole("button", { name: "Fork session" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Claim control" })).toBeDisabled();
  fireEvent.keyDown(settingsTab, { key: "Home" });
  await waitFor(() =>
    expect(contextTab).toHaveAttribute("aria-selected", "true"),
  );
});
// jsdom applies no CSS, so this checks the parsed stylesheet rules and the DOM shape they rely on:
// only the composer's own panel header may be hidden; the nested Commands and Confirmation Panels keep their headings.
test("composer header rule hides only the composer's own panel header", async () => {
  const { container } = show();
  await screen.findByText("Reply from agent");
  const rules = parseCssRules(
    readFileSync("src/features/remote/session-workspace.css", "utf8"),
  );
  const hiding = rules
    .filter(
      (rule) =>
        /^none(\s*!important)?$/i.test(rule.decls.get("display") ?? "") ||
        /^hidden(\s*!important)?$/i.test(rule.decls.get("visibility") ?? ""),
    )
    .flatMap((rule) => selectorAlternatives(rule.selector))
    .filter((alternative) => alternative.includes(".hub-panel-header"));
  expect(hiding.length).toBeGreaterThan(0);
  for (const alternative of hiding)
    expect(alternative).toBe(".session-composer > .hub-panel > .hub-panel-header");
  const composer = container.querySelector(".session-composer") as HTMLElement;
  fireEvent.click(
    within(composer).getByRole("button", { name: "Native command catalogue" }),
  );
  await waitFor(() =>
    expect(composer.querySelectorAll(".hub-panel .hub-panel .hub-panel-header").length).toBeGreaterThan(0),
  );
  const own = [...composer.querySelectorAll(":scope > .hub-panel > .hub-panel-header")];
  expect(own.length).toBeGreaterThan(0);
  for (const header of composer.querySelectorAll(".hub-panel .hub-panel .hub-panel-header"))
    expect(own).not.toContain(header);
});
// jsdom applies no CSS: fold the rules of the 600px media block per selector (source order, last wins).
// The wrap has to sit on the header row that is actually constrained (and its actions must be allowed
// to shrink), or it is inert at 481-600px.
test("the 600px header rules wrap the header row and let the actions shrink", () => {
  const rules = parseCssRules(readFileSync("src/features/remote/session-workspace.css", "utf8"));
  const folded = (selector: string) => {
    const out = new Map<string, string>();
    for (const rule of rules)
      if (
        rule.media.some((head) => head.replace(/\s/g, "").includes("(max-width:600px)")) &&
        selectorAlternatives(rule.selector).includes(selector)
      )
        for (const [prop, value] of rule.decls) out.set(prop, value);
    return out;
  };
  expect(folded(".session-workbench-header").get("flex-wrap")).toBe("wrap");
  const actions = folded(".session-header-actions");
  expect(actions.get("flex-shrink")).toBe("1");
  expect(actions.get("min-width")).toBe("0");
});

test("ordinary session approvals and Stop render above and beside the same composer", async () => {
  const original = vi.mocked(globalThis.fetch).getMockImplementation()!;
  const run: RunRecord = {
    runId: "working", turnId: "turn", sessionId: "s", projectId: "p", checkoutId: "c", machineId: "m",
    version: 2, state: "waiting-approval", lastLocalSeq: 0, association: { mode: "ad-hoc", profileConsentVersion: 1 },
    snapshot: {
      config: sessionFixture.config, configDigest: "a".repeat(64), effectiveCandidateId: "local",
      routingDecision: "baseline", fallbackReason: "none", selectionReceiptId: "selection",
    },
    partial: false, connected: true, approvals: [{
      approvalId: "approval", runId: "working", sessionId: "s", turnId: "turn",
      actionFingerprint: "a".repeat(64), policyDigest: "b".repeat(64), expiresAt: "2099-01-01T00:00:00Z",
      summary: "Confirm the local action", localRequired: true, status: "waiting",
    }],
  };
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith("/runs/working")) return Response.json(run);
    if (path.includes("/runs/working/events")) return Response.json({ events: [], cursor: 0, gap: null });
    return original(input, init);
  });
  show({ ...sessionFixture, activeRunId: "working", state: "busy" });
  const approval = await screen.findByText("Confirm the local action");
  const editor = screen.getByRole("textbox", { name: "Message" });
  const dock = editor.closest(".chat-dock") as HTMLElement;
  expect(dock).toContainElement(approval);
  expect(approval.compareDocumentPosition(editor) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(within(dock).getByText("Answer this request in the terminal.")).toBeVisible();
  expect(within(dock).getByRole("button", { name: "Allow once" })).toBeDisabled();
  expect(within(dock).getByRole("button", { name: "Stop response" })).toBeDisabled();
});

test("ordinary chat usage opens measured statistics from the session endpoint", async () => {
  const original = vi.mocked(globalThis.fetch).getMockImplementation()!;
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    if (String(input).endsWith("/sessions/s/usage")) return Response.json({
      turn: { tokensIn: 712, tokensOut: 24, cacheRead: 4, cacheWrite: 8, activeMs: 3100 },
      session: { tokensIn: 1360, tokensOut: 65, cacheRead: 8, cacheWrite: 12, activeMs: 5700 },
      incomplete: true,
    });
    return original(input, init);
  });
  show();
  fireEvent.click(screen.getByText("Usage"));
  expect(await screen.findByText("712")).toBeVisible();
  expect(screen.getByText("1,360")).toBeVisible();
  expect(screen.getByText("Some turns have no usage report. Totals cover the recorded turns.")).toBeVisible();
});

// Flow 550 review r3 (FE-001): Settings is always mounted in a hidden tab panel, so it must send no session command of its own.
// `reasoning.show` takes the session's single pending slot on the Hub, and the operator's own next action would get 409 session-busy.
test("claiming control and the header model switch send no session command; the switch re-sends the stored level", async () => {
  const original = vi.mocked(globalThis.fetch).getMockImplementation()!;
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const candidate = (candidateId: string) => ({ candidateId, providerId: "local-provider", modelId: candidateId, reasoningEfforts: ["medium", "high"],
    available: true, reason: "none", privacyClass: "local", costClass: "local" });
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const path = String(input);
    if ((init?.method ?? "GET") !== "GET") calls.push({ path, body: JSON.parse(String(init?.body)) as Record<string, unknown> });
    if (path.endsWith("/controller/claim")) return Response.json({ receiptId: "claim", sessionVersion: 3, lease: sessionFixture.controller });
    if (path.endsWith("/routing")) return Response.json({ candidates: [candidate("local"), candidate("other")], profileIds: ["default"] });
    if (path.endsWith("/commands")) return Response.json({ catalogueDigest: "c".repeat(64), entries: [{ commandName: "reasoning.show", summary: "Read",
      handlerId: "native.reasoning.show", inputSchema: { type: "object", additionalProperties: false, properties: {}, required: [] }, resultSchema: { type: "object" },
      mutationClass: "read", states: ["idle", "busy", "paused"], busyPolicy: "read-only", confirmation: "none", availability: "available", reason: "shared-reasoning-operation" }] });
    if (path.endsWith("/config")) return Response.json({ receiptId: "r", operationId: "model-op", sessionId: "s", sessionVersion: 3, status: "queued",
      configVersion: null, effectiveFromTurnOrdinal: null, reason: "none", confirmation: null });
    return original(input, init);
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const surface = (record: Control["SessionRecord"]) => (
    <QueryClientProvider client={client}>
      <HubContext.Provider value={{ ...context, principal: { ...context.principal, role: "operator" } }}>
        <SessionSurface record={record} />
      </HubContext.Provider>
    </QueryClientProvider>
  );
  const view = render(surface({ ...sessionFixture, controller: null }));
  await screen.findByText("Reply from agent");
  fireEvent.click(screen.getByRole("button", { name: "Claim control" }));
  await waitFor(() => expect(calls.some((call) => call.path.endsWith("/controller/claim"))).toBe(true));
  // The Hub publishes the claimed lease on the session record.
  view.rerender(surface(sessionFixture));
  const model = screen.getByLabelText("Model");
  await waitFor(() => expect(model).toBeEnabled());
  await screen.findByRole("option", { name: "local-provider / other" });
  // Settings reads its catalogue and routing on mount: wait until nothing is in flight, then nothing may have been sent.
  await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
  await act(async () => { await Promise.resolve(); });
  await waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0));
  expect(calls.filter((call) => call.path.endsWith("/commands/invoke"))).toEqual([]);
  fireEvent.change(model, { target: { value: "other" } });
  await waitFor(() => expect(calls.some((call) => call.path.endsWith("/config"))).toBe(true));
  expect(calls.find((call) => call.path.endsWith("/config"))?.body).toMatchObject({ baselineCandidateId: "other", reasoningEffort: sessionFixture.config.reasoningEffort });
  expect(calls.filter((call) => call.path.endsWith("/commands/invoke"))).toEqual([]);
});

import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import { formatDate } from "../src/i18n/format";
import { resetClient } from "../src/api/client";
import { libraryKeys } from "../src/features/session-library/api";
import { toTranscriptEntries } from "../src/features/session-library/transcript-model";
import type { SessionLine } from "../../../src/hub/session-sync/contract";
import {
  colleague,
  deferred,
  failure,
  fakeHub,
  goOffline,
  mountLibrary,
  owner,
  reply,
  restoreConnection,
  session,
} from "./session-library-support";

const lines: SessionLine[] = [
  { role: "system", content: "You are a coding agent.", provenance: "trusted" },
  { role: "user", content: "Rename the parser module", ts: "2026-12-01T09:00:00.000Z" },
  {
    role: "assistant",
    content: "I will look at the **module** first.",
    toolCalls: [{ id: "call-1", name: "read_file", arguments: '{"path":"src/parser.ts"}' }],
  },
  { role: "tool", content: "export function parse() {}", toolCallId: "call-1", outputWithheld: true },
  { role: "tool", content: "ENOENT: no such file", toolCallId: "call-2", isError: true },
  { role: "system", content: "Earlier the user asked for a rename.", kind: "compaction" },
  { speaker: "nobody", text: "a line from a later client" },
];
const open = session("s-open", {
  title: "Rename the parser",
  ownerId: colleague.id,
  ownerLabel: colleague.email,
  visibility: "project",
});
const transcript = () => screen.getByRole("region", { name: "Transcript" });
const numbered = (count: number, from = 0): SessionLine[] =>
  Array.from({ length: count }, (_, index) => ({ role: "user", content: "line " + (from + index) }));

beforeEach(async () => {
  resetClient();
  localStorage.clear();
  await act(() => i18n.changeLanguage("en"));
});
afterEach(restoreConnection);

describe("stored lines to transcript entries", () => {
  const entries = toTranscriptEntries(3, lines.map((line, seq) => ({ seq, line })));

  test("every line becomes one entry, in order, with an id that holds its generation and position", () => {
    expect(entries.map((entry) => entry.id)).toEqual(["g3:0", "g3:1", "g3:2", "g3:3", "g3:4", "g3:5", "g3:6"]);
    expect(entries.map((entry) => entry.kind)).toEqual([
      "message",
      "message",
      "message",
      "tool-result",
      "tool-result",
      "message",
      "unknown",
    ]);
  });

  test("a message keeps its role, text, time and tool calls", () => {
    expect(entries[1]).toEqual({
      kind: "message",
      id: "g3:1",
      seq: 1,
      role: "user",
      text: "Rename the parser module",
      ts: "2026-12-01T09:00:00.000Z",
      compaction: false,
      outputWithheld: false,
      toolCalls: [],
    });
    expect(entries[2]).toMatchObject({
      role: "assistant",
      toolCalls: [{ id: "call-1", name: "read_file", arguments: '{"path":"src/parser.ts"}' }],
    });
  });

  test("a tool result carries its error flag and whether its output was withheld", () => {
    expect(entries[3]).toEqual({
      kind: "tool-result",
      id: "g3:3",
      seq: 3,
      text: "export function parse() {}",
      toolCallId: "call-1",
      isError: false,
      outputWithheld: true,
    });
    expect(entries[4]).toMatchObject({ kind: "tool-result", isError: true, outputWithheld: false });
  });

  test("a compaction line is a message marked as a summary", () => {
    expect(entries[5]).toMatchObject({ kind: "message", role: "system", compaction: true });
  });

  test("a line outside the known shape is kept whole as JSON text, never dropped", () => {
    expect(entries[6]).toEqual({
      kind: "unknown",
      id: "g3:6",
      seq: 6,
      json: JSON.stringify({ speaker: "nobody", text: "a line from a later client" }, null, 2),
    });
    const odd = toTranscriptEntries(1, [
      { seq: 0, line: { role: "narrator", content: "unknown role" } },
      { seq: 1, line: { role: "user", content: 42 } },
      { seq: 2, line: { role: "assistant", content: "bad calls", toolCalls: "read_file" } },
      { seq: 3, line: { role: "assistant", content: "bad call", toolCalls: [{ id: "c", name: 7 }] } },
      { seq: 4, line: {} },
    ]);
    expect(odd.map((entry) => entry.kind)).toEqual(["unknown", "unknown", "unknown", "unknown", "unknown"]);
    expect(odd).toHaveLength(5);
  });

  test("a tool call without argument text is kept with empty arguments, and an empty input gives no entry", () => {
    const [entry] = toTranscriptEntries(1, [
      { seq: 0, line: { role: "assistant", content: "", toolCalls: [{ id: "c", name: "list_files" }] } },
    ]);
    expect(entry).toMatchObject({ kind: "message", toolCalls: [{ id: "c", name: "list_files", arguments: "" }] });
    expect(toTranscriptEntries(1, [])).toEqual([]);
  });
});

describe("session library: the transcript of an open session", () => {
  test("shows the stored history read-only: no composer and no control that changes it", async () => {
    const hub = fakeHub({ sessions: [open], lines: { "s-open": lines } });
    mountLibrary(owner, { syncedSessionId: "s-open" });
    expect(await screen.findByRole("heading", { level: 1, name: "Rename the parser" })).toBeInTheDocument();
    expect(await screen.findByText("Rename the parser module")).toBeInTheDocument();
    expect(screen.getByText(/This is the copy stored on the Hub\. It is read-only\./)).toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(document.querySelector("form, textarea, input, select, [contenteditable]")).toBeNull();
    expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["← Back to the session library"]);
    expect(hub.calls.map((call) => call.method + " " + call.url)).toEqual([
      "GET /hub/v1/projects/p1/synced-sessions/s-open",
      "GET /hub/v1/projects/p1/synced-sessions/s-open/archive?fromSeq=0&limit=200",
    ]);
    expect(hub.calls.every((call) => call.method === "GET")).toBe(true);
  });

  test("shows who owns the session, its visibility, origin machine, synced time and git state", async () => {
    fakeHub({ sessions: [open], lines: { "s-open": lines } });
    mountLibrary(owner, { syncedSessionId: "s-open" });
    expect(await screen.findByText("Owner: colleague@example.test")).toBeInTheDocument();
    expect(screen.getByText("Shared with the project")).toBeInTheDocument();
    expect(screen.getByText("Machine: work-laptop")).toBeInTheDocument();
    expect(screen.getByText("Synced " + formatDate(open.syncedAt, "en"))).toBeInTheDocument();
    expect(screen.getByText("main @ 0123abc")).toBeInTheDocument();
  });

  test("labels roles, folds tool arguments and tool results, and states withheld output, summaries and unknown lines", async () => {
    fakeHub({ sessions: [open], lines: { "s-open": lines } });
    mountLibrary(owner, { syncedSessionId: "s-open" });
    await screen.findByText("Rename the parser module");
    const items = within(transcript()).getAllByRole("listitem");
    expect(items).toHaveLength(7);
    expect(within(items[0]!).getByText("System")).toBeInTheDocument();
    expect(within(items[0]!).getByText("You are a coding agent.")).toBeInTheDocument();
    expect(within(items[1]!).getByText("User")).toBeInTheDocument();

    expect(within(items[2]!).getByText("Assistant")).toBeInTheDocument();
    expect(within(items[2]!).getByText("module").tagName).toBe("STRONG");
    const call = within(items[2]!).getByText("Tool call: read_file");
    const args = call.closest("details")!;
    expect(args.open).toBe(false);
    expect(args.textContent).toContain('{"path":"src/parser.ts"}');

    expect(within(items[3]!).getByText("Tool result")).toBeInTheDocument();
    const output = within(items[3]!).getByText("export function parse() {}").closest("details")!;
    expect(output.open).toBe(false);
    expect(within(items[3]!).getByText("The full output stayed on the origin machine.")).toBeInTheDocument();
    expect(output).not.toContainElement(within(items[3]!).getByText("The full output stayed on the origin machine."));
    expect(within(items[2]!).queryByText("The full output stayed on the origin machine.")).not.toBeInTheDocument();

    expect(within(items[4]!).getByText("Tool error")).toBeInTheDocument();
    expect(within(items[4]!).queryByText("The full output stayed on the origin machine.")).not.toBeInTheDocument();

    expect(within(items[5]!).getByText("Summary of earlier history")).toBeInTheDocument();
    expect(within(items[5]!).getByText("Earlier the user asked for a rename.")).toBeInTheDocument();

    const unknown = within(items[6]!).getByText("Line of unknown shape").closest("details")!;
    expect(unknown.open).toBe(false);
    expect(unknown.textContent).toContain('"speaker": "nobody"');
    expect(unknown.textContent).toContain("a line from a later client");
  });

  test("a link in stored text that is not http or https is not a link on the page", async () => {
    fakeHub({
      sessions: [open],
      lines: { "s-open": [{ role: "assistant", content: "[run](javascript:alert(1)) and [docs](https://docs.example.test/a)" }] },
    });
    mountLibrary(owner, { syncedSessionId: "s-open" });
    const safe = await screen.findByRole("link", { name: "docs" });
    expect(safe).toHaveAttribute("href", "https://docs.example.test/a");
    expect(safe).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("link", { name: "run" })).not.toBeInTheDocument();
    expect(screen.getByText("run")).toBeInTheDocument();
  });

  test("further archive pages load on request from the next sequence number and are appended", async () => {
    const hub = fakeHub({ sessions: [open], lines: { "s-open": numbered(450) } });
    mountLibrary(owner, { syncedSessionId: "s-open" });
    await screen.findByText("line 199");
    expect(screen.queryByText("line 200")).not.toBeInTheDocument();
    const gate = deferred();
    hub.intercept = (call) => (call.url.includes("fromSeq=200") ? gate.promise : undefined);
    fireEvent.click(screen.getByRole("button", { name: "Show more lines" }));
    expect(await screen.findByRole("button", { name: "Loading…" })).toBeDisabled();
    expect(screen.getByText("line 0")).toBeInTheDocument();
    hub.intercept = undefined;
    await act(async () => gate.release(hub.answer(hub.calls.at(-1)!)));
    await screen.findByText("line 399");
    expect(screen.getByText("line 0")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show more lines" }));
    await screen.findByText("line 449");
    expect(within(transcript()).getAllByRole("listitem")).toHaveLength(450);
    expect(screen.queryByRole("button", { name: "Show more lines" })).not.toBeInTheDocument();
    expect(hub.calls.filter((call) => call.url.includes("/archive")).map((call) => call.url.split("?")[1])).toEqual([
      "fromSeq=0&limit=200",
      "fromSeq=200&limit=200",
      "fromSeq=400&limit=200",
    ]);
  });

  test("a failed archive page keeps the lines already shown, and retry asks the same sequence number", async () => {
    const hub = fakeHub({ sessions: [open], lines: { "s-open": numbered(250) } });
    mountLibrary(owner, { syncedSessionId: "s-open" });
    await screen.findByText("line 199");
    hub.intercept = (call) => (call.url.includes("fromSeq=200") ? failure("internal-error", 500) : undefined);
    fireEvent.click(screen.getByRole("button", { name: "Show more lines" }));
    const error = await screen.findByText(/More of the transcript could not be loaded\..*\(internal-error\)/);
    expect(screen.getByText("line 0")).toBeInTheDocument();
    expect(within(transcript()).getAllByRole("listitem")).toHaveLength(200);
    const control = screen.getByRole("button", { name: "Show more lines" });
    expect(error.parentElement).toContainElement(control);
    // The failure belongs to the next page: the transcript as a whole did not fail and offers no Retry.
    expect(screen.queryByText(/^The transcript could not be loaded/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    hub.intercept = undefined;
    fireEvent.click(control);
    await screen.findByText("line 249");
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
    expect(hub.calls.filter((call) => call.url.includes("fromSeq=200")).length).toBe(2);
    expect(hub.count("GET", /synced-sessions\/s-open$/)).toBe(1);
  });

  test("offline, a further archive page fails beside its control with the lines kept; again while still offline, and loads once online", async () => {
    const hub = fakeHub({ sessions: [open], lines: { "s-open": numbered(250) } });
    mountLibrary(owner, { syncedSessionId: "s-open" });
    await screen.findByText("line 199");
    const backOnline = goOffline(hub);
    const pageReads = () => hub.calls.filter((call) => call.url.includes("fromSeq=200")).length;
    fireEvent.click(screen.getByRole("button", { name: "Show more lines" }));
    expect(await screen.findByText(/More of the transcript could not be loaded\..*\(network-error\)/)).toBeInTheDocument();
    expect(within(transcript()).getAllByRole("listitem")).toHaveLength(200);
    expect(pageReads()).toBe(1);

    fireEvent.click(screen.getByRole("button", { name: "Show more lines" }));
    await waitFor(() => expect(pageReads()).toBe(2));
    await waitFor(() => expect(screen.getByRole("button", { name: "Show more lines" })).toBeEnabled());
    expect(screen.getByText(/More of the transcript could not be loaded\..*\(network-error\)/)).toBeInTheDocument();

    backOnline();
    fireEvent.click(screen.getByRole("button", { name: "Show more lines" }));
    await screen.findByText("line 249");
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
    expect(screen.getByText("line 0")).toBeInTheDocument();
  });

  test("offline, the first archive page of a session that is already read shows the connection error with Retry", async () => {
    const hub = fakeHub({ sessions: [open], lines: { "s-open": numbered(2) } });
    const page = mountLibrary(owner, { syncedSessionId: "s-open" });
    await screen.findByText("line 1");
    const backOnline = goOffline(hub);
    // The transcript's own reload drops the loaded pages and reads from the first line again.
    await act(() => page.client.resetQueries({ queryKey: libraryKeys.archive(1, "p1", "s-open") }));
    expect(await screen.findByText(/The transcript could not be loaded\..*\(network-error\)/)).toBeInTheDocument();
    expect(screen.queryByText("line 1")).not.toBeInTheDocument();
    backOnline();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("line 1")).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
  });

  test("an archive page that reports more but moves nowhere does not offer more lines", async () => {
    const hub = fakeHub({ sessions: [open] });
    hub.intercept = (call) =>
      call.url.includes("/archive")
        ? reply({ generation: 1, fromSeq: 0, lines: [{ seq: 0, line: { role: "user", content: "the only line" } }], nextSeq: 0, hasMore: true })
        : undefined;
    mountLibrary(owner, { syncedSessionId: "s-open" });
    expect(await screen.findByText("the only line")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more lines" })).not.toBeInTheDocument();
    expect(hub.count("GET", /archive/)).toBe(1);
  });

  test("a failed first archive page shows the cause under the session and retries", async () => {
    const hub = fakeHub({ sessions: [open], lines: { "s-open": numbered(2) } });
    hub.intercept = (call) => (call.url.includes("/archive") ? failure("hub-busy", 503) : undefined);
    mountLibrary(owner, { syncedSessionId: "s-open" });
    expect(await screen.findByText(/The transcript could not be loaded\..*\(hub-busy\)/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Rename the parser" })).toBeInTheDocument();
    hub.intercept = undefined;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("line 1")).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
  });

  test("an archive failure leaves the owner's controls usable", async () => {
    const mine = session("s-mine", { title: "Mine" });
    const hub = fakeHub({ sessions: [mine] });
    hub.intercept = (call) => (call.url.includes("/archive") ? failure("internal-error", 500) : undefined);
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByText(/The transcript could not be loaded/);
    const group = screen.getByRole("group", { name: "Who can read this session" });
    fireEvent.click(within(group).getByRole("button", { name: "Project" }));
    fireEvent.click(screen.getByRole("button", { name: "Share with the project" }));
    await waitFor(() => expect(within(group).getByRole("button", { name: "Project" })).toHaveAttribute("aria-pressed", "true"));
    expect(screen.getByRole("button", { name: "Delete from the Hub" })).toBeEnabled();
  });

  test("an empty archive says the Hub holds no lines yet, and an unfinished upload is announced", async () => {
    fakeHub({ sessions: [session("s-open", { title: "Rename the parser", uploadComplete: false })] });
    mountLibrary(owner, { syncedSessionId: "s-open" });
    expect(await screen.findByText("The Hub holds no lines of this session yet.")).toBeInTheDocument();
    expect(screen.getByText(/The upload of this session is still in progress/)).toBeInTheDocument();
  });

  test("a finished upload carries no upload notice", async () => {
    fakeHub({ sessions: [open], lines: { "s-open": numbered(1) } });
    mountLibrary(owner, { syncedSessionId: "s-open" });
    await screen.findByText("line 0");
    expect(screen.queryByText(/still in progress/)).not.toBeInTheDocument();
  });

  test("a later page of another generation is not mixed in: the page offers to reload the transcript", async () => {
    const hub = fakeHub({ sessions: [open], lines: { "s-open": numbered(250) } });
    mountLibrary(owner, { syncedSessionId: "s-open" });
    await screen.findByText("line 199");
    hub.sessions = [{ ...open, generation: 2 }];
    hub.lines["s-open"] = numbered(260, 1000);
    fireEvent.click(screen.getByRole("button", { name: "Show more lines" }));
    expect(await screen.findByText(/uploaded again while you were reading/)).toBeInTheDocument();
    expect(screen.queryByText("line 1200")).not.toBeInTheDocument();
    expect(screen.getByText("line 0")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show more lines" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reload the transcript" }));
    expect(await screen.findByText("line 1000")).toBeInTheDocument();
    expect(screen.queryByText("line 0")).not.toBeInTheDocument();
    expect(screen.queryByText(/uploaded again while you were reading/)).not.toBeInTheDocument();
  });
});

describe("session library: a session that cannot be shown", () => {
  test("a session that is missing or not shared says so and retry re-fetches", async () => {
    const hub = fakeHub({ sessions: [] });
    mountLibrary(colleague, { syncedSessionId: "s-gone" });
    expect(await screen.findByText(/This session was not found or is not shared with you\./)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Transcript" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete|Only me/ })).not.toBeInTheDocument();
    expect(hub.count("GET", /archive/)).toBe(0);
    hub.sessions = [session("s-gone", { title: "Shared after all", visibility: "project" })];
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Shared after all" })).toBeInTheDocument();
    expect(screen.queryByText(/not found or is not shared/)).not.toBeInTheDocument();
  });

  for (const [deletedBy, text] of [
    ["owner", /^You deleted this session from the Hub on /],
    ["retention", /^The Hub's retention rule deleted this session on /],
  ] as const)
    test(`a session deleted by ${deletedBy}, opened by its owner, shows when and by whom, with no control and no transcript`, async () => {
      const deletedAt = "2026-12-04T16:20:00.000Z";
      const hub = fakeHub({
        tombstones: [{ id: "s-dead", projectId: "p1", ownerId: owner.id, deleted: true, deletedAt, deletedBy }],
      });
      mountLibrary(owner, { syncedSessionId: "s-dead" });
      const notice = await screen.findByText(text);
      expect(notice.textContent).toContain(formatDate(deletedAt, "en"));
      expect(hub.count("GET", /s-dead$/)).toBe(1);
      expect(screen.getByText(/The session on your machine is not affected\./)).toBeInTheDocument();
      expect(screen.queryByRole("group", { name: "Who can read this session" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Delete|Retry/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("region", { name: "Transcript" })).not.toBeInTheDocument();
      expect(hub.count("GET", /archive/)).toBe(0);
      expect(screen.getByRole("button", { name: "Back to the session library" })).toBeInTheDocument();
    });

  const tombstone = { id: "s-dead", projectId: "p1", ownerId: owner.id, deleted: true, deletedAt: "2026-12-04T16:20:00.000Z", deletedBy: "owner" };
  for (const [name, extra] of [
    ["no tombstone", {}],
    ["a tombstone that is not an object", { tombstone: "s-dead" }],
    ["a tombstone whose id is not text", { tombstone: { ...tombstone, id: 7 } }],
    ["a tombstone without a project", { tombstone: { ...tombstone, projectId: undefined } }],
    ["a tombstone without an owner", { tombstone: { ...tombstone, ownerId: null } }],
    ["a tombstone that does not say deleted", { tombstone: { ...tombstone, deleted: false } }],
    ["a tombstone whose time is not text", { tombstone: { ...tombstone, deletedAt: 5 } }],
    ["a tombstone with an unknown cause", { tombstone: { ...tombstone, deletedBy: "administrator" } }],
  ] as const)
    test(`a deleted session whose reply carries ${name} still says it was deleted, without a date or a cause, from one request`, async () => {
      const hub = fakeHub({});
      hub.intercept = () => failure("session-deleted", 410, extra);
      mountLibrary(owner, { syncedSessionId: "s-dead" });
      expect(await screen.findByText("This session was deleted from the Hub.")).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/You deleted this session|retention rule deleted|deleted\.administrator/);
      expect(hub.count("GET", /s-dead$/)).toBe(1);
      expect(screen.queryByRole("button", { name: /Delete|Retry/ })).not.toBeInTheDocument();
    });

  test("a well-formed tombstone in the same reply is shown with its date, so the cases above fail on the broken field alone", async () => {
    const hub = fakeHub({});
    hub.intercept = () => failure("session-deleted", 410, { tombstone });
    mountLibrary(owner, { syncedSessionId: "s-dead" });
    expect(await screen.findByText(/^You deleted this session from the Hub on /)).toBeInTheDocument();
  });

  test("a 410 that is not the deleted answer is a failed load, not the deleted state", async () => {
    const hub = fakeHub({ sessions: [open] });
    hub.intercept = (call) => (/s-open$/.test(call.url) ? failure("gone", 410) : undefined);
    mountLibrary(owner, { syncedSessionId: "s-open" });
    expect(await screen.findByText(/The session could not be loaded\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByText(/deleted from the Hub/)).not.toBeInTheDocument();
    expect(screen.queryByText(/The session on your machine is not affected/)).not.toBeInTheDocument();
  });

  test("a session the Hub stops sharing leaves the page and the cache when its re-read answers 404", async () => {
    const other = session("s-other", { title: "Another session" });
    const hub = fakeHub({ sessions: [open, other], lines: { "s-open": numbered(2) } });
    const page = mountLibrary(owner);
    fireEvent.click(await screen.findByRole("button", { name: "Rename the parser" }));
    await screen.findByText("line 1");
    fireEvent.click(screen.getByRole("button", { name: "Back to the session library" }));
    await screen.findByRole("button", { name: "Another session" });
    await waitFor(() => expect(page.client.isFetching()).toBe(0));
    // Its owner makes it private again. From here the list is not answered, so a row can leave only through the cache.
    hub.sessions = [other];
    hub.intercept = (call) => (/synced-sessions\?/.test(call.url) ? new Promise<Response>(() => undefined) : undefined);
    fireEvent.click(screen.getByRole("button", { name: "Rename the parser" }));
    expect(await screen.findByText(/This session was not found or is not shared with you\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled();
    expect(screen.getByRole("heading", { level: 1, name: "Synced session" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Rename the parser" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Owner: |Machine: |^Synced \d/)).not.toBeInTheDocument();
    expect(screen.queryByText("Shared with the project")).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Transcript" })).not.toBeInTheDocument();
    expect(screen.queryByText("line 1")).not.toBeInTheDocument();
    expect(screen.queryByText(/read-only/)).not.toBeInTheDocument();
    expect(page.client.getQueryData(libraryKeys.session(1, "p1", "s-open"))).toBeUndefined();
    expect(page.client.getQueryData(libraryKeys.archive(1, "p1", "s-open"))).toBeUndefined();
    const cached = page.client.getQueryData<{ pages: { sessions: { id: string }[] }[] }>(libraryKeys.list(1, "p1"));
    expect(cached?.pages.flatMap((item) => item.sessions).map((item) => item.id)).toEqual(["s-other"]);
    expect(JSON.stringify(page.client.getQueryCache().getAll().map((query) => query.state.data))).not.toContain("Rename the parser");
    fireEvent.click(screen.getByRole("button", { name: "Back to the session library" }));
    expect(await screen.findByRole("button", { name: "Another session" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rename the parser" })).not.toBeInTheDocument();
  });

  test("an archive read answered 404 drops the session the same way, without asking for the session again", async () => {
    const hub = fakeHub({ sessions: [open], lines: { "s-open": numbered(250) } });
    const page = mountLibrary(owner, { syncedSessionId: "s-open" });
    await screen.findByText("line 199");
    hub.sessions = [];
    fireEvent.click(screen.getByRole("button", { name: "Show more lines" }));
    expect(await screen.findByText(/This session was not found or is not shared with you\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Rename the parser" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Owner: /)).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Transcript" })).not.toBeInTheDocument();
    expect(screen.queryByText("line 0")).not.toBeInTheDocument();
    expect(page.client.getQueryData(libraryKeys.session(1, "p1", "s-open"))).toBeUndefined();
    expect(page.client.getQueryData(libraryKeys.archive(1, "p1", "s-open"))).toBeUndefined();
    expect(hub.count("GET", /s-open$/)).toBe(1);
  });

  test("after a 404, Retry reads again and shows the session once the Hub shares it", async () => {
    const hub = fakeHub({ sessions: [open], lines: { "s-open": numbered(2) } });
    const page = mountLibrary(owner, { syncedSessionId: "s-open" });
    await screen.findByText("line 1");
    hub.sessions = [];
    await act(() => page.client.invalidateQueries({ queryKey: libraryKeys.session(1, "p1", "s-open") }));
    await screen.findByText(/This session was not found or is not shared with you\./);
    const reads = hub.count("GET", /s-open$/);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(hub.count("GET", /s-open$/)).toBe(reads + 1));
    expect(await screen.findByText(/This session was not found or is not shared with you\./)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: "Retry" })).toBeEnabled());
    hub.sessions = [open];
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Rename the parser" })).toBeInTheDocument();
    expect(await screen.findByText("line 1")).toBeInTheDocument();
    expect(screen.queryByText(/not found or is not shared/)).not.toBeInTheDocument();
  });

  test("a re-read that fails in transit or with a 5xx keeps the session and its lines on the page", async () => {
    const hub = fakeHub({ sessions: [open], lines: { "s-open": numbered(2) } });
    const page = mountLibrary(owner, { syncedSessionId: "s-open" });
    await screen.findByText("line 1");
    hub.intercept = () => failure("hub-busy", 503);
    await act(() => page.client.invalidateQueries({ queryKey: libraryKeys.session(1, "p1", "s-open") }));
    expect(await screen.findByText(/The session could not be loaded\..*\(hub-busy\)/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Rename the parser" })).toBeInTheDocument();
    expect(screen.getByText("line 1")).toBeInTheDocument();
    hub.intercept = () => {
      throw new TypeError("network down");
    };
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(/The session could not be loaded\..*\(network-error\)/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Rename the parser" })).toBeInTheDocument();
    expect(screen.getByText("line 1")).toBeInTheDocument();
    expect(page.client.getQueryData(libraryKeys.session(1, "p1", "s-open"))).toMatchObject({ state: "live" });
  });

  test("a failed first load of a session names the cause and retry re-fetches", async () => {
    const hub = fakeHub({ sessions: [open], lines: { "s-open": numbered(1) } });
    hub.intercept = () => failure("internal-error", 500);
    mountLibrary(owner, { syncedSessionId: "s-open" });
    expect(await screen.findByText(/The session could not be loaded\..*\(internal-error\)/)).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Who can read this session" })).not.toBeInTheDocument();
    const gate = deferred();
    hub.intercept = () => gate.promise;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(hub.count("GET", /s-open$/)).toBe(2));
    expect(screen.getByText(/The session could not be loaded\..*\(internal-error\)/)).toBeInTheDocument();
    hub.intercept = undefined;
    await act(async () => gate.release(hub.answer(hub.calls.at(-1)!)));
    expect(await screen.findByText("line 0")).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
  });

  test("choosing another session drops the reply and the error of the one left behind", async () => {
    const slow = session("s-slow", { title: "Slow session", visibility: "project" });
    const hub = fakeHub({ sessions: [slow, open], lines: { "s-open": numbered(1), "s-slow": [{ role: "user", content: "slow line" }] } });
    const gate = deferred();
    hub.intercept = (call) => (/s-slow$/.test(call.url) ? gate.promise : undefined);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const page = mountLibrary(owner, { syncedSessionId: "s-slow" });
    await waitFor(() => expect(hub.count("GET", /s-slow$/)).toBe(1));
    page.navigate({ syncedSessionId: "s-open" });
    await screen.findByText("line 0");
    await act(async () => gate.release(reply({ session: slow })));
    expect(screen.getByRole("heading", { level: 1, name: "Rename the parser" })).toBeInTheDocument();
    expect(screen.queryByText("Slow session")).not.toBeInTheDocument();
    expect(screen.queryByText("slow line")).not.toBeInTheDocument();
    expect(errors).not.toHaveBeenCalled();

    hub.intercept = (call) => (/s-slow/.test(call.url) ? failure("internal-error", 500) : undefined);
    page.navigate({ syncedSessionId: "s-slow" });
    await screen.findByText(/The session could not be loaded/);
    page.navigate({ syncedSessionId: "s-open" });
    expect(await screen.findByText("line 0")).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
  });
});

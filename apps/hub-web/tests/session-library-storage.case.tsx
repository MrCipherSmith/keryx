import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import { resetClient } from "../src/api/client";
import { useDraftStore } from "../src/state/drafts";
import { libraryKeys } from "../src/features/session-library/api";
import { colleague, failure, fakeHub, mountLibrary, owner, session } from "./session-library-support";

// Values that exist only in the seeded session, so finding one of them anywhere outside memory is a leak.
const marks = {
  id: "s-marked-7c1e",
  title: "Marked title 5b2f",
  line: "marked line text 9d40",
  argument: "marked-argument-3a11",
  machine: "marked-machine-e6c8",
  ownerLabel: "marked-owner@example.test",
};
const marked = session(marks.id, {
  title: marks.title,
  ownerLabel: marks.ownerLabel,
  origin: { installationId: "install-1", localSessionId: "local-1", machineLabel: marks.machine, projectPath: "/work/project" },
});
const leaks = (text: string) => Object.values(marks).filter((mark) => text.includes(mark));

let indexedOpen: ReturnType<typeof vi.fn>;
let cachesOpen: ReturnType<typeof vi.fn>;
let cachePut: ReturnType<typeof vi.fn>;

beforeEach(async () => {
  resetClient();
  localStorage.clear();
  sessionStorage.clear();
  await act(() => i18n.changeLanguage("en"));
  // jsdom has neither store. A stub that records every use shows whether the page reached for one.
  indexedOpen = vi.fn(() => ({}));
  cachePut = vi.fn(async () => undefined);
  cachesOpen = vi.fn(async () => ({ put: cachePut, add: cachePut, addAll: cachePut }));
  vi.stubGlobal("indexedDB", { open: indexedOpen });
  vi.stubGlobal("caches", { open: cachesOpen });
});
afterEach(() => vi.unstubAllGlobals());

test("listing, opening, changing visibility and deleting write nothing of the session to any browser store", async () => {
  const setItem = vi.spyOn(Storage.prototype, "setItem");
  const hub = fakeHub({
    sessions: [marked, session("s-other", { title: "Other session" })],
    lines: {
      [marks.id]: [
        { role: "user", content: marks.line },
        { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: marks.argument }] },
      ],
    },
  });
  mountLibrary(owner);

  fireEvent.click(await screen.findByRole("button", { name: marks.title }));
  expect(await screen.findByText(marks.line)).toBeInTheDocument();

  const group = await screen.findByRole("group", { name: "Who can read this session" });
  fireEvent.click(within(group).getByRole("button", { name: "Project" }));
  fireEvent.click(screen.getByRole("button", { name: "Share with the project" }));
  await waitFor(() => expect(within(group).getByRole("button", { name: "Project" })).toHaveAttribute("aria-pressed", "true"));

  fireEvent.click(screen.getByRole("button", { name: "Delete from the Hub" }));
  fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
  await screen.findByRole("button", { name: "Other session" });
  await waitFor(() => expect(screen.queryByRole("button", { name: marks.title })).not.toBeInTheDocument());

  // The four steps really happened against the Hub routes.
  expect(hub.count("GET", /synced-sessions\?/)).toBeGreaterThan(0);
  expect(hub.count("GET", /\/archive\?/)).toBe(1);
  expect(hub.count("POST", /\/visibility$/)).toBe(1);
  expect(hub.count("DELETE", /./)).toBe(1);

  expect(leaks(JSON.stringify(setItem.mock.calls))).toEqual([]);
  expect(leaks(JSON.stringify({ ...localStorage }))).toEqual([]);
  expect(leaks(JSON.stringify({ ...sessionStorage }))).toEqual([]);
  expect(Object.keys({ ...sessionStorage })).toEqual([]);
  expect(Object.keys({ ...localStorage }).filter((key) => key !== "keryx.hub.locale")).toEqual([]);
  expect(indexedOpen).not.toHaveBeenCalled();
  expect(cachesOpen).not.toHaveBeenCalled();
  expect(cachePut).not.toHaveBeenCalled();
  expect(leaks(JSON.stringify(useDraftStore.getState().drafts))).toEqual([]);
});

test("a failed load uses no store either, and the address holds nothing of the session but its id", async () => {
  const setItem = vi.spyOn(Storage.prototype, "setItem");
  const hub = fakeHub({ sessions: [marked] });
  hub.intercept = (call) => (call.url.includes("/archive") ? failure("internal-error", 500) : undefined);
  const page = mountLibrary(owner);
  fireEvent.click(await screen.findByRole("button", { name: marks.title }));
  await screen.findByText(/The transcript could not be loaded/);
  expect(page.location()).toEqual({ projectId: "p1", tab: "library", syncedSessionId: marks.id });
  expect(leaks(JSON.stringify(setItem.mock.calls))).toEqual([]);
  expect(indexedOpen).not.toHaveBeenCalled();
  expect(cachesOpen).not.toHaveBeenCalled();
});

test("after the Hub answers 404 for an open session, nothing of it is kept: not on the page, not in the query cache, not in a browser store", async () => {
  const setItem = vi.spyOn(Storage.prototype, "setItem");
  const hub = fakeHub({
    sessions: [{ ...marked, visibility: "project" }, session("s-other", { title: "Other session" })],
    lines: {
      [marks.id]: [
        { role: "user", content: marks.line },
        { role: "assistant", content: "", toolCalls: [{ id: "c1", name: "read_file", arguments: marks.argument }] },
      ],
    },
  });
  // A reader who is not the owner: the session is theirs to read only while it is shared with the project.
  const page = mountLibrary(colleague);
  fireEvent.click(await screen.findByRole("button", { name: marks.title }));
  expect(await screen.findByText(marks.line)).toBeInTheDocument();
  const data = () => JSON.stringify(page.client.getQueryCache().getAll().map((query) => query.state.data));
  // Before the refusal the cache does hold it, so the empty result below is the removal and not a blind check.
  expect(leaks(data()).sort()).toEqual(Object.values(marks).sort());

  // The owner makes it private again; the next read of it is refused as not found.
  hub.sessions = hub.sessions.filter((item) => item.id !== marks.id);
  hub.intercept = (call) => (/synced-sessions\?/.test(call.url) ? new Promise<Response>(() => undefined) : undefined);
  await act(() => page.client.invalidateQueries({ queryKey: libraryKeys.session(1, "p1", marks.id) }));
  expect(await screen.findByText(/This session was not found or is not shared with you\./)).toBeInTheDocument();

  expect(page.client.getQueryData(libraryKeys.session(1, "p1", marks.id))).toBeUndefined();
  expect(page.client.getQueryData(libraryKeys.archive(1, "p1", marks.id))).toBeUndefined();
  const list = page.client.getQueryData<{ pages: { sessions: { id: string }[] }[] }>(libraryKeys.list(1, "p1"));
  expect(list?.pages.flatMap((item) => item.sessions).map((item) => item.id)).toEqual(["s-other"]);
  expect(leaks(data())).toEqual([]);
  expect(leaks(document.body.textContent ?? "")).toEqual([]);
  expect(leaks(JSON.stringify(setItem.mock.calls))).toEqual([]);
  expect(leaks(JSON.stringify({ ...localStorage }))).toEqual([]);
  expect(Object.keys({ ...sessionStorage })).toEqual([]);
  expect(indexedOpen).not.toHaveBeenCalled();
  expect(cachesOpen).not.toHaveBeenCalled();
});

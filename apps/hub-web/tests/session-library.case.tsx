import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import { App, queryClient } from "../src/app/App";
import { navigate } from "../src/app/navigation";
import { parseCssRules, selectorAlternatives } from "./css-rules";
import libraryEn from "../src/i18n/library.en";
import libraryRu from "../src/i18n/library.ru";
import { formatDate } from "../src/i18n/format";
import { resetClient } from "../src/api/client";
import { libraryKeys } from "../src/features/session-library/api";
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
  shared,
} from "./session-library-support";

const mine = session("s-mine", { title: "Refactor the parser" });
const theirs = session("s-theirs", {
  title: "Release notes",
  ownerId: colleague.id,
  ownerLabel: colleague.email,
  visibility: "project",
  origin: { installationId: "install-2", localSessionId: "local-2", machineLabel: "build-box", projectPath: "/srv/project" },
  git: { remote: "origin", branch: "release/1.2", head: "fedcba9876543210", dirty: false },
  syncedAt: "2026-12-02T08:15:00.000Z",
});
const row = (id: string) => screen.getByTestId("synced-session-" + id);
const announcer = () => screen.getByTestId("session-library-announcer");

beforeEach(async () => {
  resetClient();
  localStorage.clear();
  await act(() => i18n.changeLanguage("en"));
});
afterEach(restoreConnection);

describe("session library: the list", () => {
  test("shows exactly the sessions the Hub lists, each with title, owner, visibility, machine, synced time and git state", async () => {
    const hub = fakeHub({ sessions: [theirs, mine, session("s-untitled", { title: "" })] });
    mountLibrary(owner);
    expect(await screen.findByRole("heading", { level: 1, name: "Session library" })).toBeInTheDocument();
    await screen.findByRole("button", { name: "Refactor the parser" });
    expect(screen.getAllByTestId(/^synced-session-/).map((item) => item.dataset.testid)).toEqual([
      "synced-session-s-theirs",
      "synced-session-s-mine",
      "synced-session-s-untitled",
    ]);
    const other = within(row("s-theirs"));
    expect(other.getByRole("button", { name: "Release notes" })).toBeInTheDocument();
    expect(other.getByText("Owner: colleague@example.test")).toBeInTheDocument();
    expect(other.getByText("Shared with the project")).toBeInTheDocument();
    expect(other.getByText("Machine: build-box")).toBeInTheDocument();
    expect(other.getByText("Synced " + formatDate(theirs.syncedAt, "en"))).toBeInTheDocument();
    expect(other.getByText("release/1.2 @ fedcba9")).toBeInTheDocument();
    expect(other.queryByText("Yours")).not.toBeInTheDocument();
    const own = within(row("s-mine"));
    expect(own.getByText("Yours")).toBeInTheDocument();
    expect(own.getByText("Private")).toBeInTheDocument();
    expect(own.getByText("Owner: owner@example.test")).toBeInTheDocument();
    expect(within(row("s-untitled")).getByRole("button", { name: "Untitled session" })).toBeInTheDocument();
    expect(hub.calls).toEqual([{ method: "GET", url: "/hub/v1/projects/p1/synced-sessions?limit=50" }]);
  });

  test("states above the list who can read synced history", async () => {
    fakeHub({ sessions: [mine] });
    mountLibrary(owner);
    const statement = await screen.findByText(/stored on this Hub without application-level encryption/);
    expect(statement.textContent).toMatch(/private session can be read by its owner/);
    expect(statement.textContent).toMatch(/agents and shared tokens included/);
    expect(statement.textContent).toMatch(/whoever runs the Hub can read all of it/);
    const firstRow = await screen.findByTestId("synced-session-s-mine");
    expect(statement.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("loads further pages while the Hub reports more, appending below the rows already shown", async () => {
    const hub = fakeHub({ sessions: [session("a"), session("b"), session("c")], listPage: 2 });
    mountLibrary(owner);
    await screen.findByTestId("synced-session-b");
    expect(screen.queryByTestId("synced-session-c")).not.toBeInTheDocument();
    const gate = deferred();
    hub.intercept = (call) => (call.url.includes("cursor=") ? gate.promise : undefined);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    const busy = await screen.findByRole("button", { name: "Loading…" });
    expect(busy).toBeDisabled();
    expect(screen.getAllByTestId(/^synced-session-/)).toHaveLength(2);
    await act(async () => gate.release(reply({ sessions: [session("c")] })));
    await screen.findByTestId("synced-session-c");
    expect(screen.getAllByTestId(/^synced-session-/).map((item) => item.dataset.testid)).toEqual([
      "synced-session-a",
      "synced-session-b",
      "synced-session-c",
    ]);
    expect(hub.calls.map((call) => call.url)).toEqual([
      "/hub/v1/projects/p1/synced-sessions?limit=50",
      "/hub/v1/projects/p1/synced-sessions?limit=50&cursor=2",
    ]);
    expect(screen.queryByRole("button", { name: "Show more" })).not.toBeInTheDocument();
  });

  test("an empty list says so; a shared sign-in also learns that own sessions need a personal sign-in", async () => {
    fakeHub({ sessions: [] });
    const first = mountLibrary(owner);
    expect(await screen.findByText(libraryEn.empty)).toBeInTheDocument();
    expect(screen.queryByText(/need a per-person sign-in/)).not.toBeInTheDocument();
    first.view.unmount();
    mountLibrary(shared);
    expect(await screen.findByText(libraryEn.empty)).toBeInTheDocument();
    expect(screen.getByText(/Your own sessions need a per-person sign-in/)).toBeInTheDocument();
  });

  test("a shared sign-in sees the project sessions the Hub lists and the sentence about own sessions", async () => {
    fakeHub({ sessions: [theirs] });
    mountLibrary(shared);
    expect(await screen.findByRole("button", { name: "Release notes" })).toBeInTheDocument();
    expect(screen.getByText(/Your own sessions need a per-person sign-in/)).toBeInTheDocument();
    expect(screen.queryByText("Yours")).not.toBeInTheDocument();
  });

  test("a failed first load names the cause, stays until a retry succeeds, and retry re-fetches", async () => {
    const hub = fakeHub({ sessions: [mine] });
    hub.intercept = () => failure("hub-busy", 503);
    mountLibrary(owner);
    expect(await screen.findByText(/The sessions could not be loaded\..*\(hub-busy\)/)).toBeInTheDocument();
    expect(screen.queryByText(libraryEn.empty)).not.toBeInTheDocument();
    const gate = deferred();
    hub.intercept = () => gate.promise;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(hub.count("GET", /synced-sessions/)).toBe(2));
    expect(screen.getByText(/The sessions could not be loaded\..*\(hub-busy\)/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeDisabled();
    await act(async () => gate.release(failure("internal-error", 500)));
    expect(await screen.findByText(/The sessions could not be loaded\..*\(internal-error\)/)).toBeInTheDocument();
    hub.intercept = undefined;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: "Refactor the parser" })).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
    expect(hub.count("GET", /synced-sessions/)).toBe(3);
  });

  test("a failed re-read keeps the rows already shown beside the error", async () => {
    const hub = fakeHub({ sessions: [mine] });
    const page = mountLibrary(owner);
    await screen.findByRole("button", { name: "Refactor the parser" });
    hub.intercept = () => failure("hub-stopping", 503);
    await act(() => page.client.invalidateQueries());
    expect(await screen.findByText(/The sessions could not be loaded\..*\(hub-stopping\)/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refactor the parser" })).toBeInTheDocument();
    hub.intercept = undefined;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument());
    expect(screen.getByRole("button", { name: "Refactor the parser" })).toBeInTheDocument();
  });

  test("a failed next page keeps the loaded rows, shows the error beside the control, and retry asks the same cursor", async () => {
    const hub = fakeHub({ sessions: [session("a"), session("b"), session("c")], listPage: 2 });
    mountLibrary(owner);
    await screen.findByTestId("synced-session-b");
    hub.intercept = (call) => (call.url.includes("cursor=") ? failure("internal-error", 500) : undefined);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    const error = await screen.findByText(/More sessions could not be loaded\..*\(internal-error\)/);
    expect(screen.getAllByTestId(/^synced-session-/)).toHaveLength(2);
    const control = screen.getByRole("button", { name: "Show more" });
    expect(control).toBeEnabled();
    expect(error.parentElement).toContainElement(control);
    expect(screen.queryByText(/^The sessions could not be loaded/)).not.toBeInTheDocument();
    hub.intercept = undefined;
    fireEvent.click(control);
    await screen.findByTestId("synced-session-c");
    expect(screen.queryByText(/More sessions could not be loaded/)).not.toBeInTheDocument();
    expect(hub.calls.filter((call) => call.url.includes("cursor=")).map((call) => call.url)).toEqual([
      "/hub/v1/projects/p1/synced-sessions?limit=50&cursor=2",
      "/hub/v1/projects/p1/synced-sessions?limit=50&cursor=2",
    ]);
  });

  test("changing the project shows the new project's list, with no row and no late reply of the old one", async () => {
    const hub = fakeHub({
      sessions: [session("old-1", { title: "Old project session" }), session("new-1", { projectId: "p2", title: "New project session" })],
    });
    const page = mountLibrary(owner);
    await screen.findByRole("button", { name: "Old project session" });
    page.navigate({ projectId: "p2" });
    expect(await screen.findByRole("button", { name: "New project session" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Old project session" })).not.toBeInTheDocument();
    expect(hub.calls.map((call) => call.url)).toEqual([
      "/hub/v1/projects/p1/synced-sessions?limit=50",
      "/hub/v1/projects/p2/synced-sessions?limit=50",
    ]);
  });

  test("a reply or an error of the old project does not follow into the new one", async () => {
    const hub = fakeHub({ sessions: [session("new-1", { projectId: "p2", title: "New project session" })] });
    const gate = deferred();
    hub.intercept = (call) => (call.url.includes("/projects/p1/") ? gate.promise : undefined);
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const page = mountLibrary(owner);
    page.navigate({ projectId: "p2" });
    await screen.findByRole("button", { name: "New project session" });
    await act(async () => gate.release(failure("internal-error", 500)));
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^synced-session-/)).toHaveLength(1);
    expect(errors).not.toHaveBeenCalled();
  });

  test("a reply that lands after the page was left writes nothing to the screen and raises no error", async () => {
    const hub = fakeHub({ sessions: [mine] });
    const gate = deferred();
    hub.intercept = () => gate.promise;
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const page = mountLibrary(owner);
    await waitFor(() => expect(hub.count("GET", /synced-sessions\?/)).toBe(1));
    page.view.unmount();
    await act(async () => gate.release(reply({ sessions: [mine] })));
    expect(document.body.textContent).not.toContain("Refactor the parser");
    expect(errors).not.toHaveBeenCalled();
  });

  test("opening a row puts the session id into the location, and going back returns focus to that row", async () => {
    fakeHub({ sessions: [theirs, mine] });
    const page = mountLibrary(owner);
    fireEvent.click(await screen.findByRole("button", { name: "Refactor the parser" }));
    expect(page.location().syncedSessionId).toBe("s-mine");
    const title = await screen.findByRole("heading", { level: 1, name: "Refactor the parser" });
    await waitFor(() => expect(document.activeElement).toBe(title));
    fireEvent.click(screen.getByRole("button", { name: "Back to the session library" }));
    expect(page.location().syncedSessionId).toBeUndefined();
    const back = await screen.findByRole("button", { name: "Refactor the parser" });
    await waitFor(() => expect(document.activeElement).toBe(back));
  });

  test("leaving an open session through the location, as the browser's Back does, returns focus to that row too", async () => {
    fakeHub({ sessions: [theirs, mine] });
    const page = mountLibrary(owner);
    fireEvent.click(await screen.findByRole("button", { name: "Refactor the parser" }));
    await screen.findByRole("heading", { level: 1, name: "Refactor the parser" });
    page.navigate({ syncedSessionId: undefined });
    const back = await screen.findByRole("button", { name: "Refactor the parser" });
    await waitFor(() => expect(document.activeElement).toBe(back));
  });

  test("going back from a session whose row is not loaded takes focus nowhere when that row arrives later", async () => {
    fakeHub({ sessions: [session("a"), session("b"), session("c"), session("d"), session("e")], listPage: 2 });
    mountLibrary(owner, { syncedSessionId: "c" });
    await screen.findByRole("heading", { level: 1, name: "Session c" });
    fireEvent.click(screen.getByRole("button", { name: "Back to the session library" }));
    await screen.findByTestId("synced-session-b");
    expect(screen.queryByTestId("synced-session-c")).not.toBeInTheDocument();
    const more = screen.getByRole("button", { name: "Show more" });
    // A real click focuses the button; jsdom's synthetic one does not.
    more.focus();
    fireEvent.click(more);
    const late = within(await screen.findByTestId("synced-session-c")).getByRole("button", { name: "Session c" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Show more" })).toBeEnabled());
    expect(document.activeElement).not.toBe(late);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Show more" }));
  });

  test("going back before the list has loaded focuses the row once the first page brings it", async () => {
    const hub = fakeHub({ sessions: [theirs, mine] });
    const gate = deferred();
    hub.intercept = (call) => (/synced-sessions\?/.test(call.url) ? gate.promise : undefined);
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("heading", { level: 1, name: "Refactor the parser" });
    fireEvent.click(screen.getByRole("button", { name: "Back to the session library" }));
    await waitFor(() => expect(hub.count("GET", /synced-sessions\?/)).toBe(1));
    hub.intercept = undefined;
    await act(async () => gate.release(hub.answer(hub.calls.at(-1)!)));
    const back = await screen.findByRole("button", { name: "Refactor the parser" });
    await waitFor(() => expect(document.activeElement).toBe(back));
  });

  test("a first page that lands after the person moved elsewhere does not take focus from there", async () => {
    const hub = fakeHub({ sessions: [theirs, mine] });
    const gate = deferred();
    hub.intercept = (call) => (/synced-sessions\?/.test(call.url) ? gate.promise : undefined);
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    try {
      mountLibrary(owner, { syncedSessionId: "s-mine" });
      await screen.findByRole("heading", { level: 1, name: "Refactor the parser" });
      fireEvent.click(screen.getByRole("button", { name: "Back to the session library" }));
      await waitFor(() => expect(hub.count("GET", /synced-sessions\?/)).toBe(1));
      // While the list is still loading, the person moves to a control outside the library.
      elsewhere.focus();
      hub.intercept = undefined;
      await act(async () => gate.release(hub.answer(hub.calls.at(-1)!)));
      await screen.findByRole("button", { name: "Refactor the parser" });
      // The row is rendered; flush the effects and microtasks that would move focus, without a delay.
      await act(async () => undefined);
      await act(async () => undefined);
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      elsewhere.remove();
    }
  });

  test("an open session is headed by its title from the list while its own read is still out", async () => {
    const hub = fakeHub({ sessions: [theirs, mine] });
    mountLibrary(owner);
    const rowButton = await screen.findByRole("button", { name: "Refactor the parser" });
    hub.intercept = (call) => (/synced-sessions\/s-mine$/.test(call.url) ? new Promise<Response>(() => undefined) : undefined);
    fireEvent.click(rowButton);
    const heading = await screen.findByRole("heading", { level: 1 });
    expect(heading).toHaveTextContent("Refactor the parser");
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  test("a row repeated on a later page does not give the list a duplicate key: one row per session, where it first appeared", async () => {
    const hub = fakeHub({ sessions: [session("a"), session("b")], listPage: 2 });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    hub.intercept = (call) => {
      if (call.url.includes("cursor=")) return reply({ sessions: [session("b"), session("c")] });
      return reply({ sessions: [session("a"), session("b")], nextCursor: "next" });
    };
    mountLibrary(owner);
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }));
    await screen.findByTestId("synced-session-c");
    expect(screen.getAllByTestId(/^synced-session-/).map((item) => item.dataset.testid)).toEqual([
      "synced-session-a",
      "synced-session-b",
      "synced-session-c",
    ]);
    expect(errors).not.toHaveBeenCalled();
  });

  test("the page renders in Russian when that is the language", async () => {
    fakeHub({ sessions: [] });
    await act(() => i18n.changeLanguage("ru"));
    mountLibrary(owner);
    expect(await screen.findByRole("heading", { level: 1, name: "Библиотека сессий" })).toBeInTheDocument();
  });
});

describe("session library: owner controls", () => {
  const group = () => screen.getByRole("group", { name: "Who can read this session" });
  const pressed = (name: string) => within(group()).getByRole("button", { name }).getAttribute("aria-pressed");

  test("only the owner is offered the visibility control and delete", async () => {
    fakeHub({ sessions: [theirs, mine] });
    const own = mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("heading", { level: 1, name: "Refactor the parser" });
    expect(await screen.findByRole("group", { name: "Who can read this session" })).toBeInTheDocument();
    // The question the two buttons answer is on the page, and it is what names the group.
    const label = screen.getByText("Who can read this session");
    expect(label.id).not.toBe("");
    expect(group()).toHaveAttribute("aria-labelledby", label.id);
    expect(group()).not.toHaveAttribute("aria-label");
    expect(group().parentElement).toContainElement(label);
    expect(screen.getByRole("button", { name: "Delete from the Hub" })).toBeInTheDocument();
    own.view.unmount();

    const other = mountLibrary(owner, { syncedSessionId: "s-theirs" });
    await screen.findByRole("heading", { level: 1, name: "Release notes" });
    await screen.findByText("Shared with the project");
    expect(screen.queryByRole("group", { name: "Who can read this session" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Only me|^Project$/ })).not.toBeInTheDocument();
    other.view.unmount();

    mountLibrary(shared, { syncedSessionId: "s-theirs" });
    await screen.findByText("Shared with the project");
    expect(screen.queryByRole("group", { name: "Who can read this session" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete/ })).not.toBeInTheDocument();
  });

  test("the controls are absent while the session is loading", async () => {
    const hub = fakeHub({ sessions: [mine] });
    const gate = deferred();
    hub.intercept = (call) => (/synced-sessions\/s-mine$/.test(call.url) ? gate.promise : undefined);
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await waitFor(() => expect(hub.count("GET", /synced-sessions\/s-mine$/)).toBe(1));
    expect(screen.queryByRole("group", { name: "Who can read this session" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete/ })).not.toBeInTheDocument();
    await act(async () => gate.release(reply({ session: mine })));
    expect(await screen.findByRole("group", { name: "Who can read this session" })).toBeInTheDocument();
  });

  test("sharing with the project asks in place, names who will read, and shows the new value here and in the list", async () => {
    const hub = fakeHub({ sessions: [mine] });
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    expect(pressed("Only me")).toBe("true");
    fireEvent.click(within(group()).getByRole("button", { name: "Project" }));
    const confirm = screen.getByRole("group", { name: /Share “Refactor the parser” with the project\?/ });
    expect(confirm.textContent).toMatch(/Everyone with access to this project will be able to read it, agents and shared tokens included/);
    expect(document.activeElement).toBe(within(confirm).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(hub.count("POST", /visibility/)).toBe(0);
    expect(document.activeElement).toBe(within(group()).getByRole("button", { name: "Project" }));

    fireEvent.click(within(group()).getByRole("button", { name: "Project" }));
    const gate = deferred();
    hub.intercept = (call) => (call.method === "POST" ? gate.promise : undefined);
    fireEvent.click(screen.getByRole("button", { name: "Share with the project" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled());
    expect(within(group()).getByRole("button", { name: "Only me" })).toBeDisabled();
    expect(pressed("Only me")).toBe("true");
    hub.intercept = undefined;
    await act(async () => gate.release(hub.answer(hub.calls.at(-1)!)));
    await waitFor(() => expect(pressed("Project")).toBe("true"));
    expect(pressed("Only me")).toBe("false");
    expect(hub.calls.find((call) => call.method === "POST")).toEqual({
      method: "POST",
      url: "/hub/v1/projects/p1/synced-sessions/s-mine/visibility",
      body: { visibility: "project" },
    });
    expect(screen.getByTestId("synced-session-announcer").textContent).toBe("“Refactor the parser” is now shared with the project.");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByText("Shared with the project").length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole("button", { name: "Back to the session library" }));
    expect(await within(await screen.findByTestId("synced-session-s-mine")).findByText("Shared with the project")).toBeInTheDocument();
  });

  test("moving back to only me is immediate", async () => {
    const hub = fakeHub({ sessions: [session("s-mine", { title: "Refactor the parser", visibility: "project" })] });
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    expect(pressed("Project")).toBe("true");
    fireEvent.click(within(group()).getByRole("button", { name: "Only me" }));
    expect(screen.queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
    await waitFor(() => expect(pressed("Only me")).toBe("true"));
    expect(hub.calls.find((call) => call.method === "POST")?.body).toEqual({ visibility: "private" });
    expect(screen.getByTestId("synced-session-announcer").textContent).toBe("Only you can read “Refactor the parser” now.");
  });

  test("choosing the value the session already has sends nothing", async () => {
    const hub = fakeHub({ sessions: [mine] });
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    fireEvent.click(within(group()).getByRole("button", { name: "Only me" }));
    await act(async () => undefined);
    expect(hub.count("POST", /visibility/)).toBe(0);
  });

  const projectVisible = () => session("s-mine", { title: "Refactor the parser", visibility: "project" });
  /** Presses "Only me" as a person does: a real click focuses the button; jsdom's synthetic one does not. */
  const pressOnlyMe = () => {
    within(group()).getByRole("button", { name: "Only me" }).focus();
    fireEvent.click(within(group()).getByRole("button", { name: "Only me" }));
  };
  const sessionRead = /synced-sessions\/s-mine$/;

  test("a visibility change refused with not-owner keeps the old value and shows its own message beside the control", async () => {
    const hub = fakeHub({ sessions: [projectVisible()] });
    hub.intercept = (call) => (call.method === "POST" ? failure("not-owner", 403) : undefined);
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    pressOnlyMe();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/^The visibility could not be changed\./);
    expect(alert.textContent).toMatch(/Only the owner of a session can change it\. \(not-owner\)/);
    expect(alert.textContent).not.toMatch(/did not confirm/);
    expect(group().parentElement).toContainElement(alert);
    expect(pressed("Project")).toBe("true");
    expect(within(group()).getByRole("button", { name: "Only me" })).toBeEnabled();
    expect(screen.getByTestId("synced-session-announcer").textContent).toBe("");
    await waitFor(() =>
      expect(document.activeElement).toBe(within(group()).getByRole("button", { name: "Only me" })),
    );
  });

  test("a visibility change refused because access to the project ended keeps what is shown, with the refusal beside the control and on the re-read", async () => {
    const hub = fakeHub({ sessions: [projectVisible()] });
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    hub.refusal = { code: "project-scope-denied", status: 403 };
    pressOnlyMe();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/^The visibility could not be changed\..*does not cover this project\. \(project-scope-denied\)/);
    expect(alert.textContent).not.toMatch(/did not confirm/);
    expect(await screen.findByText(/The session could not be loaded\..*\(project-scope-denied\)/)).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Refactor the parser" })).toBeInTheDocument();
    expect(pressed("Project")).toBe("true");
    expect(within(group()).getByRole("button", { name: "Only me" })).toBeEnabled();
    expect(hub.sessions[0]!.visibility).toBe("project");
  });

  test("a visibility change on a session deleted meanwhile says so beside the control, and the re-read shows the deleted state with no control", async () => {
    const hub = fakeHub({ sessions: [projectVisible()] });
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    // The Hub's retention rule removes the session while the page is open.
    hub.sessions = [];
    hub.tombstones = [{ id: "s-mine", projectId: "p1", ownerId: owner.id, deleted: true, deletedAt: "2026-12-06T07:00:00.000Z", deletedBy: "retention" }];
    const gate = deferred();
    hub.intercept = (call) => (call.method === "GET" && sessionRead.test(call.url) ? gate.promise : undefined);
    pressOnlyMe();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/^The visibility could not be changed\..*was deleted from the Hub\. \(session-deleted\)/);
    expect(alert.textContent).not.toMatch(/did not confirm/);
    hub.intercept = undefined;
    await act(async () => gate.release(hub.answer(hub.calls.filter((call) => sessionRead.test(call.url)).at(-1)!)));
    expect(await screen.findByText(/^The Hub's retention rule deleted this session on /)).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Who can read this session" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete|Only me|^Project$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Transcript" })).not.toBeInTheDocument();
  });

  test("a visibility change on a session the Hub no longer has says so beside the control, and the re-read leaves nothing of the session on the page", async () => {
    const hub = fakeHub({ sessions: [projectVisible()], lines: { "s-mine": [{ role: "user", content: "A stored line" }] } });
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    await screen.findByText("A stored line");
    hub.sessions = [];
    const gate = deferred();
    hub.intercept = (call) => (call.method === "GET" && sessionRead.test(call.url) ? gate.promise : undefined);
    pressOnlyMe();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/^The visibility could not be changed\..*not found or is not shared with you\. \(not-found\)/);
    expect(alert.textContent).not.toMatch(/did not confirm/);
    hub.intercept = undefined;
    await act(async () => gate.release(hub.answer(hub.calls.filter((call) => sessionRead.test(call.url)).at(-1)!)));
    // Anchored: the alert beside the control quotes the same sentence, and it leaves with the controls.
    expect(await screen.findByText(/^This session was not found or is not shared with you\./)).toBeInTheDocument();
    expect(screen.queryByText(/The visibility could not be changed/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Refactor the parser" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Owner: /)).not.toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Who can read this session" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete|Only me|^Project$/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Transcript" })).not.toBeInTheDocument();
    expect(screen.queryByText("A stored line")).not.toBeInTheDocument();
  });

  test("a visibility change the Hub failed to answer (5xx) says the result is unknown", async () => {
    const hub = fakeHub({ sessions: [projectVisible()] });
    hub.intercept = (call) => (call.method === "POST" ? failure("internal-error", 500) : undefined);
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    pressOnlyMe();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/^The visibility could not be changed\..*\(internal-error\)/);
    expect(alert.textContent).toMatch(/did not confirm the request, so the result is unknown/);
    expect(pressed("Project")).toBe("true");
  });

  test("a confirmed visibility change is not undone by an older re-read that answers after it", async () => {
    const hub = fakeHub({ sessions: [projectVisible()] });
    const page = mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    const before = hub.sessions[0]!;
    const reads = hub.count("GET", sessionRead);
    const held = deferred();
    let lost = false;
    hub.intercept = (call) => {
      if (call.method === "POST" && !lost) {
        lost = true;
        throw new TypeError("network down");
      }
      return call.method === "GET" && sessionRead.test(call.url) ? held.promise : undefined;
    };
    // The first change is lost in transit; its re-read is sent and stays unanswered.
    pressOnlyMe();
    await screen.findByRole("alert");
    await waitFor(() => expect(hub.count("GET", sessionRead)).toBe(reads + 1));
    // The second change is confirmed by the Hub.
    pressOnlyMe();
    await waitFor(() => expect(pressed("Only me")).toBe("true"));
    expect(hub.sessions[0]!.visibility).toBe("private");
    // The held read now answers with what the Hub had before the confirmed change.
    const late = reply({ session: before });
    const body = vi.spyOn(late, "json");
    await act(async () => held.release(late));
    // The late answer was read to its end and no read of the session is left running: whatever it could write, it wrote.
    await waitFor(() => expect(body).toHaveBeenCalled());
    await act(async () => void (await body.mock.results[0]!.value));
    await waitFor(() => expect(page.client.isFetching({ queryKey: libraryKeys.session(1, "p1", "s-mine") })).toBe(0));
    expect(pressed("Only me")).toBe("true");
    expect(pressed("Project")).toBe("false");
    expect(screen.getByText("Private")).toBeInTheDocument();
  });

  test("a confirmation that lands after the person moved to another control does not pull focus back", async () => {
    const hub = fakeHub({ sessions: [projectVisible()] });
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    const gate = deferred();
    hub.intercept = (call) => (call.method === "POST" ? gate.promise : undefined);
    pressOnlyMe();
    await waitFor(() => expect(hub.count("POST", /visibility/)).toBe(1));
    const elsewhere = screen.getByRole("button", { name: "Back to the session library" });
    elsewhere.focus();
    hub.intercept = undefined;
    await act(async () => gate.release(hub.answer(hub.calls.find((call) => call.method === "POST")!)));
    await waitFor(() => expect(pressed("Only me")).toBe("true"));
    expect(screen.getByTestId("synced-session-announcer").textContent).toBe("Only you can read “Refactor the parser” now.");
    expect(document.activeElement).toBe(elsewhere);
  });

  test("a visibility reply lost in transit releases the control, says the result is unknown and re-reads the session", async () => {
    const hub = fakeHub({ sessions: [session("s-mine", { title: "Refactor the parser", visibility: "project" })] });
    hub.intercept = (call) => {
      if (call.method === "POST") throw new TypeError("network down");
      return undefined;
    };
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    const reads = hub.count("GET", /synced-sessions\/s-mine$/);
    fireEvent.click(within(group()).getByRole("button", { name: "Only me" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/The visibility could not be changed\..*\(network-error\)/);
    expect(alert.textContent).toMatch(/did not confirm the request, so the result is unknown/);
    await waitFor(() => expect(hub.count("GET", /synced-sessions\/s-mine$/)).toBe(reads + 1));
    expect(pressed("Project")).toBe("true");
    expect(within(group()).getByRole("button", { name: "Only me" })).toBeEnabled();
    expect(within(group()).getByRole("button", { name: "Project" })).toBeEnabled();
  });

  test("a lost visibility reply that the Hub had applied is settled by the re-read: the new value shows and the error leaves", async () => {
    const hub = fakeHub({ sessions: [session("s-mine", { title: "Refactor the parser", visibility: "project" })] });
    hub.intercept = (call) => {
      if (call.method !== "POST") return undefined;
      hub.answer(call);
      throw new TypeError("network down");
    };
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    await screen.findByRole("group", { name: "Who can read this session" });
    fireEvent.click(within(group()).getByRole("button", { name: "Only me" }));
    await waitFor(() => expect(pressed("Only me")).toBe("true"));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.getByTestId("synced-session-announcer").textContent).toBe("Only you can read “Refactor the parser” now.");
  });

  test("delete asks in place, says what it does, then returns to a list without the row and announces it", async () => {
    const hub = fakeHub({ sessions: [theirs, mine] });
    const page = mountLibrary(owner);
    fireEvent.click(await screen.findByRole("button", { name: "Refactor the parser" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete from the Hub" }));
    const confirm = screen.getByRole("group", { name: /Delete “Refactor the parser” from the Hub\?/ });
    expect(confirm.textContent).toMatch(/The Hub copy is removed, the session on your machine stays, sync stops for it, and this cannot be undone/);
    expect(document.activeElement).toBe(within(confirm).getByRole("button", { name: "Cancel" }));
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(hub.count("DELETE", /./)).toBe(0);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Delete from the Hub" }));

    fireEvent.click(screen.getByRole("button", { name: "Delete from the Hub" }));
    const gate = deferred();
    hub.intercept = (call) => (call.method === "DELETE" ? gate.promise : undefined);
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Deleting…" })).toBeDisabled());
    expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
    hub.intercept = undefined;
    await act(async () => gate.release(hub.answer(hub.calls.at(-1)!)));
    await waitFor(() => expect(page.location().syncedSessionId).toBeUndefined());
    expect(hub.calls.find((call) => call.method === "DELETE")).toEqual({
      method: "DELETE",
      url: "/hub/v1/projects/p1/synced-sessions/s-mine",
    });
    await screen.findByRole("button", { name: "Release notes" });
    expect(screen.queryByTestId("synced-session-s-mine")).not.toBeInTheDocument();
    expect(announcer().textContent).toBe("“Refactor the parser” was deleted from the Hub.");
    expect(announcer()).toHaveAttribute("role", "status");
    await waitFor(() => expect(document.activeElement).toBe(announcer()));
    expect(JSON.stringify(page.client.getQueryCache().getAll().map((query) => query.state.data))).not.toContain("Refactor the parser");
  });

  for (const [code, status, message] of [
    ["not-owner", 403, /Only the owner of a session can change it\. \(not-owner\)/],
    ["agent-read-only", 403, /read-only\. \(agent-read-only\)/],
    ["hub-busy", 503, /The Hub is busy\. Try again in a moment\. \(hub-busy\)/],
  ] as const)
    test(`a delete refused with ${code} stays on the session with the error beside the control`, async () => {
      const hub = fakeHub({ sessions: [mine], lines: { "s-mine": [{ role: "user", content: "Keep this line" }] } });
      hub.intercept = (call) => (call.method === "DELETE" ? failure(code, status) : undefined);
      const page = mountLibrary(owner, { syncedSessionId: "s-mine" });
      fireEvent.click(await screen.findByRole("button", { name: "Delete from the Hub" }));
      fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toMatch(/^The session could not be deleted\./);
      expect(alert.textContent).toMatch(message);
      // Only a reply the Hub did not definitely refuse leaves the result unknown.
      expect(/did not confirm the request, so the result is unknown/.test(alert.textContent ?? "")).toBe(status >= 500);
      expect(page.location().syncedSessionId).toBe("s-mine");
      expect(screen.getByRole("heading", { level: 1, name: "Refactor the parser" })).toBeInTheDocument();
      expect(await screen.findByText("Keep this line")).toBeInTheDocument();
      const again = screen.getByRole("button", { name: "Delete from the Hub" });
      expect(again).toBeEnabled();
      expect(again.parentElement?.parentElement).toContainElement(alert);
      await waitFor(() => expect(document.activeElement).toBe(again));
    });

  test("a delete reply lost in transit releases the control, says the result is unknown, and re-reads the session and the list", async () => {
    const hub = fakeHub({ sessions: [theirs, mine] });
    hub.intercept = (call) => {
      if (call.method === "DELETE") throw new TypeError("network down");
      return undefined;
    };
    const page = mountLibrary(owner);
    fireEvent.click(await screen.findByRole("button", { name: "Refactor the parser" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete from the Hub" }));
    const reads = hub.count("GET", /synced-sessions\/s-mine$/);
    const lists = hub.count("GET", /synced-sessions\?/);
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/The session could not be deleted\..*\(network-error\)/);
    expect(alert.textContent).toMatch(/did not confirm the request, so the result is unknown/);
    await waitFor(() => expect(hub.count("GET", /synced-sessions\/s-mine$/)).toBe(reads + 1));
    await waitFor(() => expect(hub.count("GET", /synced-sessions\?/)).toBe(lists + 1));
    expect(page.location().syncedSessionId).toBe("s-mine");
    expect(screen.getByRole("button", { name: "Delete from the Hub" })).toBeEnabled();
  });

  test("a lost delete reply that the Hub had applied is settled by the re-read: the session shows as deleted and leaves the list", async () => {
    const hub = fakeHub({ sessions: [theirs, mine] });
    hub.intercept = (call) => {
      if (call.method !== "DELETE") return undefined;
      hub.answer(call);
      throw new TypeError("network down");
    };
    mountLibrary(owner);
    fireEvent.click(await screen.findByRole("button", { name: "Refactor the parser" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete from the Hub" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(await screen.findByText(/You deleted this session from the Hub on /)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Delete/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to the session library" }));
    await screen.findByRole("button", { name: "Release notes" });
    await waitFor(() => expect(screen.queryByTestId("synced-session-s-mine")).not.toBeInTheDocument());
  });

  test("a delete answered after the person went back still removes the row and takes them nowhere", async () => {
    const hub = fakeHub({ sessions: [theirs, mine] });
    const gate = deferred();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const page = mountLibrary(owner);
    fireEvent.click(await screen.findByRole("button", { name: "Refactor the parser" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete from the Hub" }));
    hub.intercept = (call) => (call.method === "DELETE" ? gate.promise : undefined);
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(hub.count("DELETE", /./)).toBe(1));
    page.navigate({ syncedSessionId: "s-theirs" });
    await screen.findByRole("heading", { level: 1, name: "Release notes" });
    hub.intercept = undefined;
    await act(async () => gate.release(hub.answer(hub.calls.find((call) => call.method === "DELETE")!)));
    expect(page.location().syncedSessionId).toBe("s-theirs");
    expect(screen.getByRole("heading", { level: 1, name: "Release notes" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to the session library" }));
    await screen.findByRole("button", { name: "Release notes" });
    await waitFor(() => expect(screen.queryByTestId("synced-session-s-mine")).not.toBeInTheDocument());
    expect(errors).not.toHaveBeenCalled();
  });

  test("the list shows a change and a delete at once, before its own re-read has answered", async () => {
    const hub = fakeHub({ sessions: [theirs, mine, session("s-second", { title: "Second of mine" })] });
    mountLibrary(owner);
    fireEvent.click(await screen.findByRole("button", { name: "Refactor the parser" }));
    const group = await screen.findByRole("group", { name: "Who can read this session" });
    const lists = hub.count("GET", /synced-sessions\?/);
    // From here every list read hangs: what the list shows can only come from the replies of the two actions.
    hub.intercept = (call) => (call.method === "GET" && /synced-sessions\?/.test(call.url) ? new Promise<Response>(() => undefined) : undefined);
    fireEvent.click(within(group).getByRole("button", { name: "Project" }));
    fireEvent.click(screen.getByRole("button", { name: "Share with the project" }));
    await waitFor(() => expect(within(group).getByRole("button", { name: "Project" })).toHaveAttribute("aria-pressed", "true"));
    fireEvent.click(screen.getByRole("button", { name: "Back to the session library" }));
    expect(within(await screen.findByTestId("synced-session-s-mine")).getByText("Shared with the project")).toBeInTheDocument();
    expect(hub.count("GET", /synced-sessions\?/)).toBeGreaterThan(lists);

    fireEvent.click(screen.getByRole("button", { name: "Second of mine" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete from the Hub" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await screen.findByRole("button", { name: "Refactor the parser" });
    expect(screen.queryByTestId("synced-session-s-second")).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/^synced-session-/)).toHaveLength(2);
  });

  test("session and project ids are encoded in every route", async () => {
    const odd = session("a/b c", { projectId: "p/1", title: "Odd id" });
    const hub = fakeHub({ sessions: [odd] });
    mountLibrary(owner, { projectId: "p/1", syncedSessionId: "a/b c" });
    fireEvent.click(await screen.findByRole("button", { name: "Delete from the Hub" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(hub.count("DELETE", /./)).toBe(1));
    expect(hub.calls.map((call) => call.method + " " + call.url)).toEqual(
      expect.arrayContaining([
        "GET /hub/v1/projects/p%2F1/synced-sessions/a%2Fb%20c",
        "GET /hub/v1/projects/p%2F1/synced-sessions/a%2Fb%20c/archive?fromSeq=0&limit=200",
        "DELETE /hub/v1/projects/p%2F1/synced-sessions/a%2Fb%20c",
      ]),
    );
  });
});

describe("session library: without a connection", () => {
  const listReads = /synced-sessions\?/;
  const sessionReads = /synced-sessions\/s-mine$/;
  const retry = () => screen.getByRole("button", { name: "Retry" });

  test("opened offline, the list shows the connection error with Retry; Retry fails again while offline and loads the list once online", async () => {
    const hub = fakeHub({ sessions: [theirs, mine] });
    mountLibrary(owner, { syncedSessionId: "s-theirs" });
    await screen.findByRole("heading", { level: 1, name: "Release notes" });
    const backOnline = goOffline(hub);
    fireEvent.click(screen.getByRole("button", { name: "Back to the session library" }));
    expect(
      await screen.findByText(/The sessions could not be loaded\. The Hub could not be reached\. Check the connection and try again\. \(network-error\)/),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Retry an unchanged operation/);
    expect(screen.queryAllByTestId(/^synced-session-/)).toHaveLength(0);
    expect(hub.count("GET", listReads)).toBe(1);

    fireEvent.click(retry());
    await waitFor(() => expect(hub.count("GET", listReads)).toBe(2));
    await waitFor(() => expect(retry()).toBeEnabled());
    expect(screen.getByText(/The sessions could not be loaded\..*\(network-error\)/)).toBeInTheDocument();

    backOnline();
    fireEvent.click(retry());
    expect(await screen.findByRole("button", { name: "Refactor the parser" })).toBeInTheDocument();
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
    expect(hub.count("GET", listReads)).toBe(3);
  });

  test("offline, a further list page fails beside its control with the loaded rows kept, and loads once online", async () => {
    const hub = fakeHub({ sessions: [session("a"), session("b"), session("c")], listPage: 2 });
    mountLibrary(owner);
    await screen.findByTestId("synced-session-b");
    const backOnline = goOffline(hub);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByText(/More sessions could not be loaded\..*\(network-error\)/)).toBeInTheDocument();
    expect(screen.getAllByTestId(/^synced-session-/)).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Show more" })).toBeEnabled();
    backOnline();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    await screen.findByTestId("synced-session-c");
    expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument();
  });

  test("a session opened offline shows the connection error with Retry; Retry fails again while offline and loads the session once online", async () => {
    const hub = fakeHub({ sessions: [mine] });
    mountLibrary(owner);
    const open = await screen.findByRole("button", { name: "Refactor the parser" });
    const backOnline = goOffline(hub);
    fireEvent.click(open);
    expect(await screen.findByText(/The session could not be loaded\..*\(network-error\)/)).toBeInTheDocument();
    expect(hub.count("GET", sessionReads)).toBe(1);

    fireEvent.click(retry());
    await waitFor(() => expect(hub.count("GET", sessionReads)).toBe(2));
    await waitFor(() => expect(retry()).toBeEnabled());
    expect(screen.getByText(/The session could not be loaded\..*\(network-error\)/)).toBeInTheDocument();

    backOnline();
    fireEvent.click(retry());
    expect(await screen.findByRole("heading", { level: 1, name: "Refactor the parser" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument());
  });

  test("a visibility change attempted offline ends as result unknown, with the re-read failing in sight and the control released", async () => {
    const hub = fakeHub({ sessions: [session("s-mine", { title: "Refactor the parser", visibility: "project" })] });
    mountLibrary(owner, { syncedSessionId: "s-mine" });
    const group = await screen.findByRole("group", { name: "Who can read this session" });
    const reads = hub.count("GET", sessionReads);
    goOffline(hub);
    fireEvent.click(within(group).getByRole("button", { name: "Only me" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/The visibility could not be changed\..*\(network-error\)/);
    expect(alert.textContent).toMatch(/did not confirm the request, so the result is unknown/);
    expect(await screen.findByText(/The session could not be loaded\..*\(network-error\)/)).toBeInTheDocument();
    expect(hub.count("GET", sessionReads)).toBe(reads + 1);
    expect(within(group).getByRole("button", { name: "Project" })).toHaveAttribute("aria-pressed", "true");
    expect(within(group).getByRole("button", { name: "Only me" })).toBeEnabled();
    await waitFor(() => expect(retry()).toBeEnabled());
  });

  test("a delete attempted offline ends as result unknown, with the re-read of the session and of the list failing and the control released", async () => {
    const hub = fakeHub({ sessions: [theirs, mine] });
    const page = mountLibrary(owner);
    fireEvent.click(await screen.findByRole("button", { name: "Refactor the parser" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete from the Hub" }));
    const reads = hub.count("GET", sessionReads);
    const lists = hub.count("GET", listReads);
    const backOnline = goOffline(hub);
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/The session could not be deleted\..*\(network-error\)/);
    expect(alert.textContent).toMatch(/did not confirm the request, so the result is unknown/);
    expect(await screen.findByText(/The session could not be loaded\..*\(network-error\)/)).toBeInTheDocument();
    expect(hub.count("GET", sessionReads)).toBe(reads + 1);
    await waitFor(() => expect(hub.count("GET", listReads)).toBe(lists + 1));
    expect(page.location().syncedSessionId).toBe("s-mine");
    expect(screen.getByRole("button", { name: "Delete from the Hub" })).toBeEnabled();

    backOnline();
    fireEvent.click(retry());
    await waitFor(() => expect(screen.queryByText(/could not be loaded/)).not.toBeInTheDocument());
    expect(screen.getByRole("heading", { level: 1, name: "Refactor the parser" })).toBeInTheDocument();
  });
});

describe("session library: texts", () => {
  function leaves(value: unknown, prefix = ""): Record<string, string> {
    if (typeof value === "string") return { [prefix]: value };
    if (typeof value !== "object" || value === null) throw new Error("Unsupported locale value at " + prefix);
    return Object.assign({}, ...Object.entries(value).map(([key, item]) => leaves(item, prefix ? prefix + "." + key : key)));
  }
  const variables = (text: string) => [...text.matchAll(/\{\{\s*([^}]+)\s*\}\}/g)].map((match) => match[1]!.trim()).sort();

  test("the library catalogs hold the same nonempty keys and interpolation variables in English and Russian", () => {
    const english = leaves(libraryEn);
    const russian = leaves(libraryRu);
    expect(Object.keys(english).sort()).toEqual(Object.keys(russian).sort());
    for (const [key, value] of Object.entries(english)) {
      expect(value.trim(), key).not.toBe("");
      expect(russian[key]?.trim(), key).not.toBe("");
      expect(variables(russian[key]!), key).toEqual(variables(value));
    }
  });

  test("both languages are registered under the library namespace", () => {
    expect(i18n.getResource("en", "library", "title")).toBe("Session library");
    expect(i18n.getResource("ru", "library", "title")).toBe("Библиотека сессий");
  });

  // The codes the library words itself. Any other code of these routes reads through the common catalog.
  test("each listed refusal of the read, visibility and delete routes has its own message in the library namespace", () => {
    for (const code of [
      "not-found",
      "session-deleted",
      "not-owner",
      "project-scope-denied",
      "invalid-request",
      "agent-read-only",
      "agent-scope-denied",
      "hub-busy",
      "hub-stopping",
      "internal-error",
      "network-error",
    ])
      expect(i18n.getResource("en", "library", "errors." + code), code).toEqual(expect.any(String));
  });

  test("a lost connection reads as a connection problem in both languages, not as an operation to reconcile", () => {
    expect((libraryEn.errors as Record<string, string>)["network-error"]).toBe("The Hub could not be reached. Check the connection and try again.");
    expect((libraryRu.errors as Record<string, string>)["network-error"]).toBe("Нет связи с Hub. Проверьте соединение и повторите попытку.");
  });
});


describe("session library: in the application shell", () => {
  test("the tab follows Sessions in the project navigation and opens the library of that project", async () => {
    queryClient.clear();
    const hub = fakeHub({ sessions: [mine] });
    const answer = hub.answer;
    hub.intercept = (call) => {
      if (call.url.endsWith("/hub/v1/session")) return reply({ principal: owner });
      if (call.url.endsWith("/hub/v1/projects"))
        return reply({ projects: [{ id: "p1", name: "Project one", description: "", version: 1, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" }] });
      return call.url.includes("/synced-sessions") ? answer(call) : failure("not-found", 404);
    };
    navigate({ projectId: "p1", tab: "sessions" }, true);
    render(<App />);
    const tab = await screen.findByRole("button", { name: "Session library" });
    const labels = within(tab.closest("nav")!).getAllByRole("button").map((button) => button.getAttribute("aria-label"));
    expect(labels[labels.indexOf("Sessions") + 1]).toBe("Session library");
    expect(tab.querySelector("svg")).not.toBeNull();
    fireEvent.click(tab);
    expect(window.location.search).toBe("?project=p1&view=library");
    expect(tab).toHaveAttribute("aria-current", "page");
    expect(await screen.findByRole("heading", { level: 1, name: "Session library" })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Refactor the parser" }));
    expect(window.location.search).toBe("?project=p1&view=library&synced=s-mine");
    await screen.findByRole("heading", { level: 1, name: "Refactor the parser" });
    fireEvent.click(tab);
    expect(window.location.search).toBe("?project=p1&view=library");
    navigate({ projectId: null, tab: "overview" }, true);
  });

  test("the browser's Back from an open session returns to the list with focus on the row that was open", async () => {
    queryClient.clear();
    const hub = fakeHub({ sessions: [theirs, mine] });
    const answer = hub.answer;
    hub.intercept = (call) => {
      if (call.url.endsWith("/hub/v1/session")) return reply({ principal: owner });
      if (call.url.endsWith("/hub/v1/projects"))
        return reply({ projects: [{ id: "p1", name: "Project one", description: "", version: 1, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" }] });
      return call.url.includes("/synced-sessions") ? answer(call) : failure("not-found", 404);
    };
    navigate({ projectId: "p1", tab: "library" }, true);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Refactor the parser" }));
    expect(window.location.search).toBe("?project=p1&view=library&synced=s-mine");
    await screen.findByRole("heading", { level: 1, name: "Refactor the parser" });
    act(() => window.history.back());
    await waitFor(() => expect(window.location.search).toBe("?project=p1&view=library"));
    const back = await screen.findByRole("button", { name: "Refactor the parser" });
    await waitFor(() => expect(document.activeElement).toBe(back));
    navigate({ projectId: null, tab: "overview" }, true);
  });

  test("a delete in the application returns to the list and moves focus to its announcement", async () => {
    queryClient.clear();
    const hub = fakeHub({ sessions: [theirs, mine] });
    const answer = hub.answer;
    hub.intercept = (call) => {
      if (call.url.endsWith("/hub/v1/session")) return reply({ principal: owner });
      if (call.url.endsWith("/hub/v1/projects"))
        return reply({ projects: [{ id: "p1", name: "Project one", description: "", version: 1, createdAt: "2026-12-01T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" }] });
      return call.url.includes("/synced-sessions") ? answer(call) : failure("not-found", 404);
    };
    navigate({ projectId: "p1", tab: "library" }, true);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Refactor the parser" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete from the Hub" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    await waitFor(() => expect(window.location.search).toBe("?project=p1&view=library"));
    await waitFor(() => expect(announcer().textContent).toBe("“Refactor the parser” was deleted from the Hub."));
    await waitFor(() => expect(document.activeElement).toBe(announcer()));
    expect(screen.queryByTestId("synced-session-s-mine")).not.toBeInTheDocument();
    navigate({ projectId: null, tab: "overview" }, true);
  });
});

// jsdom applies no stylesheet and has no layout, so this pins the rules the 375 and 320 px browser run measures.
describe("session library: the stylesheet", () => {
  const rules = parseCssRules(readFileSync("src/features/session-library/session-library.css", "utf8"));
  const touch = "@media (max-width: 767px), (pointer: coarse)";
  const declared = (selector: string, media?: string) =>
    rules.filter((rule) => rule.selector === selector && (media ? rule.media.includes(media) : rule.media.length === 0));

  test("every control of the feature has the touch size under the one condition the application uses", () => {
    for (const selector of [".session-library-open", ".session-library .hub-button"]) {
      const [rule] = declared(selector, touch);
      expect(rule?.decls.get("min-height"), selector).toBe("44px");
      expect(rule?.decls.get("min-width"), selector).toBe("44px");
    }
    expect(declared(".session-library-fold > summary", touch)[0]?.decls.get("min-height")).toBe("44px");
    expect([...new Set(rules.flatMap((rule) => rule.media))]).toEqual([touch]);
    expect(rules.some((rule) => rule.layered)).toBe(false);
  });

  test("a fold shows whether it is open or closed, and keeps its touch height", () => {
    const closed = declared(".session-library-fold > summary::before")[0];
    const opened = declared(".session-library-fold[open] > summary::before")[0];
    expect(closed?.decls.get("content")).toMatch(/^"\S"/);
    expect(opened?.decls.get("content")).toMatch(/^"\S"/);
    expect(opened?.decls.get("content")).not.toBe(closed?.decls.get("content"));
    expect(declared(".session-library-fold > summary", touch)[0]?.decls.get("min-height")).toBe("44px");
  });

  test("the visibility chip is ink on the subtle surface, the pair that reaches 4.5:1 in the light theme", () => {
    const last = (property: string) =>
      rules
        .filter((rule) => rule.media.length === 0 && selectorAlternatives(rule.selector).includes(".session-library-visibility"))
        .map((rule) => rule.decls.get(property))
        .filter((value) => value !== undefined)
        .at(-1);
    expect(last("color")).toBe("var(--hub-ink)");
    expect(last("background")).toBe("var(--hub-subtle)");
  });

  test("long text wraps or scrolls inside its own block, and nothing sets a width a phone cannot give", () => {
    for (const selector of [".session-library-open", ".session-library-facts > span", ".session-library-access", ".session-library-confirm"])
      expect(declared(selector)[0]?.decls.get("overflow-wrap"), selector).toBe("anywhere");
    const fold = declared(".session-library-fold > pre")[0]!;
    expect(fold.decls.get("white-space")).toBe("pre-wrap");
    expect(fold.decls.get("overflow-wrap")).toBe("anywhere");
    expect(fold.decls.get("overflow")).toBe("auto");
    for (const rule of rules) {
      const width = rule.decls.get("min-width") ?? "0";
      expect(["0", "44px"], rule.selector).toContain(width);
      expect(rule.decls.has("width"), rule.selector).toBe(false);
    }
  });
});

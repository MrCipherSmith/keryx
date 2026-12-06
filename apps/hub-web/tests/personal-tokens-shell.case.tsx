import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import { App, queryClient } from "../src/app/App";
import { resetClient, setAuthLossHandler } from "../src/api/client";
import { navigate } from "../src/app/navigation";
import { useDraftStore } from "../src/state/drafts";

const principal = {
  id: "cloudflare:owner",
  kind: "human",
  role: "operator",
  email: "owner@example.test",
  issuer: "https://team.example.test",
  subject: "owner-subject",
};
const projects = [
  { id: "alpha", name: "Alpha project" },
  { id: "beta", name: "Beta project" },
];
const secret = "kxp_shell-secret-value-0001";
function reply(value: unknown, status = 200) {
  return Response.json(value, { status });
}
function token(id: string, name: string) {
  return {
    id,
    name,
    ownerId: principal.id,
    issuer: principal.issuer,
    subject: principal.subject,
    email: principal.email,
    createdAt: "2026-12-01T10:00:00.000Z",
  };
}
function hub() {
  const state = { projectsFail: false, projects };
  let tokens = [token("t-old", "Old laptop")];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input);
    if (path.endsWith("/personal-tokens")) {
      if (init?.method === "POST") {
        const created = token("t-new", "Work machine");
        tokens = [created, ...tokens];
        return reply({ token: created, value: secret }, 201);
      }
      return reply({ tokens });
    }
    if (path.endsWith("/session")) return reply({ principal });
    if (path.endsWith("/projects"))
      return state.projectsFail
        ? reply({ error: { code: "request-failed", message: "refused" } }, 500)
        : reply({ projects: state.projects });
    if (path.endsWith("/preferences")) return reply({ theme: null, language: "en" });
    return reply({});
  });
  return state;
}
function goTo(search: string) {
  window.history.pushState({}, "", "/" + search);
  window.dispatchEvent(new PopStateEvent("popstate"));
}

beforeEach(async () => {
  vi.restoreAllMocks();
  setAuthLossHandler(() => undefined);
  resetClient();
  queryClient.clear();
  useDraftStore.getState().clearAll();
  navigate({ projectId: null, tab: "overview" }, true);
  await act(() => i18n.changeLanguage("en"));
});

describe("personal tokens page inside the shell", () => {
  test("the settings menu entry opens the page, closes the menu and moves focus to the content", async () => {
    hub();
    render(<App />);
    await screen.findByText(principal.email);
    const details = document.querySelector("details.workspace-preferences") as HTMLDetailsElement;
    details.open = true;
    fireEvent.click(within(details).getByRole("button", { name: "Personal tokens" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Personal tokens" })).toBeInTheDocument();
    expect(await screen.findByLabelText("Token name")).toBeInTheDocument();
    expect(await screen.findByText("Old laptop")).toBeInTheDocument();
    expect(window.location.search).toBe("?view=tokens");
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(document.getElementById("main-content"));
  });

  test("the tokens location renders the page with no project selected and survives a reload", async () => {
    hub();
    goTo("?view=tokens");
    const view = render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Personal tokens" })).toBeInTheDocument();
    view.unmount();
    goTo("?view=tokens");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Personal tokens" })).toBeInTheDocument();
    expect(window.location.search).toBe("?view=tokens");
  });

  test("switching project keeps the tokens tab", async () => {
    hub();
    goTo("?view=tokens");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Personal tokens" });
    await screen.findByRole("option", { name: "Alpha project" });
    fireEvent.change(screen.getByLabelText("Project", { exact: true }), { target: { value: "alpha" } });
    await waitFor(() => expect(window.location.search).toBe("?project=alpha&view=tokens"));
    expect(screen.getByRole("heading", { level: 1, name: "Personal tokens" })).toBeInTheDocument();
  });

  test("a token value shown once survives a project switch", async () => {
    hub();
    goTo("?view=tokens");
    render(<App />);
    await screen.findByText("Old laptop");
    await screen.findByRole("option", { name: "Alpha project" });
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Work machine" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    const value = (await screen.findByLabelText("Token value")) as HTMLInputElement;
    expect(value.value).toBe(secret);
    fireEvent.change(screen.getByLabelText("Project", { exact: true }), { target: { value: "alpha" } });
    await waitFor(() => expect(window.location.search).toContain("project=alpha"));
    expect(screen.getByRole("heading", { level: 1, name: "Personal tokens" })).toBeInTheDocument();
    expect((screen.getByLabelText("Token value") as HTMLInputElement).value).toBe(secret);
    fireEvent.change(screen.getByLabelText("Project", { exact: true }), { target: { value: "" } });
    await waitFor(() => expect(window.location.search).not.toContain("project="));
    expect((screen.getByLabelText("Token value") as HTMLInputElement).value).toBe(secret);
  });

  test("a token value shown once survives a failed project-list refetch", async () => {
    const state = hub();
    goTo("?view=tokens");
    render(<App />);
    await screen.findByText("Old laptop");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Work machine" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    await screen.findByLabelText("Token value");
    state.projectsFail = true;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect((screen.getByLabelText("Token value") as HTMLInputElement).value).toBe(secret);
    expect(screen.getByRole("heading", { level: 1, name: "Personal tokens" })).toBeInTheDocument();
  });

  test("a token value shown once survives the selected project disappearing", async () => {
    const state = hub();
    goTo("?project=alpha&view=tokens");
    render(<App />);
    await screen.findByText("Old laptop");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Work machine" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    await screen.findByLabelText("Token value");
    state.projects = [projects[1]!];
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(screen.queryByRole("option", { name: "Alpha project" })).not.toBeInTheDocument());
    expect((screen.getByLabelText("Token value") as HTMLInputElement).value).toBe(secret);
  });

  test("the tokens page does not wait for the project list", async () => {
    const state = hub();
    state.projectsFail = true;
    goTo("?view=tokens");
    render(<App />);
    expect(await screen.findByLabelText("Token name")).toBeInTheDocument();
    expect(await screen.findByText("Old laptop")).toBeInTheDocument();
  });

  test("without the tokens tab the shell shows the project list, not the page", async () => {
    hub();
    render(<App />);
    await screen.findByText(principal.email);
    expect(screen.queryByRole("heading", { level: 1, name: "Personal tokens" })).not.toBeInTheDocument();
  });
});

import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import { resetClient } from "../src/api/client";
import { useDraftStore } from "../src/state/drafts";
import { PersonalTokensView } from "../src/features/personal-tokens";
import type { HubContextValue } from "../src/app/hub-context";
import { QueryClient } from "@tanstack/react-query";
import { renderHub } from "./hub-render";

const personal = {
  id: "cloudflare:owner",
  kind: "human" as const,
  role: "operator" as const,
  email: "owner@example.test",
  issuer: "https://team.example.test",
  subject: "owner-subject",
};
const shared = { id: "human:operator", kind: "human" as const, role: "operator" as const };
const secret = "kxp_test-secret-value-0001";

function context(principal: HubContextValue["principal"]): HubContextValue {
  return {
    projectId: null,
    principal,
    scopeKey: 1,
    location: { projectId: null, tab: "tokens" },
    navigate: () => undefined,
    refresh: async () => undefined,
  };
}
function token(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    name,
    ownerId: personal.id,
    issuer: personal.issuer,
    subject: personal.subject,
    email: personal.email,
    createdAt: "2026-12-01T10:00:00.000Z",
    ...extra,
  };
}
function reply(value: unknown, status = 200) {
  return Response.json(value, { status });
}
function failure(code: string, status: number) {
  return reply({ error: { code, message: "refused" } }, status);
}

beforeEach(async () => {
  resetClient();
  localStorage.clear();
  sessionStorage.clear();
  await act(() => i18n.changeLanguage("en"));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("personal tokens page", () => {
  test("create shows the value once, the list gains the token, and leaving drops the value", async () => {
    let tokens = [token("t-old", "Old laptop")];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ name: "Work machine" });
        const created = token("t-new", "Work machine");
        tokens = [created, ...tokens];
        return reply({ token: created, value: secret }, 201);
      }
      expect(String(input)).toBe("/hub/v1/personal-tokens");
      return reply({ tokens });
    });
    const view = renderHub(<PersonalTokensView />, context(personal));
    expect(await screen.findByText("Old laptop")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "  Work machine " } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    const value = (await screen.findByLabelText("Token value")) as HTMLInputElement;
    expect(value.value).toBe(secret);
    expect(screen.getByText(/shown once and will not be shown again/)).toBeInTheDocument();
    expect(screen.getByText(/environment variable named by the checkout's Hub binding/)).toBeInTheDocument();
    expect(screen.getByText("Work machine")).toBeInTheDocument();
    expect((screen.getByLabelText("Token name") as HTMLInputElement).value).toBe("");
    expect(fetchSpy).toHaveBeenCalledTimes(3);
    expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(secret);
    expect(JSON.stringify(useDraftStore.getState().drafts)).not.toContain(secret);

    view.unmount();
    renderHub(<PersonalTokensView />, context(personal));
    expect(await screen.findByText("Work machine")).toBeInTheDocument();
    expect(screen.queryByLabelText("Token value")).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(secret);
  });

  test("a second create replaces the shown value and revoking that token hides it", async () => {
    let n = 0;
    let tokens: ReturnType<typeof token>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      if (init?.method === "POST") {
        n++;
        const created = token("t-" + n, "Key " + n);
        tokens = [created, ...tokens];
        return reply({ token: created, value: "kxp_value-" + n }, 201);
      }
      if (init?.method === "DELETE") {
        const revoked = { ...tokens[0]!, revokedAt: "2026-12-02T10:00:00.000Z" };
        tokens = [revoked, ...tokens.slice(1)];
        return reply({ token: revoked });
      }
      return reply({ tokens });
    });
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    for (const label of ["Key 1", "Key 2"]) {
      fireEvent.change(screen.getByLabelText("Token name"), { target: { value: label } });
      fireEvent.click(screen.getByRole("button", { name: "Create token" }));
      await waitFor(() => expect(screen.getByText(label)).toBeInTheDocument());
    }
    expect((screen.getByLabelText("Token value") as HTMLInputElement).value).toBe("kxp_value-2");
    fireEvent.click(screen.getByRole("button", { name: "Revoke: Key 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    await waitFor(() => expect(screen.queryByLabelText("Token value")).not.toBeInTheDocument());
  });

  test("revoke asks for confirmation, then marks the row revoked", async () => {
    let current = token("t-1", "Laptop");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (init?.method === "DELETE") {
        expect(String(input)).toBe("/hub/v1/personal-tokens/t-1");
        current = token("t-1", "Laptop", { revokedAt: "2026-12-02T10:00:00.000Z" });
        return reply({ token: current });
      }
      return reply({ tokens: [current] });
    });
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByText(/^Revoked /)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Revoke/ })).not.toBeInTheDocument();
  });

  test("a failed revoke keeps the row and shows an inline error", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) =>
      init?.method === "DELETE" ? failure("not-found", 404) : reply({ tokens: [token("t-1", "Laptop")] }),
    );
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByText(/^The token could not be revoked\./)).toBeInTheDocument();
    expect(screen.getByText("Laptop")).toBeInTheDocument();
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revoke: Laptop" })).toBeInTheDocument();
  });

  test("load failure disables create and retry re-fetches", async () => {
    let healthy = false;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      healthy ? reply({ tokens: [token("t-1", "Laptop")] }) : failure("request-failed", 500),
    );
    renderHub(<PersonalTokensView />, context(personal));
    expect(await screen.findByText(/The tokens could not be loaded/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create token" })).toBeDisabled();
    healthy = true;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Laptop")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create token" })).toBeEnabled();
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  test("create is disabled while loading", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() => new Promise(() => undefined));
    renderHub(<PersonalTokensView />, context(personal));
    expect(screen.getByRole("button", { name: "Create token" })).toBeDisabled();
  });

  test("a refused create keeps the name and explains the limit", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) =>
      init?.method === "POST" ? failure("token-limit-reached", 409) : reply({ tokens: [] }),
    );
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Kept name" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    expect(await screen.findByText(/reached the limit of active personal tokens/)).toBeInTheDocument();
    expect((screen.getByLabelText("Token name") as HTMLInputElement).value).toBe("Kept name");
    expect(screen.queryByLabelText("Token value")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create token" })).toBeEnabled();
  });

  test("an empty name is refused locally without a request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply({ tokens: [] }));
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    expect(await screen.findByText("Enter a name for the token.")).toBeInTheDocument();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test("a shared-token sign-in gets the explanation, no form and no request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply({ tokens: [] }));
    renderHub(<PersonalTokensView />, context(shared));
    expect(screen.getByText(/need a per-person sign-in/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Token name")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Create token" })).not.toBeInTheDocument();
    await act(async () => undefined);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("a create answered after the view unmounted still reaches the list cache and marks it stale", async () => {
    let release: (response: Response) => void = () => undefined;
    let posted = false;
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      if (init?.method === "POST") {
        posted = true;
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      }
      return Promise.resolve(reply({ tokens: [] }));
    });
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = renderHub(<PersonalTokensView />, context(personal), client);
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Late" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    await waitFor(() => expect(posted).toBe(true));
    view.unmount();
    await act(async () => {
      release(reply({ token: token("t-late", "Late"), value: secret }, 201));
    });
    const key = [1, "personal-tokens", personal.id];
    expect(client.getQueryData<{ tokens: { id: string }[] }>(key)?.tokens.map((item) => item.id)).toEqual(["t-late"]);
    expect(client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(JSON.stringify(client.getQueryCache().getAll().map((query) => query.state.data))).not.toContain(secret);
    renderHub(<PersonalTokensView />, context(personal), client);
    expect(screen.queryByLabelText("Token value")).not.toBeInTheDocument();
    expect(errors).not.toHaveBeenCalled();
  });

  test("a create whose reply is lost refetches the list and warns that a token may exist", async () => {
    let tokens: ReturnType<typeof token>[] = [];
    let gets = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      if (init?.method === "POST") {
        tokens = [token("t-ghost", "Ghost")];
        throw new TypeError("network down");
      }
      gets++;
      return reply({ tokens });
    });
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Ghost" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    expect(await screen.findByText(/may have been created/)).toBeInTheDocument();
    expect(await screen.findByText("Ghost")).toBeInTheDocument();
    expect(gets).toBe(2);
    expect(screen.queryByLabelText("Token value")).not.toBeInTheDocument();
  });

  test("a definite refusal does not claim a token may exist", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) =>
      init?.method === "POST" ? failure("individual-account-required", 403) : reply({ tokens: [] }),
    );
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "X" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    expect(await screen.findByText("Personal tokens need a per-person sign-in.")).toBeInTheDocument();
    expect(screen.queryByText(/may have been created/)).not.toBeInTheDocument();
  });

  test("a server error on create shows the cause and the may-exist warning", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) =>
      init?.method === "POST" ? failure("request-failed", 500) : reply({ tokens: [] }),
    );
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "X" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    expect(await screen.findByText(/The token could not be created\..*\(request-failed\)/)).toBeInTheDocument();
    expect(screen.getByText(/may have been created/)).toBeInTheDocument();
  });

  test("create is disabled while a request is in flight", async () => {
    let release: (response: Response) => void = () => undefined;
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) =>
      init?.method === "POST"
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : Promise.resolve(reply({ tokens: [] })),
    );
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Once" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    const busy = await screen.findByRole("button", { name: "Creating…" });
    expect(busy).toBeDisabled();
    fireEvent.submit(busy.closest("form")!);
    expect(fetchSpy.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
    await act(async () => {
      release(reply({ token: token("t-1", "Once"), value: secret }, 201));
    });
    expect(await screen.findByRole("button", { name: "Create token" })).toBeEnabled();
  });
});

describe("personal tokens page: revoke rows, errors and layout", () => {
  test("a second row's Revoke does not close the first row's confirmation", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      reply({ tokens: [token("t-1", "Laptop"), token("t-2", "Desktop")] }),
    );
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Revoke: Desktop" }));
    expect(screen.getAllByRole("button", { name: "Confirm revoke" })).toHaveLength(2);
  });

  test("a revoke in flight on one row leaves the other row's controls usable", async () => {
    let release: (response: Response) => void = () => undefined;
    let first = token("t-1", "Laptop") as Record<string, unknown>;
    const revoked = { ...first, revokedAt: "2026-12-02T10:00:00.000Z" };
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      if (init?.method === "DELETE" && String(input).endsWith("/t-1"))
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      return Promise.resolve(reply({ tokens: [first, token("t-2", "Desktop")] }));
    });
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Revoke: Desktop" }));
    const confirms = screen.getAllByRole("button", { name: "Confirm revoke" });
    fireEvent.click(confirms[0]!);
    await waitFor(() => expect(confirms[0]).toBeDisabled());
    expect(confirms[1]).toBeEnabled();
    expect(screen.getAllByRole("button", { name: "Cancel" })[1]).toBeEnabled();
    first = revoked;
    await act(async () => {
      release(reply({ token: revoked }));
    });
    expect(await screen.findByText(/^Revoked /)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm revoke" })).toBeEnabled();
  });

  test("the revoke URL encodes the token id", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) =>
      init?.method === "DELETE" ? failure("not-found", 404) : reply({ tokens: [token("a/b", "Slashed")] }),
    );
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Slashed" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    await screen.findByText(/could not be revoked/);
    expect(fetchSpy.mock.calls.some(([url]) => String(url) === "/hub/v1/personal-tokens/a%2Fb")).toBe(true);
  });

  test("revoke failures name the cause", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) =>
      init?.method === "DELETE" ? failure("not-found", 404) : reply({ tokens: [token("t-1", "Laptop")] }),
    );
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByText(/The token could not be revoked\..*\(not-found\)/)).toBeInTheDocument();
  });

  test("a failed load shows the cause", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => failure("request-failed", 500));
    renderHub(<PersonalTokensView />, context(personal));
    expect(await screen.findByText(/The tokens could not be loaded\..*\(request-failed\)/)).toBeInTheDocument();
  });

  test("a failed refetch keeps the last good list beside the error", async () => {
    let healthy = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      healthy ? reply({ tokens: [token("t-1", "Laptop")] }) : failure("request-failed", 500),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderHub(<PersonalTokensView />, context(personal), client);
    await screen.findByText("Laptop");
    healthy = false;
    await act(() => client.invalidateQueries());
    expect(await screen.findByText(/The tokens could not be loaded/)).toBeInTheDocument();
    expect(screen.getByText("Laptop")).toBeInTheDocument();
  });

  test("the table scrolls inside its own container and long names wrap", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () =>
      reply({ tokens: [token("t-1", "x".repeat(100))] }),
    );
    renderHub(<PersonalTokensView />, context(personal));
    const table = await screen.findByRole("table");
    expect(table.parentElement?.className).toContain("overflow-x-auto");
    expect(screen.getByText("x".repeat(100)).className).toContain("break-words");
  });

  test("the page renders in Russian when that is the language", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply({ tokens: [] }));
    await act(() => i18n.changeLanguage("ru"));
    renderHub(<PersonalTokensView />, context(personal));
    expect(await screen.findByRole("heading", { level: 1, name: "Личные токены" })).toBeInTheDocument();
  });

  test("the name limit is the Hub's limit", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => reply({ tokens: [] }));
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    expect(screen.getByLabelText("Token name")).toHaveAttribute("maxlength", "100");
  });
});

describe("personal tokens page: focus and announcements", () => {
  function listWith(tokens: ReturnType<typeof token>[], onDelete?: () => Response) {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      if (init?.method === "DELETE") return onDelete ? onDelete() : failure("not-found", 404);
      if (init?.method === "POST") return reply({ token: token("t-new", "Fresh"), value: secret }, 201);
      return reply({ tokens });
    });
  }

  test("opening the confirmation moves focus into it and ties the sentence to its buttons", async () => {
    listWith([token("t-1", "Laptop")]);
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    const group = screen.getByRole("group");
    const sentence = document.getElementById(group.getAttribute("aria-describedby")!);
    expect(sentence?.textContent).toMatch(/Revoke “Laptop”\?/);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    expect(group).toContainElement(document.activeElement as HTMLElement);
  });

  test("cancel returns focus to the row's Revoke button", async () => {
    listWith([token("t-1", "Laptop")]);
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Revoke: Laptop" }));
  });

  test("a failed revoke returns focus to the row's Revoke button", async () => {
    listWith([token("t-1", "Laptop")]);
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    await screen.findByText(/could not be revoked/);
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Revoke: Laptop" })),
    );
  });

  test("a finished revoke is announced in an always-present status region that takes focus", async () => {
    let current = token("t-1", "Laptop");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      if (init?.method === "DELETE") {
        current = token("t-1", "Laptop", { revokedAt: "2026-12-02T10:00:00.000Z" });
        return reply({ token: current });
      }
      return reply({ tokens: [current] });
    });
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("Laptop");
    expect(screen.getByTestId("personal-token-announcer")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("personal-token-announcer").textContent).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    await screen.findByText(/^Revoked /);
    const announcer = screen.getByTestId("personal-token-announcer");
    await waitFor(() => expect(announcer.textContent).toBe("The token “Laptop” was revoked."));
    await waitFor(() => expect(document.activeElement).toBe(announcer));
  });

  test("a revoke whose reply is lost, then shown revoked by the refetch, clears the error, announces and focuses the status", async () => {
    let current = token("t-1", "Laptop");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      if (init?.method === "DELETE") {
        current = token("t-1", "Laptop", { revokedAt: "2026-12-02T10:00:00.000Z" });
        throw new TypeError("network down");
      }
      return reply({ tokens: [current] });
    });
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByText(/^Revoked /)).toBeInTheDocument();
    const announcer = screen.getByTestId("personal-token-announcer");
    await waitFor(() => expect(announcer.textContent).toBe("The token “Laptop” was revoked."));
    await waitFor(() => expect(document.activeElement).toBe(announcer));
    expect(screen.queryByText(/could not be revoked/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("a revoke that failed keeps its error and the Revoke button focus while the token is still active", async () => {
    listWith([token("t-1", "Laptop")], () => {
      throw new TypeError("network down");
    });
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    expect(await screen.findByText(/could not be revoked/)).toBeInTheDocument();
    expect(screen.getByText(/did not confirm the request/)).toBeInTheDocument();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Revoke: Laptop" })),
    );
    expect(screen.getByTestId("personal-token-announcer").textContent).toBe("");
  });

  test("a definite refusal of a revoke does not claim the Hub failed to confirm", async () => {
    listWith([token("t-1", "Laptop")]);
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    await screen.findByText(/could not be revoked/);
    expect(screen.queryByText(/did not confirm the request/)).not.toBeInTheDocument();
  });

  test("a finished revoke does not take focus from a control the person moved to", async () => {
    let release: (response: Response) => void = () => undefined;
    let current = token("t-1", "Laptop");
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) => {
      if (init?.method === "DELETE")
        return new Promise<Response>((resolve) => {
          release = resolve;
        });
      return Promise.resolve(reply({ tokens: [current] }));
    });
    renderHub(<PersonalTokensView />, context(personal));
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Laptop" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm revoke" }));
    const input = screen.getByLabelText("Token name");
    input.focus();
    current = token("t-1", "Laptop", { revokedAt: "2026-12-02T10:00:00.000Z" });
    await act(async () => {
      release(reply({ token: current }));
    });
    await screen.findByText(/^Revoked /);
    expect(document.activeElement).toBe(input);
    expect(screen.getByTestId("personal-token-announcer").textContent).toBe("The token “Laptop” was revoked.");
  });

  test("the shown-once sentence describes the value field", async () => {
    listWith([]);
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Fresh" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    const value = await screen.findByLabelText("Token value");
    const described = value.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent);
    expect(described.join(" ")).toMatch(/shown once and will not be shown again/);
  });

  test("create success moves focus to the value field", async () => {
    listWith([]);
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Fresh" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    const value = await screen.findByLabelText("Token value");
    await waitFor(() => expect(document.activeElement).toBe(value));
  });

  test("hiding the value moves focus to the name field", async () => {
    listWith([]);
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Fresh" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    await screen.findByLabelText("Token value");
    fireEvent.click(screen.getByRole("button", { name: "Done, remove the value from the page" }));
    expect(screen.queryByLabelText("Token value")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByLabelText("Token name"));
  });

  test("an empty name is bound to its field, focused, and separate from request errors", async () => {
    listWith([]);
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    const input = screen.getByLabelText("Token name");
    fireEvent.change(input, { target: { value: " " } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    const message = await screen.findByText("Enter a name for the token.");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(message.id).not.toBe("");
    expect(input.getAttribute("aria-describedby")).toContain(message.id);
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "ok" } });
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(screen.queryByText("Enter a name for the token.")).not.toBeInTheDocument();
  });

  test("the copy button reports success and failure", async () => {
    listWith([]);
    renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Fresh" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    await screen.findByLabelText("Token value");
    const write = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("no"));
    Object.defineProperty(navigator, "clipboard", { value: { writeText: write }, configurable: true });
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText("Copied.")).toBeInTheDocument();
    expect(write).toHaveBeenCalledWith(secret);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(await screen.findByText(/Could not copy/)).toBeInTheDocument();
  });
});

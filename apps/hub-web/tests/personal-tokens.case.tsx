import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import { resetClient } from "../src/api/client";
import { useDraftStore } from "../src/state/drafts";
import { PersonalTokensView } from "../src/features/personal-tokens";
import type { HubContextValue } from "../src/app/hub-context";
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
    expect(fetchSpy).toHaveBeenCalledTimes(2);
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
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (init?.method === "DELETE") {
        expect(String(input)).toBe("/hub/v1/personal-tokens/t-1");
        return reply({ token: token("t-1", "Laptop", { revokedAt: "2026-12-02T10:00:00.000Z" }) });
      }
      return reply({ tokens: [token("t-1", "Laptop")] });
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
    expect(await screen.findByText("The token could not be revoked.")).toBeInTheDocument();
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

  test("leaving during a create writes no state and shows no value later", async () => {
    let release: (response: Response) => void = () => undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation((_input, init) =>
      init?.method === "POST"
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : Promise.resolve(reply({ tokens: [] })),
    );
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const view = renderHub(<PersonalTokensView />, context(personal));
    await screen.findByText("You have no personal tokens yet.");
    fireEvent.change(screen.getByLabelText("Token name"), { target: { value: "Late" } });
    fireEvent.click(screen.getByRole("button", { name: "Create token" }));
    view.unmount();
    await act(async () => {
      release(reply({ token: token("t-late", "Late"), value: secret }, 201));
    });
    expect(document.body.textContent).not.toContain(secret);
    expect(errors).not.toHaveBeenCalled();
  });
});

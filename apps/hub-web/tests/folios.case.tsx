import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { HiddenFolio, HubFolio } from "../../../src/hub/folios/wire";
import { HubContext, type HubContextValue } from "../src/app/hub-context";
import { navigate, resetNavigation, tabs, useLocation } from "../src/app/navigation";
import { FoliosView } from "../src/features/folios/view";
import i18n from "../src/i18n";

const person = { id: "cloudflare:owner", kind: "human", role: "reviewer", email: "owner@example.test", issuer: "https://team.example.test", subject: "owner" } as const;
const folio = (extra: Partial<HubFolio> = {}): HubFolio => ({
  id: "f1", projectId: "p1", name: "plan.html", title: "Release plan", ownerId: person.id, ownerLabel: person.email, sharedOwner: false, access: "private",
  bytes: 10, version: 1, createdAt: "2026-12-28T10:00:00.000Z", updatedAt: "2026-12-28T10:00:00.000Z", url: "https://hub.example/?project=p1&view=folios&folio=f1", mine: true, ...extra,
});

let held: HubFolio[];
let hidden: HiddenFolio[] | undefined;
let calls: string[];
let refuse: { status: number; code: string } | undefined;

beforeEach(async () => {
  await i18n.changeLanguage("en");
  resetNavigation();
  calls = [];
  refuse = undefined;
  hidden = undefined;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const path = String(input), method = init?.method ?? "GET";
    calls.push(method + " " + path + (init?.body ? " " + String(init.body) : ""));
    if (refuse) return Response.json({ error: { code: refuse.code, message: "refused" } }, { status: refuse.status });
    if (path === "/hub/v1/projects/p1/folios") return Response.json({ folios: held, hidden });
    if (method === "DELETE" && hidden?.some((item) => path.endsWith("/" + item.id))) {
      hidden = hidden.filter((item) => !path.endsWith("/" + item.id));
      return Response.json({ deletedFolioId: path.split("/").at(-1) });
    }
    const found = held.find((item) => path.startsWith("/hub/v1/projects/p1/folios/" + item.id));
    if (!found) return Response.json({ error: { code: "not-found", message: "refused" } }, { status: 404 });
    if (method === "DELETE") {
      held = held.filter((item) => item !== found);
      return Response.json({ deletedFolioId: found.id });
    }
    if (path.endsWith("/access")) {
      const { access } = JSON.parse(String(init?.body)) as Pick<HubFolio, "access">;
      const next = { ...found, access, url: access === "link" ? "https://hub.example/f/secret" : folio().url };
      held = held.map((item) => (item === found ? next : item));
      return Response.json({ folio: next });
    }
    return Response.json({ folio: found });
  });
});
afterEach(() => vi.restoreAllMocks());

function Page({ principal }: { principal: HubContextValue["principal"] }) {
  const location = useLocation();
  return (
    <HubContext.Provider value={{ projectId: location.projectId, principal, scopeKey: 1, location, navigate, refresh: async () => undefined }}>
      <FoliosView />
    </HubContext.Provider>
  );
}
const mount = (address: Parameters<typeof navigate>[0] = {}, principal: HubContextValue["principal"] = person) => {
  act(() => navigate({ projectId: "p1", tab: "folios", ...address }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><Page principal={principal} /></QueryClientProvider>);
};
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

test("a folio opens from the list under its own address, in a frame without the Hub's origin", async () => {
  held = [folio()];
  mount();
  expect(tabs.indexOf("folios")).toBe(tabs.indexOf("library") + 1);
  fireEvent.click(await screen.findByRole("button", { name: "Release plan" }));
  const frame = await screen.findByTitle("Release plan");
  expect(frame).toHaveAttribute("src", "/hub/v1/projects/p1/folios/f1/page");
  expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  expect(window.location.search).toBe("?project=p1&view=folios&folio=f1");
  click("Back to the folios");
  expect(window.location.search).toBe("?project=p1&view=folios");
  act(() => navigate({ folioId: "f1" }));
  act(() => navigate({ projectId: "p2" }));
  expect(window.location.search).not.toContain("folio=");
});

test("the owner opens a page to everyone with its link only after confirming, and copies the new link", async () => {
  held = [folio()];
  const writeText = vi.fn(() => Promise.resolve());
  vi.stubGlobal("navigator", Object.assign(Object.create(window.navigator) as Navigator, { clipboard: { writeText } }));
  mount({ folioId: "f1" });
  await screen.findByRole("group", { name: "Who can open this folio" });
  click("Anyone with the link");
  expect(calls.some((call) => call.startsWith("POST"))).toBe(false);
  await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
  click("Open by link");
  await waitFor(() => expect(screen.getByRole("button", { name: "Anyone with the link" })).toHaveAttribute("aria-pressed", "true"));
  click("Copy link");
  await screen.findByText("Link copied.");
  expect(writeText).toHaveBeenCalledWith("https://hub.example/f/secret");
  click("Only me");
  await waitFor(() => expect(screen.getByRole("button", { name: "Only me" })).toHaveAttribute("aria-pressed", "true"));
  // The confirmation spoke about the link that no longer works.
  expect(screen.queryByText("Link copied.")).toBeNull();
  vi.unstubAllGlobals();
});

test("a deleted folio is gone from the list, which says so", async () => {
  held = [folio(), folio({ id: "f2", title: "Another" })];
  mount({ folioId: "f1" });
  await screen.findByTitle("Release plan");
  click("Delete from the Hub");
  click("Confirm deletion");
  expect(await screen.findByText("“Release plan” was deleted from the Hub.")).toBeVisible();
  expect(await screen.findByRole("button", { name: "Another" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Release plan" })).toBeNull();
});

test("another person's folio offers its link; only an operator may also take it down", async () => {
  held = [folio({ mine: false, access: "hub" })];
  const reader = mount({ folioId: "f1" });
  await screen.findByTitle("Release plan");
  expect(screen.getAllByRole("button").map((button) => button.textContent)).toEqual(["Back to the folios", "Copy link"]);
  reader.unmount();
  mount({ folioId: "f1" }, { ...person, id: "cloudflare:operator", role: "operator" });
  await screen.findByRole("button", { name: "Delete from the Hub" });
  expect(screen.queryByRole("button", { name: "Only me" })).toBeNull();
});

test("an operator deletes a private folio of a person who left, after confirming, without seeing its name", async () => {
  held = [];
  hidden = [{ id: "h1", ownerLabel: "left@example.test", bytes: 10, updatedAt: "2026-12-28T10:00:00.000Z" }];
  mount({}, { ...person, id: "cloudflare:operator", role: "operator" });
  expect(await screen.findByText("Owner: left@example.test")).toBeVisible();
  click("Delete from the Hub");
  await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
  expect(calls.some((call) => call.startsWith("DELETE"))).toBe(false);
  click("Confirm deletion");
  await waitFor(() => expect(screen.queryByText("Private folios of other people")).toBeNull());
  expect(calls).toContain("DELETE /hub/v1/projects/p1/folios/h1");
});

test("a shared token is named as the owner, and a refused change is reported with nothing changed", async () => {
  held = [folio({ sharedOwner: true })];
  mount({ folioId: "f1" });
  expect(await screen.findByText("Everyone who holds this access token can open it.")).toBeVisible();
  refuse = { status: 503, code: "hub-busy" };
  click("People on the Hub");
  expect(await screen.findByText(/The change could not be confirmed/)).toBeVisible();
  await waitFor(() => expect(calls.at(-1)).toBe("GET /hub/v1/projects/p1/folios/f1"));
  expect(screen.getByRole("button", { name: "Only me" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByTitle("Release plan")).toBeVisible();
});

test("a folio that cannot be read shows no frame", async () => {
  held = [];
  const { container } = mount({ folioId: "f1" });
  expect(await screen.findByText(/could not be opened/)).toBeVisible();
  expect(container.querySelector("iframe")).toBeNull();
  expect(within(container).getByRole("button", { name: "Back to the folios" })).toBeVisible();
});

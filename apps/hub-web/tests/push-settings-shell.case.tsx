import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import en from "../src/i18n/push.en";
import { App, queryClient } from "../src/app/App";
import { resetClient, setAuthLossHandler } from "../src/api/client";
import { navigate } from "../src/app/navigation";
import { useDraftStore } from "../src/state/drafts";
import { device, failure, fakePushHub, personal, reply, shared, stubBrowser, unstubBrowser, type Call } from "./push-support";

const here = "https://push.example.test/send/this-device";
const phone = device("d-phone", "Phone", "https://push.example.test/send/phone");
const thisDevice = device("d-this", "Work laptop", here);
const projects = [
  { id: "alpha", name: "Alpha project" },
  { id: "beta", name: "Beta project" },
];

/** The push routes plus what the shell itself reads: the sign-in, the projects and the preferences. */
function hub(principal: Record<string, unknown> = personal, devices = [phone, thisDevice]) {
  const state = fakePushHub({ devices });
  const shell = { projectsFail: false };
  state.other = (call: Call) => {
    if (call.url.endsWith("/session")) return call.method === "DELETE" ? reply({ ok: true }) : reply({ principal });
    if (call.url.endsWith("/projects"))
      return shell.projectsFail ? failure("request-failed", 500) : reply({ projects });
    if (call.url.endsWith("/preferences")) return reply({ theme: null, language: "en" });
    return reply({});
  };
  return Object.assign(state, { shell });
}
function goTo(search: string) {
  window.history.pushState({}, "", "/" + search);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
const signedOut = () => screen.findByRole("heading", { level: 1, name: "Sign in to Keryx Hub" });
const index = (calls: Call[], method: string, pattern: RegExp) =>
  calls.findIndex((call) => call.method === method && pattern.test(call.url));
/** The revoke request of this device, and no other push request. */
const revokeOfThisDevice = /\/hub\/v1\/push\/subscriptions\/d-this$/;
const isRevoke = (call: Call) => call.method === "DELETE" && revokeOfThisDevice.test(call.url);

beforeEach(async () => {
  vi.restoreAllMocks();
  setAuthLossHandler(() => undefined);
  resetClient();
  queryClient.clear();
  useDraftStore.getState().clearAll();
  navigate({ projectId: null, tab: "overview" }, true);
  await act(() => i18n.changeLanguage("en"));
});
afterEach(() => {
  vi.useRealTimers();
  unstubBrowser();
});

describe("notifications page inside the shell", () => {
  test("the settings menu entry opens the page, sets the address, closes the menu and moves focus to the content", async () => {
    stubBrowser();
    hub();
    render(<App />);
    await screen.findByText(personal.email);
    const details = document.querySelector("details.workspace-preferences") as HTMLDetailsElement;
    details.open = true;
    fireEvent.click(within(details).getByRole("button", { name: "Notifications" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Notifications" })).toBeInTheDocument();
    expect(await screen.findByText("Phone")).toBeInTheDocument();
    expect(window.location.search).toBe("?view=notifications");
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(document.getElementById("main-content"));
  });

  test("the notifications address renders the page with no project selected and survives a reload", async () => {
    stubBrowser();
    hub();
    goTo("?view=notifications");
    const view = render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Notifications" })).toBeInTheDocument();
    view.unmount();
    goTo("?view=notifications");
    render(<App />);
    expect(await screen.findByRole("heading", { level: 1, name: "Notifications" })).toBeInTheDocument();
    expect(window.location.search).toBe("?view=notifications");
    // The heading is there in the page's first commit, before its mount effect has read the browser:
    // wait for that read to land so the test does not end with it still pending.
    expect(await screen.findByRole("button", { name: en.enable })).toBeInTheDocument();
  });

  test("the page does not wait for the project list", async () => {
    stubBrowser();
    const state = hub();
    state.shell.projectsFail = true;
    goTo("?view=notifications");
    render(<App />);
    expect(await screen.findByText("Phone")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: en.enable })).toBeInTheDocument();
  });

  test("switching project keeps the notifications page", async () => {
    stubBrowser();
    hub();
    goTo("?view=notifications");
    render(<App />);
    await screen.findByRole("heading", { level: 1, name: "Notifications" });
    await screen.findByRole("option", { name: "Alpha project" });
    fireEvent.change(screen.getByLabelText("Project", { exact: true }), { target: { value: "alpha" } });
    await waitFor(() => expect(window.location.search).toBe("?project=alpha&view=notifications"));
    expect(screen.getByRole("heading", { level: 1, name: "Notifications" })).toBeInTheDocument();
  });

  test("without the notifications address the shell does not show the page and asks the browser for nothing", async () => {
    const browser = stubBrowser();
    const state = hub();
    render(<App />);
    await screen.findByText(personal.email);
    expect(screen.queryByRole("heading", { level: 1, name: "Notifications" })).not.toBeInTheDocument();
    expect(browser.requestPermission).not.toHaveBeenCalled();
    expect(state.count("GET", /\/push\//)).toBe(0);
  });
});

describe("sign-out and this device's subscription", () => {
  test("an explicit sign-out revokes this device on the Hub and in the browser before it ends the sign-in", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const state = hub();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await signedOut();
    const revoked = index(state.calls, "DELETE", /\/hub\/v1\/push\/subscriptions\/d-this$/);
    const ended = index(state.calls, "DELETE", /\/hub\/v1\/session$/);
    expect(revoked).toBeGreaterThanOrEqual(0);
    expect(ended).toBeGreaterThan(revoked);
    expect(browser.unsubscribe).toHaveBeenCalledTimes(1);
    expect(browser.state.subscription).toBeNull();
    // Only this device: the person's other devices keep their notifications.
    expect(state.count("DELETE", /d-phone/)).toBe(0);
    expect(state.devices.map((item) => item.id)).toEqual(["d-phone"]);
  });

  test("a revoke the Hub refuses does not stop the sign-out, and the browser is unsubscribed all the same", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const state = hub();
    state.intercept = (call) => (isRevoke(call) ? failure("internal-error", 500) : undefined);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await signedOut();
    // The revoke was really sent, refused, and the sign-out ended after it.
    const revoked = index(state.calls, "DELETE", revokeOfThisDevice);
    expect(state.count("DELETE", revokeOfThisDevice)).toBe(1);
    expect(index(state.calls, "DELETE", /\/hub\/v1\/session$/)).toBeGreaterThan(revoked);
    expect(state.devices.map((item) => item.id)).toContain("d-this");
    expect(state.count("DELETE", /\/hub\/v1\/session$/)).toBe(1);
    expect(browser.unsubscribe).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("a device list the Hub refuses to give sends no revoke, does not stop the sign-out, and the browser is unsubscribed", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const state = hub();
    state.intercept = (call) => (call.method === "GET" && /\/push\/subscriptions$/.test(call.url) ? failure("internal-error", 500) : undefined);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await signedOut();
    expect(state.count("DELETE", /\/push\//)).toBe(0);
    expect(state.count("DELETE", /\/hub\/v1\/session$/)).toBe(1);
    expect(browser.unsubscribe).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("a revoke that never answers holds the sign-out for two seconds and no longer", async () => {
    stubBrowser({ permission: "granted", endpoint: here });
    const state = hub();
    state.intercept = (call) => (isRevoke(call) ? new Promise<Response>(() => undefined) : undefined);
    render(<App />);
    const button = await screen.findByRole("button", { name: "Sign out" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(button);
    // The revoke follows the read of the device list, which no timer drives: let the event loop turn until it is out.
    for (let turn = 0; turn < 200 && state.count("DELETE", revokeOfThisDevice) === 0; turn++)
      await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
    // It is the revoke that is out and unanswered, not the read of the device list before it.
    expect(state.count("DELETE", revokeOfThisDevice)).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(1_900));
    expect(state.count("DELETE", /\/hub\/v1\/session$/)).toBe(0);
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(state.count("DELETE", /\/hub\/v1\/session$/)).toBe(1);
    vi.useRealTimers();
    await signedOut();
  });

  test("a device list that answers after the two seconds sends no revoke into the sign-in that is ending", async () => {
    stubBrowser({ permission: "granted", endpoint: here });
    const state = hub();
    let answerList: (response: Response) => void = () => undefined;
    let answerEnd: (response: Response) => void = () => undefined;
    const listRead = /\/hub\/v1\/push\/subscriptions$/;
    const sessionEnd = /\/hub\/v1\/session$/;
    state.intercept = (call) => {
      if (call.method === "GET" && listRead.test(call.url)) return new Promise<Response>((resolve) => (answerList = resolve));
      // What the Hub answers a revoke it handles after it removed the session.
      if (isRevoke(call)) return failure("unauthorized", 401);
      if (call.method === "DELETE" && sessionEnd.test(call.url)) return new Promise<Response>((resolve) => (answerEnd = resolve));
      return undefined;
    };
    render(<App />);
    const button = await screen.findByRole("button", { name: "Sign out" });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(button);
    const turn = () => act(() => new Promise<void>((resolve) => setImmediate(resolve)));
    for (let turns = 0; turns < 200 && state.count("GET", listRead) === 0; turns++) await turn();
    expect(state.count("GET", listRead)).toBe(1);
    await act(() => vi.advanceTimersByTimeAsync(2_100));
    expect(state.count("DELETE", sessionEnd)).toBe(1);
    // The list answers now, while the sign-out's own request is still out.
    answerList(reply({ subscriptions: [phone, thisDevice] }));
    for (let turns = 0; turns < 20; turns++) await turn();
    expect(state.count("DELETE", revokeOfThisDevice)).toBe(0);
    answerEnd(reply({ ok: true }));
    vi.useRealTimers();
    await signedOut();
    expect(state.count("DELETE", revokeOfThisDevice)).toBe(0);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("with no subscription in this browser the sign-out revokes nothing", async () => {
    stubBrowser({ permission: "granted" });
    const state = hub();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await signedOut();
    expect(state.count("DELETE", /\/push\//)).toBe(0);
    expect(state.count("GET", /\/push\//)).toBe(0);
    expect(state.count("DELETE", /\/hub\/v1\/session$/)).toBe(1);
  });

  test("a shared sign-in signs out without touching the push routes or the browser subscription", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const state = hub(shared);
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign out" }));
    await signedOut();
    expect(state.count("GET", /\/push\//)).toBe(0);
    expect(state.count("DELETE", /\/push\//)).toBe(0);
    expect(browser.unsubscribe).not.toHaveBeenCalled();
  });
});

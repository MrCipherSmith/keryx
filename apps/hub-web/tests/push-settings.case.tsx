import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import en from "../src/i18n/push.en";
import ru from "../src/i18n/push.ru";
import { resetClient } from "../src/api/client";
import { useDraftStore } from "../src/state/drafts";
import { WORKER_WAIT_MS } from "../src/features/push/browser";
import { PushSettingsView } from "../src/features/push/view";
import type { HubContextValue } from "../src/app/hub-context";
import { parseCssRules, selectorAlternatives } from "./css-rules";
import { renderHub } from "./hub-render";
import {
  browserKeys,
  device,
  digestOf,
  failure,
  fakePushHub,
  personal,
  publicKeyBytes,
  reply,
  reviewer,
  shared,
  stubBrowser,
  unstubBrowser,
  type Call,
} from "./push-support";

const here = "https://push.example.test/send/this-device";
const fresh = "https://push.example.test/send/new";
const phone = device("d-phone", "Phone", "https://push.example.test/send/phone");
const thisDevice = device("d-this", "Work laptop", here);
/** Another person who signs in in the same browser profile. */
const second = { ...personal, id: "cloudflare:second", email: "second@example.test", subject: "second-subject" };
/** What the Hub answers a role it never notifies. */
const silentRole = { available: true, publicKey: "unused", receives: false };

function context(principal: HubContextValue["principal"]): HubContextValue {
  return {
    projectId: null,
    principal,
    scopeKey: 1,
    location: { projectId: null, tab: "notifications" },
    navigate: () => undefined,
    refresh: async () => undefined,
  };
}
const mount = (principal: HubContextValue["principal"] = personal) => renderHub(<PushSettingsView />, context(principal));
const enableButton = () => screen.queryByRole("button", { name: en.enable });
const row = (id: string) => screen.getByTestId("push-device-" + id);

beforeEach(async () => {
  resetClient();
  localStorage.clear();
  sessionStorage.clear();
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64) Test/1.0");
  await act(() => i18n.changeLanguage("en"));
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  unstubBrowser();
});

describe("notifications page: a shared sign-in", () => {
  test("gets the explanation only: no Hub request, no permission request, no Enable", async () => {
    const browser = stubBrowser();
    const hub = fakePushHub({ devices: [phone] });
    mount(shared);
    expect(screen.getByRole("heading", { level: 1, name: "Notifications" })).toBeInTheDocument();
    expect(screen.getByText(en.shared)).toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
    expect(screen.queryByText("Phone")).not.toBeInTheDocument();
    await act(async () => undefined);
    expect(hub.calls).toEqual([]);
    expect(browser.requestPermission).not.toHaveBeenCalled();
    expect(browser.subscribe).not.toHaveBeenCalled();
  });
});

describe("notifications page: a browser without push", () => {
  test("explains it, hints at the installed application, and still lists the other devices", async () => {
    fakePushHub({ devices: [phone] });
    mount();
    expect(await screen.findByText("Phone")).toBeInTheDocument();
    expect(screen.getByText(en.unsupported)).toBeInTheDocument();
    expect(screen.getByText(en.installHint)).toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.deviceName)).not.toBeInTheDocument();
  });

  test("revoke works for another device", async () => {
    const hub = fakePushHub({ devices: [phone] });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Phone" }));
    await waitFor(() => expect(screen.queryByText("Phone")).not.toBeInTheDocument());
    expect(hub.count("DELETE", /\/hub\/v1\/push\/subscriptions\/d-phone$/)).toBe(1);
    expect(screen.getByTestId("push-announcer")).toHaveTextContent("Phone");
    await waitFor(() => expect(screen.getByTestId("push-announcer")).toHaveFocus());
    expect(await screen.findByText(en.empty)).toBeInTheDocument();
  });

  test("a failed revoke shows the error in the row and keeps the list", async () => {
    const hub = fakePushHub({ devices: [phone] });
    hub.intercept = (call) => (call.method === "DELETE" ? failure("internal-error", 500) : undefined);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Phone" }));
    expect(await within(row("d-phone")).findByRole("alert")).toHaveTextContent(en.revokeFailed);
    expect(screen.getByText("Phone")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Revoke: Phone" })).toBeEnabled();
  });
});

describe("notifications page: push not available on the Hub", () => {
  for (const [reason, text] of [
    ["disabled", en.unavailable.disabled],
    ["no-public-origin", en.unavailable["no-public-origin"]],
  ] as const)
    test(`shows the reason "${reason}" and no Enable, and asks the browser for nothing`, async () => {
      const browser = stubBrowser();
      fakePushHub({ devices: [phone], config: { available: false, reason } });
      mount();
      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(await screen.findByText("Phone")).toBeInTheDocument();
      expect(enableButton()).not.toBeInTheDocument();
      expect(browser.requestPermission).not.toHaveBeenCalled();
    });

  test("revoke works, and a failed revoke is shown inline", async () => {
    stubBrowser();
    const laptop = device("d-laptop", "Old laptop", "https://push.example.test/send/laptop");
    const hub = fakePushHub({ devices: [phone, laptop], config: { available: false, reason: "disabled", receives: true } });
    hub.intercept = (call) => (call.method === "DELETE" && call.url.endsWith("/d-laptop") ? failure("internal-error", 500) : undefined);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Phone" }));
    await waitFor(() => expect(screen.queryByText("Phone")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Revoke: Old laptop" }));
    expect(await within(row("d-laptop")).findByRole("alert")).toHaveTextContent(en.revokeFailed);
    expect(screen.getByText("Old laptop")).toBeInTheDocument();
  });

  test("a registered browser subscription is not registered again while push is unavailable", async () => {
    stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ config: { available: false, reason: "disabled", receives: true } });
    mount();
    await screen.findByText(en.unavailable.disabled);
    await screen.findByText(en.empty);
    await act(async () => undefined);
    expect(hub.count("POST", /subscriptions/)).toBe(0);
  });

  test("a settings reply that fails is shown with a retry, and no Enable", async () => {
    stubBrowser();
    const hub = fakePushHub();
    let healthy = false;
    hub.intercept = (call) => (call.url.endsWith("/push/config") && !healthy ? failure("internal-error", 500) : undefined);
    mount();
    const alert = await screen.findByText(new RegExp(en.configFailed.replace(/\./g, "\\.")));
    expect(enableButton()).not.toBeInTheDocument();
    healthy = true;
    fireEvent.click(within(alert.closest("[role=alert]") as HTMLElement).getByRole("button", { name: "Retry" }));
    expect(await screen.findByRole("button", { name: en.enable })).toBeInTheDocument();
  });
});

describe("notifications page: permission denied", () => {
  test("shows how to allow it, no Enable, and never asks", async () => {
    const browser = stubBrowser({ permission: "denied" });
    fakePushHub({ devices: [phone] });
    mount();
    expect(await screen.findByText(en.denied)).toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
    expect(browser.requestPermission).not.toHaveBeenCalled();
  });

  test("revoke works for another device, and a failed revoke is shown inline", async () => {
    stubBrowser({ permission: "denied" });
    const hub = fakePushHub({ devices: [phone] });
    let healthy = false;
    hub.intercept = (call) => (call.method === "DELETE" && !healthy ? failure("internal-error", 500) : undefined);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Phone" }));
    expect(await within(row("d-phone")).findByRole("alert")).toHaveTextContent(en.revokeFailed);
    healthy = true;
    fireEvent.click(screen.getByRole("button", { name: "Revoke: Phone" }));
    await waitFor(() => expect(screen.queryByText("Phone")).not.toBeInTheDocument());
  });

  test("a permission changed outside the page is shown on the next open", async () => {
    const browser = stubBrowser({ permission: "default" });
    fakePushHub();
    const first = mount();
    expect(await screen.findByRole("button", { name: en.enable })).toBeInTheDocument();
    first.unmount();
    browser.state.permission = "denied";
    mount();
    expect(await screen.findByText(en.denied)).toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
  });
});

describe("notifications page: off", () => {
  test("opening shows Enable and asks the browser for nothing", async () => {
    const browser = stubBrowser();
    const hub = fakePushHub();
    mount();
    expect(await screen.findByRole("button", { name: en.enable })).toBeEnabled();
    expect((screen.getByLabelText(en.deviceName) as HTMLInputElement).value).toBe("Linux");
    await act(async () => undefined);
    expect(browser.requestPermission).not.toHaveBeenCalled();
    expect(browser.subscribe).not.toHaveBeenCalled();
    expect(hub.count("POST", /./)).toBe(0);
  });

  test("Enable asks for permission, subscribes with the Hub's key, registers the device and moves focus to the status", async () => {
    const browser = stubBrowser();
    const hub = fakePushHub({ devices: [phone] });
    let release: (response: Response) => void = () => undefined;
    hub.intercept = (call) =>
      call.method === "POST"
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : undefined;
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.enable }));
    // Busy: the button is held and says so while the request is out.
    expect(await screen.findByRole("button", { name: en.enabling })).toBeDisabled();
    await waitFor(() => expect(hub.count("POST", /\/hub\/v1\/push\/subscriptions$/)).toBe(1));
    expect(hub.calls.find((call) => call.method === "POST")!.body).toEqual({
      endpoint: fresh,
      keys: browserKeys,
      deviceName: "Linux",
      locale: "en",
    });
    expect(browser.requestPermission).toHaveBeenCalledTimes(1);
    expect(browser.subscribe).toHaveBeenCalledTimes(1);
    const options = browser.subscribe.mock.calls[0]![0];
    expect(options.userVisibleOnly).toBe(true);
    expect(Array.from(new Uint8Array(options.applicationServerKey as ArrayBuffer))).toEqual(Array.from(publicKeyBytes));
    const created = device("d-created", "Linux", fresh);
    hub.devices = [created, phone];
    hub.intercept = undefined;
    release(reply({ subscription: created }, 201));
    expect(await within(await screen.findByTestId("push-device-d-created")).findByText(en.thisDevice)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("push-announcer")).toHaveFocus());
    expect(screen.queryByRole("button", { name: en.enabling })).not.toBeInTheDocument();
  });

  test("after Enable the device is listed and marked, Disable replaces Enable, and focus is on the status", async () => {
    const browser = stubBrowser();
    const hub = fakePushHub({ devices: [phone] });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.enable }));
    const mine = await screen.findByTestId("push-device-d-new-1");
    expect(within(mine).getByText(en.thisDevice)).toBeInTheDocument();
    expect(within(mine).getByText("Linux")).toBeInTheDocument();
    expect(within(row("d-phone")).queryByText(en.thisDevice)).not.toBeInTheDocument();
    expect(within(mine).getByRole("button", { name: en.disable })).toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
    expect(screen.getByText(en.on)).toBeInTheDocument();
    const announcer = screen.getByTestId("push-announcer");
    expect(announcer).toHaveAttribute("role", "status");
    expect(announcer).toHaveTextContent(en.enabledNotice);
    await waitFor(() => expect(announcer).toHaveFocus());
    expect(browser.unsubscribe).not.toHaveBeenCalled();
    expect(hub.devices.map((item) => item.endpointDigest)).toContain(digestOf(fresh));
  });

  test("the device name can be edited, is trimmed, and the interface language is sent as the locale", async () => {
    stubBrowser();
    const hub = fakePushHub();
    await act(() => i18n.changeLanguage("ru"));
    mount();
    await screen.findByRole("button", { name: ru.enable });
    fireEvent.change(screen.getByLabelText(ru.deviceName), { target: { value: "  Рабочий ноутбук " } });
    fireEvent.click(screen.getByRole("button", { name: ru.enable }));
    await screen.findByText(ru.on);
    expect(hub.calls.find((call) => call.method === "POST")!.body).toMatchObject({ deviceName: "Рабочий ноутбук", locale: "ru" });
  });

  test("an empty device name is refused on the page: no permission request and no Hub request", async () => {
    const browser = stubBrowser();
    const hub = fakePushHub();
    mount();
    await screen.findByRole("button", { name: en.enable });
    fireEvent.change(screen.getByLabelText(en.deviceName), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: en.enable }));
    expect(await screen.findByText(en.deviceNameRequired)).toBeInTheDocument();
    expect(browser.requestPermission).not.toHaveBeenCalled();
    expect(hub.count("POST", /./)).toBe(0);
  });

  test("a permission refused in the prompt subscribes nothing, registers nothing and shows the how-to", async () => {
    const browser = stubBrowser({ answer: "denied" });
    const hub = fakePushHub();
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.enable }));
    expect(await screen.findByText(en.denied)).toBeInTheDocument();
    expect(browser.subscribe).not.toHaveBeenCalled();
    expect(hub.count("POST", /./)).toBe(0);
    expect(enableButton()).not.toBeInTheDocument();
    // The button that had focus is gone: the result is announced and focus goes to it.
    const announcer = screen.getByTestId("push-announcer");
    expect(announcer).toHaveTextContent(en.deniedNotice);
    await waitFor(() => expect(announcer).toHaveFocus());
  });

  test("a prompt closed without an answer leaves the page off and says so", async () => {
    const browser = stubBrowser({ answer: "default" });
    const hub = fakePushHub();
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.enable }));
    expect(await screen.findByText(en.permissionDismissed)).toBeInTheDocument();
    expect(browser.subscribe).not.toHaveBeenCalled();
    expect(hub.count("POST", /./)).toBe(0);
    expect(screen.getByRole("button", { name: en.enable })).toBeEnabled();
  });

  for (const [name, answer, text] of [
    ["the Hub refuses (device limit)", () => failure("subscription-limit-reached", 409), en.limitReached],
    ["the Hub refuses the push address", () => failure("push-endpoint-refused", 400), en.endpointRefused],
    ["the reply is lost", () => Promise.reject(new TypeError("network down")) as Promise<Response>, en.enableFailed],
  ] as const)
    test(`when ${name}, the browser subscription is removed again, the error is shown and the page stays off`, async () => {
      const browser = stubBrowser();
      const hub = fakePushHub({ devices: [phone] });
      hub.intercept = (call) => (call.method === "POST" ? answer() : undefined);
      mount();
      fireEvent.click(await screen.findByRole("button", { name: en.enable }));
      expect(await screen.findByRole("alert")).toHaveTextContent(text);
      expect(browser.subscribe).toHaveBeenCalledTimes(1);
      expect(browser.unsubscribe).toHaveBeenCalledTimes(1);
      expect(browser.state.subscription).toBeNull();
      expect(screen.getByRole("button", { name: en.enable })).toBeEnabled();
      expect(within(row("d-phone")).queryByText(en.thisDevice)).not.toBeInTheDocument();
      expect(screen.getAllByTestId(/^push-device-d-/)).toHaveLength(1);
    });

  test("a browser that fails to subscribe shows the error and sends nothing to the Hub", async () => {
    const browser = stubBrowser({ subscribeError: new Error("no active worker") });
    const hub = fakePushHub();
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.enable }));
    expect(await screen.findByRole("alert")).toHaveTextContent(en.enableBrowserFailed);
    expect(hub.count("POST", /./)).toBe(0);
    expect(browser.unsubscribe).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: en.enable })).toBeEnabled();
  });

  test("a refusal that arrives after the page was left still removes the browser subscription", async () => {
    const browser = stubBrowser();
    const hub = fakePushHub();
    let release: (response: Response) => void = () => undefined;
    hub.intercept = (call) =>
      call.method === "POST"
        ? new Promise<Response>((resolve) => {
            release = resolve;
          })
        : undefined;
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const view = mount();
    fireEvent.click(await screen.findByRole("button", { name: en.enable }));
    await waitFor(() => expect(hub.count("POST", /subscriptions/)).toBe(1));
    view.unmount();
    release(failure("subscription-limit-reached", 409));
    await waitFor(() => expect(browser.unsubscribe).toHaveBeenCalledTimes(1));
    expect(browser.state.subscription).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("notifications page: on", () => {
  test("opening marks this device and no other, and registers nothing", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [phone, thisDevice] });
    mount();
    expect(await within(await screen.findByTestId("push-device-d-this")).findByText(en.thisDevice)).toBeInTheDocument();
    expect(within(row("d-phone")).queryByText(en.thisDevice)).not.toBeInTheDocument();
    expect(screen.getByText(en.on)).toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
    await act(async () => undefined);
    expect(hub.count("POST", /./)).toBe(0);
    expect(browser.requestPermission).not.toHaveBeenCalled();
  });

  test("Disable removes the Hub row, unsubscribes this browser and the page becomes off", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [phone, thisDevice] });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.disable }));
    expect(await screen.findByRole("button", { name: en.enable })).toBeInTheDocument();
    expect(hub.count("DELETE", /\/hub\/v1\/push\/subscriptions\/d-this$/)).toBe(1);
    expect(browser.unsubscribe).toHaveBeenCalledTimes(1);
    expect(browser.state.subscription).toBeNull();
    expect(screen.queryByTestId("push-device-d-this")).not.toBeInTheDocument();
    expect(screen.getByText("Phone")).toBeInTheDocument();
    expect(screen.getByTestId("push-announcer")).toHaveTextContent(en.disabledNotice);
    await waitFor(() => expect(screen.getByTestId("push-announcer")).toHaveFocus());
    // The page must not register the device again behind the person's back.
    await act(async () => undefined);
    expect(hub.count("POST", /./)).toBe(0);
  });

  test("a failed Disable shows the error, keeps the device on, leaves the browser subscribed and re-reads the list", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [thisDevice] });
    hub.intercept = (call) => (call.method === "DELETE" ? failure("internal-error", 500) : undefined);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.disable }));
    expect(await within(row("d-this")).findByRole("alert")).toHaveTextContent(en.disableFailed);
    expect(browser.unsubscribe).not.toHaveBeenCalled();
    expect(browser.state.subscription).not.toBeNull();
    expect(within(row("d-this")).getByText(en.thisDevice)).toBeInTheDocument();
    expect(screen.getByText(en.on)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: en.disable })).toBeEnabled();
    await waitFor(() => expect(hub.count("GET", /\/push\/subscriptions$/)).toBe(2));
  });

  test("a device the Hub no longer has is treated as revoked, not as a failure", async () => {
    stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [phone, thisDevice] });
    hub.intercept = (call) => {
      if (call.method !== "DELETE") return undefined;
      hub.devices = hub.devices.filter((item) => item.id !== "d-phone");
      return failure("not-found", 404);
    };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Phone" }));
    await waitFor(() => expect(screen.queryByText("Phone")).not.toBeInTheDocument());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByTestId("push-announcer")).toHaveTextContent("Phone");
  });

  test("Disable asks the Hub first and the browser second", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [thisDevice] });
    const order: string[] = [];
    browser.unsubscribe.mockImplementationOnce(async () => {
      order.push("browser");
      browser.state.subscription = null;
      return true;
    });
    hub.intercept = (call) => {
      if (call.method === "DELETE") order.push("hub");
      return undefined;
    };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.disable }));
    await screen.findByRole("button", { name: en.enable });
    expect(order).toEqual(["hub", "browser"]);
  });

  test("a browser that keeps its subscription on Disable leaves the device off, says so in the status, and the page offers to remove what the browser kept", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    browser.unsubscribe.mockResolvedValueOnce(false);
    const hub = fakePushHub({ devices: [thisDevice] });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.disable }));
    const announcer = screen.getByTestId("push-announcer");
    await waitFor(() => expect(announcer).toHaveTextContent(en.browserKept));
    await waitFor(() => expect(announcer).toHaveFocus());
    expect(hub.devices).toEqual([]);
    expect(screen.queryByTestId("push-device-d-this")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    // The Hub sends nothing here and nothing registers the device again; the page names what the browser still holds.
    expect(screen.getByText(en.held)).toBeInTheDocument();
    expect(screen.queryByText(en.off)).not.toBeInTheDocument();
    await act(async () => undefined);
    expect(hub.count("POST", /./)).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: en.removeHeld }));
    expect(await screen.findByText(en.off)).toBeInTheDocument();
    expect(browser.state.subscription).toBeNull();
    expect(hub.count("POST", /./)).toBe(0);
  });

  test("revoking another device leaves this device on and subscribed", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [phone, thisDevice] });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Revoke: Phone" }));
    await waitFor(() => expect(screen.queryByText("Phone")).not.toBeInTheDocument());
    expect(hub.count("DELETE", /d-phone$/)).toBe(1);
    expect(browser.unsubscribe).not.toHaveBeenCalled();
    expect(within(row("d-this")).getByText(en.thisDevice)).toBeInTheDocument();
  });

  test("a browser subscription the Hub does not list is not registered on open: the page says what the browser holds, with Enable", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [phone] });
    mount();
    expect(await screen.findByRole("button", { name: en.enable })).toBeEnabled();
    expect(screen.getByText(en.held)).toBeInTheDocument();
    expect(screen.queryByText(en.off)).not.toBeInTheDocument();
    expect(within(row("d-phone")).queryByText(en.thisDevice)).not.toBeInTheDocument();
    await waitFor(() => expect(hub.count("GET", /\/push\/subscriptions$/)).toBeGreaterThanOrEqual(1));
    await act(async () => undefined);
    expect(hub.count("POST", /./)).toBe(0);
    expect(hub.devices).toEqual([phone]);
    expect(browser.requestPermission).not.toHaveBeenCalled();
    expect(browser.unsubscribe).not.toHaveBeenCalled();
  });

  test("a device revoked from another device stays revoked when its own page is opened again", async () => {
    stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [phone, thisDevice] });
    const first = mount();
    await screen.findByText(en.on);
    first.unmount();
    // The revoke on the other device removes the Hub row only; this browser keeps its subscription.
    hub.devices = [phone];
    mount();
    expect(await screen.findByRole("button", { name: en.enable })).toBeInTheDocument();
    await act(async () => undefined);
    expect(hub.count("POST", /./)).toBe(0);
    expect(hub.devices).toEqual([phone]);
  });

  test("an endpoint that is not in the form the Hub stores is still recognised as this device", async () => {
    // The Hub lists the digest of the parsed address without a fragment: lower-case host, no default port.
    stubBrowser({ permission: "granted", endpoint: "https://PUSH.example.test:443/send/this-device#x" });
    const hub = fakePushHub({ devices: [phone, thisDevice] });
    mount();
    expect(await within(await screen.findByTestId("push-device-d-this")).findByText(en.thisDevice)).toBeInTheDocument();
    expect(screen.getByText(en.on)).toBeInTheDocument();
    expect(screen.queryByText(en.held)).not.toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
    await act(async () => undefined);
    expect(hub.count("POST", /./)).toBe(0);
  });
});

describe("notifications page: the browser holds a subscription the Hub does not list for this person", () => {
  const heldBlock = () => screen.getByTestId("push-this-device-held");
  const creates = (hub: ReturnType<typeof fakePushHub>) => hub.calls.filter((call) => call.method === "POST").map((call) => call.body);
  const people = [
    ["an operator", second, undefined],
    ["a reviewer", reviewer, silentRole],
  ] as const;

  test("a second person does not take over the first person's push address on open, and is told what the browser holds", async () => {
    stubBrowser({ permission: "granted", endpoint: here });
    // The Hub lists a person's own devices only: the first person's row is not in the second person's list.
    const hub = fakePushHub({ others: [thisDevice] });
    mount(second);
    expect(await screen.findByText(en.held)).toBeInTheDocument();
    await screen.findByText(en.empty);
    expect(screen.getByText(en.heldEnable)).toBeInTheDocument();
    expect(screen.queryByText(en.off)).not.toBeInTheDocument();
    expect(screen.queryByText(en.on)).not.toBeInTheDocument();
    expect(within(heldBlock()).getByRole("button", { name: en.enable })).toBeEnabled();
    expect(within(heldBlock()).getByRole("button", { name: en.removeHeld })).toBeEnabled();
    await act(async () => undefined);
    expect(hub.count("POST", /./)).toBe(0);
    expect(hub.others).toEqual([thisDevice]);
  });

  test("a reviewer is told the same and gets the remove control, with no Enable form", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ others: [thisDevice], config: silentRole });
    mount(reviewer);
    expect(await screen.findByText(en.roleReceivesNone)).toBeInTheDocument();
    expect(await screen.findByText(en.held)).toBeInTheDocument();
    expect(within(heldBlock()).getByRole("button", { name: en.removeHeld })).toBeEnabled();
    expect(enableButton()).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.deviceName)).not.toBeInTheDocument();
    expect(screen.queryByText(en.heldEnable)).not.toBeInTheDocument();
    await act(async () => undefined);
    expect(hub.count("POST", /./)).toBe(0);
    expect(browser.unsubscribe).not.toHaveBeenCalled();
  });

  for (const [who, principal, config] of people)
    test(`Remove from this browser, pressed by ${who}, unsubscribes the browser and calls no Hub route`, async () => {
      const browser = stubBrowser({ permission: "granted", endpoint: here });
      const hub = fakePushHub({ others: [thisDevice], ...(config ? { config } : {}) });
      mount(principal);
      const button = await screen.findByRole("button", { name: en.removeHeld });
      await screen.findByText(en.empty);
      await act(async () => undefined);
      const before = hub.calls.length;
      fireEvent.click(button);
      const announcer = screen.getByTestId("push-announcer");
      await waitFor(() => expect(announcer).toHaveTextContent(en.heldRemoved));
      await waitFor(() => expect(announcer).toHaveFocus());
      expect(browser.unsubscribe).toHaveBeenCalledTimes(1);
      expect(browser.state.subscription).toBeNull();
      expect(screen.queryByText(en.held)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: en.removeHeld })).not.toBeInTheDocument();
      expect(screen.getByText(config ? en.roleReceivesNone : en.off)).toBeInTheDocument();
      await act(async () => undefined);
      expect(hub.calls.length).toBe(before);
      expect(hub.others).toEqual([thisDevice]);
    });

  test("a browser that does not remove it says so, keeps the text and keeps focus on the control", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    browser.unsubscribe.mockResolvedValueOnce(false);
    fakePushHub({ others: [thisDevice] });
    mount(second);
    fireEvent.click(await screen.findByRole("button", { name: en.removeHeld }));
    expect(await within(heldBlock()).findByRole("alert")).toHaveTextContent(en.removeHeldFailed);
    expect(screen.getByText(en.held)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("button", { name: en.removeHeld })).toHaveFocus());
    expect(browser.state.subscription?.endpoint).toBe(here);
  });

  test("Enable does not register what the browser held: it unsubscribes that, subscribes anew and registers the new address", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ others: [thisDevice] });
    mount(second);
    await screen.findByText(en.held);
    fireEvent.click(screen.getByRole("button", { name: en.enable }));
    const mine = await screen.findByTestId("push-device-d-new-1");
    expect(within(mine).getByText(en.thisDevice)).toBeInTheDocument();
    expect(screen.getByText(en.on)).toBeInTheDocument();
    expect(creates(hub)).toEqual([{ endpoint: fresh, keys: browserKeys, deviceName: "Linux", locale: "en" }]);
    expect(browser.unsubscribe).toHaveBeenCalledTimes(1);
    expect(browser.subscribe).toHaveBeenCalledTimes(1);
    expect(browser.unsubscribe.mock.invocationCallOrder[0]!).toBeLessThan(browser.subscribe.mock.invocationCallOrder[0]!);
    expect(browser.state.subscription?.endpoint).toBe(fresh);
    // The first person's row was not moved: the Hub still holds it, for an address that is now dead at the push service.
    expect(hub.takeovers).toEqual([]);
    expect(hub.others).toEqual([thisDevice]);
  });

  test("a create the Hub refuses after that leaves the browser with no subscription", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ others: [thisDevice] });
    hub.intercept = (call) => (call.method === "POST" ? failure("subscription-limit-reached", 409) : undefined);
    mount(second);
    await screen.findByText(en.held);
    fireEvent.click(screen.getByRole("button", { name: en.enable }));
    expect(await screen.findByRole("alert")).toHaveTextContent(en.limitReached);
    expect(creates(hub)).toMatchObject([{ endpoint: fresh }]);
    // Once for what the browser held, once for the subscription this press made.
    expect(browser.unsubscribe).toHaveBeenCalledTimes(2);
    expect(browser.state.subscription).toBeNull();
    expect(screen.getByText(en.off)).toBeInTheDocument();
    expect(screen.queryByText(en.held)).not.toBeInTheDocument();
    expect(hub.others).toEqual([thisDevice]);
  });

  test("when the browser does not let go of what it held, Enable registers nothing and releases nothing more", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    browser.unsubscribe.mockResolvedValueOnce(false);
    const hub = fakePushHub({ others: [thisDevice] });
    mount(second);
    await screen.findByText(en.held);
    fireEvent.click(screen.getByRole("button", { name: en.enable }));
    expect(await screen.findByRole("alert")).toHaveTextContent(en.removeHeldFailed);
    expect(hub.count("POST", /./)).toBe(0);
    expect(browser.subscribe).not.toHaveBeenCalled();
    expect(browser.unsubscribe).toHaveBeenCalledTimes(1);
    expect(browser.state.subscription?.endpoint).toBe(here);
    expect(screen.getByText(en.held)).toBeInTheDocument();
  });

  test("a browser that hands out the held address again is not registered with it", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here, nextEndpoint: here });
    const hub = fakePushHub({ others: [thisDevice] });
    mount(second);
    await screen.findByText(en.held);
    fireEvent.click(screen.getByRole("button", { name: en.enable }));
    expect(await screen.findByRole("alert")).toHaveTextContent(en.enableBrowserFailed);
    expect(hub.count("POST", /./)).toBe(0);
    expect(hub.takeovers).toEqual([]);
    // The press made that subscription, so the press releases it.
    expect(browser.state.subscription).toBeNull();
  });

  test("a subscription the browser got after the page was opened is not registered either", async () => {
    const browser = stubBrowser({ permission: "granted" });
    const hub = fakePushHub({ others: [thisDevice] });
    mount(second);
    const button = await screen.findByRole("button", { name: en.enable });
    expect(screen.getByText(en.off)).toBeInTheDocument();
    browser.hold(here);
    fireEvent.click(button);
    expect(await screen.findByText(en.on)).toBeInTheDocument();
    expect(creates(hub)).toMatchObject([{ endpoint: fresh }]);
    expect(browser.unsubscribe).toHaveBeenCalledTimes(1);
    expect(hub.takeovers).toEqual([]);
  });

  test("a subscription the browser got after the page was opened, which the Hub lists for this person, is shown as on with no new create", async () => {
    const browser = stubBrowser({ permission: "granted" });
    const hub = fakePushHub({ devices: [thisDevice] });
    mount();
    const button = await screen.findByRole("button", { name: en.enable });
    await screen.findByTestId("push-device-d-this");
    browser.hold(here);
    fireEvent.click(button);
    expect(await screen.findByText(en.on)).toBeInTheDocument();
    expect(within(row("d-this")).getByText(en.thisDevice)).toBeInTheDocument();
    expect(hub.count("POST", /./)).toBe(0);
    expect(browser.unsubscribe).not.toHaveBeenCalled();
    expect(browser.subscribe).not.toHaveBeenCalled();
  });
});

describe("notifications page: the browser's one subscription is shared by every tab", () => {
  const otherTab = "https://push.example.test/send/other-tab";
  /** Holds the answer of one request until the test releases it. */
  function held(hub: ReturnType<typeof fakePushHub>, method: string, pattern: RegExp) {
    let release: (response: Response | undefined) => void = () => undefined;
    const answer = new Promise<Response | undefined>((resolve) => (release = resolve));
    const before = hub.intercept;
    let taken = false;
    hub.intercept = (call) => {
      if (!taken && call.method === method && pattern.test(call.url)) {
        taken = true;
        // Released with nothing, the fake Hub answers the call itself.
        return answer.then((response) => response ?? fakeAnswer(hub, call));
      }
      return before?.(call);
    };
    return { release: (response?: Response) => release(response) };
  }
  /** What the fake Hub answers a revoke the test let through. */
  function fakeAnswer(hub: ReturnType<typeof fakePushHub>, call: Call): Response {
    const id = decodeURIComponent(call.url.split("/").at(-1)!);
    const subscription = hub.devices.find((item) => item.id === id);
    if (!subscription) return failure("not-found", 404);
    hub.devices = hub.devices.filter((item) => item !== subscription);
    return reply({ subscription });
  }

  test("a failed Enable releases only the subscription it made: one another tab made meanwhile stays", async () => {
    const browser = stubBrowser({ permission: "granted" });
    const hub = fakePushHub();
    const create = held(hub, "POST", /\/push\/subscriptions$/);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.enable }));
    await waitFor(() => expect(hub.count("POST", /\/push\/subscriptions$/)).toBe(1));
    // While the Hub is answering, another tab of the profile disables and enables: the browser now holds its subscription.
    browser.hold(otherTab);
    create.release(failure("subscription-limit-reached", 409));
    expect(await screen.findByRole("alert")).toHaveTextContent(en.limitReached);
    expect(browser.unsubscribe).not.toHaveBeenCalled();
    expect(browser.state.subscription?.endpoint).toBe(otherTab);
  });

  test("Disable releases only this row's subscription: one another tab made while the Hub answered stays", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [thisDevice] });
    const revoke = held(hub, "DELETE", /\/push\/subscriptions\/d-this$/);
    mount();
    fireEvent.click(await within(await screen.findByTestId("push-device-d-this")).findByRole("button", { name: en.disable }));
    await waitFor(() => expect(hub.count("DELETE", /d-this$/)).toBe(1));
    browser.hold(otherTab);
    revoke.release();
    await waitFor(() => expect(screen.queryByTestId("push-device-d-this")).not.toBeInTheDocument());
    expect(browser.unsubscribe).not.toHaveBeenCalled();
    expect(browser.state.subscription?.endpoint).toBe(otherTab);
    // The page shows what the browser really holds: a subscription the Hub does not list for this person.
    expect(await screen.findByText(en.held)).toBeInTheDocument();
  });

  test("a create whose answer is lost after the Hub stored the row removes that row with the subscription", async () => {
    const browser = stubBrowser({ permission: "granted" });
    const hub = fakePushHub();
    hub.intercept = (call) => {
      if (call.method !== "POST" || !/\/push\/subscriptions$/.test(call.url)) return undefined;
      hub.devices = [device("d-ghost", "Linux", fresh)];
      return failure("internal-error", 500);
    };
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.enable }));
    expect(await screen.findByRole("alert")).toHaveTextContent(en.enableFailed);
    expect(browser.state.subscription).toBeNull();
    expect(hub.count("DELETE", /\/push\/subscriptions\/d-ghost$/)).toBe(1);
    expect(hub.devices).toEqual([]);
  });

  test("a create the Hub refused stored nothing, so no row is looked for", async () => {
    stubBrowser({ permission: "granted" });
    const hub = fakePushHub();
    hub.intercept = (call) => (call.method === "POST" ? failure("subscription-limit-reached", 409) : undefined);
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.enable }));
    expect(await screen.findByRole("alert")).toHaveTextContent(en.limitReached);
    expect(hub.count("DELETE", /./)).toBe(0);
  });

  test("with the device list not loaded, Enable reads it before it decides whose the held subscription is", async () => {
    const browser = stubBrowser({ permission: "granted" });
    const hub = fakePushHub({ devices: [thisDevice] });
    let healthy = false;
    hub.intercept = (call) =>
      !healthy && call.method === "GET" && /\/push\/subscriptions$/.test(call.url) ? failure("internal-error", 500) : undefined;
    mount();
    const button = await screen.findByRole("button", { name: en.enable });
    await screen.findByText(new RegExp(en.loadFailed));
    // Another tab registered this browser for this person; the page's own list never loaded.
    browser.hold(here);
    healthy = true;
    fireEvent.click(button);
    expect(await screen.findByText(en.on)).toBeInTheDocument();
    expect(browser.unsubscribe).not.toHaveBeenCalled();
    expect(browser.subscribe).not.toHaveBeenCalled();
    expect(hub.count("POST", /./)).toBe(0);
    expect(hub.devices).toEqual([thisDevice]);
  });

  test("while the device list cannot be read, Enable does not replace a subscription the browser holds", async () => {
    const browser = stubBrowser({ permission: "granted" });
    const hub = fakePushHub({ devices: [thisDevice] });
    hub.intercept = (call) =>
      call.method === "GET" && /\/push\/subscriptions$/.test(call.url) ? failure("internal-error", 500) : undefined;
    mount();
    const button = await screen.findByRole("button", { name: en.enable });
    await screen.findByText(new RegExp(en.loadFailed));
    browser.hold(here);
    fireEvent.click(button);
    await waitFor(() => expect(hub.count("GET", /\/push\/subscriptions$/)).toBeGreaterThan(1));
    await waitFor(() => expect(screen.queryByRole("button", { name: en.enabling })).not.toBeInTheDocument());
    expect(browser.unsubscribe).not.toHaveBeenCalled();
    expect(browser.subscribe).not.toHaveBeenCalled();
    expect(hub.count("POST", /./)).toBe(0);
    expect(browser.state.subscription?.endpoint).toBe(here);
  });

  describe("a browser that rejects the request for the turn between tabs", () => {
    beforeEach(() => {
      Object.defineProperty(navigator, "locks", {
        configurable: true,
        value: { request: () => Promise.reject(new Error("the lock manager refused")) },
      });
    });
    afterEach(() => {
      Reflect.deleteProperty(navigator, "locks");
    });

    test("Enable says the browser could not subscribe and can be pressed again", async () => {
      const browser = stubBrowser({ permission: "granted" });
      const hub = fakePushHub();
      mount();
      fireEvent.click(await screen.findByRole("button", { name: en.enable }));
      expect(await screen.findByRole("alert")).toHaveTextContent(en.enableBrowserFailed);
      const button = screen.getByRole("button", { name: en.enable });
      expect(button).toBeEnabled();
      await waitFor(() => expect(button).toHaveFocus());
      expect(browser.subscribe).not.toHaveBeenCalled();
      expect(hub.count("POST", /./)).toBe(0);
    });

    test("Remove from this browser says it was not removed and neither it nor Enable stays blocked", async () => {
      const browser = stubBrowser({ permission: "granted", endpoint: here });
      fakePushHub({ others: [thisDevice] });
      mount(second);
      fireEvent.click(await screen.findByRole("button", { name: en.removeHeld }));
      expect(await screen.findByRole("alert")).toHaveTextContent(en.removeHeldFailed);
      const button = screen.getByRole("button", { name: en.removeHeld });
      expect(button).toBeEnabled();
      await waitFor(() => expect(button).toHaveFocus());
      expect(screen.getByRole("button", { name: en.enable })).toBeEnabled();
      expect(browser.unsubscribe).not.toHaveBeenCalled();
      expect(browser.state.subscription?.endpoint).toBe(here);
    });
  });
});

describe("notifications page: a role the Hub does not notify", () => {
  const config = silentRole;

  test("a reviewer is told the role receives nothing and gets no Enable form, and the browser is asked for nothing", async () => {
    const browser = stubBrowser();
    const hub = fakePushHub({ devices: [], config });
    mount(reviewer);
    expect(await screen.findByText(en.roleReceivesNone)).toBeInTheDocument();
    await screen.findByText(en.empty);
    expect(enableButton()).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.deviceName)).not.toBeInTheDocument();
    expect(screen.queryByText(en.off)).not.toBeInTheDocument();
    expect(screen.queryByText(en.on)).not.toBeInTheDocument();
    await act(async () => undefined);
    expect(browser.requestPermission).not.toHaveBeenCalled();
    expect(browser.subscribe).not.toHaveBeenCalled();
    expect(hub.count("POST", /./)).toBe(0);
  });

  test("devices the person registered earlier are listed and can be removed, this browser's included", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [phone, thisDevice], config });
    mount(reviewer);
    expect(await screen.findByText(en.roleReceivesNone)).toBeInTheDocument();
    expect(await within(await screen.findByTestId("push-device-d-this")).findByText(en.thisDevice)).toBeInTheDocument();
    expect(screen.queryByText(en.on)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Revoke: Phone" }));
    await waitFor(() => expect(screen.queryByText("Phone")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: en.disable }));
    await waitFor(() => expect(screen.queryByTestId("push-device-d-this")).not.toBeInTheDocument());
    expect(hub.devices).toEqual([]);
    expect(browser.unsubscribe).toHaveBeenCalledTimes(1);
    expect(screen.getByText(en.roleReceivesNone)).toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
    expect(hub.count("POST", /./)).toBe(0);
  });

  test("an answer that says the person receives notifications shows the Enable form", async () => {
    stubBrowser();
    fakePushHub({ config: { ...config, receives: true } });
    mount();
    expect(await screen.findByRole("button", { name: en.enable })).toBeInTheDocument();
    expect(screen.queryByText(en.roleReceivesNone)).not.toBeInTheDocument();
  });
});

describe("notifications page: the state of this device is not known", () => {
  test("a device list that failed to load says so, offers neither Enable nor the off text, and its retry shows the answer", async () => {
    stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [thisDevice] });
    let healthy = false;
    hub.intercept = (call) => (call.url.endsWith("/push/subscriptions") && !healthy ? failure("internal-error", 500) : undefined);
    mount();
    const unknown = await screen.findByTestId("push-this-device-unknown");
    expect(unknown).toHaveTextContent(en.unknown);
    expect(screen.queryByText(en.off)).not.toBeInTheDocument();
    expect(screen.queryByText(en.on)).not.toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.deviceName)).not.toBeInTheDocument();
    healthy = true;
    fireEvent.click(within(unknown).getByRole("button", { name: en.recheck }));
    expect(await screen.findByText(en.on, { selector: "p" })).toBeInTheDocument();
    expect(screen.queryByTestId("push-this-device-unknown")).not.toBeInTheDocument();
    expect(hub.count("POST", /./)).toBe(0);
  });

  test("the check of this device and the retry of the list have different names, one each", async () => {
    stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [thisDevice] });
    hub.intercept = (call) => (call.url.endsWith("/push/subscriptions") ? failure("internal-error", 500) : undefined);
    mount();
    await screen.findByTestId("push-this-device-unknown");
    expect(screen.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: en.recheck })).toHaveLength(1);
    const names = screen.getAllByRole("button").map((button) => button.textContent);
    expect(new Set(names).size).toBe(names.length);
  });

  for (const [outcome, devices, text] of [
    ["on", [thisDevice], en.on],
    ["held by the browser and not listed", [phone], en.held],
  ] as const)
    test(`a check that finds the device ${outcome} announces it and moves focus to the status`, async () => {
      stubBrowser({ permission: "granted", endpoint: here });
      const hub = fakePushHub({ devices: [...devices] });
      let healthy = false;
      hub.intercept = (call) => (call.url.endsWith("/push/subscriptions") && !healthy ? failure("internal-error", 500) : undefined);
      mount();
      const unknown = await screen.findByTestId("push-this-device-unknown");
      const announcer = screen.getByTestId("push-announcer");
      expect(announcer).toHaveTextContent("");
      healthy = true;
      const button = within(unknown).getByRole("button", { name: en.recheck });
      button.focus();
      fireEvent.click(button);
      await waitFor(() => expect(announcer).toHaveTextContent(text));
      await waitFor(() => expect(announcer).toHaveFocus());
      expect(screen.queryByTestId("push-this-device-unknown")).not.toBeInTheDocument();
    });

  test("a check that fails again says so in the status and puts focus back on the control", async () => {
    stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [thisDevice] });
    hub.intercept = (call) => (call.url.endsWith("/push/subscriptions") ? failure("internal-error", 500) : undefined);
    mount();
    const first = within(await screen.findByTestId("push-this-device-unknown")).getByRole("button", { name: en.recheck });
    const announcer = screen.getByTestId("push-announcer");
    first.focus();
    fireEvent.click(first);
    await waitFor(() => expect(announcer).toHaveTextContent(en.unknown));
    await waitFor(() => expect(screen.getByRole("button", { name: en.recheck })).toHaveFocus());
    expect(document.activeElement).not.toBe(document.body);
    expect(hub.count("GET", /\/push\/subscriptions$/)).toBeGreaterThanOrEqual(2);
  });

  test("with no subscription in the browser a failed device list still leaves the device off, with Enable", async () => {
    stubBrowser();
    const hub = fakePushHub();
    hub.intercept = (call) => (call.url.endsWith("/push/subscriptions") ? failure("internal-error", 500) : undefined);
    mount();
    expect(await screen.findByRole("button", { name: en.enable })).toBeInTheDocument();
    expect(screen.getByText(en.off)).toBeInTheDocument();
  });

  test("while Disable is in flight the page says so and offers neither Enable nor Disable, also after the Hub has answered", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    let letGo: (released: boolean) => void = () => undefined;
    browser.unsubscribe.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          letGo = (released) => {
            browser.state.subscription = null;
            resolve(released);
          };
        }),
    );
    const hub = fakePushHub({ devices: [phone, thisDevice] });
    let release: () => void = () => undefined;
    hub.intercept = (call) =>
      call.method === "DELETE"
        ? new Promise<Response>((resolve) => {
            release = () => resolve(reply({ subscription: thisDevice }));
          })
        : undefined;
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.disable }));
    // The Hub has not answered yet.
    expect(await screen.findByText(en.disabling)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: en.disable })).toBeDisabled();
    expect(enableButton()).not.toBeInTheDocument();
    expect(screen.queryByText(en.on)).not.toBeInTheDocument();
    await waitFor(() => expect(hub.count("DELETE", /d-this$/)).toBe(1));
    expect(browser.unsubscribe).not.toHaveBeenCalled();
    hub.intercept = undefined;
    hub.devices = [phone];
    release();
    // The Hub row is gone and the browser has not released its subscription yet.
    await waitFor(() => expect(browser.unsubscribe).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(screen.getByText(en.disabling)).toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
    expect(screen.queryByText(en.off)).not.toBeInTheDocument();
    letGo(true);
    expect(await screen.findByRole("button", { name: en.enable })).toBeEnabled();
    expect(screen.queryByText(en.disabling)).not.toBeInTheDocument();
    expect(hub.count("POST", /./)).toBe(0);
  });
});

describe("notifications page: no service worker of the application", () => {
  /** Lets the page's wait for a worker run out. Only the timers are faked, so the Hub answers as usual. */
  const untilTheWaitEnds = async (run: () => void) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    run();
    await act(() => vi.advanceTimersByTimeAsync(WORKER_WAIT_MS - 100));
    const before = screen.queryByText(en.noWorker);
    await act(() => vi.advanceTimersByTimeAsync(200));
    vi.useRealTimers();
    return before;
  };

  test("says notifications cannot be enabled here once the wait for the worker has ended, shows no Enable form and never asks for the permission", async () => {
    const browser = stubBrowser({ registration: false });
    const hub = fakePushHub({ devices: [phone] });
    const before = await untilTheWaitEnds(() => void mount());
    // Not before the wait is over: a worker that is still being registered must not be reported as missing.
    expect(before).toBeNull();
    expect(await screen.findByText(en.noWorker)).toBeInTheDocument();
    expect(await screen.findByText("Phone")).toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
    expect(screen.queryByLabelText(en.deviceName)).not.toBeInTheDocument();
    expect(screen.queryByText(en.off)).not.toBeInTheDocument();
    await act(async () => undefined);
    expect(browser.requestPermission).not.toHaveBeenCalled();
    expect(browser.subscribe).not.toHaveBeenCalled();
    expect(hub.count("POST", /./)).toBe(0);
  });

  test("a worker that is registered only after the page opened, as on a first load, is waited for: the sentence is never shown", async () => {
    const browser = stubBrowser({ registration: false });
    fakePushHub({ devices: [phone] });
    mount();
    // The Hub has answered; the page is still waiting for the browser.
    expect(await screen.findByText("Phone")).toBeInTheDocument();
    await act(async () => undefined);
    expect(screen.queryByText(en.noWorker)).not.toBeInTheDocument();
    expect(enableButton()).not.toBeInTheDocument();
    await act(async () => browser.install());
    expect(await screen.findByRole("button", { name: en.enable })).toBeEnabled();
    expect(screen.queryByText(en.noWorker)).not.toBeInTheDocument();
    expect(browser.requestPermission).not.toHaveBeenCalled();
  });

  test("a worker that arrives after the sentence was shown replaces it with the Enable form", async () => {
    const browser = stubBrowser({ registration: false });
    fakePushHub();
    await untilTheWaitEnds(() => void mount());
    expect(await screen.findByText(en.noWorker)).toBeInTheDocument();
    await act(async () => browser.install());
    expect(await screen.findByRole("button", { name: en.enable })).toBeEnabled();
    expect(screen.queryByText(en.noWorker)).not.toBeInTheDocument();
  });
});

describe("notifications page: the device list", () => {
  test("says it is loading before the Hub answers", async () => {
    stubBrowser();
    const hub = fakePushHub();
    hub.intercept = (call) => (call.url.endsWith("/push/subscriptions") ? new Promise<Response>(() => undefined) : undefined);
    mount();
    expect(await screen.findByTestId("push-devices-loading")).toBeInTheDocument();
  });

  test("a failed load shows the error with a retry, and retry re-reads", async () => {
    stubBrowser();
    const hub = fakePushHub({ devices: [phone] });
    let healthy = false;
    hub.intercept = (call) => (call.url.endsWith("/push/subscriptions") && !healthy ? failure("internal-error", 500) : undefined);
    mount();
    const alert = (await screen.findByText(new RegExp(en.loadFailed.replace(/\./g, "\\.")))).closest("[role=alert]") as HTMLElement;
    expect(screen.queryByText("Phone")).not.toBeInTheDocument();
    healthy = true;
    fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("Phone")).toBeInTheDocument();
    expect(hub.count("GET", /\/push\/subscriptions$/)).toBe(2);
  });

  test("shows when a device was added and when it last got a notification", async () => {
    stubBrowser();
    fakePushHub({ devices: [{ ...phone, lastDeliveredAt: "2026-12-05T08:30:00.000Z" }, device("d-tab", "Tablet", "https://push.example.test/send/tab")] });
    mount();
    expect(await within(await screen.findByTestId("push-device-d-phone")).findByText(/^Last notification /)).toBeInTheDocument();
    expect(within(row("d-phone")).getByText(/^Added /)).toBeInTheDocument();
    expect(within(row("d-tab")).getByText(en.neverDelivered)).toBeInTheDocument();
  });
});

describe("notifications page: browser stores", () => {
  test("enabling and disabling write nothing of the subscription to localStorage, sessionStorage, IndexedDB or the Cache API", async () => {
    const indexedOpen = vi.fn(() => ({}));
    const cachePut = vi.fn(async () => undefined);
    const cachesOpen = vi.fn(async () => ({ put: cachePut, add: cachePut, addAll: cachePut }));
    stubBrowser();
    vi.stubGlobal("indexedDB", { open: indexedOpen });
    vi.stubGlobal("caches", { open: cachesOpen });
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const hub = fakePushHub({ devices: [phone] });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.enable }));
    fireEvent.click(await screen.findByRole("button", { name: en.disable }));
    await screen.findByRole("button", { name: en.enable });
    // Both steps really happened against the Hub routes.
    expect(hub.count("POST", /subscriptions$/)).toBe(1);
    expect(hub.count("DELETE", /subscriptions\//)).toBe(1);
    const marks = [fresh, digestOf(fresh), browserKeys.p256dh, browserKeys.auth, "d-new-1", "d-phone"];
    const leaks = (text: string) => marks.filter((mark) => text.includes(mark));
    expect(leaks(JSON.stringify(setItem.mock.calls))).toEqual([]);
    expect(Object.keys({ ...sessionStorage })).toEqual([]);
    expect(Object.keys({ ...localStorage }).filter((key) => key !== "keryx.hub.locale")).toEqual([]);
    expect(leaks(JSON.stringify(useDraftStore.getState().drafts))).toEqual([]);
    expect(indexedOpen).not.toHaveBeenCalled();
    expect(cachesOpen).not.toHaveBeenCalled();
    expect(cachePut).not.toHaveBeenCalled();
  });
});

describe("notifications page: layout contract", () => {
  for (const [language, text] of [["en", en], ["ru", ru]] as const)
    test(`every control is a named button or a labelled field in ${language}`, async () => {
      stubBrowser();
      fakePushHub({ devices: [phone] });
      await act(() => i18n.changeLanguage(language));
      mount();
      expect(await screen.findByRole("button", { name: text.enable })).toHaveAttribute("type", "button");
      expect(screen.getByLabelText(text.deviceName)).toBeInstanceOf(HTMLInputElement);
      expect(await screen.findByRole("button", { name: text.revoke + ": Phone" })).toHaveAttribute("type", "button");
      expect(screen.getByRole("heading", { level: 1, name: text.title })).toBeInTheDocument();
    });

  for (const [language, text] of [["en", en], ["ru", ru]] as const)
    test(`the unknown state has a named retry button and the states without a form have none in ${language}`, async () => {
      stubBrowser({ permission: "granted", endpoint: here });
      const hub = fakePushHub({ devices: [phone] });
      hub.intercept = (call) => (call.url.endsWith("/push/subscriptions") ? failure("internal-error", 500) : undefined);
      await act(() => i18n.changeLanguage(language));
      mount();
      const unknown = await screen.findByTestId("push-this-device-unknown");
      expect(unknown).toHaveTextContent(text.unknown);
      expect(within(unknown).getByRole("button", { name: text.recheck })).toHaveAttribute("type", "button");
      expect(screen.queryByRole("button", { name: text.enable })).not.toBeInTheDocument();
    });

  // jsdom applies no stylesheet and has no layout. These pin what keeps the state inside a 320 px screen in both
  // languages: sentences that break, buttons whose text wraps, and a row of buttons that wraps.
  for (const [language, text] of [["en", en], ["ru", ru]] as const)
    for (const [who, principal, config] of [["an operator", second, undefined], ["a reviewer", reviewer, silentRole]] as const)
      test(`the state of a subscription held by the browser, for ${who} in ${language}: breaking text and named buttons in a wrapping row`, async () => {
        stubBrowser({ permission: "granted", endpoint: here });
        fakePushHub({ others: [thisDevice], ...(config ? { config } : {}) });
        await act(() => i18n.changeLanguage(language));
        mount(principal);
        const block = await screen.findByTestId("push-this-device-held");
        const sentences = [text.held, ...(config ? [] : [text.heldEnable])];
        for (const sentence of sentences) expect(within(block).getByText(sentence)).toHaveClass("break-words");
        const names = [...(config ? [] : [text.enable]), text.removeHeld];
        const buttons = within(block).getAllByRole("button");
        expect(buttons.map((button) => button.textContent)).toEqual(names);
        for (const button of buttons) {
          expect(button).toHaveAttribute("type", "button");
          expect(button).toHaveClass("hub-button", "text-left");
          expect(button.className).not.toMatch(/nowrap|truncate/);
          expect(button.parentElement).toHaveClass("flex", "flex-wrap");
        }
        if (!config) expect(within(block).getByLabelText(text.deviceName)).toBeInstanceOf(HTMLInputElement);
      });

  test("a button of the application is at least 44 px high and wide at phone widths and never keeps its text on one line", () => {
    const rules = parseCssRules(readFileSync(path.resolve(__dirname, "../src/styles.css"), "utf8"));
    const forButton = rules.filter((rule) => selectorAlternatives(rule.selector).includes(".hub-button"));
    const touch = forButton.filter((rule) => rule.media.includes("@media (max-width: 767px), (pointer: coarse)"));
    expect(touch.map((rule) => [rule.decls.get("min-height"), rule.decls.get("min-width")])).toEqual([["44px", "44px"]]);
    expect(forButton.some((rule) => rule.decls.has("white-space") || rule.decls.has("overflow"))).toBe(false);
  });

  test("every new text exists in both languages and differs between them", () => {
    for (const key of [
      "roleReceivesNone",
      "noWorker",
      "unknown",
      "disabling",
      "deniedNotice",
      "browserKept",
      "recheck",
      "held",
      "heldEnable",
      "removeHeld",
      "removingHeld",
      "heldRemoved",
      "removeHeldFailed",
    ] as const) {
      expect(en[key].length, key).toBeGreaterThan(0);
      expect(ru[key].length, key).toBeGreaterThan(0);
      expect(ru[key], key).not.toBe(en[key]);
    }
  });
});

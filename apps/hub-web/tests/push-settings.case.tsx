import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import en from "../src/i18n/push.en";
import ru from "../src/i18n/push.ru";
import { resetClient } from "../src/api/client";
import { useDraftStore } from "../src/state/drafts";
import { PushSettingsView } from "../src/features/push/view";
import type { HubContextValue } from "../src/app/hub-context";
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
} from "./push-support";

const here = "https://push.example.test/send/this-device";
const fresh = "https://push.example.test/send/new";
const phone = device("d-phone", "Phone", "https://push.example.test/send/phone");
const thisDevice = device("d-this", "Work laptop", here);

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
    const hub = fakePushHub({ devices: [phone, laptop], config: { available: false, reason: "disabled" } });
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
    const hub = fakePushHub({ config: { available: false, reason: "disabled" } });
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

  test("a browser that keeps its subscription on Disable leaves the device off, says so in the status, and Enable uses it again", async () => {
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
    // What the page shows is what holds: the Hub sends nothing here, and nothing registers the device again.
    expect(screen.getByText(en.off)).toBeInTheDocument();
    await act(async () => undefined);
    expect(hub.count("POST", /./)).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: en.enable }));
    expect(await screen.findByText(en.on)).toBeInTheDocument();
    expect(hub.calls.find((call) => call.method === "POST")!.body).toMatchObject({ endpoint: here });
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

  test("a browser subscription the Hub does not list is not registered on open: the device is off, with Enable", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [phone] });
    mount();
    expect(await screen.findByRole("button", { name: en.enable })).toBeEnabled();
    expect(screen.getByText(en.off)).toBeInTheDocument();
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

  test("a second person in the same browser profile does not take over the first person's push address on open", async () => {
    stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [thisDevice] });
    // The Hub lists a person's own devices only: the second person's list is empty.
    hub.intercept = (call) => (call.method === "GET" && call.url.endsWith("/push/subscriptions") ? reply({ subscriptions: [] }) : undefined);
    mount({ ...personal, id: "cloudflare:second", email: "second@example.test", subject: "second-subject" });
    expect(await screen.findByRole("button", { name: en.enable })).toBeInTheDocument();
    await screen.findByText(en.empty);
    await act(async () => undefined);
    expect(hub.count("POST", /./)).toBe(0);
    expect(hub.devices).toEqual([thisDevice]);
  });

  test("Enable registers the subscription the browser already holds when the Hub does not list it", async () => {
    const browser = stubBrowser({ permission: "granted", endpoint: here });
    const hub = fakePushHub({ devices: [phone] });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: en.enable }));
    const mine = await screen.findByTestId("push-device-d-new-1");
    expect(within(mine).getByText(en.thisDevice)).toBeInTheDocument();
    expect(hub.count("POST", /\/hub\/v1\/push\/subscriptions$/)).toBe(1);
    expect(hub.calls.find((call) => call.method === "POST")!.body).toEqual({
      endpoint: here,
      keys: browserKeys,
      deviceName: "Linux",
      locale: "en",
    });
    expect(screen.getByText(en.on)).toBeInTheDocument();
    expect(browser.unsubscribe).not.toHaveBeenCalled();
  });
});

describe("notifications page: a role the Hub does not notify", () => {
  const config = { available: true, publicKey: "unused", receives: false };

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
    fireEvent.click(within(unknown).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText(en.on)).toBeInTheDocument();
    expect(screen.queryByTestId("push-this-device-unknown")).not.toBeInTheDocument();
    expect(hub.count("POST", /./)).toBe(0);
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
  test("says notifications cannot be enabled here, shows no Enable form and never asks for the permission", async () => {
    const browser = stubBrowser({ registration: false });
    const hub = fakePushHub({ devices: [phone] });
    mount();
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
      expect(within(unknown).getByRole("button", { name: i18n.t("retry", { ns: "common" }) })).toHaveAttribute("type", "button");
      expect(screen.queryByRole("button", { name: text.enable })).not.toBeInTheDocument();
    });

  test("every new text exists in both languages and differs between them", () => {
    for (const key of ["roleReceivesNone", "noWorker", "unknown", "disabling", "deniedNotice", "browserKept"] as const) {
      expect(en[key].length, key).toBeGreaterThan(0);
      expect(ru[key].length, key).toBeGreaterThan(0);
      expect(ru[key], key).not.toBe(en[key]);
    }
  });
});

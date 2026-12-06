import { afterEach, describe, expect, it, vi } from "vitest";
import { registerServiceWorker } from "../src/register-service-worker";

const original = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
afterEach(() => {
  if (original) Object.defineProperty(navigator, "serviceWorker", original);
  else delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});
const unhandled = vi.fn();
process.on("unhandledRejection", unhandled);

describe("service worker registration (AC8)", () => {
  it("does nothing and does not throw when the browser has no service worker support", () => {
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    expect("serviceWorker" in navigator).toBe(false);
    expect(() => registerServiceWorker(true)).not.toThrow();
  });

  it("swallows a rejected registration without an unhandled rejection or a console message", async () => {
    const register = vi.fn().mockRejectedValue(new Error("registration refused"));
    Object.defineProperty(navigator, "serviceWorker", { value: { register }, configurable: true });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(() => registerServiceWorker(true)).not.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
    expect(unhandled).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled(); expect(warn).not.toHaveBeenCalled();
  });

  it("swallows a registration that throws synchronously", () => {
    Object.defineProperty(navigator, "serviceWorker", { value: { register: () => { throw new Error("insecure context"); } }, configurable: true });
    expect(() => registerServiceWorker(true)).not.toThrow();
  });

  it("registers nothing outside a production build", () => {
    const register = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "serviceWorker", { value: { register }, configurable: true });
    registerServiceWorker(false); registerServiceWorker();
    expect(register).not.toHaveBeenCalled();
  });

  it("registers the worker at the root scope in a production build", () => {
    const register = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "serviceWorker", { value: { register }, configurable: true });
    registerServiceWorker(true);
    expect(register).toHaveBeenCalledTimes(1);
  });
});

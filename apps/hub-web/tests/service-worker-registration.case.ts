import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerServiceWorker } from "../src/register-service-worker";

const original = Object.getOwnPropertyDescriptor(navigator, "serviceWorker");
const unhandled = vi.fn();
const uncaught = vi.fn();

/** The page's load state as the module reads it; jsdom reports "complete" by the time a case runs. */
const setReadyState = (state: DocumentReadyState) => Object.defineProperty(document, "readyState", { value: state, configurable: true });
const stubWorkerApi = (register: (...args: unknown[]) => unknown) => Object.defineProperty(navigator, "serviceWorker", { value: { register }, configurable: true });
/** One macrotask: every microtask queued so far has run, and so has the runtime's report of a rejection nobody handled. */
const macrotask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  unhandled.mockClear(); uncaught.mockClear();
  window.addEventListener("error", uncaught);
  process.on("unhandledRejection", unhandled);
});
afterEach(() => {
  window.removeEventListener("error", uncaught);
  process.off("unhandledRejection", unhandled);
  vi.restoreAllMocks();
  delete (document as unknown as Record<string, unknown>).readyState;
  if (original) Object.defineProperty(navigator, "serviceWorker", original);
  else delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

describe("service worker registration", () => {
  it("does nothing and does not throw when the browser has no service worker support", () => {
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    expect("serviceWorker" in navigator).toBe(false);
    expect(document.readyState).toBe("complete");
    expect(() => registerServiceWorker(true)).not.toThrow();
  });

  it("registers at once at the root scope when the page has already loaded", () => {
    const register = vi.fn().mockResolvedValue(undefined);
    stubWorkerApi(register);
    expect(document.readyState).toBe("complete");
    registerServiceWorker(true);
    expect(register).toHaveBeenCalledTimes(1);
    expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
  });

  it("waits for the load event while the page is still loading, then registers exactly once", () => {
    const register = vi.fn().mockResolvedValue(undefined);
    stubWorkerApi(register);
    for (const state of ["loading", "interactive"] as const) {
      register.mockClear();
      setReadyState(state);
      registerServiceWorker(true);
      expect(register).not.toHaveBeenCalled();
      window.dispatchEvent(new Event("load"));
      expect(register).toHaveBeenCalledTimes(1);
      expect(register).toHaveBeenCalledWith("/sw.js", { scope: "/" });
      window.dispatchEvent(new Event("load"));
      expect(register).toHaveBeenCalledTimes(1);
    }
  });

  it("swallows a rejected registration without an unhandled rejection or a console message", async () => {
    // The stub's promise is rejected here, after the call, so its settlement is a moment this case controls.
    let refuse: (reason: Error) => void = () => undefined;
    const registration = new Promise<never>((_, reject) => { refuse = reject; });
    // A plain function, not a mock: a mock function follows the promise it returns to record how it settled, and a
    // promise somebody follows is never reported as unhandled, whatever the code under test does with it.
    const calls: unknown[][] = [];
    stubWorkerApi((...args) => { calls.push(args); return registration; });
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect(() => registerServiceWorker(true)).not.toThrow();
    expect(calls).toEqual([["/sw.js", { scope: "/" }]]);
    refuse(new Error("registration refused"));
    await macrotask();
    expect(unhandled).not.toHaveBeenCalled(); expect(uncaught).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled(); expect(warn).not.toHaveBeenCalled();
  });

  it("swallows a registration that throws synchronously, at once and from the load event", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const register = vi.fn(() => { throw new Error("insecure context"); });
    stubWorkerApi(register);
    expect(() => registerServiceWorker(true)).not.toThrow();
    expect(register).toHaveBeenCalledTimes(1);
    setReadyState("loading");
    expect(() => registerServiceWorker(true)).not.toThrow();
    // An exception thrown inside a listener is not thrown to the dispatcher: the window reports it as an error event.
    window.dispatchEvent(new Event("load"));
    expect(register).toHaveBeenCalledTimes(2);
    expect(uncaught).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
  });

  it("swallows a missing API when the load event arrives", () => {
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    setReadyState("loading");
    registerServiceWorker(true);
    window.dispatchEvent(new Event("load"));
    expect(uncaught).not.toHaveBeenCalled();
  });

  it("registers nothing outside a production build, now or at the load event", () => {
    const register = vi.fn().mockResolvedValue(undefined);
    stubWorkerApi(register);
    registerServiceWorker(false); registerServiceWorker();
    setReadyState("loading");
    registerServiceWorker(false); registerServiceWorker();
    window.dispatchEvent(new Event("load"));
    expect(register).not.toHaveBeenCalled();
  });
});

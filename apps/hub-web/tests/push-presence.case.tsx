import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import i18n from "../src/i18n";
import { resetClient, setAuthLossHandler } from "../src/api/client";
import { HubContext, type HubContextValue } from "../src/app/hub-context";
import { usePushPresence } from "../src/features/push/presence";
import { LiveShells } from "../src/features/remote/live-shells";
import { SessionDetail } from "../src/features/remote/sessions";
import { useDraftStore } from "../src/state/drafts";
import { renderHub } from "./hub-render";
import { failure, personal, reply, shared } from "./push-support";

const presencePath = "/hub/v1/push/presence";
let visibility: DocumentVisibilityState;
let presence: unknown[];
/** What the Hub answers to a presence report; every other read of the two views is refused as not found. */
let answer: () => Response | Promise<Response>;

function context(principal: HubContextValue["principal"], location: Partial<HubContextValue["location"]> = {}): HubContextValue {
  return {
    projectId: "p1",
    principal,
    scopeKey: 1,
    location: { projectId: "p1", tab: "sessions", ...location },
    navigate: () => undefined,
    refresh: async () => undefined,
  };
}
function Probe({ projectId = "p1" as string | null, kind = "shell" as "shell" | "session", id = "shell-1" }) {
  usePushPresence(projectId, kind, id);
  return null;
}
type Principal = HubContextValue["principal"];
type ProbeProps = Parameters<typeof Probe>[0];
/** The probe under a context of its own, so a case can change the sign-in or the probe's input in the same mount. */
function Scene({ principal, ...probe }: ProbeProps & { principal: Principal }) {
  return (
    <HubContext.Provider value={context(principal)}>
      <Probe {...probe} />
    </HubContext.Provider>
  );
}
function mountScene(first: ProbeProps & { principal: Principal }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  const wrap = (props: ProbeProps & { principal: Principal }) => (
    <QueryClientProvider client={client}>
      <Scene {...props} />
    </QueryClientProvider>
  );
  const view = render(wrap(first));
  return { change: (next: ProbeProps & { principal: Principal }) => view.rerender(wrap(next)) };
}
function show(next: DocumentVisibilityState) {
  visibility = next;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}
const settle = () => act(async () => undefined);

beforeEach(async () => {
  resetClient();
  setAuthLossHandler(() => undefined);
  useDraftStore.getState().clearAll();
  await act(() => i18n.changeLanguage("en"));
  visibility = "visible";
  presence = [];
  answer = () => reply({ ok: true });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => visibility });
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    if (String(input) === "/hub/v2/projects/p1/live-shells") return reply({ shells: [] });
    if (String(input) !== presencePath) return failure("not-found", 404);
    expect(init?.method).toBe("POST");
    presence.push(JSON.parse(String(init?.body)));
    return answer();
  });
  // Only the interval is faked: the reports themselves and the views' own reads settle on real microtasks.
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
});
afterEach(() => {
  vi.useRealTimers();
  delete (document as { visibilityState?: unknown }).visibilityState;
});

describe("presence reporting", () => {
  test("a visible view reports at once and then every 20 seconds", async () => {
    renderHub(<Probe />, context(personal));
    expect(presence).toEqual([{ projectId: "p1", kind: "shell", id: "shell-1" }]);
    act(() => void vi.advanceTimersByTime(19_999));
    expect(presence).toHaveLength(1);
    act(() => void vi.advanceTimersByTime(1));
    expect(presence).toHaveLength(2);
    act(() => void vi.advanceTimersByTime(40_000));
    expect(presence).toHaveLength(4);
    expect(new Set(presence.map((body) => JSON.stringify(body))).size).toBe(1);
    await settle();
  });

  test("a hidden document reports nothing, and becoming visible reports at once and resumes the interval", async () => {
    visibility = "hidden";
    renderHub(<Probe kind="session" id="session-9" />, context(personal));
    act(() => void vi.advanceTimersByTime(60_000));
    expect(presence).toEqual([]);
    show("visible");
    expect(presence).toEqual([{ projectId: "p1", kind: "session", id: "session-9" }]);
    act(() => void vi.advanceTimersByTime(20_000));
    expect(presence).toHaveLength(2);
    await settle();
  });

  test("hiding the document stops the reports", async () => {
    renderHub(<Probe />, context(personal));
    expect(presence).toHaveLength(1);
    show("hidden");
    act(() => void vi.advanceTimersByTime(120_000));
    expect(presence).toHaveLength(1);
    await settle();
  });

  test("closing the view stops the reports, also when the document becomes visible again later", async () => {
    const view = renderHub(<Probe />, context(personal));
    expect(presence).toHaveLength(1);
    view.unmount();
    act(() => void vi.advanceTimersByTime(120_000));
    show("hidden");
    show("visible");
    expect(presence).toHaveLength(1);
    await settle();
  });

  test("a failed report is silent and the next interval tries again", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    // The listener is on the process: it must go also when a step below throws, or it outlives this case.
    try {
      let attempt = 0;
      answer = () => (++attempt === 1 ? Promise.reject(new TypeError("network down")) : attempt === 2 ? failure("internal-error", 500) : reply({ ok: true }));
      renderHub(
        <>
          <Probe />
          <p>still here</p>
        </>,
        context(personal),
      );
      await settle();
      act(() => void vi.advanceTimersByTime(20_000));
      await settle();
      act(() => void vi.advanceTimersByTime(20_000));
      await settle();
      await new Promise((resolve) => setImmediate(resolve));
    } finally {
      process.off("unhandledRejection", onRejection);
    }
    expect(presence).toHaveLength(3);
    expect(rejections).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
    expect(screen.getByText("still here")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  test("a shared sign-in reports nothing, and the same mount reports once the sign-in is a person's", async () => {
    const scene = mountScene({ principal: shared });
    act(() => void vi.advanceTimersByTime(60_000));
    show("hidden");
    show("visible");
    expect(presence).toEqual([]);
    scene.change({ principal: personal });
    expect(presence).toEqual([{ projectId: "p1", kind: "shell", id: "shell-1" }]);
    await settle();
  });

  test("without a project nothing is reported, and the same mount reports once there is one", async () => {
    const scene = mountScene({ principal: personal, projectId: null });
    act(() => void vi.advanceTimersByTime(60_000));
    expect(presence).toEqual([]);
    scene.change({ principal: personal, projectId: "p1" });
    expect(presence).toEqual([{ projectId: "p1", kind: "shell", id: "shell-1" }]);
    await settle();
  });

  test("another id reports at once under the new id, and the interval of the old id stops", async () => {
    const scene = mountScene({ principal: personal, id: "shell-1" });
    expect(presence).toEqual([{ projectId: "p1", kind: "shell", id: "shell-1" }]);
    scene.change({ principal: personal, id: "shell-2" });
    expect(presence).toEqual([
      { projectId: "p1", kind: "shell", id: "shell-1" },
      { projectId: "p1", kind: "shell", id: "shell-2" },
    ]);
    act(() => void vi.advanceTimersByTime(20_000));
    expect(presence).toHaveLength(3);
    expect(presence[2]).toEqual({ projectId: "p1", kind: "shell", id: "shell-2" });
    await settle();
  });
});

describe("the views that report presence", () => {
  test("an open live shell reports itself as a shell with the shell id", async () => {
    renderHub(<LiveShells projectId="p1" />, context(personal, { liveShellId: "shell-42" }));
    await settle();
    expect(presence).toEqual([{ projectId: "p1", kind: "shell", id: "shell-42" }]);
    act(() => void vi.advanceTimersByTime(20_000));
    expect(presence).toHaveLength(2);
    await settle();
  });

  test("the list of live shells, with none open, reports nothing", async () => {
    renderHub(<LiveShells projectId="p1" />, context(personal));
    await settle();
    // The list view is the one on screen: its empty state shows, so nothing is an open shell.
    expect(await screen.findByText("No running shells are shared with this project.")).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(20_000));
    expect(presence).toEqual([]);
    await settle();
  });

  test("an open Hub-started session reports itself as a session with the session id", async () => {
    renderHub(<SessionDetail sessionId="session-7" />, context(personal, { sessionId: "session-7" }));
    await settle();
    expect(presence).toEqual([{ projectId: "p1", kind: "session", id: "session-7" }]);
    act(() => void vi.advanceTimersByTime(20_000));
    expect(presence).toHaveLength(2);
    await settle();
  });
});

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Root } from "react-dom/client";
import type { AssistantDelivery, AssistantDeliveryReport } from "../platform/assistant";
import { registerDom, unregisterDom } from "../test/dom";
import type { DeliveryChannel, DeliveryHost, DeliveryOptions } from "./useAssistantDeliveries";

// The fixture drives the real useAcpSession hook over Tauri's IPC mocks in its own process, so its mocks cannot leak
// into other test files.
const fixture = fileURLToPath(new URL("../test/terminal-run-delivery.fixture.tsx", import.meta.url));

test("F-021: a text the assistant sends while /compact holds the session's turn slot is queued (and said to be), never sent into keryx's busy refusal, and goes once the command ends", () => {
  expect(typeof execFileSync(process.execPath, [fixture, "assistant-delivery"], { timeout: 15000, stdio: "pipe" }).toString()).toBe("string");
});

// ---- the hook over an injected channel (no IPC mocks: nothing to leak) ----

let root: Root;
let React: typeof import("react");
let useAssistantDeliveries: typeof import("./useAssistantDeliveries").useAssistantDeliveries;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  useAssistantDeliveries = (await import("./useAssistantDeliveries")).useAssistantDeliveries;
  const host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await React.act(() => root.unmount());
  await unregisterDom();
});

beforeEach(async () => {
  await React.act(() => root.render(null));
});

/** A project view whose session is ready and takes every prompt. */
const readyHost: DeliveryHost = {
  state: { phase: "ready", sessionId: "s-1", held: true, replaying: false, opening: false },
  fatal: null,
  newSession: async () => "s-2",
  canStartTurn: () => true,
  sendPrompt: () => true,
  queuePrompt: () => true,
  queuePaused: () => false,
};

const delivery = (id: number): AssistantDelivery => ({ id, text: `text ${id}`, newSession: false });

/** A host that hands out `waiting` in order and fails the first `failedReports` reports as an unreachable host does. */
function fakeChannel(waiting: AssistantDelivery[], failedReports = 0) {
  const takes: unknown[] = [];
  const reports: Array<{ id: number; report: AssistantDeliveryReport }> = [];
  let failures = failedReports;
  const channel: DeliveryChannel = {
    take: async (...args: unknown[]) => {
      takes.push(args[0]);
      return waiting.shift() ?? null;
    },
    report: async (id, report) => {
      reports.push({ id, report });
      if (failures > 0) {
        failures -= 1;
        throw "The host could not be reached.";
      }
      return true;
    },
    wanted: async () => true,
    listen: async () => () => {},
  };
  return { channel, takes, reports };
}

function Probe({ options }: { options: DeliveryOptions }) {
  useAssistantDeliveries(readyHost, options);
  return null;
}

async function mount(options: DeliveryOptions) {
  await React.act(async () => { root.render(<Probe options={options} />); });
}

/** Polls `done` until it holds, one real 5 ms step at a time, and fails after `timeoutMs` instead of hanging. */
async function waitFor(done: () => boolean, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("waitFor timed out");
    await React.act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  }
}
/** A short real pause for a negative check (nothing more may happen); the positive cases use `waitFor`. */
const pause = (ms: number) => React.act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });

test("r2 F-016: a report the host could not be reached for is sent again, and the next text is taken after it", async () => {
  const { channel, reports } = fakeChannel([delivery(1), delivery(2)], 2);
  await mount({ channel, mount: "page-1", retryDelaysMs: [0, 0] });
  await waitFor(() => reports.length === 4);
  expect(reports.map((r) => r.id)).toEqual([1, 1, 1, 2]);
  expect(reports[2]!.report).toEqual(reports[0]!.report);
  expect(reports[0]!.report).toEqual({ sessionId: "s-1" });
});

test("r2 F-016: a report is sent again only as often as the retry delays allow, then the view stops trying", async () => {
  const { channel, reports } = fakeChannel([delivery(1), delivery(2)], 10);
  await mount({ channel, mount: "page-1", retryDelaysMs: [0, 0] });
  await waitFor(() => reports.length === 3);
  await pause(40);
  expect(reports.map((r) => r.id)).toEqual([1, 1, 1]);
});

test("r2 F-016: every take names the view's page, so the host can tell a reloaded page from the one that took a text", async () => {
  const first = fakeChannel([delivery(1), delivery(2)]);
  await mount({ channel: first.channel, mount: "page-1" });
  await waitFor(() => first.takes.length === 3);
  expect(first.takes).toEqual(["page-1", "page-1", "page-1"]);

  await React.act(() => root.render(null));
  const reloaded = fakeChannel([delivery(3)]);
  await mount({ channel: reloaded.channel, mount: "page-2" });
  await waitFor(() => reloaded.takes.length === 2);
  expect(reloaded.takes).toEqual(["page-2", "page-2"]);

  // Without one given, the page's own id is used: a non-empty string, the same for every take.
  await React.act(() => root.render(null));
  const unnamed = fakeChannel([delivery(4)]);
  await mount({ channel: unnamed.channel });
  await waitFor(() => unnamed.takes.length === 2);
  expect(typeof unnamed.takes[0]).toBe("string");
  expect((unnamed.takes[0] as string).length).toBeGreaterThan(0);
  expect(unnamed.takes[1]).toBe(unnamed.takes[0]);
});

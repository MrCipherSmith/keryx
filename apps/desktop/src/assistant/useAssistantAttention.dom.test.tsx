// The rail's Assistant item hears the chat's attention state through the host (flow 541 review r2 F-040): the hook
// lives in the app shell, so it must report a waiting approval or a running turn while the chat's own view is
// hidden. This drives the hook with the host's initial query and its `assistant://attention` events.

import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { AssistantAttention } from "../platform/assistant";
import { registerDom, unregisterDom } from "../test/dom";
import type { AttentionChannel } from "./useAssistantAttention";

let root: Root;
let React: typeof import("react");
let useAssistantAttention: typeof import("./useAssistantAttention").useAssistantAttention;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  useAssistantAttention = (await import("./useAssistantAttention")).useAssistantAttention;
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

/** The host: the state it answers the first query with (when `release` runs) and the handlers listening to it. */
function fakeHost(initial: AssistantAttention | null) {
  const handlers = new Set<(attention: AssistantAttention) => void>();
  let release: () => void = () => {};
  const queried = new Promise<void>((resolve) => { release = resolve; });
  const channel: AttentionChannel = {
    current: async () => { await queried; return initial; },
    listen: (handler) => {
      const off = () => { handlers.delete(handler); };
      handlers.add(handler);
      return Promise.resolve(off);
    },
  };
  return {
    channel,
    handlers,
    /** The initial query answers now. */
    answerQuery: () => release(),
    /** The host sends a change to every view that listens. */
    emit: (next: AssistantAttention) => { for (const h of [...handlers]) h(next); },
  };
}

function Probe({ channel }: { channel: AttentionChannel }) {
  const state = useAssistantAttention(channel);
  return <span data-testid="rail">{state}</span>;
}

const rail = () => document.querySelector('[data-testid="rail"]')?.textContent;
const flush = () => React.act(async () => { await Promise.resolve(); await Promise.resolve(); });

async function mountProbe(channel: AttentionChannel) {
  await React.act(async () => { root.render(<Probe channel={channel} />); });
  await flush();
}

test("the rail reads idle until the host reports something", async () => {
  const host = fakeHost(null);
  await mountProbe(host.channel);
  expect(rail()).toBe("idle");
  host.answerQuery();
  await flush();
  expect(rail()).toBe("idle");
});

test("the state the chat was in before this view listened shows at once", async () => {
  const host = fakeHost({ pending: 1, turn: false });
  await mountProbe(host.channel);
  host.answerQuery();
  await flush();
  expect(rail()).toBe("action");
});

test("each event of the host moves the rail: an approval waits (action), a turn runs (busy), nothing is left (idle)", async () => {
  const host = fakeHost(null);
  await mountProbe(host.channel);
  host.answerQuery();
  await flush();
  await React.act(async () => host.emit({ pending: 0, turn: true }));
  expect(rail()).toBe("busy");
  // An approval outranks a running turn.
  await React.act(async () => host.emit({ pending: 2, turn: true }));
  expect(rail()).toBe("action");
  await React.act(async () => host.emit({ pending: 0, turn: false }));
  expect(rail()).toBe("idle");
});

test("a change heard while the initial query was in flight wins over the older answer", async () => {
  const host = fakeHost({ pending: 3, turn: true });
  await mountProbe(host.channel);
  await React.act(async () => host.emit({ pending: 0, turn: false }));
  expect(rail()).toBe("idle");
  host.answerQuery();
  await flush();
  expect(rail()).toBe("idle");
});

test("the hook listens once and stops listening when its view goes away", async () => {
  const host = fakeHost(null);
  await mountProbe(host.channel);
  expect(host.handlers.size).toBe(1);
  await React.act(() => root.render(null));
  expect(host.handlers.size).toBe(0);
});

test("a listener the host registers after the view is gone is released at once", async () => {
  let offs = 0;
  let register: (off: () => void) => void = () => {};
  const channel: AttentionChannel = {
    current: async () => null,
    listen: () => new Promise((resolve) => { register = resolve; }),
  };
  await mountProbe(channel);
  await React.act(() => root.render(null));
  register(() => { offs += 1; });
  await flush();
  expect(offs).toBe(1);
});

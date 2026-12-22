import { afterAll, beforeAll, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

// One runner for a flow's state actions: a second action on the same flow, from any caller, is refused while one runs.

const calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
let release: (v: unknown) => void = () => {};
const realBackend = { ...(await import("../platform/backend")) };
mock.module("../platform/backend", () => ({
  invoke: async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    return new Promise(resolve => { release = resolve; });
  },
  backend: async () => ({ kind: "none" }), isTauri: () => false, listen: async () => () => {},
}));

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let useFlowAction: typeof import("./useFlowAction").useFlowAction;
let ToastProvider: typeof import("../components/Toasts").ToastProvider;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  ({ useFlowAction } = await import("./useFlowAction"));
  ({ ToastProvider } = await import("../components/Toasts"));
  host = document.createElement("div"); document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
afterAll(async () => { await React.act(() => root.unmount()); host.remove(); await unregisterDom(); mock.module("../platform/backend", () => realBackend); });

const results: boolean[] = [];
function Caller({ name }: { name: string }) {
  const { run, busy } = useFlowAction("/p", "007-stuck", "7", () => {});
  return <button data-name={name} data-busy={busy ?? ""} onClick={() => void run({ type: "unblock" }, "Flow unblocked").then(ok => results.push(ok))}>{name}</button>;
}

test("two callers of the same flow share one in-flight guard", async () => {
  await React.act(async () => root.render(<ToastProvider><Caller name="detail" /><Caller name="badge" /></ToastProvider>));
  const press = (name: string) => React.act(async () => host.querySelector<HTMLButtonElement>(`[data-name="${name}"]`)!.click());
  await press("detail");
  await press("badge");
  expect(calls.filter(c => c.command === "flows_action").length).toBe(1);
  expect(host.querySelector('[data-name="detail"]')?.getAttribute("data-busy")).toBe("unblock");
  // The caller that did not start it sees the flow as busy too, so its controls can disable.
  expect(host.querySelector('[data-name="badge"]')?.getAttribute("data-busy")).toBe("unblock");
  await React.act(async () => { release({ ok: true, exitCode: 0, stdout: "", stderr: "" }); });
  expect(results).toEqual([false, true]);
  expect(host.querySelector('[data-name="badge"]')?.getAttribute("data-busy")).toBe("");
  await press("badge");
  expect(calls.filter(c => c.command === "flows_action").length).toBe(2);
  await React.act(async () => { release({ ok: true, exitCode: 0, stdout: "", stderr: "" }); });
});

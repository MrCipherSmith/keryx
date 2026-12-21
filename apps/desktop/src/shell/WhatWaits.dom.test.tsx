import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { View } from "./AppShell";
import type { WaitClause, WaitTarget } from "./whatWaits";

// The "what waits for you" line above the work area: each clause is a button that leads to its view; the line is
// not drawn when nothing waits, and not on the global views.

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let AppShell: typeof import("./AppShell").AppShell;
let WhatWaitsLine: typeof import("./WhatWaitsLine").WhatWaitsLine;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  AppShell = (await import("./AppShell")).AppShell;
  WhatWaitsLine = (await import("./WhatWaitsLine")).WhatWaitsLine;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await React.act(() => root.unmount());
  host.remove();
  await unregisterDom();
});

const clauses: WaitClause[] = [
  { id: "reviews", target: "reviews", count: 2, text: "2 reviews wait for you" },
  { id: "flows-blocked", target: "flows", count: 1, text: "1 flow is blocked" },
  { id: "sessions", target: "sessions", count: 1, text: "1 session asks you" },
];

const line = () => host.querySelector(".what-waits");
const buttons = () => Array.from(host.querySelectorAll<HTMLButtonElement>(".what-waits button"));

test("draws one line of clauses, each a button that opens its target", async () => {
  const opened: WaitTarget[] = [];
  const handedClauses: string[] = [];
  await React.act(() => root.render(<WhatWaitsLine clauses={clauses} onOpen={(target, clause) => { opened.push(target); handedClauses.push(clause.id); }} />));
  expect(line()?.getAttribute("aria-label")).toBe("Waiting on you");
  expect(buttons().map(b => b.textContent)).toEqual(["2 reviews wait for you", "1 flow is blocked", "1 session asks you"]);
  expect(line()?.textContent).toBe("2 reviews wait for you·1 flow is blocked·1 session asks you");
  for (const button of buttons()) await React.act(() => button.click());
  expect(opened).toEqual(["reviews", "flows", "sessions"]);
  // The clause itself reaches the handler, so "blocked" and "next step" can open different filtered views.
  expect(handedClauses).toEqual(["reviews", "flows-blocked", "sessions"]);
});

test("draws nothing when nothing waits", async () => {
  await React.act(() => root.render(<WhatWaitsLine clauses={[]} onOpen={() => {}} />));
  expect(line()).toBeNull();
});

function Shell({ view, whatWaits, onWhatWaits }: { view: View; whatWaits: readonly WaitClause[]; onWhatWaits: (target: WaitTarget) => void }) {
  const noop = () => {};
  return (
    <AppShell cwd="/dev/alpha" projects={["/dev/alpha"]} view={view} onView={noop} title="t" status={{ tone: "ok", label: "Ready" }}
      flowsActive={0} activity="idle" recents={[]} live={[]} onRemoveProject={noop} onOpenFolder={noop} onSwitchProject={noop}
      onNewWindow={noop} onCloseProject={noop} onPalette={noop} whatWaits={whatWaits} onWhatWaits={onWhatWaits}>
      <span>content</span>
    </AppShell>
  );
}

test("the shell puts the line between the project tabs and the content, and a click reaches the handler", async () => {
  const opened: WaitTarget[] = [];
  await React.act(() => root.render(<Shell view="flows" whatWaits={clauses} onWhatWaits={target => opened.push(target)} />));
  const main = host.querySelector("main")!;
  const kids = Array.from(main.children).map(child => child.className || child.tagName.toLowerCase());
  expect(kids).toEqual(["project-views", "what-waits", "project-content"]);
  await React.act(() => buttons()[1]!.click());
  expect(opened).toEqual(["flows"]);
});

test("the shell draws no line without clauses or on a global view", async () => {
  await React.act(() => root.render(<Shell view="session" whatWaits={[]} onWhatWaits={() => {}} />));
  expect(line()).toBeNull();
  await React.act(() => root.render(<Shell view="settings" whatWaits={clauses} onWhatWaits={() => {}} />));
  expect(line()).toBeNull();
});

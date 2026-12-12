import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { GitHubWatcher } from "../github/pulls";
import type { ReviewWatcherSnapshot } from "../platform/reviewWatcher";
import { registerDom, unregisterDom } from "../test/dom";

// The watcher dialog drives the layer's read cadence: open, it asks for the 15 s reads; closed or gone, the 60 s ones.

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let createElement: typeof import("react").createElement;
let ReviewWatcher: typeof import("./ReviewWatcher").ReviewWatcher;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  ({ ReviewWatcher } = await import("./ReviewWatcher"));
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const watcherOff: ReviewWatcherSnapshot = { version: 1, state: "disabled", installed: false, intervalMinutes: 5,
  lastAttemptAt: null, lastSuccessAt: null, lastError: null, events: [] };

function button(label: string) {
  const found = [...document.body.querySelectorAll("button")].find(item => item.textContent?.trim() === label || item.getAttribute("aria-label") === label);
  if (!found) throw new Error("Missing button " + label);
  return found;
}

test("opening the watcher dialog asks the layer for the dialog cadence; closing, hiding the board and unmounting give it back", async () => {
  const dialogOpen: boolean[] = [];
  const reloads: number[] = [];
  const watcher: GitHubWatcher = {
    status: watcherOff, error: null, watching: false, polls: 0,
    reload: () => { reloads.push(reloads.length); },
    setDialogOpen: open => { dialogOpen.push(open); },
    applyResult: () => {},
    request: async () => {},
  };
  const show = (active: boolean) => act(async () => { root.render(createElement(ReviewWatcher, { target: null, watcher, active })); });

  await show(true);
  expect(dialogOpen.at(-1)).toBe(false);
  await act(async () => { button("PR watcher · Off").click(); });
  expect(dialogOpen.at(-1)).toBe(true);
  expect(reloads).toHaveLength(1);
  await act(async () => { button("Close").click(); });
  expect(dialogOpen.at(-1)).toBe(false);

  await act(async () => { button("PR watcher · Off").click(); });
  expect(dialogOpen.at(-1)).toBe(true);
  // The board was hidden (another view shown): the dialog closes and the cadence goes back.
  await show(false);
  expect(dialogOpen.at(-1)).toBe(false);

  await show(true);
  await act(async () => { button("PR watcher · Off").click(); });
  expect(dialogOpen.at(-1)).toBe(true);
  await act(async () => { root.render(null); });
  expect(dialogOpen.at(-1)).toBe(false);
});

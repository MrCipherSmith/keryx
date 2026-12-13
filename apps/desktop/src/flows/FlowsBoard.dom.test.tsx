import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { useFlows } from "./useFlows";

// The Flows board's ⌘F (navigation Stage 4): the board stays mounted under the GitHub board modal, so its window-level
// shortcut stands down while any overlay is open, as the Reviews list's and the Pull requests board's do.

let root: Root;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let FlowsBoard: typeof import("./FlowsBoard").FlowsBoard;
let Dialog: typeof import("../components/ui").Dialog;
let ToastProvider: typeof import("../components/Toasts").ToastProvider;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  ({ FlowsBoard } = await import("./FlowsBoard"));
  ({ Dialog } = await import("../components/ui"));
  ({ ToastProvider } = await import("../components/Toasts"));
  const host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

beforeEach(async () => {
  await act(() => root.render(null));
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const noFlows: ReturnType<typeof useFlows> = {
  cards: [], loading: false, error: null, empty: true, refreshedAt: null, version: 0, refresh: async () => {},
};

/** The Flows module with, when `modal`, a full-window dialog over it (the GitHub board modal opened from the panel). */
function render(modal: boolean) {
  return act(async () => {
    root.render(
      <ToastProvider>
        <FlowsBoard cwd="/p" filters={{ query: "", owner: "" }} onFiltersChange={() => {}} flows={noFlows}
          linkedSessions={() => []} onOpenSession={() => {}} onWorkOn={() => {}} />
        {modal ? (
          <Dialog size="full" title="Issues" onClose={() => {}}>
            <button type="button">Inside the board</button>
          </Dialog>
        ) : null}
      </ToastProvider>,
    );
  });
}

const search = () => document.querySelector<HTMLInputElement>('input[aria-label="Search flows"]')!;

/** Presses a key on `target`; true when a handler took it (called preventDefault). */
async function keydown(target: EventTarget, init: KeyboardEventInit): Promise<boolean> {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  await act(async () => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

test("⌘F focuses the Flows search", async () => {
  await render(false);
  expect(await keydown(document.body, { key: "f", metaKey: true })).toBe(true);
  expect(document.activeElement).toBe(search());
});

test("⌘F under the board modal leaves focus in the modal and the Flows search alone", async () => {
  await render(true);
  const inside = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
    .find(button => button.textContent === "Inside the board")!;
  await act(async () => { inside.focus(); });
  expect(await keydown(inside, { key: "f", metaKey: true })).toBe(false);
  expect(document.activeElement).toBe(inside);
  expect(document.activeElement).not.toBe(search());
});

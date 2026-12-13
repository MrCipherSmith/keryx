import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

// `useOverlayOpen` (spec §7.8): the overlay check of something drawn inside a layer counts only the layers above that
// layer, so a board inside the full-window board modal keeps ⌘F and its focus return, while a dialog opened over the
// board still turns them off. Outside any layer it is the global `overlayOpen()`.

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let useState: typeof import("react").useState;
let ui: typeof import("./ui");

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  useState = React.useState;
  ui = await import("./ui");
  host = document.createElement("div");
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

/** The check each probe got from `useOverlayOpen`, by the name it was rendered with. */
const checks = new Map<string, () => boolean>();
function Probe({ name }: { name: string }) {
  checks.set(name, ui.useOverlayOpen());
  return null;
}
const check = (name: string) => {
  const found = checks.get(name);
  if (!found) throw new Error(`no probe named ${name}`);
  return found();
};

/** A full-size dialog holding a probe (the board modal and its board), with the layers a test asks for. */
function Scene({ over = false, sibling = false, sheet = false }: { over?: boolean; sibling?: boolean; sheet?: boolean }) {
  const { Dialog, Sheet } = ui;
  return (
    <div>
      <Probe name="outside" />
      <Dialog size="full" title="Pull requests" onClose={() => {}}>
        <Probe name="board" />
        {over ? <Dialog title="Filters" onClose={() => {}}><Probe name="filters" /></Dialog> : null}
      </Dialog>
      {sibling ? <Dialog title="Later dialog" onClose={() => {}}>Elsewhere</Dialog> : null}
      {sheet ? <Sheet label="Details" onClose={() => {}}><Probe name="sheet" /></Sheet> : null}
    </div>
  );
}

test("inside a layer the check ignores that layer: with nothing above the board modal it is false while overlayOpen() is true", async () => {
  await act(() => root.render(<Scene />));
  expect(ui.overlayOpen()).toBe(true);
  expect(check("board")).toBe(false);
});

test("a layer opened above the board counts, whether from inside the board or as a later sibling", async () => {
  // Layers stack in mount order: the board modal is open first, then a dialog opens over it (as a click opens Filters).
  await act(() => root.render(<Scene />));
  await act(() => root.render(<Scene over />));
  expect(check("board")).toBe(true);
  // The dialog on top has nothing above it.
  expect(check("filters")).toBe(false);

  await act(() => root.render(<Scene />));
  expect(check("board")).toBe(false);

  await act(() => root.render(<Scene sibling />));
  expect(check("board")).toBe(true);
});

test("outside any layer the check equals overlayOpen()", async () => {
  await act(() => root.render(<div><Probe name="alone" /></div>));
  expect(ui.overlayOpen()).toBe(false);
  expect(check("alone")).toBe(false);

  await act(() => root.render(<Scene />));
  expect(ui.overlayOpen()).toBe(true);
  expect(check("outside")).toBe(true);
});

test("a Sheet is a layer for its content too", async () => {
  const { Sheet } = ui;
  await act(() => root.render(<Sheet label="Details" onClose={() => {}}><Probe name="sheet" /></Sheet>));
  expect(check("sheet")).toBe(false);
  await act(() => root.render(<Scene />));
  await act(() => root.render(<Scene sheet />));
  // Mounted after the board modal, the sheet is above it.
  expect(check("board")).toBe(true);
  expect(check("sheet")).toBe(false);
});

test("Esc still closes only the top layer, and the check follows the stack as that layer closes", async () => {
  const closed: string[] = [];
  let opened = () => {};
  function Stack() {
    const { Dialog } = ui;
    const [over, setOver] = useState(false);
    opened = () => setOver(true);
    return (
      <Dialog size="full" title="Board" onClose={() => closed.push("board")}>
        <Probe name="board" />
        {over ? <Dialog title="Filters" onClose={() => { closed.push("filters"); setOver(false); }}>Filters</Dialog> : null}
      </Dialog>
    );
  }
  await act(() => root.render(<Stack />));
  expect(check("board")).toBe(false);
  await act(() => opened());
  expect(check("board")).toBe(true);
  await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  expect(closed).toEqual(["filters"]);
  expect(check("board")).toBe(false);
});

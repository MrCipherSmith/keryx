import { afterAll, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReactElement } from "react";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

// canon.md is the page agents copy from. Each snippet in it has a case here that renders the same JSX from the real
// components and asserts its structure (roles, classes), so the page cannot drift from the components. A snippet with no
// case, a case with no snippet, or a case whose key fragments left the snippet's text, fails.

const CANON = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "canon.md"), "utf8");

/** The `tsx` block under each `## canon: <id>` heading, by id. */
function snippets(markdown: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of markdown.matchAll(/^## canon: ([a-z0-9-]+)\r?\n[\s\S]*?^```tsx\r?\n([\s\S]*?)^```/gm)) {
    const [, id, body] = match;
    if (id === undefined || body === undefined) throw new Error("canon.md: a snippet heading matched without its parts");
    if (found.has(id)) throw new Error(`canon.md: snippet "${id}" is listed twice`);
    found.set(id, body);
  }
  return found;
}

function must<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new Error(`missing: ${what}`);
  return value;
}

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let Button: typeof import("../components/Button").Button;
let Badge: typeof import("../components/Status").Badge;
let Icon: typeof import("../components/Icon").Icon;
let IconButton: typeof import("../components/Button").IconButton;
let EmptyState: typeof import("../components/ui").EmptyState;
let Menu: typeof import("../components/Menu").Menu;
let Toasts: typeof import("../components/Toasts");
let SettingsField: typeof import("../assistant/settings/SettingsField").SettingsField;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  Button = (await import("../components/Button")).Button;
  Badge = (await import("../components/Status")).Badge;
  Icon = (await import("../components/Icon")).Icon;
  IconButton = (await import("../components/Button")).IconButton;
  EmptyState = (await import("../components/ui")).EmptyState;
  Menu = (await import("../components/Menu")).Menu;
  Toasts = await import("../components/Toasts");
  SettingsField = (await import("../assistant/settings/SettingsField")).SettingsField;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const show = (element: ReactElement) => act(() => root.render(element));
const q = (selector: string, from: ParentNode = host) => must(from.querySelector<HTMLElement>(selector), selector);
const all = (selector: string, from: ParentNode = host) => [...from.querySelectorAll<HTMLElement>(selector)];

interface CanonCase {
  /** Text the snippet must still contain: the components, props and classes the case below asserts on. */
  fragments: string[];
  run: () => Promise<void>;
}

const CASES: Record<string, CanonCase> = {
  buttons: {
    fragments: ['<footer className="dialog-foot">', '<Button variant="ghost">', '<Button variant="primary">'],
    run: async () => {
      await show(
        <footer className="dialog-foot">
          <Button variant="ghost">Cancel</Button>
          <Button variant="primary">Save</Button>
        </footer>,
      );
      const buttons = all("footer.dialog-foot > button");
      expect(buttons.map((b) => b.className)).toEqual(["btn btn-ghost", "btn btn-primary"]);
      expect(all(".btn-primary")).toHaveLength(1);
    },
  },

  "card-row": {
    fragments: ['<article className="flow-card">', 'className="flow-card-main"', 'type="button"', '<Badge tone="warn">', 'className="flow-card-top"', 'className="flow-title"', '<div className="card-actions">', '<IconButton type="button" label="Details"'],
    run: async () => {
      await show(
        <article className="flow-card">
          <button type="button" className="flow-card-main" title="Title">
            <div className="flow-card-top">
              <span className="flow-id">#12</span>
              <Badge tone="warn">Exceptions</Badge>
              <span className="grow" />
            </div>
            <div className="flow-title">Title</div>
          </button>
          <div className="card-actions">
            <IconButton type="button" label="Details" title="Details">
              <Icon name="info" size={14} />
            </IconButton>
          </div>
        </article>,
      );
      const card = q("article.flow-card");
      const main = q("button.flow-card-main", card);
      expect(main.getAttribute("type")).toBe("button");
      expect(q(".flow-card-top .badge.badge-warn", main).textContent).toBe("Exceptions");
      expect(q(".flow-title", main).textContent).toBe("Title");
      // The secondary actions are the card's, not the button's: a button inside a button is invalid markup.
      expect(all(".card-actions", main)).toHaveLength(0);
      expect(q(".card-actions", card).parentElement).toBe(card);
      // One named action, not a bare icon: it is a real button with an accessible name.
      const actions = all("button", q(".card-actions", card));
      expect(actions).toHaveLength(1);
      expect(must(actions[0], "the card action").getAttribute("aria-label")).toBe("Details");
    },
  },

  "empty-state": {
    fragments: ['<EmptyState icon="folder"', 'actions={<Button variant="primary">'],
    run: async () => {
      await show(
        <EmptyState icon="folder" title="No projects yet" actions={<Button variant="primary">Open a folder</Button>}>
          Open a folder to start a session in it.
        </EmptyState>,
      );
      const empty = q(".empty-state");
      expect(q("h3", empty).textContent).toBe("No projects yet");
      expect(q(".empty-icon svg", empty).tagName.toLowerCase()).toBe("svg");
      expect(q(".empty-body", empty).textContent).toBe("Open a folder to start a session in it.");
      expect(all(".empty-actions > button.btn.btn-primary", empty)).toHaveLength(1);
    },
  },

  "undo-toast": {
    fragments: ["useToast()", 'level: "info"', "body:", 'action: { label: "Undo", run:'],
    run: async () => {
      let push: ReturnType<typeof Toasts.useToast> | undefined;
      const Grab = () => {
        push = Toasts.useToast();
        return null;
      };
      let restored = 0;
      const restore = () => {
        restored++;
      };
      await show(
        <Toasts.ToastProvider>
          <Grab />
        </Toasts.ToastProvider>,
      );
      const toast = must(push, "the toast function");
      await act(async () => toast({ level: "info", title: "Removed from the queue", body: "Item title", action: { label: "Undo", run: () => restore() } }));
      const el = q(".toasts .toast.toast-info");
      expect(el.getAttribute("role")).toBe("status");
      expect(q(".toast-title", el).textContent).toBe("Removed from the queue");
      expect(q(".toast-body", el).textContent).toBe("Item title");
      const undo = all("button.toast-action", el);
      expect(undo.map((b) => b.textContent)).toEqual(["Undo"]);
      await act(async () => must(undo[0], "the Undo button").click());
      expect(restored).toBe(1);
      expect(all(".toast")).toHaveLength(0);
    },
  },

  menu: {
    fragments: ["<Menu", "anchor={anchor}", 'label="Sort by"', "checked: true", "checked: false", "onSelect:"],
    run: async () => {
      const anchor = document.createElement("button");
      document.body.append(anchor);
      const setOpen = (_open: boolean) => {};
      const setSort = (_sort: string) => {};
      try {
        await show(
          <Menu
            anchor={anchor}
            label="Sort by"
            onClose={() => setOpen(false)}
            items={[
              { id: "recent", label: "Most recent", checked: true, onSelect: () => setSort("recent") },
              { id: "name", label: "Name", checked: false, onSelect: () => setSort("name") },
            ]}
          />,
        );
        const menu = q('[role="menu"]');
        expect(menu.getAttribute("aria-label")).toBe("Sort by");
        const items = all('[role="menuitemradio"]', menu);
        expect(items.map((i) => i.getAttribute("aria-checked"))).toEqual(["true", "false"]);
        expect(items.map((i) => q(".menu-label", i).textContent)).toEqual(["Most recent", "Name"]);
        expect(items.every((i) => i.classList.contains("menu-item"))).toBe(true);
      } finally {
        await show(<></>);
        anchor.remove();
      }
    },
  },

  "form-field": {
    fragments: ["<SettingsField", 'label="Chat id"', "hint=", "error={error}", "{(control) =>", "<input {...control}"],
    run: async () => {
      const error = "Not a number";
      const value = "42";
      await show(
        <SettingsField label="Chat id" hint="The forum supergroup's id." error={error}>
          {(control) => <input {...control} className="mono" value={value} onChange={() => {}} />}
        </SettingsField>,
      );
      const field = q("label.field");
      const label = q(".field-label", field);
      const hint = q(".field-hint", field);
      const err = q(".field-error", field);
      const input = q("input.mono", field);
      expect(label.textContent).toBe("Chat id");
      expect(hint.textContent).toBe("The forum supergroup's id.");
      expect(err.getAttribute("role")).toBe("alert");
      expect(input.getAttribute("aria-labelledby")).toBe(label.id);
      expect(input.getAttribute("aria-describedby")).toBe(`${hint.id} ${err.id}`);
      expect(input.getAttribute("aria-invalid")).toBe("true");
    },
  },

  "status-badge": {
    fragments: ['<Badge tone="warn">'],
    run: async () => {
      await show(<Badge tone="warn">Blocked</Badge>);
      const badge = q(".badge");
      expect(badge.tagName.toLowerCase()).toBe("span");
      expect(badge.className).toBe("badge badge-warn");
      expect(badge.textContent).toBe("Blocked");
    },
  },
};

test("canon.md lists the same snippets the tests cover", () => {
  const listed = [...snippets(CANON).keys()].sort();
  expect(listed).toEqual(Object.keys(CASES).sort());
});

for (const [id, canonCase] of Object.entries(CASES)) {
  test(`canon "${id}": the snippet still holds its key fragments`, () => {
    const snippet = must(snippets(CANON).get(id), `snippet "${id}" in canon.md`);
    for (const fragment of canonCase.fragments) expect(snippet).toContain(fragment);
  });

  test(`canon "${id}": the real components render its structure`, canonCase.run);
}

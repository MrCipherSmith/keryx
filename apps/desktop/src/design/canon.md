# Desktop UI canon

Copy a snippet verbatim, then change text only: labels, titles, hints, handlers. Do not change structure: no extra wrappers, no
swapped elements, no new class names, no inline colours. The rule behind this page is
`.metaproject/rules/stacks/desktop-ui.mdc`.

Imports are written for a file one folder below `src/` (`src/flows/…`); adjust the leading `../` to the file's depth, nothing else.

`canon.dom.test.tsx` renders each snippet from the real components and fails when a snippet here has no test case, or when a case
no longer matches the components. A snippet you add needs a test case in the same change.

Every `## canon:` heading below is one snippet id, and the `tsx` block under it is the snippet.

## canon: buttons

One filled primary action per view; every other action beside it is a default or `ghost` button. `variant="danger"` replaces the
primary when the action destroys something.

```tsx
import { Button } from "../components/Button";

<footer className="dialog-foot">
  <Button variant="ghost">Cancel</Button>
  <Button variant="primary">Save</Button>
</footer>
```

## canon: card-row

A selectable card: the whole card body is one button, status words are `Badge`s, and secondary actions sit in `card-actions`
beside it, never inside the button; each is a labelled `IconButton`. The classes come from `styles/flows.css`.

```tsx
import { IconButton } from "../components/Button";
import { Badge } from "../components/Status";
import { Icon } from "../components/Icon";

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
</article>
```

## canon: empty-state

What would be here, and the one thing to do about it. The action is the primary button of its view.

```tsx
import { Button } from "../components/Button";
import { EmptyState } from "../components/ui";

<EmptyState icon="folder" title="No projects yet" actions={<Button variant="primary">Open a folder</Button>}>
  Open a folder to start a session in it.
</EmptyState>
```

## canon: undo-toast

A removal or a move that can be reversed says so with an `Undo` action on the toast, and runs the removal at once. At most one undo
toast lives at a time, for ten seconds; the clock pauses while the toast is hovered or focused. `run` returns `false` when the action
could not be accepted, and the toast then stays.

```tsx
import { useToast } from "../components/Toasts";

const toast = useToast();
toast({ level: "info", title: "Removed from the queue", body: "Item title", action: { label: "Undo", run: () => restore() } });
```

## canon: menu

A keyboard-navigable popover anchored to the button that opened it. Items with `checked` are radios; the rest are plain items.

```tsx
import { Menu } from "../components/Menu";

<Menu
  anchor={anchor}
  label="Sort by"
  onClose={() => setOpen(false)}
  items={[
    { id: "recent", label: "Most recent", checked: true, onSelect: () => setSort("recent") },
    { id: "name", label: "Name", checked: false, onSelect: () => setSort("name") },
  ]}
/>
```

## canon: form-field

A labelled control with its hint and inline error tied by `aria-describedby`. The control receives the props the field hands it.

```tsx
import { SettingsField } from "../assistant/settings/SettingsField";

<SettingsField label="Chat id" hint="The forum supergroup's id." error={error}>
  {(control) => <input {...control} className="mono" value={value} onChange={(event) => setValue(event.currentTarget.value)} />}
</SettingsField>
```

## canon: status-badge

A word beside the thing it describes. The tone carries the meaning and the word says it too.

```tsx
import { Badge } from "../components/Status";

<Badge tone="warn">Blocked</Badge>
```

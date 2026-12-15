# Module apps/desktop/src/components

Version: 0.1.0
Type: component
Status: draft

## Summary

`apps/desktop/src/components` groups 28 file(s). Depends on `apps/desktop/src/lib`, `apps/desktop/src/session`, `apps/desktop/src/assets`. Exposes 6 public symbol(s).

## Overview

`apps/desktop/src/components` owns the shared UI primitives of the desktop app: buttons, icons, banners and badges, toasts, tabs, menus, dialogs and the Esc and focus handling for overlays, plus the Markdown, diff, code and image renderers used for agent and GitHub text. Feature modules use these components instead of spelling their own class names. The Markdown renderer opens external links through `platform/commands` and loads local image thumbnails from the host.

## How it works

1. Primitives with fixed class names. `Button.tsx` (`Button`, `IconButton`) and `Status.tsx` (`Banner`, `Badge`) set only the class names that `styles/components.css` defines (`btn`, `icon-btn`, `inline-banner`, `badge`). `Icon.tsx` draws icons from a path table keyed by `IconName`. `RoundButton.tsx`, `Tabs.tsx` (`Tabs`, `tabPanelProps`) and `Menu.tsx` (`Menu`) are the other controls.2. Overlay and focus. `ui.tsx` holds `Dialog` and `Sheet`, each of which registers an overlay layer on the module's Esc stack (`useEscape`). Layers are pushed in mount order, and one window `keydown` listener calls only the top layer's handler. `useOverlayOpen` answers whether a layer sits above the caller's own layer. `useFocusTrap` keeps Tab inside the open overlay and restores the previous focus on unmount. `EmptyState`, `Spinner` and `Kbd` are also defined here.
3. Providers. `Toasts.tsx` exports `ToastProvider`, which owns the toast list and gives its children a push function through `useToast()`.
4. Text and diff renderers. `Markdown.tsx` renders agent and GitHub text with `marked` and DOMPurify. `renderMarkdown` (agent output, strict allow-list `SANITIZE`), `renderRepositoryMarkdown` (remote repository Markdown, relative links allowed) and `renderInline` each apply their own sanitizing. `markdownStream.ts` (`renderStreaming`) re-lexes only the open tail of a growing message. `prLinks.ts` (`decoratePrReferences`) adds PR links, `highlight.ts` and `codeBlock.ts` handle code blocks, `unifiedDiff.ts` (`diffLines`, `diffStats`, `looksLikeUnifiedDiff`) parses diffs, and `imagePreview.ts` shows local image thumbnails. `kit.gallery.tsx` (`KitGallery`) renders every component for the dev UI kit page.

## Key concepts

- **Tone**: `neutral`, `info`, `ok`, `warn` or `danger` (`Tone` in `Status.tsx`). A `Banner` takes every tone except `ok`, which is shown as a toast or as the plain result.
- **Button variant and size**: `ButtonVariant` (`default`, `primary`, `danger`, `ghost`) and `ButtonSize` (`sm`, `md`, `lg`). `IconButton` requires a `label`, which is its accessible name.
- **Toast**: `ToastInput` with a `level` (`ok`, `error`, `info`), a `title`, an optional `body` and an optional monospace `detail`. Error toasts stay until dismissed; the others leave after four seconds. The provider keeps the newest four.
- **Overlay layer**: a `Dialog` or `Sheet` entry on the Esc stack. `useOverlayOpen` returns a check that is true only when a layer is stacked above the caller's own nearest layer; outside any layer it is `overlayOpen()`.
- **Stream cache and frame**: `StreamCache`, `StreamFrame` and `RenderTokens` in `markdownStream.ts`. The cache keeps completed blocks; a frame is those blocks plus the open tail.
- **Tabs**: `TabItem` entries, with `tabPanelProps` giving the matching tabpanel attributes.
- **Diff line**: `DiffLine` with a `DiffLineKind` of `add`, `del`, `ctx`, `hunk` or `meta`.
- **Run session context**: `RunSessionContext` in `Markdown.tsx` carries the run session a message belongs to, if any. `DesktopImagePreviews` tells the renderer whether local image links can be resolved.

## Main flows

1. Agent message. The `Markdown` component (`Markdown.tsx`) gets a new `text`. While the text keeps changing, its layout effect schedules one `renderStreaming` call per animation frame. `renderStreaming` (`markdownStream.ts`) keeps completed top-level blocks in the cache and renders only the open tail, which is lexed again each frame. Each run of tokens goes through `marked`, `sanitize`, `decoratePrReferences` and `decorateCodeBlocks`. When the text has not changed for `SETTLE_MS` (250 ms), the component renders the whole message once with `renderFinal`. It keeps the streamed nodes only if they already read the same; otherwise it replaces them with `showFinal`.
2. Toast. A caller gets `push` from `useToast()` (`Toasts.tsx`). `ToastProvider` appends the toast and keeps the newest four. A non-error toast is removed by a four-second timer; the copy button appears when `detail` is set.
3. Esc and focus. `useEscape(handler)` (`ui.tsx`) pushes an entry onto the escape stack, and one window `keydown` listener calls only the top entry's handler. `useFocusTrap` keeps Tab inside the open overlay and returns focus to the previously focused element on unmount.

---

## Reference (from code graph)

Extracted deterministically by `keryx wiki collect`; regenerated by
`--force`. The prose sections above are the agent/human-owned part.

### Public API

- `ButtonVariant`
- `ButtonSize`
- `Button`
- `IconButton`
- `IconName`
- `Icon` (function)

### Key files

- `apps/desktop/src/components/Button.tsx` - imported by 84, imports 0
- `apps/desktop/src/components/Icon.tsx` - imported by 78, imports 0
- `apps/desktop/src/components/ui.tsx` - imported by 74, imports 1
- `apps/desktop/src/components/Status.tsx` - imported by 48, imports 0
- `apps/desktop/src/components/Toasts.tsx` - imported by 35, imports 3
- `apps/desktop/src/components/Markdown.tsx` - imported by 14, imports 10

### Depends on

- `apps/desktop/src/lib` - 5 import(s)
- `apps/desktop/src/session` - 2 import(s)
- `apps/desktop/src/assets` - 1 import(s)
- `apps/desktop/src/panels` - 1 import(s)
- `apps/desktop/src/platform` - 1 import(s)

### Depended on by

- `apps/desktop/src/session` - 95 import(s)
- `apps/desktop/src/review` - 66 import(s)
- `apps/desktop/src/shell` - 35 import(s)
- `apps/desktop/src/panels` - 29 import(s)
- `apps/desktop/src/metaproject` - 21 import(s)
- `apps/desktop/src/project` - 17 import(s)

### Dependency basis

- Production imports only: 22 import(s) from test file(s) (e.g. `apps/desktop/src/components/Dialog.dom.test.tsx`) excluded from the two sections above in both directions.

### Graph signals

- Files: 28
- Cross-module imports: 10

## Related Wiki

Graph-derived - regenerated by `keryx wiki collect --force`. Only pages that
exist are linked, other modules are named as code paths; when enriching, add
new links only to pages you have verified.

- [Wiki Index](../index.md)
- [Module apps/desktop/src/lib](apps-desktop-src-lib.md)
- [Module apps/desktop/src/session](apps-desktop-src-session.md)
- [Module apps/desktop/src/panels](apps-desktop-src-panels.md)
- [Module apps/desktop/src/platform](apps-desktop-src-platform.md)
- [Module apps/desktop/src/review](apps-desktop-src-review.md)
- [Module apps/desktop/src/shell](apps-desktop-src-shell.md)
- [Module apps/desktop/src/metaproject](apps-desktop-src-metaproject.md)
- [Module apps/desktop/src/project](apps-desktop-src-project.md)
- `apps/desktop/src/assets` (no wiki page)

## Changelog

- 0.1.0 - Generated by `keryx wiki collect` at 2026-12-14T15:50:25.782Z. Prose sections are drafts for the gdwiki enrich workflow.

# Library: Markdown

`lib/markdown.ts` with `export function renderMarkdown(src: string, options?: { gfm?: boolean }): string`, in TypeScript without packages. It follows CommonMark 0.31.2, and with `gfm` also the tables, strikethrough and autolinks of GitHub. You may split it into several files in `lib`.

`bun checks/md.ts <stage>` runs the examples of the specification for a stage and all stages before it. Build it the way the specification describes (first blocks, then inline with the delimiter stack), because later stages need it. Follow the rule behind an example, not the example: it is also tried on other texts.

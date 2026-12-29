# keryx documentation

This folder is the source of the documentation site: **<https://mrciphersmith.github.io/keryx/>**. If you read it on GitHub, start with **[the index](index.md)**.

| Section | Start with |
|---|---|
| Start | [How keryx fits together](concepts.md), [Install and first run](onboarding.md), [Troubleshooting](troubleshooting.md) |
| Desktop | [Keryx Desktop](desktop-app.md) |
| Metaproject | [Workspace and lifecycle](workspace-and-lifecycle.md) |
| Shell | [The agent harness](harness.md), [Permission modes](guides/permission-modes.md) |
| CLI | [Commands by task](commands-by-task.md), [CLI reference](cli-reference.md) |
| Team Hub | [How it works](team-hub.md) |
| Guides | [Index of guides](index.md#guides) |

## For people who edit these pages

- The pages describe what the code does now. Plans belong in `docs/requirements/`. Where the two disagree, this folder is right about shipped behaviour.
- `mkdocs.yml` holds the navigation. Add a new page there and to `index.md`.
- `commands-by-task.md` is generated: `bun scripts/generate-commands-by-task.ts`.
- Images go in `images/<section>/`. Use demo data only.
- Check your change with `bun run docs:check` and `bun run docs:build` (needs `pip install mkdocs-material`).

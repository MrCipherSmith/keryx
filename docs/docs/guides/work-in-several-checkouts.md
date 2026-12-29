# Work in several checkouts

`keryx worktree` prepares a git worktree so that a second task, or a second agent, can run next to your main checkout. A plain `git worktree add` gives you the files only. keryx also copies your `.env` files, prepares the dependencies, gives the checkout its own ports and builds the memory index.

## Create one

```bash
keryx worktree create fix-login --base main
cd .claude/worktrees/fix-login
```

This makes a new branch `fix-login` and a checkout in `.claude/worktrees/`. Without `--base` it starts from `origin/main`.

For a worktree you made yourself, run `keryx worktree prepare` inside it.

## Use its own ports

Two checkouts that start the same dev server need different ports:

```bash
keryx worktree exec -- npm run dev     # one command with this checkout's ports
eval "$(keryx worktree env)"           # or export them into your terminal
```

## Take the knowledge out before you delete it

An agent may have written memory entries that are not committed yet. `keryx worktree status` shows them, and this copies them to your user memory:

```bash
keryx worktree promote
```

## Remove it

```bash
keryx worktree remove fix-login
```

keryx refuses while the worktree has uncommitted changes or knowledge that was not taken out. `--force` removes it anyway, and that work is lost.

## Good to know

- keryx never runs `git stash`, `git add`, a commit or a push here.
- The routing files for your agents exist per checkout. In a worktree you made without keryx, run `keryx update` once.
- All options: [`keryx worktree`](../cli-reference.md#worktree).

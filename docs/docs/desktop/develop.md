# Develop the app

How to build Keryx Desktop from source and how its releases are tagged. This page is for people who work on the app itself.

## Build it yourself

You need Bun, Rust (`rustup`, stable) and the Xcode command-line tools.

```bash
git clone https://github.com/MrCipherSmith/keryx.git && cd keryx
bun install
bun run desktop:build
```

`keryx app build` does the same from anywhere inside the checkout and refuses
outside one.

`desktop:build` compiles keryx into a single binary, puts it inside the app
and runs `tauri build`. The results:

- `apps/desktop/src-tauri/target/release/bundle/macos/Keryx.app`
- `apps/desktop/src-tauri/target/release/bundle/dmg/Keryx_<version>_aarch64.dmg`

Releases tagged `desktop-v*` are built by `.github/workflows/desktop-release.yml`
into a universal `.dmg`, the `Keryx_<version>_universal.app.tar.gz` that
`keryx app install` downloads, and `SHA256SUMS` over both; Developer ID
signing and notarization switch on once the `APPLE_*` secrets exist.

## The code

The app is in `apps/desktop/`: a Rust core in `src-tauri/` and a React view in `src/`. [apps/desktop/README.md](https://github.com/MrCipherSmith/keryx/blob/main/apps/desktop/README.md) covers the development loop, the design system, running the view in a browser (`bun run dev:browser`) and the checks. A **Custom executable** in **Settings → Desktop** runs the app against a development checkout of `keryx`.

## Tag a release

Create release tags with the helper, not by hand:

```sh
bun run release:tag 0.7.0                  # CLI tag v0.7.0
bun run release:tag 0.7.0 --desktop 0.5.0  # plus desktop-v0.5.0
bun run release:tag 0.7.0 --push           # also push the tag(s)
```

It tags only the head of `origin/main` (or `--sha <commit>` when that commit is
on main), checks that `package.json` (and `apps/desktop` for `--desktop`) carry
the version, and asks GitHub for the `ci.yml` push run on `main` for that exact
commit. The `typecheck-and-tests` job must have concluded success; a missing,
pending or red run is refused with the run URL. Without `--push` it prints the
`git push origin <tags>` command. A tag push is the only trigger of
`release.yml` (it has no manual dispatch), so a pushed tag cannot be reused:
this gate keeps a tag from going out before the commit's CI is green.

A CLI version also needs the assistant live check: run the five steps in
`docs/release/assistant-live-check.md` against a real bot, group and Desktop,
and fill the `### Live check` block (run by, build, result) in the version's
CHANGELOG section. That section is the GitHub release notes, so the release
records the check. The helper refuses while the block is missing, still holds
its placeholders, says `fail`, or says `skipped` without a reason. A
Desktop-only tag does not need it.
